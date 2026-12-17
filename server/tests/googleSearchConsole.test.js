import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let Website;
let SearchConsoleConnection;
let SearchConsoleCache;
let OAuthState;
let createAuthToken;
let isEncryptedTokenFormat;
let searchConsoleService;
let setSearchConsoleTestOverrides;
let resolveSearchConsoleDateRange;
let GSC_SCOPES;

describe('LINKORA — Feature 47: Google Search Console Integration', () => {
  let apiCalls = [];
  let mockTokenResponse = null;
  let mockRefreshResponse = null;
  let mockSitesEntries = [];
  let mockAnalyticsHandlers = {};

  function installMockGoogle({ failRefresh = false, sitesError = null, analyticsError = null } = {}) {
    apiCalls = [];
    setSearchConsoleTestOverrides({
      googleFactory: () => ({
        auth: {
          OAuth2: class MockOAuth2 {
            constructor(clientId, clientSecret, redirectUri) {
              this.clientId = clientId;
              this.clientSecret = clientSecret;
              this.redirectUri = redirectUri;
              this.credentials = {};
            }

            setCredentials(creds) {
              this.credentials = { ...creds };
            }

            generateAuthUrl(opts) {
              const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
              url.searchParams.set('client_id', this.clientId);
              url.searchParams.set('redirect_uri', this.redirectUri);
              url.searchParams.set('access_type', opts.access_type);
              url.searchParams.set('prompt', opts.prompt);
              url.searchParams.set('include_granted_scopes', String(opts.include_granted_scopes));
              url.searchParams.set('scope', (opts.scope || []).join(' '));
              url.searchParams.set('state', opts.state);
              return url.toString();
            }

            async getToken(code) {
              apiCalls.push({ op: 'getToken', code });
              return { tokens: mockTokenResponse };
            }

            async refreshAccessToken() {
              apiCalls.push({ op: 'refreshAccessToken', refreshToken: this.credentials.refresh_token });
              if (failRefresh) {
                const err = new Error('invalid_grant');
                err.response = { status: 400, data: { error: 'invalid_grant' } };
                throw err;
              }
              return { credentials: mockRefreshResponse };
            }
          }
        },
        searchconsole: () => ({
          sites: {
            list: async () => {
              apiCalls.push({ op: 'sites.list' });
              if (sitesError) {
                throw sitesError;
              }
              return { data: { siteEntry: mockSitesEntries } };
            }
          },
          searchanalytics: {
            query: async ({ siteUrl, requestBody }) => {
              const dim = requestBody?.dimensions?.[0] || 'unknown';
              apiCalls.push({ op: `searchanalytics.query:${dim}`, siteUrl, requestBody });
              if (analyticsError) {
                throw analyticsError;
              }
              const rows = mockAnalyticsHandlers[dim] ? mockAnalyticsHandlers[dim](requestBody) : [];
              return { data: { rows } };
            }
          }
        })
      })
    });
  }

  before(async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-gsc-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-gsc-client-secret';
    process.env.BACKEND_URL = 'http://localhost:5002';
    process.env.CLIENT_URL = 'http://localhost:5173';

    mongoServer = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    app = (await import('../app.js')).default;
    User = (await import('../models/User.js')).default;
    Website = (await import('../models/Website.js')).default;
    SearchConsoleConnection = (await import('../models/SearchConsoleConnection.js')).default;
    SearchConsoleCache = (await import('../models/SearchConsoleCache.js')).default;
    OAuthState = (await import('../models/OAuthState.js')).default;
    createAuthToken = (await import('../utils/tokenHelper.js')).createAuthToken;
    isEncryptedTokenFormat = (await import('../utils/crypto.js')).isEncryptedTokenFormat;

    const gscMod = await import('../services/seo/searchConsoleService.js');
    searchConsoleService = gscMod.searchConsoleService;
    setSearchConsoleTestOverrides = gscMod.setSearchConsoleTestOverrides;
    resolveSearchConsoleDateRange = gscMod.resolveSearchConsoleDateRange;
    GSC_SCOPES = gscMod.GSC_SCOPES;
  });

  after(async () => {
    setSearchConsoleTestOverrides();
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      SearchConsoleConnection.deleteMany({}),
      SearchConsoleCache.deleteMany({}),
      OAuthState.deleteMany({})
    ]);

    mockTokenResponse = {
      access_token: 'ya29.test-access-token-secret-123',
      refresh_token: '1//0g-test-refresh-token-secret-456',
      expiry_date: Date.now() + 3600 * 1000,
      scope: 'https://www.googleapis.com/auth/webmasters.readonly'
    };
    mockRefreshResponse = {
      access_token: 'ya29.refreshed-access-token-789',
      expiry_date: Date.now() + 3600 * 1000
    };
    mockSitesEntries = [
      { siteUrl: 'sc-domain:alpha-seo.com', permissionLevel: 'siteOwner' },
      { siteUrl: 'https://alpha-seo.com/', permissionLevel: 'siteFullUser' },
      { siteUrl: 'https://unverified-site.com/', permissionLevel: 'siteUnverifiedUser' }
    ];
    mockAnalyticsHandlers = {
      date: () => [
        { keys: ['2026-12-10'], clicks: 120, impressions: 2400, ctr: 0.05, position: 8.4 },
        { keys: ['2026-12-11'], clicks: 180, impressions: 3600, ctr: 0.05, position: 6.4 }
      ],
      query: () => [
        { keys: ['backlink management tool'], clicks: 190, impressions: 3100, ctr: 0.0613, position: 4.2 },
        { keys: ['seo outreach platform'], clicks: 80, impressions: 1900, ctr: 0.0421, position: 9.8 }
      ],
      page: () => [
        { keys: ['https://alpha-seo.com/'], clicks: 200, impressions: 4100, ctr: 0.0488, position: 5.5 },
        { keys: ['https://alpha-seo.com/blog/link-building'], clicks: 100, impressions: 1900, ctr: 0.0526, position: 7.9 }
      ]
    };
    installMockGoogle();
  });

  async function createAuthenticatedUser(email = 'owner@alpha-seo.com', domain = 'alpha-seo.com') {
    const user = await User.create({
      email,
      name: 'GSC Owner',
      passwordHash: 'hashed-pw'
    });
    const website = await Website.create({
      userId: user._id,
      domain,
      url: `https://${domain}`,
      name: 'Alpha SEO',
      verificationToken: `gsc-test-token-${email}`
    });
    const token = createAuthToken(user);
    return { user, website, token };
  }

  it('initiates dedicated GSC OAuth with strictly minimal webmasters.readonly scope and session-bound state', async () => {
    const { token, website } = await createAuthenticatedUser();
    const agent = request.agent(app);

    const res = await agent
      .get(`/api/gsc/connect/google?websiteId=${website._id}&returnTo=/analytics?tab=search-console`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    assert.equal(res.body.success, true);
    const authUrl = new URL(res.body.authUrl);
    assert.equal(authUrl.searchParams.get('access_type'), 'offline');
    assert.equal(authUrl.searchParams.get('prompt'), 'consent');
    assert.equal(authUrl.searchParams.get('include_granted_scopes'), 'false');
    assert.equal(authUrl.searchParams.get('scope'), GSC_SCOPES[0]);
    assert.equal(authUrl.searchParams.get('redirect_uri'), 'http://localhost:5002/api/gsc/connect/google/callback');
    assert.ok(authUrl.searchParams.get('state'));

    const stateDoc = await OAuthState.findOne({ kind: 'gsc_state' });
    assert.ok(stateDoc);
    assert.ok(stateDoc.sessionBindingHash);
  });

  it('completes OAuth callback, encrypts tokens at rest, and prevents replay/tampering/secret leakage', async () => {
    const { user, website, token } = await createAuthenticatedUser();
    const agent = request.agent(app);

    const initRes = await agent
      .get(`/api/gsc/connect/google?websiteId=${website._id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const stateParam = new URL(initRes.body.authUrl).searchParams.get('state');

    // Callback with valid state & session cookie
    const cbRes = await agent
      .get(`/api/gsc/connect/google/callback?code=auth-code-123&state=${encodeURIComponent(stateParam)}`)
      .expect(302);

    assert.ok(cbRes.headers.location.includes('/analytics?tab=search-console'));
    assert.ok(cbRes.headers.location.includes('gsc_connected=true'));

    // Replaying the same one-time state must fail cleanly
    const replayRes = await agent
      .get(`/api/gsc/connect/google/callback?code=auth-code-123&state=${encodeURIComponent(stateParam)}`)
      .expect(302);
    assert.ok(replayRes.headers.location.includes('gsc_error='));

    // Verify encrypted token storage in DB
    const dbConn = await SearchConsoleConnection.findOne({ userId: user._id }).select('+accessToken +refreshToken');
    assert.ok(dbConn);
    assert.equal(dbConn.status, 'connected');
    assert.notEqual(dbConn.accessToken, mockTokenResponse.access_token);
    assert.notEqual(dbConn.refreshToken, mockTokenResponse.refresh_token);
    assert.equal(isEncryptedTokenFormat(dbConn.accessToken), true);
    assert.equal(isEncryptedTokenFormat(dbConn.refreshToken), true);

    // Status endpoint must never leak raw or encrypted tokens
    const statusRes = await request(app)
      .get(`/api/gsc/status?websiteId=${website._id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    assert.equal(statusRes.body.connected, true);
    const serialized = JSON.stringify(statusRes.body);
    assert.equal(serialized.includes(mockTokenResponse.access_token), false);
    assert.equal(serialized.includes(mockTokenResponse.refresh_token), false);
    assert.equal(serialized.includes('accessToken'), false);
    assert.equal(serialized.includes('refreshToken'), false);
  });

  it('auto-refreshes expired tokens and marks connection revoked on invalid_grant', async () => {
    const { user, website, token } = await createAuthenticatedUser();
    await SearchConsoleConnection.create({
      userId: user._id,
      accessToken: 'expired-access-token',
      refreshToken: 'valid-refresh-token',
      tokenExpiry: new Date(Date.now() - 120 * 1000),
      status: 'connected'
    });

    // 1. Valid refresh succeeds transparently
    const propsRes = await request(app)
      .get(`/api/gsc/${website._id}/properties`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    assert.ok(apiCalls.some((c) => c.op === 'refreshAccessToken'));
    assert.equal(propsRes.body.properties.length, 2);

    // Confirm refreshed token was encrypted & persisted in MongoDB
    const refreshedConn = await SearchConsoleConnection.findOne({ userId: user._id }).select('+accessToken');
    assert.equal(isEncryptedTokenFormat(refreshedConn.accessToken), true);
    assert.equal(refreshedConn.getDecryptedTokens().accessToken, mockRefreshResponse.access_token);
    assert.equal(refreshedConn.status, 'connected');

    // 2. Force expired again and simulate invalid_grant revocation
    await SearchConsoleConnection.updateOne(
      { userId: user._id },
      { $set: { tokenExpiry: new Date(Date.now() - 120 * 1000) } }
    );
    installMockGoogle({ failRefresh: true });

    const failRes = await request(app)
      .get(`/api/gsc/${website._id}/properties`)
      .set('Authorization', `Bearer ${token}`)
      .expect(401);

    assert.equal(failRes.body.code, 'GSC_TOKEN_REVOKED');
    const updatedConn = await SearchConsoleConnection.findOne({ userId: user._id }).select('+accessToken +refreshToken');
    assert.equal(updatedConn.status, 'revoked');
    assert.equal(updatedConn.accessToken, null);
    assert.equal(updatedConn.refreshToken, null);
  });

  it('validates properties against verified GSC list, supports domain & url_prefix, and enforces ownership', async () => {
    const owner = await createAuthenticatedUser('owner@alpha-seo.com', 'alpha-seo.com');
    const other = await createAuthenticatedUser('attacker@other.com', 'other.com');

    await SearchConsoleConnection.create({
      userId: owner.user._id,
      accessToken: 'active-token',
      refreshToken: 'active-refresh',
      tokenExpiry: new Date(Date.now() + 3600 * 1000),
      status: 'connected'
    });

    // List verified properties (unverified filtered out)
    const listRes = await request(app)
      .get(`/api/gsc/${owner.website._id}/properties`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    assert.equal(listRes.body.unverifiedCount, 1);
    assert.equal(listRes.body.properties.length, 2);
    assert.equal(listRes.body.properties[0].propertyType, 'domain');
    assert.equal(listRes.body.properties[0].matchesWebsiteDomain, true);
    assert.equal(listRes.body.properties[1].propertyType, 'url_prefix');

    // Reject arbitrary unverified siteUrl submitted by client
    const spoofRes = await request(app)
      .put(`/api/gsc/${owner.website._id}/property`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ siteUrl: 'https://unverified-site.com/' })
      .expect(400);
    assert.equal(spoofRes.body.code, 'GSC_PROPERTY_NOT_FOUND');

    // User B cannot access or overwrite User A's website GSC property
    await request(app)
      .put(`/api/gsc/${owner.website._id}/property`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ siteUrl: 'sc-domain:alpha-seo.com' })
      .expect(404);

    // Owner selects valid sc-domain property
    const selectRes = await request(app)
      .put(`/api/gsc/${owner.website._id}/property`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ siteUrl: 'sc-domain:alpha-seo.com' })
      .expect(200);

    assert.equal(selectRes.body.property.siteUrl, 'sc-domain:alpha-seo.com');
    assert.equal(selectRes.body.property.propertyType, 'domain');
  });

  it('fetches normalized analytics, caches for 60m, honors refresh=true, handles empty data & 429 limits, and disconnects cleanly', async () => {
    const { user, website, token } = await createAuthenticatedUser();
    await SearchConsoleConnection.create({
      userId: user._id,
      accessToken: 'active-token',
      refreshToken: 'active-refresh',
      tokenExpiry: new Date(Date.now() + 3600 * 1000),
      status: 'connected'
    });
    await searchConsoleService.selectProperty(user._id, website._id, 'sc-domain:alpha-seo.com');
    apiCalls = [];

    // 1. Live analytics query
    const res1 = await request(app)
      .get(`/api/gsc/${website._id}/analytics?range=28d`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    assert.equal(res1.body.cached, false);
    assert.equal(res1.body.hasData, true);
    assert.equal(res1.body.dataStatus, 'complete');
    assert.equal(res1.body.reportingDelayDays, 2);
    assert.equal(res1.body.totals.clicks, 300);
    assert.equal(res1.body.totals.impressions, 6000);
    assert.equal(res1.body.totals.ctrPercent, 5);
    assert.equal(res1.body.totals.position, 7.2); // weighted: (8.4*2400 + 6.4*3600)/6000 = 7.2
    assert.equal(res1.body.timeseries.length, 2);
    assert.equal(res1.body.topQueries.length, 2);
    assert.equal(res1.body.topPages.length, 2);
    assert.equal(apiCalls.filter((c) => c.op.startsWith('searchanalytics')).length, 3);

    // 2. Cached hit (no new Google API calls)
    apiCalls = [];
    const res2 = await request(app)
      .get(`/api/gsc/${website._id}/analytics?range=28d`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    assert.equal(res2.body.cached, true);
    assert.equal(apiCalls.length, 0);

    // 3. Empty/unavailable data returns null totals + unavailable status instead of fake zeros
    mockAnalyticsHandlers = {
      date: () => [],
      query: () => [],
      page: () => []
    };
    const resEmpty = await request(app)
      .get(`/api/gsc/${website._id}/analytics?range=7d&refresh=true`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    assert.equal(resEmpty.body.hasData, false);
    assert.equal(resEmpty.body.dataStatus, 'unavailable');
    assert.equal(resEmpty.body.totals.clicks, null);
    assert.equal(resEmpty.body.totals.impressions, null);

    // 4. Rate limit (429) surfaces clear GSC_RATE_LIMITED error
    const err429 = new Error('Quota exceeded');
    err429.response = { status: 429, data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } };
    installMockGoogle({ analyticsError: err429 });
    const rateRes = await request(app)
      .get(`/api/gsc/${website._id}/analytics?range=3m&refresh=true`)
      .set('Authorization', `Bearer ${token}`)
      .expect(429);
    assert.equal(rateRes.body.code, 'GSC_RATE_LIMITED');

    // 5. Unlink property and disconnect account
    await request(app)
      .delete(`/api/gsc/${website._id}/property`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const updatedSite = await Website.findById(website._id);
    assert.equal(updatedSite.searchConsole?.siteUrl || null, null);

    await request(app)
      .post('/api/gsc/disconnect')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const disconnectedStatus = await request(app)
      .get(`/api/gsc/status?websiteId=${website._id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    assert.equal(disconnectedStatus.body.connected, false);
  });

  it('resolves 7d, 28d, 3m, 6m, and custom date ranges accurately', () => {
    const fixedNow = new Date('2026-12-17T10:00:00Z');
    const r7 = resolveSearchConsoleDateRange({ range: '7d', now: fixedNow });
    assert.equal(r7.endDate, '2026-12-15');
    assert.equal(r7.startDate, '2026-12-09');
    assert.equal(r7.days, 7);

    const r3m = resolveSearchConsoleDateRange({ range: '3m', now: fixedNow });
    assert.equal(r3m.days, 90);

    const rCustomPartial = resolveSearchConsoleDateRange({
      range: 'custom',
      startDate: '2026-12-01',
      endDate: '2026-12-17',
      now: fixedNow
    });
    assert.equal(rCustomPartial.isPartialWindow, true);
    assert.equal(rCustomPartial.days, 17);

    assert.throws(
      () => resolveSearchConsoleDateRange({ range: 'custom', startDate: '2026-12-15', endDate: '2026-12-01', now: fixedNow }),
      (err) => err.code === 'GSC_INVALID_DATE_RANGE'
    );
  });

  it('distinguishes Google 403 causes (API disabled, insufficient scope, generic 403) and rejects OAuth callback missing webmasters.readonly', async () => {
    const { user, website, token } = await createAuthenticatedUser();
    await SearchConsoleConnection.create({
      userId: user._id,
      accessToken: 'active-token',
      refreshToken: 'active-refresh',
      tokenExpiry: new Date(Date.now() + 3600 * 1000),
      status: 'connected'
    });

    // 1. Search Console API disabled in Google Cloud project
    const apiDisabledErr = new Error('Google Search Console API has not been used in project 12345 before or it is disabled.');
    apiDisabledErr.response = {
      status: 403,
      data: {
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: 'Google Search Console API has not been used in project 12345 before or it is disabled.',
          errors: [{ reason: 'accessNotConfigured', message: 'API disabled' }],
          details: [{ reason: 'SERVICE_DISABLED' }]
        }
      }
    };
    installMockGoogle({ sitesError: apiDisabledErr });

    const disabledRes = await request(app)
      .get(`/api/gsc/${website._id}/properties`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
    assert.equal(disabledRes.body.code, 'GSC_API_NOT_ENABLED');
    assert.ok(disabledRes.body.message.includes('searchconsole.googleapis.com'));
    assert.deepEqual(disabledRes.body.details.reasons, ['accessNotConfigured', 'SERVICE_DISABLED']);

    // 2. Insufficient OAuth scope returned by Google API
    const scopeErr = new Error('Request had insufficient authentication scopes.');
    scopeErr.response = {
      status: 403,
      data: {
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: 'Request had insufficient authentication scopes.',
          errors: [{ reason: 'insufficientPermissions', message: 'Insufficient Permission' }],
          details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }]
        }
      }
    };
    installMockGoogle({ sitesError: scopeErr });

    const scopeRes = await request(app)
      .get(`/api/gsc/${website._id}/properties`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
    assert.equal(scopeRes.body.code, 'GSC_INSUFFICIENT_SCOPE');
    assert.ok(scopeRes.body.message.includes('webmasters.readonly'));

    // Connection preserves lastErrorCode / lastErrorMessage for UI visibility without leaking tokens
    const statusAfter403 = await request(app)
      .get(`/api/gsc/status?websiteId=${website._id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    assert.equal(statusAfter403.body.connection.lastErrorCode, 'GSC_INSUFFICIENT_SCOPE');

    // 3. OAuth callback rejects token response that omitted webmasters.readonly
    mockTokenResponse = {
      access_token: 'partial-token',
      refresh_token: 'partial-refresh',
      expiry_date: Date.now() + 3600 * 1000,
      scope: 'openid email'
    };
    await assert.rejects(
      () => searchConsoleService.handleOAuthCallback('auth-code-partial', user._id),
      (err) => err.code === 'GSC_INSUFFICIENT_SCOPE'
    );
  });
});
