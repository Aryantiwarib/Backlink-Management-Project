import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import CampaignProspectAssignment from '../models/CampaignProspectAssignment.js';
import CampaignActivity from '../models/CampaignActivity.js';
import ScheduledFollowUp from '../models/ScheduledFollowUp.js';
import Prospect from '../models/Prospect.js';
import Backlink from '../models/Backlink.js';
import SeoSnapshot from '../models/SeoSnapshot.js';
import MonitoringSetting from '../models/MonitoringSetting.js';
import MonitoringScan from '../models/MonitoringScan.js';
import MonitoringEvent from '../models/MonitoringEvent.js';
import Subscription from '../models/Subscription.js';
import CumulativeReservation from '../models/CumulativeReservation.js';

import { UsageService, usageService } from '../services/usageService.js';
import { campaignService } from '../services/campaignService.js';
import { prospectService } from '../services/discovery/prospectService.js';
import { createWebsite, deleteWebsite } from '../controllers/websiteController.js';
import { createCampaign } from '../controllers/campaignController.js';
import { saveProspect, bulkSaveProspects } from '../controllers/prospectController.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');

function createMockRes() {
  let statusCode = 200;
  let body = null;
  return {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      body = data;
      return this;
    },
    getStatus: () => statusCode,
    getBody: () => body
  };
}

function runWorkerScript(mongoUri, userId, count, planAction = 'createWebsite') {
  return new Promise((resolve, reject) => {
    const script = `
      import mongoose from 'mongoose';
      import { createWebsite } from './controllers/websiteController.js';
      const uri = process.env.TEST_MONGO_URI;
      const userId = process.env.TEST_USER_ID;
      const count = Number(process.env.TEST_COUNT);
      const makeRes = () => {
        let s = 200, b = null;
        return {
          status(c) { s = c; return this; },
          json(d) { b = d; return this; },
          getStatus: () => s,
          getBody: () => b
        };
      };
      await mongoose.connect(uri);
      const out = await Promise.all(
        Array.from({ length: count }, async (_, idx) => {
          const res = makeRes();
          await createWebsite(
            {
              user: { _id: new mongoose.Types.ObjectId(userId) },
              body: {
                name: 'Worker Site ' + process.pid + '-' + idx,
                url: 'https://worker-' + process.pid + '-' + idx + '.io'
              }
            },
            res
          );
          return { status: res.getStatus(), code: res.getBody()?.code || null };
        })
      );
      await mongoose.disconnect();
      console.log(JSON.stringify(out));
    `;

    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: serverDir,
      env: {
        ...process.env,
        TEST_MONGO_URI: mongoUri,
        TEST_USER_ID: userId.toString(),
        TEST_COUNT: String(count),
        TEST_ACTION: planAction
      }
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`Worker exited with ${code}: ${stderr}`));
      }
      const lines = stdout.trim().split('\n');
      resolve(JSON.parse(lines[lines.length - 1]));
    });
  });
}

