import Subscription from '../models/Subscription.js';
import User from '../models/User.js';
import DiscountTokenRedemption, { REDEMPTION_STATUSES } from '../models/DiscountTokenRedemption.js';
import DiscountTokenAuditLog, { TOKEN_AUDIT_ACTIONS } from '../models/DiscountTokenAuditLog.js';
import {
  PLAN_KEYS,
  SUBSCRIPTION_STATUSES,
  BILLING_CYCLES,
  GATEWAYS,
  SUBSCRIPTION_SOURCES,
  getPlan
} from '../config/plans.js';

/**
 * Calculates deterministic UTC monthly usage window [periodStart, periodEnd]
 * based on the subscription's anchor currentPeriodStart timestamp.
 * Prevents month-drift on 28-31 day boundaries.
 * Handles both monthly and annual subscriptions (annual subscriptions still get monthly quotas).
 *
 * @param {Object} subscription - Subscription document or object with currentPeriodStart
 * @param {Date} [targetDate=new Date()] - Reference date (defaults to now)
 * @returns {{ periodStart: Date, periodEnd: Date }}
 */
export function calculateCurrentUsagePeriod(subscription, targetDate = new Date()) {
  const now = targetDate instanceof Date ? targetDate : new Date(targetDate);
  const anchor = subscription && subscription.currentPeriodStart
    ? new Date(subscription.currentPeriodStart)
    : new Date();

  if (isNaN(anchor.getTime())) {
    throw new Error('Invalid subscription currentPeriodStart date.');
  }

  const anchorDay = anchor.getUTCDate();
  const anchorH = anchor.getUTCHours();
  const anchorM = anchor.getUTCMinutes();
  const anchorS = anchor.getUTCSeconds();
  const anchorMs = anchor.getUTCMilliseconds();

  // Helper to build UTC boundary for month offset from anchor
  function getBoundary(monthOffset) {
    const rawTarget = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + monthOffset, 1));
    const targetY = rawTarget.getUTCFullYear();
    const targetM = rawTarget.getUTCMonth();
    const maxDays = new Date(Date.UTC(targetY, targetM + 1, 0)).getUTCDate();
    const clampedDay = Math.min(anchorDay, maxDays);
    return new Date(Date.UTC(targetY, targetM, clampedDay, anchorH, anchorM, anchorS, anchorMs));
  }

  // Calculate approximate month difference between now and anchor
  const monthDiff = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (now.getUTCMonth() - anchor.getUTCMonth());

  // Check candidate periodStart
  const candidateStart = getBoundary(monthDiff);

  let periodStart;
  let periodEnd;

  if (now.getTime() < candidateStart.getTime()) {
    periodStart = getBoundary(monthDiff - 1);
    periodEnd = candidateStart;
  } else {
    periodStart = candidateStart;
    periodEnd = getBoundary(monthDiff + 1);
  }

  return { periodStart, periodEnd, start: periodStart, end: periodEnd };
}

/**
 * Returns current monthly billing period with fallback to calendar month.
 */
export function getCurrentBillingPeriod(subscription, targetDate = new Date()) {
  if (!subscription || !subscription.currentPeriodStart) {
    const now = targetDate instanceof Date ? targetDate : new Date(targetDate);
    const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return { periodStart, periodEnd, start: periodStart, end: periodEnd };
  }
  return calculateCurrentUsagePeriod(subscription, targetDate);
}

/**
 * Service to manage user subscriptions, plan resolutions, and safe migrations.
 */
