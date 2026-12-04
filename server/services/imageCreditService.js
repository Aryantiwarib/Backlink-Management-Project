import mongoose from 'mongoose';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import ImageCreditTransaction, {
  CREDIT_POOLS,
  CREDIT_TRANSACTION_STATUSES,
  CREDIT_TRANSACTION_TYPES
} from '../models/ImageCreditTransaction.js';
import { getIncludedMonthlyImageCredits } from '../config/plans.js';
import { usageService } from './usageService.js';

const DEFAULT_RESERVATION_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_STUCK_SETTLEMENT_AGE_MS = 30 * 1000; // 30 seconds

const userCreditLocks = new Map();

function createCreditError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.error = code;
  Object.assign(err, extra);
  return err;
}

async function withUserCreditLock(userId, fn) {
  const key = String(userId);
  const previous = userCreditLocks.get(key) || Promise.resolve();
  let releaseLock;
  const current = new Promise((resolve) => {
    releaseLock = resolve;
  });
  const chained = previous.then(() => current);
  userCreditLocks.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    releaseLock();
    if (userCreditLocks.get(key) === chained) {
      userCreditLocks.delete(key);
    }
  }
}

function isStandaloneTransactionUnsupported(err, depth = 0) {
  if (!err || depth > 4) return false;
  const text = `${err.message || ''} ${err.errmsg || ''}`;
  if (
    err.code === 20 ||
    err.codeName === 'IllegalOperation' ||
    /Transaction numbers are only allowed on a replica set/i.test(text) ||
    /does not support retryable writes/i.test(text) ||
    /does not support transactions/i.test(text)
  ) {
    return true;
  }
  return (
    isStandaloneTransactionUnsupported(err.originalError, depth + 1) ||
    isStandaloneTransactionUnsupported(err.errorResponse, depth + 1) ||
    isStandaloneTransactionUnsupported(err.cause, depth + 1)
  );
}

function isStandaloneMongoTopology() {
  try {
    const client = typeof mongoose.connection?.getClient === 'function'
      ? mongoose.connection.getClient()
      : null;
    const topologyType = client?.topology?.description?.type || client?.topology?.s?.description?.type;
    return topologyType === 'Single';
  } catch {
    return false;
  }
}

/**
 * Execute work inside a MongoDB multi-document transaction when supported (Atlas / replica set),
 * falling back cleanly to standalone recoverable updates on single-node MongoDB.
 */
async function runWithOptionalTransaction(work) {
  if (isStandaloneMongoTopology()) {
    return work(null);
  }

  let session = null;
  try {
    session = await mongoose.startSession();
  } catch {
    session = null;
  }

  if (!session) {
    return work(null);
  }

  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (isStandaloneTransactionUnsupported(err)) {
      await session.endSession().catch(() => {});
      session = null;
      return work(null);
    }
    throw err;
  } finally {
    if (session) {
      await session.endSession().catch(() => {});
    }
  }
}

function optSession(session) {
  return session ? { session } : {};
}

function buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period }) {
  const includedTotal = Math.max(0, Number(usageDoc?.includedImageCreditsTotal) || 0);
  const includedUsed = Math.max(0, Number(usageDoc?.includedImageCreditsUsed) || 0);
  const includedReserved = Math.max(0, Number(usageDoc?.includedImageCreditsReserved) || 0);
  const includedRemaining = Math.max(0, includedTotal - includedUsed - includedReserved);

  const purchasedBalance = Math.max(0, Number(subscriptionDoc?.purchasedImageCredits) || 0);
  const purchasedReserved = Math.max(0, Number(subscriptionDoc?.purchasedImageCreditsReserved) || 0);
  const purchasedRemaining = Math.max(0, purchasedBalance - purchasedReserved);

  return {
    included: {
      total: includedTotal,
      used: includedUsed,
      reserved: includedReserved,
      remaining: includedRemaining,
      periodStart: period?.start || usageDoc?.periodStart || null,
      periodEnd: period?.end || usageDoc?.periodEnd || null
    },
    purchased: {
      balance: purchasedBalance,
      reserved: purchasedReserved,
      remaining: purchasedRemaining
    },
    totalRemaining: includedRemaining + purchasedRemaining
  };
}

function resolvePoolLabel(includedAmt, purchasedAmt) {
  if (includedAmt > 0 && purchasedAmt > 0) return CREDIT_POOLS.MIXED;
  if (includedAmt > 0) return CREDIT_POOLS.INCLUDED;
  return CREDIT_POOLS.PURCHASED;
}

function assertPositiveInt(value, fieldName = 'amount') {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw createCreditError(
      `${fieldName} must be a positive whole integer.`,
      'INVALID_CREDIT_AMOUNT',
      400
    );
  }
  return num;
}

function normalizeIdempotencyKey(idempotencyKey) {
  return typeof idempotencyKey === 'string' && idempotencyKey.trim()
    ? idempotencyKey.trim()
    : null;
}

