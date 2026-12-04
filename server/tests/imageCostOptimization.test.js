import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import MediaAsset, { MEDIA_ASSET_PURPOSES } from '../models/MediaAsset.js';
import ImageCreditTransaction from '../models/ImageCreditTransaction.js';
import { imageCreditService } from '../services/imageCreditService.js';
import { mediaStorageService, setS3ClientOverride } from '../services/mediaStorageService.js';
import {
  estimateImageGenerationCostUsd,
  generateAndStoreImages,
  generateImageBinary,
  getImageGenerationConfig,
  setOpenAIClientOverride
} from '../services/openaiService.js';

describe('LINKORA — Image Generation Cost Optimization & Usage Tracking (Mocked OpenAI/S3 + MongoMemoryServer)', () => {
  let mongoServer;
  let user;
  let savedEnv = {};
  let s3Objects = new Map();

  before(async () => {
    mongoServer = await MongoMemoryServer.create({
      replSet: { count: 1 }
    });
    await mongoose.connect(mongoServer.getUri());
    await Promise.all([
      User.init(),
      Subscription.init(),
      UserUsage.init(),
      MediaAsset.init(),
      ImageCreditTransaction.init()
    ]);
  });

  after(async () => {
    setS3ClientOverride(null);
    setOpenAIClientOverride(null);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    savedEnv = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      OPENAI_IMAGE_MODEL: process.env.OPENAI_IMAGE_MODEL,
      OPENAI_IMAGE_QUALITY: process.env.OPENAI_IMAGE_QUALITY,
      OPENAI_IMAGE_SIZE: process.env.OPENAI_IMAGE_SIZE,
      OPENAI_IMAGE_FORMAT: process.env.OPENAI_IMAGE_FORMAT,
      MEDIA_STORAGE_PROVIDER: process.env.MEDIA_STORAGE_PROVIDER,
      MEDIA_STORAGE_BUCKET: process.env.MEDIA_STORAGE_BUCKET,
      MEDIA_STORAGE_ENDPOINT: process.env.MEDIA_STORAGE_ENDPOINT,
      MEDIA_STORAGE_ACCESS_KEY_ID: process.env.MEDIA_STORAGE_ACCESS_KEY_ID,
      MEDIA_STORAGE_SECRET_ACCESS_KEY: process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY,
      MEDIA_PUBLIC_BASE_URL: process.env.MEDIA_PUBLIC_BASE_URL
    };

    delete process.env.OPENAI_IMAGE_MODEL;
    delete process.env.OPENAI_IMAGE_QUALITY;
    delete process.env.OPENAI_IMAGE_SIZE;
    delete process.env.OPENAI_IMAGE_FORMAT;

    process.env.OPENAI_API_KEY = 'sk-mock-cost-test';
    process.env.MEDIA_STORAGE_PROVIDER = 'r2';
    process.env.MEDIA_STORAGE_BUCKET = 'linkora-test-media';
    process.env.MEDIA_STORAGE_ENDPOINT = 'https://mock-r2.cloudflarestorage.com';
    process.env.MEDIA_STORAGE_ACCESS_KEY_ID = 'mock-key';
    process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY = 'mock-secret';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-test.dev';

    s3Objects = new Map();
    setS3ClientOverride({
      send: async (cmd) => {
        const name = cmd?.constructor?.name || 'Unknown';
        if (name === 'PutObjectCommand') {
          s3Objects.set(`${cmd.input.Bucket}/${cmd.input.Key}`, cmd.input.Body);
          return { ETag: '"mock-etag"' };
        }
        if (name === 'DeleteObjectCommand') {
          s3Objects.delete(`${cmd.input.Bucket}/${cmd.input.Key}`);
          return {};
        }
        return {};
      }
    });

    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      UserUsage.deleteMany({}),
      MediaAsset.deleteMany({}),
      ImageCreditTransaction.deleteMany({})
    ]);

    user = await User.create({
      name: 'Cost Test Author',
      email: 'cost-author@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
  });

  it('defaults to gpt-image-2.5-flare + low quality, uploads to R2, and records usage + estimated cost accurately', async () => {
    const cfg = getImageGenerationConfig();
    assert.equal(cfg.model, 'gpt-image-2.5-flare');
    assert.equal(cfg.quality, 'low');
    assert.equal(cfg.size, '1024x1024');
    assert.equal(cfg.outputFormat, 'png');

    let capturedBody = null;
    setOpenAIClientOverride({
      images: {
        generate: async (body) => {
          capturedBody = body;
          return {
            created: 1796376896,
            quality: 'low',
            size: '1024x1024',
            output_format: 'png',
            usage: {
              input_tokens: 16,
              input_tokens_details: { image_tokens: 0, text_tokens: 16 },
              output_tokens: 196,
              output_tokens_details: { image_tokens: 196, text_tokens: 0 },
              total_tokens: 212
            },
            data: [{ b64_json: Buffer.from('mock-low-quality-flare-png').toString('base64') }]
          };
        }
      }
    });

    // Free user gets 2 monthly credits automatically
    const initialBal = await imageCreditService.getBalance(user._id);
    assert.equal(initialBal.totalRemaining, 2);

    const res = await generateAndStoreImages({
      userId: user._id,
      idempotencyKey: 'cost-flare-1',
      requests: [{ prompt: 'Geometric SaaS workflow chart', purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE }]
    });

    assert.equal(capturedBody.model, 'gpt-image-2.5-flare');
    assert.equal(capturedBody.quality, 'low');
    assert.equal(capturedBody.size, '1024x1024');
    assert.equal(capturedBody.output_format, 'png');
    assert.equal(res.assets.length, 1);
    assert.equal(res.creditsCharged, 1);
    assert.equal(res.balance.totalRemaining, 1);
    assert.equal(s3Objects.size, 1);

    // Exact cost math: 16 * $5/1M + 196 * $30/1M = $0.00008 + $0.00588 = $0.00596
    assert.equal(res.generationMetrics.model, 'gpt-image-2.5-flare');
    assert.equal(res.generationMetrics.quality, 'low');
    assert.equal(res.generationMetrics.size, '1024x1024');
    assert.equal(res.generationMetrics.requestedCount, 1);
    assert.equal(res.generationMetrics.generatedCount, 1);
    assert.equal(res.generationMetrics.usage.totalTokens, 212);
    assert.equal(res.generationMetrics.estimatedCostUsd, 0.00596);

    const savedAsset = await MediaAsset.findById(res.assets[0]._id).lean();
    assert.equal(savedAsset.aiMetadata.model, 'gpt-image-2.5-flare');
    assert.equal(savedAsset.aiMetadata.quality, 'low');
    assert.equal(savedAsset.aiMetadata.usage.outputTokens, 196);
    assert.equal(savedAsset.aiMetadata.estimatedCostUsd, 0.00596);
  });

  it('never invents cost when usage is absent and returns explicit error without silent fallback if model is unavailable', async () => {
    const missingUsageCost = estimateImageGenerationCostUsd({
      model: 'gpt-image-2.5-flare',
      usage: null
    });
    assert.equal(missingUsageCost.estimatedCostUsd, null);

    setOpenAIClientOverride({
      images: {
        generate: async () => {
          const e = new Error('The model `gpt-image-2.5-flare` does not exist or you do not have access.');
          e.status = 404;
          throw e;
        }
      }
    });

    await assert.rejects(
      () => generateImageBinary({ prompt: 'Test unavailable model' }),
      (err) => err.code === 'OPENAI_IMAGE_MODEL_UNAVAILABLE' && err.status === 404
    );

    // Full batch failure releases reserved credits cleanly
    await assert.rejects(
      () =>
        generateAndStoreImages({
          userId: user._id,
          idempotencyKey: 'fail-release-flare',
          requests: [{ prompt: 'Should release credit on model error' }]
        }),
      (err) => err.code === 'OPENAI_IMAGE_MODEL_UNAVAILABLE' && err.creditsRefunded === 1
    );
    assert.equal((await imageCreditService.getBalance(user._id)).totalRemaining, 2);
  });

  it('handles partial batch generation cleanly and charges 0 credits for manual user image uploads', async () => {
    // Give user 5 purchased credits for 7 total
    await imageCreditService.grantPurchasedCredits({
      userId: user._id,
      amount: 5,
      idempotencyKey: 'grant-for-partial-cost-test'
    });

    // User-uploaded image directly to R2 via mediaStorageService consumes ZERO image credits
    const uploadedAsset = await mediaStorageService.uploadImageBuffer({
      buffer: Buffer.from('user-uploaded-custom-banner'),
      mimeType: 'image/png',
      userId: user._id,
      purpose: MEDIA_ASSET_PURPOSES.GENERAL,
      altText: 'User custom upload'
    });
    assert.ok(uploadedAsset.publicUrl.startsWith('https://cdn.linkora-test.dev/'));
    assert.equal(uploadedAsset.creditTransactionId, null);
    assert.equal((await imageCreditService.getBalance(user._id)).totalRemaining, 7);

    // Partial batch: 2 requested, #1 succeeds, #2 fails -> 1 credit deducted, 1 credit refunded
    let count = 0;
    setOpenAIClientOverride({
      images: {
        generate: async () => {
          count += 1;
          if (count === 2) {
            const err = new Error('Simulated transient failure on second slot');
            err.status = 500;
            throw err;
          }
          return {
            usage: { input_tokens: 20, output_tokens: 180, total_tokens: 200 },
            data: [{ b64_json: Buffer.from('partial-slot-1').toString('base64') }]
          };
        }
      }
    });

    const partialRes = await generateAndStoreImages({
      userId: user._id,
      idempotencyKey: 'cost-partial-2',
      requests: [{ prompt: 'Image slot 1' }, { prompt: 'Image slot 2' }]
    });
    assert.equal(partialRes.partialSuccess, true);
    assert.equal(partialRes.creditsCharged, 1);
    assert.equal(partialRes.creditsRefunded, 1);
    assert.equal(partialRes.balance.totalRemaining, 6);
    assert.equal(partialRes.generationMetrics.requestedCount, 2);
    assert.equal(partialRes.generationMetrics.generatedCount, 1);
    assert.equal(partialRes.generationMetrics.usage.outputTokens, 180);
  });
});
