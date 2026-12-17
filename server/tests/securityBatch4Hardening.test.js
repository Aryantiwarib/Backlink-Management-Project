import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let Website;
let Article;
let RevokedToken;
let OAuthState;
let createAuthToken;
let validateProductionSecrets;
let encryptWordPressSecret;
let decryptWordPressSecret;
let resolveWordPressEncryptionKey;
let encryptCustomApiSecret;
let decryptCustomApiSecret;
let resolveCustomApiEncryptionKey;
let loadOwnedImagePayload;
let hasValidBearerAuthorization;
let createEndpointRateLimiter;
let issueOAuthState;
let ensureSessionOAuthBinding;

function createValidPngBytes() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const crc = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, c]);
  };
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.from([0, 16, 185, 129]))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

describe('Security Batch 4: Final Hardening Verification', () => {
  before(async () => {
    process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'batch4-google-client';
    process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || 'batch4-google-secret';

    mongoServer = await MongoMemoryServer.create({ replSet: { count: 1 } });
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    app = (await import('../app.js')).default;
    User = (await import('../models/User.js')).default;
    Website = (await import('../models/Website.js')).default;
    Article = (await import('../models/Article.js')).default;
    RevokedToken = (await import('../models/RevokedToken.js')).default;
    OAuthState = (await import('../models/OAuthState.js')).default;

    createAuthToken = (await import('../utils/tokenHelper.js')).createAuthToken;
    validateProductionSecrets = (await import('../config/secrets.js')).validateProductionSecrets;

    const cryptoMod = await import('../utils/crypto.js');
    encryptWordPressSecret = cryptoMod.encryptWordPressSecret;
    decryptWordPressSecret = cryptoMod.decryptWordPressSecret;
    resolveWordPressEncryptionKey = cryptoMod.resolveWordPressEncryptionKey;
    encryptCustomApiSecret = cryptoMod.encryptCustomApiSecret;
    decryptCustomApiSecret = cryptoMod.decryptCustomApiSecret;
    resolveCustomApiEncryptionKey = cryptoMod.resolveCustomApiEncryptionKey;

    loadOwnedImagePayload = (await import('../services/wordpress/wordpressPublishingService.js'))
      .loadOwnedImagePayload;
    hasValidBearerAuthorization = (await import('../middleware/csrfMiddleware.js'))
      .hasValidBearerAuthorization;
    createEndpointRateLimiter = (await import('../middleware/rateLimiter.js'))
      .createEndpointRateLimiter;

    const oauthMod = await import('../services/oauthStateService.js');
    issueOAuthState = oauthMod.issueOAuthState;
    ensureSessionOAuthBinding = oauthMod.ensureSessionOAuthBinding;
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
      RevokedToken.deleteMany({}),
      OAuthState.deleteMany({})
    ]);
  });

  describe('Task 1: WordPress & Custom API Encryption Key Validation', () => {
    it('rejects weak, short, empty, and placeholder keys without silent fallback while preserving valid fallback and existing ciphertexts', () => {
      const saved = {
        NODE_ENV: process.env.NODE_ENV,
        SESSION_SECRET: process.env.SESSION_SECRET,
        ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
        WORDPRESS_ENCRYPTION_KEY: process.env.WORDPRESS_ENCRYPTION_KEY,
        CUSTOM_API_ENCRYPTION_KEY: process.env.CUSTOM_API_ENCRYPTION_KEY
      };

      try {
        process.env.NODE_ENV = 'production';
        process.env.SESSION_SECRET = 'ProdSessionSecret_9xK2vN8mQ4zW7cB1!';
        process.env.ENCRYPTION_KEY = 'ProdMasterEncKey_8rL3pT6yH0jD5aG2!';

        // Intentional secure fallback works & preserves decryption
        delete process.env.WORDPRESS_ENCRYPTION_KEY;
        delete process.env.CUSTOM_API_ENCRYPTION_KEY;
        assert.doesNotThrow(() => validateProductionSecrets());

        const wpCipher = encryptWordPressSecret('wp-app-pass-1234');
        const capiCipher = encryptCustomApiSecret('capi-token-5678');
        assert.equal(decryptWordPressSecret(wpCipher), 'wp-app-pass-1234');
        assert.equal(decryptCustomApiSecret(capiCipher), 'capi-token-5678');

        // Explicit weak / short / empty / placeholder keys must be rejected (no silent fallback to strong ENCRYPTION_KEY)
        for (const bad of ['', '   ', 'short', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'your_32_plus_char_wordpress_encryption_key_here']) {
          process.env.WORDPRESS_ENCRYPTION_KEY = bad;
          assert.throws(() => resolveWordPressEncryptionKey(), { code: 'INVALID_ENCRYPTION_KEY' });
          assert.throws(() => validateProductionSecrets(), { code: 'INVALID_ENCRYPTION_KEY' });
        }

        // Restore valid strong WP key, then test invalid Custom API key
        process.env.WORDPRESS_ENCRYPTION_KEY = 'ProdWordPressKey_7kP2xM9wQ4vN1zB8!';
        for (const bad of ['', 'weak123', 'linkora-encryption-secret-key-32chars!', 'your_32_plus_char_custom_api_encryption_key_here']) {
          process.env.CUSTOM_API_ENCRYPTION_KEY = bad;
          assert.throws(() => resolveCustomApiEncryptionKey(), { code: 'INVALID_ENCRYPTION_KEY' });
          assert.throws(() => validateProductionSecrets(), { code: 'INVALID_ENCRYPTION_KEY' });
        }

        process.env.CUSTOM_API_ENCRYPTION_KEY = 'ProdCustomApiKey_5tR9mW3xQ8vL2cN6!';
        assert.doesNotThrow(() => validateProductionSecrets());
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });
  });

  describe('Task 2: WordPress Publishing SSRF Hardening', () => {
    it('uses DNS-pinned safeFetchPublicUrl, requires HTTPS, blocks private IPs & redirects, and allows valid HTTPS PNGs', async () => {
      const userId = new mongoose.Types.ObjectId();

      // Rejects HTTP (HTTPS only)
      await assert.rejects(
        () =>
          loadOwnedImagePayload({
            userId,
            imageUrl: 'http://cdn.example.com/photo.png'
          }),
        { code: 'SSRF_DISALLOWED_PROTOCOL' }
      );

      // Blocks private DNS resolution
      await assert.rejects(
        () =>
          loadOwnedImagePayload({
            userId,
            imageUrl: 'https://internal.example.com/photo.png',
            dnsResolver: async () => [{ address: '127.0.0.1', family: 4 }]
          }),
        { code: 'DISALLOWED_NETWORK_DESTINATION' }
      );

      // Blocks redirect to cloud metadata / private IP
      await assert.rejects(
        () =>
          loadOwnedImagePayload({
            userId,
            imageUrl: 'https://public.example.com/img.png',
            dnsResolver: async (host) =>
              host === 'public.example.com'
                ? [{ address: '93.184.216.34', family: 4 }]
                : [{ address: '169.254.169.254', family: 4 }],
            httpFetcher: async () => ({
              status: 302,
              headers: { location: 'https://169.254.169.254/latest/meta-data/' },
              body: Buffer.alloc(0)
            })
          }),
        { code: 'DISALLOWED_NETWORK_DESTINATION' }
      );

      // Passes resolvedAddresses (socket DNS pinning) on valid HTTPS image fetch
      let observedPinnedAddresses = null;
      const validPng = createValidPngBytes();
      const loaded = await loadOwnedImagePayload({
        userId,
        imageUrl: 'https://cdn.example.com/hero.png',
        dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
        httpFetcher: async (_url, opts) => {
          observedPinnedAddresses = opts.resolvedAddresses;
          return {
            status: 200,
            headers: { 'content-type': 'image/png' },
            body: validPng
          };
        }
      });

      assert.equal(loaded.mimeType, 'image/png');
      assert.deepEqual(observedPinnedAddresses, [{ address: '93.184.216.34', family: 4 }]);
    });
  });

  describe('Task 3: Tiered Endpoint Rate Limiting', () => {
    it('enforces user-aware 429 limits without blocking other users, throttles tracking abuse, and exempts Razorpay webhooks', async () => {
      // 1. User-aware limiter isolates users cleanly
      const miniApp = express();
      miniApp.use((req, _res, next) => {
        if (req.headers['x-test-user']) {
          req.user = { _id: req.headers['x-test-user'] };
        }
        next();
      });
      const testLimiter = createEndpointRateLimiter({
        windowMs: 60000,
        max: 2,
        code: 'TEST_RATE_LIMIT',
        message: 'Limit hit'
      });
      miniApp.post('/limited', testLimiter, (_req, res) => res.json({ ok: true }));

      assert.equal((await request(miniApp).post('/limited').set('x-test-user', 'u1')).status, 200);
      assert.equal((await request(miniApp).post('/limited').set('x-test-user', 'u1')).status, 200);
      const throttled = await request(miniApp).post('/limited').set('x-test-user', 'u1');
      assert.equal(throttled.status, 429);
      assert.equal(throttled.body.code, 'TEST_RATE_LIMIT');

      // Different user must NOT be affected
      assert.equal((await request(miniApp).post('/limited').set('x-test-user', 'u2')).status, 200);

      // 2. Live app AI image endpoint enforces aiImageLimiter (20/15m per user) cleanly returning 429
      const spammer = await User.create({
        name: 'Rate Limit Tester',
        email: 'ratelimit.tester@example.com',
        passwordHash: 'hash'
      });
      const spammerToken = createAuthToken(spammer);
      const fakeWebsiteId = new mongoose.Types.ObjectId();
      const fakeArticleId = new mongoose.Types.ObjectId();

      let hit429 = false;
      for (let i = 0; i < 22; i++) {
        const res = await request(app)
          .post(`/api/articles/${fakeWebsiteId}/${fakeArticleId}/generate-images`)
          .set('Authorization', `Bearer ${spammerToken}`)
          .send({});
        if (res.status === 429) {
          hit429 = true;
          assert.equal(res.body.code, 'IMAGE_GENERATION_RATE_LIMIT_EXCEEDED');
          break;
        }
      }
      assert.equal(hit429, true, 'AI image endpoint must enforce HTTP 429 after max limit');

      // 3. Public email tracking endpoint enforces 429 on bursts while webhook endpoints remain exempt
      let tracking429 = false;
      for (let i = 0; i < 65; i++) {
        const tr = await request(app).get('/api/outreach/track/open/nonexistent1234');
        if (tr.status === 429) {
          tracking429 = true;
          assert.equal(tr.body.code, 'TRACKING_RATE_LIMIT_EXCEEDED');
          break;
        }
      }
      assert.equal(tracking429, true, 'Public tracking endpoint must enforce HTTP 429');

      // Razorpay webhook endpoints must never be rate limited
      for (let i = 0; i < 65; i++) {
        const wh = await request(app)
          .post('/api/webhooks/razorpay')
          .set('Content-Type', 'application/json')
          .send('{}');
        assert.notEqual(wh.status, 429);
      }
    });
  });

  describe('Task 4: Express Security Headers & OAuth Redirect CSP', () => {
    it('sets Helmet security headers and emits nonce-based CSP on Google OAuth redirect HTML', async () => {
      const healthRes = await request(app).get('/api/health');
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers['x-content-type-options'], 'nosniff');
      assert.equal(healthRes.headers['x-frame-options'], 'DENY');
      assert.equal(healthRes.headers['referrer-policy'], 'strict-origin-when-cross-origin');
      assert.equal(healthRes.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
      assert.equal(healthRes.headers['cross-origin-resource-policy'], 'cross-origin');
      assert.ok(healthRes.headers['content-security-policy']);

      // OAuth callback redirect HTML should have matching nonce CSP and script nonce
      const oauthRes = await request(app).get('/api/auth/google/callback?error=access_denied');
      assert.equal(oauthRes.status, 200);
      assert.match(oauthRes.headers['content-type'], /text\/html/);
      const csp = oauthRes.headers['content-security-policy'];
      const nonceMatch = csp.match(/script-src 'nonce-([^']+)'/);
      assert.ok(nonceMatch, 'OAuth redirect HTML CSP must specify script-src nonce');
      assert.ok(oauthRes.text.includes(`<script nonce="${nonceMatch[1]}">`));
      assert.ok(oauthRes.text.includes(`<style nonce="${nonceMatch[1]}">`));
    });
  });

  describe('Task 5: CSRF Bearer Authentication Hardening', () => {
    it('prevents revoked/stale Bearer tokens from granting CSRF exemptions and blocks cookie fallback when invalid Bearer header is sent', async () => {
      const agent = request.agent(app);
      const signupRes = await agent
        .post('/api/auth/signup')
        .set('Origin', 'http://localhost:5173')
        .send({
          name: 'CSRF Hardening User',
          email: 'csrf.harden@example.com',
          password: 'Password123!',
          confirmPassword: 'Password123!'
        });
      assert.equal(signupRes.status, 201);
      const validBearer = signupRes.body.data.token;
      const validCsrf = signupRes.body.csrfToken;

      // Directly validate hasValidBearerAuthorization rejects malformed & revoked tokens
      assert.equal(
        await hasValidBearerAuthorization({ headers: { authorization: 'Bearer invalid.token' } }),
        false
      );

      // Logout revokes this Bearer token in RevokedToken, then re-login to get fresh cookie session
      await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${validBearer}`);

      const loginRes = await agent
        .post('/api/auth/login')
        .set('Origin', 'http://localhost:5173')
        .set('X-CSRF-Token', validCsrf)
        .send({ email: 'csrf.harden@example.com', password: 'Password123!' });
      assert.equal(loginRes.status, 200);
      const freshCsrf = loginRes.body.csrfToken;
      assert.ok(freshCsrf);

      // 1. Revoked Bearer token with active session cookie and NO X-CSRF-Token must fail with 403 CSRF
      const revokedCsrfAttempt = await agent
        .post('/api/websites')
        .set('Origin', 'http://localhost:5173')
        .set('Authorization', `Bearer ${validBearer}`)
        .send({ name: 'Site', url: 'https://site-a.example' });
      assert.equal(revokedCsrfAttempt.status, 403);
      assert.equal(revokedCsrfAttempt.body.code, 'CSRF_TOKEN_INVALID');

      // 2. Explicitly supplied revoked/invalid Bearer token + active session cookie + valid X-CSRF-Token
      //    must NOT silently fall back to cookie session authentication!
      const noFallbackRevoked = await agent
        .post('/api/websites')
        .set('Origin', 'http://localhost:5173')
        .set('X-CSRF-Token', freshCsrf)
        .set('Authorization', `Bearer ${validBearer}`)
        .send({ name: 'Site', url: 'https://site-b.example' });
      assert.equal(noFallbackRevoked.status, 401);
      assert.equal(noFallbackRevoked.body.code, 'TOKEN_REVOKED');

      const noFallbackGarbage = await agent
        .get('/api/websites')
        .set('Authorization', 'Bearer tampered.jwt.value');
      assert.equal(noFallbackGarbage.status, 401);

      // 3. Normal cookie session (no Authorization header) with valid X-CSRF-Token still works
      const cookieOk = await agent
        .post('/api/websites')
        .set('Origin', 'http://localhost:5173')
        .set('X-CSRF-Token', freshCsrf)
        .send({ name: 'Cookie Site', url: 'https://cookie-site.example' });
      assert.equal(cookieOk.status, 201);
    });
  });

  describe('Task 6: Password Change Token & Session Invalidation', () => {
    it('invalidates prior tokens and other sessions on setPassword while issuing refreshed token/session for the active caller', async () => {
      const user = await User.create({
        name: 'Password Rotator',
        email: 'pw.rotate@example.com',
        googleId: 'google-rotate-1',
        providers: ['google'],
        role: 'user'
      });

      // Another active browser session + another Bearer token
      const secondAgent = request.agent(app);
      const tokenOld = createAuthToken(user);

      // Active Bearer caller sets initial password
      const setRes = await request(app)
        .post('/api/auth/set-password')
        .set('Authorization', `Bearer ${tokenOld}`)
        .send({
          confirmEmail: 'pw.rotate@example.com',
          password: 'InitialPassword123!',
          confirmPassword: 'InitialPassword123!'
        });
      assert.equal(setRes.status, 200);
      assert.ok(setRes.body.data.token);
      const tokenAfterSet = setRes.body.data.token;

      // Prior Bearer token is immediately invalid (401)
      const oldMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${tokenOld}`);
      assert.equal(oldMe.status, 401);

      // Refreshed Bearer token continues working cleanly
      const newMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${tokenAfterSet}`);
      assert.equal(newMe.status, 200);

      // Log in across two browser sessions using new password
      const activeCookieAgent = request.agent(app);
      await secondAgent
        .post('/api/auth/login')
        .set('Origin', 'http://localhost:5173')
        .send({ email: 'pw.rotate@example.com', password: 'InitialPassword123!' });
      const activeLogin = await activeCookieAgent
        .post('/api/auth/login')
        .set('Origin', 'http://localhost:5173')
        .send({ email: 'pw.rotate@example.com', password: 'InitialPassword123!' });

      // Active cookie session changes password
      const changeRes = await activeCookieAgent
        .post('/api/auth/set-password')
        .set('Origin', 'http://localhost:5173')
        .set('X-CSRF-Token', activeLogin.body.csrfToken)
        .send({
          currentPassword: 'InitialPassword123!',
          password: 'RotatedPassword456!',
          confirmPassword: 'RotatedPassword456!'
        });
      assert.equal(changeRes.status, 200);
      assert.ok(changeRes.body.data.token);

      // Other browser session with stale tokenVersion is rejected (401 SESSION_REVOKED)
      const otherSessionCheck = await secondAgent.get('/api/websites');
      assert.equal(otherSessionCheck.status, 401);
      assert.equal(otherSessionCheck.body.code, 'SESSION_REVOKED');

      // Active browser session continues working seamlessly
      const activeSessionCheck = await activeCookieAgent.get('/api/websites');
      assert.equal(activeSessionCheck.status, 200);

      // Active Bearer token from password change response works too
      const refreshedBearerCheck = await request(app)
        .get('/api/websites')
        .set('Authorization', `Bearer ${changeRes.body.data.token}`);
      assert.equal(refreshedBearerCheck.status, 200);
    });
  });
});
