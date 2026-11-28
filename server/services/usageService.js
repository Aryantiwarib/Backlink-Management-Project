import UserUsage from '../models/UserUsage.js';
import Subscription from '../models/Subscription.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import { subscriptionService, calculateCurrentUsagePeriod } from './subscriptionService.js';
import {
  CONSUMABLE_METRICS,
  CUMULATIVE_METRICS,
  isConsumableMetric,
  isCumulativeMetric,
  isMetricAllowed,
  getPlanLimit,
  isUnlimited
} from '../config/plans.js';

// In-memory per-user resource mutex to serialize concurrent creation operations
const userResourceLocks = new Map();

/**
 * Execute an async operation with per-user, per-resource mutex lock.
 * Serializes concurrent creation requests so two parallel calls cannot race past cumulative limits.
 */
export async function withUserResourceLock(userId, resourceKey, fn) {
  const lockKey = `${userId?.toString() || 'global'}__${resourceKey}`;
  const prevLock = userResourceLocks.get(lockKey) || Promise.resolve();

  let release;
  const currentLock = new Promise((resolve) => {
    release = resolve;
  });
  userResourceLocks.set(lockKey, currentLock);

  try {
    await prevLock;
    return await fn();
  } finally {
    release();
    if (userResourceLocks.get(lockKey) === currentLock) {
      userResourceLocks.delete(lockKey);
    }
  }
}

/**
 * Service for monthly usage tracking, atomic quota reservations, and rollbacks.
 */
export class UsageService {
  /**
   * Lazily retrieve or atomically create the UserUsage record for the user's active billing period.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @returns {Promise<{ usageDoc: UserUsage, period: { start: Date, end: Date }, subscription: Object, plan: Object }>}
   */
  async getOrCreateCurrentUsage(userId) {
    if (!userId) {
      throw new Error('User ID is required to get or create usage record.');
    }

    const { plan, subscription } = await subscriptionService.getUserPlan(userId);
    const { periodStart, periodEnd } = calculateCurrentUsagePeriod(subscription);

    let usageDoc = await UserUsage.findOne({
      userId,
      periodStart,
      periodEnd
    });

    if (!usageDoc) {
      try {
        usageDoc = await UserUsage.findOneAndUpdate(
          { userId, periodStart, periodEnd },
          {
            $setOnInsert: {
              userId,
              periodStart,
              periodEnd,
              seoAnalyses: 0,
              backlinkRows: 0,
              competitorAnalyses: 0,
              aiEmailGenerations: 0,
              bulkEmailRecipients: 0
            }
          },
          { upsert: true, new: true, setDefaultsOnInsert: true }
        );
      } catch (err) {
        if (err.code === 11000) {
          usageDoc = await UserUsage.findOne({ userId, periodStart, periodEnd });
        } else {
          throw err;
        }
      }
    }

    return {
      usageDoc,
      period: { start: periodStart, end: periodEnd },
      subscription,
      plan
    };
  }

  /**
   * Retrieve active usage document and period for user.
   */
  async getUsage(userId) {
    const { usageDoc, period, plan, subscription } = await this.getOrCreateCurrentUsage(userId);
    return {
      usage: usageDoc,
      period,
      plan,
      subscription
    };
  }

  /**
   * Get plan limits for user's effective subscription tier.
   */
  async getPlanLimits(userId) {
    const { plan } = await subscriptionService.getUserPlan(userId);
    return plan.limits;
  }

  /**
   * Check whether a user has sufficient quota for a requested operation without reserving it.
   * Handles both consumable (monthly) and cumulative (database entity) metrics.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} metric
   * @param {number} [requestedAmount=1]
   * @returns {Promise<{ allowed: boolean, code: string, metric: string, plan: string, limit: number, used: number, requested: number, remaining: number, message: string }>}
   */
  async getCurrentUsage(userId, metric) {
    if (!isMetricAllowed(metric)) return 0;
    if (isCumulativeMetric(metric)) {
      if (metric === 'websites') return await Website.countDocuments({ userId });
      if (metric === 'campaigns') return await Campaign.countDocuments({ userId });
      if (metric === 'savedProspects') return await Prospect.countDocuments({ userId });
      return 0;
    }
    const { usageDoc } = await this.getOrCreateCurrentUsage(userId);
    return usageDoc ? usageDoc[metric] || 0 : 0;
  }

