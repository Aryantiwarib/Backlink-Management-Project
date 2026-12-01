import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import Prospect from '../models/Prospect.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import WebhookEvent from '../models/WebhookEvent.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { setRazorpayClientOverride } from '../services/razorpayService.js';
import { setWebhookLogSink } from '../utils/webhookLogger.js';
import { usageService } from '../services/usageService.js';
import { subscriptionService } from '../services/subscriptionService.js';

const TEST_KEY_ID = 'rzp_test_linkora_unit_key';
const TEST_KEY_SECRET = 'rzp_test_linkora_secret_987654';
const TEST_WEBHOOK_SECRET = 'rzp_test_webhook_secret_123456';

const TEST_PLANS_MAP = {
  RAZORPAY_PLAN_STARTER_MONTHLY: 'plan_StarterMo01',
  RAZORPAY_PLAN_STARTER_ANNUAL: 'plan_StarterYr02',
  RAZORPAY_PLAN_GROWTH_MONTHLY: 'plan_GrowthMo03',
  RAZORPAY_PLAN_GROWTH_ANNUAL: 'plan_GrowthYr04',
  RAZORPAY_PLAN_AGENCY_MONTHLY: 'plan_AgencyMo05',
  RAZORPAY_PLAN_AGENCY_ANNUAL: 'plan_AgencyYr06'
};

