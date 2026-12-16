import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let Website;
let KeywordResearch;
let keywordResearchService;
let createAuthToken;

const originalFetch = globalThis.fetch;
let origLogin;
let origPassword;

function buildMockKeywordSuccess() {
  return {
    version: '0.1.20261216',
    status_code: 20000,
    status_message: 'Ok.',
    cost: 0.015,
    tasks: [
      {
        status_code: 20000,
        status_message: 'Ok.',
        result: [
          {
            seed_keyword_data: {
              keyword: 'link building',
              keyword_info: { search_volume: 4400, cpc: 3.5, competition: 0.45, competition_level: 'MEDIUM' },
              keyword_properties: { keyword_difficulty: 41 },
              search_intent_info: { main_intent: 'informational' },
              serp_info: { se_results_count: 1200000, serp_item_types: ['organic'] }
            },
            items: [
              {
                keyword: 'link building strategy',
                keyword_info: { search_volume: 1900, cpc: 4.1, competition: 0.5, competition_level: 'MEDIUM' },
                keyword_properties: { keyword_difficulty: 36 },
                search_intent_info: { main_intent: 'commercial' },
                serp_info: { se_results_count: 950000, serp_item_types: ['organic', 'people_also_ask'] }
              }
            ]
          }
        ]
      }
    ]
  };
}

