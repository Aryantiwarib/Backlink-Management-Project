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
import DiscountToken from '../models/DiscountToken.js';
import DiscountTokenRedemption from '../models/DiscountTokenRedemption.js';
import DiscountTokenAuditLog from '../models/DiscountTokenAuditLog.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { setRazorpayClientOverride } from '../services/razorpayService.js';
import { calculateDiscountPricing } from '../services/discountTokenService.js';
import { getRazorpayConfigStatus } from '../config/razorpay.js';
import { usageService } from '../services/usageService.js';
import { subscriptionService } from '../services/subscriptionService.js';
import { runComplimentaryExpirySweep } from '../services/discountTokenScheduler.js';

const TEST_KEY_ID = 'rzp_test_discount_key';
const TEST_KEY_SECRET = 'rzp_test_discount_secret_777';
const TEST_WEBHOOK_SECRET = 'rzp_test_discount_wh_888';

const TEST_RAZORPAY_PLANS = {
  RAZORPAY_PLAN_STARTER_MONTHLY: 'plan_DtStarterMo',
  RAZORPAY_PLAN_STARTER_ANNUAL: 'plan_DtStarterYr',
  RAZORPAY_PLAN_GROWTH_MONTHLY: 'plan_DtGrowthMo',
  RAZORPAY_PLAN_GROWTH_ANNUAL: 'plan_DtGrowthYr',
  RAZORPAY_PLAN_AGENCY_MONTHLY: 'plan_DtAgencyMo',
  RAZORPAY_PLAN_AGENCY_ANNUAL: 'plan_DtAgencyYr'
};