describe('LINKORA — Batch 2: Cumulative Quota Consistency & Website Deletion (MongoMemoryServer)', () => {
  let mongoServer;
  let mongoUri;
  let seq = 0;

  const orig = {
    websiteSave: Website.prototype.save,
    campaignCreate: Campaign.create.bind(Campaign),
    prospectCreate: Prospect.create.bind(Prospect),
    prospectDeleteMany: Prospect.deleteMany.bind(Prospect),
    releaseCumulativeSlot: usageService.releaseCumulativeSlot.bind(usageService)
  };

  async function createTestUser({ plan = 'free', omitCumulative = false } = {}) {
    seq += 1;
    const user = await User.create({
      name: `Batch2 User ${seq}`,
      email: `batch2-${seq}-${Date.now()}@linkora.test`,
      authProvider: 'local',
      passwordHash: 'hashed-password'
    });
    const subDoc = {
      userId: user._id,
      plan,
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    };
    const subscription = await Subscription.create(subDoc);
    if (omitCumulative) {
      await Subscription.updateOne(
        { _id: subscription._id },
        { $unset: { cumulativeUsage: 1, cumulativeVersion: 1 } }
      );
    }
    return { user, subscription };
  }

  async function createRawSite(userId, prefix = 'b2site', isActive = true) {
    seq += 1;
    const domain = `${prefix}-${seq}.io`;
    return Website.create({
      userId,
      name: `Site ${seq}`,
      domain,
      url: `https://${domain}`,
      verificationStatus: 'verified',
      verificationToken: `b2-tok-${seq}`,
      isActive
    });
  }

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    mongoUri = mongoServer.getUri();
    await mongoose.connect(mongoUri);
    await Promise.all([
      User.init(),
      Website.init(),
      Campaign.init(),
      CampaignProspectAssignment.init(),
      CampaignActivity.init(),
      ScheduledFollowUp.init(),
      Prospect.init(),
      Backlink.init(),
      SeoSnapshot.init(),
      MonitoringSetting.init(),
      MonitoringScan.init(),
      MonitoringEvent.init(),
      Subscription.init(),
      CumulativeReservation.init()
    ]);
  });

  after(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(() => {
    Website.prototype.save = orig.websiteSave;
    Campaign.create = orig.campaignCreate;
    Prospect.create = orig.prospectCreate;
    Prospect.deleteMany = orig.prospectDeleteMany;
    usageService.releaseCumulativeSlot = orig.releaseCumulativeSlot;
  });

  // ===========================================================================
  // Counter Initialization
  // ===========================================================================
  it('1. handles concurrent null/missing initialization without overwriting or double-counting', async () => {
    const { user } = await createTestUser({ plan: 'starter', omitCumulative: true }); // limit 3
    await createRawSite(user._id, 'legacy-init');

    const instA = new UsageService();
    const instB = new UsageService();
    const instC = new UsageService();

    // Parallel initialization + slot acquisitions across independent service instances
    const [rA, rB, rC] = await Promise.all([
      instA.acquireCumulativeSlot(user._id, 'websites', 1),
      instB.acquireCumulativeSlot(user._id, 'websites', 1),
      instC.acquireCumulativeSlot(user._id, 'websites', 1)
    ]);

    const allowed = [rA, rB, rC].filter((r) => r.allowed);
    const denied = [rA, rB, rC].filter((r) => !r.allowed);
    assert.equal(allowed.length, 2, '1 existing + 2 acquired = 3 (Starter limit)');
    assert.equal(denied.length, 1);
    assert.equal(denied[0].code, 'RESOURCE_LIMIT_EXCEEDED');

    const sub = await Subscription.findOne({ userId: user._id });
    assert.equal(sub.cumulativeUsage.websites, 3);

    // Commit leases after creating docs so cleanup succeeds cleanly
    for (let i = 0; i < allowed.length; i++) {
      await createRawSite(user._id, `init-winner-${i}`, false);
      await usageService.commitCumulativeSlot(allowed[i].reservationId);
    }
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);
  });

  it('2. protects in-flight reservation during concurrent initialization and respects concurrent deletion from null', async () => {
    // 2a. In-flight active lease must be preserved if another counter starts from null
    const { user: u1 } = await createTestUser({ plan: 'free', omitCumulative: true }); // limit 1
    await CumulativeReservation.create({
      userId: u1._id,
      resourceKey: 'websites',
      amount: 1,
      status: 'active',
      expiresAt: new Date(Date.now() + 20000)
    });

    // Initializing while active lease is in flight sets counter to 0 + 1 = 1 and blocks 2nd caller
    const resU1 = await usageService.acquireCumulativeSlot(u1._id, 'websites', 1);
    assert.equal(resU1.allowed, false);
    assert.equal(resU1.code, 'RESOURCE_LIMIT_EXCEEDED');
    assert.equal((await Subscription.findOne({ userId: u1._id })).cumulativeUsage.websites, 1);

    // 2b. Concurrent deleteWebsite + createWebsite starting from null counter converges cleanly
    const { user: u2 } = await createTestUser({ plan: 'free', omitCumulative: true }); // limit 1
    const oldSite = await createRawSite(u2._id, 'null-del');

    const delRes = createMockRes();
    await deleteWebsite({ user: { _id: u2._id }, params: { id: oldSite._id.toString() } }, delRes);
    assert.equal(delRes.getStatus(), 200);

    const subAfterDel = await Subscription.findOne({ userId: u2._id });
    assert.equal(subAfterDel.cumulativeUsage.websites, 0);

    const createRes = createMockRes();
    await createWebsite(
      { user: { _id: u2._id }, body: { name: 'Replacement', url: 'https://replacement-u2.io' } },
      createRes
    );
    assert.equal(createRes.getStatus(), 201);
    assert.equal(await Website.countDocuments({ userId: u2._id }), 1);
    assert.equal((await Subscription.findOne({ userId: u2._id })).cumulativeUsage.websites, 1);
  });

  // ===========================================================================
  // Quota Consistency, Drift Recovery & Multi-Process Concurrency
  // ===========================================================================
  it('3. commits leases cleanly on success, rolls back on failed writes, and surfaces failed quota releases', async () => {
    const { user } = await createTestUser({ plan: 'free' });
    const site = await createRawSite(user._id, 'rollback');

    // Successful campaign creation leaves 0 dangling CumulativeReservation docs
    const campOk = createMockRes();
    await createCampaign(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { name: 'Healthy Camp', campaignType: 'Guest Posting' }
      },
      campOk,
      (err) => {
        throw err;
      }
    );
    assert.equal(campOk.getStatus(), 201);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);

    // Failed prospect creation releases slot & deletes lease
    Prospect.create = async () => {
      throw new Error('Simulated Prospect DB outage');
    };
    await assert.rejects(
      () =>
        saveProspect(
          {
            user: { _id: user._id },
            params: { websiteId: site._id.toString() },
            body: { prospectDomain: 'fail-prospect.io' }
          },
          createMockRes(),
          (err) => {
            throw err;
          }
        ),
      /Simulated Prospect DB outage/
    );
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.savedProspects, 0);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);

    // Failed quota release during entity deletion is NOT silently swallowed
    Prospect.create = orig.prospectCreate;
    const savedRes = createMockRes();
    await saveProspect(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { prospectDomain: 'release-fail.io' }
      },
      savedRes,
      (err) => {
        throw err;
      }
    );
    const prospectId = savedRes.getBody().prospect.id;

    usageService.releaseCumulativeSlot = async () => {
      throw new Error('Simulated release failure on delete');
    };

    await assert.rejects(
      () => prospectService.deleteProspect({ userId: user._id, websiteId: site._id, prospectId }),
      /failed to release quota slot: Simulated release failure on delete/
    );

    // Drift recovery reconciles the stranded savedProspects counter (1 -> 0) cleanly
    usageService.releaseCumulativeSlot = orig.releaseCumulativeSlot;
    const rec = await usageService.reconcileCumulativeCounter(user._id, 'savedProspects');
    assert.equal(rec.reconciledDown, true);
    assert.equal(rec.currentUsed, 0);
  });

  it('4. recovers crashed/expired drift automatically without erasing unexpired in-flight reservations', async () => {
    const { user } = await createTestUser({ plan: 'free' }); // websites limit: 1

    // 4a. Unexpired active reservation in progress -> recovery MUST NOT erase it!
    await Subscription.updateOne(
      { userId: user._id },
      { $set: { 'cumulativeUsage.websites': 1, 'cumulativeVersion.websites': 1 } }
    );
    const activeLease = await CumulativeReservation.create({
      userId: user._id,
      resourceKey: 'websites',
      amount: 1,
      status: 'active',
      expiresAt: new Date(Date.now() + 25000)
    });

    const blockedByActive = createMockRes();
    await createWebsite(
      { user: { _id: user._id }, body: { name: 'Blocked', url: 'https://blocked-inflight.io' } },
      blockedByActive
    );
    assert.equal(blockedByActive.getStatus(), 403);
    assert.equal(blockedByActive.getBody().code, 'RESOURCE_LIMIT_EXCEEDED');
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);

    // 4b. Now simulate crash: lease expired -> user MUST NOT remain permanently blocked!
    await CumulativeReservation.updateOne(
      { _id: activeLease._id },
      { $set: { expiresAt: new Date(Date.now() - 2000) } }
    );

    const recoveredCreate = createMockRes();
    await createWebsite(
      { user: { _id: user._id }, body: { name: 'Recovered', url: 'https://recovered-after-crash.io' } },
      recoveredCreate
    );
    assert.equal(recoveredCreate.getStatus(), 201);
    assert.equal(await Website.countDocuments({ userId: user._id }), 1);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);
  });

  it('5. enforces limits across TWO SEPARATE NODE PROCESSES racing createWebsite and concurrent create/delete', async () => {
    // Starter plan allows 3 websites
    const { user } = await createTestUser({ plan: 'starter' });

    // Launch two independent OS Node child processes (no shared memory or in-memory lock)
    const [workerAResults, workerBResults] = await Promise.all([
      runWorkerScript(mongoUri, user._id, 4),
      runWorkerScript(mongoUri, user._id, 4)
    ]);

    const combined = [...workerAResults, ...workerBResults];
    const created = combined.filter((r) => r.status === 201);
    const rejected = combined.filter((r) => r.status === 403);

    assert.equal(created.length, 3, 'Across two OS processes, exactly 3 websites allowed on Starter');
    assert.equal(rejected.length, 5);
    assert.equal(await Website.countDocuments({ userId: user._id }), 3);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 3);

    // Concurrent create & delete on campaigns inside single/multiple callers keeps counter exact
    const site = await Website.findOne({ userId: user._id });
    const camp1 = await Campaign.create({
      userId: user._id,
      websiteId: site._id,
      name: 'Pre-existing Camp',
      campaignType: 'Guest Posting'
    });
    await usageService.reconcileCumulativeCounter(user._id, 'campaigns');

    const [delResult, ...createResults] = await Promise.allSettled([
      campaignService.deleteCampaign({
        userId: user._id,
        websiteId: site._id,
        campaignId: camp1._id.toString()
      }),
      ...[1, 2, 3, 4].map((n) => {
        const res = createMockRes();
        return createCampaign(
          {
            user: { _id: user._id },
            params: { websiteId: site._id.toString() },
            body: { name: `Race Camp ${n}`, campaignType: 'Guest Posting' }
          },
          res,
          (err) => {
            throw err;
          }
        ).then(() => res);
      })
    ]);

    assert.equal(delResult.status, 'fulfilled');
    const finalCampCount = await Campaign.countDocuments({ userId: user._id });
    assert.ok(finalCampCount <= 3);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.campaigns, finalCampCount);
  });

  // ===========================================================================
  // Website Deletion & Child Resources
  // ===========================================================================
  it('6. deletes child Campaigns, Prospects, Backlinks, Snapshots, and Monitoring data on website deletion, releasing all cumulative slots cleanly without touching other websites or users', async () => {
    const { user: userA } = await createTestUser({ plan: 'starter' }); // 3 websites, 3 campaigns, 250 prospects
    const { user: userB } = await createTestUser({ plan: 'starter' });

    const siteA1 = await createRawSite(userA._id, 'site-a1', true);
    const siteA2 = await createRawSite(userA._id, 'site-a2', false);
    const siteB1 = await createRawSite(userB._id, 'site-b1', true);

    // Populate siteA1 with 2 campaigns, 3 prospects, backlinks, snapshots, monitoring
    const campA1a = await Campaign.create({
      userId: userA._id,
      websiteId: siteA1._id,
      name: 'A1 Camp 1',
      campaignType: 'Guest Posting'
    });
    const campA1b = await Campaign.create({
      userId: userA._id,
      websiteId: siteA1._id,
      name: 'A1 Camp 2',
      campaignType: 'Digital PR'
    });
    const pA1 = await Prospect.create({
      userId: userA._id,
      websiteId: siteA1._id,
      prospectDomain: 'a1-p1.com',
      prospectUrl: 'https://a1-p1.com'
    });
    await Prospect.create({
      userId: userA._id,
      websiteId: siteA1._id,
      prospectDomain: 'a1-p2.com',
      prospectUrl: 'https://a1-p2.com'
    });
    await Prospect.create({
      userId: userA._id,
      websiteId: siteA1._id,
      prospectDomain: 'a1-p3.com',
      prospectUrl: 'https://a1-p3.com'
    });
    const assignA1 = await CampaignProspectAssignment.create({
      userId: userA._id,
      websiteId: siteA1._id,
      campaignId: campA1a._id,
      prospectId: pA1._id
    });
    await CampaignActivity.create({
      userId: userA._id,
      websiteId: siteA1._id,
      campaignId: campA1a._id,
      assignmentId: assignA1._id,
      action: 'campaign_created',
      description: 'Created'
    });
    await ScheduledFollowUp.create({
      userId: userA._id,
      websiteId: siteA1._id,
      campaignId: campA1a._id,
      prospectId: pA1._id,
      assignmentId: assignA1._id,
      scheduledDate: new Date(Date.now() + 86400000)
    });
    await Backlink.create({
      userId: userA._id,
      websiteId: siteA1._id,
      sourceUrl: 'https://ref-a1.com/post',
      sourceDomain: 'ref-a1.com',
      targetUrl: `https://${siteA1.domain}/`
    });
    await SeoSnapshot.create({
      userId: userA._id,
      websiteId: siteA1._id,
      domain: siteA1.domain,
      snapshotDate: new Date()
    });
    await MonitoringSetting.create({ userId: userA._id, websiteId: siteA1._id, enabled: true });
    await MonitoringScan.create({ userId: userA._id, websiteId: siteA1._id, domain: siteA1.domain });
    await MonitoringEvent.create({
      userId: userA._id,
      websiteId: siteA1._id,
      scanId: new mongoose.Types.ObjectId(),
      eventType: 'new_backlink',
      sourceUrl: 'https://ref-a1.com/post',
      targetUrl: `https://${siteA1.domain}/`
    });

    // Populate siteA2 (same user) and siteB1 (other user) — MUST NOT be deleted!
    await Campaign.create({
      userId: userA._id,
      websiteId: siteA2._id,
      name: 'A2 Keep Camp',
      campaignType: 'Guest Posting'
    });
    await Prospect.create({
      userId: userA._id,
      websiteId: siteA2._id,
      prospectDomain: 'a2-keep.com',
      prospectUrl: 'https://a2-keep.com'
    });
    await Backlink.create({
      userId: userA._id,
      websiteId: siteA2._id,
      sourceUrl: 'https://ref-a2.com/post',
      sourceDomain: 'ref-a2.com',
      targetUrl: `https://${siteA2.domain}/`
    });

    await Campaign.create({
      userId: userB._id,
      websiteId: siteB1._id,
      name: 'B1 Keep Camp',
      campaignType: 'Guest Posting'
    });
    await Prospect.create({
      userId: userB._id,
      websiteId: siteB1._id,
      prospectDomain: 'b1-keep.com',
      prospectUrl: 'https://b1-keep.com'
    });

    // Initialize userA counters cleanly (2 sites, 3 campaigns, 4 prospects)
    await usageService.reconcileCumulativeCounter(userA._id, 'websites');
    await usageService.reconcileCumulativeCounter(userA._id, 'campaigns');
    await usageService.reconcileCumulativeCounter(userA._id, 'savedProspects');

    const delRes = createMockRes();
    await deleteWebsite({ user: { _id: userA._id }, params: { id: siteA1._id.toString() } }, delRes);
    assert.equal(delRes.getStatus(), 200);
    assert.equal(delRes.getBody().cleanupSummary.campaignsDeleted, 2);
    assert.equal(delRes.getBody().cleanupSummary.prospectsDeleted, 3);
    assert.equal(delRes.getBody().cleanupSummary.backlinksDeleted, 1);
    assert.equal(delRes.getBody().nextActiveWebsite.id, siteA2._id.toString());

    // Confirm siteA1 & all its children are removed
    assert.equal(await Website.countDocuments({ _id: siteA1._id }), 0);
    assert.equal(await Campaign.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await Prospect.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await CampaignProspectAssignment.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await CampaignActivity.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await ScheduledFollowUp.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await Backlink.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await SeoSnapshot.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await MonitoringSetting.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await MonitoringScan.countDocuments({ websiteId: siteA1._id }), 0);
    assert.equal(await MonitoringEvent.countDocuments({ websiteId: siteA1._id }), 0);

    // Confirm userA cumulative counters now reflect only siteA2 (1 site, 1 campaign, 1 prospect)
    const subA = await Subscription.findOne({ userId: userA._id });
    assert.equal(subA.cumulativeUsage.websites, 1);
    assert.equal(subA.cumulativeUsage.campaigns, 1);
    assert.equal(subA.cumulativeUsage.savedProspects, 1);

    // Confirm siteA2 (other site of same user) and userB's data remain 100% intact
    assert.equal(await Website.countDocuments({ _id: siteA2._id }), 1);
    assert.equal(await Campaign.countDocuments({ websiteId: siteA2._id }), 1);
    assert.equal(await Prospect.countDocuments({ websiteId: siteA2._id }), 1);
    assert.equal(await Backlink.countDocuments({ websiteId: siteA2._id }), 1);
    assert.equal(await Website.countDocuments({ userId: userB._id }), 1);
    assert.equal(await Campaign.countDocuments({ userId: userB._id }), 1);
    assert.equal(await Prospect.countDocuments({ userId: userB._id }), 1);
  });

  it('7. supports safe retry after partial website deletion failure and prevents double quota release on concurrent deletes', async () => {
    const { user } = await createTestUser({ plan: 'starter' });
    const site1 = await createRawSite(user._id, 'partial-del-1', true);
    const site2 = await createRawSite(user._id, 'partial-del-2', false);

    await Campaign.create({
      userId: user._id,
      websiteId: site1._id,
      name: 'Partial Camp 1',
      campaignType: 'Guest Posting'
    });
    await Campaign.create({
      userId: user._id,
      websiteId: site2._id,
      name: 'Keep Camp 2',
      campaignType: 'Guest Posting'
    });
    await Prospect.create({
      userId: user._id,
      websiteId: site1._id,
      prospectDomain: 'partial-p1.com',
      prospectUrl: 'https://partial-p1.com'
    });

    await usageService.reconcileCumulativeCounter(user._id, 'websites');
    await usageService.reconcileCumulativeCounter(user._id, 'campaigns');
    await usageService.reconcileCumulativeCounter(user._id, 'savedProspects');

    // Attempt 1 fails during Prospect.deleteMany AFTER Campaign deletion & release succeeded
    Prospect.deleteMany = async () => {
      throw new Error('Simulated Prospect delete outage');
    };
    const attempt1 = createMockRes();
    await deleteWebsite({ user: { _id: user._id }, params: { id: site1._id.toString() } }, attempt1);
    assert.equal(attempt1.getStatus(), 500);
    assert.match(attempt1.getBody().message, /Simulated Prospect delete outage/);

    // Website 1 is STILL present for retry; campaigns already dropped from 2 -> 1
    assert.equal(await Website.countDocuments({ _id: site1._id }), 1);
    const subMid = await Subscription.findOne({ userId: user._id });
    assert.equal(subMid.cumulativeUsage.campaigns, 1);
    assert.equal(subMid.cumulativeUsage.savedProspects, 1);
    assert.equal(subMid.cumulativeUsage.websites, 2);

    // Attempt 2: restore Prospect.deleteMany and retry deleteWebsite concurrently -> NO double release!
    Prospect.deleteMany = orig.prospectDeleteMany;
    const retryA = createMockRes();
    const retryB = createMockRes();
    await Promise.all([
      deleteWebsite({ user: { _id: user._id }, params: { id: site1._id.toString() } }, retryA),
      deleteWebsite({ user: { _id: user._id }, params: { id: site1._id.toString() } }, retryB)
    ]);

    const okRetries = [retryA, retryB].filter((r) => r.getStatus() === 200);
    const notFoundRetries = [retryA, retryB].filter((r) => r.getStatus() === 404);
    assert.equal(okRetries.length, 1);
    assert.equal(notFoundRetries.length, 1);

    const subFinal = await Subscription.findOne({ userId: user._id });
    assert.equal(subFinal.cumulativeUsage.websites, 1, 'Only site2 slot left (no double release)');
    assert.equal(subFinal.cumulativeUsage.campaigns, 1, 'Keep Camp 2 slot untouched (no double release)');
    assert.equal(subFinal.cumulativeUsage.savedProspects, 0);
  });

  it('8. handles bulkSaveProspects unused slot release and deletes website with 0 children cleanly', async () => {
    const { user } = await createTestUser({ plan: 'free' }); // 25 prospects max
    const site = await createRawSite(user._id, 'bulk-and-empty');

    // Mock Prospect.create to fail on the 2nd item of a 3-item bulk save
    let calls = 0;
    Prospect.create = async (doc) => {
      calls += 1;
      if (calls === 2) {
        throw new Error('Simulated item validation error');
      }
      return orig.prospectCreate(doc);
    };

    const bulkRes = createMockRes();
    await bulkSaveProspects(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: {
          prospectsList: [
            { prospectDomain: 'b-ok-1.com' },
            { prospectDomain: 'b-fail-2.com' },
            { prospectDomain: 'b-ok-3.com' }
          ]
        }
      },
      bulkRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(bulkRes.getStatus(), 200);
    assert.equal(bulkRes.getBody().savedCount, 2);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.savedProspects, 2);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);

    // Delete empty website (0 children)
    const emptySite = await createRawSite(user._id, 'empty-site', false); // bypass raw insert
    await usageService.reconcileCumulativeCounter(user._id, 'websites');
    const delEmpty = createMockRes();
    await deleteWebsite({ user: { _id: user._id }, params: { id: emptySite._id.toString() } }, delEmpty);
    assert.equal(delEmpty.getStatus(), 200);
    assert.equal(delEmpty.getBody().cleanupSummary.campaignsDeleted, 0);
    assert.equal(delEmpty.getBody().cleanupSummary.prospectsDeleted, 0);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);
  });
});