export class ImageCreditService {
  /**
   * Ensure current monthly cycle usage record reflects the user's current plan baseline
   * (including mid-cycle plan upgrades) without overwriting manual grants or resetting usage counters.
   */
  async _ensureCycleAndSubscription(userId, { recoverStale = false } = {}) {
    if (recoverStale) {
      await this.recoverStaleReservations({
        userId,
        stuckIntermediateAgeMs: DEFAULT_STUCK_SETTLEMENT_AGE_MS,
        limit: 20
      }).catch(() => {});
    }

    const { usageDoc, period, subscription, plan } =
      await usageService.getOrCreateCurrentUsage(userId);

    const configuredIncluded = getIncludedMonthlyImageCredits(plan.id);
    let freshUsage = usageDoc;

    // Infer current baseline cleanly even for pre-existing docs that lacked the field
    const currentBaseline = Math.max(
      0,
      Number(usageDoc.includedImageCreditsPlanBaseline) || 0
    );

    const periodStartIso = new Date(period.start).toISOString();
    const periodEndIso = new Date(period.end).toISOString();

    // Ensure initial monthly grant transaction is logged once per billing cycle
    if (configuredIncluded > 0 && currentBaseline === configuredIncluded && (freshUsage.includedImageCreditsTotal || 0) >= configuredIncluded) {
      const initialKey = `cycle_initial_grant:${userId}:${periodStartIso}:${periodEndIso}`;
      const existingInitial = await ImageCreditTransaction.findOne({
        userId,
        idempotencyKey: initialKey
      }).lean();
      if (!existingInitial) {
        const snap = buildCreditBalanceSnapshot({
          usageDoc: freshUsage,
          subscriptionDoc: subscription,
          period
        });
        await ImageCreditTransaction.create({
          userId,
          subscriptionId: subscription._id,
          usageId: freshUsage._id,
          transactionType: CREDIT_TRANSACTION_TYPES.GRANT,
          creditPool: CREDIT_POOLS.INCLUDED,
          status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
          amount: configuredIncluded,
          includedAmount: configuredIncluded,
          includedDelta: configuredIncluded,
          includedRemainingAfter: snap.included.remaining,
          purchasedRemainingAfter: snap.purchased.remaining,
          totalRemainingAfter: snap.totalRemaining,
          idempotencyKey: initialKey,
          reason: `Monthly included image credits for ${plan.name} plan`
        }).catch((err) => {
          if (err.code !== 11000) throw err;
        });
      }
    }

    if (configuredIncluded > currentBaseline) {
      const cycleKey = `cycle_grant:${userId}:${periodStartIso}:${periodEndIso}:${configuredIncluded}`;
      const existingCycleGrant = await ImageCreditTransaction.findOne({
        userId,
        idempotencyKey: cycleKey
      });

      if (!existingCycleGrant) {
        const delta = Math.max(
          0,
          configuredIncluded - Math.max(currentBaseline, 0)
        );
        // Only increment by positive gap above what total already holds from prior plan baselines
        const effectiveDelta =
          currentBaseline === 0 && (usageDoc.includedImageCreditsTotal || 0) >= configuredIncluded
            ? 0
            : delta;

        const filter =
          currentBaseline === 0
            ? {
                _id: usageDoc._id,
                $or: [
                  { includedImageCreditsPlanBaseline: { $exists: false } },
                  { includedImageCreditsPlanBaseline: 0 }
                ]
              }
            : { _id: usageDoc._id, includedImageCreditsPlanBaseline: currentBaseline };

        const raised = await UserUsage.findOneAndUpdate(
          filter,
          {
            ...(effectiveDelta > 0 ? { $inc: { includedImageCreditsTotal: effectiveDelta } } : {}),
            $set: { includedImageCreditsPlanBaseline: configuredIncluded }
          },
          { returnDocument: 'after' }
        );

        if (raised) {
          freshUsage = raised;
          if (effectiveDelta > 0) {
            const snap = buildCreditBalanceSnapshot({
              usageDoc: freshUsage,
              subscriptionDoc: subscription,
              period
            });
            await ImageCreditTransaction.create({
              userId,
              subscriptionId: subscription._id,
              usageId: freshUsage._id,
              transactionType: CREDIT_TRANSACTION_TYPES.GRANT,
              creditPool: CREDIT_POOLS.INCLUDED,
              status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
              amount: effectiveDelta,
              includedAmount: effectiveDelta,
              includedDelta: effectiveDelta,
              includedRemainingAfter: snap.included.remaining,
              purchasedRemainingAfter: snap.purchased.remaining,
              totalRemainingAfter: snap.totalRemaining,
              idempotencyKey: cycleKey,
              reason:
                currentBaseline > 0
                  ? `Mid-cycle upgrade included image credits adjustment for ${plan.name} plan`
                  : `Monthly included image credits for ${plan.name} plan`
            }).catch((err) => {
              if (err.code !== 11000) throw err;
            });
          }
        }
      }
    } else if (configuredIncluded < currentBaseline) {
      // Plan downgraded, expired, or cancelled mid-cycle: reduce only unspent excess baseline,
      // preserving all already-used/reserved credits and keeping purchased credits intact.
      const downgradeKey = `cycle_downgrade:${userId}:${periodStartIso}:${periodEndIso}:${currentBaseline}:${configuredIncluded}`;
      const existingDowngrade = await ImageCreditTransaction.findOne({
        userId,
        idempotencyKey: downgradeKey
      }).lean();

      if (!existingDowngrade) {
        const baselineGap = Math.max(0, currentBaseline - configuredIncluded);
        const usedPlusReserved =
          (freshUsage.includedImageCreditsUsed || 0) +
          (freshUsage.includedImageCreditsReserved || 0);
        const unusedAvailable = Math.max(
          0,
          (freshUsage.includedImageCreditsTotal || 0) - usedPlusReserved
        );
        const effectiveReduction = Math.min(baselineGap, unusedAvailable);

        const lowered = await UserUsage.findOneAndUpdate(
          {
            _id: freshUsage._id,
            includedImageCreditsPlanBaseline: currentBaseline,
            ...(effectiveReduction > 0
              ? {
                  $expr: {
                    $lte: [
                      {
                        $add: [
                          '$includedImageCreditsUsed',
                          '$includedImageCreditsReserved',
                          effectiveReduction
                        ]
                      },
                      '$includedImageCreditsTotal'
                    ]
                  }
                }
              : {})
          },
          {
            ...(effectiveReduction > 0
              ? { $inc: { includedImageCreditsTotal: -effectiveReduction } }
              : {}),
            $set: { includedImageCreditsPlanBaseline: configuredIncluded }
          },
          { returnDocument: 'after' }
        );

        if (lowered) {
          freshUsage = lowered;
          if (effectiveReduction > 0) {
            const snap = buildCreditBalanceSnapshot({
              usageDoc: freshUsage,
              subscriptionDoc: subscription,
              period
            });
            await ImageCreditTransaction.create({
              userId,
              subscriptionId: subscription._id,
              usageId: freshUsage._id,
              transactionType: CREDIT_TRANSACTION_TYPES.ADJUSTMENT,
              creditPool: CREDIT_POOLS.INCLUDED,
              status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
              amount: effectiveReduction,
              includedAmount: effectiveReduction,
              includedDelta: -effectiveReduction,
              includedRemainingAfter: snap.included.remaining,
              purchasedRemainingAfter: snap.purchased.remaining,
              totalRemainingAfter: snap.totalRemaining,
              idempotencyKey: downgradeKey,
              reason: `Plan change/cancellation monthly credit adjustment for ${plan.name} plan`
            }).catch((err) => {
              if (err.code !== 11000) throw err;
            });
          }
        }
      }
    }

    const freshSub = (await Subscription.findById(subscription._id)) || subscription;

    return { usageDoc: freshUsage, subscriptionDoc: freshSub, period, plan };
  }

