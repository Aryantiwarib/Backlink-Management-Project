import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import Backlink from '../models/Backlink.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import ConnectedEmailAccount from '../models/ConnectedEmailAccount.js';
import OutreachEmail from '../models/OutreachEmail.js';

import { UsageService, usageService } from '../services/usageService.js';
import { backlinkStorageService } from '../services/backlinkStorageService.js';
import { campaignService } from '../services/campaignService.js';
import { prospectService } from '../services/discovery/prospectService.js';
import { campaignDiscoveryService } from '../services/discovery/campaignDiscoveryService.js';
import { searchDiscoveryProvider } from '../services/discovery/providers/searchDiscoveryProvider.js';
import { competitorDiscoveryProvider } from '../services/discovery/providers/competitorDiscoveryProvider.js';
import { contactDiscoveryService } from '../services/discovery/contactDiscoveryService.js';
import { seoService } from '../services/seo/seoService.js';
import { emailQueueService } from '../services/email/emailQueueService.js';
import { gmailService } from '../services/email/gmailService.js';

import { createWebsite, deleteWebsite } from '../controllers/websiteController.js';
import { createCampaign } from '../controllers/campaignController.js';
import { saveProspect } from '../controllers/prospectController.js';
import { getOverview, syncSeoData } from '../controllers/seoController.js';
import { createBacklink } from '../controllers/backlinkController.js';
import { retrySingle } from '../controllers/bulkEmailController.js';
import prospectRoutes from '../routes/prospectRoutes.js';

function createMockRes() {
  let statusCode = 200;
  let body = null;
  const headers = {};
  return {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      body = data;
      return this;
    },
    send(data) {
      body = data;
      return this;
    },
    setHeader(k, v) {
      headers[k] = v;
    },
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers
  };
}

function makeBacklinkPayload(i, override = {}) {
  return {
    sourceUrl: `https://referring-site-${i}.com/article-${i}`,
    targetUrl: `https://mybrand.io/page-${i}`,
    anchorText: `Anchor ${i}`,
    linkType: 'dofollow',
    sourceDomainAuthority: 45,
    sourcePageAuthority: 32,
    spamScore: 2,
    ...override
  };
}

