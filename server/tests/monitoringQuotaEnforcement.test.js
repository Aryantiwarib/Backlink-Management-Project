import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Backlink from '../models/Backlink.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import MonitoringScan from '../models/MonitoringScan.js';
import MonitoringEvent from '../models/MonitoringEvent.js';
import MonitoringSetting from '../models/MonitoringSetting.js';

import monitoringRoutes from '../routes/monitoringRoutes.js';
import { monitoringService, MANUAL_SCAN_COOLDOWN_MS } from '../services/monitoring/monitoringService.js';
import { runMonitoringSchedulerTick } from '../services/monitoring/monitoringScheduler.js';
import { backlinkStorageService } from '../services/backlinkStorageService.js';
import { seoService } from '../services/seo/seoService.js';
import { usageService } from '../services/usageService.js';

function makeLink(i, targetDomain = 'monitor-site.io', overrides = {}) {
  return {
    sourceUrl: `https://source-site-${i}.com/article-${i}`,
    sourceDomain: `source-site-${i}.com`,
    targetUrl: `https://${targetDomain}/page-${i}`,
    anchorText: `Anchor ${i}`,
    linkType: 'dofollow',
    sourceDomainAuthority: 50,
    sourcePageAuthority: 35,
    ...overrides
  };
}

describe('LINKORA — Batch 1: Monitoring Scan Quota Enforcement & Metering (MongoMemoryServer)', () => {
  let mongoServer;
  let seq = 0;

  const orig = {
    fetchBacklinks: seoService.fetchBacklinks.bind(seoService),
    getOverview: seoService.getOverview.bind(seoService),
    saveBacklinks: backlinkStorageService.saveBacklinks.bind(backlinkStorageService),
    releaseUsage: usageService.releaseUsage.bind(usageService)
  };

  async function createUserWithPlan(plan = 'free') {
    seq += 1;
    const user = await User.create({
      name: `Monitor User ${seq}`,
      email: `monitor-quota-${seq}-${Date.now()}@linkora.test`,
      authProvider: 'local',
      passwordHash: 'hashed-password'
    });
    const subscription = await Subscription.create({
      userId: user._id,
      plan,
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });
    return { user, subscription };
  }

  async function createSite(userId, prefix = 'mon') {
    seq += 1;
    const domain = `${prefix}-${seq}.io`;
    return Website.create({
      userId,
      name: `Monitor Site ${seq}`,
      domain,
      url: `https://${domain}`,
      verificationStatus: 'verified',
      verificationToken: `mon-tok-${seq}`,
      isActive: true
    });
  }

  function buildMonitoringApp(activeUserRef) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = activeUserRef.current;
      next();
    });
    app.use('/api/monitoring', monitoringRoutes);
    app.use((err, _req, res, _next) => {
      res.status(err.status || 500).json({
        success: false,
        code: err.code || 'INTERNAL_ERROR',
        message: err.message
      });
    });
    return app;
  }

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Promise.all([
      User.init(),
      Website.init(),
      Backlink.init(),
      Subscription.init(),
      UserUsage.init(),
      MonitoringScan.init(),
      MonitoringEvent.init(),
      MonitoringSetting.init()
    ]);
  });

  after(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(() => {
    seoService.getOverview = async (domain) => ({
      success: true,
      domain,
      providerId: 'moz',
      cached: false,
      data: {
        totalBacklinks: 10,
        referringDomains: 5,
        domainAuthority: 42,
        pageAuthority: 30,
        spamScore: 1
      }
    });
  });

  afterEach(() => {
    seoService.fetchBacklinks = orig.fetchBacklinks;
    seoService.getOverview = orig.getOverview;
    backlinkStorageService.saveBacklinks = orig.saveBacklinks;
    usageService.releaseUsage = orig.releaseUsage;
  });

  it('1. enforces backlinkRows quota when remaining quota is partial and skips excess new links', async () => {
    const { user } = await createUserWithPlan('free'); // backlinkRows limit: 500, seoAnalyses limit: 5
    const site = await createSite(user._id, 'partial-cap');

    const { usageDoc } = await usageService.getOrCreateCurrentUsage(user._id);
    await UserUsage.updateOne({ _id: usageDoc._id }, { $set: { backlinkRows: 498 } }); // 2 slots remaining

    seoService.fetchBacklinks = async () => [
      makeLink(1, site.domain),
      makeLink(2, site.domain),
      makeLink(3, site.domain),
      makeLink(4, site.domain)
    ];

    const result = await monitoringService.runScan({
      userId: user._id,
      websiteId: site._id,
      triggerType: 'manual'
    });

    assert.equal(result.success, true);
    assert.equal(result.summary.isBaseline, true);
    assert.equal(result.summary.backlinksSaved, 2);
    assert.equal(result.summary.skippedDueToQuota, 2);
    assert.ok(result.summary.backlinkWarning);
    assert.equal(result.summary.seoQuotaConsumed, 1);

    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 2);

    const summary = await usageService.getUsageSummary(user._id);
    assert.equal(summary.usage.backlinkRows.used, 500);
    assert.equal(summary.usage.seoAnalyses.used, 1);
  });

  it('2-3. blocks new backlink persistence at zero quota while updating existing metadata, recovering lost links, and avoiding phantom new_backlink spam', async () => {
    const { user } = await createUserWithPlan('free'); // limit: 500
    const site = await createSite(user._id, 'zero-cap');

    // Baseline scan creates 2 active backlinks
    seoService.fetchBacklinks = async () => [
      makeLink(1, site.domain, { anchorText: 'Original Anchor 1', linkType: 'dofollow' }),
      makeLink(2, site.domain, { anchorText: 'Original Anchor 2', linkType: 'dofollow' })
    ];
    await monitoringService.runScan({
      userId: user._id,
      websiteId: site._id,
      triggerType: 'scheduled'
    });

    // Mark link 2 lost via a scheduled scan returning only link 1
    seoService.fetchBacklinks = async () => [
      makeLink(1, site.domain, { anchorText: 'Original Anchor 1', linkType: 'dofollow' })
    ];
    await monitoringService.runScan({
      userId: user._id,
      websiteId: site._id,
      triggerType: 'scheduled'
    });
    assert.equal((await Backlink.findOne({ websiteId: site._id, sourceUrl: makeLink(2, site.domain).sourceUrl })).status, 'lost');

    // Exhaust backlinkRows to 500/500 (0 remaining)
    const { usageDoc } = await usageService.getOrCreateCurrentUsage(user._id);
    await UserUsage.updateOne({ _id: usageDoc._id }, { $set: { backlinkRows: 500 } });

    // Scan returns:
    // - link 1 with updated anchor & linkType (changed!)
    // - link 2 returning from 'lost' -> 'active' (recovered, existing in DB!)
    // - link 99 brand new (MUST NOT be inserted or emit phantom new_backlink event)
    seoService.fetchBacklinks = async () => [
      makeLink(1, site.domain, { anchorText: 'Updated Anchor At Zero Quota', linkType: 'nofollow' }),
      makeLink(2, site.domain, { anchorText: 'Recovered Anchor 2', linkType: 'dofollow' }),
      makeLink(99, site.domain, { anchorText: 'Unmetered New Link', linkType: 'dofollow' })
    ];

    const resAtZero = await monitoringService.runScan({
      userId: user._id,
      websiteId: site._id,
      triggerType: 'scheduled'
    });

    assert.equal(resAtZero.success, true);
    assert.equal(resAtZero.summary.backlinksSaved, 0);
    assert.equal(resAtZero.summary.backlinksUpdated, 2);
    assert.equal(resAtZero.summary.skippedDueToQuota, 1);
    assert.equal(resAtZero.summary.changedBacklinksCount, 1);
    assert.equal(resAtZero.summary.newBacklinksCount, 1); // Only recovered link 2, NOT skipped link 99

    // Confirm DB still has only 2 backlinks and link 99 was NOT saved
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 2);
    assert.equal(
      await Backlink.findOne({ websiteId: site._id, sourceUrl: makeLink(99, site.domain).sourceUrl }),
      null
    );

    const link1Doc = await Backlink.findOne({ websiteId: site._id, sourceUrl: makeLink(1, site.domain).sourceUrl });
    assert.equal(link1Doc.anchorText, 'Updated Anchor At Zero Quota');
    assert.equal(link1Doc.linkType, 'nofollow');

    const link2Doc = await Backlink.findOne({ websiteId: site._id, sourceUrl: makeLink(2, site.domain).sourceUrl });
    assert.equal(link2Doc.status, 'active');
    assert.equal(link2Doc.anchorText, 'Recovered Anchor 2');

    // Usage stayed strictly at 500
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 500);
  });

  it('4. deduplicates duplicate backlinks within a monitoring scan and charges 0 on repeat scans', async () => {
    const { user } = await createUserWithPlan('free');
    const site = await createSite(user._id, 'dup-scan');

    seoService.fetchBacklinks = async () => [
      makeLink(1, site.domain, { anchorText: 'Copy A' }),
      makeLink(1, site.domain, { anchorText: 'Copy B' }),
      makeLink(1, site.domain, { anchorText: 'Copy C' }),
      makeLink(2, site.domain)
    ];

    const scan1 = await monitoringService.runScan({
      userId: user._id,
      websiteId: site._id,
      triggerType: 'scheduled'
    });
    assert.equal(scan1.summary.backlinksSaved, 2);
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 2);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 2);

    // Subsequent scan with the exact same links + duplicates must consume 0 additional backlinkRows
    const scan2 = await monitoringService.runScan({
      userId: user._id,
      websiteId: site._id,
      triggerType: 'scheduled'
    });
    assert.equal(scan2.summary.backlinksSaved, 0);
    assert.equal(scan2.summary.backlinksUpdated, 2);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 2);
  });

  it('5. prevents quota over-consumption under concurrent monitoring scans (same website & across multiple user websites)', async () => {
    // 5a. Concurrent scans on the SAME website: atomic lock lets 1 run and rejects 2nd with 409 SCAN_IN_PROGRESS
    const { user } = await createUserWithPlan('starter'); // seoAnalyses: 20, backlinkRows: 5000
    const siteA = await createSite(user._id, 'conc-a');
    const siteB = await createSite(user._id, 'conc-b');

    seoService.fetchBacklinks = async (domain) => {
      await new Promise((r) => setTimeout(r, 35));
      return [makeLink(1, domain), makeLink(2, domain)];
    };

    const sameSiteResults = await Promise.allSettled([
      monitoringService.runScan({ userId: user._id, websiteId: siteA._id, triggerType: 'manual' }),
      monitoringService.runScan({ userId: user._id, websiteId: siteA._id, triggerType: 'manual' })
    ]);

    const sameFulfilled = sameSiteResults.filter((r) => r.status === 'fulfilled');
    const sameRejected = sameSiteResults.filter((r) => r.status === 'rejected');
    assert.equal(sameFulfilled.length, 1);
    assert.equal(sameRejected.length, 1);
    assert.equal(sameRejected[0].reason.code, 'SCAN_IN_PROGRESS');
    assert.equal(sameRejected[0].reason.status, 409);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.seoAnalyses.used, 1);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 2);

    // 5b. Concurrent scheduled scans across TWO websites near backlinkRows cap (4997 / 5000 -> 3 left)
    const { usageDoc } = await usageService.getOrCreateCurrentUsage(user._id);
    await UserUsage.updateOne({ _id: usageDoc._id }, { $set: { backlinkRows: 4997, seoAnalyses: 19 } });

    seoService.fetchBacklinks = async (domain) => {
      await new Promise((r) => setTimeout(r, 20));
      return [
        makeLink(10, domain),
        makeLink(11, domain),
        makeLink(12, domain),
        makeLink(13, domain)
      ];
    };

    const crossSiteScheduled = await Promise.all([
      monitoringService.runScan({ userId: user._id, websiteId: siteA._id, triggerType: 'scheduled' }),
      monitoringService.runScan({ userId: user._id, websiteId: siteB._id, triggerType: 'scheduled' })
    ]);

    const totalSaved = crossSiteScheduled.reduce((acc, r) => acc + r.summary.backlinksSaved, 0);
    assert.equal(totalSaved, 3);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 5000);
    // Count new backlinks beyond initial 2 on siteA
    assert.equal(await Backlink.countDocuments({ userId: user._id }), 5);

    // 5c. Concurrent manual scans across TWO websites when only 1 seoAnalyses remains (19/20 -> 1 left)
    await MonitoringSetting.updateOne(
      { websiteId: siteA._id },
      { $set: { lastManualScanAt: new Date(Date.now() - MANUAL_SCAN_COOLDOWN_MS - 5000) } }
    );
    const manualRace = await Promise.allSettled([
      monitoringService.runScan({ userId: user._id, websiteId: siteA._id, triggerType: 'manual' }),
      monitoringService.runScan({ userId: user._id, websiteId: siteB._id, triggerType: 'manual' })
    ]);

    const manualOk = manualRace.filter((r) => r.status === 'fulfilled');
    const manualDenied = manualRace.filter((r) => r.status === 'rejected');
    assert.equal(manualOk.length, 1);
    assert.equal(manualDenied.length, 1);
    assert.equal(manualDenied[0].reason.code, 'QUOTA_EXCEEDED');
    assert.equal(manualDenied[0].reason.status, 403);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.seoAnalyses.used, 20);
    assert.equal((await MonitoringSetting.findOne({ websiteId: siteA._id })).isScanning, false);
    assert.equal((await MonitoringSetting.findOne({ websiteId: siteB._id })).isScanning, false);
  });

  it('6. enforces seoAnalyses quota on POST /api/monitoring/:websiteId/scan, skips charge on cached results & cooldowns', async () => {
    const { user } = await createUserWithPlan('free'); // seoAnalyses limit: 5
    const site = await createSite(user._id, 'manual-http');
    const activeUserRef = { current: user };
    const app = buildMonitoringApp(activeUserRef);

    // Cached provider response should NOT consume seoAnalyses
    seoService.fetchBacklinks = async () => ({
      cached: true,
      links: [makeLink(1, site.domain)]
    });
    seoService.getOverview = async (domain) => ({
      success: true,
      domain,
      providerId: 'moz',
      cached: true,
      data: { totalBacklinks: 1, domainAuthority: 30 }
    });

    const cachedRes = await request(app).post(`/api/monitoring/${site._id.toString()}/scan`);
    assert.equal(cachedRes.status, 200);
    assert.equal(cachedRes.body.summary.seoQuotaConsumed, 0);
    assert.equal(cachedRes.body.summary.backlinksSaved, 1);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.seoAnalyses.used, 0);

    // Cooldown rejection (429) must NOT consume seoAnalyses
    const cooldownRes = await request(app).post(`/api/monitoring/${site._id.toString()}/scan`);
    assert.equal(cooldownRes.status, 429);
    assert.equal(cooldownRes.body.code, 'SCAN_COOLDOWN');
    assert.equal((await usageService.getUsageSummary(user._id)).usage.seoAnalyses.used, 0);

    // Exhaust seoAnalyses to 5/5 and clear cooldown
    const { usageDoc } = await usageService.getOrCreateCurrentUsage(user._id);
    await UserUsage.updateOne({ _id: usageDoc._id }, { $set: { seoAnalyses: 5 } });
    await MonitoringSetting.updateOne(
      { websiteId: site._id },
      { $set: { lastManualScanAt: new Date(Date.now() - MANUAL_SCAN_COOLDOWN_MS - 5000) } }
    );

    seoService.fetchBacklinks = async () => [makeLink(2, site.domain)];
    const blockedRes = await request(app).post(`/api/monitoring/${site._id.toString()}/scan`);
    assert.equal(blockedRes.status, 403);
    assert.equal(blockedRes.body.code, 'QUOTA_EXCEEDED');
    assert.equal(blockedRes.body.metric, 'seoAnalyses');
    // Setting unlocked and no bogus failed scan created
    const settingAfterBlock = await MonitoringSetting.findOne({ websiteId: site._id });
    assert.equal(settingAfterBlock.isScanning, false);
  });

  it('7. scheduled background monitoring does NOT deduct seoAnalyses while strictly enforcing backlinkRows', async () => {
    const { user } = await createUserWithPlan('free'); // seoAnalyses: 5, backlinkRows: 500
    const site = await createSite(user._id, 'sched-policy');

    const { usageDoc } = await usageService.getOrCreateCurrentUsage(user._id);
    await UserUsage.updateOne({ _id: usageDoc._id }, { $set: { seoAnalyses: 5, backlinkRows: 499 } });

    await MonitoringSetting.create({
      userId: user._id,
      websiteId: site._id,
      enabled: true,
      frequency: 'daily',
      isScanning: false,
      nextScanAt: new Date(Date.now() - 1000)
    });

    seoService.fetchBacklinks = async () => [
      makeLink(1, site.domain),
      makeLink(2, site.domain),
      makeLink(3, site.domain)
    ];

    await runMonitoringSchedulerTick();

    const usageAfter = await usageService.getUsageSummary(user._id);
    // Scheduled scan runs even with seoAnalyses at 5/5 and leaves seoAnalyses unchanged
    assert.equal(usageAfter.usage.seoAnalyses.used, 5);
    // backlinkRows was capped strictly to remaining 1 slot
    assert.equal(usageAfter.usage.backlinkRows.used, 500);
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 1);

    const completedScan = await MonitoringScan.findOne({ websiteId: site._id, triggerType: 'scheduled' });
    assert.equal(completedScan.scanStatus, 'completed');
    assert.equal(completedScan.meta.seoQuotaConsumed, 0);
    assert.equal(completedScan.meta.backlinksSaved, 1);
    assert.equal(completedScan.meta.skippedDueToQuota, 2);
  });

  it('8. rolls back seoAnalyses and backlinkRows reservations on scan failures and surfaces release errors instead of swallowing them', async () => {
    const { user } = await createUserWithPlan('free');
    const site = await createSite(user._id, 'rollback');

    // 8a. External provider error during manual scan releases seoAnalyses and marks scan failed
    seoService.fetchBacklinks = async () => {
      const err = new Error('Simulated Moz upstream timeout');
      err.status = 504;
      throw err;
    };

    await assert.rejects(
      () =>
        monitoringService.runScan({
          userId: user._id,
          websiteId: site._id,
          triggerType: 'manual'
        }),
      /Simulated Moz upstream timeout/
    );

    assert.equal((await usageService.getUsageSummary(user._id)).usage.seoAnalyses.used, 0);
    assert.equal((await MonitoringSetting.findOne({ websiteId: site._id })).isScanning, false);
    const failedScan = await MonitoringScan.findOne({ websiteId: site._id }).sort({ createdAt: -1 });
    assert.equal(failedScan.scanStatus, 'failed');

    // Clear cooldown
    await MonitoringSetting.updateOne(
      { websiteId: site._id },
      { $set: { lastManualScanAt: new Date(Date.now() - MANUAL_SCAN_COOLDOWN_MS - 5000) } }
    );

    // 8b. Persistence error inside persistBacklinksWithQuota rolls back BOTH backlinkRows and seoAnalyses
    seoService.fetchBacklinks = async () => [makeLink(1, site.domain), makeLink(2, site.domain)];
    backlinkStorageService.saveBacklinks = async () => {
      throw new Error('Simulated Mongo backlink write outage');
    };

    await assert.rejects(
      () =>
        monitoringService.runScan({
          userId: user._id,
          websiteId: site._id,
          triggerType: 'manual'
        }),
      /Simulated Mongo backlink write outage/
    );

    const usageAfterDbFail = await usageService.getUsageSummary(user._id);
    assert.equal(usageAfterDbFail.usage.seoAnalyses.used, 0);
    assert.equal(usageAfterDbFail.usage.backlinkRows.used, 0);
    assert.equal((await MonitoringSetting.findOne({ websiteId: site._id })).isScanning, false);

    // Clear cooldown & restore saveBacklinks
    backlinkStorageService.saveBacklinks = orig.saveBacklinks;
    await MonitoringSetting.updateOne(
      { websiteId: site._id },
      { $set: { lastManualScanAt: new Date(Date.now() - MANUAL_SCAN_COOLDOWN_MS - 5000) } }
    );

    // 8c. Simulated releaseUsage failure during excess-reservation reconciliation is NOT silently swallowed
    backlinkStorageService.saveBacklinks = async (opts) => {
      const res = await orig.saveBacklinks(opts);
      // Force fewer inserted than reserved to trigger excess release
      return { ...res, upsertedCount: 0, insertedCount: 0 };
    };
    usageService.releaseUsage = async (uId, metric, amt) => {
      if (metric === 'backlinkRows') {
        throw new Error('Simulated releaseUsage DB failure');
      }
      return orig.releaseUsage(uId, metric, amt);
    };

    await assert.rejects(
      () =>
        monitoringService.runScan({
          userId: user._id,
          websiteId: site._id,
          triggerType: 'manual'
        }),
      /releasing .* backlinkRows quota failed: Simulated releaseUsage DB failure/
    );

    assert.equal((await MonitoringSetting.findOne({ websiteId: site._id })).isScanning, false);
    const releaseFailScan = await MonitoringScan.findOne({ websiteId: site._id }).sort({ createdAt: -1 });
    assert.equal(releaseFailScan.scanStatus, 'failed');
    assert.match(releaseFailScan.errorMessage, /Simulated releaseUsage DB failure/);
  });
});
