import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Article, { ARTICLE_STATUSES } from '../models/Article.js';
import CustomApiConnection, {
  CUSTOM_API_AUTH_TYPES,
  CUSTOM_API_CONNECTION_STATUSES
} from '../models/CustomApiConnection.js';
import CustomApiPublishLog from '../models/CustomApiPublishLog.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { encryptCustomApiSecret, decryptCustomApiSecret } from '../utils/crypto.js';
import { setCustomApiTestOverrides } from '../services/customApi/customApiService.js';

function makeJsonResponse(status, body, headers = {}) {
  return {
    status,
    headers: {
      get: (k) => headers[String(k || '').toLowerCase()] ?? headers[k] ?? null
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

describe('LINKORA — Phase 4 Batch 3: Custom API Publishing (Mocked REST API + MongoMemoryServer)', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let origCustomApiKey;
  let origWpKey;

  let userA;
  let tokenA;
  let websiteA;
  let userB;
  let tokenB;
  let websiteB;

  const RAW_BEARER_TOKEN = 'capi-bearer-secret-9988-alpha';
  const RAW_API_KEY = 'capi-apikey-secret-7766-beta';

  const sampleArticlePayload = () => ({
    userId: userA._id,
    websiteId: websiteA._id,
    title: 'Headless CMS Publishing Architecture Guide',
    slug: 'headless-cms-publishing-architecture-guide',
    primaryKeyword: 'headless cms publishing',
    secondaryKeywords: ['rest api publishing', 'content webhooks'],
    status: ARTICLE_STATUSES.DRAFT,
    introduction: 'Modern editorial pipelines distribute content directly via REST APIs.',
    sections: [
      {
        heading: 'Designing Idempotent Endpoints',
        body: 'Idempotency prevents duplicate articles during retries.\n\nKeep payloads structured.',
        order: 0,
        imageUrl: 'https://cdn.linkora.test/media/section-idempotent.png',
        imageAltText: 'Idempotent API flow diagram'
      }
    ],
    conclusion: 'A well-mapped REST contract makes publishing reliable.',
    faqs: [
      {
        question: 'Can LINKORA update existing posts via Custom API?',
        answer: 'Yes, using PUT or PATCH with the stored destination article ID.'
      }
    ],
    featuredImage: {
      imageUrl: 'https://cdn.linkora.test/media/featured-headless.png',
      altText: 'Headless CMS API architecture'
    },
    metadata: {
      seoTitle: 'Headless CMS Publishing Architecture Guide (2026)',
      metaDescription: 'Learn how to wire LINKORA articles cleanly to your custom REST publishing endpoint.',
      slug: 'headless-cms-publishing-architecture-guide',
      featuredImageAltText: 'Headless CMS API architecture'
    }
  });

  before(async () => {
    mongoServer = await MongoMemoryServer.create({
      replSet: { count: 1 }
    });
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    origCustomApiKey = process.env.CUSTOM_API_ENCRYPTION_KEY;
    origWpKey = process.env.WORDPRESS_ENCRYPTION_KEY;

    process.env.MONGODB_URI = uri;
    process.env.CUSTOM_API_ENCRYPTION_KEY =
      'custom_api_test_encryption_key_32_bytes_minimum_secret!';
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'linkora_test_jwt_secret_123456';

    await mongoose.connect(uri);
    await Promise.all([
      User.init(),
      Website.init(),
      Article.init(),
      CustomApiConnection.init(),
      CustomApiPublishLog.init()
    ]);

    const { getMongoClientPromise } = await import('../config/db.js');
    app = (await import('../app.js')).default;
    await getMongoClientPromise();
  });

  after(async () => {
    setCustomApiTestOverrides({ httpFetcher: null, dnsResolver: null });
    await mongoose.disconnect().catch(() => {});
    if (mongoServer) await mongoServer.stop();
    if (origMongoUri !== undefined) process.env.MONGODB_URI = origMongoUri;
    else delete process.env.MONGODB_URI;
    if (origCustomApiKey !== undefined) process.env.CUSTOM_API_ENCRYPTION_KEY = origCustomApiKey;
    else delete process.env.CUSTOM_API_ENCRYPTION_KEY;
    if (origWpKey !== undefined) process.env.WORDPRESS_ENCRYPTION_KEY = origWpKey;
    else delete process.env.WORDPRESS_ENCRYPTION_KEY;
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      Article.deleteMany({}),
      CustomApiConnection.deleteMany({}),
      CustomApiPublishLog.deleteMany({})
    ]);

    setCustomApiTestOverrides({
      httpFetcher: null,
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }]
    });

    userA = await User.create({
      name: 'Custom API User A',
      email: 'customapi-a@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    userB = await User.create({
      name: 'Custom API User B',
      email: 'customapi-b@example.com',
      passwordHash: 'hash',
      role: 'user'
    });

    tokenA = createAuthToken(userA._id);
    tokenB = createAuthToken(userB._id);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Alpha Brand CMS',
      domain: 'cms.alpha-brand.example.com',
      url: 'https://cms.alpha-brand.example.com',
      verificationToken: 'verify-capi-alpha'
    });
    websiteB = await Website.create({
      userId: userB._id,
      name: 'Beta Brand CMS',
      domain: 'cms.beta-brand.example.com',
      url: 'https://cms.beta-brand.example.com',
      verificationToken: 'verify-capi-beta'
    });
  });

  it('1. Encrypts credentials cleanly and refuses missing encryption keys without hardcoded fallback', async () => {
    const encrypted = encryptCustomApiSecret(RAW_BEARER_TOKEN);
    assert.ok(encrypted.startsWith('capi_v1:'));
    assert.equal(encrypted.includes(RAW_BEARER_TOKEN), false);
    assert.equal(decryptCustomApiSecret(encrypted), RAW_BEARER_TOKEN);

    const savedCustomKey = process.env.CUSTOM_API_ENCRYPTION_KEY;
    const savedWpKey = process.env.WORDPRESS_ENCRYPTION_KEY;
    const savedGenKey = process.env.ENCRYPTION_KEY;
    delete process.env.CUSTOM_API_ENCRYPTION_KEY;
    delete process.env.WORDPRESS_ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY;

    try {
      assert.throws(() => encryptCustomApiSecret('secret'), (err) => err.code === 'CUSTOM_API_ENCRYPTION_KEY_MISSING');
    } finally {
      process.env.CUSTOM_API_ENCRYPTION_KEY = savedCustomKey;
      if (savedWpKey !== undefined) process.env.WORDPRESS_ENCRYPTION_KEY = savedWpKey;
      if (savedGenKey !== undefined) process.env.ENCRYPTION_KEY = savedGenKey;
    }
  });

  it('2. Creates Custom API connection with encrypted credentials and strips all secrets from responses', async () => {
    const res = await request(app)
      .post('/api/integrations/custom-api')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionName: 'Headless Blog API',
        websiteId: websiteA._id.toString(),
        endpointUrl: 'https://api.alpha-brand.example.com/v1/articles',
        updateEndpointUrl: 'https://api.alpha-brand.example.com/v1/articles/{id}',
        createMethod: 'POST',
        updateMethod: 'PATCH',
        authType: CUSTOM_API_AUTH_TYPES.BEARER,
        authHeaderName: 'Authorization',
        authSecret: RAW_BEARER_TOKEN
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.connection.connectionName, 'Headless Blog API');
    assert.equal(res.body.connection.hasAuthSecret, true);
    assert.equal(res.body.connection.encryptedAuthSecret, undefined);
    assert.equal(res.body.connection.authSecret, undefined);
    assert.equal(JSON.stringify(res.body).includes(RAW_BEARER_TOKEN), false);

    // Cross-user websiteId is rejected strictly
    const crossSiteRes = await request(app)
      .post('/api/integrations/custom-api')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionName: 'Cross User Site Attempt',
        websiteId: websiteB._id.toString(),
        endpointUrl: 'https://api.alpha-brand.example.com/v1/articles',
        authType: CUSTOM_API_AUTH_TYPES.API_KEY,
        authSecret: RAW_API_KEY
      });
    assert.equal(crossSiteRes.status, 404);
  });

  it('3. Blocks HTTP, localhost, private IPs, and cross-domain redirects with Custom API–specific errors (never WordPress text)', async () => {
    const httpCreateRes = await request(app)
      .post('/api/integrations/custom-api')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionName: 'Unencrypted HTTP Endpoint',
        endpointUrl: 'http://api.alpha-brand.example.com/v1/articles',
        authType: CUSTOM_API_AUTH_TYPES.BEARER,
        authSecret: RAW_BEARER_TOKEN
      });
    assert.equal(httpCreateRes.status, 400);
    assert.equal(httpCreateRes.body.code, 'CUSTOM_API_HTTPS_REQUIRED');
    assert.equal(
      httpCreateRes.body.message,
      'Custom API connections require HTTPS (https://) so API keys and Bearer tokens are never transmitted over unencrypted HTTP.'
    );
    assert.doesNotMatch(httpCreateRes.body.message, /WordPress|Application Password/i);

    const httpTestRes = await request(app)
      .post('/api/integrations/custom-api/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        endpointUrl: 'http://api.alpha-brand.example.com/v1/articles',
        authType: CUSTOM_API_AUTH_TYPES.API_KEY,
        authSecret: RAW_API_KEY
      });
    assert.equal(httpTestRes.status, 400);
    assert.equal(httpTestRes.body.code, 'CUSTOM_API_HTTPS_REQUIRED');
    assert.doesNotMatch(httpTestRes.body.message, /WordPress|Application Password/i);

    for (const unsafeUrl of [
      'https://localhost:3000/api/articles',
      'https://127.0.0.1/api/articles',
      'https://169.254.169.254/latest/meta-data'
    ]) {
      const res = await request(app)
        .post('/api/integrations/custom-api')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          connectionName: 'Unsafe Endpoint',
          endpointUrl: unsafeUrl,
          authType: CUSTOM_API_AUTH_TYPES.BEARER,
          authSecret: RAW_BEARER_TOKEN
        });
      assert.equal(res.status >= 400 && res.status < 500, true, `Expected rejection for ${unsafeUrl}`);
      assert.doesNotMatch(res.body.message || '', /WordPress|Application Password/i);
    }

    // DNS resolving to private 10.0.0.5 must be blocked
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '10.0.0.5', family: 4 }]
    });
    const privateDnsRes = await request(app)
      .post('/api/integrations/custom-api')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionName: 'Internal Network Target',
        endpointUrl: 'https://internal-alias.example.com/v1/articles',
        authType: CUSTOM_API_AUTH_TYPES.BEARER,
        authSecret: RAW_BEARER_TOKEN
      });
    assert.equal(privateDnsRes.status, 400);
    assert.doesNotMatch(privateDnsRes.body.message || '', /WordPress|Application Password/i);

    // Cross-domain 302 redirect during test request must be blocked
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () =>
        makeJsonResponse(302, '', { location: 'https://evil-exfil.example.net/steal-token' })
    });
    const redirectRes = await request(app)
      .post('/api/integrations/custom-api/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        endpointUrl: 'https://api.alpha-brand.example.com/v1/articles',
        authType: CUSTOM_API_AUTH_TYPES.BEARER,
        authSecret: RAW_BEARER_TOKEN
      });
    assert.equal(redirectRes.status, 422);
    assert.equal(redirectRes.body.code, 'CUSTOM_API_REDIRECT_BLOCKED');
    assert.doesNotMatch(redirectRes.body.message || '', /WordPress|Application Password/i);
    assert.equal(JSON.stringify(redirectRes.body).includes(RAW_BEARER_TOKEN), false);
  });

  it('4. Sends configured auth headers & custom test headers on Test Connection and handles failure without marking connected', async () => {
    const conn = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'API Key Endpoint',
      endpointUrl: 'https://api.alpha-brand.example.com/v1/posts',
      authType: CUSTOM_API_AUTH_TYPES.API_KEY,
      authHeaderName: 'X-Custom-Key',
      encryptedAuthSecret: encryptCustomApiSecret(RAW_API_KEY),
      testConfig: {
        testEndpointUrl: 'https://api.alpha-brand.example.com/v1/health',
        testMethod: 'HEAD',
        customHeaders: [{ name: 'X-Tenant', value: 'alpha' }]
      },
      connectionStatus: CUSTOM_API_CONNECTION_STATUSES.PENDING
    });

    const captured = [];
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, init) => {
        captured.push({ url, method: init.method, headers: init.headers });
        return makeJsonResponse(200, { ok: true });
      }
    });

    const testOk = await request(app)
      .post(`/api/integrations/custom-api/${conn._id}/test`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    assert.equal(testOk.status, 200);
    assert.equal(testOk.body.verified, true);
    assert.equal(testOk.body.connection.connectionStatus, 'connected');
    assert.equal(captured[0].url, 'https://api.alpha-brand.example.com/v1/health');
    assert.equal(captured[0].method, 'HEAD');
    assert.equal(captured[0].headers['X-Custom-Key'], RAW_API_KEY);
    assert.equal(captured[0].headers['X-Tenant'], 'alpha');

    // Non-2xx marks failed instead of connected
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => makeJsonResponse(401, { error: `Bad key ${RAW_API_KEY}` })
    });
    const testFail = await request(app)
      .post(`/api/integrations/custom-api/${conn._id}/test`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({});
    assert.equal(testFail.status, 422);
    assert.equal(testFail.body.code, 'CUSTOM_API_AUTH_FAILED');
    assert.equal(JSON.stringify(testFail.body).includes(RAW_API_KEY), false);

    const refreshed = await CustomApiConnection.findById(conn._id).lean();
    assert.equal(refreshed.connectionStatus, 'failed');
  });

  it('5. Publishes an article with custom JSON field & response mappings and logs clean audit history', async () => {
    const conn = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Nested JSON CMS',
      endpointUrl: 'https://api.alpha-brand.example.com/v2/posts',
      createMethod: 'POST',
      authType: CUSTOM_API_AUTH_TYPES.BEARER,
      authHeaderName: 'Authorization',
      encryptedAuthSecret: encryptCustomApiSecret(RAW_BEARER_TOKEN),
      publishStatusValue: 'live',
      draftStatusValue: 'draft',
      fieldMappings: {
        title: { enabled: true, targetKey: 'post_title' },
        contentHtml: { enabled: true, targetKey: 'body.html' },
        slug: { enabled: true, targetKey: 'slug' },
        excerpt: { enabled: true, targetKey: 'summary' },
        seoTitle: { enabled: true, targetKey: 'seo.metaTitle' },
        metaDescription: { enabled: true, targetKey: 'seo.metaDescription' },
        focusKeyword: { enabled: true, targetKey: 'seo.keyword' },
        featuredImageUrl: { enabled: true, targetKey: 'heroImageUrl' },
        status: { enabled: true, targetKey: 'publicationState' }
      },
      responseMappings: {
        articleIdPath: 'data.article_id',
        articleUrlPath: 'data.permalink'
      }
    });

    const article = await Article.create(sampleArticlePayload());

    let receivedReq = null;
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, init) => {
        receivedReq = { url, method: init.method, headers: init.headers, body: JSON.parse(init.body) };
        return makeJsonResponse(201, {
          success: true,
          data: {
            article_id: 'ext-art-901',
            permalink: 'https://cms.alpha-brand.example.com/blog/headless-cms-publishing'
          }
        });
      }
    });

    const res = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: conn._id.toString(),
        publishStatus: 'published',
        idempotencyKey: 'capi-pub-001'
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.publishResult.destinationArticleId, 'ext-art-901');
    assert.equal(
      res.body.publishResult.destinationUrl,
      'https://cms.alpha-brand.example.com/blog/headless-cms-publishing'
    );
    assert.equal(res.body.publishResult.operationType, 'create');
    assert.equal(res.body.publishResult.httpStatusCode, 201);
    assert.equal(res.body.article.status, 'published');
    assert.equal(res.body.article.customApiPublishing.destinationArticleId, 'ext-art-901');

    // Verify mapped nested JSON payload & Bearer header
    assert.equal(receivedReq.method, 'POST');
    assert.equal(receivedReq.headers.Authorization, `Bearer ${RAW_BEARER_TOKEN}`);
    assert.equal(receivedReq.body.post_title, 'Headless CMS Publishing Architecture Guide');
    assert.match(receivedReq.body.body.html, /Designing Idempotent Endpoints/);
    assert.equal(receivedReq.body.seo.metaTitle, 'Headless CMS Publishing Architecture Guide (2026)');
    assert.equal(receivedReq.body.seo.keyword, 'headless cms publishing');
    assert.equal(receivedReq.body.heroImageUrl, 'https://cdn.linkora.test/media/featured-headless.png');
    assert.equal(receivedReq.body.publicationState, 'live');

    // Verify publish history endpoint
    const historyRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${article._id}/custom-api-history`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.body.history.length, 1);
    assert.equal(historyRes.body.history[0].resultStatus, 'succeeded');
    assert.equal(historyRes.body.history[0].destinationArticleId, 'ext-art-901');
    assert.equal(JSON.stringify(historyRes.body).includes(RAW_BEARER_TOKEN), false);
  });

  it('6. Supports publishing as Draft and rejects Draft when connection disables draft support', async () => {
    const connWithDrafts = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Drafts Enabled CMS',
      endpointUrl: 'https://api.alpha-brand.example.com/v1/articles',
      authType: CUSTOM_API_AUTH_TYPES.API_KEY,
      authHeaderName: 'X-API-Key',
      encryptedAuthSecret: encryptCustomApiSecret(RAW_API_KEY),
      supportsDraftStatus: true,
      draftStatusValue: 'staged_draft'
    });
    const connNoDrafts = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Live Only CMS',
      endpointUrl: 'https://api.alpha-brand.example.com/v1/live-only',
      authType: CUSTOM_API_AUTH_TYPES.API_KEY,
      encryptedAuthSecret: encryptCustomApiSecret(RAW_API_KEY),
      supportsDraftStatus: false
    });

    const article = await Article.create(sampleArticlePayload());

    let capturedBody = null;
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (_url, init) => {
        capturedBody = JSON.parse(init.body);
        return makeJsonResponse(201, { id: 'draft-44', url: 'https://cms.alpha-brand.example.com/draft/44' });
      }
    });

    const draftRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: connWithDrafts._id.toString(), publishStatus: 'draft' });
    assert.equal(draftRes.status, 200);
    assert.equal(draftRes.body.publishResult.publishStatus, 'draft');
    assert.equal(capturedBody.status, 'staged_draft');
    assert.equal(draftRes.body.article.status, 'draft');

    // Draft rejected cleanly when supportsDraftStatus: false
    const rejectRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: connNoDrafts._id.toString(), publishStatus: 'draft' });
    assert.equal(rejectRes.status, 400);
    assert.equal(rejectRes.body.code, 'CUSTOM_API_DRAFT_NOT_SUPPORTED');
  });

  it('7. Updates existing destination article via PUT/PATCH with {id} template without creating duplicates', async () => {
    const conn = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Updateable CMS',
      endpointUrl: 'https://api.alpha-brand.example.com/v1/posts',
      updateEndpointUrl: 'https://api.alpha-brand.example.com/v1/posts/{id}',
      updateMethod: 'PATCH',
      supportsUpdate: true,
      authType: CUSTOM_API_AUTH_TYPES.BEARER,
      encryptedAuthSecret: encryptCustomApiSecret(RAW_BEARER_TOKEN)
    });

    const article = await Article.create({
      ...sampleArticlePayload(),
      status: ARTICLE_STATUSES.PUBLISHED,
      customApiPublishing: {
        connectionId: conn._id,
        destinationArticleId: 'ext-existing-555',
        destinationUrl: 'https://cms.alpha-brand.example.com/posts/555',
        publishStatus: 'published',
        endpointUrl: conn.endpointUrl
      }
    });

    const requestsMade = [];
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, init) => {
        requestsMade.push({ url, method: init.method, body: JSON.parse(init.body) });
        return makeJsonResponse(200, {
          id: 'ext-existing-555',
          url: 'https://cms.alpha-brand.example.com/posts/555-v2'
        });
      }
    });

    const res = await request(app)
      .patch(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: conn._id.toString(),
        title: 'Updated Headless CMS Title',
        publishStatus: 'published'
      });

    assert.equal(res.status, 200);
    assert.equal(requestsMade.length, 1);
    assert.equal(requestsMade[0].method, 'PATCH');
    assert.equal(requestsMade[0].url, 'https://api.alpha-brand.example.com/v1/posts/ext-existing-555');
    assert.equal(requestsMade[0].body.title, 'Updated Headless CMS Title');
    assert.equal(res.body.publishResult.operationType, 'update');
    assert.equal(res.body.publishResult.destinationArticleId, 'ext-existing-555');

    // Explicit publishAsNewPost forces create on base endpointUrl
    const createNewRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: conn._id.toString(),
        publishAsNewPost: true,
        publishStatus: 'published'
      });
    assert.equal(createNewRes.status, 200);
    assert.equal(requestsMade[1].method, 'POST');
    assert.equal(requestsMade[1].url, 'https://api.alpha-brand.example.com/v1/posts');
    assert.equal(createNewRes.body.publishResult.operationType, 'create');
  });

  it('8. Deduplicates identical idempotency keys and blocks concurrent in-flight publishes', async () => {
    const conn = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Idempotent CMS',
      endpointUrl: 'https://api.alpha-brand.example.com/v1/posts',
      authType: CUSTOM_API_AUTH_TYPES.BEARER,
      encryptedAuthSecret: encryptCustomApiSecret(RAW_BEARER_TOKEN)
    });
    const article = await Article.create(sampleArticlePayload());

    let callCount = 0;
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => {
        callCount += 1;
        return makeJsonResponse(201, {
          id: 'idemp-101',
          url: 'https://cms.alpha-brand.example.com/posts/101'
        });
      }
    });

    const first = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: conn._id.toString(), idempotencyKey: 'same-key-999' });
    assert.equal(first.status, 200);
    assert.equal(first.body.deduplicated, false);

    const replay = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: conn._id.toString(), idempotencyKey: 'same-key-999' });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.deduplicated, true);
    assert.equal(callCount, 1);

    // Concurrent lock check
    await CustomApiPublishLog.create({
      userId: userA._id,
      websiteId: websiteA._id,
      articleId: article._id,
      connectionId: conn._id,
      publishStatus: 'published',
      operationType: 'create',
      resultStatus: 'in_progress'
    });
    const lockRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: conn._id.toString(), idempotencyKey: 'different-key-1000' });
    assert.equal(lockRes.status, 409);
    assert.equal(lockRes.body.code, 'CUSTOM_API_PUBLISH_IN_PROGRESS');
  });

  it('9. Handles timeouts, 401/5xx errors, and { success: false } payloads safely and records failed logs', async () => {
    const conn = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Flaky CMS',
      endpointUrl: 'https://api.alpha-brand.example.com/v1/posts',
      authType: CUSTOM_API_AUTH_TYPES.BEARER,
      encryptedAuthSecret: encryptCustomApiSecret(RAW_BEARER_TOKEN)
    });
    const article = await Article.create(sampleArticlePayload());

    // Timeout
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => {
        const err = new Error(`Timeout calling ${RAW_BEARER_TOKEN}`);
        err.name = 'AbortError';
        throw err;
      }
    });
    const timeoutRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: conn._id.toString() });
    assert.equal(timeoutRes.status, 504);
    assert.equal(JSON.stringify(timeoutRes.body).includes(RAW_BEARER_TOKEN), false);

    // HTTP 200 with { success: false }
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () =>
        makeJsonResponse(200, { success: false, message: 'Duplicate slug detected on CMS' })
    });
    const logicalFail = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: conn._id.toString() });
    assert.equal(logicalFail.status, 422);
    assert.match(logicalFail.body.message, /Duplicate slug detected/);

    // HTTP 500
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => makeJsonResponse(500, { error: 'Internal Server Error' })
    });
    const serverErr = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionId: conn._id.toString() });
    assert.equal(serverErr.status, 502);

    const logs = await CustomApiPublishLog.find({ articleId: article._id }).lean();
    assert.equal(logs.length, 3);
    assert.equal(logs.every((l) => l.resultStatus === 'failed'), true);
  });

  it('10. Enforces strict authentication and cross-user isolation across connections, publish, and history', async () => {
    const connA = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'User A Private Connection',
      endpointUrl: 'https://api.alpha-brand.example.com/v1/posts',
      authType: CUSTOM_API_AUTH_TYPES.BEARER,
      encryptedAuthSecret: encryptCustomApiSecret(RAW_BEARER_TOKEN)
    });
    const articleA = await Article.create(sampleArticlePayload());

    const unauth = await request(app).get('/api/integrations/custom-api');
    assert.equal(unauth.status, 401);

    const crossTest = await request(app)
      .post(`/api/integrations/custom-api/${connA._id}/test`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({});
    assert.equal(crossTest.status, 404);

    const crossDelete = await request(app)
      .delete(`/api/integrations/custom-api/${connA._id}`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossDelete.status, 404);

    const crossPublish = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleA._id}/publish/custom-api`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ connectionId: connA._id.toString() });
    assert.equal(crossPublish.status, 404);

    const crossHistory = await request(app)
      .get(`/api/articles/${websiteA._id}/${articleA._id}/custom-api-history`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossHistory.status, 404);
  });
});