describe('LINKORA — Phase 2.1: Quota & Billing Accuracy Regression Suite (MongoMemoryServer)', () => {
  let mongoServer;
  let testCounter = 0;

  // Saved originals for clean stub restoration
  const orig = {
    seoGetOverview: seoService.getOverview.bind(seoService),
    seoFetchBacklinks: seoService.fetchBacklinks.bind(seoService),
    gmailSendEmail: gmailService.sendEmail.bind(gmailService),
    searchDiscover: searchDiscoveryProvider.discover.bind(searchDiscoveryProvider),
    competitorDiscover: competitorDiscoveryProvider.discover.bind(competitorDiscoveryProvider),
    contactRun: contactDiscoveryService.runCampaignContactDiscovery.bind(contactDiscoveryService),
    saveBacklinks: backlinkStorageService.saveBacklinks.bind(backlinkStorageService)
  };

  async function createTestUser({ plan = 'free' } = {}) {
    testCounter += 1;
    const user = await User.create({
      name: `Phase21 User ${testCounter}`,
      email: `phase21-user-${testCounter}-${Date.now()}@linkora.test`,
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

  async function createTestWebsite(userId, domainSuffix = 'example') {
    testCounter += 1;
    const domain = `${domainSuffix}-${testCounter}.io`;
    return Website.create({
      userId,
      name: `Site ${testCounter}`,
      domain,
      url: `https://${domain}`,
      verificationStatus: 'verified',
      verificationToken: `tok-${testCounter}`,
      isActive: true
    });
  }

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Promise.all([
      User.init(),
      Website.init(),
      Campaign.init(),
      Prospect.init(),
      Backlink.init(),
      Subscription.init(),
      UserUsage.init(),
      OutreachEmail.init()
    ]);
  });

  after(async () => {
    emailQueueService.stopScheduler();
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(() => {
    emailQueueService.stopScheduler();
    emailQueueService.isProcessing = false;
  });

  afterEach(() => {
    emailQueueService.stopScheduler();
    emailQueueService.isProcessing = false;
    seoService.getOverview = orig.seoGetOverview;
    seoService.fetchBacklinks = orig.seoFetchBacklinks;
    gmailService.sendEmail = orig.gmailSendEmail;
    searchDiscoveryProvider.discover = orig.searchDiscover;
    competitorDiscoveryProvider.discover = orig.competitorDiscover;
    contactDiscoveryService.runCampaignContactDiscovery = orig.contactRun;
    backlinkStorageService.saveBacklinks = orig.saveBacklinks;
  });

  // ===========================================================================
  // 1. Concurrent cumulative resource creation against the same user
  // ===========================================================================
  it('1. enforces cumulative limits under concurrent resource creation (websites, campaigns, prospects)', async () => {
    // Starter plan allows 3 websites and 3 campaigns
    const { user } = await createTestUser({ plan: 'starter' });

    const websiteResponses = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => {
        const res = createMockRes();
        return createWebsite(
          {
            user: { _id: user._id },
            body: { name: `Concurrent Site ${n}`, url: `https://concurrent-${n}-${user._id}.com` }
          },
          res
        ).then(() => res);
      })
    );

    const createdWebsites = websiteResponses.filter((r) => r.getStatus() === 201);
    const rejectedWebsites = websiteResponses.filter((r) => r.getStatus() === 403);
    assert.equal(createdWebsites.length, 3);
    assert.equal(rejectedWebsites.length, 2);
    assert.equal(rejectedWebsites[0].getBody().code, 'RESOURCE_LIMIT_EXCEEDED');
    assert.equal(await Website.countDocuments({ userId: user._id }), 3);

    const primaryWebsiteId = createdWebsites[0].getBody().data.id;

    const campaignResponses = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => {
        const res = createMockRes();
        return createCampaign(
          {
            user: { _id: user._id },
            params: { websiteId: primaryWebsiteId },
            body: { name: `Concurrent Camp ${n}`, campaignType: 'Guest Posting' }
          },
          res,
          (err) => {
            throw err;
          }
        ).then(() => res);
      })
    );

    assert.equal(campaignResponses.filter((r) => r.getStatus() === 201).length, 3);
    assert.equal(campaignResponses.filter((r) => r.getStatus() === 403).length, 2);
    assert.equal(await Campaign.countDocuments({ userId: user._id }), 3);

    // Free user: 25 savedProspects max, launch 30 concurrent saves
    const { user: freeUser } = await createTestUser({ plan: 'free' });
    const freeSite = await createTestWebsite(freeUser._id, 'prospect-conc');

    const prospectResponses = await Promise.all(
      Array.from({ length: 30 }, (_, idx) => {
        const res = createMockRes();
        return saveProspect(
          {
            user: { _id: freeUser._id },
            params: { websiteId: freeSite._id.toString() },
            body: {
              prospectDomain: `conc-prospect-${idx}.com`,
              prospectUrl: `https://conc-prospect-${idx}.com`
            }
          },
          res,
          (err) => {
            throw err;
          }
        ).then(() => res);
      })
    );

    assert.equal(prospectResponses.filter((r) => r.getStatus() === 200).length, 25);
    assert.equal(prospectResponses.filter((r) => r.getStatus() === 403).length, 5);
    assert.equal(await Prospect.countDocuments({ userId: freeUser._id }), 25);
  });

  // ===========================================================================
  // 2. Multi-instance / database-backed enforcement across independent UsageService instances
  //    + initialization, deletion release, and failed write rollback
  // ===========================================================================
  it('2. enforces cumulative quota atomically in MongoDB across independent UsageService instances, release, and rollback', async () => {
    // 2a. Legacy pre-existing user already holding 2 websites when cumulativeUsage is null (Free limit: 1)
    const { user: legacyUser } = await createTestUser({ plan: 'free' });
    await createTestWebsite(legacyUser._id, 'legacy-a');
    await createTestWebsite(legacyUser._id, 'legacy-b');

    const instA = new UsageService();
    const instB = new UsageService();

    // Parallel requests from independent service instances without shared in-memory lock
    const [legacyResA, legacyResB] = await Promise.all([
      instA.acquireCumulativeSlot(legacyUser._id, 'websites', 1),
      instB.acquireCumulativeSlot(legacyUser._id, 'websites', 1)
    ]);
    assert.equal(legacyResA.allowed, false);
    assert.equal(legacyResB.allowed, false);

    const legacySub = await Subscription.findOne({ userId: legacyUser._id });
    assert.equal(legacySub.cumulativeUsage.websites, 2);

    // 2b. Starter user (limit 3) racing 6 parallel acquires directly across 2 independent instances (no mutex)
    const { user: multiUser } = await createTestUser({ plan: 'starter' });
    const parallelResults = await Promise.all([
      instA.acquireCumulativeSlot(multiUser._id, 'websites', 1),
      instB.acquireCumulativeSlot(multiUser._id, 'websites', 1),
      instA.acquireCumulativeSlot(multiUser._id, 'websites', 1),
      instB.acquireCumulativeSlot(multiUser._id, 'websites', 1),
      instA.acquireCumulativeSlot(multiUser._id, 'websites', 1),
      instB.acquireCumulativeSlot(multiUser._id, 'websites', 1)
    ]);

    const allowedSlots = parallelResults.filter((r) => r.allowed);
    const rejectedSlots = parallelResults.filter((r) => !r.allowed);
    assert.equal(allowedSlots.length, 3);
    assert.equal(rejectedSlots.length, 3);

    const subAfterRace = await Subscription.findOne({ userId: multiUser._id });
    assert.equal(subAfterRace.cumulativeUsage.websites, 3);

    // 2c. Deletion releases cumulative slot and permits subsequent creation
    const site1Res = createMockRes();
    await createWebsite(
      { user: { _id: legacyUser._id }, body: { name: 'Wait', url: 'https://blocked-now.com' } },
      site1Res
    );
    assert.equal(site1Res.getStatus(), 403);

    // Upgrade to starter (limit 3), delete one legacy website -> should go from 2 -> 1
    await Subscription.updateOne({ userId: legacyUser._id }, { $set: { plan: 'starter' } });
    const oneSite = await Website.findOne({ userId: legacyUser._id });
    const delRes = createMockRes();
    await deleteWebsite({ user: { _id: legacyUser._id }, params: { id: oneSite._id.toString() } }, delRes);
    assert.equal(delRes.getStatus(), 200);

    const subAfterDel = await Subscription.findOne({ userId: legacyUser._id });
    assert.equal(subAfterDel.cumulativeUsage.websites, 1);

    // 2d. Failed DB write during createWebsite releases its acquired slot
    const originalSave = Website.prototype.save;
    Website.prototype.save = async function () {
      throw new Error('Simulated DB failure on save');
    };
    const failRes = createMockRes();
    try {
      await createWebsite(
        { user: { _id: legacyUser._id }, body: { name: 'Broken', url: 'https://will-fail-save.com' } },
        failRes
      );
    } finally {
      Website.prototype.save = originalSave;
    }
    assert.equal(failRes.getStatus(), 500);
    const subAfterRollback = await Subscription.findOne({ userId: legacyUser._id });
    assert.equal(subAfterRollback.cumulativeUsage.websites, 1);

    // Also verify campaign & prospect delete release slots
    const activeSite = await Website.findOne({ userId: legacyUser._id });
    const campRes = createMockRes();
    await createCampaign(
      {
        user: { _id: legacyUser._id },
        params: { websiteId: activeSite._id.toString() },
        body: { name: 'Deletable Campaign', campaignType: 'Guest Posting' }
      },
      campRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(campRes.getStatus(), 201);
    const campId = campRes.getBody().campaign.id;
    assert.equal((await Subscription.findOne({ userId: legacyUser._id })).cumulativeUsage.campaigns, 1);
    await campaignService.deleteCampaign({
      userId: legacyUser._id,
      websiteId: activeSite._id,
      campaignId: campId
    });
    assert.equal((await Subscription.findOne({ userId: legacyUser._id })).cumulativeUsage.campaigns, 0);

    const prosRes = createMockRes();
    await saveProspect(
      {
        user: { _id: legacyUser._id },
        params: { websiteId: activeSite._id.toString() },
        body: { prospectDomain: 'deletable-prospect.com' }
      },
      prosRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(prosRes.getStatus(), 200);
    const pId = prosRes.getBody().prospect.id;
    assert.equal((await Subscription.findOne({ userId: legacyUser._id })).cumulativeUsage.savedProspects, 1);
    await prospectService.deleteProspect({
      userId: legacyUser._id,
      websiteId: activeSite._id,
      prospectId: pId
    });
    assert.equal((await Subscription.findOne({ userId: legacyUser._id })).cumulativeUsage.savedProspects, 0);
  });

  // ===========================================================================
  // 3, 4, 5. Backlink upsert consumes 0, new insertion consumes 1, batch dupes not double-counted
  // ===========================================================================
  it('3-5. bills only newly inserted backlinks, charges 0 for updates, and deduplicates batch duplicates', async () => {
    const { user } = await createTestUser({ plan: 'free' });
    const site = await createTestWebsite(user._id, 'backlink-unit');

    // Insert 2 backlinks initially via persistBacklinksWithQuota
    const batch1 = [makeBacklinkPayload(1), makeBacklinkPayload(2)];
    const firstSave = await backlinkStorageService.persistBacklinksWithQuota({
      userId: user._id,
      websiteId: site._id,
      backlinksList: batch1,
      provider: 'moz'
    });

    assert.equal(firstSave.upsertedCount, 2);
    assert.equal(firstSave.updatedCount, 0);
    const usage1 = await usageService.getUsageSummary(user._id);
    assert.equal(usage1.usage.backlinkRows.used, 2);

    // Re-sync exact same 2 backlinks with updated anchor text -> must cost 0 quota
    const updatedBatch = [
      makeBacklinkPayload(1, { anchorText: 'Refreshed Anchor 1' }),
      makeBacklinkPayload(2, { anchorText: 'Refreshed Anchor 2' })
    ];
    const reSync = await backlinkStorageService.persistBacklinksWithQuota({
      userId: user._id,
      websiteId: site._id,
      backlinksList: updatedBatch,
      provider: 'moz'
    });

    assert.equal(reSync.upsertedCount, 0);
    assert.equal(reSync.updatedCount, 2);
    const usage2 = await usageService.getUsageSummary(user._id);
    assert.equal(usage2.usage.backlinkRows.used, 2);

    const refreshedDoc = await Backlink.findOne({
      websiteId: site._id,
      sourceUrl: updatedBatch[0].sourceUrl
    });
    assert.equal(refreshedDoc.anchorText, 'Refreshed Anchor 1');

    // Batch containing 1 existing row + 3 duplicate entries of the same new URL pair -> consumes ONLY 1 unit
    const dupBatch = [
      makeBacklinkPayload(1, { anchorText: 'Updated Again' }),
      makeBacklinkPayload(3, { anchorText: 'New Row First Copy' }),
      makeBacklinkPayload(3, { anchorText: 'New Row Second Copy' }),
      makeBacklinkPayload(3, { anchorText: 'New Row Third Copy' })
    ];
    const dupRes = await backlinkStorageService.persistBacklinksWithQuota({
      userId: user._id,
      websiteId: site._id,
      backlinksList: dupBatch,
      provider: 'moz'
    });

    assert.equal(dupRes.upsertedCount, 1);
    assert.equal(dupRes.updatedCount, 1);
    const usage3 = await usageService.getUsageSummary(user._id);
    assert.equal(usage3.usage.backlinkRows.used, 3);
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 3);
  });

  // ===========================================================================
  // 6. syncSeoData does not persist unmetered new rows (caps at remaining quota, refreshes existing)
  // ===========================================================================
  it('6. syncSeoData caps new insertions at remaining backlinkRows quota and still updates existing rows', async () => {
    const { user } = await createTestUser({ plan: 'free' }); // backlinkRows limit: 500
    const site = await createTestWebsite(user._id, 'sync-cap');

    // Seed 1 existing backlink
    await backlinkStorageService.saveBacklinks({
      userId: user._id,
      websiteId: site._id,
      backlinksList: [makeBacklinkPayload(1)],
      provider: 'moz'
    });

    // Bring backlinkRows usage to 498 / 500 (only 2 remaining)
    const { usageDoc } = await usageService.getOrCreateCurrentUsage(user._id);
    await UserUsage.updateOne({ _id: usageDoc._id }, { $set: { backlinkRows: 498 } });

    // Provider returns 1 existing backlink (updated) + 5 new backlinks -> only 2 new should insert!
    seoService.getOverview = async (domain) => ({
      domain,
      providerId: 'moz',
      domainAuthority: 40,
      pageAuthority: 30,
      totalBacklinks: 100,
      referringDomains: 20,
      spamScore: 1,
      cached: false
    });
    seoService.fetchBacklinks = async () => [
      makeBacklinkPayload(1, { anchorText: 'Refreshed During Sync' }),
      makeBacklinkPayload(2),
      makeBacklinkPayload(3),
      makeBacklinkPayload(4),
      makeBacklinkPayload(5),
      makeBacklinkPayload(6)
    ];

    const res1 = createMockRes();
    await syncSeoData(
      { user: { _id: user._id }, query: { websiteId: site._id.toString() }, body: {} },
      res1
    );

    assert.equal(res1.getStatus(), 200);
    assert.equal(res1.getBody().backlinksSaved, 2);
    assert.equal(res1.getBody().backlinksUpdated, 1);
    assert.ok(res1.getBody().backlinkWarning);
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 3); // 1 original + 2 allowed
    const usageAfter = await usageService.getUsageSummary(user._id);
    assert.equal(usageAfter.usage.backlinkRows.used, 500);
    assert.equal(usageAfter.usage.seoAnalyses.used, 1);

    // Now at 500/500 (0 remaining), another sync should still update existing rows without inserting new ones
    seoService.fetchBacklinks = async () => [
      makeBacklinkPayload(1, { anchorText: 'Updated At Zero Quota' }),
      makeBacklinkPayload(99)
    ];
    const res2 = createMockRes();
    await syncSeoData(
      { user: { _id: user._id }, query: { websiteId: site._id.toString() }, body: {} },
      res2
    );

    assert.equal(res2.getStatus(), 200);
    assert.equal(res2.getBody().backlinksSaved, 0);
    assert.equal(res2.getBody().backlinksUpdated, 1);
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 3);
    const updated1 = await Backlink.findOne({ websiteId: site._id, sourceUrl: makeBacklinkPayload(1).sourceUrl });
    assert.equal(updated1.anchorText, 'Updated At Zero Quota');
  });

  // ===========================================================================
  // 7. getOverview respects backlinkRows quota
  // ===========================================================================
  it('7. getOverview respects backlinkRows quota and never persists unmetered new rows', async () => {
    const { user } = await createTestUser({ plan: 'free' }); // limit 500
    const site = await createTestWebsite(user._id, 'overview-cap');

    const { usageDoc } = await usageService.getOrCreateCurrentUsage(user._id);
    await UserUsage.updateOne({ _id: usageDoc._id }, { $set: { backlinkRows: 499 } }); // 1 slot left

    seoService.getOverview = async (domain) => ({
      domain,
      providerId: 'moz',
      domainAuthority: 32,
      pageAuthority: 25,
      totalBacklinks: 25,
      referringDomains: 10,
      spamScore: 1,
      cached: false
    });
    seoService.fetchBacklinks = async () => [
      makeBacklinkPayload(10),
      makeBacklinkPayload(11),
      makeBacklinkPayload(12)
    ];

    const res = createMockRes();
    await getOverview(
      { user: { _id: user._id }, query: { websiteId: site._id.toString() } },
      res
    );

    assert.equal(res.getStatus(), 200);
    assert.equal(res.getBody().storage.backlinksSaved, 1);
    assert.ok(res.getBody().storage.backlinkWarning);
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 1);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 500);
  });

  // ===========================================================================
  // 8. Failed backlink saves release reserved quota
  // ===========================================================================
  it('8. failed backlink persistence releases reserved backlinkRows quota', async () => {
    const { user } = await createTestUser({ plan: 'free' });
    const site = await createTestWebsite(user._id, 'fail-bl');

    await usageService.getOrCreateCurrentUsage(user._id);

    // Force failure specifically on insert pass (`allowInsert === true`)
    const realSaveBacklinks = orig.saveBacklinks;
    backlinkStorageService.saveBacklinks = async (opts) => {
      if (opts.allowInsert) {
        throw new Error('Simulated Mongo write failure during backlink insert');
      }
      return realSaveBacklinks(opts);
    };

    await assert.rejects(
      () =>
        backlinkStorageService.persistBacklinksWithQuota({
          userId: user._id,
          websiteId: site._id,
          backlinksList: [makeBacklinkPayload(1), makeBacklinkPayload(2)],
          provider: 'moz'
        }),
      /Simulated Mongo write failure/
    );

    const summary = await usageService.getUsageSummary(user._id);
    assert.equal(summary.usage.backlinkRows.used, 0);
  });

  // ===========================================================================
  // 9 & 10. Terminal email queue failure refunds once; temporary retry does not refund early
  // ===========================================================================
  it('9-10. terminal queue failure refunds quota exactly once while temporary failure preserves reservation until terminal outcome', async () => {
    const { user } = await createTestUser({ plan: 'free' }); // bulkEmailRecipients limit: 10
    const site = await createTestWebsite(user._id, 'email-queue');

    const account = await ConnectedEmailAccount.create({
      userId: user._id,
      websiteId: site._id,
      provider: 'gmail',
      email: 'sender@linkora.test',
      accessToken: 'enc-token',
      refreshToken: 'enc-refresh',
      status: 'connected'
    });

    const campaign = await Campaign.create({
      userId: user._id,
      websiteId: site._id,
      name: 'Email Queue Test Camp',
      campaignType: 'Guest Posting',
      status: 'active'
    });

    const pTemp = await Prospect.create({
      userId: user._id,
      websiteId: site._id,
      prospectDomain: 'temp-fail.com',
      prospectUrl: 'https://temp-fail.com',
      contactEmail: 'temp@temp-fail.com'
    });
    const pTerm = await Prospect.create({
      userId: user._id,
      websiteId: site._id,
      prospectDomain: 'perm-fail.com',
      prospectUrl: 'https://perm-fail.com',
      contactEmail: 'perm@perm-fail.com'
    });

    // Reserve 2 bulkEmailRecipients upfront (as outreachController does before queueing)
    const reservation = await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 2);
    assert.equal(reservation.allowed, true);

    emailQueueService.sendDelayMs = 60000; // Prevent background throttle timer from racing test assertions

    // Create 2 queued OutreachEmails with quotaStatus: 'reserved'
    const tempEmail = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: pTemp._id,
      connectedAccountId: account._id,
      recipientEmail: 'temp@temp-fail.com',
      senderEmail: account.email,
      subject: 'Hello',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'pending',
      scheduledFor: new Date(Date.now() - 2000),
      attempts: 0,
      maxAttempts: 3,
      quotaStatus: 'reserved'
    });

    const termEmail = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: pTerm._id,
      connectedAccountId: account._id,
      recipientEmail: 'perm@perm-fail.com',
      senderEmail: account.email,
      subject: 'Hello 2',
      bodyHtml: '<p>Hi 2</p>',
      bodyText: 'Hi 2',
      status: 'pending',
      scheduledFor: new Date(Date.now() - 1000),
      attempts: 0,
      maxAttempts: 3,
      quotaStatus: 'reserved'
    });

    // Step A: Temporary 503 failure on first email (tempEmail picked first due to older scheduledFor)
    emailQueueService.stopped = false;
    gmailService.sendEmail = async () => {
      const err = new Error('Temporary 503 network timeout');
      err.status = 503;
      throw err;
    };
    await emailQueueService.processNextQueueItem();
    if (emailQueueService.throttleTimer) clearTimeout(emailQueueService.throttleTimer);

    const tempReloaded = await OutreachEmail.findById(tempEmail._id);
    assert.equal(tempReloaded.status, 'pending');
    assert.equal(tempReloaded.attempts, 1);
    assert.equal(tempReloaded.quotaStatus, 'reserved'); // NOT refunded on retryable error
    assert.equal((await usageService.getUsageSummary(user._id)).usage.bulkEmailRecipients.used, 2);

    // Step B: Terminal failure (GMAIL_REVOKED / 401) on second email
    gmailService.sendEmail = async () => {
      const err = new Error('OAuth token revoked');
      err.status = 401;
      err.code = 'GMAIL_REVOKED';
      throw err;
    };
    await emailQueueService.processNextQueueItem();
    if (emailQueueService.throttleTimer) clearTimeout(emailQueueService.throttleTimer);

    const termReloaded = await OutreachEmail.findById(termEmail._id);
    assert.equal(termReloaded.status, 'failed');
    assert.equal(termReloaded.quotaStatus, 'refunded');
    assert.ok(termReloaded.quotaRefundedAt);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.bulkEmailRecipients.used, 1);

    // Calling refundReservedQuotaOnce again must be a strict no-op (never double-refunds)
    const dupRefund = await emailQueueService.refundReservedQuotaOnce(termReloaded);
    assert.equal(dupRefund, false);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.bulkEmailRecipients.used, 1);
  });

  // ===========================================================================
  // 11. Retrying a failed email does not cause duplicate billing
  // ===========================================================================
  it('11. retrying a failed email charges cleanly without duplicate billing and blocks retrying sent emails', async () => {
    const { user } = await createTestUser({ plan: 'free' }); // limit 10
    const site = await createTestWebsite(user._id, 'email-retry');

    const account = await ConnectedEmailAccount.create({
      userId: user._id,
      websiteId: site._id,
      provider: 'gmail',
      email: 'retry-sender@linkora.test',
      accessToken: 'enc-token',
      refreshToken: 'enc-refresh',
      status: 'connected'
    });

    const prospect = await Prospect.create({
      userId: user._id,
      websiteId: site._id,
      prospectDomain: 'retry-target.com',
      prospectUrl: 'https://retry-target.com',
      contactEmail: 'editor@retry-target.com'
    });

    // Scenario A: Email was refunded on earlier failure (bulkEmailRecipients used = 0, quotaStatus = 'refunded')
    const failedEmail = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      prospectId: prospect._id,
      connectedAccountId: account._id,
      recipientEmail: 'editor@retry-target.com',
      senderEmail: account.email,
      subject: 'Retry Subject',
      bodyHtml: '<p>Body</p>',
      bodyText: 'Body',
      status: 'failed',
      quotaStatus: 'refunded',
      quotaRefundedAt: new Date()
    });

    await usageService.getOrCreateCurrentUsage(user._id);

    // First retry fails again -> 1 slot reserved then immediately released back to 0!
    gmailService.sendEmail = async () => {
      throw new Error('Mailbox temporarily unreachable');
    };
    const resFailRetry = createMockRes();
    await retrySingle(
      {
        user: { _id: user._id },
        body: { emailId: failedEmail._id.toString() }
      },
      resFailRetry,
      (err) => {
        throw err;
      }
    );
    assert.equal(resFailRetry.getStatus(), 200);
    assert.equal(resFailRetry.getBody().success, false);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.bulkEmailRecipients.used, 0);

    // Second retry succeeds -> charges exactly 1 unit total and marks quotaStatus = 'consumed'
    gmailService.sendEmail = async () => ({ messageId: 'msg-retry-ok', threadId: 'thr-retry-ok' });
    const resSuccessRetry = createMockRes();
    await retrySingle(
      {
        user: { _id: user._id },
        body: { emailId: failedEmail._id.toString() }
      },
      resSuccessRetry,
      (err) => {
        throw err;
      }
    );
    assert.equal(resSuccessRetry.getStatus(), 200);
    assert.equal(resSuccessRetry.getBody().success, true);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.bulkEmailRecipients.used, 1);

    const sentDoc = await OutreachEmail.findById(failedEmail._id);
    assert.equal(sentDoc.status, 'sent');
    assert.equal(sentDoc.quotaStatus, 'consumed');

    // Scenario B: Retrying an already 'sent' email must be rejected with 400 and 0 extra charges
    const resDupRetry = createMockRes();
    await retrySingle(
      {
        user: { _id: user._id },
        body: { emailId: failedEmail._id.toString() }
      },
      resDupRetry,
      (err) => {
        throw err;
      }
    );
    assert.equal(resDupRetry.getStatus(), 400);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.bulkEmailRecipients.used, 1);

    // Scenario C: Failed email still holding quotaStatus: 'reserved' (1 unit reserved) -> retry does NOT double-reserve
    const preReservedEmail = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      prospectId: prospect._id,
      connectedAccountId: account._id,
      recipientEmail: 'second@retry-target.com',
      senderEmail: account.email,
      subject: 'Pre-reserved',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'failed',
      quotaStatus: 'reserved'
    });
    await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 1); // total used = 2

    const resPreReserved = createMockRes();
    await retrySingle(
      {
        user: { _id: user._id },
        body: { emailId: preReservedEmail._id.toString() }
      },
      resPreReserved,
      (err) => {
        throw err;
      }
    );
    assert.equal(resPreReserved.getStatus(), 200);
    assert.equal(resPreReserved.getBody().success, true);
    // Total used stays 2 (not 3!)
    assert.equal((await usageService.getUsageSummary(user._id)).usage.bulkEmailRecipients.used, 2);
  });

  // ===========================================================================
  // 12 & 13. Campaign discovery respects savedProspects limits, reuses duplicates,
  //          and does NOT charge competitorAnalyses
  // ===========================================================================
  it('12-13. campaign discovery enforces savedProspects limit, skips quota charge for existing prospects, and does not bill competitorAnalyses', async () => {
    const { user } = await createTestUser({ plan: 'free' }); // savedProspects limit: 25
    const site = await createTestWebsite(user._id, 'camp-disc');

    // Pre-seed 22 existing prospects (leaves only 3 remaining savedProspects slots on Free)
    for (let i = 1; i <= 22; i++) {
      await Prospect.create({
        userId: user._id,
        websiteId: site._id,
        prospectDomain: `existing-domain-${i}.com`,
        prospectUrl: `https://existing-domain-${i}.com`,
        domainAuthority: 50,
        spamScore: 2
      });
    }

    const campaign = await Campaign.create({
      userId: user._id,
      websiteId: site._id,
      name: 'Quota-Bound Discovery Campaign',
      niche: 'SaaS',
      primaryKeywords: ['saas marketing'],
      competitorDomains: ['rival.io'],
      targetProspects: 50,
      discoverySources: {
        enableKeywordDiscovery: true,
        enableCompetitorDiscovery: true
      }
    });

    // Discovery returns: 2 already-existing domains + 8 brand-new domains
    searchDiscoveryProvider.discover = async () => [
      { prospectDomain: 'existing-domain-1.com', prospectUrl: 'https://existing-domain-1.com', domainAuthority: 55, spamScore: 1, source: 'keyword' },
      { prospectDomain: 'existing-domain-2.com', prospectUrl: 'https://existing-domain-2.com', domainAuthority: 55, spamScore: 1, source: 'keyword' },
      ...Array.from({ length: 8 }, (_, idx) => ({
        prospectDomain: `brand-new-prospect-${idx + 1}.com`,
        prospectUrl: `https://brand-new-prospect-${idx + 1}.com`,
        domainAuthority: 45,
        spamScore: 2,
        source: 'keyword'
      }))
    ];
    competitorDiscoveryProvider.discover = async () => [
      { prospectDomain: 'brand-new-prospect-9.com', prospectUrl: 'https://brand-new-prospect-9.com', domainAuthority: 60, spamScore: 1, source: 'competitor' }
    ];
    seoService.getOverview = async () => ({ domainAuthority: 45, pageAuthority: 30, spamScore: 2 });
    contactDiscoveryService.runCampaignContactDiscovery = async () => ({ status: 'skipped' });

    const discResult = await campaignDiscoveryService.runCampaignDiscovery({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id
    });

    assert.equal(discResult.success, true);
    // 2 reused existing + 3 new within capacity = 5 assigned total
    assert.equal(discResult.assignedCount, 5);
    assert.equal(await Prospect.countDocuments({ userId: user._id }), 25);

    const updatedSub = await Subscription.findOne({ userId: user._id });
    assert.equal(updatedSub.cumulativeUsage.savedProspects, 25);

    const updatedCamp = await Campaign.findById(campaign._id);
    assert.equal(updatedCamp.discoveryStatus, 'completed_with_warnings');
    assert.ok(updatedCamp.discoverySummary.warnings.some((w) => w.source === 'quota'));

    // Verify competitorAnalyses was NOT charged during automated campaign discovery
    const usageAfter = await usageService.getUsageSummary(user._id);
    assert.equal(usageAfter.usage.competitorAnalyses.used, 0);
  });

  // ===========================================================================
  // 14. Manual duplicate backlink creation does not consume additional quota
  // ===========================================================================
  it('14. manual backlink creation charges once on insert and 0 on sequential or concurrent duplicates', async () => {
    const { user } = await createTestUser({ plan: 'free' });
    const site = await createTestWebsite(user._id, 'manual-bl');
    await usageService.getOrCreateCurrentUsage(user._id);

    const payload = {
      sourceUrl: 'https://partner-blog.io/post-1',
      targetUrl: `https://${site.domain}/landing`,
      anchorText: 'Initial Manual Anchor',
      linkType: 'dofollow',
      sourceDomainAuthority: 40
    };

    // Concurrent duplicate requests for the same manual backlink URL pair
    const [r1, r2] = await Promise.all([
      (() => {
        const res = createMockRes();
        return createBacklink(
          { user: { _id: user._id }, params: { websiteId: site._id.toString() }, body: payload },
          res
        ).then(() => res);
      })(),
      (() => {
        const res = createMockRes();
        return createBacklink(
          { user: { _id: user._id }, params: { websiteId: site._id.toString() }, body: payload },
          res
        ).then(() => res);
      })()
    ]);

    assert.equal(r1.getStatus(), 201);
    assert.equal(r2.getStatus(), 201);
    assert.equal(await Backlink.countDocuments({ websiteId: site._id }), 1);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 1);

    // Subsequent sequential update for the exact same (sourceUrl, targetUrl) consumes 0 quota
    const r3 = createMockRes();
    await createBacklink(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { ...payload, anchorText: 'Updated Manual Anchor' }
      },
      r3
    );

    assert.equal(r3.getStatus(), 201);
    assert.equal(r3.getBody().result.upsertedCount, 0);
    assert.equal(r3.getBody().result.updatedCount, 1);
    assert.equal((await usageService.getUsageSummary(user._id)).usage.backlinkRows.used, 1);
  });

  // ===========================================================================
  // 15. Prospect CSV export route enforces exportCsv feature gating
  // ===========================================================================
  it('15. GET /api/prospects/:websiteId/export/csv enforces checkFeature(exportCsv) at route level', async () => {
    const { user: freeUser } = await createTestUser({ plan: 'free' });
    const freeSite = await createTestWebsite(freeUser._id, 'csv-free');
    await Prospect.create({
      userId: freeUser._id,
      websiteId: freeSite._id,
      prospectDomain: 'csv-sample.com',
      prospectUrl: 'https://csv-sample.com'
    });

    const { user: starterUser } = await createTestUser({ plan: 'starter' });
    const starterSite = await createTestWebsite(starterUser._id, 'csv-starter');
    await Prospect.create({
      userId: starterUser._id,
      websiteId: starterSite._id,
      prospectDomain: 'csv-paid.com',
      prospectUrl: 'https://csv-paid.com'
    });

    let activeUser = freeUser;
    const app = express();
    app.use((req, _res, next) => {
      req.user = activeUser;
      next();
    });
    app.use('/api/prospects', prospectRoutes);
    app.use((err, _req, res, _next) => {
      res.status(err.status || 500).json({ success: false, message: err.message });
    });

    const freeRes = await request(app).get(`/api/prospects/${freeSite._id.toString()}/export/csv`);
    assert.equal(freeRes.status, 403);
    assert.equal(freeRes.body.code, 'FEATURE_NOT_AVAILABLE');
    assert.equal(freeRes.body.feature, 'exportCsv');

    activeUser = starterUser;
    const starterRes = await request(app).get(`/api/prospects/${starterSite._id.toString()}/export/csv`);
    assert.equal(starterRes.status, 200);
    assert.ok(starterRes.headers['content-type'].includes('text/csv'));
    assert.ok(starterRes.text.includes('csv-paid.com'));
  });
});
