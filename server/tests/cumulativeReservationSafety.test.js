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
import Prospect from '../models/Prospect.js';
import Subscription from '../models/Subscription.js';
import CumulativeReservation from '../models/CumulativeReservation.js';

import { UsageService, usageService } from '../services/usageService.js';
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

function runConcurrentReconcileWorker(mongoUri, userId, count) {
  return new Promise((resolve, reject) => {
    const script = `
      import mongoose from 'mongoose';
      import { UsageService } from './services/usageService.js';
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
      const svc = new UsageService();
      const [rec, ...creates] = await Promise.all([
        svc.reconcileCumulativeCounter(new mongoose.Types.ObjectId(userId), 'websites'),
        ...Array.from({ length: count }, async (_, idx) => {
          const res = makeRes();
          await createWebsite(
            {
              user: { _id: new mongoose.Types.ObjectId(userId) },
              body: {
                name: 'ReconcileSite ' + process.pid + '-' + idx,
                url: 'https://rec-' + process.pid + '-' + idx + '.io'
              }
            },
            res
          );
          return { status: res.getStatus(), code: res.getBody()?.code || null };
        })
      ]);
      await mongoose.disconnect();
      console.log(JSON.stringify({ rec, creates }));
    `;

    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: serverDir,
      env: {
        ...process.env,
        TEST_MONGO_URI: mongoUri,
        TEST_USER_ID: userId.toString(),
        TEST_COUNT: String(count)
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

describe('LINKORA — Batch 2.2: Cumulative Reservation Lease Safety & Fencing (MongoMemoryServer)', () => {
  let mongoServer;
  let mongoUri;
  let seq = 0;

  const orig = {
    websiteSave: Website.prototype.save,
    campaignCreate: Campaign.create.bind(Campaign),
    prospectCreate: Prospect.create.bind(Prospect),
    prospectBulkSave: prospectService.bulkSave.bind(prospectService),
    commitSlot: usageService.commitCumulativeSlot.bind(usageService),
    releaseSlot: usageService.releaseCumulativeSlot.bind(usageService),
    ensureActive: usageService.ensureCumulativeSlotActive.bind(usageService),
    activateLease: usageService._activateLease.bind(usageService)
  };

  async function createUser(plan = 'free') {
    seq += 1;
    const user = await User.create({
      name: `Batch22 User ${seq}`,
      email: `batch22-${seq}-${Date.now()}@linkora.test`,
      authProvider: 'local',
      passwordHash: 'hashed'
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

  async function createSite(userId, prefix = 'b22') {
    seq += 1;
    const domain = `${prefix}-${seq}.io`;
    return Website.create({
      userId,
      name: `Site ${seq}`,
      domain,
      url: `https://${domain}`,
      verificationStatus: 'verified',
      verificationToken: `b22-tok-${seq}`,
      isActive: true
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
      Prospect.init(),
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
    prospectService.bulkSave = orig.prospectBulkSave;
    usageService.commitCumulativeSlot = orig.commitSlot;
    usageService.releaseCumulativeSlot = orig.releaseSlot;
    usageService.ensureCumulativeSlotActive = orig.ensureActive;
    usageService._activateLease = orig.activateLease;
  });

  // ===========================================================================
  // Scenarios 1, 2, 3, 4, 5: Stale Lease Expiry, Reclamation, Save/Commit/Release Fencing
  // ===========================================================================
  it('1-5a. fences stale Request A before save and rejects stale commit/release without stealing Request B slot', async () => {
    const { user } = await createUser('free'); // limit 1 website

    // Step 1: Request A reserves slot (0 -> 1)
    const slotA = await usageService.acquireCumulativeSlot(user._id, 'websites', 1);
    assert.equal(slotA.allowed, true);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);

    // Simulate Request A stalling until its active lease expires
    await CumulativeReservation.updateOne(
      { _id: slotA.reservationId },
      { $set: { expiresAt: new Date(Date.now() - 5000) } }
    );

    // Step 2: Request B arrives -> reclaims expired lease A and saves Website B (taking 1/1 slot!)
    const resB = createMockRes();
    await createWebsite(
      { user: { _id: user._id }, body: { name: 'Website B', url: 'https://website-b.io' } },
      resB
    );
    assert.equal(resB.getStatus(), 201);
    assert.equal(await Website.countDocuments({ userId: user._id }), 1);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);

    // Step 3: Stale Request A tries pre-save check -> fenced with 409 QUOTA_RESERVATION_EXPIRED
    await assert.rejects(
      () =>
        usageService.ensureCumulativeSlotActive(slotA.reservationId, {
          userId: user._id,
          resourceKey: 'websites'
        }),
      (err) => err.code === 'QUOTA_RESERVATION_EXPIRED' && err.status === 409
    );

    // Step 4: Stale Request A attempts to commit reclaimed reservation -> returns expiredOrReclaimed: true
    const commitA = await usageService.commitCumulativeSlot(slotA.reservationId, {
      userId: user._id,
      resourceKey: 'websites'
    });
    assert.equal(commitA.committed, false);
    assert.equal(commitA.expiredOrReclaimed, true);

    // Step 5: Stale Request A fails/aborts and attempts releaseCumulativeSlot -> NO-OP! Does NOT steal Request B's slot!
    const releaseA = await usageService.releaseCumulativeSlot(user._id, 'websites', 1, {
      reservationId: slotA.reservationId
    });
    assert.equal(releaseA.released, 0);
    assert.equal(releaseA.alreadyFinalized, true);

    // Confirm Website B and counter 1/1 remain intact and Request C is still blocked
    assert.equal(await Website.countDocuments({ userId: user._id }), 1);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);
    const resC = createMockRes();
    await createWebsite(
      { user: { _id: user._id }, body: { name: 'Website C', url: 'https://website-c.io' } },
      resC
    );
    assert.equal(resC.getStatus(), 403);
  });

  it('1-4b. compensates and deletes unreserved Website A if lease is reclaimed mid-save right before commitCumulativeSlot', async () => {
    const { user } = await createUser('free'); // websites limit: 1

    // Simulate cross-instance race: Request A passes ensureCumulativeSlotActive, and while A's save()
    // is in-flight, lease A expires and Request B (another instance) reclaims A's slot & creates Website B.
    let intercepted = false;
    Website.prototype.save = async function () {
      if (!intercepted && this.domain === 'raced-a.io') {
        intercepted = true;
        // Backdate Request A's lease and let Request B reclaim & claim the slot before A's insert lands
        await CumulativeReservation.updateMany(
          { userId: user._id, status: 'active' },
          { $set: { expiresAt: new Date(Date.now() - 5000) } }
        );
        const slotB = await usageService.acquireCumulativeSlot(user._id, 'websites', 1);
        assert.equal(slotB.allowed, true);
        await Website.create({
          userId: user._id,
          name: 'Winner B',
          domain: 'winner-b.io',
          url: 'https://winner-b.io',
          verificationStatus: 'pending',
          verificationToken: 'winner-tok',
          isActive: true
        });
        const commitB = await usageService.commitCumulativeSlot(slotB.reservationId, {
          userId: user._id,
          resourceKey: 'websites'
        });
        assert.equal(commitB.committed, true);
      }
      return orig.websiteSave.call(this);
    };

    const resA = createMockRes();
    await createWebsite(
      { user: { _id: user._id }, body: { name: 'Raced A', url: 'https://raced-a.io' } },
      resA
    );

    // Request A detects expiredOrReclaimed on commit -> deletes raced-a.io and returns 409!
    assert.equal(resA.getStatus(), 409);
    assert.equal(resA.getBody().code, 'QUOTA_RESERVATION_EXPIRED');
    assert.equal(await Website.countDocuments({ userId: user._id }), 1);
    const winner = await Website.findOne({ userId: user._id });
    assert.equal(winner.domain, 'winner-b.io');
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);
  });

  // ===========================================================================
  // Scenario 6 & 13: Bulk Prospect Processing Exceeding TTL + Partial Success Retry
  // ===========================================================================
  it('6. handles multi-chunk bulkSaveProspects safely across simulated >30s batch duration without losing reservations', async () => {
    const { user } = await createUser('starter'); // savedProspects limit: 250
    const site = await createSite(user._id, 'bulk-ttl');

    // Intercept chunk 2's lease creation to verify chunk 1 ALREADY committed (0 active leases left from chunk 1!)
    // and simulate >30s elapsed time between chunks cleanly
    let chunkCalls = 0;
    const realBulkSave = orig.prospectBulkSave;
    prospectService.bulkSave = async (args) => {
      chunkCalls += 1;
      if (chunkCalls === 2) {
        // After chunk 1 finished, only chunk 2's fresh 20-slot active lease exists (NO stale chunk-1 lease)
        const leases = await CumulativeReservation.find({ userId: user._id });
        assert.equal(leases.length, 1);
        assert.equal(leases[0].amount, 20);
        assert.ok(leases[0].expiresAt.getTime() - Date.now() > 20000);
        assert.equal(await Prospect.countDocuments({ userId: user._id }), 20);
        // 20 saved from chunk 1 + 20 reserved for in-flight chunk 2 = 40
        assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.savedProspects, 40);
      }
      return realBulkSave(args);
    };

    const list45 = Array.from({ length: 45 }, (_, idx) => ({
      prospectDomain: `chunked-prospect-${idx + 1}.com`,
      prospectUrl: `https://chunked-prospect-${idx + 1}.com`
    }));

    const res = createMockRes();
    await bulkSaveProspects(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { prospectsList: list45 }
      },
      res,
      (err) => {
        throw err;
      }
    );

    assert.equal(res.getStatus(), 200);
    assert.equal(chunkCalls, 3, '45 items split into chunks of 20 + 20 + 5');
    assert.equal(res.getBody().savedCount, 45);
    assert.equal(await Prospect.countDocuments({ userId: user._id }), 45);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.savedProspects, 45);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);
  });

  it('13. preserves committed chunks & partial chunk items on failure and charges 0 extra on retry', async () => {
    const { user } = await createUser('starter'); // limit 250
    const site = await createSite(user._id, 'bulk-partial');

    // Simulate failure midway through chunk 2 after 22 total prospects were saved (20 in chunk 1 + 2 in chunk 2)
    let createdSoFar = 0;
    Prospect.create = async (doc) => {
      createdSoFar += 1;
      if (createdSoFar === 23) {
        throw new Error('Unhandled chunk 2 outage');
      }
      return orig.prospectCreate(doc);
    };
    prospectService.bulkSave = async ({ userId, websiteId, prospectsList }) => {
      let savedCount = 0;
      const prospects = [];
      const createdIds = [];
      for (const item of prospectsList) {
        const { prospect, isNew } = await prospectService.saveProspect({
          userId,
          websiteId,
          prospectData: item
        });
        if (isNew) {
          savedCount++;
          createdIds.push(prospect.id);
        }
        prospects.push(prospect);
      }
      return { success: true, totalProcessed: prospectsList.length, savedCount, existingCount: 0, createdIds, prospects };
    };

    const list45 = Array.from({ length: 45 }, (_, idx) => ({
      prospectDomain: `retry-p-${idx + 1}.com`,
      prospectUrl: `https://retry-p-${idx + 1}.com`
    }));

    await assert.rejects(
      () =>
        bulkSaveProspects(
          {
            user: { _id: user._id },
            params: { websiteId: site._id.toString() },
            body: { prospectsList: list45 }
          },
          createMockRes(),
          (err) => {
            throw err;
          }
        ),
      /Unhandled chunk 2 outage/
    );

    // 22 prospects exist in DB (20 from chunk 1 + 2 saved before failure in chunk 2); counter MUST be 22 (not 0 or 40!)
    assert.equal(await Prospect.countDocuments({ userId: user._id }), 22);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.savedProspects, 22);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);

    // Retry the exact same 45-item request -> 22 existing cost 0 extra, remaining 23 saved cleanly -> total 45!
    Prospect.create = orig.prospectCreate;
    prospectService.bulkSave = orig.prospectBulkSave;

    const retryRes = createMockRes();
    await bulkSaveProspects(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { prospectsList: list45 }
      },
      retryRes,
      (err) => {
        throw err;
      }
    );

    assert.equal(retryRes.getStatus(), 200);
    assert.equal(retryRes.getBody().savedCount, 23);
    assert.equal(retryRes.getBody().existingCount, 22);
    assert.equal(await Prospect.countDocuments({ userId: user._id }), 45);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.savedProspects, 45);
  });

  // ===========================================================================
  // Scenario 7: Pending Reservation Expires Before Activation
  // ===========================================================================
  it('7. rolls back counter increment when pending lease expires before activation without leaving phantom usage', async () => {
    const { user } = await createUser('free'); // limit 1

    // Force attempt 1's _activateLease to see expired pending (returns false), then restore for attempt 2
    let firstActivation = true;
    usageService._activateLease = async (leaseId, opts) => {
      if (firstActivation) {
        firstActivation = false;
        // Simulate pending lease having expired & been deleted by reconcile before activation ran
        await CumulativeReservation.deleteOne({ _id: leaseId });
        return orig.activateLease.call(usageService, leaseId, opts);
      }
      return orig.activateLease.call(usageService, leaseId, opts);
    };

    const slot = await usageService.acquireCumulativeSlot(user._id, 'websites', 1);
    assert.equal(slot.allowed, true);
    // Counter must be 1 (NOT 2!), backed by exactly 1 active lease
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 1);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id, status: 'active' }), 1);

    await usageService.releaseCumulativeSlot(user._id, 'websites', 1, { reservationId: slot.reservationId });

    // Now test exhausted retries when activation fails every attempt -> throws 409 & counter stays 0!
    usageService._activateLease = async () => false;
    await assert.rejects(
      () => usageService.acquireCumulativeSlot(user._id, 'websites', 1),
      (err) => err.code === 'QUOTA_RESERVATION_EXPIRED' && err.status === 409
    );
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 0);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);
  });

  // ===========================================================================
  // Scenario 8: Commit Fails After Resource Persistence
  // ===========================================================================
  it('8. preserves persisted entity and quota counter when commitCumulativeSlot fails after save', async () => {
    const { user } = await createUser('free');
    const site = await createSite(user._id, 'commit-fail');

    usageService.commitCumulativeSlot = async () => {
      throw new Error('Simulated commitCumulativeSlot transient failure');
    };

    // Campaign creation succeeds (201) despite commitCumulativeSlot throwing; counter stays 1 matching DB!
    const campRes = createMockRes();
    await createCampaign(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { name: 'Commit Fail Camp', campaignType: 'Guest Posting' }
      },
      campRes,
      (err) => {
        throw err;
      }
    );

    assert.equal(campRes.getStatus(), 201);
    assert.equal(await Campaign.countDocuments({ userId: user._id }), 1);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.campaigns, 1);

    // Subsequent reconcileCumulativeCounter (even after lease expires) keeps counter = 1 (because dbCount === 1)
    await CumulativeReservation.updateMany(
      { userId: user._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );
    const rec = await usageService.reconcileCumulativeCounter(user._id, 'campaigns');
    assert.equal(rec.currentUsed, 1);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.campaigns, 1);
  });

  // ===========================================================================
  // Scenario 9: Concurrent Release Attempts on the Same Reservation
  // ===========================================================================
  it('9. makes releaseCumulativeSlot idempotent under concurrent calls with the same reservationId', async () => {
    const { user } = await createUser('starter'); // limit 3 campaigns
    const site = await createSite(user._id, 'conc-release');

    // Create 1 real campaign first -> counter = 1
    await Campaign.create({ userId: user._id, websiteId: site._id, name: 'Keep', campaignType: 'Guest Posting' });
    await usageService.reconcileCumulativeCounter(user._id, 'campaigns');

    // Acquire 1 additional reservation -> counter = 2
    const slot = await usageService.acquireCumulativeSlot(user._id, 'campaigns', 1);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.campaigns, 2);

    // Fire 4 concurrent release calls for the SAME reservationId -> counter must drop by ONLY 1 (2 -> 1)!
    const releases = await Promise.all([
      usageService.releaseCumulativeSlot(user._id, 'campaigns', 1, { reservationId: slot.reservationId }),
      usageService.releaseCumulativeSlot(user._id, 'campaigns', 1, { reservationId: slot.reservationId }),
      usageService.releaseCumulativeSlot(user._id, 'campaigns', 1, { reservationId: slot.reservationId }),
      usageService.releaseCumulativeSlot(user._id, 'campaigns', 1, { reservationId: slot.reservationId })
    ]);

    const releasedTotal = releases.reduce((acc, r) => acc + (r.released || 0), 0);
    assert.equal(releasedTotal, 1);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.campaigns, 1);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);
  });

  // ===========================================================================
  // Scenario 10: Two Backend Instances Performing Reservation & Reconciliation Concurrently
  // ===========================================================================
  it('10. maintains exact quota and counters when two separate OS processes reconcile & reserve concurrently', async () => {
    const { user } = await createUser('starter'); // limit 3 websites

    // Inject stale drift (+2) with an expired lease, while 0 real websites exist
    await Subscription.updateOne(
      { userId: user._id },
      { $set: { 'cumulativeUsage.websites': 2, 'cumulativeVersion.websites': 4 } }
    );
    await CumulativeReservation.create({
      userId: user._id,
      resourceKey: 'websites',
      amount: 2,
      status: 'active',
      expiresAt: new Date(Date.now() - 5000)
    });

    const [workerA, workerB] = await Promise.all([
      runConcurrentReconcileWorker(mongoUri, user._id, 3),
      runConcurrentReconcileWorker(mongoUri, user._id, 3)
    ]);

    const allCreates = [...workerA.creates, ...workerB.creates];
    const successes = allCreates.filter((r) => r.status === 201);
    assert.equal(successes.length, 3, 'All 3 allowed Starter slots acquired after concurrent drift recovery');
    assert.equal(await Website.countDocuments({ userId: user._id }), 3);
    assert.equal((await Subscription.findOne({ userId: user._id })).cumulativeUsage.websites, 3);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);
  });

  // ===========================================================================
  // Scenarios 11 & 12: Website Deletion Races with Campaign & Prospect Creation
  // ===========================================================================
  it('11-12. prevents orphaned Campaigns or Prospects and preserves exact quotas when deleteWebsite races with createCampaign and saveProspect', async () => {
    // 11. deleteWebsite vs concurrent createCampaign
    const { user: u1 } = await createUser('starter');
    const site1 = await createSite(u1._id, 'race-camp');
    await usageService.reconcileCumulativeCounter(u1._id, 'websites');

    // Race Campaign creations alongside deleteWebsite
    const delRes1 = createMockRes();
    const campRace = await Promise.allSettled([
      deleteWebsite({ user: { _id: u1._id }, params: { id: site1._id.toString() } }, delRes1),
      ...[1, 2, 3].map((n) => {
        const res = createMockRes();
        return createCampaign(
          {
            user: { _id: u1._id },
            params: { websiteId: site1._id.toString() },
            body: { name: `Orphan Candidate ${n}`, campaignType: 'Guest Posting' }
          },
          res,
          (err) => {
            throw err;
          }
        ).then(() => res);
      })
    ]);

    assert.equal(delRes1.getStatus(), 200);
    assert.equal(await Website.countDocuments({ _id: site1._id }), 0);
    assert.equal(await Campaign.countDocuments({ userId: u1._id }), 0, 'Zero orphaned campaigns allowed');
    const sub1 = await Subscription.findOne({ userId: u1._id });
    assert.equal(sub1.cumulativeUsage.websites, 0);
    assert.equal(sub1.cumulativeUsage.campaigns, 0);
    assert.equal(await CumulativeReservation.countDocuments({ userId: u1._id }), 0);
    assert.ok(campRace.every((r) => r.status === 'fulfilled'));

    // 12. deleteWebsite vs concurrent saveProspect & bulkSaveProspects
    const { user: u2 } = await createUser('starter');
    const site2 = await createSite(u2._id, 'race-prosp');
    await usageService.reconcileCumulativeCounter(u2._id, 'websites');

    const delRes2 = createMockRes();
    await Promise.all([
      deleteWebsite({ user: { _id: u2._id }, params: { id: site2._id.toString() } }, delRes2),
      saveProspect(
        {
          user: { _id: u2._id },
          params: { websiteId: site2._id.toString() },
          body: { prospectDomain: 'orphan-single.com' }
        },
        createMockRes(),
        (err) => {
          throw err;
        }
      ),
      bulkSaveProspects(
        {
          user: { _id: u2._id },
          params: { websiteId: site2._id.toString() },
          body: {
            prospectsList: [
              { prospectDomain: 'orphan-bulk-1.com' },
              { prospectDomain: 'orphan-bulk-2.com' }
            ]
          }
        },
        createMockRes(),
        (err) => {
          throw err;
        }
      )
    ]);

    assert.equal(delRes2.getStatus(), 200);
    assert.equal(await Website.countDocuments({ _id: site2._id }), 0);
    assert.equal(await Prospect.countDocuments({ userId: u2._id }), 0, 'Zero orphaned prospects allowed');
    const sub2 = await Subscription.findOne({ userId: u2._id });
    assert.equal(sub2.cumulativeUsage.websites, 0);
    assert.equal(sub2.cumulativeUsage.savedProspects, 0);
    assert.equal(await CumulativeReservation.countDocuments({ userId: u2._id }), 0);
  });

  it('14. returns clean 404 responses without leaking quota or orphans when deleteWebsite finishes before write requests', async () => {
    const { user } = await createUser('starter');
    const site = await createSite(user._id, 'pre-deleted-race');
    await usageService.reconcileCumulativeCounter(user._id, 'websites');

    const delRes = createMockRes();
    await deleteWebsite({ user: { _id: user._id }, params: { id: site._id.toString() } }, delRes);
    assert.equal(delRes.getStatus(), 200);

    const campRes = createMockRes();
    await createCampaign(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { name: 'After Delete', campaignType: 'Guest Posting' }
      },
      campRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(campRes.getStatus(), 404);

    const singleRes = createMockRes();
    await saveProspect(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { prospectDomain: 'after-delete.com' }
      },
      singleRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(singleRes.getStatus(), 404);

    const bulkRes = createMockRes();
    await bulkSaveProspects(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString() },
        body: { prospectsList: [{ prospectDomain: 'bulk-after-delete.com' }] }
      },
      bulkRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(bulkRes.getStatus(), 404);

    assert.equal(await Campaign.countDocuments({ userId: user._id }), 0);
    assert.equal(await Prospect.countDocuments({ userId: user._id }), 0);
    assert.equal(await CumulativeReservation.countDocuments({ userId: user._id }), 0);
    const sub = await Subscription.findOne({ userId: user._id });
    assert.equal(sub.cumulativeUsage.websites, 0);
    assert.equal(sub.cumulativeUsage.campaigns ?? 0, 0);
    assert.equal(sub.cumulativeUsage.savedProspects ?? 0, 0);
  });
});
