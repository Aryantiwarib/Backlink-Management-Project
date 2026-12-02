import mongoose from 'mongoose';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import ImageCreditTransaction, {
  CREDIT_POOLS,
  CREDIT_TRANSACTION_STATUSES,
  CREDIT_TRANSACTION_TYPES
} from '../models/ImageCreditTransaction.js';
import { getIncludedMonthlyImageCredits } from '../config/plans.js';
import { subscriptionService } from './subscriptionService.js';
import { usageService } from './usageService.js';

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

export class ImageCreditService {
  /**
   * Ensure current monthly cycle usage record has any env-configured included credits initialized
   * without overwriting higher explicit grants or resetting usage counters.
   */
  async _ensureCycleAndSubscription(userId) {
    const { usageDoc, period, subscription, plan } =
      await usageService.getOrCreateCurrentUsage(userId);

    const configuredIncluded = getIncludedMonthlyImageCredits(plan.id);
    let freshUsage = usageDoc;

    if (configuredIncluded > 0 && (usageDoc.includedImageCreditsTotal || 0) === 0) {
      const cycleKey = `cycle_grant:${userId}:${new Date(period.start).toISOString()}:${new Date(period.end).toISOString()}`;
      const existingCycleGrant = await ImageCreditTransaction.findOne({ idempotencyKey: cycleKey });

      if (!existingCycleGrant) {
        const raised = await UserUsage.findOneAndUpdate(
          { _id: usageDoc._id, includedImageCreditsTotal: 0 },
          { $set: { includedImageCreditsTotal: configuredIncluded } },
          { returnDocument: 'after' }
        );
        if (raised) {
          freshUsage = raised;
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
            idempotencyKey: cycleKey,
            reason: `Monthly included image credits for ${plan.name} plan`
          }).catch((err) => {
            if (err.code !== 11000) throw err;
          });
        }
      }
    }

    const freshSub =
      (await Subscription.findById(subscription._id)) || subscription;

    return { usageDoc: freshUsage, subscriptionDoc: freshSub, period, plan };
  }

  /**
   * Read authoritative separated included & purchased image-credit balances.
   */
  async getBalance(userId) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const { usageDoc, subscriptionDoc, period, plan } =
      await this._ensureCycleAndSubscription(userId);
    const balance = buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period });
    return {
      plan: { id: plan.id, name: plan.name },
      ...balance
    };
  }

  /**
   * Grant monthly included image credits for the user's active billing period (idempotent).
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
    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingTx = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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
   * Grant purchased image credits to user's persistent Subscription balance (idempotent).
   */
  async grantPurchasedCredits({
    userId,
    amount,
    idempotencyKey = null,
    reason = 'Image credit pack purchase',
    actorUserId = null,
    metadata = {}
  }) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const creditsToAdd = assertPositiveInt(amount, 'amount');
    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingTx = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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

      const updatedSub = await Subscription.findOneAndUpdate(
        { _id: subscriptionDoc._id },
        { $inc: { purchasedImageCredits: creditsToAdd } },
        { returnDocument: 'after' }
      );

      const balance = buildCreditBalanceSnapshot({
        usageDoc,
        subscriptionDoc: updatedSub,
        period
      });

      const tx = await ImageCreditTransaction.create({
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
        reason,
        actorUserId,
        metadata
      });

      return { granted: true, deduplicated: false, transaction: tx, balance };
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

    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingTx = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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
        await this._ensureCycleAndSubscription(userId);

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
   * Safe under concurrent calls and idempotent on `idempotencyKey`.
   */
  async reserveCredits({
    userId,
    amount = 1,
    websiteId = null,
    idempotencyKey = null,
    reason = 'Reserve image credits for visual generation',
    metadata = {}
  }) {
    if (!userId) {
      throw createCreditError('Authentication required.', 'UNAUTHORIZED', 401);
    }
    const requested = assertPositiveInt(amount, 'amount');
    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingReservation = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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
        await this._ensureCycleAndSubscription(userId);
      const preSnap = buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period });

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

      let updatedUsage = usageDoc;
      let updatedSub = subscriptionDoc;

      if (takeIncluded > 0) {
        updatedUsage = await UserUsage.findOneAndUpdate(
          {
            _id: usageDoc._id,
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
          { returnDocument: 'after' }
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
            _id: subscriptionDoc._id,
            $expr: {
              $lte: [
                { $add: ['$purchasedImageCreditsReserved', takePurchased] },
                '$purchasedImageCredits'
              ]
            }
          },
          { $inc: { purchasedImageCreditsReserved: takePurchased } },
          { returnDocument: 'after' }
        );

        if (!updatedSub) {
          if (takeIncluded > 0) {
            await UserUsage.findOneAndUpdate(
              { _id: usageDoc._id, includedImageCreditsReserved: { $gte: takeIncluded } },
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
        const reservation = await ImageCreditTransaction.create({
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
          reason,
          metadata
        });

        return {
          reserved: true,
          deduplicated: false,
          reservation,
          balance: postSnap
        };
      } catch (err) {
        if (takeIncluded > 0) {
          await UserUsage.findOneAndUpdate(
            { _id: usageDoc._id, includedImageCreditsReserved: { $gte: takeIncluded } },
            { $inc: { includedImageCreditsReserved: -takeIncluded } }
          ).catch(() => {});
        }
        if (takePurchased > 0) {
          await Subscription.findOneAndUpdate(
            { _id: subscriptionDoc._id, purchasedImageCreditsReserved: { $gte: takePurchased } },
            { $inc: { purchasedImageCreditsReserved: -takePurchased } }
          ).catch(() => {});
        }

        if (err.code === 11000 && cleanKey) {
          const existing = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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
  }

  /**
   * Confirm a reserved image-credit hold (supports full OR partial image success).
   * Included credits stay consumed before purchased credits; any unconfirmed remainder
   * is released back to its originating pool and logged as a refund.
   */
  async confirmReservation({
    reservationId,
    confirmedAmount = null,
    idempotencyKey = null,
    reason = 'Confirm consumed image credits',
    metadata = {}
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(reservationId || ''))) {
      throw createCreditError('Valid reservationId is required.', 'INVALID_RESERVATION_ID', 400);
    }

    const resRecord = await ImageCreditTransaction.findById(reservationId);
    if (!resRecord || resRecord.transactionType !== CREDIT_TRANSACTION_TYPES.RESERVATION) {
      throw createCreditError('Credit reservation not found.', 'RESERVATION_NOT_FOUND', 404);
    }

    const userId = resRecord.userId;
    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingConfirm = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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

      const targetStatus =
        releasedAmount > 0
          ? CREDIT_TRANSACTION_STATUSES.PARTIALLY_CONFIRMED
          : CREDIT_TRANSACTION_STATUSES.CONFIRMED;

      const claimed = await ImageCreditTransaction.findOneAndUpdate(
        {
          _id: freshRes._id,
          transactionType: CREDIT_TRANSACTION_TYPES.RESERVATION,
          status: CREDIT_TRANSACTION_STATUSES.RESERVED
        },
        {
          $set: {
            status: targetStatus,
            confirmedAmount: finalConfirmed,
            confirmedIncludedAmount: useIncluded,
            confirmedPurchasedAmount: usePurchased,
            releasedAmount,
            releasedIncludedAmount: relIncluded,
            releasedPurchasedAmount: relPurchased
          }
        },
        { returnDocument: 'after' }
      );

      if (!claimed) {
        const latestRes = await ImageCreditTransaction.findById(reservationId);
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

      const { usageDoc, subscriptionDoc, period } =
        await this._ensureCycleAndSubscription(userId);
      let updatedUsage = usageDoc;
      let updatedSub = subscriptionDoc;

      if (freshRes.includedAmount > 0) {
        updatedUsage = await UserUsage.findOneAndUpdate(
          {
            _id: freshRes.usageId || usageDoc._id,
            includedImageCreditsReserved: { $gte: freshRes.includedAmount }
          },
          {
            $inc: {
              includedImageCreditsReserved: -freshRes.includedAmount,
              includedImageCreditsUsed: useIncluded
            }
          },
          { returnDocument: 'after' }
        );
      }

      if (freshRes.purchasedAmount > 0) {
        updatedSub = await Subscription.findOneAndUpdate(
          {
            _id: freshRes.subscriptionId || subscriptionDoc._id,
            purchasedImageCreditsReserved: { $gte: freshRes.purchasedAmount },
            purchasedImageCredits: { $gte: usePurchased }
          },
          {
            $inc: {
              purchasedImageCreditsReserved: -freshRes.purchasedAmount,
              purchasedImageCredits: -usePurchased
            }
          },
          { returnDocument: 'after' }
        );
      }

      const postSnap = buildCreditBalanceSnapshot({
        usageDoc: updatedUsage || usageDoc,
        subscriptionDoc: updatedSub || subscriptionDoc,
        period
      });

      const deductionTx = await ImageCreditTransaction.create({
        userId,
        websiteId: claimed.websiteId || null,
        subscriptionId: (updatedSub || subscriptionDoc)._id,
        usageId: (updatedUsage || usageDoc)._id,
        parentTransactionId: claimed._id,
        transactionType: CREDIT_TRANSACTION_TYPES.DEDUCTION,
        creditPool: resolvePoolLabel(useIncluded, usePurchased),
        status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
        amount: finalConfirmed,
        includedAmount: useIncluded,
        purchasedAmount: usePurchased,
        confirmedAmount: finalConfirmed,
        includedDelta: -useIncluded,
        purchasedDelta: -usePurchased,
        includedRemainingAfter: postSnap.included.remaining,
        purchasedRemainingAfter: postSnap.purchased.remaining,
        totalRemainingAfter: postSnap.totalRemaining,
        idempotencyKey: cleanKey,
        reason,
        metadata
      });

      let partialRefundTx = null;
      if (releasedAmount > 0) {
        partialRefundTx = await ImageCreditTransaction.create({
          userId,
          websiteId: claimed.websiteId || null,
          subscriptionId: (updatedSub || subscriptionDoc)._id,
          usageId: (updatedUsage || usageDoc)._id,
          parentTransactionId: claimed._id,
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
          idempotencyKey: cleanKey ? `${cleanKey}:partial_refund` : null,
          reason: `Partial unused image credits refunded (${releasedAmount} of ${claimed.amount})`,
          metadata
        }).catch((err) => {
          if (err.code === 11000) return null;
          throw err;
        });
      }

      return {
        confirmed: true,
        deduplicated: false,
        reservation: claimed,
        deductionTransaction: deductionTx,
        partialRefundTransaction: partialRefundTx,
        balance: postSnap
      };
    });
  }

  /**
   * Release a pending reservation completely when generation fails or is aborted.
   * Idempotent and strictly prevents negative reserved counters.
   */
  async releaseReservation({
    reservationId,
    idempotencyKey = null,
    reason = 'Image generation failed or cancelled',
    metadata = {}
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(reservationId || ''))) {
      throw createCreditError('Valid reservationId is required.', 'INVALID_RESERVATION_ID', 400);
    }

    const resRecord = await ImageCreditTransaction.findById(reservationId);
    if (!resRecord || resRecord.transactionType !== CREDIT_TRANSACTION_TYPES.RESERVATION) {
      throw createCreditError('Credit reservation not found.', 'RESERVATION_NOT_FOUND', 404);
    }

    const userId = resRecord.userId;
    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existingRel = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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

      const claimed = await ImageCreditTransaction.findOneAndUpdate(
        {
          _id: resRecord._id,
          transactionType: CREDIT_TRANSACTION_TYPES.RESERVATION,
          status: CREDIT_TRANSACTION_STATUSES.RESERVED
        },
        {
          $set: {
            status: CREDIT_TRANSACTION_STATUSES.RELEASED,
            releasedAmount: resRecord.amount,
            releasedIncludedAmount: resRecord.includedAmount,
            releasedPurchasedAmount: resRecord.purchasedAmount
          }
        },
        { returnDocument: 'after' }
      );

      if (!claimed) {
        const latestRes = await ImageCreditTransaction.findById(reservationId);
        const { usageDoc, subscriptionDoc, period } =
          await this._ensureCycleAndSubscription(userId);
        return {
          released: latestRes?.status === CREDIT_TRANSACTION_STATUSES.RELEASED,
          deduplicated: true,
          reservation: latestRes,
          balance: buildCreditBalanceSnapshot({ usageDoc, subscriptionDoc, period })
        };
      }

      const { usageDoc, subscriptionDoc, period } =
        await this._ensureCycleAndSubscription(userId);
      let updatedUsage = usageDoc;
      let updatedSub = subscriptionDoc;

      if (claimed.includedAmount > 0) {
        updatedUsage = await UserUsage.findOneAndUpdate(
          {
            _id: claimed.usageId || usageDoc._id,
            includedImageCreditsReserved: { $gte: claimed.includedAmount }
          },
          { $inc: { includedImageCreditsReserved: -claimed.includedAmount } },
          { returnDocument: 'after' }
        );
      }

      if (claimed.purchasedAmount > 0) {
        updatedSub = await Subscription.findOneAndUpdate(
          {
            _id: claimed.subscriptionId || subscriptionDoc._id,
            purchasedImageCreditsReserved: { $gte: claimed.purchasedAmount }
          },
          { $inc: { purchasedImageCreditsReserved: -claimed.purchasedAmount } },
          { returnDocument: 'after' }
        );
      }

      const postSnap = buildCreditBalanceSnapshot({
        usageDoc: updatedUsage || usageDoc,
        subscriptionDoc: updatedSub || subscriptionDoc,
        period
      });

      const refundTx = await ImageCreditTransaction.create({
        userId,
        websiteId: claimed.websiteId || null,
        subscriptionId: (updatedSub || subscriptionDoc)._id,
        usageId: (updatedUsage || usageDoc)._id,
        parentTransactionId: claimed._id,
        transactionType: CREDIT_TRANSACTION_TYPES.REFUND,
        creditPool: resolvePoolLabel(claimed.includedAmount, claimed.purchasedAmount),
        status: CREDIT_TRANSACTION_STATUSES.COMPLETED,
        amount: claimed.amount,
        includedAmount: claimed.includedAmount,
        purchasedAmount: claimed.purchasedAmount,
        releasedAmount: claimed.amount,
        includedDelta: claimed.includedAmount,
        purchasedDelta: claimed.purchasedAmount,
        includedRemainingAfter: postSnap.included.remaining,
        purchasedRemainingAfter: postSnap.purchased.remaining,
        totalRemainingAfter: postSnap.totalRemaining,
        idempotencyKey: cleanKey,
        reason,
        metadata
      });

      return {
        released: true,
        deduplicated: false,
        reservation: claimed,
        refundTransaction: refundTx,
        balance: postSnap
      };
    });
  }

  /**
   * Refund credits after a confirmed deduction if a downstream step fails cleanly.
   * Restores purchased credits first or exact source pool breakdown without ever making used < 0.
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

    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;

    return withUserCreditLock(userId, async () => {
      if (cleanKey) {
        const existing = await ImageCreditTransaction.findOne({ idempotencyKey: cleanKey });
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

      const priorRefunds = await ImageCreditTransaction.find({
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

      const refundablePurchased = Math.max(0, (sourceTx.purchasedAmount || 0) - alreadyRefundedPurchased);
      const refundableIncluded = Math.max(0, (sourceTx.includedAmount || 0) - alreadyRefundedIncluded);
      const totalRefundable = refundablePurchased + refundableIncluded;

      const requestedRefund =
        amount === null || amount === undefined ? totalRefundable : assertPositiveInt(amount, 'amount');

      if (totalRefundable <= 0 || requestedRefund > totalRefundable) {
        throw createCreditError(
          `Refund amount (${requestedRefund}) exceeds remaining refundable amount (${totalRefundable}).`,
          'REFUND_LIMIT_EXCEEDED',
          409
        );
      }

      // Restore purchased pool first so user retains permanent purchased value
      const givePurchased = Math.min(requestedRefund, refundablePurchased);
      const giveIncluded = requestedRefund - givePurchased;

      const { usageDoc, subscriptionDoc, period } =
        await this._ensureCycleAndSubscription(userId);
      let updatedUsage = usageDoc;
      let updatedSub = subscriptionDoc;

      if (givePurchased > 0) {
        updatedSub = await Subscription.findOneAndUpdate(
          { _id: subscriptionDoc._id },
          { $inc: { purchasedImageCredits: givePurchased } },
          { returnDocument: 'after' }
        );
      }

      if (giveIncluded > 0) {
        updatedUsage = await UserUsage.findOneAndUpdate(
          {
            _id: sourceTx.usageId || usageDoc._id,
            includedImageCreditsUsed: { $gte: giveIncluded }
          },
          { $inc: { includedImageCreditsUsed: -giveIncluded } },
          { returnDocument: 'after' }
        );
        if (!updatedUsage) {
          // If usageDoc rolled to new billing cycle, clamp to 0 safely on old usage record
          updatedUsage = await UserUsage.findById(sourceTx.usageId || usageDoc._id);
        }
      }

      const postSnap = buildCreditBalanceSnapshot({
        usageDoc: updatedUsage || usageDoc,
        subscriptionDoc: updatedSub || subscriptionDoc,
        period
      });

      const refundTx = await ImageCreditTransaction.create({
        userId,
        websiteId: sourceTx.websiteId || null,
        subscriptionId: (updatedSub || subscriptionDoc)._id,
        usageId: (updatedUsage || usageDoc)._id,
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
      });

      return {
        refunded: true,
        deduplicated: false,
        refundTransaction: refundTx,
        balance: postSnap
      };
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
