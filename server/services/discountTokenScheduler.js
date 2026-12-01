import DiscountToken from '../models/DiscountToken.js';
import { TOKEN_STATUSES } from '../models/DiscountToken.js';
import DiscountTokenRedemption, { REDEMPTION_STATUSES } from '../models/DiscountTokenRedemption.js';
import { subscriptionService } from './subscriptionService.js';
import { discountTokenService } from './discountTokenService.js';
import Subscription from '../models/Subscription.js';

let schedulerIntervalId = null;
let isSweepRunning = false;

/**
 * Single idempotent expiry sweep for:
 * 1) Fixed-duration complimentary redemptions whose accessEndsAt <= now (restores Free quotas without touching Razorpay or deleting data)
 * 2) Discount tokens whose optional expiresAt <= now
 */
export async function runComplimentaryExpirySweep(now = new Date()) {
  if (isSweepRunning) {
    return { expiredEntitlements: 0, expiredTokens: 0 };
  }
  isSweepRunning = true;

  let expiredEntitlements = 0;
  let expiredTokens = 0;

  try {
    const tokenRes = await DiscountToken.updateMany(
      { status: TOKEN_STATUSES.ACTIVE, expiresAt: { $ne: null, $lte: now } },
      { $set: { status: TOKEN_STATUSES.EXPIRED } }
    );
    expiredTokens = tokenRes?.modifiedCount || 0;

    const dueRedemptions = await DiscountTokenRedemption.find({
      status: REDEMPTION_STATUSES.ACTIVE,
      durationType: 'fixed',
      accessEndsAt: { $ne: null, $lte: now }
    })
      .limit(50)
      .lean();

    for (const redemption of dueRedemptions) {
      try {
        const sub = await subscriptionService.getOrCreateUserSubscription(redemption.userId);
        const didExpire = await subscriptionService.expireComplimentaryIfDue(sub, now);
        if (didExpire) {
          expiredEntitlements += 1;
        } else {
          // Ensure orphaned active redemption still transitions safely to expired
          await DiscountTokenRedemption.updateOne(
            { _id: redemption._id, status: REDEMPTION_STATUSES.ACTIVE },
            { $set: { status: REDEMPTION_STATUSES.EXPIRED, expiredAt: now } }
          );
        }
      } catch (err) {
        console.error(
          `[DiscountTokenScheduler] Failed expiring redemption ${redemption._id}:`,
          err.message
        );
      }
    }

    if (expiredEntitlements > 0 || expiredTokens > 0) {
      console.log(
        `[DiscountTokenScheduler] Expiry sweep complete: entitlements=${expiredEntitlements}, tokens=${expiredTokens}`
      );
    }

    // Release stale pending_payment partial-token reservations older than 30 minutes whose checkout stayed unpaid
    const staleCutoff = new Date(now.getTime() - 30 * 60 * 1000);
    const staleReservations = await DiscountTokenRedemption.find({
      status: REDEMPTION_STATUSES.PENDING_PAYMENT,
      redeemedAt: { $lte: staleCutoff }
    })
      .limit(50)
      .lean();

    let releasedReservations = 0;
    for (const pending of staleReservations) {
      try {
        const sub = await Subscription.findOne({ userId: pending.userId }).lean();
        const matchesActiveGateway =
          sub?.pendingCheckout?.redemptionId &&
          String(sub.pendingCheckout.redemptionId) === String(pending._id) &&
          ['authenticated', 'pending'].includes(sub.pendingCheckout.status);
        if (!matchesActiveGateway) {
          const res = await discountTokenService.releasePendingTokenReservation({
            redemptionId: pending._id,
            reason: 'pending_checkout_timeout',
            actorRole: 'system'
          });
          if (res?.released) releasedReservations += 1;
        }
      } catch (err) {
        console.error(
          `[DiscountTokenScheduler] Failed releasing stale pending reservation ${pending._id}:`,
          err.message
        );
      }
    }

    return { expiredEntitlements, expiredTokens, releasedReservations };
  } finally {
    isSweepRunning = false;
  }
}

export function startDiscountTokenScheduler(intervalMs = 5 * 60 * 1000) {
  if (schedulerIntervalId) return;
  console.log(
    `[DiscountTokenScheduler] Starting complimentary expiry sweep (every ${intervalMs / 1000}s)...`
  );
  runComplimentaryExpirySweep().catch((err) =>
    console.error('[DiscountTokenScheduler] Startup sweep error:', err.message)
  );
  schedulerIntervalId = setInterval(() => {
    runComplimentaryExpirySweep().catch((err) =>
      console.error('[DiscountTokenScheduler] Scheduled sweep error:', err.message)
    );
  }, intervalMs);
}

export function stopDiscountTokenScheduler() {
  if (schedulerIntervalId) {
    clearInterval(schedulerIntervalId);
    schedulerIntervalId = null;
    console.log('[DiscountTokenScheduler] Scheduler stopped.');
  }
}
