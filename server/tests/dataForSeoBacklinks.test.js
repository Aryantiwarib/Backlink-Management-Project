import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let Website;
let Subscription;
let SeoSnapshot;
let Backlink;
let createAuthToken;
let dataForSeoProvider;
let seoService;
let seoCache;
let backlinkStorageService;

const ORIGINAL_ENV = {
  SEO_PROVIDER: process.env.SEO_PROVIDER,
  DATAFORSEO_LOGIN: process.env.DATAFORSEO_LOGIN,
  DATAFORSEO_PASSWORD: process.env.DATAFORSEO_PASSWORD,
  MOZ_API_TOKEN: process.env.MOZ_API_TOKEN,
  SEO_ALLOW_MOZ_FALLBACK: process.env.SEO_ALLOW_MOZ_FALLBACK
};

const originalFetch = global.fetch;

function restoreEnv() {
  for (const [key, val] of Object.entries(ORIGINAL_ENV)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
}

function buildSummaryResponse({
  rank = 420,
  backlinks = 1250,
  referringDomains = 140,
  referringMainDomains = 125,
  referringIps = 110,
  referringSubnets = 95,
  dofollow = 900,
  nofollow = 350,
  brokenBacklinks = 8,
  brokenPages = 3,
  spamScore = 7,
  crawledPages = 62,
  cost = 0.025,
  statusCode = 20000,
  taskStatusCode = 20000,
  statusMessage = 'Ok.'
} = {}) {
  return {
    version: '0.1.20261219',
    status_code: statusCode,
    status_message: statusMessage,
    cost,
    tasks: [
      {
        id: 'task-summary-1',
        status_code: taskStatusCode,
        status_message: statusMessage,
        cost,
        result: [
          {
            target: 'example.com',
            items: [
              {
                rank,
                backlinks,
                referring_domains: referringDomains,
                referring_main_domains: referringMainDomains,
                referring_ips: referringIps,
                referring_subnets: referringSubnets,
                referring_links_attributes: {
                  dofollow,
                  nofollow
                },
                broken_backlinks: brokenBacklinks,
                broken_pages: brokenPages,
                backlinks_spam_score: spamScore,
                crawled_pages: crawledPages
              }
            ]
          }
        ]
      }
    ]
  };
}

function buildBacklinksListResponse({ items, statusCode = 20000, taskStatusCode = 20000, statusMessage = 'Ok.' } = {}) {
  const rows = items ?? [
    {
      url_from: 'https://blog.partnerdomain.io/seo-review',
      domain_from: 'blog.partnerdomain.io',
      url_to: 'https://example.com/features',
      anchor: 'LINKORA backlinks',
      dofollow: true,
      rank: 650,
      page_from_rank: 340,
      page_from_title: 'Best SEO Platforms',
      first_seen: '2026-06-01T00:00:00Z',
      last_seen: '2026-12-10T00:00:00Z',
      is_broken: false,
      backlink_spam_score: 4
    },
    {
      url_from: 'https://oldsite.org/broken-resource',
      domain_from: 'oldsite.org',
      url_to: 'https://example.com/missing-page',
      anchor: 'old link',
      dofollow: false,
      domain_from_rank: 310,
      page_from_rank: 120,
      page_from_title: 'Resources Archive',
      first_seen: '2025-11-01T00:00:00Z',
      last_seen: '2026-12-01T00:00:00Z',
      is_broken: true,
      backlink_spam_score: 18
    }
  ];

  return {
    status_code: statusCode,
    status_message: statusMessage,
    cost: 0.02,
    tasks: [
      {
        id: 'task-links-1',
        status_code: taskStatusCode,
        status_message: statusMessage,
        cost: 0.02,
        result: [
          {
            target: 'example.com',
            items: rows
          }
        ]
      }
    ]
  };
}

describe('LINKORA — DataForSEO Primary SEO Provider Migration & Compatibility', () => {
  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    app = (await import('../app.js')).default;
    User = (await import('../models/User.js')).default;
    Website = (await import('../models/Website.js')).default;
    Subscription = (await import('../models/Subscription.js')).default;
    SeoSnapshot = (await import('../models/SeoSnapshot.js')).default;
    Backlink = (await import('../models/Backlink.js')).default;
    createAuthToken = (await import('../utils/tokenHelper.js')).createAuthToken;
    ({ dataForSeoProvider } = await import('../services/seo/dataForSeoProvider.js'));
    ({ seoService } = await import('../services/seo/seoService.js'));
    ({ seoCache } = await import('../services/seo/cacheService.js'));
    ({ backlinkStorageService } = await import('../services/backlinkStorageService.js'));
  });

  after(async () => {
    global.fetch = originalFetch;
    restoreEnv();
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    process.env.SEO_PROVIDER = 'dataforseo';
    process.env.DATAFORSEO_LOGIN = '  dfs-test-login@example.com  ';
    process.env.DATAFORSEO_PASSWORD = '  dfs-test-secret-pass  ';
    delete process.env.MOZ_API_TOKEN;
    process.env.SEO_ALLOW_MOZ_FALLBACK = 'false';

    seoCache.clear();
    seoService.clearCooldowns();
    global.fetch = originalFetch;

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      Subscription.deleteMany({}),
      SeoSnapshot.deleteMany({}),
      Backlink.deleteMany({})
    ]);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    restoreEnv();
  });

  async function createTestContext(plan = 'starter') {
    const user = await User.create({
      name: 'SEO Owner',
      email: `seo-${Date.now()}@example.com`,
      password: 'hashed-password-value'
    });
    await Subscription.create({
      userId: user._id,
      plan,
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });
    const website = await Website.create({
      userId: user._id,
      name: 'Example Domain',
      domain: 'example.com',
      url: 'https://example.com',
      verificationToken: 'verify-dfs-123'
    });
    const token = createAuthToken(user);
    return { user, website, token };
  }

  it('validates credentials, rejects placeholders, constructs trimmed Basic Auth, and reports provider status', () => {
    assert.equal(dataForSeoProvider.isConfigured(), true);
    const expectedBasic = Buffer.from('dfs-test-login@example.com:dfs-test-secret-pass').toString('base64');
    assert.equal(dataForSeoProvider.getAuthHeader(), `Basic ${expectedBasic}`);

    const status = seoService.getProviderStatus();
    assert.equal(status.activeProvider, 'dataforseo');
    assert.equal(status.id, 'dataforseo');
    assert.equal(status.configured, true);
    assert.equal(status.fallbackEnabled, false);
    assert.equal(JSON.stringify(status).includes('dfs-test-secret-pass'), false);

    // Reject placeholder credentials
    process.env.DATAFORSEO_LOGIN = 'your_dataforseo_api_login_here';
    process.env.DATAFORSEO_PASSWORD = 'your_dataforseo_api_password_here';
    assert.equal(dataForSeoProvider.isConfigured(), false);
    assert.deepEqual(dataForSeoProvider.getStatus().missingEnvVars, [
      'DATAFORSEO_LOGIN',
      'DATAFORSEO_PASSWORD'
    ]);
    assert.throws(
      () => dataForSeoProvider.getAuthHeader(),
      (err) => err.code === 'PROVIDER_UNCONFIGURED' && err.status === 503
    );

    // Supports switching back to Moz cleanly via SEO_PROVIDER=moz
    process.env.SEO_PROVIDER = 'moz';
    assert.equal(seoService.getProviderStatus().activeProvider, 'moz');
  });

  it('normalizes domain, fetches DataForSEO summary & zero-dofollow ratio without leaking credentials', async () => {
    const calls = [];
    global.fetch = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return new Response(
        JSON.stringify(
          buildSummaryResponse({
            rank: 420,
            backlinks: 100,
            referringDomains: 25,
            dofollow: 0,
            nofollow: 100,
            brokenBacklinks: 4,
            spamScore: 9
          })
        ),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const overview = await seoService.getOverview('https://www.Example.COM/blog?ref=1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.dataforseo.com/v3/backlinks/summary/live');
    assert.equal(calls[0].body[0].target, 'example.com');
    assert.ok(calls[0].init.headers.Authorization.startsWith('Basic '));

    assert.equal(overview.providerId, 'dataforseo');
    assert.equal(overview.data.domainAuthority, 42);
    assert.equal(overview.data.domainRating, 42);
    assert.equal(overview.data.pageAuthority, null);
    assert.equal(overview.availability.pageAuthority, false);
    assert.equal(overview.data.dofollowBacklinks, 0);
    assert.equal(overview.data.dofollowRatio, 0);
    assert.equal(overview.availability.dofollowRatio, true);
    assert.equal(overview.data.brokenBacklinks, 4);
    assert.equal(overview.data.spamScore, 9);
    assert.equal(overview.attribution, 'Data provided by DataForSEO Backlinks API v3');

    const metrics = await seoService.getDomainMetrics('example.com');
    assert.equal(metrics.cached, true);
    assert.equal(calls.length, 1);
    assert.equal(metrics.data.pageAuthority, null);
    assert.equal(metrics.data.referringMainDomains, 125);
    assert.equal(metrics.data.referringIps, 110);
    assert.equal(metrics.data.referringSubnets, 95);
  });

  it('normalizes backlink rows with sourceDomain and isBroken, caches results, and persists broken status', async () => {
    let fetchCount = 0;
    global.fetch = async (url) => {
      fetchCount += 1;
      assert.equal(url, 'https://api.dataforseo.com/v3/backlinks/backlinks/live');
      return new Response(JSON.stringify(buildBacklinksListResponse()), { status: 200 });
    };

    const rows = await seoService.fetchBacklinks('https://www.example.com/pricing', { limit: 25 });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].provider, 'dataforseo');
    assert.equal(rows[0].sourceDomain, 'blog.partnerdomain.io');
    assert.equal(rows[0].linkType, 'dofollow');
    assert.equal(rows[0].sourceDomainAuthority, 65);
    assert.equal(rows[0].sourcePageAuthority, 34);
    assert.equal(rows[0].meta.isBroken, false);

    assert.equal(rows[1].sourceDomain, 'oldsite.org');
    assert.equal(rows[1].linkType, 'nofollow');
    assert.equal(rows[1].meta.isBroken, true);

    // Second call uses provider-scoped backlinks cache
    const cachedRows = await seoService.fetchBacklinks('example.com', { limit: 25 });
    assert.equal(cachedRows.length, 2);
    assert.equal(fetchCount, 1);

    // Persist rows and verify broken backlink status is stored
    const { user, website } = await createTestContext();
    await backlinkStorageService.saveBacklinks({
      userId: user._id,
      websiteId: website._id,
      backlinksList: rows,
      provider: 'dataforseo'
    });
    const storedBroken = await Backlink.findOne({ websiteId: website._id, sourceDomain: 'oldsite.org' });
    assert.equal(storedBroken.status, 'broken');
    assert.equal(storedBroken.provider, 'dataforseo');
  });

  it('classifies HTTP 401, 402, 403, 429, timeout (504), and task-level errors without swallowing fetchBacklinks errors', async () => {
    // 401
    global.fetch = async () => new Response('Unauthorized', { status: 401 });
    await assert.rejects(
      () => dataForSeoProvider.fetchBacklinkSummary('example.com'),
      (err) => err.code === 'PROVIDER_AUTH_FAILED' && err.status === 401
    );

    // 402
    global.fetch = async () => new Response('Payment required', { status: 402 });
    await assert.rejects(
      () => dataForSeoProvider.fetchBacklinks('example.com'),
      (err) => err.code === 'PROVIDER_INSUFFICIENT_FUNDS' && err.status === 402
    );

    // 403
    global.fetch = async () =>
      new Response(JSON.stringify({ status_message: 'IP address is not whitelisted' }), { status: 403 });
    await assert.rejects(
      () => dataForSeoProvider.fetchBacklinkSummary('example.com'),
      (err) => err.code === 'PROVIDER_FORBIDDEN' && err.status === 403
    );

    // 429
    global.fetch = async () => new Response('Too Many Requests', { status: 429 });
    await assert.rejects(
      () => dataForSeoProvider.fetchBacklinks('example.com'),
      (err) => err.code === 'PROVIDER_RATE_LIMIT' && err.status === 429
    );

    // Timeout -> 504
    global.fetch = async () => {
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    };
    await assert.rejects(
      () => dataForSeoProvider.fetchBacklinkSummary('example.com'),
      (err) => err.code === 'PROVIDER_TIMEOUT' && err.status === 504
    );

    // Task-level errors inside HTTP 200 envelope (e.g., 40200 insufficient funds, 40501 task error)
    global.fetch = async () =>
      new Response(
        JSON.stringify(buildSummaryResponse({ taskStatusCode: 40200, statusMessage: 'Payment Required.' })),
        { status: 200 }
      );
    await assert.rejects(
      () => dataForSeoProvider.fetchBacklinkSummary('example.com'),
      (err) => err.code === 'PROVIDER_INSUFFICIENT_FUNDS' && err.status === 402
    );

    global.fetch = async () =>
      new Response(
        JSON.stringify(buildBacklinksListResponse({ taskStatusCode: 40501, statusMessage: 'Invalid Field: target' })),
        { status: 200 }
      );
    await assert.rejects(
      () => dataForSeoProvider.fetchBacklinks('example.com'),
      (err) => err.code === 'PROVIDER_TASK_ERROR' && err.status === 400
    );
  });

  it('enforces provider-specific cooldowns and optional Moz fallback only on non-auth/non-config errors', async () => {
    let callCount = 0;
    global.fetch = async (url) => {
      callCount += 1;
      if (url.includes('api.dataforseo.com')) {
        return new Response('Rate limited', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              domain_authority: 55,
              page_authority: 41,
              external_pages_to_root_domain: 800,
              root_domains_to_root_domain: 90,
              spam_score: 3
            }
          ]
        }),
        { status: 200 }
      );
    };

    // 1. Trigger a 429 on DataForSEO when fallback is disabled
    await assert.rejects(
      () => seoService.getBacklinkSummary('cooldown-site.com'),
      (err) => err.code === 'PROVIDER_RATE_LIMIT'
    );

    // Rapid unforced retry on DataForSEO hits provider cooldown
    await assert.rejects(
      () => seoService.getBacklinkSummary('cooldown-site.com'),
      (err) => err.code === 'RATE_LIMIT_COOLDOWN'
    );

    // Switching to Moz for the same domain must NOT hit DataForSEO's cooldown
    process.env.SEO_PROVIDER = 'moz';
    process.env.MOZ_API_TOKEN = 'test-moz-token-xyz';
    const mozDirect = await seoService.getBacklinkSummary('cooldown-site.com');
    assert.equal(mozDirect.providerId, 'moz');
    assert.equal(mozDirect.data.domainAuthority, 55);

    // 2. Optional Moz fallback enabled on transient DataForSEO failure
    seoCache.clear();
    seoService.clearCooldowns();
    process.env.SEO_PROVIDER = 'dataforseo';
    process.env.SEO_ALLOW_MOZ_FALLBACK = 'true';
    const fallbackRes = await seoService.getOverview('fallback-site.com');
    assert.equal(fallbackRes.providerId, 'moz');
    assert.equal(fallbackRes.fallbackUsed, true);
    assert.equal(fallbackRes.primaryProviderId, 'dataforseo');

    // 3. Never fall back when DataForSEO fails with 401 auth failure or missing credentials
    seoCache.clear();
    seoService.clearCooldowns();
    global.fetch = async (url) => {
      assert.ok(url.includes('api.dataforseo.com'), 'Must not call Moz when DataForSEO returns 401');
      return new Response('Unauthorized', { status: 401 });
    };
    await assert.rejects(
      () => seoService.getBacklinkSummary('auth-fail-site.com'),
      (err) => err.code === 'PROVIDER_AUTH_FAILED'
    );
    assert.ok(callCount >= 1);
  });

  it('preserves existing /api/seo/* HTTP contracts end-to-end with DataForSEO as primary provider', async () => {
    const { website, token } = await createTestContext();

    global.fetch = async (url) => {
      if (url.endsWith('/backlinks/summary/live')) {
        return new Response(JSON.stringify(buildSummaryResponse()), { status: 200 });
      }
      if (url.endsWith('/backlinks/backlinks/live')) {
        return new Response(JSON.stringify(buildBacklinksListResponse()), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const statusRes = await request(app)
      .get('/api/seo/provider-status')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    assert.equal(statusRes.body.data.activeProvider, 'dataforseo');
    assert.equal(statusRes.body.data.configured, true);

    const syncRes = await request(app)
      .post(`/api/seo/sync?websiteId=${website._id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    assert.equal(syncRes.body.success, true);
    assert.equal(syncRes.body.overview.providerId, 'dataforseo');
    assert.equal(syncRes.body.overview.data.domainAuthority, 42);
    assert.equal(syncRes.body.overview.data.dofollowRatio, 72);
    assert.equal(syncRes.body.backlinksSaved, 2);

    const storedSnapshot = await SeoSnapshot.findOne({ websiteId: website._id });
    assert.equal(storedSnapshot.provider, 'dataforseo');
    assert.equal(storedSnapshot.dofollowBacklinks, 900);
    assert.equal(storedSnapshot.nofollowBacklinks, 350);
    assert.equal(storedSnapshot.brokenBacklinks, 8);
  });
});
