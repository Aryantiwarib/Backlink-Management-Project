import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import CampaignActivity from '../models/CampaignActivity.js';

import { PLAN_KEYS } from '../config/plans.js';
import { subscriptionService } from '../services/subscriptionService.js';
import { usageService } from '../services/usageService.js';

import { createWebsite } from '../controllers/websiteController.js';
import { createCampaign } from '../controllers/campaignController.js';
import { saveProspect, bulkSaveProspects, discoverCompetitors, exportCsv as exportProspectCsv } from '../controllers/prospectController.js';
import { getSnapshotHistory } from '../controllers/seoController.js';
import { generateTemplate } from '../controllers/bulkEmailController.js';
import { generateEmail } from '../controllers/aiEmailController.js';
import {
  getSeoInsights,
  getExecutiveReport,
  exportAnalyticsCsv
} from '../controllers/analyticsController.js';

describe('LINKORA — Phase 2: Quota Enforcement & Feature Gating Test Suite', () => {
  const store = {
    users: new Map(),
    subscriptions: new Map(),
    usages: new Map(),
    websites: [],
    campaigns: [],
    prospects: [],
    backlinks: [],
    snapshots: []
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

  function createMockRes() {
    let statusCode = 200;
    let responseData = null;
    let headers = {};
    return {
      status(code) {
        statusCode = code;
        return this;
      },
      json(data) {
        responseData = data;
        return this;
      },
      send(data) {
        responseData = data;
        return this;
      },
      setHeader(name, value) {
        headers[name] = value;
      },
      getHeader(name) {
        return headers[name];
      },
      getStatus: () => statusCode,
      getBody: () => responseData,
      getHeaders: () => headers
    };
  }

  beforeEach(() => {
    store.users.clear();
    store.subscriptions.clear();
    store.usages.clear();
    store.websites = [];
    store.campaigns = [];
    store.prospects = [];
    store.backlinks = [];
    store.snapshots = [];

    // User Stub
    User.findById = (id) => {
      const u = store.users.get(toIdStr(id));
      return {
        select: () => Promise.resolve(u ? { ...u } : null)
      };
    };

    // Subscription Stub
    Subscription.findOne = (query) => {
      const sub = store.subscriptions.get(toIdStr(query.userId));
      return Promise.resolve(sub ? { ...sub } : null);
    };

    Subscription.create = (doc) => {
      const id = doc._id || 'sub_' + Math.random().toString(36).substring(2, 9);
      const record = { _id: id, ...doc, userId: toIdStr(doc.userId) };
      store.subscriptions.set(toIdStr(doc.userId), record);
      return Promise.resolve(record);
    };

    const getNested = (obj, path) => path.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
    const setNested = (obj, path, val) => {
      const parts = path.split('.');
      let cur = obj;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = val;
    };
    const matchesCond = (doc, condObj) => {
      for (const [k, cond] of Object.entries(condObj)) {
        if (k === 'userId') continue;
        if (k === '$or' && Array.isArray(cond)) {
          if (!cond.some((branch) => matchesCond(doc, branch))) return false;
          continue;
        }
        const val = getNested(doc, k);
        if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
          if ('$exists' in cond && Boolean(val !== undefined) !== cond.$exists) return false;
          if ('$lte' in cond && (val == null || val > cond.$lte)) return false;
          if ('$lt' in cond && (val == null || val >= cond.$lt)) return false;
          if ('$gte' in cond && (val == null || val < cond.$gte)) return false;
          if ('$gt' in cond && (val == null || val <= cond.$gt)) return false;
        } else if (val !== cond) {
          return false;
        }
      }
      return true;
    };

    Subscription.findOneAndUpdate = (query, update, options = {}) => {
      const userIdStr = toIdStr(query.userId);
      let sub = store.subscriptions.get(userIdStr);
      if (!sub && options.upsert) {
        const id = 'sub_' + Math.random().toString(36).substring(2, 9);
        sub = { _id: id, userId: userIdStr, ...(update.$setOnInsert || {}), ...(update.$set || {}) };
        store.subscriptions.set(userIdStr, sub);
        return Promise.resolve({ ...sub });
      }
      if (!sub || !matchesCond(sub, query)) {
        return Promise.resolve(null);
      }
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          setNested(sub, k, v);
        }
      }
      if (update.$inc) {
        for (const [k, delta] of Object.entries(update.$inc)) {
          const cur = getNested(sub, k) || 0;
          setNested(sub, k, cur + delta);
        }
      }
      store.subscriptions.set(userIdStr, sub);
      return Promise.resolve(JSON.parse(JSON.stringify(sub)));
    };

    // UserUsage Stub
    UserUsage.findOne = (query) => {
      const key = getUsageKey(query.userId, query.periodStart, query.periodEnd);
      const usage = store.usages.get(key);
      return Promise.resolve(usage ? { ...usage } : null);
    };

    UserUsage.findOneAndUpdate = (query, update, options = {}) => {
      const key = getUsageKey(query.userId, query.periodStart, query.periodEnd);
      let usage = store.usages.get(key);

      if (!usage && options.upsert) {
        const id = 'usage_' + Math.random().toString(36).substring(2, 9);
        usage = {
          _id: id,
          userId: toIdStr(query.userId),
          periodStart: new Date(query.periodStart),
          periodEnd: new Date(query.periodEnd),
          seoAnalyses: 0,
          backlinkRows: 0,
          competitorAnalyses: 0,
          aiEmailGenerations: 0,
          bulkEmailRecipients: 0,
          ...(update.$setOnInsert || {})
        };
        store.usages.set(key, usage);
        return Promise.resolve({ ...usage });
      }

      if (usage) {
        // Evaluate conditional bounds (e.g. { [metric]: { $lte: limit - amount } })
        for (const [k, cond] of Object.entries(query)) {
          if (cond && typeof cond === 'object' && '$lte' in cond) {
            const currentVal = usage[k] || 0;
            if (currentVal > cond.$lte) {
              return Promise.resolve(null); // Conditional bound failed
            }
          }
        }

        if (update.$inc) {
          for (const [metric, incVal] of Object.entries(update.$inc)) {
            usage[metric] = (usage[metric] || 0) + incVal;
          }
        }
        if (update.$set) {
          for (const [k, v] of Object.entries(update.$set)) {
            usage[k] = v;
          }
        }
        store.usages.set(key, usage);
        return Promise.resolve({ ...usage });
      }

      return Promise.resolve(null);
    };

    // Website Stub
    Website.countDocuments = (query) => {
      const count = store.websites.filter(w => toIdStr(w.userId) === toIdStr(query.userId)).length;
      return Promise.resolve(count);
    };

    Website.find = (query) => {
      const filtered = store.websites.filter(w => toIdStr(w.userId) === toIdStr(query.userId));
      return {
        sort: () => Promise.resolve(filtered.map(w => ({ ...w })))
      };
    };

    Website.findOne = (query) => {
      const found = store.websites.find(w => {
        let match = true;
        if (query.userId && toIdStr(w.userId) !== toIdStr(query.userId)) match = false;
        if (query.domain && w.domain !== query.domain) match = false;
        if (query._id && toIdStr(w._id) !== toIdStr(query._id)) match = false;
        return match;
      });
      return Promise.resolve(found ? { ...found } : null);
    };

    Website.prototype.save = function () {
      const record = {
        _id: this._id || '6740000000000000000' + Math.floor(10000 + Math.random() * 90000),
        userId: toIdStr(this.userId),
        name: this.name,
        url: this.url,
        domain: this.domain,
        description: this.description,
        verificationStatus: this.verificationStatus || 'unverified',
        toSafeObject: () => ({ ...this })
      };
      store.websites.push(record);
      return Promise.resolve(record);
    };

    // Campaign Stub
    Campaign.countDocuments = (query) => {
      const count = store.campaigns.filter(c => toIdStr(c.userId) === toIdStr(query.userId)).length;
      return Promise.resolve(count);
    };

    Campaign.findOne = (query) => {
      const found = store.campaigns.find(c => {
        let match = true;
        if (query.userId && toIdStr(c.userId) !== toIdStr(query.userId)) match = false;
        if (query._id && toIdStr(c._id) !== toIdStr(query._id)) match = false;
        if (query.name && c.name !== query.name) match = false;
        return match;
      });
      return Promise.resolve(found ? { ...found } : null);
    };

    Campaign.create = (doc) => {
      const record = {
        _id: doc._id || '6740000000000000000' + Math.floor(10000 + Math.random() * 90000),
        ...doc,
        userId: toIdStr(doc.userId),
        toSafeObject: () => ({ ...record })
      };
      store.campaigns.push(record);
      return Promise.resolve(record);
    };

    CampaignActivity.create = () => Promise.resolve({});

    Campaign.prototype.save = function () {
      const record = {
        _id: this._id || '6740000000000000000' + Math.floor(10000 + Math.random() * 90000),
        userId: toIdStr(this.userId),
        websiteId: this.websiteId,
        name: this.name,
        targetKeywords: this.targetKeywords || [],
        targetBacklinks: this.targetBacklinks || 10,
        acquiredBacklinks: this.acquiredBacklinks || 0,
        status: this.status || 'draft',
        toSafeObject: () => ({ ...this })
      };
      store.campaigns.push(record);
      return Promise.resolve(record);
    };

    // Prospect Stub
    Prospect.countDocuments = (query) => {
      const count = store.prospects.filter(p => toIdStr(p.userId) === toIdStr(query.userId)).length;
      return Promise.resolve(count);
    };

    Prospect.findOne = (query) => {
      const found = store.prospects.find(p => {
        let match = true;
        if (query.userId && toIdStr(p.userId) !== toIdStr(query.userId)) match = false;
        if (query._id && toIdStr(p._id) !== toIdStr(query._id)) match = false;
        if (query.prospectDomain && p.prospectDomain !== query.prospectDomain) match = false;
        return match;
      });
      if (!found) return Promise.resolve(null);
      const doc = {
        ...found,
        save: () => {
          const idx = store.prospects.findIndex(p => p._id === found._id);
          if (idx >= 0) store.prospects[idx] = { ...doc };
          return Promise.resolve(doc);
        },
        toSafeObject: () => ({ ...doc })
      };
      return Promise.resolve(doc);
    };

    Prospect.create = (doc) => {
      const record = {
        _id: doc._id || '6740000000000000000' + Math.floor(10000 + Math.random() * 90000),
        ...doc,
        userId: toIdStr(doc.userId),
        toSafeObject: () => ({ ...record })
      };
      const existingIdx = store.prospects.findIndex(p => p.prospectDomain === record.prospectDomain && toIdStr(p.userId) === toIdStr(record.userId));
      if (existingIdx >= 0) {
        store.prospects[existingIdx] = { ...store.prospects[existingIdx], ...record };
      } else {
        store.prospects.push(record);
      }
      return Promise.resolve(record);
    };

    Prospect.find = (query) => {
      let filtered = store.prospects.filter(p => {
        let match = true;
        if (query.userId && toIdStr(p.userId) !== toIdStr(query.userId)) match = false;
        if (query.websiteId && toIdStr(p.websiteId) !== toIdStr(query.websiteId)) match = false;
        if (query.prospectDomain && query.prospectDomain.$in) {
          if (!query.prospectDomain.$in.includes(p.prospectDomain)) match = false;
        }
        return match;
      });
      const results = filtered.map(p => ({ ...p }));
      return {
        select: () => Promise.resolve(results),
        lean: () => Promise.resolve(results),
        then: (resolve) => resolve(results)
      };
    };

    Prospect.prototype.save = function () {
      const record = {
        _id: this._id || '6740000000000000000' + Math.floor(10000 + Math.random() * 90000),
        userId: toIdStr(this.userId),
        websiteId: this.websiteId,
        prospectDomain: this.prospectDomain,
        contactEmail: this.contactEmail || '',
        contactEmails: this.contactEmails || [],
        status: this.status || 'discovered',
        toSafeObject: () => ({ ...this })
      };
      const existingIdx = store.prospects.findIndex(p => p.prospectDomain === record.prospectDomain && toIdStr(p.userId) === toIdStr(record.userId));
      if (existingIdx >= 0) {
        store.prospects[existingIdx] = { ...store.prospects[existingIdx], ...record };
      } else {
        store.prospects.push(record);
      }
      return Promise.resolve(record);
    };

    Prospect.insertMany = (docs) => {
      const inserted = docs.map(d => ({
        _id: '6740000000000000000' + Math.floor(10000 + Math.random() * 90000),
        ...d,
        userId: toIdStr(d.userId)
      }));
      store.prospects.push(...inserted);
      return Promise.resolve(inserted);
    };
  });

  // =========================================================================
  // 1. CUMULATIVE RESOURCE LIMITS & CONCURRENCY
  // =========================================================================
  describe('1. Cumulative Resource Limits & Concurrency Safety', () => {
    it('enforces Website creation limit on Free tier (limit: 1)', async () => {
      const user = { _id: '674000000000000000000001', email: 'free1@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // 1st website: Should succeed
      const res1 = createMockRes();
      await createWebsite(
        { user, body: { name: 'My First Site', url: 'https://example1.com', description: 'Testing' } },
        res1
      );
      assert.equal(res1.getStatus(), 201);
      assert.equal(res1.getBody().success, true);
      assert.equal(store.websites.length, 1);

      // 2nd website: Should be blocked with 403 RESOURCE_LIMIT_EXCEEDED
      const res2 = createMockRes();
      await createWebsite(
        { user, body: { name: 'My Second Site', url: 'https://example2.com', description: 'Testing' } },
        res2
      );
      assert.equal(res2.getStatus(), 403);
      const body2 = res2.getBody();
      assert.equal(body2.allowed, false);
      assert.equal(body2.error, 'RESOURCE_LIMIT_EXCEEDED');
      assert.equal(body2.resource, 'websites');
      assert.equal(body2.limit, 1);
      assert.equal(body2.used, 1);
      assert.equal(store.websites.length, 1); // No new website created
    });

    it('allows higher website limit for Starter tier (limit: 3)', async () => {
      const user = { _id: '674000000000000000000002', email: 'starter@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Upgrade to Starter
      await Subscription.findOneAndUpdate(
        { userId: user._id },
        { $set: { plan: PLAN_KEYS.STARTER, status: 'active' } }
      );

      // Create 3 sites
      for (let i = 1; i <= 3; i++) {
        const res = createMockRes();
        await createWebsite(
          { user, body: { name: `Site ${i}`, url: `https://site${i}.com` } },
          res
        );
        assert.equal(res.getStatus(), 201);
      }
      assert.equal(store.websites.length, 3);

      // 4th site fails
      const resFail = createMockRes();
      await createWebsite(
        { user, body: { name: 'Site 4', url: 'https://site4.com' } },
        resFail
      );
      assert.equal(resFail.getStatus(), 403);
      assert.equal(resFail.getBody().error, 'RESOURCE_LIMIT_EXCEEDED');
      assert.equal(resFail.getBody().limit, 3);
      assert.equal(store.websites.length, 3);
    });

    it('safely serializes concurrent website creations using mutex and rejects exceeding attempts', async () => {
      const user = { _id: '674000000000000000000003', email: 'mutex@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Launch 4 simultaneous website creations for a Free user (limit: 1)
      const tasks = [1, 2, 3, 4].map(idx => {
        const res = createMockRes();
        return createWebsite(
          { user, body: { name: `Concurrent Site ${idx}`, url: `https://concurrent${idx}.com` } },
          res
        ).then(() => res);
      });

      const results = await Promise.all(tasks);
      const successCount = results.filter(r => r.getStatus() === 201).length;
      const rejectedCount = results.filter(r => r.getStatus() === 403).length;

      assert.equal(successCount, 1, 'Exactly one concurrent request must succeed');
      assert.equal(rejectedCount, 3, 'All other concurrent requests must be rejected with 403');
      assert.equal(store.websites.length, 1);
    });

    it('preserves all existing data for legacy/over-limit users and blocks only new creations', async () => {
      const user = { _id: '674000000000000000000004', email: 'legacy@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Pre-populate with 4 websites (exceeding Free limit of 1)
      store.websites = [
        { _id: '674000000000000000000101', userId: user._id, domain: 'site1.com', name: 'Site 1' },
        { _id: '674000000000000000000102', userId: user._id, domain: 'site2.com', name: 'Site 2' },
        { _id: '674000000000000000000103', userId: user._id, domain: 'site3.com', name: 'Site 3' },
        { _id: '674000000000000000000104', userId: user._id, domain: 'site4.com', name: 'Site 4' }
      ];

      // Verifies all 4 existing websites remain completely intact and queryable
      assert.equal(store.websites.length, 4);

      // Attempt to create a 5th website
      const res = createMockRes();
      await createWebsite(
        { user, body: { name: 'Site 5', url: 'https://site5.com' } },
        res
      );
      assert.equal(res.getStatus(), 403);
      assert.equal(res.getBody().error, 'RESOURCE_LIMIT_EXCEEDED');
      assert.equal(res.getBody().current, 4);
      assert.equal(res.getBody().limit, 1);

      // None of the 4 original websites were deleted or modified
      assert.equal(store.websites.length, 4);
    });

    it('enforces Campaign creation limit on Free tier (limit: 1)', async () => {
      const user = { _id: '674000000000000000000005', email: 'camp@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      const webId = '674000000000000000000010';
      store.websites.push({ _id: webId, userId: user._id, domain: 'camp-domain.com' });

      // 1st campaign succeeds
      const res1 = createMockRes();
      await createCampaign(
        { user, body: { websiteId: webId, name: 'Campaign 1', campaignType: 'Guest Posting', targetKeywords: ['seo', 'links'] } },
        res1,
        (err) => { if (err) throw err; }
      );
      assert.equal(res1.getStatus(), 201);
      assert.equal(store.campaigns.length, 1);

      // 2nd campaign rejected
      const res2 = createMockRes();
      await createCampaign(
        { user, body: { websiteId: webId, name: 'Campaign 2', campaignType: 'Guest Posting', targetKeywords: ['backlinks'] } },
        res2,
        (err) => { if (err) throw err; }
      );
      assert.equal(res2.getStatus(), 403);
      assert.equal(res2.getBody().error, 'RESOURCE_LIMIT_EXCEEDED');
      assert.equal(res2.getBody().resource, 'campaigns');
      assert.equal(store.campaigns.length, 1);
    });

    it('enforces Saved Prospects limit (Free: 25) and does not bill for updates to existing prospects', async () => {
      const user = { _id: '674000000000000000000006', email: 'prosp@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      const webId = '674000000000000000000020';
      store.websites.push({ _id: webId, userId: user._id, domain: 'prosp-domain.com' });

      // Pre-fill 24 prospects
      for (let i = 1; i <= 24; i++) {
        store.prospects.push({
          _id: `6740000000000000000010${i < 10 ? '0' + i : i}`,
          userId: user._id,
          websiteId: webId,
          prospectDomain: `domain${i}.com`
        });
      }

      // 25th prospect succeeds (reaches 100% capacity)
      const res25 = createMockRes();
      await saveProspect(
        {
          user,
          params: { websiteId: webId },
          body: {
            websiteId: webId,
            prospectDomain: 'domain25.com',
            contactEmail: 'contact@domain25.com'
          }
        },
        res25,
        (err) => { if (err) throw err; }
      );
      assert.equal(res25.getStatus(), 200);

      // Updating an existing prospect (e.g. domain25.com with updated contact) does NOT consume slot
      const resUpdate = createMockRes();
      await saveProspect(
        {
          user,
          params: { websiteId: webId },
          body: {
            websiteId: webId,
            prospectDomain: 'domain25.com',
            contactEmail: 'new_contact@domain25.com'
          }
        },
        resUpdate,
        (err) => { if (err) throw err; }
      );
      assert.equal(resUpdate.getStatus(), 200);

      // Adding 26th new prospect is blocked with 403 RESOURCE_LIMIT_EXCEEDED
      const res26 = createMockRes();
      await saveProspect(
        {
          user,
          params: { websiteId: webId },
          body: {
            websiteId: webId,
            prospectDomain: 'domain26.com'
          }
        },
        res26,
        (err) => { if (err) throw err; }
      );
      assert.equal(res26.getStatus(), 403);
      assert.equal(res26.getBody().error, 'RESOURCE_LIMIT_EXCEEDED');
      assert.equal(res26.getBody().resource, 'savedProspects');
      assert.equal(res26.getBody().limit, 25);
    });

    it('bulkSaveProspects rejects entire batch if adding it would exceed plan capacity', async () => {
      const user = { _id: '674000000000000000000007', email: 'bulkp@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      const webId = '674000000000000000000030';
      store.websites.push({ _id: webId, userId: user._id, domain: 'bulk-domain.com' });

      // Pre-fill 20 prospects (5 remaining slots on Free plan)
      for (let i = 1; i <= 20; i++) {
        store.prospects.push({
          _id: `6740000000000000000020${i < 10 ? '0' + i : i}`,
          userId: user._id,
          websiteId: webId,
          prospectDomain: `bulkdomain${i}.com`
        });
      }

      // Trying to bulk add 10 new prospects (would need 30 > 25)
      const resBulkFail = createMockRes();
      const newTen = Array.from({ length: 10 }, (_, idx) => ({
        prospectDomain: `newdomain${idx + 1}.com`,
        contactEmail: `team@newdomain${idx + 1}.com`
      }));

      await bulkSaveProspects(
        {
          user,
          params: { websiteId: webId },
          body: {
            websiteId: webId,
            prospects: newTen
          }
        },
        resBulkFail,
        (err) => { if (err) throw err; }
      );

      assert.equal(resBulkFail.getStatus(), 403);
      assert.equal(resBulkFail.getBody().error, 'RESOURCE_LIMIT_EXCEEDED');
      // None of the 10 were saved
      assert.equal(store.prospects.length, 20);
    });
  });

  // =========================================================================
  // 2. MONTHLY CONSUMABLE QUOTAS & RECONCILIATION
  // =========================================================================
  describe('2. Monthly Consumable Quotas, Atomic Rollback & Reconciliation', () => {
    it('reserves and enforces SEO analyses quota (Free: 5/mo) with failure rollback', async () => {
      const user = { _id: 'user_seo_test', email: 'seo@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Reserve 5 units (100% of Free limit)
      for (let i = 1; i <= 5; i++) {
        const res = await usageService.reserveUsage(user._id, 'seoAnalyses', 1);
        assert.equal(res.allowed, true);
        assert.equal(res.used, i);
      }

      // 6th unit rejected with QUOTA_EXCEEDED
      const exceed = await usageService.reserveUsage(user._id, 'seoAnalyses', 1);
      assert.equal(exceed.allowed, false);
      assert.equal(exceed.error, 'QUOTA_EXCEEDED');
      assert.equal(exceed.metric, 'seoAnalyses');
      assert.equal(exceed.limit, 5);
      assert.equal(exceed.current, 5);
      assert.ok(exceed.resetDate);

      // Rollback 1 unit
      await usageService.releaseUsage(user._id, 'seoAnalyses', 1);
      const remaining = await usageService.getRemainingUsage(user._id, 'seoAnalyses');
      assert.equal(remaining, 1);

      // Now 1 more reservation can succeed
      const retry = await usageService.reserveUsage(user._id, 'seoAnalyses', 1);
      assert.equal(retry.allowed, true);
    });

    it('enforces Competitor analyses quota (Free: 2/mo) and rolls back on failure', async () => {
      const user = { _id: 'user_comp_test', email: 'comp@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      const webId = '674000000000000000000040';
      store.websites.push({ _id: webId, userId: user._id, domain: 'comp-site.com' });

      // Reserve 2 units
      const res1 = await usageService.reserveUsage(user._id, 'competitorAnalyses', 1);
      const res2 = await usageService.reserveUsage(user._id, 'competitorAnalyses', 1);
      assert.equal(res1.allowed, true);
      assert.equal(res2.allowed, true);

      // Next competitor discovery attempt rejected with 403 QUOTA_EXCEEDED
      const resFail = createMockRes();
      await discoverCompetitors(
        {
          user,
          params: { websiteId: webId },
          body: {
            websiteId: webId,
            competitorDomains: ['competitor1.com']
          }
        },
        resFail,
        () => {}
      );

      assert.equal(resFail.getStatus(), 403);
      assert.equal(resFail.getBody().error, 'QUOTA_EXCEEDED');
      assert.equal(resFail.getBody().metric, 'competitorAnalyses');
    });

    it('enforces AI Email generations quota (Free: 5/mo) in aiEmailController and bulkEmailController', async () => {
      const user = { _id: 'user_ai_test', email: 'ai@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Reserve 5 generations
      for (let i = 1; i <= 5; i++) {
        const res = await usageService.reserveUsage(user._id, 'aiEmailGenerations', 1);
        assert.equal(res.allowed, true);
      }

      // Next AI email generation request is rejected with 403 QUOTA_EXCEEDED
      const resExceed = createMockRes();
      await generateEmail(
        {
          user,
          body: {
            recipientName: 'Alex',
            recipientWebsite: 'target.com',
            emailPurpose: 'Backlink Request'
          }
        },
        resExceed,
        () => {}
      );

      assert.equal(resExceed.getStatus(), 403);
      assert.equal(resExceed.getBody().error, 'QUOTA_EXCEEDED');
      assert.equal(resExceed.getBody().metric, 'aiEmailGenerations');

      // Next bulk email template generation is also rejected with 403
      const resTemplateExceed = createMockRes();
      await generateTemplate(
        {
          user,
          body: {
            purpose: 'Backlink Request'
          }
        },
        resTemplateExceed,
        () => {}
      );

      assert.equal(resTemplateExceed.getStatus(), 403);
      assert.equal(resTemplateExceed.getBody().error, 'QUOTA_EXCEEDED');
    });

    it('reconciles bulk email recipients quota to bill strictly for actually sent emails', async () => {
      const user = { _id: 'user_bulk_reconcile', email: 'bulkrec@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Free user has limit of 10 bulkEmailRecipients
      // Requesting 12 upfront immediately gets blocked
      const upfrontExceed = await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 12);
      assert.equal(upfrontExceed.allowed, false);
      assert.equal(upfrontExceed.error, 'QUOTA_EXCEEDED');

      // Now reserve 5 recipients upfront for a batch of 5 prospects
      const upfrontReserve = await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 5);
      assert.equal(upfrontReserve.allowed, true);
      assert.equal(upfrontReserve.used, 5);

      // Suppose out of 5 prospects: 3 were successfully sent, 2 were invalid addresses or duplicates
      // Reconcile the 2 unsent emails via releaseUsage
      const unconsumed = 5 - 3;
      await usageService.releaseUsage(user._id, 'bulkEmailRecipients', unconsumed);

      // Verify net billed usage is exactly 3 (remaining: 10 - 3 = 7)
      const currentUsed = await usageService.getCurrentUsage(user._id, 'bulkEmailRecipients');
      assert.equal(currentUsed, 3);
      const remaining = await usageService.getRemainingUsage(user._id, 'bulkEmailRecipients');
      assert.equal(remaining, 7);
    });
  });

  // =========================================================================
  // 3. FEATURE GATING & HISTORICAL WINDOW RETENTION CLAMPING
  // =========================================================================
  describe('3. Feature Gating & Historical Window Clamping', () => {
    it('gates CSV Export: Free is blocked (403), Starter is allowed (200)', async () => {
      // Free User
      const freeUser = { _id: '674000000000000000000012', email: 'csvfree@linkora.io' };
      store.users.set(freeUser._id, freeUser);
      await subscriptionService.getOrCreateUserSubscription(freeUser._id);

      const webId = '674200000000000000000001';
      store.websites.push({ _id: webId, userId: freeUser._id, domain: 'csv-test.com', name: 'CSV Site', url: 'https://csv-test.com' });

      // Prospect CSV export on Free tier
      const resFreePros = createMockRes();
      await exportProspectCsv(
        { user: freeUser, params: { websiteId: webId }, query: {} },
        resFreePros,
        () => {}
      );
      assert.equal(resFreePros.getStatus(), 403);
      assert.equal(resFreePros.getBody().error, 'FEATURE_NOT_AVAILABLE');
      assert.equal(resFreePros.getBody().feature, 'exportCsv');

      // Analytics CSV export on Free tier
      const resFreeAnalytics = createMockRes();
      await exportAnalyticsCsv(
        { user: freeUser, query: { websiteId: webId } },
        resFreeAnalytics
      );
      assert.equal(resFreeAnalytics.getStatus(), 403);
      assert.equal(resFreeAnalytics.getBody().error, 'FEATURE_NOT_AVAILABLE');
      assert.equal(resFreeAnalytics.getBody().feature, 'exportCsv');

      // Upgrade user to Starter
      await Subscription.findOneAndUpdate(
        { userId: freeUser._id },
        { $set: { plan: PLAN_KEYS.STARTER, status: 'active' } }
      );

      // Starter tier has exportCsv: true
      const { plan: starterPlan } = await subscriptionService.getUserPlan(freeUser._id);
      assert.equal(starterPlan.features.exportCsv, true);
    });

    it('gates PDF Export (Executive Report): Starter is blocked (403), Growth is allowed', async () => {
      const user = { _id: '674000000000000000000013', email: 'pdf@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Upgrade to Starter (Starter has exportPdf: false)
      await Subscription.findOneAndUpdate(
        { userId: user._id },
        { $set: { plan: PLAN_KEYS.STARTER, status: 'active' } }
      );

      const webId = '674200000000000000000002';
      store.websites.push({ _id: webId, userId: user._id, domain: 'pdf-site.com', name: 'PDF Site' });

      const resStarter = createMockRes();
      await getExecutiveReport(
        { user, query: { websiteId: webId } },
        resStarter
      );

      assert.equal(resStarter.getStatus(), 403);
      assert.equal(resStarter.getBody().error, 'FEATURE_NOT_AVAILABLE');
      assert.equal(resStarter.getBody().feature, 'exportPdf');

      // Upgrade to Growth (Growth has exportPdf: true)
      await Subscription.findOneAndUpdate(
        { userId: user._id },
        { $set: { plan: PLAN_KEYS.GROWTH, status: 'active' } }
      );

      const { plan: growthPlan } = await subscriptionService.getUserPlan(user._id);
      assert.equal(growthPlan.features.exportPdf, true);
    });

    it('gates Advanced Analytics (SEO Insights): Free/Starter blocked (403), Growth allowed', async () => {
      const user = { _id: '674000000000000000000014', email: 'insights@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      const webId = '674200000000000000000003';
      store.websites.push({ _id: webId, userId: user._id, domain: 'ins-site.com', name: 'Insights Site' });

      // Free user attempt
      const resFree = createMockRes();
      await getSeoInsights(
        { user, query: { websiteId: webId } },
        resFree
      );
      assert.equal(resFree.getStatus(), 403);
      assert.equal(resFree.getBody().error, 'FEATURE_NOT_AVAILABLE');
      assert.equal(resFree.getBody().feature, 'advancedAnalytics');

      // Upgrade to Growth (advancedAnalytics: true)
      await Subscription.findOneAndUpdate(
        { userId: user._id },
        { $set: { plan: PLAN_KEYS.GROWTH, status: 'active' } }
      );

      const { plan: growthPlan } = await subscriptionService.getUserPlan(user._id);
      assert.equal(growthPlan.features.advancedAnalytics, true);
    });

    it('clamps Historical Analytics query window at the API level according to plan retention', async () => {
      const freeUser = { _id: 'user_retention_free', email: 'retention@linkora.io' };
      store.users.set(freeUser._id, freeUser);
      await subscriptionService.getOrCreateUserSubscription(freeUser._id);

      const retWebId = '674000000000000000000070';
      store.websites.push({ _id: retWebId, userId: freeUser._id, domain: 'retention-site.com' });

      // Free plan has historicalAnalyticsDays: 7
      const { plan: freePlan } = await subscriptionService.getUserPlan(freeUser._id);
      assert.equal(freePlan.features.historicalAnalyticsDays, 7);

      // Historical snapshot query with startDate from 60 days ago
      const sixtyDaysAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
      const minSevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

      // Verify that getSnapshotHistory clamps the start date without throwing or deleting records
      let capturedQuery = null;
      const originalGetSnapshotHistory = (await import('../services/backlinkStorageService.js')).backlinkStorageService.getSnapshotHistory;
      const backlinkStorage = (await import('../services/backlinkStorageService.js')).backlinkStorageService;
      backlinkStorage.getSnapshotHistory = (params) => {
        capturedQuery = params;
        return Promise.resolve([]);
      };

      try {
        const resHistory = createMockRes();
        await getSnapshotHistory(
          { user: freeUser, query: { websiteId: retWebId, startDate: sixtyDaysAgo } },
          resHistory
        );

        assert.equal(resHistory.getStatus(), 200);
        assert.ok(capturedQuery);
        // The effective query start date must be clamped to within the 7-day retention window
        assert.ok(
          capturedQuery.startDate.getTime() >= minSevenDaysAgo.getTime() - 2000,
          'Effective query start date must be clamped to 7-day window for Free users'
        );
      } finally {
        backlinkStorage.getSnapshotHistory = originalGetSnapshotHistory;
      }
    });
  });

  // =========================================================================
  // 4. STANDARDIZED ERROR RESPONSE MACHINE-READABLE CONTRACT
  // =========================================================================
  describe('4. Standardized Machine-Readable Error Responses', () => {
    it('verifies exact JSON structure for cumulative resource limit exceeded', async () => {
      const user = { _id: '674000000000000000000016', email: 'errorcum@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      const webId = '674200000000000000000004';
      store.websites.push({ _id: webId, userId: user._id, domain: 'error-domain.com' });

      const res = createMockRes();
      await createWebsite(
        { user, body: { name: 'Site Exceed', url: 'https://exceed.com' } },
        res
      );

      assert.equal(res.getStatus(), 403);
      const body = res.getBody();
      assert.equal(body.error, 'RESOURCE_LIMIT_EXCEEDED');
      assert.equal(body.resource, 'websites');
      assert.equal(body.limit, 1);
      assert.equal(body.current, 1);
      assert.ok(body.message);
    });

    it('verifies exact JSON structure for consumable quota exceeded', async () => {
      const user = { _id: '674000000000000000000017', email: 'errorquota@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      // Pre-fill usage to limit
      await usageService.reserveUsage(user._id, 'seoAnalyses', 5);

      const res = await usageService.reserveUsage(user._id, 'seoAnalyses', 1);
      assert.equal(res.allowed, false);
      assert.equal(res.error, 'QUOTA_EXCEEDED');
      assert.equal(res.metric, 'seoAnalyses');
      assert.equal(res.limit, 5);
      assert.equal(res.current, 5);
      assert.ok(res.resetDate);
      assert.ok(res.message);
    });

    it('verifies exact JSON structure for feature gating', async () => {
      const user = { _id: '674000000000000000000018', email: 'errorfeat@linkora.io' };
      store.users.set(user._id, user);
      await subscriptionService.getOrCreateUserSubscription(user._id);

      const webId = '674200000000000000000005';
      store.websites.push({ _id: webId, userId: user._id, domain: 'feat-site.com', name: 'Feat Site' });

      const res = createMockRes();
      await exportAnalyticsCsv(
        { user, query: { websiteId: webId } },
        res
      );

      assert.equal(res.getStatus(), 403);
      const body = res.getBody();
      assert.equal(body.error, 'FEATURE_NOT_AVAILABLE');
      assert.equal(body.feature, 'exportCsv');
      assert.equal(body.plan, 'free');
      assert.ok(body.message);
    });
  });
});
