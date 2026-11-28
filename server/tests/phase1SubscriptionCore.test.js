import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';

import {
  PLANS,
  PLAN_KEYS,
  isValidPlan,
  getPlan,
  isConsumableMetric,
  isCumulativeMetric,
  isMetricAllowed,
  getPlanLimit,
  getPlanFeature,
  isUnlimited
} from '../config/plans.js';

import {
  subscriptionService,
  calculateCurrentUsagePeriod
} from '../services/subscriptionService.js';
import { usageService } from '../services/usageService.js';
import {
  ensureSubscription,
  checkQuota as checkQuotaMiddleware,
  checkFeature as checkFeatureMiddleware
} from '../middleware/subscriptionMiddleware.js';
import {
  getSubscriptionDetails,
  getAvailablePlans
} from '../controllers/subscriptionController.js';

describe('LINKORA — Phase 1: Subscription Core & Usage Tracking Suite', () => {
  // In-memory atomic store for concurrency-safe testing without network dependencies
  const store = {
    users: new Map(),
    subscriptions: new Map(),
    usages: new Map(),
    websites: [],
    campaigns: [],
    prospects: []
  };

  function toIdStr(id) {
    if (!id) return '';
    return typeof id === 'object' && id._id ? id._id.toString() : id.toString();
  }

  function getUsageKey(userId, periodStart, periodEnd) {
    const s = periodStart instanceof Date ? periodStart.toISOString() : new Date(periodStart).toISOString();
    const e = periodEnd instanceof Date ? periodEnd.toISOString() : new Date(periodEnd).toISOString();
    return `${toIdStr(userId)}__${s}__${e}`;
  }

  beforeEach(() => {
    store.users.clear();
    store.subscriptions.clear();
    store.usages.clear();
    store.websites = [];
    store.campaigns = [];
    store.prospects = [];

    // Stub User model methods
    User.findById = (id) => {
      const u = store.users.get(toIdStr(id));
      return {
        select: () => Promise.resolve(u ? { ...u } : null)
      };
    };

    User.find = () => {
      const list = Array.from(store.users.values()).map(u => ({ _id: u._id, email: u.email }));
      return {
        lean: () => Promise.resolve(list)
      };
    };

    // Stub Subscription model methods
    Subscription.findOne = (query) => {
      const sub = store.subscriptions.get(toIdStr(query.userId));
      return Promise.resolve(sub ? { ...sub } : null);
    };

    Subscription.countDocuments = (query) => {
      const count = store.subscriptions.has(toIdStr(query.userId)) ? 1 : 0;
      return Promise.resolve(count);
    };

    Subscription.create = (doc) => {
      const id = doc._id || 'sub_' + Math.random().toString(36).substring(2, 9);
      const record = {
        _id: id,
        ...doc,
        userId: toIdStr(doc.userId)
      };
      store.subscriptions.set(record.userId, record);
      return Promise.resolve(record);
    };

    Subscription.findOneAndUpdate = (filter, update, options = {}) => {
      const uid = toIdStr(filter.userId);
      let existing = store.subscriptions.get(uid);

      if (!existing && options.upsert) {
        existing = {
          _id: 'sub_' + Math.random().toString(36).substring(2, 9),
          userId: uid,
          ...(update.$setOnInsert || {}),
          createdAt: new Date(),
          updatedAt: new Date()
        };
        store.subscriptions.set(uid, existing);
        return Promise.resolve({ ...existing });
      }

      if (existing && update.$set) {
        Object.assign(existing, update.$set);
      }

      return Promise.resolve(existing ? { ...existing } : null);
    };

    // Stub UserUsage model with exact MongoDB atomic conditional semantics
    UserUsage.findOne = (query) => {
      const key = getUsageKey(query.userId, query.periodStart, query.periodEnd);
      const doc = store.usages.get(key);
      return Promise.resolve(doc ? { ...doc } : null);
    };

    UserUsage.updateOne = (filter, update, options = {}) => {
      const key = getUsageKey(filter.userId, filter.periodStart, filter.periodEnd);
      let doc = store.usages.get(key);
      if (!doc && options.upsert) {
        doc = {
          _id: 'use_' + Math.random().toString(36).substring(2, 9),
          userId: toIdStr(filter.userId),
          periodStart: new Date(filter.periodStart),
          periodEnd: new Date(filter.periodEnd),
          seoAnalyses: 0,
          backlinkRows: 0,
          competitorAnalyses: 0,
          aiEmailGenerations: 0,
          bulkEmailRecipients: 0,
          ...(update.$setOnInsert || {})
        };
        store.usages.set(key, doc);
      }
      return Promise.resolve({ acknowledged: true });
    };

    UserUsage.findOneAndUpdate = (filter, update, options = {}) => {
      const key = getUsageKey(filter.userId, filter.periodStart, filter.periodEnd);
      let doc = store.usages.get(key);

      // Handle upsert when doc does not exist
      if (!doc && options.upsert) {
        doc = {
          _id: 'use_' + Math.random().toString(36).substring(2, 9),
          userId: toIdStr(filter.userId),
          periodStart: new Date(filter.periodStart),
          periodEnd: new Date(filter.periodEnd),
          seoAnalyses: 0,
          backlinkRows: 0,
          competitorAnalyses: 0,
          aiEmailGenerations: 0,
          bulkEmailRecipients: 0,
          ...(update.$setOnInsert || {})
        };
        store.usages.set(key, doc);
        return Promise.resolve({ ...doc });
      }

      if (!doc) {
        return Promise.resolve(null);
      }

      // Check conditional bounds (e.g. { [metric]: { $lte: maxVal } })
      for (const [keyField, condition] of Object.entries(filter)) {
        if (condition && typeof condition === 'object') {
          if (condition.$lte !== undefined && doc[keyField] > condition.$lte) {
            return Promise.resolve(null); // Condition failed, atomically reject
          }
          if (condition.$gte !== undefined && doc[keyField] < condition.$gte) {
            return Promise.resolve(null); // Condition failed, atomically reject
          }
        }
      }

      // Apply $inc
      if (update.$inc) {
        for (const [m, incVal] of Object.entries(update.$inc)) {
          doc[m] = (doc[m] || 0) + incVal;
        }
      }

      // Apply $set
      if (update.$set) {
        for (const [m, setVal] of Object.entries(update.$set)) {
          doc[m] = setVal;
        }
      }

      store.usages.set(key, doc);
      return Promise.resolve({ ...doc });
    };

    // Stub cumulative models
    Website.countDocuments = (query) => {
      const uid = toIdStr(query.userId);
      const count = store.websites.filter(w => toIdStr(w.userId) === uid).length;
      return Promise.resolve(count);
    };

    Campaign.countDocuments = (query) => {
      const uid = toIdStr(query.userId);
      const count = store.campaigns.filter(c => toIdStr(c.userId) === uid).length;
      return Promise.resolve(count);
    };

    Prospect.countDocuments = (query) => {
      const uid = toIdStr(query.userId);
      const count = store.prospects.filter(p => toIdStr(p.userId) === uid).length;
      return Promise.resolve(count);
    };
  });

  describe('1. Central Plan Configuration (server/config/plans.js)', () => {
    it('defines all four official tiers: free, starter, growth, agency', () => {
      assert.ok(PLANS[PLAN_KEYS.FREE], 'Free plan must exist');
      assert.ok(PLANS[PLAN_KEYS.STARTER], 'Starter plan must exist');
      assert.ok(PLANS[PLAN_KEYS.GROWTH], 'Growth plan must exist');
      assert.ok(PLANS[PLAN_KEYS.AGENCY], 'Agency plan must exist');
    });

    it('verifies exact Free plan pricing, limits, and feature flags', () => {
      const free = PLANS.free;
      assert.equal(free.pricing.monthly, 0);
      assert.equal(free.pricing.annual, 0);

      // Cumulative limits
      assert.equal(free.limits.websites, 1);
      assert.equal(free.limits.campaigns, 1);
      assert.equal(free.limits.savedProspects, 25);

      // Consumable limits
      assert.equal(free.limits.seoAnalyses, 5);
      assert.equal(free.limits.backlinkRows, 500);
      assert.equal(free.limits.competitorAnalyses, 2);
      assert.equal(free.limits.aiEmailGenerations, 5);
      assert.equal(free.limits.bulkEmailRecipients, 10);

      // Feature flags
      assert.equal(free.features.historicalAnalyticsDays, 7);
      assert.equal(free.features.exportCsv, false);
      assert.equal(free.features.exportPdf, false);
      assert.equal(free.features.advancedAnalytics, false);
      assert.equal(free.features.emailSupport, 'none');
    });

    it('verifies exact Starter plan pricing, limits, and feature flags', () => {
      const starter = PLANS.starter;
      assert.equal(starter.pricing.monthly, 499);
      assert.equal(starter.pricing.annual, 4788);

      assert.equal(starter.limits.websites, 3);
      assert.equal(starter.limits.campaigns, 3);
      assert.equal(starter.limits.savedProspects, 250);

      assert.equal(starter.limits.seoAnalyses, 20);
      assert.equal(starter.limits.backlinkRows, 5000);
      assert.equal(starter.limits.competitorAnalyses, 10);
      assert.equal(starter.limits.aiEmailGenerations, 50);
      assert.equal(starter.limits.bulkEmailRecipients, 100);

      assert.equal(starter.features.historicalAnalyticsDays, 30);
      assert.equal(starter.features.exportCsv, true);
      assert.equal(starter.features.exportPdf, false);
      assert.equal(starter.features.advancedAnalytics, false);
      assert.equal(starter.features.emailSupport, 'standard');
    });

    it('verifies exact Growth plan pricing, limits, and feature flags', () => {
      const growth = PLANS.growth;
      assert.equal(growth.pricing.monthly, 999);
      assert.equal(growth.pricing.annual, 9588);

      assert.equal(growth.limits.websites, 10);
      assert.equal(growth.limits.campaigns, 10);
      assert.equal(growth.limits.savedProspects, 1000);

      assert.equal(growth.limits.seoAnalyses, 60);
      assert.equal(growth.limits.backlinkRows, 20000);
      assert.equal(growth.limits.competitorAnalyses, 30);
      assert.equal(growth.limits.aiEmailGenerations, 200);
      assert.equal(growth.limits.bulkEmailRecipients, 500);

      assert.equal(growth.features.historicalAnalyticsDays, 90);
      assert.equal(growth.features.exportCsv, true);
      assert.equal(growth.features.exportPdf, true);
      assert.equal(growth.features.advancedAnalytics, true);
      assert.equal(growth.features.emailSupport, 'priority');
    });

    it('verifies exact Agency plan pricing, limits, and feature flags', () => {
      const agency = PLANS.agency;
      assert.equal(agency.pricing.monthly, 2499);
      assert.equal(agency.pricing.annual, 23988);

      assert.equal(agency.limits.websites, 30);
      assert.equal(agency.limits.campaigns, 30);
      assert.equal(agency.limits.savedProspects, 5000);

      assert.equal(agency.limits.seoAnalyses, 200);
      assert.equal(agency.limits.backlinkRows, 100000);
      assert.equal(agency.limits.competitorAnalyses, 100);
      assert.equal(agency.limits.aiEmailGenerations, 1000);
      assert.equal(agency.limits.bulkEmailRecipients, 2000);

      assert.equal(agency.features.historicalAnalyticsDays, 365);
      assert.equal(agency.features.exportCsv, true);
      assert.equal(agency.features.exportPdf, true);
      assert.equal(agency.features.advancedAnalytics, true);
      assert.equal(agency.features.emailSupport, 'priority');
    });

    it('plan helper functions correctly validate, query, and fallback', () => {
      assert.equal(isValidPlan('free'), true);
      assert.equal(isValidPlan('GROWTH'), true);
      assert.equal(isValidPlan('enterprise'), false);
      assert.equal(isValidPlan(''), false);
      assert.equal(isValidPlan(null), false);

      assert.equal(getPlan('agency').id, 'agency');
      assert.equal(getPlan('invalid_plan').id, 'free'); // fallback to free
      assert.equal(getPlan('invalid_plan', false), null);

      assert.equal(isConsumableMetric('seoAnalyses'), true);
      assert.equal(isConsumableMetric('websites'), false);
      assert.equal(isCumulativeMetric('websites'), true);
      assert.equal(isCumulativeMetric('seoAnalyses'), false);
      assert.equal(isMetricAllowed('unknownMetric'), false);

      assert.equal(getPlanLimit('starter', 'seoAnalyses'), 20);
      assert.equal(getPlanLimit('non_existent', 'seoAnalyses'), 5); // fallback to free
      assert.equal(getPlanFeature('growth', 'exportPdf'), true);
      assert.equal(getPlanFeature('free', 'exportPdf'), false);

      assert.equal(isUnlimited(Infinity), true);
      assert.equal(isUnlimited(-1), true);
      assert.equal(isUnlimited(null), true);
      assert.equal(isUnlimited(100), false);
    });
  });

  describe('2. Subscription Service & Lazy Free Initialization', () => {
    it('automatically and idempotently initializes user without subscription to Free', async () => {
      const userId = '674000000000000000000010';
      store.users.set(userId, { _id: userId, name: 'Free User', email: 'freeuser@linkora.io' });

      // No subscription exists initially
      const initialSub = await Subscription.findOne({ userId });
      assert.equal(initialSub, null);

      // Lazily resolve subscription
      const sub = await subscriptionService.getOrCreateUserSubscription(userId);
      assert.ok(sub);
      assert.equal(sub.plan, 'free');
      assert.equal(sub.status, 'active');
      assert.equal(sub.billingCycle, 'monthly');
      assert.ok(sub.currentPeriodStart);
      assert.ok(sub.currentPeriodEnd);
      assert.equal(sub.gateway, 'none');

      // Calling again returns the exact same record without creating duplicates
      const subAgain = await subscriptionService.getOrCreateUserSubscription(userId);
      assert.equal(subAgain._id.toString(), sub._id.toString());
      const subCount = await Subscription.countDocuments({ userId });
      assert.equal(subCount, 1);
    });

    it('resolves active paid subscription correctly', async () => {
      const userId = '674000000000000000000011';
      store.users.set(userId, { _id: userId, name: 'Paid User', email: 'paid@linkora.io' });

      const futureDate = new Date();
      futureDate.setUTCDate(futureDate.getUTCDate() + 30);

      await Subscription.create({
        userId,
        plan: 'growth',
        status: 'active',
        billingCycle: 'monthly',
        currentPeriodStart: new Date(),
        currentPeriodEnd: futureDate
      });

      const { plan, isFreeFallback } = await subscriptionService.getUserPlan(userId);
      assert.equal(plan.id, 'growth');
      assert.equal(isFreeFallback, false);
      assert.equal(plan.limits.seoAnalyses, 60);
    });

    it('safely falls back to Free plan when paid subscription is expired or cancelled', async () => {
      const userId = '674000000000000000000012';
      store.users.set(userId, { _id: userId, name: 'Expired User', email: 'expired@linkora.io' });

      const pastDate = new Date();
      pastDate.setUTCDate(pastDate.getUTCDate() - 5);

      await Subscription.create({
        userId,
        plan: 'agency',
        status: 'expired',
        billingCycle: 'monthly',
        currentPeriodStart: new Date(Date.now() - 35 * 86400000),
        currentPeriodEnd: pastDate
      });

      const { plan, isFreeFallback } = await subscriptionService.getUserPlan(userId);
      assert.equal(plan.id, 'free');
      assert.equal(isFreeFallback, true);
      assert.equal(plan.limits.seoAnalyses, 5); // Fallback to Free limit
    });
  });

  describe('3. Billing Period & UTC Window Logic', () => {
    it('calculates deterministic monthly usage window based on anchor date', () => {
      const anchor = new Date('2026-01-15T10:00:00.000Z');
      const subscription = { currentPeriodStart: anchor };

      // Test mid-month query
      const now1 = new Date('2026-01-20T12:00:00.000Z');
      const window1 = calculateCurrentUsagePeriod(subscription, now1);
      assert.equal(window1.periodStart.toISOString(), '2026-01-15T10:00:00.000Z');
      assert.equal(window1.periodEnd.toISOString(), '2026-02-15T10:00:00.000Z');

      // Test next month query
      const now2 = new Date('2026-02-16T12:00:00.000Z');
      const window2 = calculateCurrentUsagePeriod(subscription, now2);
      assert.equal(window2.periodStart.toISOString(), '2026-02-15T10:00:00.000Z');
      assert.equal(window2.periodEnd.toISOString(), '2026-03-15T10:00:00.000Z');
    });

    it('clamps month-end day on 31st without day-drift (e.g. Jan 31 -> Feb 28 -> Mar 31)', () => {
      const anchor = new Date('2026-01-31T12:00:00.000Z');
      const subscription = { currentPeriodStart: anchor };

      // In February (non-leap year 2026, 28 days)
      const nowFeb = new Date('2026-02-15T12:00:00.000Z');
      const windowFeb = calculateCurrentUsagePeriod(subscription, nowFeb);
      assert.equal(windowFeb.periodStart.toISOString(), '2026-01-31T12:00:00.000Z');
      assert.equal(windowFeb.periodEnd.toISOString(), '2026-02-28T12:00:00.000Z');

      // In March (31 days)
      const nowMar = new Date('2026-03-10T12:00:00.000Z');
      const windowMar = calculateCurrentUsagePeriod(subscription, nowMar);
      assert.equal(windowMar.periodStart.toISOString(), '2026-02-28T12:00:00.000Z');
      assert.equal(windowMar.periodEnd.toISOString(), '2026-03-31T12:00:00.000Z');
    });
  });

  describe('4. Atomic Usage Reservation, Quota Exhaustion & Concurrency', () => {
    const testUserId = '674000000000000000000020';

    beforeEach(async () => {
      store.users.set(testUserId, { _id: testUserId, name: 'Quota User', email: 'quota@linkora.io' });
      await subscriptionService.getOrCreateUserSubscription(testUserId);
    });

    it('reserves consumable usage atomically within limit', async () => {
      const res1 = await usageService.reserveUsage(testUserId, 'seoAnalyses', 2);
      assert.equal(res1.allowed, true);
      assert.equal(res1.code, 'SUCCESS');
      assert.equal(res1.used, 2);
      assert.equal(res1.limit, 5);
      assert.equal(res1.remaining, 3);

      const res2 = await usageService.reserveUsage(testUserId, 'seoAnalyses', 2);
      assert.equal(res2.allowed, true);
      assert.equal(res2.used, 4);
      assert.equal(res2.remaining, 1);
    });

    it('rejects reservation when requested amount exceeds remaining quota (QUOTA_EXCEEDED)', async () => {
      // Reserve 4 units
      await usageService.reserveUsage(testUserId, 'seoAnalyses', 4);

      // Currently used is 4, limit is 5, remaining is 1. Requesting 2 must fail.
      const res = await usageService.reserveUsage(testUserId, 'seoAnalyses', 2);
      assert.equal(res.allowed, false);
      assert.equal(res.code, 'QUOTA_EXCEEDED');
      assert.equal(res.used, 4);
      assert.equal(res.limit, 5);
      assert.equal(res.remaining, 1);
      assert.equal(res.requested, 2);
      assert.ok(res.message.includes('Quota exceeded'));
    });

    it('reserves the exact last unit to reach 100% quota', async () => {
      await usageService.reserveUsage(testUserId, 'seoAnalyses', 4);

      const res = await usageService.reserveUsage(testUserId, 'seoAnalyses', 1);
      assert.equal(res.allowed, true);
      assert.equal(res.used, 5);
      assert.equal(res.remaining, 0);

      // Now completely exhausted
      const exhausted = await usageService.reserveUsage(testUserId, 'seoAnalyses', 1);
      assert.equal(exhausted.allowed, false);
      assert.equal(exhausted.code, 'QUOTA_EXCEEDED');
      assert.equal(exhausted.used, 5);
      assert.equal(exhausted.remaining, 0);
    });

    it('rejects invalid metrics and invalid amounts', async () => {
      const invalidMetric = await usageService.reserveUsage(testUserId, 'invalidMetric', 1);
      assert.equal(invalidMetric.allowed, false);
      assert.equal(invalidMetric.code, 'INVALID_METRIC');

      const nonConsumable = await usageService.reserveUsage(testUserId, 'websites', 1);
      assert.equal(nonConsumable.allowed, false);
      assert.equal(nonConsumable.code, 'INVALID_METRIC');

      const negativeAmount = await usageService.reserveUsage(testUserId, 'seoAnalyses', -1);
      assert.equal(negativeAmount.allowed, false);
      assert.equal(negativeAmount.code, 'INVALID_AMOUNT');

      const zeroAmount = await usageService.reserveUsage(testUserId, 'seoAnalyses', 0);
      assert.equal(zeroAmount.allowed, false);
      assert.equal(zeroAmount.code, 'INVALID_AMOUNT');
    });

    it('concurrency test: simultaneous parallel reservations cannot exceed quota', async () => {
      const concUserId = '674000000000000000000021';
      store.users.set(concUserId, { _id: concUserId, name: 'Concurrent User', email: 'conc@linkora.io' });
      await subscriptionService.getOrCreateUserSubscription(concUserId);

      // First reserve 3 units of aiEmailGenerations (limit 5 on free tier) so exactly 2 remain
      const initial = await usageService.reserveUsage(concUserId, 'aiEmailGenerations', 3);
      assert.equal(initial.used, 3);
      assert.equal(initial.remaining, 2);

      // Launch 10 simultaneous requests attempting to reserve 1 unit each
      const promises = Array.from({ length: 10 }).map(() =>
        usageService.reserveUsage(concUserId, 'aiEmailGenerations', 1)
      );

      const results = await Promise.all(promises);

      const successes = results.filter(r => r.allowed === true);
      const failures = results.filter(r => r.allowed === false);

      // Exactly 2 must succeed, and exactly 8 must fail!
      assert.equal(successes.length, 2, 'Exactly 2 reservations should succeed');
      assert.equal(failures.length, 8, 'Exactly 8 reservations should be rejected');
      failures.forEach(f => assert.equal(f.code, 'QUOTA_EXCEEDED'));

      // Final usage must be exactly 5
      const remaining = await usageService.getRemainingUsage(concUserId, 'aiEmailGenerations');
      assert.equal(remaining, 0);

      const check = await usageService.checkQuota(concUserId, 'aiEmailGenerations', 1);
      assert.equal(check.used, 5);
    });
  });

  describe('5. Usage Release & Rollback Safety', () => {
    const relUserId = '674000000000000000000030';

    beforeEach(async () => {
      store.users.set(relUserId, { _id: relUserId, name: 'Release User', email: 'release@linkora.io' });
      await subscriptionService.getOrCreateUserSubscription(relUserId);
    });

    it('successfully releases reserved usage and decreases counter', async () => {
      await usageService.reserveUsage(relUserId, 'competitorAnalyses', 2);
      const before = await usageService.checkQuota(relUserId, 'competitorAnalyses', 1);
      assert.equal(before.used, 2);

      // Release 1 unit
      const releaseRes = await usageService.releaseUsage(relUserId, 'competitorAnalyses', 1);
      assert.equal(releaseRes.success, true);
      assert.equal(releaseRes.released, 1);
      assert.equal(releaseRes.currentUsed, 1);

      const after = await usageService.checkQuota(relUserId, 'competitorAnalyses', 1);
      assert.equal(after.used, 1);
      assert.equal(after.remaining, 1);
    });

    it('safely clamps counter to 0 and never allows negative usage', async () => {
      await usageService.reserveUsage(relUserId, 'competitorAnalyses', 1);

      // Currently used is 1. Attempt to release 5 units (e.g. error or double rollback)
      const releaseRes = await usageService.releaseUsage(relUserId, 'competitorAnalyses', 5);
      assert.equal(releaseRes.success, true);
      assert.equal(releaseRes.currentUsed, 0);

      const check = await usageService.checkQuota(relUserId, 'competitorAnalyses', 1);
      assert.equal(check.used, 0);
      assert.ok(check.used >= 0);
    });
  });

  describe('6. Cumulative Quota Checks (Websites, Campaigns, Prospects)', () => {
    const cumUserId = '674000000000000000000040';

    beforeEach(async () => {
      store.users.set(cumUserId, { _id: cumUserId, name: 'Cumulative User', email: 'cum@linkora.io' });
      await subscriptionService.getOrCreateUserSubscription(cumUserId);
    });

    it('evaluates cumulative entity counts against plan limits', async () => {
      // Free limit: 1 website
      const initialCheck = await usageService.checkQuota(cumUserId, 'websites', 1);
      assert.equal(initialCheck.allowed, true);
      assert.equal(initialCheck.used, 0);
      assert.equal(initialCheck.limit, 1);
      assert.equal(initialCheck.remaining, 1);

      // Add 1 website to store
      store.websites.push({ userId: cumUserId, domain: 'site-a.com' });

      // Checking quota for another website now exceeds quota
      const fullCheck = await usageService.checkQuota(cumUserId, 'websites', 1);
      assert.equal(fullCheck.allowed, false);
      assert.equal(fullCheck.code, 'QUOTA_EXCEEDED');
      assert.equal(fullCheck.used, 1);
      assert.equal(fullCheck.remaining, 0);
    });
  });

  describe('7. Existing Users Migration & Data Preservation', () => {
    it('idempotently initializes existing users without deleting or archiving user resources', async () => {
      const legacyId = '674000000000000000000050';
      store.users.set(legacyId, { _id: legacyId, name: 'Legacy User', email: 'legacy@linkora.io' });

      // User already has 3 websites (exceeding Free limit of 1)
      store.websites.push(
        { userId: legacyId, domain: 'legacy-site-1.com' },
        { userId: legacyId, domain: 'legacy-site-2.com' },
        { userId: legacyId, domain: 'legacy-site-3.com' }
      );

      const initialCount = await Website.countDocuments({ userId: legacyId });
      assert.equal(initialCount, 3);

      // Run batch migration
      const migrationResult = await subscriptionService.initializeAllUsersToFree();
      assert.ok(migrationResult.totalUsers > 0);

      // Verify legacy user's data is 100% intact
      const postCount = await Website.countDocuments({ userId: legacyId });
      assert.equal(postCount, 3, 'Existing user websites must remain untouched');

      // Verify user has an active Free subscription
      const sub = await Subscription.findOne({ userId: legacyId });
      assert.ok(sub);
      assert.equal(sub.plan, 'free');
      assert.equal(sub.status, 'active');

      // Re-running migration produces 0 new initializations and duplicates nothing
      const reRun = await subscriptionService.initializeAllUsersToFree();
      assert.equal(reRun.initializedCount, 0);
      assert.ok(reRun.alreadyHadCount >= migrationResult.totalUsers);
    });
  });

  describe('8. Subscription Middleware Foundation', () => {
    const mwUserId = '674000000000000000000060';
    let mwUser;

    beforeEach(async () => {
      mwUser = { _id: mwUserId, name: 'Middleware User', email: 'mw@linkora.io' };
      store.users.set(mwUserId, mwUser);
      await subscriptionService.getOrCreateUserSubscription(mwUserId);
    });

    it('ensureSubscription attaches req.subscription and req.plan', async () => {
      const req = { user: mwUser };
      const res = {};
      let nextCalled = false;

      await ensureSubscription(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true);
      assert.ok(req.subscription);
      assert.ok(req.plan);
      assert.equal(req.plan.id, 'free');
    });

    it('checkQuota middleware passes when quota available and rejects with 403 when exceeded', async () => {
      const reqPass = { user: mwUser };
      let passCalled = false;

      const mw = checkQuotaMiddleware('backlinkRows', 100);
      await mw(reqPass, {}, () => {
        passCalled = true;
      });
      assert.equal(passCalled, true);
      assert.ok(reqPass.quota);
      assert.equal(reqPass.quota.allowed, true);

      // Request exceeding free limit of 500
      let statusCode = null;
      let errorBody = null;
      const resFail = {
        status: (code) => {
          statusCode = code;
          return {
            json: (data) => {
              errorBody = data;
            }
          };
        }
      };

      const mwExceed = checkQuotaMiddleware('backlinkRows', 600);
      await mwExceed({ user: mwUser }, resFail, () => {});

      assert.equal(statusCode, 403);
      assert.equal(errorBody.success, false);
      assert.equal(errorBody.code, 'QUOTA_EXCEEDED');
      assert.equal(errorBody.limit, 500);
      assert.equal(errorBody.requested, 600);
    });

    it('checkFeature middleware blocks disabled features with 403 FEATURE_NOT_AVAILABLE', async () => {
      let statusCode = null;
      let errorBody = null;
      const resFail = {
        status: (code) => {
          statusCode = code;
          return {
            json: (data) => {
              errorBody = data;
            }
          };
        }
      };

      // Free plan does not have exportPdf
      const mwFeature = checkFeatureMiddleware('exportPdf');
      await mwFeature({ user: mwUser }, resFail, () => {});

      assert.equal(statusCode, 403);
      assert.equal(errorBody.success, false);
      assert.equal(errorBody.code, 'FEATURE_NOT_AVAILABLE');
      assert.equal(errorBody.feature, 'exportPdf');
      assert.equal(errorBody.plan, 'free');
    });
  });

  describe('9. Subscription Controller & API Logic', () => {
    const apiUserId = '674000000000000000000070';
    let apiUser;

    beforeEach(async () => {
      apiUser = { _id: apiUserId, name: 'API User', email: 'apisub@linkora.io' };
      store.users.set(apiUserId, apiUser);
    });

    it('rejects unauthenticated requests to getSubscriptionDetails with 401', async () => {
      const req = { user: null };
      let statusCode = null;
      let responseBody = null;

      const res = {
        status: (code) => {
          statusCode = code;
          return {
            json: (data) => {
              responseBody = data;
            }
          };
        }
      };

      await getSubscriptionDetails(req, res, () => {});

      assert.equal(statusCode, 401);
      assert.equal(responseBody.success, false);
      assert.ok(responseBody.message.includes('Unauthorized'));
    });

    it('returns 200 with complete subscription breakdown for authenticated user', async () => {
      const req = { user: apiUser };
      let statusCode = null;
      let responseBody = null;

      const res = {
        status: (code) => {
          statusCode = code;
          return {
            json: (data) => {
              responseBody = data;
            }
          };
        }
      };

      await getSubscriptionDetails(req, res, () => {});

      assert.equal(statusCode, 200);
      assert.equal(responseBody.success, true);
      assert.ok(responseBody.data);

      const { plan, subscription, period, features, usage } = responseBody.data;

      assert.equal(plan.id, 'free');
      assert.equal(plan.name, 'Free');
      assert.equal(subscription.status, 'active');
      assert.ok(period.start);
      assert.ok(period.end);

      assert.equal(features.historicalAnalyticsDays, 7);
      assert.equal(features.exportCsv, false);

      // Verify usage metrics breakdown contains consumable and cumulative metrics
      assert.ok(usage.seoAnalyses);
      assert.equal(usage.seoAnalyses.limit, 5);
      assert.equal(usage.seoAnalyses.used, 0);
      assert.equal(usage.seoAnalyses.remaining, 5);

      assert.ok(usage.backlinkRows);
      assert.equal(usage.backlinkRows.limit, 500);

      assert.ok(usage.websites);
      assert.equal(usage.websites.limit, 1);

      assert.ok(usage.campaigns);
      assert.equal(usage.campaigns.limit, 1);

      assert.ok(usage.savedProspects);
      assert.equal(usage.savedProspects.limit, 25);
    });

    it('ensures user isolation: authenticated user cannot see or alter other users data', async () => {
      const otherUserId = '674000000000000000000071';
      const otherUser = { _id: otherUserId, name: 'Other User', email: 'other@linkora.io' };
      store.users.set(otherUserId, otherUser);

      // Put some usage on otherUser
      await usageService.reserveUsage(otherUserId, 'seoAnalyses', 3);

      let bodyA = null;
      const resA = {
        status: () => ({
          json: (data) => {
            bodyA = data;
          }
        })
      };
      await getSubscriptionDetails({ user: apiUser }, resA, () => {});
      assert.equal(bodyA.data.usage.seoAnalyses.used, 0);

      let bodyB = null;
      const resB = {
        status: () => ({
          json: (data) => {
            bodyB = data;
          }
        })
      };
      await getSubscriptionDetails({ user: otherUser }, resB, () => {});
      assert.equal(bodyB.data.usage.seoAnalyses.used, 3);
    });

    it('getAvailablePlans returns public plans catalog with 4 plans', async () => {
      let statusCode = null;
      let responseBody = null;

      const res = {
        status: (code) => {
          statusCode = code;
          return {
            json: (data) => {
              responseBody = data;
            }
          };
        }
      };

      await getAvailablePlans({}, res, () => {});

      assert.equal(statusCode, 200);
      assert.equal(responseBody.success, true);
      assert.ok(Array.isArray(responseBody.plans));
      assert.equal(responseBody.plans.length, 4);
      const planIds = responseBody.plans.map(p => p.id);
      assert.deepEqual(planIds.sort(), ['agency', 'free', 'growth', 'starter']);
    });
  });
});