describe('Keyword Research Endpoint Auth, CSRF, Ownership & DataForSEO Error Classification', () => {
  let userA;
  let userB;
  let websiteA;
  let tokenA;
  let tokenB;

  before(async () => {
    origLogin = process.env.DATAFORSEO_LOGIN;
    origPassword = process.env.DATAFORSEO_PASSWORD;
    process.env.DATAFORSEO_LOGIN = 'mock_dfs_login_ok';
    process.env.DATAFORSEO_PASSWORD = 'mock_dfs_password_ok';

    mongoServer = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    app = (await import('../app.js')).default;
    User = (await import('../models/User.js')).default;
    Website = (await import('../models/Website.js')).default;
    KeywordResearch = (await import('../models/KeywordResearch.js')).default;
    keywordResearchService = (await import('../services/keywords/keywordResearchService.js')).keywordResearchService;
    createAuthToken = (await import('../utils/tokenHelper.js')).createAuthToken;
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (origLogin === undefined) delete process.env.DATAFORSEO_LOGIN;
    else process.env.DATAFORSEO_LOGIN = origLogin;
    if (origPassword === undefined) delete process.env.DATAFORSEO_PASSWORD;
    else process.env.DATAFORSEO_PASSWORD = origPassword;
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    globalThis.fetch = originalFetch;
    process.env.DATAFORSEO_LOGIN = 'mock_dfs_login_ok';
    process.env.DATAFORSEO_PASSWORD = 'mock_dfs_password_ok';
    keywordResearchService._resetTransientStateForTests();

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      KeywordResearch.deleteMany({})
    ]);

    const signupA = await request(app).post('/api/auth/signup').send({
      name: 'Keyword Owner',
      email: 'kw.owner@example.com',
      password: 'Password123!',
      confirmPassword: 'Password123!'
    });
    userA = await User.findById(signupA.body.data.id || signupA.body.data._id);
    tokenA = signupA.body.data.token;

    const signupB = await request(app).post('/api/auth/signup').send({
      name: 'Other User',
      email: 'kw.other@example.com',
      password: 'Password123!',
      confirmPassword: 'Password123!'
    });
    userB = await User.findById(signupB.body.data.id || signupB.body.data._id);
    tokenB = signupB.body.data.token;

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Owner Site',
      domain: 'owner-kw-site.example',
      url: 'https://owner-kw-site.example',
      verificationToken: 'kw-token-a',
      verificationStatus: 'verified'
    });
  });

  it('rejects missing or expired Bearer token with LINKORA 401 before DataForSEO', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    };

    const missingRes = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .send({ seedKeywords: ['link building'] });

    assert.equal(missingRes.status, 401);
    assert.match(missingRes.body.message, /Unauthorized\. Please log in/i);
    assert.equal(fetchCalled, false);

    const expiredToken = createAuthToken(userA, -5000);
    const expiredRes = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${expiredToken}`)
      .send({ seedKeywords: ['link building'] });

    assert.equal(expiredRes.status, 401);
    assert.match(expiredRes.body.message, /Unauthorized\. Please log in/i);
    assert.equal(fetchCalled, false);
  });

  it('rejects invalid CSRF token on cookie-authenticated keyword requests', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({
      email: 'kw.owner@example.com',
      password: 'Password123!'
    });

    const res = await agent
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', 'invalid-csrf-token')
      .send({ seedKeywords: ['link building'] });

    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'CSRF_TOKEN_INVALID');
  });

  it('rejects cross-user website ownership failure cleanly with 404', async () => {
    const res = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ seedKeywords: ['link building'] });

    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'WEBSITE_NOT_FOUND');
  });

  it('returns 503 PROVIDER_UNCONFIGURED when DataForSEO credentials are missing', async () => {
    delete process.env.DATAFORSEO_LOGIN;
    delete process.env.DATAFORSEO_PASSWORD;

    const res = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ seedKeywords: ['link building'] });

    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'PROVIDER_UNCONFIGURED');
  });

  it('distinguishes DataForSEO 401, 403 (40104 unverified & access denied), 402, and 429 cleanly', async () => {
    // DataForSEO 401 -> 401 PROVIDER_AUTH_FAILED
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ status_code: 40100, status_message: 'You are not authorized to access this service.' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );

    const res401 = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ seedKeywords: ['keyword one'], forceRefresh: true });

    assert.equal(res401.status, 401);
    assert.equal(res401.body.code, 'PROVIDER_AUTH_FAILED');
    assert.equal(res401.body.upstreamStatusCode, 40100);

    // DataForSEO 403 (status_code 40104 verification required) -> 403 PROVIDER_ACCOUNT_UNVERIFIED (NOT 401)
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          status_code: 40104,
          status_message: 'Please verify your account before using the API. You can complete verification in the user panel: https://app.dataforseo.com/ .'
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );

    const res403Verify = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ seedKeywords: ['keyword two'], forceRefresh: true });

    assert.equal(res403Verify.status, 403);
    assert.equal(res403Verify.body.code, 'PROVIDER_ACCOUNT_UNVERIFIED');
    assert.equal(res403Verify.body.upstreamStatusCode, 40104);
    assert.match(res403Verify.body.message, /verification required/i);

    // DataForSEO generic 403 (e.g., IP restriction) -> 403 PROVIDER_ACCESS_DENIED
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ status_code: 40300, status_message: 'Access denied from IP.' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );

    const res403Ip = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ seedKeywords: ['keyword three'], forceRefresh: true });

    assert.equal(res403Ip.status, 403);
    assert.equal(res403Ip.body.code, 'PROVIDER_ACCESS_DENIED');
    assert.equal(res403Ip.body.upstreamStatusCode, 40300);

    // DataForSEO 402 -> 402 PROVIDER_INSUFFICIENT_FUNDS
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ status_code: 40200, status_message: 'Payment Required.' }),
        { status: 402, headers: { 'Content-Type': 'application/json' } }
      );

    const res402 = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ seedKeywords: ['keyword four'], forceRefresh: true });

    assert.equal(res402.status, 402);
    assert.equal(res402.body.code, 'PROVIDER_INSUFFICIENT_FUNDS');

    // DataForSEO 429 -> 429 PROVIDER_RATE_LIMIT
    keywordResearchService._resetTransientStateForTests();
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ status_code: 42900, status_message: 'Too many requests.' }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );

    const res429 = await request(app)
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ seedKeywords: ['keyword five'], forceRefresh: true });

    assert.equal(res429.status, 429);
    assert.equal(res429.body.code, 'PROVIDER_RATE_LIMIT');
  });

  it('completes authenticated browser-like request (Bearer + cookie + CSRF + Origin) with valid Basic auth', async () => {
    const agent = request.agent(app);
    const loginRes = await agent.post('/api/auth/login').send({
      email: 'kw.owner@example.com',
      password: 'Password123!'
    });

    let capturedAuthHeader = null;
    globalThis.fetch = async (url, init = {}) => {
      capturedAuthHeader = init.headers?.Authorization || init.headers?.authorization || null;
      return new Response(JSON.stringify(buildMockKeywordSuccess()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const res = await agent
      .post(`/api/keywords/${websiteA._id}/research`)
      .set('Origin', 'http://localhost:5173')
      .set('Authorization', `Bearer ${loginRes.body.data.token}`)
      .set('X-CSRF-Token', loginRes.body.csrfToken)
      .send({ seedKeywords: ['link building'], country: 'US', language: 'en', limit: 25 });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(
      capturedAuthHeader,
      `Basic ${Buffer.from('mock_dfs_login_ok:mock_dfs_password_ok').toString('base64')}`
    );
    assert.equal(res.body.research.keywordResults.length, 2);
  });
});