  /**
   * Recoverable counter settlement engine used by confirmReservation, releaseReservation,
   * and stale/crashed settlement recovery. Safely handles both replica-set transactions
   * and standalone step-by-step resumption via per-pool settled flags.
   */
  async _settleClaimedReservation(claimed, { reason = null, cleanKey = null, metadata = {}, session = null } = {}) {
    const userId = claimed.userId;
    const isConfirmFlow = claimed.status === CREDIT_TRANSACTION_STATUSES.CONFIRMING;
    const useIncluded = isConfirmFlow ? claimed.confirmedIncludedAmount : 0;
    const usePurchased = isConfirmFlow ? claimed.confirmedPurchasedAmount : 0;
    const releasedAmount = claimed.releasedAmount || 0;
    const relIncluded = claimed.releasedIncludedAmount || 0;
    const relPurchased = claimed.releasedPurchasedAmount || 0;

    const finalStatus = isConfirmFlow
      ? releasedAmount > 0
        ? CREDIT_TRANSACTION_STATUSES.PARTIALLY_CONFIRMED
        : CREDIT_TRANSACTION_STATUSES.CONFIRMED
      : CREDIT_TRANSACTION_STATUSES.RELEASED;

    let currentClaim = claimed;

    let usageDoc =
      (await UserUsage.findById(currentClaim.usageId, null, optSession(session))) ||
      (await usageService.getOrCreateCurrentUsage(userId)).usageDoc;
    let subscriptionDoc =
      (await Subscription.findById(currentClaim.subscriptionId, null, optSession(session))) ||
      (await Subscription.findOne({ userId }, null, optSession(session)));

    // Step 1: Settle monthly included pool counters once (`includedSettled`)
    if (!currentClaim.includedSettled && currentClaim.includedAmount > 0 && usageDoc) {
      const updatedUsage = await UserUsage.findOneAndUpdate(
        {
          _id: usageDoc._id,
          includedImageCreditsReserved: { $gte: currentClaim.includedAmount }
        },
        {
          $inc: {
            includedImageCreditsReserved: -currentClaim.includedAmount,
            ...(useIncluded > 0 ? { includedImageCreditsUsed: useIncluded } : {})
          }
        },
        { returnDocument: 'after', ...optSession(session) }
      );
      if (updatedUsage) {
        usageDoc = updatedUsage;
      }
      currentClaim =
        (await ImageCreditTransaction.findOneAndUpdate(
          { _id: currentClaim._id, includedSettled: false },
          { $set: { includedSettled: true } },
          { returnDocument: 'after', ...optSession(session) }
        )) || currentClaim;
    } else if (!currentClaim.includedSettled) {
      currentClaim =
        (await ImageCreditTransaction.findOneAndUpdate(
          { _id: currentClaim._id, includedSettled: false },
          { $set: { includedSettled: true } },
          { returnDocument: 'after', ...optSession(session) }
        )) || currentClaim;
    }

    // Step 2: Settle purchased pool counters once (`purchasedSettled`)
    if (!currentClaim.purchasedSettled && currentClaim.purchasedAmount > 0 && subscriptionDoc) {
      const updatedSub = await Subscription.findOneAndUpdate(
        {
          _id: subscriptionDoc._id,
          purchasedImageCreditsReserved: { $gte: currentClaim.purchasedAmount },
          ...(usePurchased > 0 ? { purchasedImageCredits: { $gte: usePurchased } } : {})
        },
        {
          $inc: {
            purchasedImageCreditsReserved: -currentClaim.purchasedAmount,
            ...(usePurchased > 0 ? { purchasedImageCredits: -usePurchased } : {})
          }
        },
        { returnDocument: 'after', ...optSession(session) }
      );
      if (updatedSub) {
        subscriptionDoc = updatedSub;
      }
      currentClaim =
        (await ImageCreditTransaction.findOneAndUpdate(
          { _id: currentClaim._id, purchasedSettled: false },
          { $set: { purchasedSettled: true } },
          { returnDocument: 'after', ...optSession(session) }
        )) || currentClaim;
    } else if (!currentClaim.purchasedSettled) {
      currentClaim =
        (await ImageCreditTransaction.findOneAndUpdate(
          { _id: currentClaim._id, purchasedSettled: false },
          { $set: { purchasedSettled: true } },
          { returnDocument: 'after', ...optSession(session) }
        )) || currentClaim;
    }

    // Read current period usage snapshot cleanly for audit fields
    const latestCurrentPeriod = await usageService.getOrCreateCurrentUsage(userId);
    const activePeriodUsage =
      String(latestCurrentPeriod.usageDoc._id) === String(usageDoc?._id)
        ? usageDoc
        : await UserUsage.findById(latestCurrentPeriod.usageDoc._id, null, optSession(session)) ||
          latestCurrentPeriod.usageDoc;

    const postSnap = buildCreditBalanceSnapshot({
      usageDoc: activePeriodUsage,
      subscriptionDoc,
      period: latestCurrentPeriod.period
    });

    // Step 3: Transition status from confirming/releasing -> final settled state
    const finalizedReservation =
      (await ImageCreditTransaction.findOneAndUpdate(
        {
          _id: currentClaim._id,
          status: { $in: [CREDIT_TRANSACTION_STATUSES.CONFIRMING, CREDIT_TRANSACTION_STATUSES.RELEASING] }
        },
        {
          $set: {
            status: finalStatus,
            settledAt: new Date(),
            includedRemainingAfter: postSnap.included.remaining,
            purchasedRemainingAfter: postSnap.purchased.remaining,
            totalRemainingAfter: postSnap.totalRemaining
          }
        },
        { returnDocument: 'after', ...optSession(session) }
      )) || (await ImageCreditTransaction.findById(currentClaim._id, null, optSession(session)));

    let deductionTransaction = null;
    let refundTransaction = null;

    if (isConfirmFlow) {
      deductionTransaction = await ImageCreditTransaction.findOne(
        {
          userId,
          parentTransactionId: currentClaim._id,
          transactionType: CREDIT_TRANSACTION_TYPES.DEDUCTION
        },
        null,
        optSession(session)
      );

      if (!deductionTransaction) {
        try {
          const createdArr = await ImageCreditTransaction.create(
            [
              {
                userId,
                websiteId: currentClaim.websiteId || null,
                subscriptionId: subscriptionDoc._id,
                usageId: currentClaim.usageId || activePeriodUsage._id,
                parentTransactionId: currentClaim._id,
                transactionType: CREDIT_TRANSACTION_TYPES.DEDUCTION,
                creditPool: resolvePoolLabel(useIncluded, usePurchased),
                status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
                amount: currentClaim.confirmedAmount,
                includedAmount: useIncluded,
                purchasedAmount: usePurchased,
                confirmedAmount: currentClaim.confirmedAmount,
                includedDelta: -useIncluded,
                purchasedDelta: -usePurchased,
                includedRemainingAfter: postSnap.included.remaining,
                purchasedRemainingAfter: postSnap.purchased.remaining,
                totalRemainingAfter: postSnap.totalRemaining,
                idempotencyKey: cleanKey,
                reason: reason || currentClaim.reason || 'Confirm consumed image credits',
                metadata
              }
            ],
            optSession(session)
          );
          deductionTransaction = createdArr[0];
        } catch (err) {
          if (err.code === 11000 && cleanKey) {
            deductionTransaction = await ImageCreditTransaction.findOne({
              userId,
              idempotencyKey: cleanKey
            });
          } else {
            throw err;
          }
        }
      }

      if (releasedAmount > 0) {
        refundTransaction = await ImageCreditTransaction.findOne(
          {
            userId,
            parentTransactionId: currentClaim._id,
            transactionType: CREDIT_TRANSACTION_TYPES.REFUND
          },
          null,
          optSession(session)
        );
        if (!refundTransaction) {
          const partialKey = cleanKey ? `${cleanKey}:partial_refund` : null;
          try {
            const createdArr = await ImageCreditTransaction.create(
              [
                {
                  userId,
                  websiteId: currentClaim.websiteId || null,
                  subscriptionId: subscriptionDoc._id,
                  usageId: currentClaim.usageId || activePeriodUsage._id,
                  parentTransactionId: currentClaim._id,
                  transactionType: CREDIT_TRANSACTION_TYPES.REFUND,
                  creditPool: resolvePoolLabel(relIncluded, relPurchased),
                  status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
                  amount: releasedAmount,
                  includedAmount: relIncluded,
                  purchasedAmount: relPurchased,
                  releasedAmount,
                  includedDelta: relIncluded,
                  purchasedDelta: relPurchased,
                  includedRemainingAfter: postSnap.included.remaining,
                  purchasedRemainingAfter: postSnap.purchased.remaining,
                  totalRemainingAfter: postSnap.totalRemaining,
                  idempotencyKey: partialKey,
                  reason: `Partial unused image credits refunded (${releasedAmount} of ${currentClaim.amount})`,
                  metadata
                }
              ],
              optSession(session)
            );
            refundTransaction = createdArr[0];
          } catch (err) {
            if (err.code !== 11000) throw err;
            if (partialKey) {
              refundTransaction = await ImageCreditTransaction.findOne({
                userId,
                idempotencyKey: partialKey
              });
            }
          }
        }
      }
    } else {
      refundTransaction = await ImageCreditTransaction.findOne(
        {
          userId,
          parentTransactionId: currentClaim._id,
          transactionType: CREDIT_TRANSACTION_TYPES.REFUND
        },
        null,
        optSession(session)
      );

      if (!refundTransaction) {
        try {
          const createdArr = await ImageCreditTransaction.create(
            [
              {
                userId,
                websiteId: currentClaim.websiteId || null,
                subscriptionId: subscriptionDoc._id,
                usageId: currentClaim.usageId || activePeriodUsage._id,
                parentTransactionId: currentClaim._id,
                transactionType: CREDIT_TRANSACTION_TYPES.REFUND,
                creditPool: resolvePoolLabel(
                  currentClaim.includedAmount,
                  currentClaim.purchasedAmount
                ),
                status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
                amount: currentClaim.amount,
                includedAmount: currentClaim.includedAmount,
                purchasedAmount: currentClaim.purchasedAmount,
                releasedAmount: currentClaim.amount,
                includedDelta: currentClaim.includedAmount,
                purchasedDelta: currentClaim.purchasedAmount,
                includedRemainingAfter: postSnap.included.remaining,
                purchasedRemainingAfter: postSnap.purchased.remaining,
                totalRemainingAfter: postSnap.totalRemaining,
                idempotencyKey: cleanKey,
                reason: reason || currentClaim.reason || 'Released unused image credit reservation',
                metadata
              }
            ],
            optSession(session)
          );
          refundTransaction = createdArr[0];
        } catch (err) {
          if (err.code === 11000 && cleanKey) {
            refundTransaction = await ImageCreditTransaction.findOne({
              userId,
              idempotencyKey: cleanKey
            });
          } else {
            throw err;
          }
        }
      }
    }

    return {
      reservation: finalizedReservation,
      deductionTransaction,
      refundTransaction,
      balance: postSnap
    };
  }

