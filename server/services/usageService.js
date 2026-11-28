import UserUsage from '../models/UserUsage.js';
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
   * Acquire a slot for a cumulative resource (websites, campaigns, savedProspects).
   * Returns structured quota/limit check with RESOURCE_LIMIT_EXCEEDED code if full.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} resourceKey
   * @param {number} [amount=1]
   */
  async acquireCumulativeSlot(userId, resourceKey, amount = 1) {
    const res = await this.checkQuota(userId, resourceKey, amount);
    if (!res.allowed) {
      return {
        ...res,
        error: 'RESOURCE_LIMIT_EXCEEDED',
        code: 'RESOURCE_LIMIT_EXCEEDED'
      };
    }
    return res;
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
