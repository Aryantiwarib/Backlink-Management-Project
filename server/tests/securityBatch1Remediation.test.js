import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let Website;
let createAuthToken;

describe('Security Remediation Batch 1: Google-Only Account Takeover, CORS & CSRF', () => {
  before(async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_webhook_secret_batch1';
    mongoServer = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    const appModule = await import('../app.js');
    app = appModule.default;

    User = (await import('../models/User.js')).default;
    Website = (await import('../models/Website.js')).default;
    createAuthToken = (await import('../utils/tokenHelper.js')).createAuthToken;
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
      Website.deleteMany({})
    ]);
  });

  describe('1. Google-Only Account Takeover Prevention', () => {
    it('rejects signup for an existing Google-only user with 409 and never sets password', async () => {
      const googleUser = await User.create({
        name: 'Google User',
        email: 'google.user@example.com',
        googleId: 'google-sub-12345',
        providers: ['google'],
        role: 'user'
      });

      const res = await request(app)
        .post('/api/auth/signup')
        .send({
          name: 'Attacker',
          email: 'google.user@example.com',
          password: 'AttackerPassword123!',
          confirmPassword: 'AttackerPassword123!'
        });

      assert.equal(res.status, 409);
      assert.equal(res.body.success, false);
      assert.equal(res.body.data?.token, undefined);

      const refreshed = await User.findById(googleUser._id);
      assert.equal(refreshed.password, undefined);
      assert.deepEqual(refreshed.providers, ['google']);

      const loginAttempt = await request(app)
        .post('/api/auth/login')
        .send({
          email: 'google.user@example.com',
          password: 'AttackerPassword123!'
        });
      assert.equal(loginAttempt.status, 401);
    });

    it('prevents unauthenticated takeover of a Google-only administrator account', async () => {
      const googleAdmin = await User.create({
        name: 'Google Admin',
        email: 'admin.google@example.com',
        googleId: 'google-admin-sub-999',
        providers: ['google'],
        role: 'admin'
      });

      const res = await request(app)
        .post('/api/auth/signup')
        .send({
          name: 'Takeover Admin',
          email: 'ADMIN.GOOGLE@example.com',
          password: 'EvilAdminPass999!',
          confirmPassword: 'EvilAdminPass999!'
        });

      assert.equal(res.status, 409);
      assert.equal(res.body.data?.token, undefined);
      assert.equal(res.headers['set-cookie'], undefined);

      const refreshed = await User.findById(googleAdmin._id);
      assert.equal(refreshed.password, undefined);
      assert.equal(refreshed.role, 'admin');
    });

    it('rejects unauthenticated requests to /api/auth/set-password', async () => {
      const res = await request(app)
        .post('/api/auth/set-password')
        .send({
          password: 'NewPassword123!',
          confirmPassword: 'NewPassword123!'
        });

      assert.equal(res.status, 401);
    });

    it('allows authenticated Google-only user (preserving admin role) to set local password cleanly', async () => {
      const googleAdmin = await User.create({
        name: 'Verified Google Admin',
        email: 'verified.admin@example.com',
        googleId: 'google-admin-verified-1',
        providers: ['google'],
        role: 'admin'
      });

      const adminToken = createAuthToken(googleAdmin);

      // Mismatched confirmEmail is rejected
      const mismatchEmailRes = await request(app)
        .post('/api/auth/set-password')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          confirmEmail: 'someone.else@example.com',
          password: 'StrongPassword123!',
          confirmPassword: 'StrongPassword123!'
        });
      assert.equal(mismatchEmailRes.status, 403);

      // Valid authenticated request succeeds and preserves role & providers
      const setRes = await request(app)
        .post('/api/auth/set-password')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          confirmEmail: 'verified.admin@example.com',
          password: 'StrongPassword123!',
          confirmPassword: 'StrongPassword123!'
        });

      assert.equal(setRes.status, 200);
      assert.equal(setRes.body.success, true);
      assert.equal(setRes.body.data.role, 'admin');
      assert.equal(setRes.body.data.password, undefined);
      assert.ok(setRes.body.data.token, 'Refreshed Bearer token should be returned after set-password');

      // Prior Bearer token must now be invalidated (Batch 4 tokenVersion bump)
      const staleRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(staleRes.status, 401);

      const refreshedAdminToken = setRes.body.data.token;

      const updated = await User.findById(googleAdmin._id);
      assert.equal(updated.role, 'admin');
      assert.ok(updated.providers.includes('google'));
      assert.ok(updated.providers.includes('local'));

      // Can now authenticate with local password
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({
          email: 'verified.admin@example.com',
          password: 'StrongPassword123!'
        });
      assert.equal(loginRes.status, 200);
      assert.equal(loginRes.body.data.role, 'admin');

      // Subsequent password change requires currentPassword
      const noCurrentRes = await request(app)
        .post('/api/auth/set-password')
        .set('Authorization', `Bearer ${refreshedAdminToken}`)
        .send({
          password: 'AnotherPassword123!',
          confirmPassword: 'AnotherPassword123!'
        });
      assert.equal(noCurrentRes.status, 400);

      const wrongCurrentRes = await request(app)
        .post('/api/auth/set-password')
        .set('Authorization', `Bearer ${refreshedAdminToken}`)
        .send({
          currentPassword: 'WrongPassword!',
          password: 'AnotherPassword123!',
          confirmPassword: 'AnotherPassword123!'
        });
      assert.equal(wrongCurrentRes.status, 401);

      const validChangeRes = await request(app)
        .post('/api/auth/set-password')
        .set('Authorization', `Bearer ${refreshedAdminToken}`)
        .send({
          currentPassword: 'StrongPassword123!',
          password: 'AnotherPassword123!',
          confirmPassword: 'AnotherPassword123!'
        });
      assert.equal(validChangeRes.status, 200);
    });

    it('preserves normal signup and enforces 409 for duplicate local signup while ignoring role escalation', async () => {
      const signupRes = await request(app)
        .post('/api/auth/signup')
        .send({
          name: 'Normal User',
          email: 'normal.user@example.com',
          password: 'Password123!',
          confirmPassword: 'Password123!',
          role: 'admin'
        });

      assert.equal(signupRes.status, 201);
      assert.equal(signupRes.body.data.role, 'user');

      const dupRes = await request(app)
        .post('/api/auth/signup')
        .send({
          name: 'Duplicate',
          email: 'normal.user@example.com',
          password: 'Password123!',
          confirmPassword: 'Password123!'
        });

      assert.equal(dupRes.status, 409);
    });
  });

  describe('2. Explicit CORS Origin Allowlist', () => {
    it('allows trusted origins with credentials and X-CSRF-Token header support', async () => {
      const res = await request(app)
        .options('/api/websites')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'Content-Type, Authorization, X-CSRF-Token');

      assert.equal(res.status, 204);
      assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
      assert.equal(res.headers['access-control-allow-credentials'], 'true');
      assert.match(res.headers['access-control-allow-headers'] || '', /X-CSRF-Token/i);
    });

    it('rejects untrusted origins without reflecting Origin or granting credentials', async () => {
      const getRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://untrusted-attacker.example');

      assert.equal(getRes.status, 403);
      assert.equal(getRes.headers['access-control-allow-origin'], undefined);
      assert.equal(getRes.headers['access-control-allow-credentials'], undefined);

      const preflightRes = await request(app)
        .options('/api/websites')
        .set('Origin', 'https://untrusted-attacker.example')
        .set('Access-Control-Request-Method', 'POST');

      assert.equal(preflightRes.status, 403);
      assert.equal(preflightRes.headers['access-control-allow-origin'], undefined);
      assert.equal(preflightRes.headers['access-control-allow-credentials'], undefined);
    });

    it('enforces strict configured production allowlist when NODE_ENV=production', async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevClientUrl = process.env.CLIENT_URL;
      const prevAllowed = process.env.ALLOWED_ORIGINS;
      const prevCorsAllowed = process.env.CORS_ALLOWED_ORIGINS;

      try {
        process.env.NODE_ENV = 'production';
        process.env.CLIENT_URL = 'https://app.linkora.example';
        process.env.ALLOWED_ORIGINS = 'https://preview.linkora.example';
        delete process.env.CORS_ALLOWED_ORIGINS;

        const allowedProd = await request(app)
          .get('/api/health')
          .set('Origin', 'https://app.linkora.example');
        assert.equal(allowedProd.status, 200);
        assert.equal(allowedProd.headers['access-control-allow-origin'], 'https://app.linkora.example');
        assert.equal(allowedProd.headers['access-control-allow-credentials'], 'true');

        const allowedSecondary = await request(app)
          .get('/api/health')
          .set('Origin', 'https://preview.linkora.example');
        assert.equal(allowedSecondary.status, 200);
        assert.equal(allowedSecondary.headers['access-control-allow-origin'], 'https://preview.linkora.example');

        // Localhost is not implicitly allowed in production unless configured
        const blockedLocalhost = await request(app)
          .get('/api/health')
          .set('Origin', 'http://localhost:5173');
        assert.equal(blockedLocalhost.status, 403);
        assert.equal(blockedLocalhost.headers['access-control-allow-origin'], undefined);
        assert.equal(blockedLocalhost.headers['access-control-allow-credentials'], undefined);
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        if (prevClientUrl === undefined) delete process.env.CLIENT_URL;
        else process.env.CLIENT_URL = prevClientUrl;
        if (prevAllowed === undefined) delete process.env.ALLOWED_ORIGINS;
        else process.env.ALLOWED_ORIGINS = prevAllowed;
        if (prevCorsAllowed === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
        else process.env.CORS_ALLOWED_ORIGINS = prevCorsAllowed;
      }
    });
  });

  describe('3. CSRF Defense & Razorpay Webhook Compatibility', () => {
    it('blocks cookie-authenticated mutations lacking X-CSRF-Token and accepts matching session CSRF token', async () => {
      await request(app)
        .post('/api/auth/signup')
        .send({
          name: 'Cookie User',
          email: 'cookie.user@example.com',
          password: 'CookiePassword123!',
          confirmPassword: 'CookiePassword123!'
        });

      const agent = request.agent(app);
      const loginRes = await agent
        .post('/api/auth/login')
        .send({
          email: 'cookie.user@example.com',
          password: 'CookiePassword123!'
        });

      assert.equal(loginRes.status, 200);
      assert.ok(loginRes.body.csrfToken);

      // Safe GET request works cleanly with cookie session
      const getRes = await agent.get('/api/websites');
      assert.equal(getRes.status, 200);

      // Mutation using ONLY session cookie (missing X-CSRF-Token) is blocked
      const missingCsrfRes = await agent
        .post('/api/websites')
        .send({ url: 'https://csrf-blocked.example', name: 'Blocked Site' });
      assert.equal(missingCsrfRes.status, 403);
      assert.equal(missingCsrfRes.body.code, 'CSRF_TOKEN_INVALID');

      // Mutation spoofing an invalid Bearer token + invalid CSRF token is still blocked
      const forgedTokenRes = await agent
        .post('/api/websites')
        .set('Authorization', 'Bearer invalid.jwt.token')
        .set('X-CSRF-Token', 'forged-csrf-token')
        .send({ url: 'https://csrf-forged.example', name: 'Forged Site' });
      assert.equal(forgedTokenRes.status, 403);

      // Untrusted Referer on cookie-authenticated mutation is blocked even with CSRF token
      const badRefererRes = await agent
        .post('/api/websites')
        .set('Referer', 'https://attacker.example/exploit.html')
        .set('X-CSRF-Token', loginRes.body.csrfToken)
        .send({ url: 'https://csrf-referer.example', name: 'Bad Referer' });
      assert.equal(badRefererRes.status, 403);
      assert.equal(badRefererRes.body.code, 'CSRF_ORIGIN_FORBIDDEN');

      // Ensure zero sites created by blocked CSRF requests
      assert.equal(await Website.countDocuments({}), 0);

      // Legitimate authenticated browser mutation with valid X-CSRF-Token succeeds
      const validRes = await agent
        .post('/api/websites')
        .set('Origin', 'http://localhost:5173')
        .set('X-CSRF-Token', loginRes.body.csrfToken)
        .send({ url: 'https://legit-site.example', name: 'Legit Site' });

      assert.equal(validRes.status, 201);
      assert.equal(validRes.body.success, true);
      assert.equal(await Website.countDocuments({}), 1);

      // Legitimate frontend request with Bearer token + session cookie + X-CSRF-Token also works
      const createdId = validRes.body.data?._id || validRes.body.website?._id;
      const bearerAndCookieRes = await agent
        .put(`/api/websites/${createdId}`)
        .set('Origin', 'http://localhost:5173')
        .set('Authorization', `Bearer ${loginRes.body.data.token}`)
        .set('X-CSRF-Token', loginRes.body.csrfToken)
        .send({ name: 'Legit Site Updated' });
      assert.equal(bearerAndCookieRes.status, 200);
      assert.equal(
        bearerAndCookieRes.body.data?.name || bearerAndCookieRes.body.website?.name,
        'Legit Site Updated'
      );

      // Logout using cookie session also enforces CSRF protection
      const blockedLogoutRes = await agent.post('/api/auth/logout');
      assert.equal(blockedLogoutRes.status, 403);

      const validLogoutRes = await agent
        .post('/api/auth/logout')
        .set('X-CSRF-Token', loginRes.body.csrfToken);
      assert.equal(validLogoutRes.status, 200);
    });

    it('preserves Razorpay webhook HMAC verification without requiring session CSRF tokens', async () => {
      const payload = JSON.stringify({
        event: 'subscription.charged',
        payload: { subscription: { entity: { id: 'sub_nonexistent' } } }
      });

      // Invalid HMAC fails signature verification (400/401), not CSRF
      const invalidSigRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', 'bad_signature')
        .send(payload);
      assert.equal(invalidSigRes.status, 401);

      // Valid HMAC reaches webhook handler cleanly
      const validSig = crypto
        .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
        .update(payload)
        .digest('hex');

      const validWebhookRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .send(payload);
      assert.equal(validWebhookRes.status, 200);
      assert.equal(validWebhookRes.body.received, true);

      // Image credit webhook also remains compatible with raw-body HMAC verification
      const creditSigRes = await request(app)
        .post('/api/image-credits/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', validSig)
        .send(payload);
      assert.equal(creditSigRes.status, 200);
    });
  });
});