  /**
   * Detect and recover stale active reservations past `expiresAt` AND interrupted intermediate
   * `confirming` / `releasing` settlements from crashed workers.
   */
  async recoverStaleReservations({
    userId = null,
    now = new Date(),
    stuckIntermediateAgeMs = DEFAULT_STUCK_SETTLEMENT_AGE_MS,
    limit = 50
  } = {}) {
    const scopeFilter = userId ? { userId } : {};
    const intermediateCutoff = new Date(now.getTime() - Math.max(0, stuckIntermediateAgeMs));

    const [stuckIntermediates, expiredReserved] = await Promise.all([
      ImageCreditTransaction.find({
        ...scopeFilter,
        transactionType: CREDIT_TRANSACTION_TYPES.RESERVATION,
        status: {
          $in: [CREDIT_TRANSACTION_STATUSES.CONFIRMING, CREDIT_TRANSACTION_STATUSES.RELEASING]
        },
        updatedAt: { $lte: intermediateCutoff }
      })
        .sort({ updatedAt: 1 })
        .limit(limit),
      ImageCreditTransaction.find({
        ...scopeFilter,
        transactionType: CREDIT_TRANSACTION_TYPES.RESERVATION,
        status: CREDIT_TRANSACTION_STATUSES.RESERVED,
        expiresAt: { $ne: null, $lte: now }
      })
        .sort({ expiresAt: 1 })
        .limit(limit)
    ]);

    let recoveredIntermediates = 0;
    let releasedExpired = 0;

    for (const stuck of stuckIntermediates) {
      await withUserCreditLock(stuck.userId, async () => {
        const latest = await ImageCreditTransaction.findById(stuck._id);
        if (
          !latest ||
          ![CREDIT_TRANSACTION_STATUSES.CONFIRMING, CREDIT_TRANSACTION_STATUSES.RELEASING].includes(
            latest.status
          )
        ) {
          return;
        }
        await runWithOptionalTransaction(async (session) =>
          this._settleClaimedReservation(latest, {
            reason: 'Recovered interrupted settlement',
            session
          })
        );
        recoveredIntermediates += 1;
      });
    }

    for (const expired of expiredReserved) {
      const res = await this.releaseReservation({
        reservationId: expired._id,
        userId: expired.userId,
        idempotencyKey: `stale_release:${expired._id}`,
        reason: 'Stale reservation TTL expired'
      });
      if (res?.released && !res?.deduplicated) {
        releasedExpired += 1;
      }
    }

    return { recoveredIntermediates, releasedExpired };
  }

