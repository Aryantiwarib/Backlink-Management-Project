import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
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
import DiscountToken from '../models/DiscountToken.js';
import DiscountTokenRedemption from '../models/DiscountTokenRedemption.js';
import DiscountTokenAuditLog from '../models/DiscountTokenAuditLog.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { usageService } from '../services/usageService.js';
import { subscriptionService } from '../services/subscriptionService.js';
import { runComplimentaryExpirySweep } from '../services/discountTokenScheduler.js';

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

    // Partial discount (<100%) rejected cleanly for complimentary bypass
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
      .send({ token: 'HALF_OFF_50', plan: 'growth' })
      .expect(400);
    assert.equal(partialRes.body.code, 'PARTIAL_DISCOUNT_UNSUPPORTED');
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
});
