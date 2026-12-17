import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import ImageCreditTransaction, {
  CREDIT_POOLS,
  CREDIT_TRANSACTION_TYPES
} from '../models/ImageCreditTransaction.js';
import ImageCreditPurchase, { IMAGE_CREDIT_PURCHASE_STATUSES } from '../models/ImageCreditPurchase.js';
import WebhookEvent from '../models/WebhookEvent.js';
import {
  PLANS,
  PLAN_KEYS,
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_SOURCES,
  getIncludedMonthlyImageCredits
} from '../config/plans.js';
import { listActiveImageCreditPackages } from '../config/imageCreditPackages.js';
import { setRazorpayClientOverride } from '../services/razorpayService.js';
import { imageCreditService } from '../services/imageCreditService.js';
import { createAuthToken } from '../utils/tokenHelper.js';

function signOrderPayment({ orderId, paymentId, secret }) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`, 'utf8')
    .digest('hex');
}

function signWebhookBody({ rawBody, secret }) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

describe('LINKORA — Image Credit Management & One-Time Razorpay Purchase System (Mocked Gateway + MongoMemoryServer)', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let savedEnv = {};

  let userA;
  let tokenA;
  let userB;
  let tokenB;
  let adminUser;
  let adminToken;

  let orderCounter = 0;
  let capturedCreateOrderPayloads = [];
  let mockPaymentsById = new Map();
  let mockOrderPaymentsByOrderId = new Map();

  const KEY_ID = 'rzp_test_imgcredit123';
  const KEY_SECRET = 'test_imgcredit_secret_987654';
  const WEBHOOK_SECRET = 'test_imgcredit_webhook_secret_456';

  function installMockRazorpay() {
    capturedCreateOrderPayloads = [];
    mockPaymentsById = new Map();
    mockOrderPaymentsByOrderId = new Map();
    orderCounter = 0;

    setRazorpayClientOverride({
      orders: {
        create: async (payload) => {
          orderCounter += 1;
          capturedCreateOrderPayloads.push(payload);
          return {
            id: `order_mock_${orderCounter}`,
            entity: 'order',
            amount: payload.amount,
            currency: payload.currency || 'INR',
            receipt: payload.receipt,
            status: 'created',
            notes: payload.notes || {}
          };
        },
        fetch: async (orderId) => ({
          id: orderId,
          entity: 'order',
          status: 'attempted'
        }),
        fetchPayments: async (orderId) => ({
          entity: 'collection',
          items: mockOrderPaymentsByOrderId.get(orderId) || []
        })
      },
      payments: {
        fetch: async (paymentId) => {
          const found = mockPaymentsById.get(paymentId);
          if (!found) {
            const err = new Error('Payment not found in mock Razorpay');
            err.statusCode = 404;
            throw err;
          }
          return found;
        }
      }
    });
  }

  function restoreEnv() {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  before(async () => {
    mongoServer = await MongoMemoryServer.create({
      replSet: { count: 1 }
    });
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = uri;

    await mongoose.connect(uri);
    await Promise.all([
      User.init(),
      Subscription.init(),
      UserUsage.init(),
      ImageCreditTransaction.init(),
      ImageCreditPurchase.init(),
      WebhookEvent.init()
    ]);

    const { getMongoClientPromise } = await import('../config/db.js');
    const appMod = await import('../app.js');
    app = appMod.default;
    await getMongoClientPromise();
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const cols = await mongoose.connection.db.listCollections({ name: 'sessions' }).toArray();
      if (cols.length > 0) {
        const idxs = await mongoose.connection.db.collection('sessions').indexes();
        if (idxs.some((i) => i.key?.expires)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  after(async () => {
    setRazorpayClientOverride(null);
    restoreEnv();
    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;

    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    savedEnv = {
      RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
      RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
      IMAGE_CREDITS_FREE_MONTHLY: process.env.IMAGE_CREDITS_FREE_MONTHLY,
      IMAGE_CREDITS_STARTER_MONTHLY: process.env.IMAGE_CREDITS_STARTER_MONTHLY,
      IMAGE_CREDITS_GROWTH_MONTHLY: process.env.IMAGE_CREDITS_GROWTH_MONTHLY,
      IMAGE_CREDITS_AGENCY_MONTHLY: process.env.IMAGE_CREDITS_AGENCY_MONTHLY
    };

    delete process.env.IMAGE_CREDITS_FREE_MONTHLY;
    delete process.env.IMAGE_CREDITS_STARTER_MONTHLY;
    delete process.env.IMAGE_CREDITS_GROWTH_MONTHLY;
    delete process.env.IMAGE_CREDITS_AGENCY_MONTHLY;

    process.env.RAZORPAY_KEY_ID = KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;

    installMockRazorpay();

    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      UserUsage.deleteMany({}),
      ImageCreditTransaction.deleteMany({}),
      ImageCreditPurchase.deleteMany({}),
      WebhookEvent.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Alice Free',
      email: 'alice@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    userB = await User.create({
      name: 'Bob Starter',
      email: 'bob@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    adminUser = await User.create({
      name: 'Admin Ops',
      email: 'admin@example.com',
      passwordHash: 'hash',
      role: 'admin'
    });

    tokenA = createAuthToken(userA._id);
    tokenB = createAuthToken(userB._id);
    adminToken = createAuthToken(adminUser._id);
  });

  it('grants exact approved monthly credits (Free=2, Starter=5, Growth=15, Agency=40), prevents duplicates, and handles renewals/upgrades/downgrades/cancellations safely', async () => {
    assert.equal(getIncludedMonthlyImageCredits(PLAN_KEYS.FREE), 2);
    assert.equal(getIncludedMonthlyImageCredits(PLAN_KEYS.STARTER), 5);
    assert.equal(getIncludedMonthlyImageCredits(PLAN_KEYS.GROWTH), 15);
    assert.equal(getIncludedMonthlyImageCredits(PLAN_KEYS.AGENCY), 40);

    // Existing plan pricing and limits remain completely preserved
    assert.equal(PLANS.free.pricing.monthly, 0);
    assert.equal(PLANS.starter.pricing.monthly, 499);
    assert.equal(PLANS.growth.pricing.monthly, 999);
    assert.equal(PLANS.agency.pricing.monthly, 2499);
    assert.equal(PLANS.starter.limits.websites, 3);
    assert.equal(PLANS.growth.limits.seoAnalyses, 60);

    // 1. Free user receives 2 monthly credits and calling getBalance multiple times creates ONLY 1 grant
    const freeBal1 = await imageCreditService.getBalance(userA._id);
    const freeBal2 = await imageCreditService.getBalance(userA._id);
    assert.equal(freeBal1.included.remaining, 2);
    assert.equal(freeBal2.included.remaining, 2);
    assert.equal(
      await ImageCreditTransaction.countDocuments({
        userId: userA._id,
        transactionType: CREDIT_TRANSACTION_TYPES.GRANT
      }),
      1
    );

    // Add 10 purchased credits to test persistence across upgrade, downgrade, cancellation, and renewal
    await imageCreditService.grantPurchasedCredits({
      userId: userA._id,
      amount: 10,
      idempotencyKey: 'test-purchased-keep'
    });

    // 2. Mid-cycle upgrade Free -> Growth adds +13 (total 15) + keeps 10 purchased
    await Subscription.updateOne(
      { userId: userA._id },
      { $set: { plan: PLAN_KEYS.GROWTH, status: SUBSCRIPTION_STATUSES.ACTIVE } }
    );
    const growthBal = await imageCreditService.getBalance(userA._id);
    assert.equal(growthBal.included.total, 15);
    assert.equal(growthBal.included.remaining, 15);
    assert.equal(growthBal.purchased.remaining, 10);

    // Consume 3 included credits -> 12 included remaining
    const res = await imageCreditService.reserveCredits({ userId: userA._id, amount: 3 });
    await imageCreditService.confirmReservation({ reservationId: res.reservation._id });

    // 3. Mid-cycle downgrade Growth (15) -> Starter (5) trims unspent baseline gap (-10: from 15->5 baseline; 5-3 = 2 remaining) without hurting purchased credits
    await Subscription.updateOne(
      { userId: userA._id },
      { $set: { plan: PLAN_KEYS.STARTER, status: SUBSCRIPTION_STATUSES.ACTIVE } }
    );
    const starterBal = await imageCreditService.getBalance(userA._id);
    assert.equal(starterBal.included.total, 5);
    assert.equal(starterBal.included.used, 3);
    assert.equal(starterBal.included.remaining, 2);
    assert.equal(starterBal.purchased.remaining, 10);

    // 4. Monthly renewal: advance subscription currentPeriodStart to new window -> unused included credits do NOT roll over; fresh 5 included granted; purchased stays 10
    const nextStart = new Date(Date.now() - 1000);
    const nextEnd = new Date(Date.now() + 30 * 86400_000);
    await Subscription.updateOne(
      { userId: userA._id },
      { $set: { currentPeriodStart: nextStart, currentPeriodEnd: nextEnd } }
    );
    const renewedBal = await imageCreditService.getBalance(userA._id);
    assert.equal(renewedBal.included.total, 5);
    assert.equal(renewedBal.included.used, 0);
    assert.equal(renewedBal.included.remaining, 5);
    assert.equal(renewedBal.purchased.remaining, 10);

    // 5. Subscription cancellation falls back to Free (2) and keeps purchased credits completely intact
    await Subscription.updateOne(
      { userId: userA._id },
      { $set: { status: SUBSCRIPTION_STATUSES.CANCELLED } }
    );
    const cancelledBal = await imageCreditService.getBalance(userA._id);
    assert.equal(cancelledBal.included.total, 2);
    assert.equal(cancelledBal.purchased.remaining, 10);

    // 6. Agency plan gets 40 included credits; complimentary cancellation retains purchased credits
    await Subscription.create({
      userId: userB._id,
      plan: PLAN_KEYS.AGENCY,
      status: SUBSCRIPTION_STATUSES.ACTIVE,
      subscriptionSource: SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN,
      complimentary: { active: true, durationType: 'permanent' }
    });
    const agencyBal = await imageCreditService.getBalance(userB._id);
    assert.equal(agencyBal.included.total, 40);
    await imageCreditService.grantPurchasedCredits({
      userId: userB._id,
      amount: 7,
      idempotencyKey: 'comp-userb-pur'
    });
    await Subscription.updateOne(
      { userId: userB._id },
      { $set: { status: SUBSCRIPTION_STATUSES.CANCELLED, 'complimentary.active': false } }
    );
    const afterCompCancel = await imageCreditService.getBalance(userB._id);
    assert.equal(afterCompCancel.included.total, 2);
    assert.equal(afterCompCancel.purchased.remaining, 7);
  });

  it('serves configured packages and blocks client price/credit tampering during Razorpay one-time checkout', async () => {
    const pkgRes = await request(app)
      .get('/api/image-credits/packages')
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(pkgRes.status, 200);
    assert.equal(pkgRes.body.packages.length, 4);
    assert.deepEqual(
      pkgRes.body.packages.map((p) => [p.name, p.credits, p.amountInPaise]),
      [
        ['Small', 10, 14900],
        ['Medium', 30, 39900],
        ['Large', 75, 89900],
        ['Agency', 200, 199900]
      ]
    );

    // Reject unknown package
    const badPkgRes = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ packageId: 'fake_pack' });
    assert.equal(badPkgRes.status, 400);
    assert.equal(badPkgRes.body.code, 'INVALID_CREDIT_PACKAGE');

    // Client tries to send forged price & credits for Medium pack -> server ignores client values completely
    const checkoutRes = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        packageId: 'img_pack_medium',
        amountInPaise: 100,
        amountInr: 1,
        credits: 99999
      });
    assert.equal(checkoutRes.status, 201);
    assert.equal(checkoutRes.body.order.amountPaise, 39900);
    assert.equal(checkoutRes.body.package.credits, 30);
    assert.equal(capturedCreateOrderPayloads[0].amount, 39900);
    assert.equal(capturedCreateOrderPayloads[0].notes.credits, '30');
    assert.equal(checkoutRes.body.purchase.status, 'created');
    assert.equal(checkoutRes.body.purchase.creditGranted, false);
  });

  it('rejects invalid signature, amount mismatch, currency mismatch, pending payment, and grants credits strictly once on valid capture + duplicate verification', async () => {
    const checkoutRes = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ packageId: 'img_pack_small' });
    const orderId = checkoutRes.body.order.orderId;

    // 1. Invalid signature rejected before granting credits
    const badSigRes = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_mock_bad_sig',
        razorpay_signature: 'deadbeef0000'
      });
    assert.equal(badSigRes.status, 400);
    assert.equal(badSigRes.body.code, 'INVALID_PAYMENT_SIGNATURE');

    // 2. Cross-user verification rejected
    const validSigA = signOrderPayment({ orderId, paymentId: 'pay_mock_ok_1', secret: KEY_SECRET });
    const crossVerify = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_mock_ok_1',
        razorpay_signature: validSigA
      });
    assert.equal(crossVerify.status, 404);

    // 3. Pending (authorized, not yet captured) payment grants 0 credits
    mockPaymentsById.set('pay_mock_pending', {
      id: 'pay_mock_pending',
      order_id: orderId,
      amount: 14900,
      currency: 'INR',
      status: 'authorized',
      notes: { userId: String(userA._id) }
    });
    const pendingVerify = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_mock_pending',
        razorpay_signature: signOrderPayment({ orderId, paymentId: 'pay_mock_pending', secret: KEY_SECRET })
      });
    assert.equal(pendingVerify.status, 200);
    assert.equal(pendingVerify.body.completed, false);
    assert.equal(pendingVerify.body.pending, true);
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 0);

    // 4. Amount mismatch & currency mismatch rejected and grant 0 credits
    const amtCheckout = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ packageId: 'img_pack_small' });
    const amtOrderId = amtCheckout.body.order.orderId;
    mockPaymentsById.set('pay_mock_wrong_amt', {
      id: 'pay_mock_wrong_amt',
      order_id: amtOrderId,
      amount: 100,
      currency: 'INR',
      status: 'captured',
      notes: { userId: String(userA._id) }
    });
    const amtRes = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_order_id: amtOrderId,
        razorpay_payment_id: 'pay_mock_wrong_amt',
        razorpay_signature: signOrderPayment({ orderId: amtOrderId, paymentId: 'pay_mock_wrong_amt', secret: KEY_SECRET })
      });
    assert.equal(amtRes.status, 400);
    assert.equal(amtRes.body.code, 'AMOUNT_MISMATCH');
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 0);

    const curCheckout = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ packageId: 'img_pack_small' });
    const curOrderId = curCheckout.body.order.orderId;
    mockPaymentsById.set('pay_mock_wrong_cur', {
      id: 'pay_mock_wrong_cur',
      order_id: curOrderId,
      amount: 14900,
      currency: 'USD',
      status: 'captured',
      notes: { userId: String(userA._id) }
    });
    const curRes = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_order_id: curOrderId,
        razorpay_payment_id: 'pay_mock_wrong_cur',
        razorpay_signature: signOrderPayment({ orderId: curOrderId, paymentId: 'pay_mock_wrong_cur', secret: KEY_SECRET })
      });
    assert.equal(curRes.status, 400);
    assert.equal(curRes.body.code, 'CURRENCY_MISMATCH');

    // 5. Valid captured payment grants +10 credits and duplicate verification is idempotent
    mockPaymentsById.set('pay_mock_ok_1', {
      id: 'pay_mock_ok_1',
      order_id: orderId,
      amount: 14900,
      currency: 'INR',
      status: 'captured',
      created_at: Math.floor(Date.now() / 1000),
      notes: { userId: String(userA._id) }
    });
    const okRes = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_mock_ok_1',
        razorpay_signature: validSigA
      });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.completed, true);
    assert.equal(okRes.body.balance.purchased.remaining, 10);
    assert.equal(okRes.body.balance.totalRemaining, 12); // 2 Free + 10 Purchased

    const dupVerify = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_mock_ok_1',
        razorpay_signature: validSigA
      });
    assert.equal(dupVerify.status, 200);
    assert.equal(dupVerify.body.deduplicated, true);
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 10);
  });

  it('handles Razorpay webhooks idempotently (before/after verify, duplicates, failed payments, and shared /api/webhooks/razorpay)', async () => {
    const c1 = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ packageId: 'img_pack_large' });
    const order1 = c1.body.order.orderId;

    const rawCapturedBody = JSON.stringify({
      event: 'payment.captured',
      created_at: Math.floor(Date.now() / 1000),
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_large_1',
            order_id: order1,
            amount: 89900,
            currency: 'INR',
            status: 'captured',
            created_at: Math.floor(Date.now() / 1000),
            notes: { userId: String(userA._id), purpose: 'image_credit_package' }
          }
        }
      }
    });

    // Invalid webhook signature rejected with 401
    const badWhRes = await request(app)
      .post('/api/image-credits/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad_sig_000')
      .send(rawCapturedBody);
    assert.equal(badWhRes.status, 401);

    // Valid webhook arrives BEFORE frontend verify -> grants +75 credits
    const sig1 = signWebhookBody({ rawBody: rawCapturedBody, secret: WEBHOOK_SECRET });
    const whRes1 = await request(app)
      .post('/api/image-credits/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', sig1)
      .set('x-razorpay-event-id', 'evt_img_cap_1')
      .send(rawCapturedBody);
    assert.equal(whRes1.status, 200);
    assert.equal(whRes1.body.completed, true);
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 75);

    // Duplicate webhook replay with SAME event id does NOT double-grant
    const whDupSameEvent = await request(app)
      .post('/api/image-credits/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', sig1)
      .set('x-razorpay-event-id', 'evt_img_cap_1')
      .send(rawCapturedBody);
    assert.equal(whDupSameEvent.status, 200);
    assert.equal(whDupSameEvent.body.duplicate, true);
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 75);

    // Shared /api/webhooks/razorpay with different event name (order.paid) STILL deduplicates against same payment/purchase
    const sharedWhRes = await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', sig1)
      .set('x-razorpay-event-id', 'evt_img_cap_diff_id')
      .send(rawCapturedBody);
    assert.equal(sharedWhRes.status, 200);
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 75);

    // Late frontend /verify after webhook deduplicates without adding extra credits
    mockPaymentsById.set('pay_wh_large_1', {
      id: 'pay_wh_large_1',
      order_id: order1,
      amount: 89900,
      currency: 'INR',
      status: 'captured',
      notes: { userId: String(userA._id) }
    });
    const lateVerify = await request(app)
      .post('/api/image-credits/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        razorpay_order_id: order1,
        razorpay_payment_id: 'pay_wh_large_1',
        razorpay_signature: signOrderPayment({ orderId: order1, paymentId: 'pay_wh_large_1', secret: KEY_SECRET })
      });
    assert.equal(lateVerify.status, 200);
    assert.equal(lateVerify.body.deduplicated, true);
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 75);

    // Failed webhook grants 0 credits
    const cFail = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ packageId: 'img_pack_small' });
    const rawFailBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_failed_1',
            order_id: cFail.body.order.orderId,
            amount: 14900,
            currency: 'INR',
            status: 'failed',
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Insufficient funds in test card'
          }
        }
      }
    });
    const failWh = await request(app)
      .post('/api/image-credits/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signWebhookBody({ rawBody: rawFailBody, secret: WEBHOOK_SECRET }))
      .set('x-razorpay-event-id', 'evt_img_fail_1')
      .send(rawFailBody);
    assert.equal(failWh.status, 200);
    assert.equal(failWh.body.failed, true);
    assert.equal((await imageCreditService.getBalance(userA._id)).purchased.remaining, 75);
  });

  it('safely reconciles captured payments after transient credit-grant outages and enforces included-first consumption + isolated purchase history + admin controls', async () => {
    const c1 = await request(app)
      .post('/api/image-credits/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ packageId: 'img_pack_small' });
    const purchaseId = c1.body.purchase._id;
    const orderId = c1.body.order.orderId;

    mockPaymentsById.set('pay_reconcile_1', {
      id: 'pay_reconcile_1',
      order_id: orderId,
      amount: 14900,
      currency: 'INR',
      status: 'captured',
      notes: { userId: String(userA._id) }
    });

    // Simulate transient error during credit grant AFTER payment captured
    const origGrant = imageCreditService.grantPurchasedCredits.bind(imageCreditService);
    imageCreditService.grantPurchasedCredits = async () => {
      throw new Error('Simulated transient credit grant failure');
    };
    try {
      const errVerify = await request(app)
        .post('/api/image-credits/verify')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          razorpay_order_id: orderId,
          razorpay_payment_id: 'pay_reconcile_1',
          razorpay_signature: signOrderPayment({ orderId, paymentId: 'pay_reconcile_1', secret: KEY_SECRET })
        });
      assert.equal(errVerify.status, 500);
      const midDoc = await ImageCreditPurchase.findById(purchaseId).lean();
      assert.equal(midDoc.status, IMAGE_CREDIT_PURCHASE_STATUSES.CAPTURED);
      assert.equal(midDoc.creditGranted, false);
    } finally {
      imageCreditService.grantPurchasedCredits = origGrant;
    }

    // Reconcile endpoint completes the captured purchase without duplicate credits
    const recRes = await request(app)
      .post('/api/image-credits/reconcile')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ purchaseId });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.body.completed, true);
    assert.equal(recRes.body.balance.included.remaining, 2);
    assert.equal(recRes.body.balance.purchased.remaining, 10);

    // Included-first consumption: consume 5 -> takes ALL 2 included first + 3 purchased = 7 purchased remaining
    const reserve = await imageCreditService.reserveCredits({ userId: userA._id, amount: 5 });
    assert.equal(reserve.reservation.creditPool, CREDIT_POOLS.MIXED);
    assert.equal(reserve.reservation.includedAmount, 2);
    assert.equal(reserve.reservation.purchasedAmount, 3);
    const conf = await imageCreditService.confirmReservation({ reservationId: reserve.reservation._id });
    assert.equal(conf.balance.included.remaining, 0);
    assert.equal(conf.balance.purchased.remaining, 7);

    // User A sees own purchase history; User B gets empty list and cannot see A's history
    const histA = await request(app)
      .get('/api/image-credits/purchase-history')
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(histA.status, 200);
    assert.equal(histA.body.purchases.length, 1);
    assert.equal(histA.body.purchases[0].status, 'completed');
    assert.equal(histA.body.purchases[0].credits, 10);

    const histB = await request(app)
      .get('/api/image-credits/purchase-history')
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(histB.status, 200);
    assert.equal(histB.body.purchases.length, 0);

    // Admin routes reject non-admin with 403 and allow admin inspection + audited adjustment
    const nonAdminRes = await request(app)
      .get('/api/admin/image-credits/purchases')
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(nonAdminRes.status, 403);

    const adminListRes = await request(app)
      .get('/api/admin/image-credits/purchases')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(adminListRes.status, 200);
    assert.equal(adminListRes.body.purchases.length, 1);
    assert.equal(adminListRes.body.purchases[0].user.email, 'alice@example.com');

    const adminAdjRes = await request(app)
      .post('/api/admin/image-credits/adjust')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        userId: String(userA._id),
        creditPool: 'purchased',
        delta: 3,
        reason: 'Support goodwill credit grant'
      });
    assert.equal(adminAdjRes.status, 200);
    assert.equal(adminAdjRes.body.balance.purchased.remaining, 10);
    const adjTx = await ImageCreditTransaction.findOne({
      userId: userA._id,
      transactionType: CREDIT_TRANSACTION_TYPES.ADJUSTMENT
    }).lean();
    assert.ok(adjTx);
    assert.match(adjTx.reason, /Admin admin@example\.com/);
  });
});
