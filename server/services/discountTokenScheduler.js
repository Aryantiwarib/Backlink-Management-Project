import DiscountToken from '../models/DiscountToken.js';
import { TOKEN_STATUSES } from '../models/DiscountToken.js';
import DiscountTokenRedemption, { REDEMPTION_STATUSES } from '../models/DiscountTokenRedemption.js';
import { subscriptionService } from './subscriptionService.js';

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

    return { expiredEntitlements, expiredTokens };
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