export class SubscriptionService {
  /**
   * Lazily retrieve or atomically create a default Free subscription for a user.
   * Completely idempotent and safe against race conditions.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @returns {Promise<Subscription>}
   */
  async getOrCreateUserSubscription(userId) {
    if (!userId) {
      throw new Error('User ID is required to get or create a subscription.');
    }

    let subscription = await Subscription.findOne({ userId });
    if (subscription) {
      return subscription;
    }

    const now = new Date();
    const defaultPeriodEnd = new Date(now);
    defaultPeriodEnd.setUTCDate(defaultPeriodEnd.getUTCDate() + 30);

    try {
      subscription = await Subscription.findOneAndUpdate(
        { userId },
        {
          $setOnInsert: {
            userId,
            plan: PLAN_KEYS.FREE,
            status: SUBSCRIPTION_STATUSES.ACTIVE,
            billingCycle: BILLING_CYCLES.MONTHLY,
            currentPeriodStart: now,
            currentPeriodEnd: defaultPeriodEnd,
            cancelAtPeriodEnd: false,
            gateway: GATEWAYS.NONE,
            gatewayCustomerId: null,
            gatewaySubscriptionId: null
          }
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (err) {
      // Handle MongoDB E11000 duplicate key race condition gracefully
      if (err.code === 11000) {
        subscription = await Subscription.findOne({ userId });
      } else {
        throw err;
      }
    }

    return subscription;
  }

  /**
   * Get user's current subscription record by userId.
   */
  async getUserSubscription(userId) {
    if (!userId) return null;
    return Subscription.findOne({ userId });
  }

  /**
   * Resolve user's effective plan, status, and active configuration.
   * If user has no subscription, or subscription is expired/past_due/cancelled,
   * safely falls back to the Free plan.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @returns {Promise<{ plan: Object, subscription: Subscription, isFreeFallback: boolean, status: string }>}
   */
  /**
   * Idempotently expire a fixed-duration complimentary subscription once accessEndsAt elapses,
   * restoring Free plan quotas without altering user data or touching Razorpay subscriptions.
   */
  async expireComplimentaryIfDue(subscription, now = new Date()) {
    if (
      !subscription ||
      subscription.subscriptionSource !== SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN ||
      !subscription.complimentary?.active ||
      subscription.complimentary?.durationType !== 'fixed' ||
      !subscription.complimentary?.accessEndsAt ||
      new Date(subscription.complimentary.accessEndsAt) > now
    ) {
      return false;
    }

    const redemptionId = subscription.complimentary.redemptionId;
    if (redemptionId) {
      const expiredRedemption = await DiscountTokenRedemption.findOneAndUpdate(
        { _id: redemptionId, status: REDEMPTION_STATUSES.ACTIVE },
        { $set: { status: REDEMPTION_STATUSES.EXPIRED, expiredAt: now } },
        { returnDocument: 'after' }
      );

      if (expiredRedemption) {
        await DiscountTokenAuditLog.create({
          action: TOKEN_AUDIT_ACTIONS.ENTITLEMENT_EXPIRED,
          tokenId: expiredRedemption.tokenId,
          tokenCode: expiredRedemption.tokenCode,
          redemptionId: expiredRedemption._id,
          actorUserId: null,
          actorRole: 'system',
          targetUserId: subscription.userId,
          plan: expiredRedemption.plan,
          reason: 'Fixed-duration complimentary entitlement reached end date.',
          metadata: { accessEndsAt: expiredRedemption.accessEndsAt }
        }).catch(() => {});
      }
    }

    // Never overwrite if subscription was upgraded to Razorpay concurrently
    const updated = await Subscription.findOneAndUpdate(
      {
        _id: subscription._id,
        subscriptionSource: SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN,
        'complimentary.active': true,
        ...(redemptionId ? { 'complimentary.redemptionId': redemptionId } : {})
      },
      {
        $set: {
          plan: PLAN_KEYS.FREE,
          status: SUBSCRIPTION_STATUSES.ACTIVE,
          billingCycle: BILLING_CYCLES.MONTHLY,
          subscriptionSource: SUBSCRIPTION_SOURCES.FREE,
          gateway: GATEWAYS.NONE,
          cancelAtPeriodEnd: false,
          'complimentary.active': false
        }
      },
      { returnDocument: 'after' }
    );

    if (updated) {
      subscription.plan = updated.plan;
      subscription.status = updated.status;
      subscription.billingCycle = updated.billingCycle;
      subscription.subscriptionSource = updated.subscriptionSource;
      subscription.gateway = updated.gateway;
      subscription.complimentary = updated.complimentary;
    }

    return true;
  }

  async getUserPlan(userId) {
    const subscription = await this.getOrCreateUserSubscription(userId);

    const now = new Date();
    await this.expireComplimentaryIfDue(subscription, now);

    const isPermanentComplimentary =
      subscription.subscriptionSource === SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN &&
      subscription.complimentary?.active === true &&
      subscription.complimentary?.durationType === 'permanent' &&
      !subscription.complimentary?.revokedAt &&
      subscription.status === SUBSCRIPTION_STATUSES.ACTIVE;

    const isExpired =
      !isPermanentComplimentary &&
      Boolean(subscription.currentPeriodEnd && new Date(subscription.currentPeriodEnd) <= now);
    const isNonEntitledStatus = [
      SUBSCRIPTION_STATUSES.EXPIRED,
      SUBSCRIPTION_STATUSES.CANCELLED,
      SUBSCRIPTION_STATUSES.PAST_DUE,
      SUBSCRIPTION_STATUSES.HALTED,
      SUBSCRIPTION_STATUSES.PAUSED
    ].includes(subscription.status);

    if (subscription.plan !== PLAN_KEYS.FREE && (isExpired || isNonEntitledStatus)) {
      return {
        plan: getPlan(PLAN_KEYS.FREE),
        subscription,
        isFreeFallback: true,
        status: isExpired && subscription.status === SUBSCRIPTION_STATUSES.ACTIVE
          ? SUBSCRIPTION_STATUSES.EXPIRED
          : subscription.status
      };
    }

    const plan = getPlan(subscription.plan);
    return {
      plan,
      subscription,
      isFreeFallback: false,
      status: subscription.status
    };
  }

  /**
   * Safe, idempotent migration to initialize all existing users without subscriptions to Free.
   * Does NOT touch, delete, archive or alter any existing user data (websites, campaigns, prospects).
   *
   * @returns {Promise<{ totalUsers: number, initializedCount: number, alreadyHadCount: number }>}
   */
  async initializeAllUsersToFree() {
    const users = await User.find({}, '_id').lean();
    let initializedCount = 0;
    let alreadyHadCount = 0;

    const now = new Date();
    const end = new Date(now);
    end.setUTCDate(end.getUTCDate() + 30);

    for (const user of users) {
      const existing = await Subscription.findOne({ userId: user._id });
      if (existing) {
        alreadyHadCount++;
      } else {
        await Subscription.findOneAndUpdate(
          { userId: user._id },
          {
            $setOnInsert: {
              userId: user._id,
              plan: PLAN_KEYS.FREE,
              status: SUBSCRIPTION_STATUSES.ACTIVE,
              billingCycle: BILLING_CYCLES.MONTHLY,
              currentPeriodStart: now,
              currentPeriodEnd: end,
              cancelAtPeriodEnd: false,
              gateway: GATEWAYS.NONE
            }
          },
          { upsert: true, new: true }
        );
        initializedCount++;
      }
    }

    return {
      totalUsers: users.length,
      initializedCount,
      alreadyHadCount
    };
  }

  getCurrentBillingPeriod(subscription, targetDate = new Date()) {
    return getCurrentBillingPeriod(subscription, targetDate);
  }
}

export const subscriptionService = new SubscriptionService();
export default subscriptionService;