function signCheckout(paymentId, subscriptionId, secret = TEST_KEY_SECRET) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${paymentId}|${subscriptionId}`, 'utf8')
    .digest('hex');
}

function signWebhook(rawBodyString, secret = TEST_WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(rawBodyString, 'utf8').digest('hex');
}

describe('LINKORA — Phase 5: Razorpay Recurring Subscription Integration (MongoMemoryServer + Supertest)', () => {
  let mongoServer;
  let app;
  let savedEnv = {};

  let userA;
  let tokenA;
  let userB;
  let tokenB;

  let createCalls = [];
  let fetchSubMap = new Map();
  let fetchPayMap = new Map();
  let cancelCalls = [];
  let subSeq = 0;

  function installMockRazorpay() {
    createCalls = [];
    fetchSubMap = new Map();
    fetchPayMap = new Map();
    cancelCalls = [];

    setRazorpayClientOverride({
      subscriptions: {
        create: async (params) => {
          subSeq += 1;
          createCalls.push(params);
          const created = {
            id: `sub_mock_${subSeq}`,
            entity: 'subscription',
            plan_id: params.plan_id,
            status: 'created',
            paid_count: 0,
            notes: params.notes || {}
          };
          fetchSubMap.set(created.id, created);
          return created;
        },
        fetch: async (subId) => {
          const found = fetchSubMap.get(subId);
          if (!found) {
            throw new Error(`Mock subscription not found: ${subId}`);
          }
          return found;
        },
        cancel: async (subId, cancelAtCycleEnd) => {
          cancelCalls.push({ subId, cancelAtCycleEnd });
          const existing = fetchSubMap.get(subId) || { id: subId };
          const nowSec = Math.floor(Date.now() / 1000);
          const updated = {
            ...existing,
            status: cancelAtCycleEnd ? 'active' : 'cancelled',
            has_scheduled_changes: Boolean(cancelAtCycleEnd),
            current_end: existing.current_end || nowSec + 30 * 86400
          };
          fetchSubMap.set(subId, updated);
          return updated;
        }
      },
      payments: {
        fetch: async (paymentId) => {
          const found = fetchPayMap.get(paymentId);
          if (!found) {
            throw new Error(`Mock payment not found: ${paymentId}`);
          }
          return found;
        }
      }
    });
  }

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();

    for (const k of [
      'MONGODB_URI',
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
      ...Object.keys(TEST_PLANS_MAP)
    ]) {
      savedEnv[k] = process.env[k];
    }

    process.env.MONGODB_URI = uri;
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    Object.assign(process.env, TEST_PLANS_MAP);

    await mongoose.connect(uri);
    await Promise.all([
      Subscription.init(),
      PaymentTransaction.init(),
      WebhookEvent.init()
    ]);
    const appMod = await import('../app.js');
    app = appMod.default;
  });

  after(async () => {
    setRazorpayClientOverride(null);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    installMockRazorpay();
    Object.assign(process.env, {
      RAZORPAY_KEY_ID: TEST_KEY_ID,
      RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      ...TEST_PLANS_MAP
    });

    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      UserUsage.deleteMany({}),
      Website.deleteMany({}),
      Campaign.deleteMany({}),
      Prospect.deleteMany({}),
      PaymentTransaction.deleteMany({}),
      WebhookEvent.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Alice LinkBuilder',
      email: 'alice@linkora-test.io',
      password: 'hashed_pw_123'
    });
    userB = await User.create({
      name: 'Bob Competitor',
      email: 'bob@linkora-test.io',
      password: 'hashed_pw_123'
    });

    tokenA = createAuthToken(userA);
    tokenB = createAuthToken(userB);
  });

  it('1. validates plans/cycles, derives INR paise amounts strictly server-side, and rejects unconfigured placeholder plan IDs', async () => {
    // Rejects unauthenticated requests
    await request(app)
      .post('/api/subscription/checkout')
      .send({ plan: 'starter', billingCycle: 'monthly' })
      .expect(401);

    // Rejects Free tier checkout
    const freeRes = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'free', billingCycle: 'monthly' })
      .expect(400);
    assert.equal(freeRes.body.code, 'FREE_PLAN_NO_CHECKOUT');

    // Rejects invalid plan and invalid billing cycle
    await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'enterprise', billingCycle: 'monthly' })
      .expect(400);

    await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'growth', billingCycle: 'weekly' })
      .expect(400);

    // Rejects placeholder 'plan_xxx' when env isn't configured properly
    process.env.RAZORPAY_PLAN_GROWTH_ANNUAL = 'plan_xxx';
    const placeholderRes = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'growth', billingCycle: 'annual' })
      .expect(503);
    assert.equal(placeholderRes.body.code, 'RAZORPAY_PLAN_NOT_CONFIGURED');

    // Ignores client-tampered price/currency and derives server-side amountPaise (₹9,588 => 958800 paise)
    process.env.RAZORPAY_PLAN_GROWTH_ANNUAL = TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_ANNUAL;
    const validRes = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        plan: 'growth',
        billingCycle: 'annual',
        amount: 1,
        amountPaise: 100,
        currency: 'USD',
        razorpayPlanId: 'plan_tampered'
      })
      .expect(201);

    assert.equal(validRes.body.data.amountInr, 9588);
    assert.equal(validRes.body.data.amountPaise, 958800);
    assert.equal(validRes.body.data.currency, 'INR');
    assert.equal(validRes.body.data.keyId, TEST_KEY_ID);
    assert.equal(createCalls[0].plan_id, TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_ANNUAL);

    // Confirm paid plan is NOT activated during checkout creation
    const subDoc = await Subscription.findOne({ userId: userA._id });
    assert.equal(subDoc.plan, 'free');
    assert.equal(subDoc.pendingCheckout.plan, 'growth');
    assert.equal(subDoc.pendingCheckout.status, 'created');
    assert.equal(subDoc.pendingCheckout.expectedAmountPaise, 958800);
  });

  it('2. prevents duplicate checkout creation for identical unpaid checkout and rejects concurrent duplicate active checkouts', async () => {
    const first = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'starter', billingCycle: 'monthly' })
      .expect(201);

    // Second click for identical plan/cycle reuses open Razorpay subscription without calling Razorpay create again
    const second = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'starter', billingCycle: 'monthly' })
      .expect(200);

    assert.equal(second.body.data.reused, true);
    assert.equal(second.body.data.subscriptionId, first.body.data.subscriptionId);
    assert.equal(createCalls.length, 1);

    // Activate subscription -> retrying checkout for SAME active plan/cycle must be rejected (409)
    const nowSec = Math.floor(Date.now() / 1000);
    const subId = first.body.data.subscriptionId;
    fetchSubMap.set(subId, {
      id: subId,
      plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_STARTER_MONTHLY,
      status: 'active',
      paid_count: 1,
      current_start: nowSec,
      current_end: nowSec + 30 * 86400
    });
    const payId = 'pay_dup_check_1';
    fetchPayMap.set(payId, {
      id: payId,
      subscription_id: subId,
      amount: 49900,
      currency: 'INR',
      status: 'captured',
      created_at: nowSec
    });

    await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: signCheckout(payId, subId)
      })
      .expect(200);

    const dupActiveRes = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'starter', billingCycle: 'monthly' })
      .expect(409);
    assert.equal(dupActiveRes.body.code, 'SUBSCRIPTION_ALREADY_ACTIVE');
  });

  it('3. verifies checkout signatures safely, blocks tampering/replay/cross-user hijacking, and avoids premature activation on authenticated state', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'growth', billingCycle: 'monthly' })
      .expect(201);

    const subId = checkout.body.data.subscriptionId;
    const payId = 'pay_verify_001';

    // Cross-user ownership check: User B cannot verify User A's subscription
    const wrongUserRes = await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: signCheckout(payId, subId)
      })
      .expect(403);
    assert.equal(wrongUserRes.body.code, 'SUBSCRIPTION_OWNERSHIP_MISMATCH');

    // Invalid signature rejected without changing plan
    const badSigRes = await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: 'deadbeef1234'
      })
      .expect(400);
    assert.equal(badSigRes.body.code, 'INVALID_PAYMENT_SIGNATURE');

    // Signature matches, but Razorpay subscription is still 'authenticated' (delayed charge/webhook) -> must stay pending, NOT activate paid plan!
    fetchSubMap.set(subId, {
      id: subId,
      plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_MONTHLY,
      status: 'authenticated',
      paid_count: 0
    });
    fetchPayMap.set(payId, {
      id: payId,
      subscription_id: subId,
      amount: 99900,
      currency: 'INR',
      status: 'authorized',
      created_at: Math.floor(Date.now() / 1000)
    });

    const pendingRes = await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: signCheckout(payId, subId)
      })
      .expect(200);

    assert.equal(pendingRes.body.data.verified, true);
    assert.equal(pendingRes.body.data.activated, false);
    assert.equal(pendingRes.body.data.state, 'pending');

    const effectiveBeforeActivation = await subscriptionService.getUserPlan(userA._id);
    assert.equal(effectiveBeforeActivation.plan.id, 'free');

    // Replay of same payment verification rejected (409)
    const replayRes = await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: signCheckout(payId, subId)
      })
      .expect(409);
    assert.equal(replayRes.body.code, 'PAYMENT_ALREADY_VERIFIED');
  });

  it('4. validates raw-body webhook signatures on POST /api/webhooks/razorpay, rejects tampered payloads, and enforces idempotency', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'agency', billingCycle: 'monthly' })
      .expect(201);
    const subId = checkout.body.data.subscriptionId;
    const nowSec = Math.floor(Date.now() / 1000);

    // Custom JSON whitespace & key order verifies raw Buffer isn't corrupted by express.json()
    const rawActivatedPayload =
      `{\n  "event":   "subscription.activated",\n  "created_at": ${nowSec},\n  "payload": {\n    "subscription": {\n      "entity": {\n        "id": "${subId}",\n        "plan_id": "${TEST_PLANS_MAP.RAZORPAY_PLAN_AGENCY_MONTHLY}",\n        "status": "active",\n        "current_start": ${nowSec},\n        "current_end": ${nowSec + 30 * 86400}\n      }\n    }\n  }\n}`;

    // Rejects invalid signature
    await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', '00'.repeat(32))
      .set('x-razorpay-event-id', 'evt_bad_1')
      .send(rawActivatedPayload)
      .expect(401);

    // Valid raw webhook activates Agency subscription EVEN WITHOUT payment entity
    const okRes = await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(rawActivatedPayload))
      .set('x-razorpay-event-id', 'evt_act_raw_1')
      .send(rawActivatedPayload)
      .expect(200);
    assert.equal(okRes.body.processed, true);

    const effective = await subscriptionService.getUserPlan(userA._id);
    assert.equal(effective.plan.id, 'agency');

    // Duplicate delivery returns duplicate: true and does not reprocess
    const dupRes = await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(rawActivatedPayload))
      .set('x-razorpay-event-id', 'evt_act_raw_1')
      .send(rawActivatedPayload)
      .expect(200);
    assert.equal(dupRes.body.duplicate, true);
  });

  it('5. handles out-of-order webhooks safely (charged -> authenticated/activated) and renews usage periods', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'growth', billingCycle: 'monthly' })
      .expect(201);
    const subId = checkout.body.data.subscriptionId;
    const t1 = Math.floor(Date.now() / 1000);
    const t2 = t1 + 3600;
    const renewalEnd = t2 + 30 * 86400;

    // 1) subscription.charged arrives FIRST (out-of-order before activated/authenticated)
    const chargedRaw = JSON.stringify({
      event: 'subscription.charged',
      created_at: t2,
      payload: {
        subscription: {
          entity: {
            id: subId,
            plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_MONTHLY,
            status: 'active',
            current_start: t2,
            current_end: renewalEnd
          }
        },
        payment: {
          entity: {
            id: 'pay_charge_ooo_1',
            subscription_id: subId,
            amount: 99900,
            currency: 'INR',
            status: 'captured',
            invoice_id: 'inv_ooo_1',
            created_at: t2
          }
        }
      }
    });

    await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(chargedRaw))
      .set('x-razorpay-event-id', 'evt_charged_first')
      .send(chargedRaw)
      .expect(200);

    // 2) Delayed earlier subscription.authenticated arrives AFTER charged -> must NOT revert active tier
    const delayedAuthRaw = JSON.stringify({
      event: 'subscription.authenticated',
      created_at: t1,
      payload: {
        subscription: {
          entity: {
            id: subId,
            plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_MONTHLY,
            status: 'authenticated'
          }
        }
      }
    });

    await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(delayedAuthRaw))
      .set('x-razorpay-event-id', 'evt_auth_delayed')
      .send(delayedAuthRaw)
      .expect(200);

    const activePlan = await subscriptionService.getUserPlan(userA._id);
    assert.equal(activePlan.plan.id, 'growth');
    assert.equal(activePlan.status, 'active');

    // Verify usage summary works cleanly and billing history has captured payment with invoice ID
    const summaryRes = await request(app)
      .get('/api/subscription')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    assert.equal(summaryRes.body.data.plan.id, 'growth');

    const historyRes = await request(app)
      .get('/api/subscription/billing-history')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    assert.equal(historyRes.body.transactions.length, 1);
    assert.equal(historyRes.body.transactions[0].status, 'captured');
    assert.equal(historyRes.body.transactions[0].razorpayPaymentId, 'pay_charge_ooo_1');
    assert.equal(historyRes.body.transactions[0].razorpayInvoiceId, 'inv_ooo_1');

    // Ensure User B cannot view User A's billing history
    const historyB = await request(app)
      .get('/api/subscription/billing-history')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    assert.equal(historyB.body.transactions.length, 0);
  });

  it('6. handles pending, halted, paused/resumed, and completed/expired states while falling back to Free without deleting data', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'starter', billingCycle: 'monthly' })
      .expect(201);
    const subId = checkout.body.data.subscriptionId;
    const nowSec = Math.floor(Date.now() / 1000);

    // Seed workspace data while user holds paid tier
    const site = await Website.create({
      userId: userA._id,
      domain: 'preserved-site.com',
      url: 'https://preserved-site.com',
      name: 'Preserved Site',
      verificationToken: 'verify_tok_preserved_1'
    });
    const site2 = await Website.create({
      userId: userA._id,
      domain: 'preserved-site-2.com',
      url: 'https://preserved-site-2.com',
      name: 'Preserved Site 2',
      verificationToken: 'verify_tok_preserved_2'
    });
    const camp = await Campaign.create({
      userId: userA._id,
      websiteId: site._id,
      name: 'Preserved Campaign'
    });
    const pros = await Prospect.create({
      userId: userA._id,
      websiteId: site._id,
      campaignId: camp._id,
      prospectDomain: 'partner.example',
      prospectUrl: 'https://partner.example/blog'
    });

    const sendEvent = async (eventId, payloadObj) => {
      const raw = JSON.stringify(payloadObj);
      return request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', signWebhook(raw))
        .set('x-razorpay-event-id', eventId)
        .send(raw)
        .expect(200);
    };

    // Activate Starter
    await sendEvent('evt_s_act', {
      event: 'subscription.activated',
      created_at: nowSec,
      payload: {
        subscription: {
          entity: {
            id: subId,
            plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_STARTER_MONTHLY,
            status: 'active',
            current_start: nowSec,
            current_end: nowSec + 30 * 86400
          }
        }
      }
    });
    assert.equal((await subscriptionService.getUserPlan(userA._id)).plan.id, 'starter');

    // Pending renewal failure
    await sendEvent('evt_s_pend', {
      event: 'subscription.pending',
      created_at: nowSec + 10,
      payload: {
        subscription: { entity: { id: subId, plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_STARTER_MONTHLY } },
        payment: {
          entity: {
            id: 'pay_fail_pend_1',
            subscription_id: subId,
            amount: 49900,
            currency: 'INR',
            status: 'failed',
            error_description: 'Insufficient funds'
          }
        }
      }
    });
    let subDoc = await Subscription.findOne({ userId: userA._id });
    assert.equal(subDoc.status, 'pending');
    assert.ok(subDoc.billingWarning.includes('pending'));

    // Halted -> falls back to Free immediately and preserves all user data
    await sendEvent('evt_s_halt', {
      event: 'subscription.halted',
      created_at: nowSec + 20,
      payload: {
        subscription: { entity: { id: subId, plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_STARTER_MONTHLY } }
      }
    });
    let planInfo = await subscriptionService.getUserPlan(userA._id);
    assert.equal(planInfo.plan.id, 'free');
    assert.equal(planInfo.status, 'halted');
    assert.equal(await Website.countDocuments({ userId: userA._id }), 2);
    assert.equal(await Campaign.countDocuments({ userId: userA._id }), 1);
    assert.equal(await Prospect.countDocuments({ userId: userA._id }), 1);

    // Quota check blocks 3rd website on Free fallback (limit=1, used=2)
    const siteQuota = await usageService.checkQuota(userA._id, 'websites', 1);
    assert.equal(siteQuota.allowed, false);

    // Paused & Resumed
    await sendEvent('evt_s_pause', {
      event: 'subscription.paused',
      created_at: nowSec + 30,
      payload: { subscription: { entity: { id: subId } } }
    });
    assert.equal((await subscriptionService.getUserPlan(userA._id)).plan.id, 'free');

    await sendEvent('evt_s_resume', {
      event: 'subscription.resumed',
      created_at: nowSec + 40,
      payload: {
        subscription: {
          entity: { id: subId, current_start: nowSec + 40, current_end: nowSec + 31 * 86400 }
        }
      }
    });
    assert.equal((await subscriptionService.getUserPlan(userA._id)).plan.id, 'starter');

    // Completed -> expired -> Free fallback while keeping data
    await sendEvent('evt_s_comp', {
      event: 'subscription.completed',
      created_at: nowSec + 50,
      payload: {
        subscription: { entity: { id: subId, current_end: nowSec + 50 } }
      }
    });
    planInfo = await subscriptionService.getUserPlan(userA._id);
    assert.equal(planInfo.plan.id, 'free');
    assert.equal(planInfo.status, 'expired');
    assert.equal(await Website.countDocuments({ _id: { $in: [site._id, site2._id] } }), 2);
    assert.equal(await Prospect.countDocuments({ _id: pros._id }), 1);
  });

  it('7. supports period-end cancellation (preserving access until currentPeriodEnd) and immediate cancellation with ownership guard', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'growth', billingCycle: 'monthly' })
      .expect(201);
    const subId = checkout.body.data.subscriptionId;
    const nowSec = Math.floor(Date.now() / 1000);
    const periodEndSec = nowSec + 15 * 86400;

    fetchSubMap.set(subId, {
      id: subId,
      plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_MONTHLY,
      status: 'active',
      paid_count: 1,
      current_start: nowSec,
      current_end: periodEndSec
    });
    const payId = 'pay_cancel_test_1';
    fetchPayMap.set(payId, {
      id: payId,
      subscription_id: subId,
      amount: 99900,
      currency: 'INR',
      status: 'captured',
      created_at: nowSec
    });

    await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: signCheckout(payId, subId)
      })
      .expect(200);

    // User B cannot cancel User A's subscription (User B only has Free plan -> 400 NO_ACTIVE_PAID_SUBSCRIPTION)
    await request(app)
      .post('/api/subscription/cancel')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ cancelAtPeriodEnd: true })
      .expect(400);

    // Period-end cancellation preserves paid Growth access until periodEnd
    const periodEndCancelRes = await request(app)
      .post('/api/subscription/cancel')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ cancelAtPeriodEnd: true, reason: 'Testing period end' })
      .expect(200);

    assert.equal(periodEndCancelRes.body.data.cancelAtPeriodEnd, true);
    assert.equal(cancelCalls.length, 1);
    assert.equal(cancelCalls[0].cancelAtCycleEnd, true);

    const activeUntilPeriodEnd = await subscriptionService.getUserPlan(userA._id);
    assert.equal(activeUntilPeriodEnd.plan.id, 'growth');
    assert.equal(activeUntilPeriodEnd.status, 'active');

    // Immediate cancellation revokes paid tier immediately back to Free
    const immediateCancelRes = await request(app)
      .post('/api/subscription/cancel')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ cancelAtPeriodEnd: false, reason: 'Immediate stop' })
      .expect(200);

    assert.equal(immediateCancelRes.body.data.cancelAtPeriodEnd, false);
    assert.equal(immediateCancelRes.body.data.status, 'cancelled');
    assert.equal(cancelCalls[1].cancelAtCycleEnd, false);

    const afterImmediateCancel = await subscriptionService.getUserPlan(userA._id);
    assert.equal(afterImmediateCancel.plan.id, 'free');
    assert.equal(afterImmediateCancel.isFreeFallback, true);
  });

  it('8. handles fast-webhook race before /verify and handles subscription.updated & subscription.cancelled webhooks', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'starter', billingCycle: 'monthly' })
      .expect(201);
    const subId = checkout.body.data.subscriptionId;
    const payId = 'pay_fast_webhook_1';
    const nowSec = Math.floor(Date.now() / 1000);

    // 1) Webhook arrives BEFORE browser /verify completes
    const chargedRaw = JSON.stringify({
      event: 'subscription.charged',
      created_at: nowSec,
      payload: {
        subscription: {
          entity: {
            id: subId,
            plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_STARTER_MONTHLY,
            status: 'active',
            current_start: nowSec,
            current_end: nowSec + 30 * 86400
          }
        },
        payment: {
          entity: {
            id: payId,
            subscription_id: subId,
            amount: 49900,
            currency: 'INR',
            status: 'captured',
            created_at: nowSec
          }
        }
      }
    });

    await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(chargedRaw))
      .set('x-razorpay-event-id', 'evt_fast_charged_1')
      .send(chargedRaw)
      .expect(200);

    // 2) Browser /verify runs 200ms later -> succeeds once and confirms active state
    fetchSubMap.set(subId, {
      id: subId,
      plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_STARTER_MONTHLY,
      status: 'active',
      paid_count: 1,
      current_start: nowSec,
      current_end: nowSec + 30 * 86400
    });
    fetchPayMap.set(payId, {
      id: payId,
      subscription_id: subId,
      amount: 49900,
      currency: 'INR',
      status: 'captured',
      created_at: nowSec
    });

    const verifyRes = await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: signCheckout(payId, subId)
      })
      .expect(200);
    assert.equal(verifyRes.body.data.verified, true);
    assert.equal(verifyRes.body.data.activated, true);

    // 3) Replay of /verify is still blocked (409)
    await request(app)
      .post('/api/subscription/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_payment_id: payId,
        razorpay_subscription_id: subId,
        razorpay_signature: signCheckout(payId, subId)
      })
      .expect(409);

    // 4) subscription.updated upgrades plan cleanly and schedules period end change
    const updatedRaw = JSON.stringify({
      event: 'subscription.updated',
      created_at: nowSec + 20,
      payload: {
        subscription: {
          entity: {
            id: subId,
            plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_MONTHLY,
            current_start: nowSec,
            current_end: nowSec + 30 * 86400,
            has_scheduled_changes: true
          }
        }
      }
    });
    await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(updatedRaw))
      .set('x-razorpay-event-id', 'evt_updated_1')
      .send(updatedRaw)
      .expect(200);

    const afterUpdate = await subscriptionService.getUserPlan(userA._id);
    assert.equal(afterUpdate.plan.id, 'growth');
    assert.equal(afterUpdate.subscription.cancelAtPeriodEnd, true);

    // 5) subscription.cancelled transitions cleanly to cancelled + Free fallback
    const cancelledRaw = JSON.stringify({
      event: 'subscription.cancelled',
      created_at: nowSec + 40,
      payload: {
        subscription: {
          entity: {
            id: subId,
            ended_at: nowSec + 40
          }
        }
      }
    });
    await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhook(cancelledRaw))
      .set('x-razorpay-event-id', 'evt_cancelled_1')
      .send(cancelledRaw)
      .expect(200);

    const afterCancelWebhook = await subscriptionService.getUserPlan(userA._id);
    assert.equal(afterCancelWebhook.plan.id, 'free');
    assert.equal(afterCancelWebhook.status, 'cancelled');
  });

  it('9. emits structured logs for webhook arrival, signature verification, processed/duplicate/ignored outcomes, and HTTP status without leaking secrets or PII', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'growth', billingCycle: 'monthly' })
      .expect(201);
    const subId = checkout.body.data.subscriptionId;
    const nowSec = Math.floor(Date.now() / 1000);

    const payloadRaw = JSON.stringify({
      event: 'subscription.charged',
      created_at: nowSec,
      payload: {
        subscription: {
          entity: {
            id: subId,
            plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_GROWTH_MONTHLY,
            status: 'active',
            current_start: nowSec,
            current_end: nowSec + 30 * 86400
          }
        },
        payment: {
          entity: {
            id: 'pay_log_pii_guard_1',
            subscription_id: subId,
            amount: 99900,
            currency: 'INR',
            status: 'captured',
            email: 'sensitive.buyer@example.com',
            contact: '+919876543210',
            vpa: 'buyer@okaxis',
            card: { last4: '4242', network: 'Visa' },
            created_at: nowSec
          }
        }
      }
    });

    const validSig = signWebhook(payloadRaw);
    const capturedLogs = [];
    setWebhookLogSink((entry) => capturedLogs.push(entry));

    try {
      // 1) Processed delivery
      await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .set('x-razorpay-event-id', 'evt_log_processed_1')
        .send(payloadRaw)
        .expect(200);

      const sigVerifiedLog = capturedLogs.find((l) => l.stage === 'webhook.signature_verified');
      const processedLog = capturedLogs.find((l) => l.stage === 'webhook.processed');
      const responseLog = capturedLogs.find((l) => l.stage === 'webhook.response');
      assert.ok(capturedLogs.some((l) => l.stage === 'webhook.received'));
      assert.equal(sigVerifiedLog?.signatureVerified, true);
      assert.equal(processedLog?.event, 'subscription.charged');
      assert.equal(processedLog?.eventId, 'evt_log_processed_1');
      assert.equal(processedLog?.outcome, 'processed');
      assert.equal(responseLog?.httpStatus, 200);
      assert.equal(responseLog?.outcome, 'processed');

      // Ensure zero secrets, signatures, full payment details, phone numbers, or emails leaked
      const serialized = JSON.stringify(capturedLogs);
      for (const forbidden of [
        TEST_KEY_ID,
        TEST_KEY_SECRET,
        TEST_WEBHOOK_SECRET,
        validSig,
        'pay_log_pii_guard_1',
        'sensitive.buyer@example.com',
        '9876543210',
        '4242',
        'buyer@okaxis'
      ]) {
        assert.ok(
          !serialized.includes(forbidden),
          `Webhook logs must never include sensitive value: ${forbidden}`
        );
      }

      // 2) Duplicate delivery
      capturedLogs.length = 0;
      await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .set('x-razorpay-event-id', 'evt_log_processed_1')
        .send(payloadRaw)
        .expect(200);

      const dupLog = capturedLogs.find((l) => l.stage === 'webhook.duplicate');
      const dupResp = capturedLogs.find((l) => l.stage === 'webhook.response');
      assert.equal(dupLog?.outcome, 'duplicate');
      assert.equal(dupLog?.eventId, 'evt_log_processed_1');
      assert.equal(dupResp?.httpStatus, 200);
      assert.equal(dupResp?.outcome, 'duplicate');

      // 3) Invalid signature rejection log
      capturedLogs.length = 0;
      await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', 'bad_sig_0000')
        .set('x-razorpay-event-id', 'evt_log_bad_sig')
        .send(payloadRaw)
        .expect(401);

      const badSigLog = capturedLogs.find((l) => l.stage === 'webhook.signature_failed');
      const badSigResp = capturedLogs.find((l) => l.stage === 'webhook.response');
      assert.equal(badSigLog?.signatureVerified, false);
      assert.equal(badSigLog?.outcome, 'failed');
      assert.equal(badSigResp?.httpStatus, 401);
      assert.equal(badSigResp?.errorCode, 'INVALID_WEBHOOK_SIGNATURE');
      assert.ok(!JSON.stringify(capturedLogs).includes('bad_sig_0000'));
    } finally {
      setWebhookLogSink(null);
    }
  });

  it('10. logs sanitized error details and final 500 status when webhook processing fails, then recovers on retry', async () => {
    const checkout = await request(app)
      .post('/api/subscription/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ plan: 'starter', billingCycle: 'monthly' })
      .expect(201);
    const subId = checkout.body.data.subscriptionId;
    const nowSec = Math.floor(Date.now() / 1000);

    const rawEvent = JSON.stringify({
      event: 'subscription.activated',
      created_at: nowSec,
      payload: {
        subscription: {
          entity: {
            id: subId,
            plan_id: TEST_PLANS_MAP.RAZORPAY_PLAN_STARTER_MONTHLY,
            status: 'active',
            current_start: nowSec,
            current_end: nowSec + 30 * 86400
          }
        }
      }
    });
    const sig = signWebhook(rawEvent);
    const capturedLogs = [];
    setWebhookLogSink((entry) => capturedLogs.push(entry));

    const origFindById = Subscription.findById;
    try {
      // Simulate transient DB error during webhook subscription lookup (including an accidental email to test scrubber)
      Subscription.findById = async () => {
        throw new Error(`Transient Mongo outage affecting owner alice@linkora-test.io +919876543210 ${TEST_WEBHOOK_SECRET}`);
      };

      await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sig)
        .set('x-razorpay-event-id', 'evt_log_retry_1')
        .send(rawEvent)
        .expect(500);

      const failedLog = capturedLogs.find((l) => l.stage === 'webhook.failed');
      const errRespLog = capturedLogs.find((l) => l.stage === 'webhook.response');
      assert.equal(failedLog?.outcome, 'failed');
      assert.equal(failedLog?.event, 'subscription.activated');
      assert.equal(failedLog?.eventId, 'evt_log_retry_1');
      assert.ok(failedLog?.errorMessage?.includes('Transient Mongo outage'));
      assert.ok(!failedLog?.errorMessage?.includes('alice@linkora-test.io'));
      assert.ok(!failedLog?.errorMessage?.includes('9876543210'));
      assert.ok(!failedLog?.errorMessage?.includes(TEST_WEBHOOK_SECRET));
      assert.ok(!failedLog?.errorMessage?.includes('_secret_123456'));
      assert.equal(errRespLog?.httpStatus, 500);
      assert.equal(errRespLog?.outcome, 'failed');

      // Restore DB method and confirm retry succeeds seamlessly with processed status
      Subscription.findById = origFindById;
      capturedLogs.length = 0;

      const retryRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', sig)
        .set('x-razorpay-event-id', 'evt_log_retry_1')
        .send(rawEvent)
        .expect(200);
      assert.equal(retryRes.body.processed, true);

      const retryProcessed = capturedLogs.find((l) => l.stage === 'webhook.processed');
      const retryResp = capturedLogs.find((l) => l.stage === 'webhook.response');
      assert.equal(retryProcessed?.attempts, 2);
      assert.equal(retryProcessed?.outcome, 'processed');
      assert.equal(retryResp?.httpStatus, 200);
    } finally {
      Subscription.findById = origFindById;
      setWebhookLogSink(null);
    }
  });
});