  async checkQuota(userId, metric, requestedAmount = 1) {
    if (!isMetricAllowed(metric)) {
      return {
        allowed: false,
        code: 'INVALID_METRIC',
        metric,
        plan: null,
        limit: 0,
        used: 0,
        requested: requestedAmount,
        remaining: 0,
        message: `Metric '${metric}' is not a recognized quota metric.`
      };
    }

    const parsedAmount = parseInt(requestedAmount, 10);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return {
        allowed: false,
        code: 'INVALID_AMOUNT',
        metric,
        plan: null,
        limit: 0,
        used: 0,
        requested: requestedAmount,
        remaining: 0,
        message: `Requested amount must be a positive integer, received: ${requestedAmount}`
      };
    }

    const { plan, subscription } = await subscriptionService.getUserPlan(userId);
    const limit = getPlanLimit(plan.id, metric);
    const used = await this.getCurrentUsage(userId, metric);

    if (isUnlimited(limit)) {
      return {
        allowed: true,
        code: 'SUCCESS',
        metric,
        plan: plan.id,
        limit,
        used,
        requested: parsedAmount,
        remaining: Infinity,
        message: 'Quota check passed (unlimited quota).'
      };
    }

    const remaining = Math.max(0, limit - used);
    const allowed = used + parsedAmount <= limit;
    const isCumulative = isCumulativeMetric(metric);
    const errorCode = isCumulative ? 'RESOURCE_LIMIT_EXCEEDED' : 'QUOTA_EXCEEDED';
    const period = !isCumulative ? subscriptionService.getCurrentBillingPeriod(subscription) : null;
    const resetDate = !isCumulative && period?.end ? (period.end.toISOString ? period.end.toISOString() : period.end) : undefined;
    const message = allowed
      ? 'Quota check passed.'
      : isCumulative
        ? `You have reached the limit of ${limit} ${metric} allowed on the ${plan.name} plan. Upgrade to add more.`
        : `Monthly limit of ${limit} reached for ${metric}. Currently used: ${used}, requested: ${parsedAmount}, remaining: ${remaining}.`;

