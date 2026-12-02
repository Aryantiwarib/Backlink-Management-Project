import mongoose from 'mongoose';
import UserUsage from '../models/UserUsage.js';
import Subscription from '../models/Subscription.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import CumulativeReservation from '../models/CumulativeReservation.js';
import { subscriptionService, calculateCurrentUsagePeriod } from './subscriptionService.js';

const PENDING_LEASE_TTL_MS = 15000;
const ACTIVE_LEASE_TTL_MS = 30000;
import {
  CONSUMABLE_METRICS,
  CUMULATIVE_METRICS,
  isConsumableMetric,
  isCumulativeMetric,
  isMetricAllowed,
  getPlanLimit,
  isUnlimited,
  getIncludedMonthlyImageCredits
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
              bulkEmailRecipients: 0,
              includedImageCreditsTotal: getIncludedMonthlyImageCredits(plan.id),
              includedImageCreditsPlanBaseline: getIncludedMonthlyImageCredits(plan.id),
              includedImageCreditsUsed: 0,
              includedImageCreditsReserved: 0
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
    let used = await this.getCurrentUsage(userId, metric);
    if (isCumulativeMetric(metric) && this._isLeaseStoreAvailable()) {
      const reservedCount = await this._getReservedCumulativeCount(userId, metric, {
        statuses: ['active']
      });
      used += reservedCount;
    }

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

  _isLeaseStoreAvailable() {
    return (
      mongoose.connection?.readyState === 1 ||
      CumulativeReservation.create !== mongoose.Model.create
    );
  }

  _versionFilter(versionField, expectedVersion) {
    if (!expectedVersion) {
      return {
        $or: [
          { [versionField]: 0 },
          { [versionField]: null },
          { [versionField]: { $exists: false } }
        ]
      };
    }
    return { [versionField]: expectedVersion };
  }

  async _createPendingLease(userId, resourceKey, amount) {
    if (!this._isLeaseStoreAvailable()) return null;
    const now = Date.now();
    const doc = await CumulativeReservation.create({
      userId,
      resourceKey,
      amount,
      status: 'pending',
      expiresAt: new Date(now + PENDING_LEASE_TTL_MS)
    });
    return doc._id;
  }

  async _activateLease(leaseId, { userId, resourceKey, ttlMs = ACTIVE_LEASE_TTL_MS } = {}) {
    if (!leaseId || !this._isLeaseStoreAvailable()) return true;
    const filter = {
      _id: leaseId,
      status: 'pending',
      expiresAt: { $gt: new Date() }
    };
    if (userId) filter.userId = userId;
    if (resourceKey) filter.resourceKey = resourceKey;

    const activated = await CumulativeReservation.findOneAndUpdate(
      filter,
      {
        $set: {
          status: 'active',
          expiresAt: new Date(Date.now() + ttlMs)
        }
      },
      { returnDocument: 'after' }
    );
    return Boolean(activated);
  }

  async _rollbackUnactivatedIncrement(userId, resourceKey, amount, expectedVersion) {
    const counterField = `cumulativeUsage.${resourceKey}`;
    const versionField = `cumulativeVersion.${resourceKey}`;
    const casFilter = {
      userId,
      [counterField]: { $gte: amount },
      ...this._versionFilter(versionField, expectedVersion)
    };
    const rolledBack = await Subscription.findOneAndUpdate(
      casFilter,
      {
        $inc: { [counterField]: -amount, [versionField]: 1 }
      },
      { returnDocument: 'after' }
    );
    if (!rolledBack) {
      // Version already shifted (e.g., concurrent reconcile or parallel acquire); safely converge via CAS reconcile
      await this.reconcileCumulativeCounter(userId, resourceKey);
    }
  }

  async _deleteLease(leaseId) {
    if (!leaseId || !this._isLeaseStoreAvailable()) return;
    await CumulativeReservation.deleteOne({ _id: leaseId });
  }

  /**
   * Verify and refresh an active in-flight lease immediately prior to entity persistence.
   * Throws 409 QUOTA_RESERVATION_EXPIRED if the reservation was already reclaimed or expired.
   */
  async ensureCumulativeSlotActive(
    reservationId,
    { userId, resourceKey, ttlMs = ACTIVE_LEASE_TTL_MS } = {}
  ) {
    if (!reservationId || !this._isLeaseStoreAvailable()) {
      return { valid: true, bypassedOffline: true };
    }
    const filter = {
      _id: reservationId,
      status: 'active',
      expiresAt: { $gt: new Date() }
    };
    if (userId) filter.userId = userId;
    if (resourceKey) filter.resourceKey = resourceKey;

    const refreshed = await CumulativeReservation.findOneAndUpdate(
      filter,
      {
        $set: { expiresAt: new Date(Date.now() + ttlMs) }
      },
      { returnDocument: 'after' }
    );

    if (!refreshed) {
      const err = new Error(
        'Quota reservation expired or was reclaimed before resource persistence. Please retry.'
      );
      err.status = 409;
      err.code = 'QUOTA_RESERVATION_EXPIRED';
      throw err;
    }

    return { valid: true, lease: refreshed };
  }

  /**
   * Atomically finalize and delete an active in-flight lease after entity persistence.
   * Returns { committed, expiredOrReclaimed } so callers detect stale-lease reclamation races.
   */
  async commitCumulativeSlot(reservationId, { userId, resourceKey } = {}) {
    if (!reservationId || !this._isLeaseStoreAvailable()) {
      return { committed: true, expiredOrReclaimed: false };
    }
    const filter = {
      _id: reservationId,
      status: 'active'
    };
    if (userId) filter.userId = userId;
    if (resourceKey) filter.resourceKey = resourceKey;

    const deleted = await CumulativeReservation.findOneAndDelete(filter);
    return {
      committed: Boolean(deleted),
      expiredOrReclaimed: !deleted
    };
  }

  async _getReservedCumulativeBreakdown(
    userId,
    resourceKey,
    { excludeLeaseId = null, statuses = ['active', 'pending', 'releasing'] } = {}
  ) {
    if (!this._isLeaseStoreAvailable()) {
      return { total: 0, activeOrReleasing: 0, pending: 0 };
    }
    const now = new Date();
    const query = {
      userId,
      resourceKey,
      status: { $in: statuses },
      expiresAt: { $gt: now }
    };
    if (excludeLeaseId) {
      query._id = { $ne: excludeLeaseId };
    }
    const docs = await CumulativeReservation.find(query, 'amount status').lean();
    let activeOrReleasing = 0;
    let pending = 0;
    for (const d of docs) {
      const amt = d.amount || 0;
      if (d.status === 'pending') pending += amt;
      else activeOrReleasing += amt;
    }
    return {
      total: activeOrReleasing + pending,
      activeOrReleasing,
      pending
    };
  }

  async _getReservedCumulativeCount(userId, resourceKey, options = {}) {
    const breakdown = await this._getReservedCumulativeBreakdown(userId, resourceKey, options);
    return breakdown.total;
  }

  _buildResourceLimitExceeded(plan, resourceKey, limit, currentUsed, parsedAmount) {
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

  /**
   * Ensure the database-backed cumulative counter on Subscription is initialized
   * safely across instances without overwriting concurrent updates or deleting in-flight reservations.
   */
  async ensureCumulativeCounterInitialized(userId, resourceKey, subscription, actualCount = null) {
    const counterField = `cumulativeUsage.${resourceKey}`;
    const versionField = `cumulativeVersion.${resourceKey}`;
    const existingVal = subscription?.cumulativeUsage?.[resourceKey];

    if (existingVal == null) {
      // Read active in-flight leases BEFORE counting DB entities so committed records cannot be missed
      const activeReserved = await this._getReservedCumulativeCount(userId, resourceKey, {
        statuses: ['active']
      });
      const dbCount = actualCount != null ? actualCount : await this.getCurrentUsage(userId, resourceKey);
      const initCount = dbCount + activeReserved;

      await Subscription.findOneAndUpdate(
        {
          userId,
          $or: [
            { [counterField]: { $exists: false } },
            { [counterField]: null }
          ]
        },
        {
          $set: { [counterField]: initCount },
          $inc: { [versionField]: 1 }
        },
        { returnDocument: 'after' }
      );
      return;
    }

    // Check upward drift against committed entities using optimistic versioned CAS
    const dbCount = actualCount != null ? actualCount : await this.getCurrentUsage(userId, resourceKey);
    if (existingVal < dbCount) {
      const observedVersion = subscription?.cumulativeVersion?.[resourceKey] ?? 0;
      await Subscription.findOneAndUpdate(
        {
          userId,
          [counterField]: existingVal,
          ...this._versionFilter(versionField, observedVersion)
        },
        {
          $set: { [counterField]: dbCount },
          $inc: { [versionField]: 1 }
        },
        { returnDocument: 'after' }
      );
    }
  }

  /**
   * Reconcile a cumulative counter safely across multiple backend instances without erasing
   * unexpired in-flight reservations. Uses optimistic CAS on (counter, cumulativeVersion) so
   * concurrent acquire/release mutations are never overwritten.
   */
  async reconcileCumulativeCounter(userId, resourceKey, { excludeLeaseId = null } = {}) {
    if (!isCumulativeMetric(resourceKey)) {
      throw new Error(`Cannot reconcile non-cumulative metric: ${resourceKey}`);
    }

    const counterField = `cumulativeUsage.${resourceKey}`;
    const versionField = `cumulativeVersion.${resourceKey}`;

    // Snapshot counter + version BEFORE reading leases and committed entities
    const sub = await Subscription.findOne({ userId });
    if (!sub) {
      return { reconciled: false, reconciledDown: false, reconciledUp: false, currentUsed: 0 };
    }

    const observedCounter = sub.cumulativeUsage?.[resourceKey];
    if (observedCounter == null) {
      await this.ensureCumulativeCounterInitialized(userId, resourceKey, sub);
      const afterInit = await Subscription.findOne({ userId });
      return {
        reconciled: true,
        reconciledDown: false,
        reconciledUp: false,
        currentUsed: afterInit?.cumulativeUsage?.[resourceKey] ?? 0
      };
    }

    const observedVersion = sub.cumulativeVersion?.[resourceKey] ?? 0;

    if (this._isLeaseStoreAvailable()) {
      await CumulativeReservation.deleteMany({
        userId,
        resourceKey,
        expiresAt: { $lte: new Date() }
      });
    }

    // Strict happens-before read order: active/pending/releasing unexpired leases FIRST, then committed entities
    const leaseBreakdown = await this._getReservedCumulativeBreakdown(userId, resourceKey, {
      excludeLeaseId,
      statuses: ['active', 'pending', 'releasing']
    });
    const inFlightReserved = leaseBreakdown.total;
    const hasPendingOnly = leaseBreakdown.activeOrReleasing === 0 && leaseBreakdown.pending > 0;
    const dbCount = await this.getCurrentUsage(userId, resourceKey);
    const safeFloor = dbCount + inFlightReserved;

    if (observedCounter < dbCount) {
      const raised = await Subscription.findOneAndUpdate(
        {
          userId,
          [counterField]: observedCounter,
          ...this._versionFilter(versionField, observedVersion)
        },
        {
          $set: { [counterField]: dbCount },
          $inc: { [versionField]: 1 }
        },
        { returnDocument: 'after' }
      );
      return {
        reconciled: Boolean(raised),
        reconciledDown: false,
        reconciledUp: Boolean(raised),
        hasPendingOnly,
        currentUsed: raised?.cumulativeUsage?.[resourceKey] ?? observedCounter
      };
    }

    if (observedCounter > safeFloor) {
      const lowered = await Subscription.findOneAndUpdate(
        {
          userId,
          [counterField]: observedCounter,
          ...this._versionFilter(versionField, observedVersion)
        },
        {
          $set: { [counterField]: safeFloor },
          $inc: { [versionField]: 1 }
        },
        { returnDocument: 'after' }
      );
      return {
        reconciled: Boolean(lowered),
        reconciledDown: Boolean(lowered),
        reconciledUp: false,
        hasPendingOnly,
        currentUsed: lowered?.cumulativeUsage?.[resourceKey] ?? observedCounter
      };
    }

    return {
      reconciled: false,
      reconciledDown: false,
      reconciledUp: false,
      hasPendingOnly,
      currentUsed: observedCounter
    };
  }

  /**
   * Acquire a slot atomically across server instances for a cumulative resource
   * (websites, campaigns, savedProspects) via MongoDB conditional $inc on Subscription,
   * paired with a validated state-machine lease to protect in-flight work and fence expired owners.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} resourceKey
   * @param {number} [amount=1]
   * @param {Object} [options={}]
   */
  async acquireCumulativeSlot(userId, resourceKey, amount = 1, options = {}) {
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

    const ttlMs = options?.ttlMs || ACTIVE_LEASE_TTL_MS;
    const counterField = `cumulativeUsage.${resourceKey}`;
    const versionField = `cumulativeVersion.${resourceKey}`;

    for (let attempt = 0; attempt < 3; attempt++) {
      const pendingLeaseId = await this._createPendingLease(userId, resourceKey, parsedAmount);
      try {
        const { plan, subscription } = await subscriptionService.getUserPlan(userId);
        const limit = getPlanLimit(plan.id, resourceKey);

        await this.ensureCumulativeCounterInitialized(userId, resourceKey, subscription);
        const dbCount = await this.getCurrentUsage(userId, resourceKey);

        if (isUnlimited(limit)) {
          const updated = await Subscription.findOneAndUpdate(
            { userId },
            { $inc: { [counterField]: parsedAmount, [versionField]: 1 } },
            { returnDocument: 'after' }
          );
          const activated = await this._activateLease(pendingLeaseId, {
            userId,
            resourceKey,
            ttlMs
          });
          if (!activated) {
            await this._rollbackUnactivatedIncrement(
              userId,
              resourceKey,
              parsedAmount,
              updated?.cumulativeVersion?.[resourceKey] ?? 1
            );
            await this._deleteLease(pendingLeaseId);
            if (attempt < 2) continue;
            const expErr = new Error('Pending cumulative quota reservation expired before activation.');
            expErr.status = 409;
            expErr.code = 'QUOTA_RESERVATION_EXPIRED';
            throw expErr;
          }
          const afterVal = updated?.cumulativeUsage?.[resourceKey] ?? dbCount + parsedAmount;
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
            reservationId: pendingLeaseId,
            message: 'Quota check passed (unlimited quota).'
          };
        }

        if (dbCount + parsedAmount > limit) {
          await this._deleteLease(pendingLeaseId);
          return this._buildResourceLimitExceeded(plan, resourceKey, limit, dbCount, parsedAmount);
        }

        const updated = await Subscription.findOneAndUpdate(
          {
            userId,
            [counterField]: { $lte: limit - parsedAmount }
          },
          {
            $inc: { [counterField]: parsedAmount, [versionField]: 1 }
          },
          { returnDocument: 'after' }
        );

        if (updated) {
          const activated = await this._activateLease(pendingLeaseId, {
            userId,
            resourceKey,
            ttlMs
          });
          if (!activated) {
            await this._rollbackUnactivatedIncrement(
              userId,
              resourceKey,
              parsedAmount,
              updated.cumulativeVersion?.[resourceKey] ?? 1
            );
            await this._deleteLease(pendingLeaseId);
            if (attempt < 2) continue;
            const expErr = new Error('Pending cumulative quota reservation expired before activation.');
            expErr.status = 409;
            expErr.code = 'QUOTA_RESERVATION_EXPIRED';
            throw expErr;
          }
          const afterVal = updated?.cumulativeUsage?.[resourceKey] ?? dbCount + parsedAmount;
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
            reservationId: pendingLeaseId,
            message: 'Quota check passed.'
          };
        }

        // Remove our pending lease before evaluating drift recovery
        await this._deleteLease(pendingLeaseId);

        if (attempt < 2) {
          const rec = await this.reconcileCumulativeCounter(userId, resourceKey, {
            excludeLeaseId: pendingLeaseId
          });
          if (rec.reconciledDown) {
            continue;
          }
          if (rec.hasPendingOnly) {
            await new Promise((r) => setTimeout(r, 15));
            continue;
          }
        }

        const freshSub = await Subscription.findOne({ userId });
        const counterVal = freshSub?.cumulativeUsage?.[resourceKey];
        const currentUsed = Math.max(dbCount, counterVal ?? dbCount);
        return this._buildResourceLimitExceeded(plan, resourceKey, limit, currentUsed, parsedAmount);
      } catch (err) {
        try {
          await this._deleteLease(pendingLeaseId);
        } catch (cleanupErr) {
          console.error('[UsageService] Failed to cleanup pending cumulative lease:', cleanupErr);
        }
        throw err;
      }
    }
  }

  /**
   * Release previously acquired cumulative resource slot(s) on failed creation or entity deletion.
   * When `options.reservationId` is provided, atomically transitions the reservation into `releasing`
   * first so expired/reclaimed or already-released reservations cannot double-release or steal another slot.
   */
  async releaseCumulativeSlot(userId, resourceKey, amount = 1, options = {}) {
    if (!isCumulativeMetric(resourceKey)) {
      throw new Error(`Cannot release non-cumulative metric: ${resourceKey}`);
    }
    const releaseAmount = parseInt(amount, 10);
    if (isNaN(releaseAmount) || releaseAmount <= 0 || !userId) {
      return { success: false, metric: resourceKey, released: 0, currentUsed: 0 };
    }

    const counterField = `cumulativeUsage.${resourceKey}`;
    const versionField = `cumulativeVersion.${resourceKey}`;
    const reservationId = options?.reservationId || null;
    let effectiveRelease = releaseAmount;

    if (reservationId && this._isLeaseStoreAvailable()) {
      const claimed = await CumulativeReservation.findOneAndUpdate(
        {
          _id: reservationId,
          userId,
          resourceKey,
          status: { $in: ['pending', 'active'] }
        },
        {
          $set: {
            status: 'releasing',
            expiresAt: new Date(Date.now() + ACTIVE_LEASE_TTL_MS)
          }
        },
        { returnDocument: 'after' }
      );

      if (!claimed) {
        // Already committed, already releasing/released, or expired and reclaimed by reconcile
        const freshSub = await Subscription.findOne({ userId });
        return {
          success: true,
          metric: resourceKey,
          released: 0,
          alreadyFinalized: true,
          currentUsed: freshSub?.cumulativeUsage?.[resourceKey] ?? 0
        };
      }

      effectiveRelease = Math.min(releaseAmount, claimed.amount || releaseAmount);
    }

    let updated = await Subscription.findOneAndUpdate(
      {
        userId,
        [counterField]: { $gte: effectiveRelease }
      },
      {
        $inc: { [counterField]: -effectiveRelease, [versionField]: 1 }
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      updated = await Subscription.findOneAndUpdate(
        {
          userId,
          [counterField]: { $gt: 0, $lt: effectiveRelease }
        },
        {
          $set: { [counterField]: 0 },
          $inc: { [versionField]: 1 }
        },
        { returnDocument: 'after' }
      );
    }

    // If counter was still uninitialized (null/missing) during a deletion, initialize from post-deletion DB state
    if (!updated) {
      const sub = await Subscription.findOne({ userId });
      if (sub && sub.cumulativeUsage?.[resourceKey] == null) {
        await this.ensureCumulativeCounterInitialized(userId, resourceKey, sub);
        updated = await Subscription.findOne({ userId });
      }
    }

    // Delete releasing lease AFTER decrement succeeds so concurrent reconciliation never races
    if (reservationId) {
      await this._deleteLease(reservationId);
    }

    return {
      success: true,
      metric: resourceKey,
      released: effectiveRelease,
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
   * When `options.releaseKey` is passed on a connected DB, applies the release
   * at most once atomically using `UserUsage.appliedReleaseKeys` so crash-recovery
   * retries after a counter decrement never double-refund quota.
   *
   * @param {string|mongoose.Types.ObjectId} userId
   * @param {string} metric
   * @param {number} [amount=1]
   * @param {{ releaseKey?: string }} [options]
   * @returns {Promise<{ success: boolean, metric: string, released: number, alreadyReleased?: boolean, currentUsed: number }>}
   */
  async releaseUsage(userId, metric, amount = 1, options = {}) {
    if (!isConsumableMetric(metric)) {
      throw new Error(`Cannot release non-consumable metric: ${metric}`);
    }

    const releaseAmount = parseInt(amount, 10);
    if (isNaN(releaseAmount) || releaseAmount <= 0) {
      throw new Error(`Release amount must be a positive integer, received: ${amount}`);
    }

    const { period } = await this.getOrCreateCurrentUsage(userId);
    const releaseKey = typeof options?.releaseKey === 'string' && options.releaseKey ? options.releaseKey : null;
    const isLiveMongo = mongoose.connection?.readyState === 1;

    if (releaseKey && isLiveMongo) {
      let updated = await UserUsage.findOneAndUpdate(
        {
          userId,
          periodStart: period.start,
          periodEnd: period.end,
          appliedReleaseKeys: { $ne: releaseKey },
          [metric]: { $gte: releaseAmount }
        },
        {
          $inc: { [metric]: -releaseAmount },
          $addToSet: { appliedReleaseKeys: releaseKey }
        },
        { returnDocument: 'after' }
      );

      if (!updated) {
        updated = await UserUsage.findOneAndUpdate(
          {
            userId,
            periodStart: period.start,
            periodEnd: period.end,
            appliedReleaseKeys: { $ne: releaseKey }
          },
          {
            $set: { [metric]: 0 },
            $addToSet: { appliedReleaseKeys: releaseKey }
          },
          { returnDocument: 'after' }
        );

        if (!updated) {
          const fresh = await UserUsage.findOne({
            userId,
            periodStart: period.start,
            periodEnd: period.end
          });
          return {
            success: true,
            metric,
            released: 0,
            alreadyReleased: true,
            currentUsed: fresh ? fresh[metric] : 0
          };
        }
      }

      return {
        success: true,
        metric,
        released: releaseAmount,
        alreadyReleased: false,
        currentUsed: updated ? updated[metric] : 0
      };
    }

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
      { returnDocument: 'after' }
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
        { returnDocument: 'after' }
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
        subscribedPlan: subscription.plan,
        status: subscription.status,
        billingCycle: subscription.billingCycle,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        gateway: subscription.gateway,
        subscriptionSource:
          subscription.subscriptionSource ||
          (subscription.gateway === 'razorpay'
            ? 'razorpay'
            : subscription.gateway === 'complimentary_token'
              ? 'complimentary_token'
              : 'free'),
        complimentary: subscription.complimentary?.tokenId
          ? {
              active: Boolean(subscription.complimentary.active),
              redemptionId: subscription.complimentary.redemptionId
                ? String(subscription.complimentary.redemptionId)
                : null,
              tokenCode: subscription.complimentary.tokenCode || null,
              discountPercentage: subscription.complimentary.discountPercentage ?? null,
              durationType: subscription.complimentary.durationType || null,
              durationDays: subscription.complimentary.durationDays ?? null,
              accessStartsAt: subscription.complimentary.accessStartsAt || null,
              accessEndsAt: subscription.complimentary.accessEndsAt || null,
              revokedAt: subscription.complimentary.revokedAt || null,
              revocationReason: subscription.complimentary.revocationReason || null
            }
          : null,
        gatewaySubscriptionId: subscription.gatewaySubscriptionId || null,
        paymentStatus: subscription.paymentStatus || 'none',
        billingWarning: subscription.billingWarning || null,
        lastPayment: subscription.lastPayment?.paymentId
          ? {
              paymentId: subscription.lastPayment.paymentId,
              amountPaise: subscription.lastPayment.amountPaise,
              currency: subscription.lastPayment.currency || 'INR',
              status: subscription.lastPayment.status,
              paidAt: subscription.lastPayment.paidAt,
              invoiceId: subscription.lastPayment.invoiceId || null
            }
          : null,
        cancellation: subscription.cancellation?.requestedAt
          ? {
              requestedAt: subscription.cancellation.requestedAt,
              effectiveAt: subscription.cancellation.effectiveAt,
              cancelAtPeriodEnd: Boolean(subscription.cancellation.cancelAtPeriodEnd)
            }
          : null,
        pendingCheckout:
          subscription.pendingCheckout?.razorpaySubscriptionId &&
          subscription.pendingCheckout.status !== 'none'
            ? {
                plan: subscription.pendingCheckout.plan,
                billingCycle: subscription.pendingCheckout.billingCycle,
                razorpaySubscriptionId: subscription.pendingCheckout.razorpaySubscriptionId,
                expectedAmountPaise: subscription.pendingCheckout.expectedAmountPaise,
                currency: subscription.pendingCheckout.currency || 'INR',
                status: subscription.pendingCheckout.status,
                updatedAt: subscription.pendingCheckout.updatedAt
              }
            : null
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