  /**
   * Read authoritative separated included & purchased image-credit balances.
   */
  async getBalance(userId) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const { usageDoc, subscriptionDoc, period, plan } =
      await this._ensureCycleAndSubscription(userId, { recoverStale: true });
    const balance = buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period });
    return {
      plan: { id: plan.id, name: plan.name },
      ...balance
    };
  }

  /**
   * Grant monthly included image credits for the user's active billing period (idempotent per user).
   */
  async grantIncludedCredits({
    userId,
    amount,
    idempotencyKey = null,
    reason = 'Monthly included image credits grant',
    actorUserId = null,
    metadata = {}
  }) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const creditsToAdd = assertPositiveInt(amount, 'amount');
    const cleanKey = normalizeIdempotencyKey(idempotencyKey);

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingTx = await ImageCreditTransaction.findOne({ userId, idempotencyKey: cleanKey });
        if (existingTx) {
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            granted: true,
            deduplicated: true,
            transaction: existingTx,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }
      }

      const { usageDoc, subscriptionDoc, period } =
        await this._ensureCycleAndSubscription(userId);

      const updatedUsage = await UserUsage.findOneAndUpdate(
        { _id: usageDoc._id },
        { $inc: { includedImageCreditsTotal: creditsToAdd } },
        { returnDocument: 'after' }
      );

      const balance = buildCreditBalanceSnapshot({
        usageDoc: updatedUsage,
        subscriptionDoc,
        period
      });

      const tx = await ImageCreditTransaction.create({
        userId,
        subscriptionId: subscriptionDoc._id,
        usageId: updatedUsage._id,
        transactionType: CREDIT_TRANSACTION_TYPES.GRANT,
        creditPool: CREDIT_POOLS.INCLUDED,
        status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
        amount: creditsToAdd,
        includedAmount: creditsToAdd,
        includedDelta: creditsToAdd,
        purchasedDelta: 0,
        includedRemainingAfter: balance.included.remaining,
        purchasedRemainingAfter: balance.purchased.remaining,
        totalRemainingAfter: balance.totalRemaining,
        idempotencyKey: cleanKey,
        reason,
        actorUserId,
        metadata
      });

      return { granted: true, deduplicated: false, transaction: tx, balance };
    });
  }

  /**
   * Grant purchased image credits to user's persistent Subscription balance (idempotent per user).
   */
  async grantPurchasedCredits({
    userId,
    amount,
    idempotencyKey = null,
    reason = 'Image credit pack purchase',
    actorUserId = null,
    packageId = null,
    amountPaidPaise = null,
    currency = null,
    razorpayOrderId = null,
    razorpayPaymentId = null,
    metadata = {}
  }) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const creditsToAdd = assertPositiveInt(amount, 'amount');
    const cleanKey = normalizeIdempotencyKey(idempotencyKey);
    const cleanPaymentId = normalizeIdempotencyKey(razorpayPaymentId);

    return withUserCreditLock(userId, async () => {
      if (cleanKey || cleanPaymentId) {
        const dedupQuery = {
          userId,
          $or: [
            ...(cleanKey ? [{ idempotencyKey: cleanKey }] : []),
            ...(cleanPaymentId
              ? [{ razorpayPaymentId: cleanPaymentId, transactionType: CREDIT_TRANSACTION_TYPES.PURCHASE }]
              : [])
          ]
        };
        const existingTx = await ImageCreditTransaction.findOne(dedupQuery);
        if (existingTx) {
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            granted: true,
            deduplicated: true,
            transaction: existingTx,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }
      }

      const { usageDoc, subscriptionDoc, period } =
        await this._ensureCycleAndSubscription(userId);

      return runWithOptionalTransaction(async (session) => {
        const updatedSub = await Subscription.findOneAndUpdate(
          { _id: subscriptionDoc._id },
          { $inc: { purchasedImageCredits: creditsToAdd } },
          { returnDocument: 'after', ...optSession(session) }
        );

        const balance = buildCreditBalanceSnapshot({
          usageDoc,
          subscriptionDoc: updatedSub,
          period
        });

        try {
          const [tx] = await ImageCreditTransaction.create(
            [
              {
                userId,
                subscriptionId: updatedSub._id,
                usageId: usageDoc._id,
                transactionType: CREDIT_TRANSACTION_TYPES.PURCHASE,
                creditPool: CREDIT_POOLS.PURCHASED,
                status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
                amount: creditsToAdd,
                purchasedAmount: creditsToAdd,
                includedDelta: 0,
                purchasedDelta: creditsToAdd,
                includedRemainingAfter: balance.included.remaining,
                purchasedRemainingAfter: balance.purchased.remaining,
                totalRemainingAfter: balance.totalRemaining,
                idempotencyKey: cleanKey,
                packageId: packageId || null,
                amountPaidPaise: Number.isInteger(amountPaidPaise) ? amountPaidPaise : null,
                currency: currency ? String(currency).trim().toUpperCase() : null,
                razorpayOrderId: razorpayOrderId || null,
                razorpayPaymentId: cleanPaymentId,
                reason,
                actorUserId,
                metadata
              }
            ],
            optSession(session)
          );

          return { granted: true, deduplicated: false, transaction: tx, balance };
        } catch (err) {
          if (err.code === 11000) {
            if (!session) {
              // Standalone fallback compensation: revert optimistic credit increment before returning existing tx
              await Subscription.findOneAndUpdate(
                { _id: subscriptionDoc._id, purchasedImageCredits: { $gte: creditsToAdd } },
                { $inc: { purchasedImageCredits: -creditsToAdd } }
              ).catch(() => {});
            }
            const dedupTx = await ImageCreditTransaction.findOne(
              {
                userId,
                $or: [
                  ...(cleanKey ? [{ idempotencyKey: cleanKey }] : []),
                  ...(cleanPaymentId
                    ? [{ razorpayPaymentId: cleanPaymentId, transactionType: CREDIT_TRANSACTION_TYPES.PURCHASE }]
                    : [])
                ]
              },
              null,
              optSession(session)
            );
            if (dedupTx) {
              const latestSub = await Subscription.findById(subscriptionDoc._id, null, optSession(session));
              return {
                granted: true,
                deduplicated: true,
                transaction: dedupTx,
                balance: buildCreditBalanceSnapshot({
                  usageDoc,
                  subscriptionDoc: latestSub || subscriptionDoc,
                  period
                })
              };
            }
          }
          throw err;
        }
      });
    });
  }

  /**
   * Admin/system credit balance adjustment guarded cleanly against negative balances.
   */
  async adjustCredits({
    userId,
    creditPool,
    delta,
    idempotencyKey = null,
    reason = 'Manual credit balance adjustment',
    actorUserId = null,
    metadata = {}
  }) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    if (![CREDIT_POOLS.INCLUDED, CREDIT_POOLS.PURCHASED].includes(creditPool)) {
      throw createCreditError(
        'creditPool must be either included or purchased.',
        'INVALID_CREDIT_POOL',
        400
      );
    }
    const parsedDelta = Number(delta);
    if (!Number.isInteger(parsedDelta) || parsedDelta === 0) {
      throw createCreditError(
        'Adjustment delta must be a non-zero whole integer.',
        'INVALID_CREDIT_DELTA',
        400
      );
    }

    const cleanKey = normalizeIdempotencyKey(idempotencyKey);

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingTx = await ImageCreditTransaction.findOne({ userId, idempotencyKey: cleanKey });
        if (existingTx) {
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            adjusted: true,
            deduplicated: true,
            transaction: existingTx,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }
      }

      const { usageDoc, subscriptionDoc, period } =
        await this._ensureCycleAndSubscription(userId, { recoverStale: true });

      let updatedUsage = usageDoc;
      let updatedSub = subscriptionDoc;

      if (creditPool === CREDIT_POOLS.INCLUDED) {
        if (parsedDelta < 0) {
          const deduct = Math.abs(parsedDelta);
          updatedUsage = await UserUsage.findOneAndUpdate(
            {
              _id: usageDoc._id,
              $expr: {
                $lte: [
                  {
                    $add: ['$includedImageCreditsUsed', '$includedImageCreditsReserved', deduct]
                  },
                  '$includedImageCreditsTotal'
                ]
              }
            },
            { $inc: { includedImageCreditsTotal: parsedDelta } },
            { returnDocument: 'after' }
          );
          if (!updatedUsage) {
            throw createCreditError(
              'Adjustment would reduce included image credits below used/reserved balance.',
              'NEGATIVE_BALANCE_NOT_ALLOWED',
              409
            );
          }
        } else {
          updatedUsage = await UserUsage.findOneAndUpdate(
            { _id: usageDoc._id },
            { $inc: { includedImageCreditsTotal: parsedDelta } },
            { returnDocument: 'after' }
          );
        }
      } else if (parsedDelta < 0) {
        const deduct = Math.abs(parsedDelta);
        updatedSub = await Subscription.findOneAndUpdate(
          {
            _id: subscriptionDoc._id,
            $expr: {
              $lte: [
                { $add: ['$purchasedImageCreditsReserved', deduct] },
                '$purchasedImageCredits'
              ]
            }
          },
          { $inc: { purchasedImageCredits: parsedDelta } },
          { returnDocument: 'after' }
        );
        if (!updatedSub) {
          throw createCreditError(
            'Adjustment would reduce purchased image credits below reserved or zero balance.',
            'NEGATIVE_BALANCE_NOT_ALLOWED',
            409
          );
        }
      } else {
        updatedSub = await Subscription.findOneAndUpdate(
          { _id: subscriptionDoc._id },
          { $inc: { purchasedImageCredits: parsedDelta } },
          { returnDocument: 'after' }
        );
      }

      const balance = buildCreditBalanceSnapshot({
        usageDoc: updatedUsage,
        subscriptionDoc: updatedSub,
        period
      });

      const tx = await ImageCreditTransaction.create({
        userId,
        subscriptionId: updatedSub._id,
        usageId: updatedUsage._id,
        transactionType: CREDIT_TRANSACTION_TYPES.ADJUSTMENT,
        creditPool,
        status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
        amount: Math.abs(parsedDelta),
        includedAmount: creditPool === CREDIT_POOLS.INCLUDED ? Math.abs(parsedDelta) : 0,
        purchasedAmount: creditPool === CREDIT_POOLS.PURCHASED ? Math.abs(parsedDelta) : 0,
        includedDelta: creditPool === CREDIT_POOLS.INCLUDED ? parsedDelta : 0,
        purchasedDelta: creditPool === CREDIT_POOLS.PURCHASED ? parsedDelta : 0,
        includedRemainingAfter: balance.included.remaining,
        purchasedRemainingAfter: balance.purchased.remaining,
        totalRemainingAfter: balance.totalRemaining,
        idempotencyKey: cleanKey,
        reason,
        actorUserId,
        metadata
      });

      return { adjusted: true, deduplicated: false, transaction: tx, balance };
    });
  }

  /**
   * Atomically reserve image credits before executing image generation.
   * Consumes monthly included credits first, followed by purchased credits.
   * Safe under multi-instance concurrency and idempotent per `(userId, idempotencyKey)`.
   */
  async reserveCredits({
    userId,
    amount = 1,
    websiteId = null,
    idempotencyKey = null,
    ttlMs = DEFAULT_RESERVATION_TTL_MS,
    reason = 'Reserve image credits for visual generation',
    metadata = {}
  }) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const requested = assertPositiveInt(amount, 'amount');
    const cleanKey = normalizeIdempotencyKey(idempotencyKey);
    const expiresAt =
      Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
        ? new Date(Date.now() + Number(ttlMs))
        : new Date(Date.now() + DEFAULT_RESERVATION_TTL_MS);

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingReservation = await ImageCreditTransaction.findOne({
          userId,
          idempotencyKey: cleanKey
        });
        if (existingReservation) {
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            reserved: existingReservation.status === CREDIT_TRANSACTION_STATUSES.RESERVED,
            deduplicated: true,
            reservation: existingReservation,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }
      }

      const { usageDoc, subscriptionDoc, period, plan } =
        await this._ensureCycleAndSubscription(userId, { recoverStale: true });

      return runWithOptionalTransaction(async (session) => {
        const currentUsage =
          (await UserUsage.findById(usageDoc._id, null, optSession(session))) || usageDoc;
        const currentSub =
          (await Subscription.findById(subscriptionDoc._id, null, optSession(session))) ||
          subscriptionDoc;

        const preSnap = buildCreditBalanceSnapshot({
          usageDoc: currentUsage,
          subscriptionDoc: currentSub,
          period
        });

        if (preSnap.totalRemaining < requested) {
          throw createCreditError(
            `Insufficient image credits. Available: ${preSnap.totalRemaining} (Included: ${preSnap.included.remaining}, Purchased: ${preSnap.purchased.remaining}), Required: ${requested}.`,
            'INSUFFICIENT_IMAGE_CREDITS',
            403,
            {
              metric: 'imageCredits',
              plan: plan.id,
              remaining: preSnap.totalRemaining,
              requested,
              includedRemaining: preSnap.included.remaining,
              purchasedRemaining: preSnap.purchased.remaining
            }
          );
        }

        const takeIncluded = Math.min(requested, preSnap.included.remaining);
        const takePurchased = requested - takeIncluded;

        let updatedUsage = currentUsage;
        let updatedSub = currentSub;

        if (takeIncluded > 0) {
          updatedUsage = await UserUsage.findOneAndUpdate(
            {
              _id: currentUsage._id,
              $expr: {
                $lte: [
                  {
                    $add: [
                      '$includedImageCreditsUsed',
                      '$includedImageCreditsReserved',
                      takeIncluded
                    ]
                  },
                  '$includedImageCreditsTotal'
                ]
              }
            },
            { $inc: { includedImageCreditsReserved: takeIncluded } },
            { returnDocument: 'after', ...optSession(session) }
          );

          if (!updatedUsage) {
            throw createCreditError(
              'Unable to reserve monthly included image credits due to insufficient available balance.',
              'INSUFFICIENT_IMAGE_CREDITS',
              403,
              { metric: 'imageCredits', requested }
            );
          }
        }

        if (takePurchased > 0) {
          updatedSub = await Subscription.findOneAndUpdate(
            {
              _id: currentSub._id,
              $expr: {
                $lte: [
                  { $add: ['$purchasedImageCreditsReserved', takePurchased] },
                  '$purchasedImageCredits'
                ]
              }
            },
            { $inc: { purchasedImageCreditsReserved: takePurchased } },
            { returnDocument: 'after', ...optSession(session) }
          );

          if (!updatedSub) {
            if (takeIncluded > 0 && !session) {
              await UserUsage.findOneAndUpdate(
                { _id: currentUsage._id, includedImageCreditsReserved: { $gte: takeIncluded } },
                { $inc: { includedImageCreditsReserved: -takeIncluded } }
              ).catch(() => {});
            }
            throw createCreditError(
              'Unable to reserve purchased image credits due to insufficient available balance.',
              'INSUFFICIENT_IMAGE_CREDITS',
              403,
              { metric: 'imageCredits', requested }
            );
          }
        }

        const postSnap = buildCreditBalanceSnapshot({
          usageDoc: updatedUsage,
          subscriptionDoc: updatedSub,
          period
        });

        try {
          const createdArr = await ImageCreditTransaction.create(
            [
              {
                userId,
                websiteId: websiteId || null,
                subscriptionId: updatedSub._id,
                usageId: updatedUsage._id,
                transactionType: CREDIT_TRANSACTION_TYPES.RESERVATION,
                creditPool: resolvePoolLabel(takeIncluded, takePurchased),
                status: CREDIT_TRANSACTION_STATUSES.RESERVED,
                amount: requested,
                includedAmount: takeIncluded,
                purchasedAmount: takePurchased,
                includedDelta: -takeIncluded,
                purchasedDelta: -takePurchased,
                includedRemainingAfter: postSnap.included.remaining,
                purchasedRemainingAfter: postSnap.purchased.remaining,
                totalRemainingAfter: postSnap.totalRemaining,
                idempotencyKey: cleanKey,
                includedSettled: false,
                purchasedSettled: false,
                expiresAt,
                reason,
                metadata
              }
            ],
            optSession(session)
          );

          return {
            reserved: true,
            deduplicated: false,
            reservation: createdArr[0],
            balance: postSnap
          };
        } catch (err) {
          if (!session) {
            if (takeIncluded > 0) {
              await UserUsage.findOneAndUpdate(
                { _id: currentUsage._id, includedImageCreditsReserved: { $gte: takeIncluded } },
                { $inc: { includedImageCreditsReserved: -takeIncluded } }
              ).catch(() => {});
            }
            if (takePurchased > 0) {
              await Subscription.findOneAndUpdate(
                { _id: currentSub._id, purchasedImageCreditsReserved: { $gte: takePurchased } },
                { $inc: { purchasedImageCreditsReserved: -takePurchased } }
              ).catch(() => {});
            }
          }

          if (err.code === 11000 && cleanKey) {
            const existing = await ImageCreditTransaction.findOne({
              userId,
              idempotencyKey: cleanKey
            });
            if (existing) {
              const { usageDoc: curU, subscriptionDoc: curS, period: curP } =
                await this._ensureCycleAndSubscription(userId);
              return {
                reserved: existing.status === CREDIT_TRANSACTION_STATUSES.RESERVED,
                deduplicated: true,
                reservation: existing,
                balance: buildCreditBalanceSnapshot({ usageDoc: curU, subscriptionDoc: curS, period: curP })
              };
            }
          }
          throw err;
        }
      });
    });
  }

  /**
   * Recoverably confirm a reserved image-credit hold (supports full or partial image success).
   * Included credits stay consumed before purchased credits; unused remainder is refunded.
   */
  async confirmReservation({
    reservationId,
    userId: expectedUserId = null,
    confirmedAmount = null,
    idempotencyKey = null,
    reason = 'Confirm consumed image credits',
    metadata = {}
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(reservationId || ''))) {
      throw createCreditError('Valid reservationId is required.', 'INVALID_RESERVATION_ID', 400);
    }

    const resRecord = await ImageCreditTransaction.findById(reservationId);
    if (
      !resRecord ||
      resRecord.transactionType !== CREDIT_TRANSACTION_TYPES.RESERVATION ||
      (expectedUserId && String(resRecord.userId) !== String(expectedUserId))
    ) {
      throw createCreditError('Credit reservation not found.', 'RESERVATION_NOT_FOUND', 404);
    }

    const userId = resRecord.userId;
    const cleanKey = normalizeIdempotencyKey(idempotencyKey);

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingConfirm = await ImageCreditTransaction.findOne({
          userId,
          idempotencyKey: cleanKey
        });
        if (existingConfirm) {
          const latestRes = await ImageCreditTransaction.findById(reservationId);
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            confirmed: true,
            deduplicated: true,
            reservation: latestRes,
            deductionTransaction: existingConfirm,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }
      }

      const freshRes = await ImageCreditTransaction.findById(reservationId);

      // Resume interrupted confirming/releasing crash state cleanly
      if (
        freshRes.status === CREDIT_TRANSACTION_STATUSES.CONFIRMING ||
        freshRes.status === CREDIT_TRANSACTION_STATUSES.RELEASING
      ) {
        const resumed = await runWithOptionalTransaction(async (session) =>
          this._settleClaimedReservation(freshRes, { reason, cleanKey, metadata, session })
        );
        return {
          confirmed: resumed.reservation?.status !== CREDIT_TRANSACTION_STATUSES.RELEASED,
          deduplicated: false,
          recovered: true,
          reservation: resumed.reservation,
          deductionTransaction: resumed.deductionTransaction,
          partialRefundTransaction:
            resumed.reservation?.releasedAmount > 0 ? resumed.refundTransaction : null,
          balance: resumed.balance
        };
      }

      if (freshRes.status !== CREDIT_TRANSACTION_STATUSES.RESERVED) {
        const { usageDoc, subscriptionDoc, period } =
          await this._ensureCycleAndSubscription(userId);
        return {
          confirmed:
            freshRes.status === CREDIT_TRANSACTION_STATUSES.CONFIRMED ||
            freshRes.status === CREDIT_TRANSACTION_STATUSES.PARTIALLY_CONFIRMED,
          deduplicated: true,
          reservation: freshRes,
          balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
        };
      }

      const finalConfirmed =
        confirmedAmount === null || confirmedAmount === undefined
          ? freshRes.amount
          : Number(confirmedAmount);

      if (!Number.isInteger(finalConfirmed) || finalConfirmed < 0 || finalConfirmed > freshRes.amount) {
        throw createCreditError(
          `confirmedAmount must be an integer between 0 and ${freshRes.amount}.`,
          'INVALID_CONFIRMED_AMOUNT',
          400
        );
      }

      if (finalConfirmed === 0) {
        return this.releaseReservation({
          reservationId,
          userId,
          idempotencyKey: cleanKey,
          reason: reason || 'Zero images generated; released full reservation',
          metadata
        });
      }

      // Included credits always consumed before purchased credits
      const useIncluded = Math.min(finalConfirmed, freshRes.includedAmount);
      const usePurchased = finalConfirmed - useIncluded;
      const relIncluded = freshRes.includedAmount - useIncluded;
      const relPurchased = freshRes.purchasedAmount - usePurchased;
      const releasedAmount = relIncluded + relPurchased;

      return runWithOptionalTransaction(async (session) => {
        const claimed = await ImageCreditTransaction.findOneAndUpdate(
          {
            _id: freshRes._id,
            transactionType: CREDIT_TRANSACTION_TYPES.RESERVATION,
            status: CREDIT_TRANSACTION_STATUSES.RESERVED
          },
          {
            $set: {
              status: CREDIT_TRANSACTION_STATUSES.CONFIRMING,
              confirmedAmount: finalConfirmed,
              confirmedIncludedAmount: useIncluded,
              confirmedPurchasedAmount: usePurchased,
              releasedAmount,
              releasedIncludedAmount: relIncluded,
              releasedPurchasedAmount: relPurchased,
              includedSettled: freshRes.includedAmount === 0,
              purchasedSettled: freshRes.purchasedAmount === 0
            }
          },
          { returnDocument: 'after', ...optSession(session) }
        );

        if (!claimed) {
          const latestRes = await ImageCreditTransaction.findById(reservationId, null, optSession(session));
          if (latestRes?.status === CREDIT_TRANSACTION_STATUSES.CONFIRMING) {
            const resumed = await this._settleClaimedReservation(latestRes, {
              reason,
              cleanKey,
              metadata,
              session
            });
            return {
              confirmed: true,
              deduplicated: false,
              recovered: true,
              reservation: resumed.reservation,
              deductionTransaction: resumed.deductionTransaction,
              partialRefundTransaction:
                resumed.reservation?.releasedAmount > 0 ? resumed.refundTransaction : null,
              balance: resumed.balance
            };
          }
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            confirmed:
              latestRes?.status === CREDIT_TRANSACTION_STATUSES.CONFIRMED ||
              latestRes?.status === CREDIT_TRANSACTION_STATUSES.PARTIALLY_CONFIRMED,
            deduplicated: true,
            reservation: latestRes,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }

        const settled = await this._settleClaimedReservation(claimed, {
          reason,
          cleanKey,
          metadata,
          session
        });

        return {
          confirmed: true,
          deduplicated: false,
          reservation: settled.reservation,
          deductionTransaction: settled.deductionTransaction,
          partialRefundTransaction: settled.refundTransaction,
          balance: settled.balance
        };
      });
    });
  }

  /**
   * Recoverably release a pending reservation completely when generation fails, times out, or is aborted.
   * Idempotent per `(userId, idempotencyKey)` and strictly prevents negative reserved counters.
   */
  async releaseReservation({
    reservationId,
    userId: expectedUserId = null,
    idempotencyKey = null,
    reason = 'Image generation failed or cancelled',
    metadata = {}
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(reservationId || ''))) {
      throw createCreditError('Valid reservationId is required.', 'INVALID_RESERVATION_ID', 400);
    }

    const resRecord = await ImageCreditTransaction.findById(reservationId);
    if (
      !resRecord ||
      resRecord.transactionType !== CREDIT_TRANSACTION_TYPES.RESERVATION ||
      (expectedUserId && String(resRecord.userId) !== String(expectedUserId))
    ) {
      throw createCreditError('Credit reservation not found.', 'RESERVATION_NOT_FOUND', 404);
    }

    const userId = resRecord.userId;
    const cleanKey = normalizeIdempotencyKey(idempotencyKey);

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingRel = await ImageCreditTransaction.findOne({ userId, idempotencyKey: cleanKey });
        if (existingRel) {
          const latestRes = await ImageCreditTransaction.findById(reservationId);
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            released: true,
            deduplicated: true,
            reservation: latestRes,
            refundTransaction: existingRel,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }
      }

      const freshRes = await ImageCreditTransaction.findById(reservationId);

      if (freshRes.status === CREDIT_TRANSACTION_STATUSES.RELEASING) {
        const resumed = await runWithOptionalTransaction(async (session) =>
          this._settleClaimedReservation(freshRes, { reason, cleanKey, metadata, session })
        );
        return {
          released: true,
          deduplicated: false,
          recovered: true,
          reservation: resumed.reservation,
          refundTransaction: resumed.refundTransaction,
          balance: resumed.balance
        };
      }

      if (freshRes.status !== CREDIT_TRANSACTION_STATUSES.RESERVED) {
        const { usageDoc, subscriptionDoc, period } =
          await this._ensureCycleAndSubscription(userId);
        return {
          released: freshRes.status === CREDIT_TRANSACTION_STATUSES.RELEASED,
          deduplicated: true,
          reservation: freshRes,
          balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
        };
      }

      return runWithOptionalTransaction(async (session) => {
        const claimed = await ImageCreditTransaction.findOneAndUpdate(
          {
            _id: freshRes._id,
            transactionType: CREDIT_TRANSACTION_TYPES.RESERVATION,
            status: CREDIT_TRANSACTION_STATUSES.RESERVED
          },
          {
            $set: {
              status: CREDIT_TRANSACTION_STATUSES.RELEASING,
              releasedAmount: freshRes.amount,
              releasedIncludedAmount: freshRes.includedAmount,
              releasedPurchasedAmount: freshRes.purchasedAmount,
              includedSettled: freshRes.includedAmount === 0,
              purchasedSettled: freshRes.purchasedAmount === 0
            }
          },
          { returnDocument: 'after', ...optSession(session) }
        );

        if (!claimed) {
          const latestRes = await ImageCreditTransaction.findById(reservationId, null, optSession(session));
          if (latestRes?.status === CREDIT_TRANSACTION_STATUSES.RELEASING) {
            const resumed = await this._settleClaimedReservation(latestRes, {
              reason,
              cleanKey,
              metadata,
              session
            });
            return {
              released: true,
              deduplicated: false,
              recovered: true,
              reservation: resumed.reservation,
              refundTransaction: resumed.refundTransaction,
              balance: resumed.balance
            };
          }
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            released: latestRes?.status === CREDIT_TRANSACTION_STATUSES.RELEASED,
            deduplicated: true,
            reservation: latestRes,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }

        const settled = await this._settleClaimedReservation(claimed, {
          reason,
          cleanKey,
          metadata,
          session
        });

        return {
          released: true,
          deduplicated: false,
          reservation: settled.reservation,
          refundTransaction: settled.refundTransaction,
          balance: settled.balance
        };
      });
    });
  }

  /**
   * Refund credits after a confirmed deduction.
   * Always restores purchased credits regardless of cycle rollover; monthly included credits
   * can only be refunded if they belong to the user's current active billing period (prevents
   * misleading refund ledger entries for expired monthly allowances).
   */
  async refundConfirmedCredits({
    userId,
    sourceTransactionId,
    amount = null,
    idempotencyKey = null,
    reason = 'Post-confirmation image generation refund',
    actorUserId = null,
    metadata = {}
  }) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    if (!mongoose.Types.ObjectId.isValid(String(sourceTransactionId || ''))) {
      throw createCreditError('Valid sourceTransactionId is required.', 'INVALID_TRANSACTION_ID', 400);
    }

    const cleanKey = normalizeIdempotencyKey(idempotencyKey);

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existing = await ImageCreditTransaction.findOne({ userId, idempotencyKey: cleanKey });
        if (existing) {
          const { usageDoc, subscriptionDoc, period } =
            await this._ensureCycleAndSubscription(userId);
          return {
            refunded: true,
            deduplicated: true,
            refundTransaction: existing,
            balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
          };
        }
      }

      const sourceTx = await ImageCreditTransaction.findOne({
        _id: sourceTransactionId,
        userId,
        transactionType: CREDIT_TRANSACTION_TYPES.DEDUCTION
      });
      if (!sourceTx) {
        throw createCreditError('Source deduction transaction not found.', 'TRANSACTION_NOT_FOUND', 404);
      }

      const { usageDoc, subscriptionDoc, period } =
        await this._ensureCycleAndSubscription(userId);

      const priorRefunds = await ImageCreditTransaction.find({
        userId,
        parentTransactionId: sourceTx._id,
        transactionType: CREDIT_TRANSACTION_TYPES.REFUND
      }).lean();

      const alreadyRefundedPurchased = priorRefunds.reduce(
        (acc, r) => acc + (r.purchasedAmount || 0),
        0
      );
      const alreadyRefundedIncluded = priorRefunds.reduce(
        (acc, r) => acc + (r.includedAmount || 0),
        0
      );

      const refundablePurchased = Math.max(
        0,
        (sourceTx.purchasedAmount || 0) - alreadyRefundedPurchased
      );
      const isActiveIncludedCycle =
        !sourceTx.usageId || String(sourceTx.usageId) === String(usageDoc._id);
      const refundableIncluded = isActiveIncludedCycle
        ? Math.max(0, (sourceTx.includedAmount || 0) - alreadyRefundedIncluded)
        : 0;
      const totalRefundable = refundablePurchased + refundableIncluded;

      if (!isActiveIncludedCycle && refundablePurchased === 0 && (sourceTx.includedAmount || 0) > alreadyRefundedIncluded) {
        throw createCreditError(
          'Monthly included credits from an expired billing cycle cannot be refunded after cycle rollover.',
          'INCLUDED_CREDIT_CYCLE_EXPIRED',
          409
        );
      }

      const requestedRefund =
        amount === null || amount === undefined ? totalRefundable : assertPositiveInt(amount, 'amount');

      if (totalRefundable <= 0 || requestedRefund > totalRefundable) {
        throw createCreditError(
          `Refund amount (${requestedRefund}) exceeds remaining refundable amount (${totalRefundable}).`,
          'REFUND_LIMIT_EXCEEDED',
          409
        );
      }

      // Restore permanent purchased credits first
      const givePurchased = Math.min(requestedRefund, refundablePurchased);
      const giveIncluded = requestedRefund - givePurchased;

      return runWithOptionalTransaction(async (session) => {
        let updatedUsage = usageDoc;
        let updatedSub = subscriptionDoc;

        if (givePurchased > 0) {
          updatedSub = await Subscription.findOneAndUpdate(
            { _id: subscriptionDoc._id },
            { $inc: { purchasedImageCredits: givePurchased } },
            { returnDocument: 'after', ...optSession(session) }
          );
        }

        if (giveIncluded > 0) {
          updatedUsage = await UserUsage.findOneAndUpdate(
            {
              _id: usageDoc._id,
              includedImageCreditsUsed: { $gte: giveIncluded }
            },
            { $inc: { includedImageCreditsUsed: -giveIncluded } },
            { returnDocument: 'after', ...optSession(session) }
          );
          if (!updatedUsage) {
            if (givePurchased > 0 && !session) {
              await Subscription.findOneAndUpdate(
                { _id: subscriptionDoc._id, purchasedImageCredits: { $gte: givePurchased } },
                { $inc: { purchasedImageCredits: -givePurchased } }
              ).catch(() => {});
            }
            throw createCreditError(
              'Unable to restore monthly included image credits cleanly.',
              'REFUND_STATE_CONFLICT',
              409
            );
          }
        }

        const postSnap = buildCreditBalanceSnapshot({
          usageDoc: updatedUsage,
          subscriptionDoc: updatedSub,
          period
        });

        const createdArr = await ImageCreditTransaction.create(
          [
            {
              userId,
              websiteId: sourceTx.websiteId || null,
              subscriptionId: updatedSub._id,
              usageId: updatedUsage._id,
              parentTransactionId: sourceTx._id,
              transactionType: CREDIT_TRANSACTION_TYPES.REFUND,
              creditPool: resolvePoolLabel(giveIncluded, givePurchased),
              status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
              amount: requestedRefund,
              includedAmount: giveIncluded,
              purchasedAmount: givePurchased,
              releasedAmount: requestedRefund,
              includedDelta: giveIncluded,
              purchasedDelta: givePurchased,
              includedRemainingAfter: postSnap.included.remaining,
              purchasedRemainingAfter: postSnap.purchased.remaining,
              totalRemainingAfter: postSnap.totalRemaining,
              idempotencyKey: cleanKey,
              reason,
              actorUserId,
              metadata
            }
          ],
          optSession(session)
        );

        return {
          refunded: true,
          deduplicated: false,
          refundTransaction: createdArr[0],
          balance: postSnap
        };
      });
    });
  }

  /**
   * Retrieve paginated image-credit transaction history strictly scoped to authenticated userId.
   */
  async getTransactions(userId, { limit = 50, offset = 0 } = {}) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    return ImageCreditTransaction.find({ userId })
      .sort({ createdAt: -1 })
      .skip(safeOffset)
      .limit(safeLimit)
      .lean();
  }
}

export const imageCreditService = new ImageCreditService();
export default imageCreditService;
