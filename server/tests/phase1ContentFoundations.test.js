import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import ImageCreditTransaction, {
  CREDIT_POOLS,
  CREDIT_TRANSACTION_STATUSES,
  CREDIT_TRANSACTION_TYPES
} from '../models/ImageCreditTransaction.js';
import MediaAsset, {
  MEDIA_ASSET_PURPOSES,
  MEDIA_ASSET_STATUSES
} from '../models/MediaAsset.js';
import {
  PLANS,
  CONSUMABLE_METRICS,
  CUMULATIVE_METRICS,
  getIncludedMonthlyImageCredits
} from '../config/plans.js';
import {
  getMediaStorageConfig,
  getMediaStorageStatus,
  isMediaStorageConfigured
} from '../config/mediaStorage.js';
import { imageCreditService } from '../services/imageCreditService.js';
import {
  mediaStorageService,
  setS3ClientOverride
} from '../services/mediaStorageService.js';
import {
  generateAndStoreImages,
  generateImageBinary,
  getImageGenerationConfig,
  setOpenAIClientOverride
} from '../services/openaiService.js';

describe('LINKORA — Content SEO Phase 1: Image Credits, S3/R2 Media Storage & OpenAI Images', () => {
  let mongoServer;
  let userA;
  let userB;
  let savedEnv = {};

  let s3Objects = new Map();
  let s3Commands = [];

  function installMockS3({ failPutCount = 0, alwaysFailPut = false } = {}) {
    s3Objects = new Map();
    s3Commands = [];
    let putFailuresRemaining = failPutCount;

    setS3ClientOverride({
      send: async (cmd) => {
        const name = cmd?.constructor?.name || 'UnknownCommand';
        s3Commands.push({ name, input: cmd.input });

        if (name === 'PutObjectCommand') {
          if (alwaysFailPut || putFailuresRemaining > 0) {
            putFailuresRemaining -= 1;
            throw new Error('Simulated S3 network timeout');
          }
          s3Objects.set(`${cmd.input.Bucket}/${cmd.input.Key}`, {
            body: cmd.input.Body,
            contentType: cmd.input.ContentType
          });
          return { ETag: '"mock-etag-12345"' };
        }

        if (name === 'DeleteObjectCommand') {
          s3Objects.delete(`${cmd.input.Bucket}/${cmd.input.Key}`);
          return {};
        }

        return {};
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
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Promise.all([
      User.init(),
      Subscription.init(),
      UserUsage.init(),
      ImageCreditTransaction.init(),
      MediaAsset.init()
    ]);
  });

  after(async () => {
    setS3ClientOverride(null);
    setOpenAIClientOverride(null);
    restoreEnv();
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    savedEnv = {
      MEDIA_STORAGE_PROVIDER: process.env.MEDIA_STORAGE_PROVIDER,
      MEDIA_STORAGE_BUCKET: process.env.MEDIA_STORAGE_BUCKET,
      MEDIA_STORAGE_REGION: process.env.MEDIA_STORAGE_REGION,
      MEDIA_STORAGE_ENDPOINT: process.env.MEDIA_STORAGE_ENDPOINT,
      MEDIA_STORAGE_ACCESS_KEY_ID: process.env.MEDIA_STORAGE_ACCESS_KEY_ID,
      MEDIA_STORAGE_SECRET_ACCESS_KEY: process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY,
      MEDIA_PUBLIC_BASE_URL: process.env.MEDIA_PUBLIC_BASE_URL,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      OPENAI_IMAGE_MODEL: process.env.OPENAI_IMAGE_MODEL,
      IMAGE_CREDITS_FREE_MONTHLY: process.env.IMAGE_CREDITS_FREE_MONTHLY,
      IMAGE_CREDITS_STARTER_MONTHLY: process.env.IMAGE_CREDITS_STARTER_MONTHLY
    };

    delete process.env.IMAGE_CREDITS_FREE_MONTHLY;
    delete process.env.IMAGE_CREDITS_STARTER_MONTHLY;

    process.env.MEDIA_STORAGE_PROVIDER = 'r2';
    process.env.MEDIA_STORAGE_BUCKET = 'linkora-test-media';
    process.env.MEDIA_STORAGE_REGION = 'auto';
    process.env.MEDIA_STORAGE_ENDPOINT = 'https://acct123.r2.cloudflarestorage.com';
    process.env.MEDIA_STORAGE_ACCESS_KEY_ID = 'mock_access_key';
    process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY = 'mock_secret_key';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-test.io';
    process.env.OPENAI_API_KEY = 'sk-mock-test-key';
    process.env.OPENAI_IMAGE_MODEL = 'gpt-image-1';

    installMockS3();
    setOpenAIClientOverride(null);

    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      UserUsage.deleteMany({}),
      ImageCreditTransaction.deleteMany({}),
      MediaAsset.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Content Author Alpha',
      email: 'author-a@linkora-test.io',
      password: 'hashed_password_1',
      role: 'user'
    });
    userB = await User.create({
      name: 'Content Author Beta',
      email: 'author-b@linkora-test.io',
      password: 'hashed_password_1',
      role: 'user'
    });
  });

  it('1. preserves existing plans.js prices, quotas, and metrics unchanged while resolving optional env image credits', () => {
    assert.equal(PLANS.free.pricing.monthly, 0);
    assert.equal(PLANS.starter.pricing.monthly, 499);
    assert.equal(PLANS.growth.pricing.monthly, 999);
    assert.equal(PLANS.agency.pricing.monthly, 2499);
    assert.deepEqual(CONSUMABLE_METRICS, [
      'seoAnalyses',
      'backlinkRows',
      'competitorAnalyses',
      'aiEmailGenerations',
      'bulkEmailRecipients'
    ]);
    assert.deepEqual(CUMULATIVE_METRICS, ['websites', 'campaigns', 'savedProspects']);

    assert.equal(getIncludedMonthlyImageCredits('free'), 0);
    assert.equal(getIncludedMonthlyImageCredits('starter'), 0);

    process.env.IMAGE_CREDITS_STARTER_MONTHLY = '25';
    assert.equal(getIncludedMonthlyImageCredits('starter'), 25);
  });

  it('2. deducts monthly included credits before purchased credits and maintains exact ledger', async () => {
    await imageCreditService.grantIncludedCredits({
      userId: userA._id,
      amount: 3,
      idempotencyKey: 'grant-inc-1'
    });
    await imageCreditService.grantPurchasedCredits({
      userId: userA._id,
      amount: 5,
      idempotencyKey: 'grant-pur-1'
    });

    const initialBal = await imageCreditService.getBalance(userA._id);
    assert.equal(initialBal.included.remaining, 3);
    assert.equal(initialBal.purchased.remaining, 5);
    assert.equal(initialBal.totalRemaining, 8);

    // Request 5 credits -> consumes ALL 3 included first + 2 purchased
    const res = await imageCreditService.reserveCredits({
      userId: userA._id,
      amount: 5,
      idempotencyKey: 'res-mixed-1'
    });
    assert.equal(res.reservation.creditPool, CREDIT_POOLS.MIXED);
    assert.equal(res.reservation.includedAmount, 3);
    assert.equal(res.reservation.purchasedAmount, 2);
    assert.equal(res.balance.included.remaining, 0);
    assert.equal(res.balance.included.reserved, 3);
    assert.equal(res.balance.purchased.remaining, 3);
    assert.equal(res.balance.purchased.reserved, 2);

    const conf = await imageCreditService.confirmReservation({
      reservationId: res.reservation._id,
      confirmedAmount: 5,
      idempotencyKey: 'conf-mixed-1'
    });
    assert.equal(conf.confirmed, true);
    assert.equal(conf.balance.included.used, 3);
    assert.equal(conf.balance.included.reserved, 0);
    assert.equal(conf.balance.included.remaining, 0);
    assert.equal(conf.balance.purchased.balance, 3);
    assert.equal(conf.balance.purchased.reserved, 0);
    assert.equal(conf.balance.purchased.remaining, 3);
    assert.equal(conf.balance.totalRemaining, 3);

    // Deduct remaining 3 purchased credits cleanly
    const res2 = await imageCreditService.reserveCredits({
      userId: userA._id,
      amount: 3,
      idempotencyKey: 'res-pur-only-1'
    });
    assert.equal(res2.reservation.creditPool, CREDIT_POOLS.PURCHASED);
    assert.equal(res2.reservation.includedAmount, 0);
    assert.equal(res2.reservation.purchasedAmount, 3);

    await imageCreditService.confirmReservation({
      reservationId: res2.reservation._id,
      idempotencyKey: 'conf-pur-only-1'
    });

    const finalBal = await imageCreditService.getBalance(userA._id);
    assert.equal(finalBal.totalRemaining, 0);
    assert.equal(finalBal.purchased.balance, 0);
    assert.equal(finalBal.included.used, 3);

    // Further reservation rejected cleanly without negative balance
    await assert.rejects(
      () => imageCreditService.reserveCredits({ userId: userA._id, amount: 1 }),
      (err) => err.code === 'INSUFFICIENT_IMAGE_CREDITS' && err.status === 403
    );

    const txs = await imageCreditService.getTransactions(userA._id);
    assert.ok(txs.some((t) => t.transactionType === CREDIT_TRANSACTION_TYPES.GRANT));
    assert.ok(txs.some((t) => t.transactionType === CREDIT_TRANSACTION_TYPES.PURCHASE));
    assert.ok(txs.some((t) => t.transactionType === CREDIT_TRANSACTION_TYPES.DEDUCTION));
  });

  it('3. handles duplicate idempotency keys, concurrent reservations without negative balances, and post-confirmation refunds', async () => {
    await imageCreditService.grantIncludedCredits({ userId: userA._id, amount: 2 });
    await imageCreditService.grantPurchasedCredits({ userId: userA._id, amount: 4 });

    // Duplicate grant/reserve/confirm keys never double-apply
    const dupRes1 = await imageCreditService.reserveCredits({
      userId: userA._id,
      amount: 2,
      idempotencyKey: 'dup-res-key'
    });
    const dupRes2 = await imageCreditService.reserveCredits({
      userId: userA._id,
      amount: 2,
      idempotencyKey: 'dup-res-key'
    });
    assert.equal(dupRes2.deduplicated, true);
    assert.equal(String(dupRes1.reservation._id), String(dupRes2.reservation._id));
    assert.equal((await imageCreditService.getBalance(userA._id)).totalRemaining, 4);

    // Concurrent race on remaining 4 credits: two parallel requests for 3 credits each
    const outcomes = await Promise.allSettled([
      imageCreditService.reserveCredits({ userId: userA._id, amount: 3, idempotencyKey: 'race-1' }),
      imageCreditService.reserveCredits({ userId: userA._id, amount: 3, idempotencyKey: 'race-2' })
    ]);
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'INSUFFICIENT_IMAGE_CREDITS');

    const midBal = await imageCreditService.getBalance(userA._id);
    assert.equal(midBal.totalRemaining, 1);
    assert.ok(midBal.included.remaining >= 0 && midBal.purchased.remaining >= 0);

    // Confirm first hold & verify negative adjustment protection
    const conf = await imageCreditService.confirmReservation({
      reservationId: dupRes1.reservation._id,
      confirmedAmount: 2
    });
    await assert.rejects(
      () => imageCreditService.adjustCredits({ userId: userA._id, creditPool: 'purchased', delta: -10 }),
      (err) => err.code === 'NEGATIVE_BALANCE_NOT_ALLOWED'
    );

    // Post-confirm refund restores balance cleanly and blocks over-refund
    const ref = await imageCreditService.refundConfirmedCredits({
      userId: userA._id,
      sourceTransactionId: conf.deductionTransaction._id,
      amount: 1,
      idempotencyKey: 'post-ref-1'
    });
    assert.equal(ref.refunded, true);
    assert.equal(ref.balance.totalRemaining, 2);

    await assert.rejects(
      () =>
        imageCreditService.refundConfirmedCredits({
          userId: userA._id,
          sourceTransactionId: conf.deductionTransaction._id,
          amount: 2
        }),
      (err) => err.code === 'REFUND_LIMIT_EXCEEDED'
    );
  });

  it('4. uploads binaries to S3/R2 persistently, rejects temporary OpenAI URLs, and cleans up S3 on DB write failures', async () => {
    const r2Status = getMediaStorageStatus();
    assert.equal(r2Status.provider, 'r2');
    assert.equal(r2Status.configured, true);

    process.env.MEDIA_STORAGE_PROVIDER = 's3';
    process.env.MEDIA_STORAGE_REGION = 'ap-south-1';
    delete process.env.MEDIA_PUBLIC_BASE_URL;
    const s3Cfg = getMediaStorageConfig();
    assert.equal(s3Cfg.provider, 's3');
    assert.equal(isMediaStorageConfigured(), true);

    // Restore R2 CDN mode and test retry-then-success S3 upload
    process.env.MEDIA_STORAGE_PROVIDER = 'r2';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-test.io';
    installMockS3({ failPutCount: 1 });

    const asset = await mediaStorageService.uploadImageBuffer({
      buffer: Buffer.from('fake-png-bytes-12345'),
      mimeType: 'image/png',
      userId: userA._id,
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE,
      altText: 'Technical SEO diagram'
    });
    assert.equal(asset.status, MEDIA_ASSET_STATUSES.READY);
    assert.ok(asset.publicUrl.startsWith('https://cdn.linkora-test.io/linkora/'));
    assert.equal(s3Objects.size, 1);

    // MediaAsset model strictly refuses temporary OpenAI URLs
    await assert.rejects(
      () =>
        MediaAsset.create({
          userId: userA._id,
          provider: 'r2',
          bucket: 'linkora-test-media',
          storageKey: 'bad/key.png',
          publicUrl: 'https://oaidalleapiprodscus.blob.core.windows.net/private/temp.png',
          mimeType: 'image/png',
          sizeBytes: 123,
          sha256: 'abc'
        }),
      /temporary OpenAI URL/i
    );

    // Orphan S3 cleanup when MongoDB create fails after PutObject succeeds
    const origCreate = MediaAsset.create.bind(MediaAsset);
    MediaAsset.create = async () => {
      throw new Error('Simulated MongoDB outage during MediaAsset insert');
    };
    try {
      await assert.rejects(
        () =>
          mediaStorageService.uploadImageBuffer({
            buffer: Buffer.from('orphan-cleanup-bytes'),
            mimeType: 'image/webp',
            userId: userA._id
          }),
        /Simulated MongoDB outage/
      );
      // Original uploaded asset remains intact; orphaned second upload deleted cleanly
      assert.equal(s3Objects.size, 1);
    } finally {
      MediaAsset.create = origCreate;
    }

    // Tenant isolation on deleteMediaAsset
    await assert.rejects(
      () => mediaStorageService.deleteMediaAsset({ assetId: asset._id, userId: userB._id }),
      (err) => err.code === 'MEDIA_ASSET_NOT_FOUND'
    );

    const del = await mediaStorageService.deleteMediaAsset({ assetId: asset._id, userId: userA._id });
    assert.equal(del.deleted, true);
    assert.equal(s3Objects.size, 0);
  });

  it('5. orchestrates OpenAI image generation (b64 & timeout/error handling), refunds full failures, and settles partial batch failures accurately', async () => {
    const imgCfg = getImageGenerationConfig();
    assert.equal(imgCfg.model, 'gpt-image-1');

    // Grant 1 included + 4 purchased = 5 total credits
    await imageCreditService.grantIncludedCredits({ userId: userA._id, amount: 1 });
    await imageCreditService.grantPurchasedCredits({ userId: userA._id, amount: 4 });

    // Case A: Full failure (OpenAI 429 rate limit) -> 100% credits refunded!
    setOpenAIClientOverride({
      images: {
        generate: async () => {
          const e = new Error('Rate limit reached');
          e.status = 429;
          throw e;
        }
      }
    });

    await assert.rejects(
      () =>
        generateAndStoreImages({
          userId: userA._id,
          idempotencyKey: 'batch-fail-all',
          requests: [
            { prompt: 'Hero banner for SEO guide', purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE },
            { prompt: 'Cluster chart diagram', purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE }
          ]
        }),
      (err) => err.code === 'OPENAI_RATE_LIMIT' && err.creditsRefunded === 2
    );

    const afterFullFail = await imageCreditService.getBalance(userA._id);
    assert.equal(afterFullFail.included.remaining, 1);
    assert.equal(afterFullFail.purchased.remaining, 4);
    assert.equal(afterFullFail.totalRemaining, 5);
    assert.equal(s3Objects.size, 0);

    // Case B: Partial batch failure (3 requested: #1 & #3 succeed, #2 fails on OpenAI error)
    // Included=1 + Purchased=3 were reserved (4 total); 2 succeeded -> 1 included + 1 purchased charged; 2 purchased refunded!
    let callIdx = 0;
    setOpenAIClientOverride({
      images: {
        generate: async ({ prompt }) => {
          callIdx += 1;
          if (callIdx === 2) {
            throw new Error('Content safety rejection on section 2');
          }
          return {
            data: [
              {
                b64_json: Buffer.from(`png-binary-${prompt}`).toString('base64'),
                revised_prompt: `Refined: ${prompt}`
              }
            ]
          };
        }
      }
    });

    const partialResult = await generateAndStoreImages({
      userId: userA._id,
      idempotencyKey: 'batch-partial-1',
      requests: [
        { prompt: 'Featured cover', purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE, altText: 'Cover' },
        { prompt: 'Broken middle image', purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE },
        { prompt: 'Conclusion chart', purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE, altText: 'Chart' }
      ]
    });

    assert.equal(partialResult.partialSuccess, true);
    assert.equal(partialResult.assets.length, 2);
    assert.equal(partialResult.failures.length, 1);
    assert.equal(partialResult.creditsCharged, 2);
    assert.equal(partialResult.creditsRefunded, 1);
    assert.equal(partialResult.reservation.status, CREDIT_TRANSACTION_STATUSES.PARTIALLY_CONFIRMED);
    assert.equal(partialResult.balance.included.used, 1);
    assert.equal(partialResult.balance.included.remaining, 0);
    // Out of 4 purchased initially: 1 consumed, 1 reserved-but-refunded -> 3 purchased remaining!
    assert.equal(partialResult.balance.purchased.remaining, 3);
    assert.equal(partialResult.balance.totalRemaining, 3);
    assert.equal(s3Objects.size, 2);

    // Replaying exact same idempotencyKey returns cached assets with zero extra charge
    const replayResult = await generateAndStoreImages({
      userId: userA._id,
      idempotencyKey: 'batch-partial-1',
      requests: [
        { prompt: 'Featured cover', purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE },
        { prompt: 'Broken middle image', purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE },
        { prompt: 'Conclusion chart', purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE }
      ]
    });
    assert.equal(replayResult.deduplicated, true);
    assert.equal(replayResult.assets.length, 2);
    assert.equal((await imageCreditService.getBalance(userA._id)).totalRemaining, 3);

    // Direct binary wrapper handles DALL-E fallback response cleanly (never sends unsupported GPT params)
    let capturedArgs = null;
    setOpenAIClientOverride({
      images: {
        generate: async (body) => {
          capturedArgs = body;
          return {
            data: [{ b64_json: Buffer.from('dalle-bytes').toString('base64') }]
          };
        }
      }
    });
    const bin = await generateImageBinary({
      prompt: 'Minimal SaaS diagram',
      model: 'dall-e-3',
      style: 'vivid'
    });
    assert.equal(capturedArgs.response_format, 'b64_json');
    assert.equal(capturedArgs.style, 'vivid');
    assert.equal(bin.buffer.toString(), 'dalle-bytes');
  });
});