    return {
      allowed,
      error: allowed ? undefined : errorCode,
      code: allowed ? 'SUCCESS' : 'QUOTA_EXCEEDED',
      resourceErrorCode: isCumulative ? 'RESOURCE_LIMIT_EXCEEDED' : undefined,
      metric,
      resource: isCumulative ? metric : undefined,
      current: used,
      resetDate,
      plan: plan.id,
      limit,
      used,
      requested: parsedAmount,
      remaining,
      message
    };
  }

  /**
   * Ensure the database-backed cumulative counter on Subscription is initialized
   * from existing records without overwriting concurrent in-flight increments.
   */
  async ensureCumulativeCounterInitialized(userId, resourceKey, subscription, actualCount) {
    const counterField = `cumulativeUsage.${resourceKey}`;
    const existingVal = subscription?.cumulativeUsage?.[resourceKey];

    if (existingVal == null) {
      await Subscription.findOneAndUpdate(
        {
          userId,
          $or: [
            { [counterField]: { $exists: false } },
            { [counterField]: null }
          ]
        },
        { $set: { [counterField]: actualCount } },
        { new: true }
      );
    } else if (existingVal < actualCount) {
      // Safely raise counter if external/legacy data increased actual DB count
      await Subscription.findOneAndUpdate(
        {
          userId,
          [counterField]: { $lt: actualCount }
        },
        { $set: { [counterField]: actualCount } },
        { new: true }
      );
    }
  }

  /**
   * Acquire a slot atomically across server instances for a cumulative resource
   * (websites, campaigns, savedProspects) via MongoDB conditional $inc on Subscription.
   * Returns structured quota/limit check with RESOURCE_LIMIT_EXCEEDED code if full.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} resourceKey
   * @param {number} [amount=1]
   */
  async acquireCumulativeSlot(userId, resourceKey, amount = 1) {
    if (!isCumulativeMetric(resourceKey)) {
      return {
        allowed: false,
        code: 'INVALID_METRIC',
        metric: resourceKey,
        plan: null,
        limit: 0,
        used: 0,
        requested: amount,
        remaining: 0,
        message: `Metric '${resourceKey}' is not a cumulative resource metric.`
      };
    }

    const parsedAmount = parseInt(amount, 10);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return {
        allowed: false,
        code: 'INVALID_AMOUNT',
        metric: resourceKey,
        plan: null,
        limit: 0,
        used: 0,
        requested: amount,
        remaining: 0,
        message: `Requested amount must be a positive integer, received: ${amount}`
      };
    }

    const { plan, subscription } = await subscriptionService.getUserPlan(userId);
    const limit = getPlanLimit(plan.id, resourceKey);
    const actualCount = await this.getCurrentUsage(userId, resourceKey);
    const counterField = `cumulativeUsage.${resourceKey}`;

    await this.ensureCumulativeCounterInitialized(userId, resourceKey, subscription, actualCount);

    if (isUnlimited(limit)) {
      const updated = await Subscription.findOneAndUpdate(
        { userId },
        { $inc: { [counterField]: parsedAmount } },
        { new: true }
      );
      const afterVal = updated?.cumulativeUsage?.[resourceKey] ?? actualCount + parsedAmount;
      const beforeVal = Math.max(0, afterVal - parsedAmount);
      return {
        allowed: true,
        code: 'SUCCESS',
        metric: resourceKey,
        resource: resourceKey,
        current: beforeVal,
        plan: plan.id,
        limit,
        used: beforeVal,
        requested: parsedAmount,
        remaining: Infinity,
        message: 'Quota check passed (unlimited quota).'
      };
    }

    if (actualCount + parsedAmount > limit) {
      return {
        allowed: false,
        error: 'RESOURCE_LIMIT_EXCEEDED',
        code: 'RESOURCE_LIMIT_EXCEEDED',
        resourceErrorCode: 'RESOURCE_LIMIT_EXCEEDED',
        metric: resourceKey,
        resource: resourceKey,
        current: actualCount,
        plan: plan.id,
        limit,
        used: actualCount,
        requested: parsedAmount,
        remaining: Math.max(0, limit - actualCount),
        message: `You have reached the limit of ${limit} ${resourceKey} allowed on the ${plan.name} plan. Upgrade to add more.`
      };
    }

    const updated = await Subscription.findOneAndUpdate(
      {
        userId,
        [counterField]: { $lte: limit - parsedAmount }
      },
      {
        $inc: { [counterField]: parsedAmount }
      },
      { new: true }
    );

    if (!updated) {
      const freshSub = await Subscription.findOne({ userId });
      const counterVal = freshSub?.cumulativeUsage?.[resourceKey];
      const currentUsed = Math.max(actualCount, counterVal ?? actualCount);
      const remaining = Math.max(0, limit - currentUsed);
      return {
        allowed: false,
        error: 'RESOURCE_LIMIT_EXCEEDED',
        code: 'RESOURCE_LIMIT_EXCEEDED',
        resourceErrorCode: 'RESOURCE_LIMIT_EXCEEDED',
        metric: resourceKey,
        resource: resourceKey,
        current: currentUsed,
        plan: plan.id,
        limit,
        used: currentUsed,
        requested: parsedAmount,
        remaining,
        message: `You have reached the limit of ${limit} ${resourceKey} allowed on the ${plan.name} plan. Upgrade to add more.`
      };
    }

    const afterVal = updated?.cumulativeUsage?.[resourceKey] ?? actualCount + parsedAmount;
    const beforeVal = Math.max(0, afterVal - parsedAmount);
    return {
      allowed: true,
      code: 'SUCCESS',
      metric: resourceKey,
      resource: resourceKey,
      current: beforeVal,
      plan: plan.id,
      limit,
      used: beforeVal,
      requested: parsedAmount,
      remaining: Math.max(0, limit - afterVal),
      message: 'Quota check passed.'
    };
  }

  /**
   * Release previously acquired cumulative resource slot(s) on failed creation or entity deletion.
   * Ensures counters never fall below 0 and ignores uninitialized null counters.
   */
  async releaseCumulativeSlot(userId, resourceKey, amount = 1) {
    if (!isCumulativeMetric(resourceKey)) {
      throw new Error(`Cannot release non-cumulative metric: ${resourceKey}`);
    }
    const releaseAmount = parseInt(amount, 10);
    if (isNaN(releaseAmount) || releaseAmount <= 0 || !userId) {
      return { success: false, metric: resourceKey, released: 0, currentUsed: 0 };
    }

    const counterField = `cumulativeUsage.${resourceKey}`;
    let updated = await Subscription.findOneAndUpdate(
      {
        userId,
        [counterField]: { $gte: releaseAmount }
      },
      {
        $inc: { [counterField]: -releaseAmount }
      },
      { new: true }
    );

    if (!updated) {
      updated = await Subscription.findOneAndUpdate(
        {
          userId,
          [counterField]: { $gt: 0, $lt: releaseAmount }
        },
        {
          $set: { [counterField]: 0 }
        },
        { new: true }
      );
    }

    return {
      success: true,
      metric: resourceKey,
      released: releaseAmount,
      currentUsed: updated?.cumulativeUsage?.[resourceKey] ?? 0
    };
  }

  /**
   * Concurrency-safe atomic quota reservation using MongoDB findOneAndUpdate with conditional bounds.
   * Guarantees concurrent requests cannot exceed configured limits.
   * Strictly for consumable metrics.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} metric - One of CONSUMABLE_METRICS
   * @param {number} [requestedAmount=1]
   * @returns {Promise<{ allowed: boolean, code: string, metric: string, plan: string, limit: number, used: number, requested: number, remaining: number, message: string }>}
   */
  async reserveUsage(userId, metric, requestedAmount = 1) {
    if (!isConsumableMetric(metric)) {
      return {
        allowed: false,
        code: 'INVALID_METRIC',
        metric,
        plan: null,
        limit: 0,
        used: 0,
        requested: requestedAmount,
        remaining: 0,
        message: `Metric '${metric}' is not a consumable usage metric eligible for reservation.`
      };
    }

    const amount = parseInt(requestedAmount, 10);
    if (isNaN(amount) || amount <= 0) {
      return {
        allowed: false,
        code: 'INVALID_AMOUNT',
        metric,
        plan: null,
        limit: 0,
        used: 0,
        requested: requestedAmount,
        remaining: 0,
        message: `Requested amount must be a positive integer, received: ${requestedAmount}`
      };
    }

    const { usageDoc, period, plan } = await this.getOrCreateCurrentUsage(userId);
    const limit = getPlanLimit(plan.id, metric);

    // If unlimited plan limit
    if (isUnlimited(limit)) {
      const updated = await UserUsage.findOneAndUpdate(
        { userId, periodStart: period.start, periodEnd: period.end },
        { $inc: { [metric]: amount } },
        { new: true }
      );
      const newUsed = updated ? updated[metric] : amount;
      return {
        allowed: true,
        code: 'SUCCESS',
        metric,
        plan: plan.id,
        limit,
        used: newUsed,
        requested: amount,
        remaining: Infinity,
        message: 'Successfully reserved usage (unlimited quota).'
      };
    }

    // Check if requested amount alone exceeds plan limit
    if (amount > limit) {
      const currentUsed = usageDoc[metric] || 0;
      return {
        allowed: false,
        error: 'QUOTA_EXCEEDED',
        code: 'QUOTA_EXCEEDED',
        metric,
        current: currentUsed,
        resetDate: period.end?.toISOString ? period.end.toISOString() : period.end,
        plan: plan.id,
        limit,
        used: currentUsed,
        requested: amount,
        remaining: Math.max(0, limit - currentUsed),
        message: `Requested amount (${amount}) exceeds total plan limit (${limit}) for ${metric}.`
      };
    }

    // Atomic conditional reservation: increment ONLY IF current metric <= (limit - amount)
    const updated = await UserUsage.findOneAndUpdate(
      {
        userId,
        periodStart: period.start,
        periodEnd: period.end,
        [metric]: { $lte: limit - amount }
      },
      {
        $inc: { [metric]: amount }
      },
      {
        new: true
      }
    );

    if (!updated) {
      // Quota exceeded or contention caused bound failure. Retrieve actual current usage.
      const freshDoc = await UserUsage.findOne({
        userId,
        periodStart: period.start,
        periodEnd: period.end
      });
      const currentUsed = freshDoc ? freshDoc[metric] || 0 : usageDoc[metric] || 0;
      const remaining = Math.max(0, limit - currentUsed);

      return {
        allowed: false,
        error: 'QUOTA_EXCEEDED',
        code: 'QUOTA_EXCEEDED',
        metric,
        current: currentUsed,
        resetDate: period.end?.toISOString ? period.end.toISOString() : period.end,
        plan: plan.id,
        limit,
        used: currentUsed,
        requested: amount,
        remaining,
        message: `Quota exceeded for ${metric}. Current usage is ${currentUsed}/${limit}.`
      };
    }

    const newUsed = updated[metric];
    const remaining = Math.max(0, limit - newUsed);

    return {
      allowed: true,
      code: 'SUCCESS',
      metric,
      plan: plan.id,
      limit,
      used: newUsed,
      requested: amount,
      remaining,
      message: `Successfully reserved ${amount} unit(s) of ${metric}.`
    };
  }

  /**
   * Atomically reserve up to `maxRequested` units of a consumable metric within remaining quota.
   * Safe under concurrent sync requests: uses atomic conditional $inc in a bounded retry loop.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} metric
   * @param {number} maxRequested
   */
  async reserveUpToQuota(userId, metric, maxRequested) {
    if (!isConsumableMetric(metric)) {
      throw new Error(`Metric '${metric}' is not a consumable metric.`);
    }

    const desired = parseInt(maxRequested, 10);
    if (isNaN(desired) || desired <= 0) {
      return {
        allowed: true,
        code: 'SUCCESS',
        metric,
        reserved: 0,
        requested: 0,
        remaining: await this.getRemainingUsage(userId, metric)
      };
    }

    const { period, plan } = await this.getOrCreateCurrentUsage(userId);
    const limit = getPlanLimit(plan.id, metric);

    if (isUnlimited(limit)) {
      const res = await this.reserveUsage(userId, metric, desired);
      return {
        ...res,
        reserved: res.allowed ? desired : 0
      };
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const freshDoc = await UserUsage.findOne({
        userId,
        periodStart: period.start,
        periodEnd: period.end
      });
      const used = freshDoc ? freshDoc[metric] || 0 : 0;
      const available = Math.max(0, limit - used);
      const toReserve = Math.min(desired, available);

      if (toReserve <= 0) {
        return {
          allowed: false,
          error: 'QUOTA_EXCEEDED',
          code: 'QUOTA_EXCEEDED',
          metric,
          plan: plan.id,
          limit,
          used,
          requested: desired,
          reserved: 0,
          remaining: 0,
          message: `Monthly limit of ${limit} reached for ${metric}.`
        };
      }

      const updated = await UserUsage.findOneAndUpdate(
        {
          userId,
          periodStart: period.start,
          periodEnd: period.end,
          [metric]: { $lte: limit - toReserve }
        },
        { $inc: { [metric]: toReserve } },
        { new: true }
      );

      if (updated) {
        return {
          allowed: true,
          code: 'SUCCESS',
          metric,
          plan: plan.id,
          limit,
          used: updated[metric],
          requested: desired,
          reserved: toReserve,
          remaining: Math.max(0, limit - updated[metric]),
          message: `Successfully reserved ${toReserve} unit(s) of ${metric}.`
        };
      }
    }

    const finalDoc = await UserUsage.findOne({
      userId,
      periodStart: period.start,
      periodEnd: period.end
    });
    const finalUsed = finalDoc ? finalDoc[metric] || 0 : 0;
    return {
      allowed: false,
      error: 'QUOTA_EXCEEDED',
      code: 'QUOTA_EXCEEDED',
      metric,
      plan: plan.id,
      limit,
      used: finalUsed,
      requested: desired,
      reserved: 0,
      remaining: Math.max(0, limit - finalUsed),
      message: `Quota contention or limit reached for ${metric}.`
    };
  }

  /**
   * Rollback or release previously reserved usage.
   * Guarantees counters never become negative under any circumstance.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} metric
   * @param {number} [amount=1]
   * @returns {Promise<{ success: boolean, metric: string, released: number, currentUsed: number }>}
   */
  async releaseUsage(userId, metric, amount = 1) {
    if (!isConsumableMetric(metric)) {
      throw new Error(`Cannot release non-consumable metric: ${metric}`);
    }

    const releaseAmount = parseInt(amount, 10);
    if (isNaN(releaseAmount) || releaseAmount <= 0) {
      throw new Error(`Release amount must be a positive integer, received: ${amount}`);
    }

    const { period } = await this.getOrCreateCurrentUsage(userId);

    // Conditional atomic decrement: decrement only if value >= releaseAmount
    let updated = await UserUsage.findOneAndUpdate(
      {
        userId,
        periodStart: period.start,
        periodEnd: period.end,
        [metric]: { $gte: releaseAmount }
      },
      {
        $inc: { [metric]: -releaseAmount }
      },
      { new: true }
    );

    // If current value was less than releaseAmount, safely reset counter to 0 to prevent negative values
    if (!updated) {
      updated = await UserUsage.findOneAndUpdate(
        {
          userId,
          periodStart: period.start,
          periodEnd: period.end
        },
        {
          $set: { [metric]: 0 }
        },
        { new: true }
      );
    }

    return {
      success: true,
      metric,
      released: releaseAmount,
      currentUsed: updated ? updated[metric] : 0
    };
  }

  /**
   * Get remaining usage units for a given metric in the current billing cycle.
   */
  async getRemainingUsage(userId, metric) {
    const quota = await this.checkQuota(userId, metric, 1);
    return quota.remaining;
  }

  /**
   * Comprehensive usage summary for frontend consumption, including
   * consumable monthly metrics and cumulative database entities.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @returns {Promise<Object>}
   */
  async getUsageSummary(userId) {
    const { usageDoc, period, plan, subscription } = await this.getOrCreateCurrentUsage(userId);

    // Fetch cumulative counts
    const [websiteCount, campaignCount, prospectCount] = await Promise.all([
      Website.countDocuments({ userId }),
      Campaign.countDocuments({ userId }),
      Prospect.countDocuments({ userId })
    ]);

    const metricsSummary = {};

    // Consumable metrics
    for (const metric of CONSUMABLE_METRICS) {
      const used = usageDoc[metric] || 0;
      const limit = getPlanLimit(plan.id, metric);
      const remaining = isUnlimited(limit) ? Infinity : Math.max(0, limit - used);
      const percentage = isUnlimited(limit)
        ? 0
        : limit > 0
          ? Math.min(100, Math.round((used / limit) * 100))
          : 0;

      metricsSummary[metric] = {
        used,
        limit,
        remaining,
        percentage
      };
    }

    // Cumulative metrics
    const cumulativeCounts = {
      websites: websiteCount,
      campaigns: campaignCount,
      savedProspects: prospectCount
    };

    for (const metric of CUMULATIVE_METRICS) {
      const used = cumulativeCounts[metric] || 0;
      const limit = getPlanLimit(plan.id, metric);
      const remaining = isUnlimited(limit) ? Infinity : Math.max(0, limit - used);
      const percentage = isUnlimited(limit)
        ? 0
        : limit > 0
          ? Math.min(100, Math.round((used / limit) * 100))
          : 0;

      metricsSummary[metric] = {
        used,
        limit,
        remaining,
        percentage
      };
    }

    return {
      plan: {
        id: plan.id,
        name: plan.name,
        price: plan.pricing
      },
      subscription: {
        status: subscription.status,
        billingCycle: subscription.billingCycle,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        gateway: subscription.gateway
      },
      period: {
        start: period.start,
        end: period.end
      },
      features: plan.features,
      usage: metricsSummary
    };
  }
}

export const usageService = new UsageService();
export default usageService;
