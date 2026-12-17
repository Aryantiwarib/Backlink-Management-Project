import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let Website;
let Article;
let Prospect;
let Campaign;
let Backlink;
let RevokedToken;
let createAuthToken;
let prospectService;
let campaignService;
let backlinkStorageService;
let articleService;
let discountTokenService;
let contactDiscoveryService;
let exportArticleDocument;

describe('Security Remediation Batch 3: Admin Auth, Token Revocation, XSS, ReDoS & NoSQLi', () => {
  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    app = (await import('../app.js')).default;
    User = (await import('../models/User.js')).default;
    Website = (await import('../models/Website.js')).default;
    Article = (await import('../models/Article.js')).default;
    Prospect = (await import('../models/Prospect.js')).default;
    Campaign = (await import('../models/Campaign.js')).default;
    Backlink = (await import('../models/Backlink.js')).default;
    RevokedToken = (await import('../models/RevokedToken.js')).default;
    createAuthToken = (await import('../utils/tokenHelper.js')).createAuthToken;
    prospectService = (await import('../services/discovery/prospectService.js')).prospectService;
    campaignService = (await import('../services/campaignService.js')).campaignService;
    backlinkStorageService = (await import('../services/backlinkStorageService.js')).backlinkStorageService;
    articleService = (await import('../services/content/articleService.js')).articleService;
    discountTokenService = (await import('../services/discountTokenService.js')).discountTokenService;
    contactDiscoveryService = (await import('../services/discovery/contactDiscoveryService.js')).contactDiscoveryService;
    exportArticleDocument = (await import('../services/content/articleExportService.js')).exportArticleDocument;
  });

  after(async () => {
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      Article.deleteMany({}),
      Prospect.deleteMany({}),
      Campaign.deleteMany({}),
      Backlink.deleteMany({}),
      RevokedToken.deleteMany({})
    ]);
  });

  describe('1. Admin Authorization, Session/Token Lifecycle & Account Status', () => {
    it('enforces authoritative admin checks, ignores client role claims, and handles missing/expired/revoked/disabled/deleted accounts', async () => {
      // Client-submitted role: 'admin' on signup is ignored
      const signupRes = await request(app).post('/api/auth/signup').send({
        name: 'Normal Guy',
        email: 'normal.guy@example.com',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        role: 'admin'
      });
      assert.equal(signupRes.status, 201);
      assert.equal(signupRes.body.data.role, 'user');

      const normalUser = await User.findOne({ email: 'normal.guy@example.com' });
      const normalToken = signupRes.body.data.token;

      // Normal user attempting admin routes fails cleanly (403)
      const userAdminRes1 = await request(app)
        .get('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${normalToken}`);
      assert.equal(userAdminRes1.status, 403);

      const userAdminRes2 = await request(app)
        .get('/api/admin/image-credits/purchases')
        .set('Authorization', `Bearer ${normalToken}`);
      assert.equal(userAdminRes2.status, 403);

      // Even if a token payload claims role: 'admin', DB role is re-verified authoritatively
      const forgedRoleToken = createAuthToken({
        _id: normalUser._id,
        email: normalUser.email,
        role: 'admin',
        tokenVersion: normalUser.tokenVersion
      });
      const forgedRoleRes = await request(app)
        .get('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${forgedRoleToken}`);
      assert.equal(forgedRoleRes.status, 403);

      // Legitimate admin user accesses admin routes cleanly
      const adminHash = await bcrypt.hash('AdminPassword123!', 10);
      const adminUser = await User.create({
        name: 'Real Admin',
        email: 'real.admin@example.com',
        password: adminHash,
        role: 'admin'
      });
      const adminLogin = await request(app).post('/api/auth/login').send({
        email: 'real.admin@example.com',
        password: 'AdminPassword123!'
      });
      assert.equal(adminLogin.status, 200);
      assert.equal(adminLogin.body.data.role, 'admin');
      const adminToken = adminLogin.body.data.token;

      const okAdminRes = await request(app)
        .get('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(okAdminRes.status, 200);

      // Missing / invalid / expired tokens are rejected (401)
      const missingRes = await request(app).get('/api/auth/me');
      assert.equal(missingRes.status, 401);

      const invalidRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer not.a.valid.token');
      assert.equal(invalidRes.status, 401);

      const expiredToken = createAuthToken(adminUser, -10000);
      const expiredRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);
      assert.equal(expiredRes.status, 401);

      // Logout revokes the Bearer token immediately
      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(logoutRes.status, 200);

      const afterLogoutRes = await request(app)
        .get('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(afterLogoutRes.status, 401);
      assert.equal(afterLogoutRes.body.code, 'TOKEN_REVOKED');

      // logout-all invalidates previously issued tokens & cookie sessions via tokenVersion bump
      const agent = request.agent(app);
      const agentLogin = await agent.post('/api/auth/login').send({
        email: 'real.admin@example.com',
        password: 'AdminPassword123!'
      });
      const secondToken = createAuthToken(await User.findById(adminUser._id));

      const beforeLogoutAll = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${secondToken}`);
      assert.equal(beforeLogoutAll.status, 200);

      const logoutAllRes = await agent
        .post('/api/auth/logout-all')
        .set('X-CSRF-Token', agentLogin.body.csrfToken);
      assert.equal(logoutAllRes.status, 200);

      const afterLogoutAll = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${secondToken}`);
      assert.equal(afterLogoutAll.status, 401);
      assert.equal(afterLogoutAll.body.code, 'TOKEN_REVOKED');

      // Disabled accounts are blocked cleanly across Bearer, login, and session
      await User.updateOne({ _id: adminUser._id }, { $set: { isDisabled: true, disabledAt: new Date() } });
      const freshTokenForDisabled = createAuthToken(await User.findById(adminUser._id));
      const disabledBearerRes = await request(app)
        .get('/api/admin/discount-tokens')
        .set('Authorization', `Bearer ${freshTokenForDisabled}`);
      assert.equal(disabledBearerRes.status, 403);
      assert.equal(disabledBearerRes.body.code, 'ACCOUNT_DISABLED');

      const disabledLoginRes = await request(app).post('/api/auth/login').send({
        email: 'real.admin@example.com',
        password: 'AdminPassword123!'
      });
      assert.equal(disabledLoginRes.status, 401);

      // Deleted accounts fail cleanly (401)
      await User.deleteOne({ _id: adminUser._id });
      const deletedRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${freshTokenForDisabled}`);
      assert.equal(deletedRes.status, 401);
    });
  });

  describe('2. Server-Side Export XSS & Safe URL Sanitization', () => {
    it('strips javascript:/vbscript:/data URLs and escapes script/event payloads in HTML exports while keeping HTTPS links', async () => {
      const user = await User.create({
        name: 'Export Author',
        email: 'export.author@example.com',
        password: 'Password123!'
      });
      const website = await Website.create({
        userId: user._id,
        name: 'Author Site',
        domain: 'author-site.example',
        url: 'https://author-site.example',
        verificationToken: 'tok-export',
        verificationStatus: 'verified'
      });

      const article = await Article.create({
        userId: user._id,
        websiteId: website._id,
        title: 'XSS Guard <script>alert(1)</script>',
        slug: 'xss-guard',
        primaryKeyword: 'xss prevention',
        subtitle: '<img src=x onerror=alert(2)>',
        introduction:
          'Safe link [Guide](https://example.com/guide) and bad link [Click](javascript:alert(3)) and [Bad](//evil.example/a).',
        sections: [
          {
            heading: 'Section <svg onload=alert(4)>',
            content: 'Body with [Ref](https://docs.example.org) and <script>evil()</script>',
            imageUrl: 'javascript:alert(5)',
            order: 0
          }
        ],
        conclusion: 'Done [Next](vbscript:msgbox(1)).',
        status: 'draft'
      });

      const exported = await exportArticleDocument({
        article: article.toObject(),
        userId: user._id,
        format: 'html'
      });

      const html = exported.buffer.toString('utf8');
      assert.ok(!/<script>alert/i.test(html), 'Script tags must be escaped/neutralized');
      assert.ok(!/javascript:alert/i.test(html), 'javascript: hrefs must not appear');
      assert.ok(!/vbscript:/i.test(html), 'vbscript: hrefs must not appear');
      assert.ok(!/<img[^>]+onerror=/i.test(html), 'Raw HTML img tags must be escaped');
      assert.match(html, /href="https:\/\/example\.com\/guide"/);
      assert.match(html, /href="https:\/\/docs\.example\.org\/?"/);
    });
  });

  describe('3. ReDoS Prevention & MongoDB Query Sanitization', () => {
    it('blocks NoSQL operator injection ($ne, $gt, $where, $regex) and enforces sort allowlists & safe ReDoS handling', async () => {
      const signup = await request(app).post('/api/auth/signup').send({
        name: 'Query User',
        email: 'query.user@example.com',
        password: 'Password123!',
        confirmPassword: 'Password123!'
      });
      const userId = signup.body.data.id || signup.body.data._id;
      const token = signup.body.data.token;

      const site = await Website.create({
        userId,
        name: 'Query Site',
        domain: 'query-site.example',
        url: 'https://query-site.example',
        verificationToken: 'tok-q',
        verificationStatus: 'verified'
      });

      await Prospect.create([
        {
          userId,
          websiteId: site._id,
          prospectDomain: 'alpha-blog.example',
          prospectUrl: 'https://alpha-blog.example/contact',
          status: 'saved',
          source: 'manual',
          opportunityScore: 80
        },
        {
          userId,
          websiteId: site._id,
          prospectDomain: 'beta-news.example',
          prospectUrl: 'https://beta-news.example/about',
          status: 'qualified',
          source: 'manual',
          opportunityScore: 60
        }
      ]);

      await Campaign.create({
        userId,
        websiteId: site._id,
        name: 'Spring Outreach (v2)',
        campaignType: 'Guest Posting',
        status: 'active',
        targetBacklinks: 10
      });

      // 1) Body NoSQL injection on login ($gt / $ne) is rejected with 400 INVALID_QUERY_OPERATOR
      const loginNoSql = await request(app)
        .post('/api/auth/login')
        .send({ email: { $gt: '' }, password: { $ne: '' } });
      assert.equal(loginNoSql.status, 400);
      assert.equal(loginNoSql.body.code, 'INVALID_QUERY_OPERATOR');

      // 2) Query parameter operator injection (?status[$ne]=draft, ?search[$regex]=.*, ?$where=...) rejected with 400
      const articleNoSql = await request(app)
        .get(`/api/articles/${site._id}?status[$ne]=published`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(articleNoSql.status, 400);
      assert.equal(articleNoSql.body.code, 'INVALID_QUERY_OPERATOR');

      const prospectNoSql = await request(app)
        .get(`/api/prospects/${site._id}?search[$regex]=.*`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(prospectNoSql.status, 400);
      assert.equal(prospectNoSql.body.code, 'INVALID_QUERY_OPERATOR');

      const whereNoSql = await request(app)
        .get(`/api/campaigns/${site._id}?$where=sleep(1000)`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(whereNoSql.status, 400);
      assert.equal(whereNoSql.body.code, 'INVALID_QUERY_OPERATOR');

      // 3) Direct service-level operator rejection + length bounds + ReDoS resistance
      await assert.rejects(
        () => prospectService.getSavedProspects({ userId, websiteId: site._id, status: { $ne: 'ignored' } }),
        (err) => err.code === 'INVALID_QUERY_OPERATOR'
      );
      await assert.rejects(
        () => campaignService.getCampaigns({ userId, websiteId: site._id, search: { $regex: '.*' } }),
        (err) => err.code === 'INVALID_QUERY_OPERATOR'
      );
      await assert.rejects(
        () => backlinkStorageService.getSavedBacklinks({ userId, websiteId: site._id, search: 'a'.repeat(501) }),
        (err) => err.code === 'SEARCH_QUERY_TOO_LONG'
      );
      await assert.rejects(
        () => articleService.listArticles({ userId, websiteId: site._id, filters: { status: { $gt: '' } } }),
        (err) => err.code === 'INVALID_QUERY_OPERATOR'
      );
      await assert.rejects(
        () => discountTokenService.listTokens({ status: { $ne: 'expired' } }),
        (err) => err.code === 'INVALID_QUERY_OPERATOR'
      );

      // 4) Malicious regex pattern is escaped literally and returns safely in milliseconds
      const redosAttempt = await request(app)
        .get(`/api/campaigns/${site._id}?search=${encodeURIComponent('(a+)+$')}`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(redosAttempt.status, 200);
      assert.equal(redosAttempt.body.campaigns.length, 0);

      // Literal metacharacters like "(v2)" still match legitimate records cleanly
      const validLiteralSearch = await request(app)
        .get(`/api/campaigns/${site._id}?search=${encodeURIComponent('(v2)')}`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(validLiteralSearch.status, 200);
      assert.equal(validLiteralSearch.body.campaigns.length, 1);

      // 5) Legitimate filtering, allowlisted sorting & pagination remain intact; unknown sortBy falls back safely
      const listRes = await request(app)
        .get(`/api/prospects/${site._id}?status=saved&sortBy=opportunityScore&sortOrder=desc&page=1&limit=10`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(listRes.status, 200);
      assert.equal(listRes.body.prospects.length, 1);
      assert.equal(listRes.body.prospects[0].prospectDomain, 'alpha-blog.example');

      const badSortRes = await request(app)
        .get(`/api/prospects/${site._id}?sortBy=$where&sortOrder=asc`)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(badSortRes.status, 200);
      assert.equal(badSortRes.body.prospects.length, 2);

      // 6) Adversarial ReDoS input against contactDiscoveryService email extraction completes quickly
      const started = Date.now();
      const adversarial = 'user@' + 'a.'.repeat(2500) + 'invalid_end';
      const extracted = contactDiscoveryService.extractEmails(adversarial, 'https://example.com');
      assert.ok(Date.now() - started < 500, 'Adversarial email extraction must finish without ReDoS backtracking');
      assert.equal(Array.isArray(extracted), true);
    });
  });
});
