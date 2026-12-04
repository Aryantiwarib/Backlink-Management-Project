import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import MediaAsset, { MEDIA_ASSET_PURPOSES } from '../models/MediaAsset.js';
import Article from '../models/Article.js';
import { PLANS, PLAN_KEYS } from '../config/plans.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { setS3ClientOverride, mediaStorageService } from '../services/mediaStorageService.js';
import { imageCreditService } from '../services/imageCreditService.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidPngBuffer(width, height, rgb = [16, 185, 129]) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

describe('LINKORA — Article Preview, Uncropped R2 Images & PDF Export Integration', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let savedEnv = {};

  let userA;
  let tokenA;
  let websiteA;
  let userB;
  let tokenB;

  let s3Objects = new Map();
  let simulateGetObjectError = false;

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
      Website.init(),
      Subscription.init(),
      UserUsage.init(),
      MediaAsset.init(),
      Article.init()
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
    setS3ClientOverride(null);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;

    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    savedEnv = {
      MEDIA_STORAGE_PROVIDER: process.env.MEDIA_STORAGE_PROVIDER,
      MEDIA_STORAGE_BUCKET: process.env.MEDIA_STORAGE_BUCKET,
      MEDIA_STORAGE_ENDPOINT: process.env.MEDIA_STORAGE_ENDPOINT,
      MEDIA_STORAGE_ACCESS_KEY_ID: process.env.MEDIA_STORAGE_ACCESS_KEY_ID,
      MEDIA_STORAGE_SECRET_ACCESS_KEY: process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY,
      MEDIA_PUBLIC_BASE_URL: process.env.MEDIA_PUBLIC_BASE_URL
    };

    process.env.MEDIA_STORAGE_PROVIDER = 'r2';
    process.env.MEDIA_STORAGE_BUCKET = 'linkora-test-media';
    process.env.MEDIA_STORAGE_ENDPOINT = 'https://mock-r2.cloudflarestorage.com';
    process.env.MEDIA_STORAGE_ACCESS_KEY_ID = 'mock-key';
    process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY = 'mock-secret';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-test.dev';

    s3Objects = new Map();
    simulateGetObjectError = false;
    setS3ClientOverride({
      send: async (cmd) => {
        const name = cmd?.constructor?.name || 'UnknownCommand';
        if (name === 'PutObjectCommand') {
          s3Objects.set(`${cmd.input.Bucket}/${cmd.input.Key}`, cmd.input.Body);
          return { ETag: '"mock-r2-etag"' };
        }
        if (name === 'GetObjectCommand') {
          if (simulateGetObjectError) {
            throw new Error('Simulated R2 GetObject outage');
          }
          const body = s3Objects.get(`${cmd.input.Bucket}/${cmd.input.Key}`);
          if (!body) throw new Error('Object not found in mock R2');
          return { Body: body };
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
      Website.deleteMany({}),
      Subscription.deleteMany({}),
      UserUsage.deleteMany({}),
      MediaAsset.deleteMany({}),
      Article.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Preview Author',
      email: 'preview-author@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    await Subscription.create({
      userId: userA._id,
      plan: PLANS[PLAN_KEYS.GROWTH].id,
      status: 'active'
    });
    tokenA = createAuthToken(userA._id);

    userB = await User.create({
      name: 'Other User',
      email: 'other-preview@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenB = createAuthToken(userB._id);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Preview Blog',
      domain: 'preview-blog.example',
      url: 'https://preview-blog.example',
      verificationToken: 'verify-preview-123'
    });
  });

  it('exports text-only and multi-page visual articles (portrait, landscape, square R2 images) to valid PDFs at 0 image credits', async () => {
    const initialBal = await imageCreditService.getBalance(userA._id);

    // 1. Text-only article with markdown headings, lists, and blockquotes
    const textArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Text-Only Editorial Guide to Crawl Budget',
      slug: 'crawl-budget-guide',
      articleType: 'standard',
      status: 'generated',
      primaryKeyword: 'crawl budget',
      secondaryKeywords: ['robots.txt', 'xml sitemaps'],
      introduction: 'Understanding **crawl budget** keeps large websites healthy.\n\n> Quality indexing starts with clean architecture.',
      sections: [
        {
          heading: 'Core Optimization Checklist',
          content: '- Remove duplicate parameter URLs\n- Consolidate redirect chains\n\n1. Audit server logs\n2. Submit focused sitemaps',
          order: 0,
          subsections: [
            {
              title: 'Log File Signals',
              content: 'Monitor status code trends weekly.'
            }
          ]
        }
      ],
      conclusion: 'Review crawl efficiency after every release.',
      faqs: [
        { question: 'Does crawl budget matter for small sites?', answer: 'Mostly for sites with thousands of URLs.' }
      ],
      metadata: {
        seoTitle: 'Crawl Budget Guide',
        metaDescription: 'A clear architectural walkthrough on managing search crawler efficiency.'
      },
      wordCount: 420
    });

    const textPdfRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${textArticle._id}/pdf`)
      .set('Authorization', `Bearer ${tokenA}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    assert.equal(textPdfRes.status, 200);
    assert.match(textPdfRes.headers['content-type'], /application\/pdf/);
    assert.match(textPdfRes.headers['content-disposition'], /crawl-budget-guide\.pdf/);
    assert.equal(textPdfRes.body.subarray(0, 5).toString('utf8'), '%PDF-');

    // 2. Multi-page Visual article with Portrait (40x100), Landscape (160x50), and Square (80x80) R2 PNGs
    const portraitAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(40, 100, [16, 185, 129]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE,
      altText: 'Portrait aspect ratio featured banner'
    });
    const landscapeAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(160, 50, [59, 130, 246]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE,
      altText: 'Landscape diagram'
    });
    const squareAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(80, 80, [245, 158, 11]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE,
      altText: 'Square matrix visual'
    });

    const longParagraph = Array.from({ length: 18 }, () =>
      'Technical search optimization requires consistent HTML semantics, fast rendering performance, clean canonical URLs, and well-structured internal linking hierarchies.'
    ).join(' ');

    const visualArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Visual Guide to Modern Technical SEO Architecture',
      slug: 'visual-technical-seo-guide',
      articleType: 'visual',
      status: 'ready_for_review',
      primaryKeyword: 'technical seo',
      featuredImage: {
        mediaAssetId: portraitAsset._id,
        imageUrl: portraitAsset.publicUrl,
        altText: 'Portrait featured illustration'
      },
      introduction: longParagraph,
      sections: [
        {
          heading: 'Section One: Landscape Data Flow',
          content: longParagraph,
          order: 0,
          mediaAssetId: landscapeAsset._id,
          imageUrl: landscapeAsset.publicUrl,
          imageAltText: 'Landscape data flow chart'
        },
        {
          heading: 'Section Two: Square Architecture Matrix',
          content: longParagraph,
          order: 1,
          mediaAssetId: squareAsset._id,
          imageUrl: squareAsset.publicUrl,
          imageAltText: 'Square matrix visual'
        },
        {
          heading: 'Section Three: Multi-Page Depth',
          content: longParagraph,
          order: 2
        }
      ],
      conclusion: 'Consistent visual documentation pairs cleanly with clean technical foundations.',
      faqs: [
        { question: 'Why export as PDF?', answer: 'PDF preserves complete article structure for offline editorial review.' }
      ],
      metadata: {
        metaDescription: 'Complete visual reference covering crawlability, internal linking, and page performance.'
      },
      wordCount: 950
    });

    const visualPdfRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${visualArticle._id}/pdf`)
      .set('Authorization', `Bearer ${tokenA}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    assert.equal(visualPdfRes.status, 200);
    assert.equal(visualPdfRes.body.subarray(0, 5).toString('utf8'), '%PDF-');
    const pdfText = visualPdfRes.body.toString('latin1');
    const pageMatches = pdfText.match(/\/Type \/Page\b/g) || [];
    assert.ok(pageMatches.length >= 2, `Expected multi-page PDF (>= 2 pages), got ${pageMatches.length}`);

    // Credit balance remains untouched after both PDF downloads
    const afterBal = await imageCreditService.getBalance(userA._id);
    assert.equal(afterBal.totalRemaining, initialBal.totalRemaining);
  });

  it('enforces authentication/ownership and returns clear error when R2 image load fails during PDF generation', async () => {
    const asset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(60, 60),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE
    });

    const article = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Protected PDF Article',
      slug: 'protected-pdf',
      articleType: 'visual',
      primaryKeyword: 'pdf test',
      featuredImage: { mediaAssetId: asset._id, imageUrl: asset.publicUrl, altText: 'Banner' },
      sections: [{ heading: 'Overview', content: 'Test section content', order: 0 }]
    });

    const unauth = await request(app).get(`/api/articles/${websiteA._id}/${article._id}/pdf`);
    assert.equal(unauth.status, 401);

    const crossUser = await request(app)
      .get(`/api/articles/${websiteA._id}/${article._id}/pdf`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossUser.status, 404);

    simulateGetObjectError = true;
    const errRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${article._id}/pdf`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(errRes.status, 502);
    assert.equal(errRes.body.code, 'PDF_IMAGE_LOAD_FAILED');
  });
});