function signCheckoutCallback(paymentId, subscriptionId, secret = TEST_KEY_SECRET) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${paymentId}|${subscriptionId}`, 'utf8')
    .digest('hex');
}

function signWebhookBody(rawBody, secret = TEST_WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

describe('LINKORA — 100% Discount Token System (MongoMemoryServer + Supertest)', () => {
  let mongoServer;
  let app;
  let origMongoUri;

  let adminUser;
  let adminToken;
  let normalUserA;
  let tokenA;
  let normalUserB;
  let tokenB;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = uri;

    await mongoose.connect(uri);
    await Promise.all([
      User.init(),
      Subscription.init(),
      PaymentTransaction.init(),
      DiscountToken.init(),
      DiscountTokenRedemption.init(),
      DiscountTokenAuditLog.init()
    ]);

    const appMod = await import('../app.js');
    app = appMod.default;
  });

  after(async () => {
    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      UserUsage.deleteMany({}),
      Website.deleteMany({}),
      Campaign.deleteMany({}),
      Prospect.deleteMany({}),
      PaymentTransaction.deleteMany({}),
      DiscountToken.deleteMany({}),
      DiscountTokenRedemption.deleteMany({}),
      DiscountTokenAuditLog.deleteMany({})
    ]);

    adminUser = await User.create({
      name: 'Admin Controller',
      email: 'admin@linkora-test.io',
      password: 'hashed_password_1',
      role: 'admin'
    });
    normalUserA = await User.create({
      name: 'User Alpha',
      email: 'alpha@linkora-test.io',
      password: 'hashed_password_1',
      role: 'user'
    });
    normalUserB = await User.create({
      name: 'User Beta',
      email: 'beta@linkora-test.io',
      password: 'hashed_password_1',
      role: 'user'
    });

    adminToken = createAuthToken(adminUser);
    tokenA = createAuthToken(normalUserA);
    tokenB = createAuthToken(normalUserB);
  });

  it('1. enforces admin-only token creation, validates discount %, duration, plans, and blocks duplicate tokens', async () => {
    // Unauthenticated rejected (401)
    await request(app)
      .post('/api/admin/discount-tokens')
      .send({ applicablePlans: ['growth'], durationType: 'fixed', durationDays: 30 })
      .expect(401);

    // Normal user rejected (403)
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ applicablePlans: ['growth'], durationType: 'fixed', durationDays: 30 })
      .expect(403);

    await request(app)
      .get('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);

    // Invalid discount percentages rejected
    for (const badDiscount of [0, -10, 101, 55.5]) {
      await request(app)
        .post('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          discountPercentage: badDiscount,
          applicablePlans: ['starter'],
          durationType: 'fixed',
          durationDays: 30
        })
        .expect(400);
    }

    // Invalid duration rejected
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        applicablePlans: ['starter'],
        durationType: 'fixed',
        durationDays: 0
      })
      .expect(400);

    // Free or invalid plan rejected
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        applicablePlans: ['free'],
        durationType: 'permanent'
      })
      .expect(400);

    // Admin creates valid CSPRNG token cleanly
    const autoCreated = await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'QA Launch Promo',
        applicablePlans: ['starter', 'growth'],
        audience: 'all_users',
        durationType: 'fixed',
        durationDays: 90,
        maxRedemptions: 5
      })
      .expect(201);

    assert.match(autoCreated.body.data.token, /^LNK-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(autoCreated.body.data.discountPercentage, 100);
    assert.equal(autoCreated.body.data.status, 'active');

    // Admin creates custom code, and duplicate is rejected cleanly (409)
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'PROMO_GROWTH_90',
        applicablePlans: ['growth'],
        durationType: 'fixed',
        durationDays: 90,
        maxRedemptions: 1
      })
      .expect(201);

    const dupRes = await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'promo_growth_90',
        applicablePlans: ['growth'],
        durationType: 'fixed',
        durationDays: 90,
        maxRedemptions: 1
      })
      .expect(409);
    assert.equal(dupRes.body.code, 'DUPLICATE_TOKEN');

    // Creation recorded in audit log
    const createdAudit = await DiscountTokenAuditLog.findOne({
      tokenCode: 'PROMO_GROWTH_90',
      action: 'token_created'
    });
    assert.ok(createdAudit);
    assert.equal(String(createdAudit.actorUserId), String(adminUser._id));
  });

  it('2. validates active, expired, disabled, exhausted, unsupported-plan, partial, and user-targeted tokens', async () => {
    // Unauthenticated validation rejected
    await request(app)
      .post('/api/discount-tokens/validate')
      .send({ token: 'ANYTHING', plan: 'growth' })
      .expect(401);

    // Nonexistent token rejected
    const notFoundRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'DOES_NOT_EXIST', plan: 'growth' })
      .expect(404);
    assert.equal(notFoundRes.body.code, 'TOKEN_NOT_FOUND');

    // Private token for userA only
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'VIP_ALPHA_ONLY',
        applicablePlans: ['growth'],
        audience: 'specific_users',
        allowedUserIds: [normalUserA._id],
        durationType: 'permanent',
        maxRedemptions: 1
      })
      .expect(201);

    // User B rejected (403)
    const unauthAudienceRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ token: 'VIP_ALPHA_ONLY', plan: 'growth' })
      .expect(403);
    assert.equal(unauthAudienceRes.body.code, 'TOKEN_NOT_AUTHORIZED_FOR_USER');

    // Unsupported plan for token rejected
    const badPlanRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'VIP_ALPHA_ONLY', plan: 'agency' })
      .expect(400);
    assert.equal(badPlanRes.body.code, 'PLAN_NOT_SUPPORTED_BY_TOKEN');

    // Valid validation for userA returns server-computed ₹0 payable & permanent duration
    const validRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'VIP_ALPHA_ONLY', plan: 'growth' })
      .expect(200);
    assert.equal(validRes.body.data.valid, true);
    assert.equal(validRes.body.data.discountPercentage, 100);
    assert.equal(validRes.body.data.payableAmountInr, 0);
    assert.equal(validRes.body.data.originalPriceInr, 999);
    assert.equal(validRes.body.data.durationType, 'permanent');
    assert.equal(validRes.body.data.accessEndsAt, null);

    // Disabled token rejected
    const disabledToken = await DiscountToken.create({
      token: 'DISABLED_TOK',
      applicablePlans: ['starter'],
      durationType: 'fixed',
      durationDays: 30,
      status: 'disabled',
      createdBy: adminUser._id
    });
    const disabledRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: disabledToken.token, plan: 'starter' })
      .expect(400);
    assert.equal(disabledRes.body.code, 'TOKEN_DISABLED');

    // Expired token rejected
    const expiredToken = await DiscountToken.create({
      token: 'EXPIRED_TOK',
      applicablePlans: ['starter'],
      durationType: 'fixed',
      durationDays: 30,
      expiresAt: new Date(Date.now() - 60_000),
      status: 'active',
      createdBy: adminUser._id
    });
    const expiredRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: expiredToken.token, plan: 'starter' })
      .expect(400);
    assert.equal(expiredRes.body.code, 'TOKEN_EXPIRED');

    // Exhausted token rejected
    await DiscountToken.create({
      token: 'EXHAUSTED_TOK',
      applicablePlans: ['starter'],
      durationType: 'fixed',
      durationDays: 30,
      maxRedemptions: 1,
      redeemedCount: 1,
      status: 'exhausted',
      createdBy: adminUser._id
    });
    const exhaustedRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'EXHAUSTED_TOK', plan: 'starter' })
      .expect(400);
    assert.equal(exhaustedRes.body.code, 'TOKEN_EXHAUSTED');

    // Partial discount (<100%) previews exact integer-paise pricing on /validate,
    // while attempting to bypass Razorpay via /redeem is strictly blocked
    await DiscountToken.create({
      token: 'HALF_OFF_50',
      discountPercentage: 50,
      applicablePlans: ['growth'],
      durationType: 'fixed',
      durationDays: 30,
      maxRedemptions: 5,
      createdBy: adminUser._id
    });
    const partialRes = await request(app)
      .post('/api/discount-tokens/validate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'HALF_OFF_50', plan: 'growth', billingCycle: 'monthly' })
      .expect(200);
    assert.equal(partialRes.body.data.valid, true);
    assert.equal(partialRes.body.data.requiresPayment, true);
    assert.equal(partialRes.body.data.discountPercentage, 50);
    assert.equal(partialRes.body.data.originalAmountPaise, 99900);
    assert.equal(partialRes.body.data.discountAmountPaise, 49950);
    assert.equal(partialRes.body.data.payableAmountPaise, 49950);
    assert.equal(partialRes.body.data.payableAmountInr, 499.5);

    const bypassRes = await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'HALF_OFF_50', plan: 'growth' })
      .expect(400);
    assert.equal(bypassRes.body.code, 'PARTIAL_DISCOUNT_REQUIRES_CHECKOUT');
  });

  it('3. redeems 100% token cleanly without Razorpay, applies quotas, creates ₹0 billing ledger, blocks duplicate redemption, and handles concurrency atomically', async () => {
    // 1) Fixed 90-day token redeemed by User A
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'GROWTH_90_SINGLE',
        applicablePlans: ['growth'],
        durationType: 'fixed',
        durationDays: 90,
        maxRedemptions: 2
      })
      .expect(201);

    const redeemRes = await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'GROWTH_90_SINGLE', plan: 'growth' })
      .expect(200);

    assert.equal(redeemRes.body.data.redeemed, true);
    assert.equal(redeemRes.body.data.plan, 'growth');
    assert.equal(redeemRes.body.data.payableAmountInr, 0);
    assert.equal(redeemRes.body.data.subscriptionSource, 'complimentary_token');
    assert.equal(redeemRes.body.data.subscriptionSummary.plan.id, 'growth');
    assert.equal(redeemRes.body.data.subscriptionSummary.subscription.subscriptionSource, 'complimentary_token');

    // Growth limits & features active via existing engine
    const planInfo = await subscriptionService.getUserPlan(normalUserA._id);
    assert.equal(planInfo.plan.id, 'growth');
    assert.equal(planInfo.plan.limits.websites, 10);
    assert.equal(planInfo.plan.features.exportPdf, true);
    assert.equal(planInfo.plan.features.advancedAnalytics, true);
    assert.equal((await usageService.checkQuota(normalUserA._id, 'seoAnalyses', 60)).allowed, true);

    // Billing ledger recorded with ₹0, 100% discount, NO fake Razorpay IDs
    const historyRes = await request(app)
      .get('/api/subscription/billing-history')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    assert.equal(historyRes.body.transactions.length, 1);
    const tx = historyRes.body.transactions[0];
    assert.equal(tx.amountInr, 0);
    assert.equal(tx.amountPaise, 0);
    assert.equal(tx.discountPercentage, 100);
    assert.equal(tx.subscriptionSource, 'complimentary_token');
    assert.equal(tx.paymentMethod, 'complimentary');
    assert.equal(tx.discountTokenCode, 'GROWTH_90_SINGLE');
    assert.equal(tx.status, 'complimentary_activated');
    assert.equal(tx.razorpayPaymentId, null);
    assert.equal(tx.razorpaySubscriptionId, null);

    // Duplicate redemption by same user blocked (even after subscription is cleared/changed)
    await Subscription.updateOne(
      { userId: normalUserA._id },
      { $set: { plan: 'free', subscriptionSource: 'free', gateway: 'none', 'complimentary.active': false } }
    );
    const dupUserRes = await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'GROWTH_90_SINGLE', plan: 'growth' })
      .expect(409);
    assert.equal(dupUserRes.body.code, 'TOKEN_ALREADY_REDEEMED');

    // User A my-redemptions isolated from User B
    const myRedemptionsA = await request(app)
      .get('/api/discount-tokens/my-redemptions')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    assert.equal(myRedemptionsA.body.redemptions.length, 1);

    const myRedemptionsB = await request(app)
      .get('/api/discount-tokens/my-redemptions')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    assert.equal(myRedemptionsB.body.redemptions.length, 0);

    // 2) Concurrent redemption race test on single remaining slot (maxRedemptions = 1)
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'LAST_ONE_RACE',
        applicablePlans: ['agency'],
        durationType: 'permanent',
        maxRedemptions: 1
      })
      .expect(201);

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/discount-tokens/redeem')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ token: 'LAST_ONE_RACE', plan: 'agency' }),
      request(app)
        .post('/api/discount-tokens/redeem')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ token: 'LAST_ONE_RACE', plan: 'agency' })
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const raceToken = await DiscountToken.findOne({ token: 'LAST_ONE_RACE' });
    assert.equal(raceToken.redeemedCount, 1);
    assert.equal(raceToken.status, 'exhausted');
  });

  it('4. rolls back token redemption counter cleanly when subscription activation fails mid-redemption', async () => {
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'ROLLBACK_SAFE_1',
        applicablePlans: ['starter'],
        durationType: 'fixed',
        durationDays: 30,
        maxRedemptions: 1
      })
      .expect(201);

    const origFindOneAndUpdate = Subscription.findOneAndUpdate;
    try {
      Subscription.findOneAndUpdate = async (query, ...rest) => {
        // Trigger simulated failure specifically on complimentary activation update
        if (query && query.$or) {
          throw new Error('Simulated DB outage during complimentary activation');
        }
        return origFindOneAndUpdate.call(Subscription, query, ...rest);
      };

      await request(app)
        .post('/api/discount-tokens/redeem')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ token: 'ROLLBACK_SAFE_1', plan: 'starter' })
        .expect(500);
    } finally {
      Subscription.findOneAndUpdate = origFindOneAndUpdate;
    }

    // Redemption counter & status must be cleanly rolled back
    const tok = await DiscountToken.findOne({ token: 'ROLLBACK_SAFE_1' });
    assert.equal(tok.redeemedCount, 0);
    assert.equal(tok.status, 'active');

    // Retry now succeeds cleanly
    const retryRes = await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'ROLLBACK_SAFE_1', plan: 'starter' })
      .expect(200);
    assert.equal(retryRes.body.data.plan, 'starter');
  });

  it('5. expires fixed complimentary entitlements cleanly via scheduler while keeping permanent access active until admin revocation and preserving user data', async () => {
    // 1) User A redeems permanent Agency token -> stays active even far in future
    const permTokRes = await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'PERM_AGENCY_VIP',
        applicablePlans: ['agency'],
        durationType: 'permanent',
        maxRedemptions: null
      })
      .expect(201);

    await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'PERM_AGENCY_VIP', plan: 'agency' })
      .expect(200);

    // Run expiry sweep simulated 500 days in future -> Permanent entitlement MUST remain active!
    const futureDate = new Date(Date.now() + 500 * 86400_000);
    await runComplimentaryExpirySweep(futureDate);
    const permPlan = await subscriptionService.getUserPlan(normalUserA._id);
    assert.equal(permPlan.plan.id, 'agency');
    assert.equal(permPlan.subscription.currentPeriodEnd, null);

    // Admin revokes permanent entitlement -> immediately restores Free access & records reason + admin ID
    const revokeRes = await request(app)
      .post(`/api/admin/discount-tokens/${permTokRes.body.data._id}/revoke-access`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        userId: String(normalUserA._id),
        reason: 'Internal QA phase completed'
      })
      .expect(200);
    assert.equal(revokeRes.body.success, true);

    const afterRevoke = await subscriptionService.getUserPlan(normalUserA._id);
    assert.equal(afterRevoke.plan.id, 'free');
    assert.equal(await DiscountTokenAuditLog.countDocuments({ action: 'entitlement_revoked' }), 1);

    // 2) User B redeems 30-day Growth token + seeds workspace data -> scheduler expiry restores Free without deleting data
    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'FIXED_GROWTH_30',
        applicablePlans: ['growth'],
        durationType: 'fixed',
        durationDays: 30,
        maxRedemptions: 5
      })
      .expect(201);

    await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ token: 'FIXED_GROWTH_30', plan: 'growth' })
      .expect(200);

    const site1 = await Website.create({
      userId: normalUserB._id,
      domain: 'keep-me-1.io',
      url: 'https://keep-me-1.io',
      name: 'Keep 1',
      verificationToken: 'tok_keep_1'
    });
    const site2 = await Website.create({
      userId: normalUserB._id,
      domain: 'keep-me-2.io',
      url: 'https://keep-me-2.io',
      name: 'Keep 2',
      verificationToken: 'tok_keep_2'
    });

    // Sweep 31 days later -> fixed entitlement expires cleanly, Free limits restored, ZERO data deleted
    const sweepRes = await runComplimentaryExpirySweep(new Date(Date.now() + 31 * 86400_000));
    assert.equal(sweepRes.expiredEntitlements, 1);

    const afterExpiry = await subscriptionService.getUserPlan(normalUserB._id);
    assert.equal(afterExpiry.plan.id, 'free');
    assert.equal(await Website.countDocuments({ _id: { $in: [site1._id, site2._id] } }), 2);

    // Over-limit Free enforcement blocks 3rd website while keeping existing 2
    assert.equal((await usageService.checkQuota(normalUserB._id, 'websites', 1)).allowed, false);
  });

  it('6. never overwrites or cancels active Razorpay paid subscriptions and blocks re-enabling expired/exhausted tokens', async () => {
    // Seed an active paid Razorpay subscription on User A
    const futureEnd = new Date(Date.now() + 25 * 86400_000);
    await Subscription.create({
      userId: normalUserA._id,
      plan: 'starter',
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: new Date(),
      currentPeriodEnd: futureEnd,
      gateway: 'razorpay',
      subscriptionSource: 'razorpay',
      gatewaySubscriptionId: 'sub_rzp_live_protected_1',
      razorpayPlanId: 'plan_StarterProtected'
    });

    await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'CANNOT_OVERWRITE_PAID',
        applicablePlans: ['agency'],
        durationType: 'permanent',
        maxRedemptions: 5
      })
      .expect(201);

    // Attempted validation/redemption by active Razorpay user fails cleanly (409)
    const blockRes = await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ token: 'CANNOT_OVERWRITE_PAID', plan: 'agency' })
      .expect(409);
    assert.equal(blockRes.body.code, 'EXISTING_PAID_SUBSCRIPTION');

    // Confirm Razorpay subscription fields remained untouched
    const subDoc = await Subscription.findOne({ userId: normalUserA._id });
    assert.equal(subDoc.plan, 'starter');
    assert.equal(subDoc.gateway, 'razorpay');
    assert.equal(subDoc.gatewaySubscriptionId, 'sub_rzp_live_protected_1');
    assert.equal(subDoc.currentPeriodEnd.getTime(), futureEnd.getTime());

    // Disabling an active token does not cancel already-issued complimentary access
    const tok2 = await request(app)
      .post('/api/admin/discount-tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        token: 'DISABLE_SAFE_1',
        applicablePlans: ['growth'],
        durationType: 'fixed',
        durationDays: 30,
        maxRedemptions: 2
      })
      .expect(201);

    await request(app)
      .post('/api/discount-tokens/redeem')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ token: 'DISABLE_SAFE_1', plan: 'growth' })
      .expect(200);

    await request(app)
      .patch(`/api/admin/discount-tokens/${tok2.body.data._id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'disabled' })
      .expect(200);

    // User B still keeps active Growth entitlement
    assert.equal((await subscriptionService.getUserPlan(normalUserB._id)).plan.id, 'growth');

    // Re-enabling an exhausted token must fail cleanly (400)
    const exTok = await DiscountToken.create({
      token: 'CANNOT_REENABLE_EXHAUSTED',
      applicablePlans: ['starter'],
      durationType: 'fixed',
      durationDays: 30,
      maxRedemptions: 1,
      redeemedCount: 1,
      status: 'exhausted',
      createdBy: adminUser._id
    });
    const reenableRes = await request(app)
      .patch(`/api/admin/discount-tokens/${exTok._id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'active' })
      .expect(400);
    assert.equal(reenableRes.body.code, 'TOKEN_EXHAUSTED');
  });

  describe('Partial Discount Tokens (1%–99%) with Razorpay Checkout', () => {
    let savedEnv = {};
    let createCalls = [];
    let fetchSubMap = new Map();
    let fetchPayMap = new Map();
    let subSeq = 0;

    function setupMockGateway(keyId = TEST_KEY_ID) {
      createCalls = [];
      fetchSubMap = new Map();
      fetchPayMap = new Map();

      process.env.RAZORPAY_KEY_ID = keyId;
      process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
      process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
      Object.assign(process.env, TEST_RAZORPAY_PLANS);

      setRazorpayClientOverride({
        subscriptions: {
          create: async (params) => {
            subSeq += 1;
            createCalls.push(params);
            const sub = {
              id: `sub_partial_${subSeq}`,
              entity: 'subscription',
              plan_id: params.plan_id,
              status: 'created',
              start_at: params.start_at || null,
              paid_count: 0,
              notes: params.notes || {}
            };
            fetchSubMap.set(sub.id, sub);
            return sub;
          },
          fetch: async (subId) => {
            const sub = fetchSubMap.get(subId);
            if (!sub) throw new Error(`Mock sub not found: ${subId}`);
            return sub;
          },
          cancel: async (subId, atCycleEnd) => ({
            id: subId,
            status: 'cancelled',
            has_scheduled_changes: Boolean(atCycleEnd)
          })
        },
        payments: {
          fetch: async (paymentId) => {
            const p = fetchPayMap.get(paymentId);
            if (!p) throw new Error(`Mock payment not found: ${paymentId}`);
            return p;
          }
        }
      });
    }

    beforeEach(async () => {
      await WebhookEvent.deleteMany({});
      savedEnv = {
        RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
        RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
        RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET
      };
      for (const k of Object.keys(TEST_RAZORPAY_PLANS)) {
        savedEnv[k] = process.env[k];
      }
      setupMockGateway(TEST_KEY_ID);
    });

    after(() => {
      setRazorpayClientOverride(null);
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    it('7. computes integer-paise discounts (99% & 50%), creates deferred start_at + upfront addon Razorpay subscription, verifies capture, and charges full price on renewal', async () => {
      // Admin creates 99% off Starter and 50% off Growth Annual tokens
      await request(app)
        .post('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          token: 'NINETY_NINE_OFF',
          discountPercentage: 99,
          applicablePlans: ['starter'],
          durationType: 'fixed',
          durationDays: 30,
          maxRedemptions: 3
        })
        .expect(201);

      await request(app)
        .post('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          token: 'ANNUAL_HALF_50',
          discountPercentage: 50,
          applicablePlans: ['growth'],
          durationType: 'fixed',
          durationDays: 30,
          maxRedemptions: 3
        })
        .expect(201);

      // 99% off Starter Monthly (₹499 = 49900 paise -> 499 paise payable = ₹4.99)
      const checkout99 = await request(app)
        .post('/api/subscription/checkout')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ plan: 'starter', billingCycle: 'monthly', token: 'NINETY_NINE_OFF' })
        .expect(201);

      assert.equal(checkout99.body.data.amountPaise, 499);
      assert.equal(checkout99.body.data.amountInr, 4.99);
      assert.equal(checkout99.body.data.originalAmountPaise, 49900);
      assert.equal(checkout99.body.data.discountPercentage, 99);
      assert.equal(createCalls.length, 1);
      assert.equal(createCalls[0].plan_id, TEST_RAZORPAY_PLANS.RAZORPAY_PLAN_STARTER_MONTHLY);
      assert.ok(Number.isInteger(createCalls[0].start_at) && createCalls[0].start_at > Math.floor(Date.now() / 1000) + 25 * 86400);
      assert.equal(createCalls[0].addons[0].item.amount, 499);
      assert.equal(createCalls[0].addons[0].item.currency, 'INR');

      // Plan must NOT be upgraded before Razorpay payment confirmation
      assert.equal((await subscriptionService.getUserPlan(normalUserB._id)).plan.id, 'free');

      // User A completes 50% Growth Annual (₹9,588 = 958800 paise -> ₹4,794 = 479400 paise payable)
      const checkout50 = await request(app)
        .post('/api/subscription/checkout')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ plan: 'growth', billingCycle: 'annual', token: 'ANNUAL_HALF_50' })
        .expect(201);

      const subId = checkout50.body.data.subscriptionId;
      assert.equal(checkout50.body.data.amountPaise, 479400);
      assert.equal(checkout50.body.data.amountInr, 4794);
      assert.equal(checkout50.body.data.originalAmountInr, 9588);
      assert.equal(checkout50.body.data.discountAmountInr, 4794);
      assert.equal(checkout50.body.data.recurringAmountInr, 9588);

      // Client tries to tamper amount via wrong Razorpay payment amount -> rejected strictly (400)
      const badPayId = 'pay_tampered_1';
      fetchPayMap.set(badPayId, {
        id: badPayId,
        amount: 100, // tampered!
        currency: 'INR',
        status: 'captured',
        created_at: Math.floor(Date.now() / 1000)
      });
      const subObj = fetchSubMap.get(subId);
      subObj.status = 'authenticated';
      const tamperVerify = await request(app)
        .post('/api/subscription/verify')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          razorpay_payment_id: badPayId,
          razorpay_subscription_id: subId,
          razorpay_signature: signCheckoutCallback(badPayId, subId)
        })
        .expect(400);
      assert.equal(tamperVerify.body.code, 'AMOUNT_MISMATCH');

      // Legitimate upfront capture (479400 paise) activates discounted first annual cycle cleanly
      const upfrontPayId = 'pay_upfront_50_1';
      const nowSec = Math.floor(Date.now() / 1000);
      fetchPayMap.set(upfrontPayId, {
        id: upfrontPayId,
        amount: 479400,
        currency: 'INR',
        status: 'captured',
        created_at: nowSec
      });

      const verifyRes = await request(app)
        .post('/api/subscription/verify')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          razorpay_payment_id: upfrontPayId,
          razorpay_subscription_id: subId,
          razorpay_signature: signCheckoutCallback(upfrontPayId, subId)
        })
        .expect(200);

      assert.equal(verifyRes.body.data.activated, true);
      assert.equal(verifyRes.body.data.plan, 'growth');
      assert.equal(verifyRes.body.data.billingCycle, 'annual');

      const activeSub = await Subscription.findOne({ userId: normalUserA._id });
      assert.equal(activeSub.plan, 'growth');
      assert.equal(activeSub.status, 'active');
      assert.equal(activeSub.subscriptionSource, 'razorpay');
      // First period starts now (NOT 1 year in future!) and ends in ~1 year
      assert.ok(activeSub.currentPeriodEnd.getTime() > Date.now() + 300 * 86400_000);
      assert.ok(activeSub.currentPeriodStart.getTime() <= Date.now() + 60_000);

      // Billing history shows original, discount %, discount amount, and actual ₹4,794 paid
      const historyRes = await request(app)
        .get('/api/subscription/billing-history')
        .set('Authorization', `Bearer ${tokenA}`)
        .expect(200);
      const firstTx = historyRes.body.transactions.find((t) => t.razorpayPaymentId === upfrontPayId);
      assert.ok(firstTx);
      assert.equal(firstTx.originalAmountInr, 9588);
      assert.equal(firstTx.discountPercentage, 50);
      assert.equal(firstTx.discountAmountInr, 4794);
      assert.equal(firstTx.amountInr, 4794);
      assert.equal(firstTx.discountTokenCode, 'ANNUAL_HALF_50');

      const redemptionDoc = await DiscountTokenRedemption.findOne({ tokenCode: 'ANNUAL_HALF_50', userId: normalUserA._id });
      assert.equal(redemptionDoc.status, 'active');

      // Renewal webhook arrives at Cycle 1 start_at charging full ₹9,588 (discount MUST NOT repeat!)
      const renewalStart = Math.floor(activeSub.currentPeriodEnd.getTime() / 1000);
      const renewalEnd = renewalStart + 365 * 86400;
      const renewalPayload = JSON.stringify({
        event: 'subscription.charged',
        created_at: renewalStart,
        payload: {
          subscription: {
            entity: {
              id: subId,
              plan_id: TEST_RAZORPAY_PLANS.RAZORPAY_PLAN_GROWTH_ANNUAL,
              status: 'active',
              current_start: renewalStart,
              current_end: renewalEnd,
              paid_count: 1
            }
          },
          payment: {
            entity: {
              id: 'pay_renewal_full_1',
              subscription_id: subId,
              amount: 958800,
              currency: 'INR',
              status: 'captured',
              created_at: renewalStart
            }
          }
        }
      });

      await request(app)
        .post('/api/webhooks/razorpay')
        .set('x-razorpay-signature', signWebhookBody(renewalPayload))
        .set('x-razorpay-event-id', 'evt_renewal_full_1')
        .set('Content-Type', 'application/json')
        .send(renewalPayload)
        .expect(200);

      const historyAfterRenewal = await request(app)
        .get('/api/subscription/billing-history')
        .set('Authorization', `Bearer ${tokenA}`)
        .expect(200);
      const renewalTx = historyAfterRenewal.body.transactions.find((t) => t.razorpayPaymentId === 'pay_renewal_full_1');
      assert.ok(renewalTx);
      assert.equal(renewalTx.amountInr, 9588);
      assert.equal(renewalTx.discountPercentage, 0);
      assert.equal(renewalTx.discountAmountInr, 0);
    });

    it('8. safely reserves/releases slots across failures, dismissals, webhooks, and concurrent requests; protects active paid subscriptions & normal full-price checkout', async () => {
      // Single-use partial token (30% off Starter Monthly -> ₹499 - ₹149.70 = ₹349.30 = 34930 paise)
      await request(app)
        .post('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          token: 'ONE_SLOT_30',
          discountPercentage: 30,
          applicablePlans: ['starter'],
          durationType: 'fixed',
          durationDays: 30,
          maxRedemptions: 1
        })
        .expect(201);

      // Concurrent duplicate checkouts by same user A coalesce into 1 reservation and 1 Razorpay subscription
      const [c1, c2] = await Promise.all([
        request(app)
          .post('/api/subscription/checkout')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ plan: 'starter', billingCycle: 'monthly', token: 'ONE_SLOT_30' }),
        request(app)
          .post('/api/subscription/checkout')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ plan: 'starter', billingCycle: 'monthly', token: 'ONE_SLOT_30' })
      ]);
      assert.ok([200, 201].includes(c1.status));
      assert.ok([200, 201].includes(c2.status));
      assert.equal(c1.body.data.subscriptionId, c2.body.data.subscriptionId);
      assert.equal(createCalls.length, 1);

      // Token is exhausted while held by User A -> User B blocked cleanly
      const bBlocked = await request(app)
        .post('/api/subscription/checkout')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ plan: 'starter', billingCycle: 'monthly', token: 'ONE_SLOT_30' })
        .expect(400);
      assert.equal(bBlocked.body.code, 'TOKEN_EXHAUSTED');

      // User A dismisses Razorpay modal -> /checkout/release frees the slot immediately
      const releaseRes = await request(app)
        .post('/api/subscription/checkout/release')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ reason: 'checkout_dismissed' })
        .expect(200);
      assert.equal(releaseRes.body.data.released, true);
      assert.equal(releaseRes.body.data.tokenReleased, true);

      const tokAfterDismiss = await DiscountToken.findOne({ token: 'ONE_SLOT_30' });
      assert.equal(tokAfterDismiss.status, 'active');
      assert.equal(tokAfterDismiss.redeemedCount, 0);

      // User B reserves slot, then Razorpay sends payment.failed webhook -> reservation released again!
      const bCheckout = await request(app)
        .post('/api/subscription/checkout')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ plan: 'starter', billingCycle: 'monthly', token: 'ONE_SLOT_30' })
        .expect(201);

      const failPayload = JSON.stringify({
        event: 'payment.failed',
        created_at: Math.floor(Date.now() / 1000),
        payload: {
          payment: {
            entity: {
              id: 'pay_failed_1',
              subscription_id: bCheckout.body.data.subscriptionId,
              amount: 34930,
              currency: 'INR',
              status: 'failed',
              error_description: 'Card declined'
            }
          }
        }
      });

      await request(app)
        .post('/api/webhooks/razorpay')
        .set('x-razorpay-signature', signWebhookBody(failPayload))
        .set('x-razorpay-event-id', 'evt_pay_fail_1')
        .set('Content-Type', 'application/json')
        .send(failPayload)
        .expect(200);

      const tokAfterFail = await DiscountToken.findOne({ token: 'ONE_SLOT_30' });
      assert.equal(tokAfterFail.status, 'active');
      assert.equal(tokAfterFail.redeemedCount, 0);

      // Now User B retries checkout & activates via upfront subscription.authenticated webhook
      const bRetry = await request(app)
        .post('/api/subscription/checkout')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ plan: 'starter', billingCycle: 'monthly', token: 'ONE_SLOT_30' })
        .expect(201);

      const retrySubId = bRetry.body.data.subscriptionId;
      const nowSec = Math.floor(Date.now() / 1000);
      const authWebhookBody = JSON.stringify({
        event: 'subscription.authenticated',
        created_at: nowSec,
        payload: {
          subscription: {
            entity: {
              id: retrySubId,
              plan_id: TEST_RAZORPAY_PLANS.RAZORPAY_PLAN_STARTER_MONTHLY,
              status: 'authenticated',
              start_at: nowSec + 30 * 86400
            }
          },
          payment: {
            entity: {
              id: 'pay_auth_captured_1',
              subscription_id: retrySubId,
              amount: 34930,
              currency: 'INR',
              status: 'captured',
              created_at: nowSec
            }
          }
        }
      });

      await request(app)
        .post('/api/webhooks/razorpay')
        .set('x-razorpay-signature', signWebhookBody(authWebhookBody))
        .set('x-razorpay-event-id', 'evt_auth_capture_1')
        .set('Content-Type', 'application/json')
        .send(authWebhookBody)
        .expect(200);

      // Duplicate delivery of same webhook must be idempotent
      const dupRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('x-razorpay-signature', signWebhookBody(authWebhookBody))
        .set('x-razorpay-event-id', 'evt_auth_capture_1')
        .set('Content-Type', 'application/json')
        .send(authWebhookBody)
        .expect(200);
      assert.equal(dupRes.body.duplicate, true);

      assert.equal((await subscriptionService.getUserPlan(normalUserB._id)).plan.id, 'starter');

      // Active paid user B is protected from applying any discount token (even on another plan)
      await request(app)
        .post('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          token: 'SECOND_TRY_50',
          discountPercentage: 50,
          applicablePlans: ['growth'],
          durationType: 'fixed',
          durationDays: 30
        })
        .expect(201);

      const activeProtected = await request(app)
        .post('/api/subscription/checkout')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ plan: 'growth', billingCycle: 'monthly', token: 'SECOND_TRY_50' })
        .expect(409);
      assert.equal(activeProtected.body.code, 'EXISTING_PAID_SUBSCRIPTION');

      // Normal full-price Razorpay checkout WITHOUT token continues working seamlessly (Live Mode too)
      setupMockGateway('rzp_live_discount_test');
      const liveStatus = getRazorpayConfigStatus();
      assert.equal(liveStatus.checkoutConfigured, true);
      assert.equal(liveStatus.webhookConfigured, true);
      assert.equal(liveStatus.allPlansConfigured, true);
      assert.equal(liveStatus.testMode, false);

      const fullPriceRes = await request(app)
        .post('/api/subscription/checkout')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ plan: 'growth', billingCycle: 'monthly' })
        .expect(201);
      assert.equal(fullPriceRes.body.data.amountPaise, 99900);
      assert.equal(fullPriceRes.body.data.discountPercentage, 0);
      assert.equal(createCalls[0].addons, undefined);
      assert.equal(createCalls[0].start_at, undefined);

      // Integer paise helper rejects non-positive partial payable amounts cleanly
      assert.throws(
        () => calculateDiscountPricing({ plan: 'starter', billingCycle: 'monthly', discountPercentage: 101 }),
        /INVALID_DISCOUNT_PERCENTAGE|Invalid discount percentage/
      );
    });
  });
});
