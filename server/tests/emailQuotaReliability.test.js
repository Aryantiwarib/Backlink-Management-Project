import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import ConnectedEmailAccount from '../models/ConnectedEmailAccount.js';
import OutreachEmail from '../models/OutreachEmail.js';
import EmailSendBatch from '../models/EmailSendBatch.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';

import { usageService } from '../services/usageService.js';
import { gmailService } from '../services/email/gmailService.js';
import { emailQueueService } from '../services/email/emailQueueService.js';
import { retrySingleEmail } from '../services/bulkEmailService.js';
import { sendBulk, retrySingle } from '../controllers/bulkEmailController.js';
import { sendOutreach } from '../controllers/outreachController.js';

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

describe('LINKORA — Batch 3: Email Quota Reliability & Send Safety (MongoMemoryServer)', () => {
  let mongoServer;
  let seq = 0;

  const orig = {
    gmailSendEmail: gmailService.sendEmail.bind(gmailService),
    outreachSave: OutreachEmail.prototype.save,
    outreachFindOneAndUpdate: OutreachEmail.findOneAndUpdate.bind(OutreachEmail),
    outreachUpdateOne: OutreachEmail.updateOne.bind(OutreachEmail),
    releaseUsage: usageService.releaseUsage.bind(usageService)
  };

  async function setupAccountFixtures(plan = 'starter') {
    seq += 1;
    const user = await User.create({
      name: `Batch3 User ${seq}`,
      email: `batch3-${seq}-${Date.now()}@linkora.test`,
      authProvider: 'local',
      passwordHash: 'hashed'
    });
    await Subscription.create({
      userId: user._id,
      plan,
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });
    const site = await Website.create({
      userId: user._id,
      name: `Site ${seq}`,
      domain: `b3site-${seq}.io`,
      url: `https://b3site-${seq}.io`,
      verificationStatus: 'verified',
      verificationToken: `tok-${seq}`,
      isActive: true
    });
    const campaign = await Campaign.create({
      userId: user._id,
      websiteId: site._id,
      name: `Campaign ${seq}`,
      campaignType: 'Guest Posting',
      status: 'active'
    });
    const account = await ConnectedEmailAccount.create({
      userId: user._id,
      websiteId: site._id,
      provider: 'gmail',
      email: `sender-${seq}@linkora.test`,
      accessToken: 'enc-access',
      refreshToken: 'enc-refresh',
      status: 'connected'
    });
    return { user, site, campaign, account };
  }

  async function createProspect(userId, websiteId, domainPrefix, contactEmail) {
    seq += 1;
    const domain = `${domainPrefix}-${seq}.com`;
    return Prospect.create({
      userId,
      websiteId,
      prospectDomain: domain,
      prospectUrl: `https://${domain}`,
      companyName: `Company ${seq}`,
      contactName: `Editor ${seq}`,
      contactEmail: contactEmail === undefined ? `editor@${domain}` : contactEmail
    });
  }

  async function getBulkUsed(userId) {
    const summary = await usageService.getUsageSummary(userId);
    return summary.usage.bulkEmailRecipients.used;
  }

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Promise.all([
      User.init(),
      Website.init(),
      Campaign.init(),
      Prospect.init(),
      ConnectedEmailAccount.init(),
      OutreachEmail.init(),
      EmailSendBatch.init(),
      Subscription.init(),
      UserUsage.init()
    ]);
    emailQueueService.stopped = true;
    emailQueueService.sendDelayMs = 60000;
  });

  after(async () => {
    emailQueueService.stopScheduler();
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(() => {
    gmailService.sendEmail = orig.gmailSendEmail;
    OutreachEmail.prototype.save = orig.outreachSave;
    OutreachEmail.findOneAndUpdate = orig.outreachFindOneAndUpdate;
    OutreachEmail.updateOne = orig.outreachUpdateOne;
    usageService.releaseUsage = orig.releaseUsage;
    emailQueueService.stopped = true;
    emailQueueService.isProcessing = false;
    if (emailQueueService.throttleTimer) {
      clearTimeout(emailQueueService.throttleTimer);
      emailQueueService.throttleTimer = null;
    }
  });

  it('1. consumes quota permanently on successful bulk and queue deliveries (quotaStatus=consumed)', async () => {
    const { user, site, campaign } = await setupAccountFixtures('free'); // 10 limit
    const p1 = await createProspect(user._id, site._id, 'ok1');
    const p2 = await createProspect(user._id, site._id, 'ok2');

    gmailService.sendEmail = async ({ to }) => ({
      success: true,
      messageId: `msg-${to}`,
      threadId: `thr-${to}`
    });

    const bulkRes = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Hi {{website_domain}}',
          bodyTemplate: 'Hello {{recipient_name}}',
          prospects: [p1.toObject(), p2.toObject()]
        }
      },
      bulkRes,
      (err) => {
        throw err;
      }
    );

    assert.equal(bulkRes.getStatus(), 200);
    assert.equal(bulkRes.getBody().sentCount, 2);
    assert.equal(await getBulkUsed(user._id), 2);

    const docs = await OutreachEmail.find({ userId: user._id });
    assert.equal(docs.length, 2);
    assert.ok(docs.every((d) => d.status === 'sent' && d.quotaStatus === 'consumed'));
  });

  it('2. refunds quota exactly once on definitive send failure (sync & queue)', async () => {
    const { user, site, campaign } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'def-fail');

    gmailService.sendEmail = async () => {
      const err = new Error('Mailbox rejected recipient');
      err.status = 400;
      throw err;
    };

    const res = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Hello',
          bodyTemplate: 'Body',
          prospects: [p1.toObject()]
        }
      },
      res,
      (err) => {
        throw err;
      }
    );

    assert.equal(res.getStatus(), 200);
    assert.equal(res.getBody().sentCount, 0);
    assert.equal(res.getBody().failedCount, 1);
    assert.equal(await getBulkUsed(user._id), 0);

    const doc = await OutreachEmail.findOne({ userId: user._id });
    assert.equal(doc.status, 'failed');
    assert.equal(doc.quotaStatus, 'refunded');
    assert.ok(doc.quotaRefundedAt);
  });

  it('3. duplicate refundReservedQuotaOnce calls are strictly no-op and never double-refund', async () => {
    const { user, site, campaign, account } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'dup-ref');
    const p2 = await createProspect(user._id, site._id, 'keep-slot');

    await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 2);
    assert.equal(await getBulkUsed(user._id), 2);

    const failedEmail = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: p1._id,
      connectedAccountId: account._id,
      recipientEmail: p1.contactEmail,
      senderEmail: account.email,
      subject: 'Subj',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'failed',
      quotaStatus: 'reserved'
    });
    await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: p2._id,
      connectedAccountId: account._id,
      recipientEmail: p2.contactEmail,
      senderEmail: account.email,
      subject: 'Subj 2',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'sent',
      sentAt: new Date(),
      gmailMessageId: 'msg-keep',
      quotaStatus: 'consumed'
    });

    const first = await emailQueueService.refundReservedQuotaOnce(failedEmail);
    const second = await emailQueueService.refundReservedQuotaOnce(failedEmail);
    const third = await emailQueueService.refundReservedQuotaOnce(failedEmail);

    assert.equal(first, true);
    assert.equal(second, false);
    assert.equal(third, false);
    assert.equal(await getBulkUsed(user._id), 1, 'Only 1 unit refunded; kept slot intact');
  });

  it('4. concurrent refundReservedQuotaOnce calls decrement UserUsage at most once', async () => {
    const { user, site, campaign, account } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'conc-ref');

    await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 3); // hold 3 so counter won't clamp at 0
    const failedDoc = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: p1._id,
      connectedAccountId: account._id,
      recipientEmail: p1.contactEmail,
      senderEmail: account.email,
      subject: 'Concurrent refund',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'failed',
      quotaStatus: 'reserved'
    });

    const outcomes = await Promise.all([
      emailQueueService.refundReservedQuotaOnce(failedDoc),
      emailQueueService.refundReservedQuotaOnce(failedDoc),
      emailQueueService.refundReservedQuotaOnce(failedDoc),
      emailQueueService.refundReservedQuotaOnce(failedDoc),
      emailQueueService.refundReservedQuotaOnce(failedDoc)
    ]);

    assert.equal(outcomes.filter(Boolean).length, 1);
    assert.equal(await getBulkUsed(user._id), 2, 'Decremented 3 -> 2 exactly once');
    const reloaded = await OutreachEmail.findById(failedDoc._id);
    assert.equal(reloaded.quotaStatus, 'refunded');
  });

  it('5. partial bulk success bills strictly for sent recipients and releases failed slots', async () => {
    const { user, site, campaign } = await setupAccountFixtures('starter');
    const p1 = await createProspect(user._id, site._id, 'part-1', 'ok1@example.com');
    const p2 = await createProspect(user._id, site._id, 'part-2', 'bad2@example.com');
    const p3 = await createProspect(user._id, site._id, 'part-3', 'ok3@example.com');
    const p4 = await createProspect(user._id, site._id, 'part-4', 'bad4@example.com');

    gmailService.sendEmail = async ({ to }) => {
      if (to.startsWith('bad')) {
        const err = new Error(`Permanent rejection for ${to}`);
        err.status = 400;
        throw err;
      }
      return { success: true, messageId: `msg-${to}` };
    };

    const res = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Outreach',
          bodyTemplate: 'Hi',
          prospects: [p1.toObject(), p2.toObject(), p3.toObject(), p4.toObject()]
        }
      },
      res,
      (err) => {
        throw err;
      }
    );

    assert.equal(res.getStatus(), 200);
    assert.equal(res.getBody().sentCount, 2);
    assert.equal(res.getBody().failedCount, 2);
    assert.equal(await getBulkUsed(user._id), 2);

    const sentDocs = await OutreachEmail.find({ userId: user._id, status: 'sent' });
    const failedDocs = await OutreachEmail.find({ userId: user._id, status: 'failed' });
    assert.equal(sentDocs.length, 2);
    assert.equal(failedDocs.length, 2);
    assert.ok(sentDocs.every((d) => d.quotaStatus === 'consumed'));
    assert.ok(failedDocs.every((d) => d.quotaStatus === 'refunded'));
  });

  it('6. partial bulk failure mixed with invalid email and queue partial persistence retains exact quota', async () => {
    const { user, site, campaign } = await setupAccountFixtures('starter');
    const valid1 = await createProspect(user._id, site._id, 'mix1', 'mix1@example.com');
    const valid2 = await createProspect(user._id, site._id, 'mix2', 'mix2@example.com');
    const invalidNoEmail = await createProspect(user._id, site._id, 'mix-invalid', '');
    const ambig = await createProspect(user._id, site._id, 'mix-ambig', 'ambig@example.com');

    gmailService.sendEmail = async ({ to }) => {
      if (to.startsWith('mix2')) {
        const err = new Error('Hard reject');
        err.status = 400;
        throw err;
      }
      if (to.startsWith('ambig')) {
        const err = new Error('Socket timeout after request dispatch');
        err.code = 'ETIMEDOUT';
        throw err;
      }
      return { success: true, messageId: `msg-${to}` };
    };

    const res = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Test',
          bodyTemplate: 'Body',
          prospects: [
            valid1.toObject(),
            valid2.toObject(),
            invalidNoEmail.toObject(),
            ambig.toObject()
          ]
        }
      },
      res,
      (err) => {
        throw err;
      }
    );

    assert.equal(res.getStatus(), 200);
    assert.equal(res.getBody().sentCount, 1);
    assert.equal(res.getBody().failedCount, 2); // mix2 + invalidNoEmail
    assert.equal(res.getBody().ambiguousCount, 1);
    // 1 sent (consumed) + 1 ambiguous (reserved, NOT refunded) = 2 retained; 2 failed released!
    assert.equal(await getBulkUsed(user._id), 2);
  });

  it('7. retains quota for already-delivered emails and releases only failed+unsent slots when DB persistence fails halfway through sendBulk and sendOutreach', async () => {
    const { user, site, campaign } = await setupAccountFixtures('starter'); // limit 500
    const prospects = [];
    for (let i = 0; i < 6; i++) {
      // eslint-disable-next-line no-await-in-loop
      prospects.push((await createProspect(user._id, site._id, `midfail-${i}`, `mid-${i}@ex.com`)).toObject());
    }

    // Items 0, 1 send & commit cleanly; item 2 fails definitively & saves; item 3 throws DB persistence failure BEFORE Gmail!
    gmailService.sendEmail = async ({ to }) => {
      if (to.startsWith('mid-2')) {
        const err = new Error('Recipient rejected');
        err.status = 400;
        throw err;
      }
      return { success: true, messageId: `msg-${to}` };
    };

    let saveCalls = 0;
    OutreachEmail.prototype.save = async function () {
      saveCalls += 1;
      if (this.recipientEmail === 'mid-3@ex.com') {
        throw new Error('Injected MongoDB persistence crash on item 4');
      }
      return orig.outreachSave.call(this);
    };

    let caughtErr = null;
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Batch crash test',
          bodyTemplate: 'Body',
          prospects
        }
      },
      createMockRes(),
      (err) => {
        caughtErr = err;
      }
    );

    assert.ok(caughtErr && caughtErr.message.includes('Injected MongoDB persistence crash'));
    assert.ok(saveCalls >= 4);
    // 6 reserved: 2 sent (kept!) + 1 failed (released) + 3 unsent (released) => 2 remaining!
    assert.equal(await getBulkUsed(user._id), 2);
    const failedDoc = await OutreachEmail.findOne({ userId: user._id, recipientEmail: 'mid-2@ex.com' });
    assert.equal(failedDoc.status, 'failed');
    assert.equal(failedDoc.quotaStatus, 'refunded', 'Failed item in reconciled partial batch should not double-refund on later retry');

    // Also verify sendOutreach queue partial failure: 1 saved queue item keeps 1 slot, 2 unsent released
    OutreachEmail.prototype.save = async function () {
      if (this.recipientEmail === 'q-1@ex.com') {
        throw new Error('Queue DB crash on item 2');
      }
      return orig.outreachSave.call(this);
    };
    const qp0 = await createProspect(user._id, site._id, 'q0', 'q-0@ex.com');
    const qp1 = await createProspect(user._id, site._id, 'q1', 'q-1@ex.com');
    const qp2 = await createProspect(user._id, site._id, 'q2', 'q-2@ex.com');

    let qErr = null;
    await sendOutreach(
      {
        user: { _id: user._id },
        params: { websiteId: site._id.toString(), campaignId: campaign._id.toString() },
        body: {
          subjectTemplate: 'Q',
          bodyTemplate: 'B',
          prospectSelections: [
            { prospectId: qp0._id, recipientEmail: qp0.contactEmail },
            { prospectId: qp1._id, recipientEmail: qp1.contactEmail },
            { prospectId: qp2._id, recipientEmail: qp2.contactEmail }
          ]
        }
      },
      createMockRes(),
      (err) => {
        qErr = err;
      }
    );

    assert.ok(qErr && qErr.message.includes('Queue DB crash'));
    // Previously used = 2; queued 1 before crash -> total used = 3 (NOT 2!)
    assert.equal(await getBulkUsed(user._id), 3);
  });

  it('8. prevents duplicate sends and charges at most once under concurrent retrySingle and retrySingleEmail races', async () => {
    const { user, site, campaign, account } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'conc-retry');

    const failedEmail = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: p1._id,
      connectedAccountId: account._id,
      recipientEmail: p1.contactEmail,
      senderEmail: account.email,
      subject: 'Retry race',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'failed',
      quotaStatus: 'refunded',
      quotaRefundedAt: new Date()
    });

    let gmailCalls = 0;
    gmailService.sendEmail = async () => {
      gmailCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { success: true, messageId: `msg-conc-${gmailCalls}`, threadId: 'thr-conc' };
    };

    const responses = await Promise.all(
      [1, 2, 3, 4].map(() => {
        const res = createMockRes();
        return retrySingle(
          {
            user: { _id: user._id },
            body: { emailId: failedEmail._id.toString() }
          },
          res,
          (err) => {
            throw err;
          }
        ).then(() => res);
      })
    );

    assert.equal(gmailCalls, 1, 'Gmail sendEmail must run at most once concurrently');
    const winners = responses.filter((r) => r.getStatus() === 200 && r.getBody()?.success === true);
    const rejected = responses.filter((r) => r.getStatus() === 409 || r.getStatus() === 400);
    assert.equal(winners.length, 1);
    assert.equal(rejected.length, 3);
    assert.equal(await getBulkUsed(user._id), 1);

    // Direct service-level race via retrySingleEmail must also serialize atomically
    const failedEmail2 = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: p1._id,
      connectedAccountId: account._id,
      recipientEmail: 'direct-race@example.com',
      senderEmail: account.email,
      subject: 'Direct retry race',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'failed',
      quotaStatus: 'reserved'
    });

    let directCalls = 0;
    gmailService.sendEmail = async () => {
      directCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return { success: true, messageId: 'msg-direct-win' };
    };

    const directResults = await Promise.allSettled([
      retrySingleEmail({ userId: user._id, emailId: failedEmail2._id.toString() }),
      retrySingleEmail({ userId: user._id, emailId: failedEmail2._id.toString() }),
      retrySingleEmail({ userId: user._id, emailId: failedEmail2._id.toString() })
    ]);

    assert.equal(directCalls, 1);
    assert.equal(directResults.filter((r) => r.status === 'fulfilled' && r.value.success).length, 1);
    assert.equal(directResults.filter((r) => r.status === 'rejected').length, 2);
  });

  it('9. retries respect pre-existing quota allocation (reserved vs refunded vs sent)', async () => {
    const { user, site, campaign, account } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'acct-retry');

    await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 1);
    const reservedFailed = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: p1._id,
      connectedAccountId: account._id,
      recipientEmail: 'reserved@example.com',
      senderEmail: account.email,
      subject: 'Reserved fail',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'failed',
      quotaStatus: 'reserved'
    });

    gmailService.sendEmail = async () => ({ success: true, messageId: 'msg-res-ok' });

    const res1 = createMockRes();
    await retrySingle(
      { user: { _id: user._id }, body: { emailId: reservedFailed._id.toString() } },
      res1,
      (err) => {
        throw err;
      }
    );
    assert.equal(res1.getStatus(), 200);
    assert.equal(res1.getBody().success, true);
    assert.equal(await getBulkUsed(user._id), 1, 'Did NOT double-reserve when slot was already reserved');

    // Subsequent retry on delivered row rejected with 400 and 0 extra charges
    const res2 = createMockRes();
    await retrySingle(
      { user: { _id: user._id }, body: { emailId: reservedFailed._id.toString() } },
      res2,
      (err) => {
        throw err;
      }
    );
    assert.equal(res2.getStatus(), 400);
    assert.equal(await getBulkUsed(user._id), 1);
  });

  it('10. Gmail delivery success followed by MongoDB update failure never marks failed, never refunds quota, and never resends', async () => {
    const { user, site, campaign } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'post-db-fail');

    gmailService.sendEmail = async () => ({
      success: true,
      messageId: 'msg-gmail-delivered-999',
      threadId: 'thr-999'
    });

    // Inject full post-send DB failure across ALL write paths after initial processing save
    let blockedPostSendWrites = 0;
    OutreachEmail.findOneAndUpdate = async (filter, update, opts) => {
      if (update?.$set?.status === 'sent') {
        blockedPostSendWrites += 1;
        throw new Error('MongoDB primary step-down during post-send confirm');
      }
      return orig.outreachFindOneAndUpdate(filter, update, opts);
    };
    OutreachEmail.prototype.save = async function () {
      if (this.status === 'sent') {
        blockedPostSendWrites += 1;
        throw new Error('MongoDB save outage after Gmail delivery');
      }
      return orig.outreachSave.call(this);
    };
    OutreachEmail.updateOne = async (filter, update, opts) => {
      if (update?.$set?.status === 'sent') {
        blockedPostSendWrites += 1;
        throw new Error('MongoDB updateOne outage after Gmail delivery');
      }
      return orig.outreachUpdateOne(filter, update, opts);
    };

    const res = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Important',
          bodyTemplate: 'Body',
          prospects: [p1.toObject()]
        }
      },
      res,
      (err) => {
        throw err;
      }
    );

    assert.ok(blockedPostSendWrites >= 1, 'Post-send DB failure was actually exercised');
    assert.equal(res.getStatus(), 200);
    assert.equal(res.getBody().sentCount, 1);
    assert.equal(res.getBody().failedCount, 0);
    assert.ok(res.getBody().results[0].dbPersistenceWarning);

    // CRITICAL: Quota MUST still be consumed (1 used, 0 refunded)!
    assert.equal(await getBulkUsed(user._id), 1);

    // Record in DB must NEVER be marked failed or refunded; when its processing lease expires,
    // recovery moves it to `ambiguous` so it cannot be blindly auto-resent!
    const inDb = await OutreachEmail.findOne({ userId: user._id });
    assert.notEqual(inDb.status, 'failed');
    assert.notEqual(inDb.quotaStatus, 'refunded');
  });

  it('11. Gmail ambiguous outcome (ETIMEDOUT / ECONNRESET / 504 / indeterminate response) marks ambiguous, keeps reservation, and blocks retry', async () => {
    const { user, site, campaign } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'ambig-timeout', 't1@example.com');
    const p2 = await createProspect(user._id, site._id, 'ambig-empty', 't2@example.com');

    gmailService.sendEmail = async ({ to }) => {
      if (to.startsWith('t1')) {
        const err = new Error('Connection reset while reading response');
        err.code = 'ECONNRESET';
        throw err;
      }
      // Indeterminate success-like object without messageId or success flag
      return { messageId: null, ambiguous: true };
    };

    const bulkRes = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Ambiguous test',
          bodyTemplate: 'Body',
          prospects: [p1.toObject(), p2.toObject()]
        }
      },
      bulkRes,
      (err) => {
        throw err;
      }
    );

    assert.equal(bulkRes.getStatus(), 200);
    assert.equal(bulkRes.getBody().ambiguousCount, 2);
    assert.equal(await getBulkUsed(user._id), 2, 'Ambiguous emails keep quota reserved');

    const docs = await OutreachEmail.find({ userId: user._id });
    assert.equal(docs.length, 2);
    assert.ok(docs.every((d) => d.status === 'ambiguous' && d.quotaStatus === 'reserved'));

    // Standard retry MUST be blocked with 409 AMBIGUOUS_DELIVERY_STATE & 0 Gmail calls
    let resendCalled = false;
    gmailService.sendEmail = async () => {
      resendCalled = true;
      return { success: true, messageId: 'should-not-run' };
    };

    const retryRes = createMockRes();
    await retrySingle(
      { user: { _id: user._id }, body: { emailId: docs[0]._id.toString() } },
      retryRes,
      (err) => {
        throw err;
      }
    );

    assert.equal(retryRes.getStatus(), 409);
    assert.equal(retryRes.getBody().code, 'AMBIGUOUS_DELIVERY_STATE');
    assert.equal(resendCalled, false);
    assert.equal(await getBulkUsed(user._id), 2);
  });

  it('12. recovers stale crashed processing records safely and resumes crashed mid-refund leases without double release', async () => {
    const { user, site, campaign, account } = await setupAccountFixtures('free');
    const pCrashUnconfirmed = await createProspect(user._id, site._id, 'crash-unconf');
    const pCrashConfirmed = await createProspect(user._id, site._id, 'crash-conf');
    const pCrashRefunding = await createProspect(user._id, site._id, 'crash-ref');

    await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 3); // 3 slots held

    const expiredAt = new Date(Date.now() - 120 * 1000);

    // Worker 1 crashed during Gmail send (stale processing, no gmailMessageId)
    const crashedUnconfirmed = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: pCrashUnconfirmed._id,
      connectedAccountId: account._id,
      recipientEmail: pCrashUnconfirmed.contactEmail,
      senderEmail: account.email,
      subject: 'Crash 1',
      bodyHtml: '<p>1</p>',
      bodyText: '1',
      status: 'processing',
      processingToken: 'dead-worker-1',
      processingStartedAt: expiredAt,
      processingExpiresAt: expiredAt,
      quotaStatus: 'reserved',
      activeLockKey: 'lock-1'
    });

    // Worker 2 crashed right after saving gmailMessageId in memory/partial update
    const crashedConfirmed = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: pCrashConfirmed._id,
      connectedAccountId: account._id,
      recipientEmail: pCrashConfirmed.contactEmail,
      senderEmail: account.email,
      subject: 'Crash 2',
      bodyHtml: '<p>2</p>',
      bodyText: '2',
      status: 'processing',
      gmailMessageId: 'msg-already-delivered',
      gmailDeliveredAt: expiredAt,
      processingToken: 'dead-worker-2',
      processingStartedAt: expiredAt,
      processingExpiresAt: expiredAt,
      quotaStatus: 'reserved',
      activeLockKey: 'lock-2'
    });

    // Worker 3 crashed AFTER calling releaseUsage (UserUsage already decremented once!), BEFORE finalizing 'refunded'!
    const crashedRefunding = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: pCrashRefunding._id,
      connectedAccountId: account._id,
      recipientEmail: pCrashRefunding.contactEmail,
      senderEmail: account.email,
      subject: 'Crash 3',
      bodyHtml: '<p>3</p>',
      bodyText: '3',
      status: 'failed',
      quotaStatus: 'refunding',
      refundClaimedAt: expiredAt,
      refundToken: 'dead-refund-tok'
    });
    // Simulate Worker 3 had already decremented UserUsage via its releaseKey before dying!
    await usageService.releaseUsage(user._id, 'bulkEmailRecipients', 1, {
      releaseKey: `outreach_refund:${crashedRefunding._id.toString()}:dead-refund-tok`
    });
    assert.equal(await getBulkUsed(user._id), 2);

    // Run crash recovery sweep
    const rec = await emailQueueService.recoverStaleEmailStates();
    assert.equal(rec.markedAmbiguous, 1);
    assert.equal(rec.recoveredSent, 1);
    assert.equal(rec.recoveredRefunds, 1);

    // Unconfirmed crash -> ambiguous + reserved (never resent/refunded)
    const u1 = await OutreachEmail.findById(crashedUnconfirmed._id);
    assert.equal(u1.status, 'ambiguous');
    assert.equal(u1.quotaStatus, 'reserved');
    assert.equal(u1.activeLockKey, undefined);

    // Confirmed crash -> sent + consumed
    const u2 = await OutreachEmail.findById(crashedConfirmed._id);
    assert.equal(u2.status, 'sent');
    assert.equal(u2.quotaStatus, 'consumed');
    assert.equal(u2.activeLockKey, undefined);

    // Mid-refund crash -> finalized to refunded WITHOUT double-decrementing UserUsage (stays 2)!
    const u3 = await OutreachEmail.findById(crashedRefunding._id);
    assert.equal(u3.quotaStatus, 'refunded');
    assert.equal(await getBulkUsed(user._id), 2, 'Crashed mid-refund finalized without double release');
  });

  it('13. deduplicates duplicate recipients inside the same bulk request and bills once per unique recipient', async () => {
    const { user, site, campaign } = await setupAccountFixtures('free');
    const pA = await createProspect(user._id, site._id, 'dup-a', 'same@domain.com');
    const pB = await createProspect(user._id, site._id, 'uniq-b', 'other@domain.com');

    const dispatchedTo = [];
    gmailService.sendEmail = async ({ to }) => {
      dispatchedTo.push(to);
      return { success: true, messageId: `msg-${dispatchedTo.length}` };
    };

    const res = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Hello',
          bodyTemplate: 'Body',
          prospects: [
            pA.toObject(),
            { ...pA.toObject(), contactEmail: 'SAME@domain.com' }, // Duplicate recipient with case variation
            pB.toObject()
          ]
        }
      },
      res,
      (err) => {
        throw err;
      }
    );

    assert.equal(res.getStatus(), 200);
    assert.equal(res.getBody().sentCount, 2);
    assert.equal(res.getBody().duplicateCount, 1);
    assert.deepEqual(dispatchedTo, ['same@domain.com', 'other@domain.com']);
    assert.equal(await getBulkUsed(user._id), 2, '3 entries -> 2 unique recipients sent & billed');
  });

  it('14. prevents duplicate sends & double billing on duplicate bulk requests (idempotencyKey and concurrent race)', async () => {
    const { user, site, campaign } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'idem-1', 'idem@target.com');

    let gmailCalls = 0;
    gmailService.sendEmail = async () => {
      gmailCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { success: true, messageId: `msg-idem-${gmailCalls}` };
    };

    // Part A: Concurrent requests sharing the SAME idempotencyKey
    const [r1, r2] = await Promise.all([
      (async () => {
        const res = createMockRes();
        await sendBulk(
          {
            user: { _id: user._id },
            headers: { 'idempotency-key': 'batch-key-123' },
            body: {
              websiteId: site._id.toString(),
              campaignId: campaign._id.toString(),
              subjectTemplate: 'Idem',
              bodyTemplate: 'Body',
              prospects: [p1.toObject()]
            }
          },
          res,
          (err) => {
            throw err;
          }
        );
        return res;
      })(),
      (async () => {
        await new Promise((r) => setTimeout(r, 5));
        const res = createMockRes();
        await sendBulk(
          {
            user: { _id: user._id },
            headers: { 'idempotency-key': 'batch-key-123' },
            body: {
              websiteId: site._id.toString(),
              campaignId: campaign._id.toString(),
              subjectTemplate: 'Idem',
              bodyTemplate: 'Body',
              prospects: [p1.toObject()]
            }
          },
          res,
          (err) => {
            throw err;
          }
        );
        return res;
      })()
    ]);

    assert.equal(gmailCalls, 1);
    assert.equal(r1.getStatus(), 200);
    assert.equal(r2.getStatus(), 409);
    assert.equal(r2.getBody().code, 'DUPLICATE_REQUEST_IN_PROGRESS');
    assert.equal(await getBulkUsed(user._id), 1);

    // Replay after completion returns cached result without calling Gmail or charging quota again
    const r3 = createMockRes();
    await sendBulk(
      {
        user: { _id: user._id },
        headers: { 'idempotency-key': 'batch-key-123' },
        body: {
          websiteId: site._id.toString(),
          campaignId: campaign._id.toString(),
          subjectTemplate: 'Idem',
          bodyTemplate: 'Body',
          prospects: [p1.toObject()]
        }
      },
      r3,
      (err) => {
        throw err;
      }
    );
    assert.equal(r3.getStatus(), 200);
    assert.equal(r3.getBody().idempotentReplay, true);
    assert.equal(gmailCalls, 1);
    assert.equal(await getBulkUsed(user._id), 1);

    // Part B: Concurrent requests WITHOUT an idempotencyKey for another prospect protected by activeLockKey & duplicate check
    const p2 = await createProspect(user._id, site._id, 'conc-dup', 'conc@target.com');
    let p2GmailCalls = 0;
    gmailService.sendEmail = async () => {
      p2GmailCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { success: true, messageId: `msg-conc-dup-${p2GmailCalls}` };
    };

    const [c1, c2] = await Promise.all(
      [1, 2].map(() => {
        const res = createMockRes();
        return sendBulk(
          {
            user: { _id: user._id },
            body: {
              websiteId: site._id.toString(),
              campaignId: campaign._id.toString(),
              subjectTemplate: 'Concurrent bulk',
              bodyTemplate: 'Body',
              prospects: [p2.toObject()]
            }
          },
          res,
          (err) => {
            throw err;
          }
        ).then(() => res);
      })
    );

    assert.equal(p2GmailCalls, 1, 'activeLockKey prevents concurrent cross-request duplicate send');
    const totalSent = (c1.getBody().sentCount || 0) + (c2.getBody().sentCount || 0);
    const totalSkipped = (c1.getBody().duplicateCount || 0) + (c2.getBody().duplicateCount || 0);
    assert.equal(totalSent, 1);
    assert.equal(totalSkipped, 1);
    assert.equal(await getBulkUsed(user._id), 2, '1 from p1 + 1 from p2');
  });

  it('15. strictly refuses to refund quota for delivered emails (status=sent or gmailMessageId present)', async () => {
    const { user, site, campaign, account } = await setupAccountFixtures('free');
    const p1 = await createProspect(user._id, site._id, 'no-ref-sent');

    await usageService.reserveUsage(user._id, 'bulkEmailRecipients', 1);

    // Simulate corrupt/anomalous record that has status='sent' AND gmailMessageId while quotaStatus='reserved'
    const deliveredReserved = await OutreachEmail.create({
      userId: user._id,
      websiteId: site._id,
      campaignId: campaign._id,
      prospectId: p1._id,
      connectedAccountId: account._id,
      recipientEmail: p1.contactEmail,
      senderEmail: account.email,
      subject: 'Delivered',
      bodyHtml: '<p>Hi</p>',
      bodyText: 'Hi',
      status: 'sent',
      sentAt: new Date(),
      gmailMessageId: 'msg-delivered-immutable',
      quotaStatus: 'reserved'
    });

    const res = await emailQueueService.refundReservedQuotaOnce(deliveredReserved);
    assert.equal(res, false, 'Must NEVER refund quota for a delivered email');
    assert.equal(await getBulkUsed(user._id), 1);

    const reloaded = await OutreachEmail.findById(deliveredReserved._id);
    assert.equal(reloaded.quotaStatus, 'reserved');
  });
});
