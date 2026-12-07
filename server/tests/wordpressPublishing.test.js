import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Subscription from '../models/Subscription.js';
import MediaAsset, { MEDIA_ASSET_PURPOSES } from '../models/MediaAsset.js';
import Article, { ARTICLE_STATUSES } from '../models/Article.js';
import WordPressConnection, {
  WORDPRESS_CONNECTION_STATUSES
} from '../models/WordPressConnection.js';
import WordPressPublishLog from '../models/WordPressPublishLog.js';
import { PLANS, PLAN_KEYS } from '../config/plans.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { encryptWordPressSecret } from '../utils/crypto.js';
import { setS3ClientOverride, mediaStorageService } from '../services/mediaStorageService.js';
import { imageCreditService } from '../services/imageCreditService.js';
import { setWordPressTestOverrides } from '../services/wordpress/wordpressConnectionService.js';
import { setWordPressPublishTestOverrides } from '../services/wordpress/wordpressPublishingService.js';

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
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function makeJsonResponse(status, body, headers = {}) {
  return {
    status,
    headers: {
      get: (k) => headers[String(k || '').toLowerCase()] ?? headers[k] ?? null
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

describe('LINKORA — Phase 4 Batch 2: WordPress Article Publishing (Mocked WP REST API + R2 + MongoMemoryServer)', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let origWpKey;
  let savedEnv = {};

  let userA;
  let tokenA;
  let websiteA;
  let connA;
  let userB;
  let tokenB;

  let s3Objects = new Map();
  const RAW_WP_APP_PASS = 'wp-secret-app-pass-9876-wxyz';

  before(async () => {
    mongoServer = await MongoMemoryServer.create({
      replSet: { count: 1 }
    });
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    origWpKey = process.env.WORDPRESS_ENCRYPTION_KEY;
    process.env.MONGODB_URI = uri;
    process.env.WORDPRESS_ENCRYPTION_KEY = 'batch2-wp-test-encryption-key-32bytes!';

    await mongoose.connect(uri);
    await Promise.all([
      User.init(),
      Website.init(),
      Subscription.init(),
      MediaAsset.init(),
      Article.init(),
      WordPressConnection.init(),
      WordPressPublishLog.init()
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
    setWordPressTestOverrides({ httpFetcher: null, dnsResolver: null });
    setWordPressPublishTestOverrides({ imageLoader: null });
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (origWpKey === undefined) delete process.env.WORDPRESS_ENCRYPTION_KEY;
    else process.env.WORDPRESS_ENCRYPTION_KEY = origWpKey;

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
    process.env.MEDIA_STORAGE_BUCKET = 'linkora-wp-pub-test';
    process.env.MEDIA_STORAGE_ENDPOINT = 'https://mock-r2.cloudflarestorage.com';
    process.env.MEDIA_STORAGE_ACCESS_KEY_ID = 'mock-key';
    process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY = 'mock-secret';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-test.dev';
    process.env.WORDPRESS_ENCRYPTION_KEY = 'batch2-wp-test-encryption-key-32bytes!';

    s3Objects = new Map();
    setS3ClientOverride({
      send: async (cmd) => {
        const name = cmd?.constructor?.name || 'UnknownCommand';
        if (name === 'PutObjectCommand') {
          s3Objects.set(`${cmd.input.Bucket}/${cmd.input.Key}`, cmd.input.Body);
          return { ETag: '"mock-r2-etag"' };
        }
        if (name === 'GetObjectCommand') {
          const body = s3Objects.get(`${cmd.input.Bucket}/${cmd.input.Key}`);
          if (!body) throw new Error('R2 object missing');
          return { Body: body };
        }
        if (name === 'DeleteObjectCommand') {
          s3Objects.delete(`${cmd.input.Bucket}/${cmd.input.Key}`);
          return {};
        }
        return {};
      }
    });

    setWordPressPublishTestOverrides({ imageLoader: null });
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: null
    });

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      Subscription.deleteMany({}),
      MediaAsset.deleteMany({}),
      Article.deleteMany({}),
      WordPressConnection.deleteMany({}),
      WordPressPublishLog.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Publisher Alice',
      email: 'alice-pub@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    await Subscription.create({
      userId: userA._id,
      plan: PLANS[PLAN_KEYS.GROWTH].id,
      status: 'active'
    });
    tokenA = createAuthToken(userA._id);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Alice Publishing Site',
      domain: 'alicepress.example',
      url: 'https://alicepress.example',
      verificationToken: 'verify-pub-123'
    });

    connA = await WordPressConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Alice WordPress Site',
      websiteUrl: 'https://alicepress.example',
      wordpressUsername: 'alice_editor',
      encryptedApplicationPassword: encryptWordPressSecret(RAW_WP_APP_PASS),
      connectionStatus: WORDPRESS_CONNECTION_STATUSES.CONNECTED
    });

    userB = await User.create({
      name: 'Bob Unauthorized',
      email: 'bob-pub@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenB = createAuthToken(userB._id);
  });

  it('1-7: publishes Draft & Published articles with featured/section R2 media (0 credits), transfers supported SEO meta cleanly, updates existing post without duplicates, and honors idempotency', async () => {
    const initialBal = await imageCreditService.getBalance(userA._id);

    const featuredAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(120, 60, [16, 185, 129]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE,
      altText: 'Featured solar architecture diagram'
    });

    const sectionAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(80, 80, [59, 130, 246]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE,
      altText: 'Inverter wiring blueprint'
    });

    const article = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Enterprise Solar Microgrid Blueprint',
      slug: 'enterprise-solar-microgrid',
      articleType: 'visual',
      status: ARTICLE_STATUSES.READY_FOR_REVIEW,
      primaryKeyword: 'solar microgrid',
      featuredImage: {
        mediaAssetId: featuredAsset._id,
        imageUrl: featuredAsset.publicUrl,
        altText: 'Featured solar architecture diagram'
      },
      introduction: 'Solar microgrids provide resilient localized clean power.',
      sections: [
        {
          heading: 'Inverter Architecture & Wiring',
          content: '- Use UL-listed hybrid inverters\n- Segregate critical load subpanels',
          order: 0,
          mediaAssetId: sectionAsset._id,
          imageUrl: sectionAsset.publicUrl,
          imageAltText: 'Inverter wiring blueprint'
        }
      ],
      conclusion: 'Measure load profiles carefully before sizing storage.',
      metadata: {
        seoTitle: 'Enterprise Solar Microgrid Guide (2026)',
        metaDescription: 'Practical blueprint for designing enterprise solar microgrids with battery storage.',
        slug: 'enterprise-solar-microgrid'
      }
    });

    // Stateful mock WordPress REST API with Rank Math SEO meta registered
    let wpPostSeq = 500;
    let wpMediaSeq = 100;
    const createdPosts = new Map();
    const wpCalls = [];

    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, opts = {}) => {
        wpCalls.push({ method: opts.method || 'GET', url });

        if (url === 'https://alicepress.example/wp-json/') {
          return makeJsonResponse(200, {
            name: 'Alice Press',
            namespaces: ['wp/v2', 'rankmath/v1']
          });
        }

        if (url === 'https://alicepress.example/wp-json/wp/v2/posts' && opts.method === 'OPTIONS') {
          return makeJsonResponse(200, {
            schema: {
              properties: {
                meta: {
                  properties: {
                    rank_math_title: { type: 'string' },
                    rank_math_description: { type: 'string' },
                    rank_math_focus_keyword: { type: 'string' }
                  }
                }
              }
            }
          });
        }

        if (url === 'https://alicepress.example/wp-json/wp/v2/media' && opts.method === 'POST') {
          wpMediaSeq += 1;
          return makeJsonResponse(201, {
            id: wpMediaSeq,
            source_url: `https://alicepress.example/wp-content/uploads/2026/12/img-${wpMediaSeq}.png`
          });
        }

        if (url.match(/\/wp\/v2\/media\/\d+$/) && opts.method === 'POST') {
          return makeJsonResponse(200, { id: Number(url.split('/').pop()) });
        }

        if (url === 'https://alicepress.example/wp-json/wp/v2/posts' && opts.method === 'POST') {
          const payload = JSON.parse(opts.body);
          wpPostSeq += 1;
          const post = {
            id: wpPostSeq,
            status: payload.status,
            slug: payload.slug,
            link: `https://alicepress.example/${payload.slug}/`,
            featured_media: payload.featured_media || 0,
            meta: payload.meta || {},
            content_rendered: payload.content
          };
          createdPosts.set(wpPostSeq, post);
          return makeJsonResponse(201, post);
        }

        const updateMatch = url.match(/\/wp\/v2\/posts\/(\d+)$/);
        if (updateMatch && opts.method === 'POST') {
          const id = Number(updateMatch[1]);
          const existing = createdPosts.get(id);
          if (!existing) {
            return makeJsonResponse(404, { code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
          }
          const payload = JSON.parse(opts.body);
          const updated = {
            ...existing,
            status: payload.status,
            slug: payload.slug,
            link: `https://alicepress.example/${payload.slug}/`,
            featured_media: payload.featured_media || existing.featured_media,
            meta: payload.meta || existing.meta,
            content_rendered: payload.content
          };
          createdPosts.set(id, updated);
          return makeJsonResponse(200, updated);
        }

        return makeJsonResponse(404, {});
      }
    });

    // Case 1 & 3 & 5: Publish as DRAFT with featured + section image + Rank Math SEO meta
    const draftRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: String(connA._id),
        wpStatus: 'draft',
        includeFeaturedImage: true,
        idempotencyKey: 'wp-key-draft-1'
      });

    assert.equal(draftRes.status, 200);
    assert.equal(draftRes.body.publishResult.wpStatus, 'draft');
    assert.equal(draftRes.body.publishResult.operationType, 'create');
    assert.equal(draftRes.body.publishResult.postId, 501);
    assert.equal(draftRes.body.publishResult.featuredMediaId, 101);
    assert.equal(draftRes.body.publishResult.sectionImagesUploaded, 1);
    assert.equal(draftRes.body.publishResult.seoMetadataReport.detectedPlugin, 'rank_math');
    assert.ok(draftRes.body.publishResult.seoMetadataReport.transferred.some((t) => t.includes('seoTitle')));
    assert.ok(draftRes.body.publishResult.seoMetadataReport.transferred.some((t) => t.includes('metaDescription')));
    assert.equal(createdPosts.size, 1);

    // Credentials never leaked in response
    assert.equal(JSON.stringify(draftRes.body).includes(RAW_WP_APP_PASS), false);

    // Zero credits consumed during WordPress publishing
    const afterBal = await imageCreditService.getBalance(userA._id);
    assert.equal(afterBal.totalRemaining, initialBal.totalRemaining);

    // Case 7 (Idempotency): Retrying identical idempotencyKey returns deduplicated result & creates 0 extra posts
    const dedupRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: String(connA._id),
        wpStatus: 'draft',
        idempotencyKey: 'wp-key-draft-1'
      });
    assert.equal(dedupRes.status, 200);
    assert.equal(dedupRes.body.deduplicated, true);
    assert.equal(createdPosts.size, 1);

    // Case 2 & 6 & 7: Publish again cleanly -> updates existing Post #501 to 'publish' (NO duplicate created!)
    const updateRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: String(connA._id),
        title: 'Enterprise Solar Microgrid Blueprint — Updated',
        slug: 'enterprise-solar-microgrid-updated',
        wpStatus: 'publish',
        includeFeaturedImage: false,
        idempotencyKey: 'wp-key-publish-update-2'
      });

    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.publishResult.operationType, 'update');
    assert.equal(updateRes.body.publishResult.postId, 501);
    assert.equal(updateRes.body.publishResult.wpStatus, 'publish');
    assert.equal(createdPosts.size, 1);
    assert.equal(updateRes.body.article.status, ARTICLE_STATUSES.PUBLISHED);
    assert.equal(updateRes.body.article.wordpressPublishing.postId, 501);

    // History log recorded create + update
    const histRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${article._id}/wordpress-history`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body.history.length, 2);
    assert.equal(histRes.body.history[0].operationType, 'update');
    assert.equal(histRes.body.history[1].operationType, 'create');

    // Edge check: If previously linked WP post was deleted on WordPress (404), fail clearly with WP_EXISTING_POST_NOT_FOUND
    createdPosts.delete(501);
    const deletedWpPostRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: String(connA._id),
        wpStatus: 'publish',
        idempotencyKey: 'wp-key-missing-501'
      });
    assert.equal(deletedWpPostRes.status, 422);
    assert.equal(deletedWpPostRes.body.code, 'WP_EXISTING_POST_NOT_FOUND');

    // Explicit publishAsNewPost creates Post #502 when requested
    const newPostRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: String(connA._id),
        wpStatus: 'publish',
        publishAsNewPost: true,
        idempotencyKey: 'wp-key-new-502'
      });
    assert.equal(newPostRes.status, 200);
    assert.equal(newPostRes.body.publishResult.operationType, 'create');
    assert.equal(newPostRes.body.publishResult.postId, 502);
  });

  it('4 & 5: publishes article without featured image cleanly and honestly reports unavailable SEO plugin meta when REST schema lacks SEO fields', async () => {
    const plainArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Standard Text Article Without Media',
      slug: 'standard-text-only',
      articleType: 'standard',
      primaryKeyword: 'technical seo',
      introduction: 'Clean semantic structure helps crawlers.',
      sections: [{ heading: 'Crawl Budget Basics', content: 'Keep redirects clean.', order: 0 }],
      conclusion: 'Audit sitemaps monthly.',
      metadata: {
        seoTitle: 'Custom SEO Title Not Supported Without Plugin',
        metaDescription: 'Meta description saved into WordPress excerpt when SEO plugin REST meta is absent.'
      }
    });

    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, opts = {}) => {
        if (url.endsWith('/wp-json/')) {
          return makeJsonResponse(200, { name: 'Vanilla WP', namespaces: ['wp/v2'] });
        }
        if (url.endsWith('/wp-json/wp/v2/posts') && opts.method === 'OPTIONS') {
          return makeJsonResponse(200, { schema: { properties: { meta: { properties: {} } } } });
        }
        if (url.endsWith('/wp-json/wp/v2/posts') && opts.method === 'POST') {
          const payload = JSON.parse(opts.body);
          assert.equal(payload.featured_media, undefined);
          return makeJsonResponse(201, {
            id: 700,
            status: payload.status,
            slug: payload.slug,
            link: `https://alicepress.example/${payload.slug}/`,
            featured_media: 0
          });
        }
        return makeJsonResponse(404, {});
      }
    });

    const res = await request(app)
      .post(`/api/articles/${websiteA._id}/${plainArticle._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: String(connA._id),
        wpStatus: 'publish'
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.publishResult.featuredMediaId, null);
    assert.equal(res.body.publishResult.seoMetadataReport.detectedPlugin, 'none');
    assert.ok(res.body.publishResult.seoMetadataReport.transferred.includes('slug'));
    assert.ok(
      res.body.publishResult.seoMetadataReport.unavailable.some((u) => u.startsWith('seoTitle'))
    );
    assert.ok(
      res.body.publishResult.seoMetadataReport.unavailable.some((u) => u.startsWith('metaDescription'))
    );
  });

  it('8-13: handles invalid WP credentials, disconnected connection, API timeout/outage, failed media upload without creating orphan posts, ownership isolation, and secret redaction', async () => {
    const featuredAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(50, 50, [245, 158, 11]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE
    });

    const article = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Failure Path Verification Article',
      slug: 'failure-path-test',
      articleType: 'visual',
      primaryKeyword: 'security',
      featuredImage: {
        mediaAssetId: featuredAsset._id,
        imageUrl: featuredAsset.publicUrl,
        altText: 'Security banner'
      },
      sections: [{ heading: 'Overview', content: 'Testing edge failures.', order: 0 }]
    });

    // 11. Failed media upload must fail BEFORE creating any WordPress post
    let wpPostCreateAttempted = false;
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, opts = {}) => {
        if (url.endsWith('/wp-json/wp/v2/media') && opts.method === 'POST') {
          return makeJsonResponse(500, { message: 'Disk full' });
        }
        if (url.endsWith('/wp-json/wp/v2/posts') && opts.method === 'POST') {
          wpPostCreateAttempted = true;
        }
        return makeJsonResponse(404, {});
      }
    });

    const mediaFailRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: String(connA._id), wpStatus: 'publish' });

    assert.equal(mediaFailRes.status, 502);
    assert.equal(mediaFailRes.body.code, 'WP_MEDIA_UPLOAD_FAILED');
    assert.equal(wpPostCreateAttempted, false);

    // 8. Invalid WordPress credentials marks connection 'failed' and never leaks password
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, opts = {}) => {
        if (url.endsWith('/wp-json/wp/v2/media')) {
          return makeJsonResponse(401, { code: 'rest_not_logged_in' });
        }
        return makeJsonResponse(401, { code: 'rest_not_logged_in' });
      }
    });
    // Publish without media to trigger post endpoint 401
    const credFailRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: String(connA._id), includeFeaturedImage: false, wpStatus: 'publish' });

    assert.equal(credFailRes.status, 422);
    assert.equal(credFailRes.body.code, 'WP_INVALID_CREDENTIALS');
    assert.equal(JSON.stringify(credFailRes.body).includes(RAW_WP_APP_PASS), false);
    const updatedConn = await WordPressConnection.findById(connA._id);
    assert.equal(updatedConn.connectionStatus, WORDPRESS_CONNECTION_STATUSES.FAILED);

    // 10. Timeout handling
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
    });
    const timeoutRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: String(connA._id), includeFeaturedImage: false, wpStatus: 'draft' });
    assert.equal(timeoutRes.status, 504);
    assert.equal(timeoutRes.body.code, 'WP_TIMEOUT');

    // 9. Disconnected WordPress website rejected cleanly
    updatedConn.connectionStatus = WORDPRESS_CONNECTION_STATUSES.DISCONNECTED;
    await updatedConn.save();
    const disconnRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: String(connA._id), includeFeaturedImage: false, wpStatus: 'draft' });
    assert.equal(disconnRes.status, 400);
    assert.equal(disconnRes.body.code, 'WP_CONNECTION_DISCONNECTED');

    // 12. Strict user ownership isolation & unauthenticated access
    const unauth = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .send({ connectionId: String(connA._id) });
    assert.equal(unauth.status, 401);

    const bobPublishAlice = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ connectionId: String(connA._id) });
    assert.equal(bobPublishAlice.status, 404);

    const bobHistoryAlice = await request(app)
      .get(`/api/articles/${websiteA._id}/${article._id}/wordpress-history`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(bobHistoryAlice.status, 404);

    // Confirm zero plaintext secrets exist anywhere in stored publish logs
    const logs = await WordPressPublishLog.find({}).lean();
    assert.ok(logs.length >= 3);
    assert.equal(JSON.stringify(logs).includes(RAW_WP_APP_PASS), false);
  });
});
