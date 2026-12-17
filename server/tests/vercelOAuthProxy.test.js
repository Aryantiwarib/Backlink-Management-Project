import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import passport from 'passport';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let OAuthState;
let cookieConfig;
let oauthStateService;

describe('Vercel Same-Origin Proxy: Cookies, Google OAuth Exchange & Session Persistence', () => {
  before(async () => {
    process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'proxy-google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || 'proxy-google-client-secret';
    process.env.GOOGLE_CALLBACK_URL = 'https://backlink-management-project.vercel.app/auth/google/callback';

    mongoServer = await MongoMemoryServer.create({ replSet: { count: 1 } });
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    app = (await import('../app.js')).default;
    User = (await import('../models/User.js')).default;
    OAuthState = (await import('../models/OAuthState.js')).default;
    cookieConfig = await import('../config/cookies.js');
    oauthStateService = await import('../services/oauthStateService.js');
  });

  after(async () => {
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    await Promise.all([User.deleteMany({}), OAuthState.deleteMany({})]);
  });

  it('resolves HttpOnly, Secure, SameSite=Lax host-only cookies for production Vercel same-origin proxy', () => {
    const sessOpts = cookieConfig.getSessionCookieOptions({
      NODE_ENV: 'production',
      CLIENT_URL: 'https://backlink-management-project.vercel.app',
      BACKEND_URL: 'https://backlink-management-project.vercel.app',
      GOOGLE_CALLBACK_URL: 'https://backlink-management-project.vercel.app/auth/google/callback'
    });
    assert.equal(sessOpts.httpOnly, true);
    assert.equal(sessOpts.secure, true);
    assert.equal(sessOpts.sameSite, 'lax');
    assert.equal(sessOpts.path, '/');
    assert.equal('domain' in sessOpts, false, 'Cookie must remain host-only by default');

    const csrfOpts = cookieConfig.getCsrfCookieOptions({
      NODE_ENV: 'production',
      CLIENT_URL: 'https://backlink-management-project.vercel.app',
      BACKEND_URL: 'https://backlink-management-project.vercel.app',
      GOOGLE_CALLBACK_URL: 'https://backlink-management-project.vercel.app/auth/google/callback'
    });
    assert.equal(csrfOpts.httpOnly, false);
    assert.equal(csrfOpts.secure, true);
    assert.equal(csrfOpts.sameSite, 'lax');
    assert.equal(csrfOpts.path, '/');

    // Symmetric clearCookie options preserve domain/sameSite/secure/httpOnly without maxAge
    const clearOpts = cookieConfig.getClearCookieOptions({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60000
    });
    assert.deepEqual(clearOpts, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/'
    });

    // Legacy cross-site deployments still fall back safely to SameSite=None; Secure unless COOKIE_SAME_SITE overrides
    const crossSiteOpts = cookieConfig.getSessionCookieOptions({
      NODE_ENV: 'production',
      CLIENT_URL: 'https://backlink-management-project.vercel.app',
      BACKEND_URL: 'https://backlink-management-project-2.onrender.com'
    });
    assert.equal(crossSiteOpts.sameSite, 'none');
    assert.equal(crossSiteOpts.secure, true);
  });

  it('completes Google initiation, /auth/google/callback, session persistence, CSRF retrieval, exchange, and /api/auth/me; rejects replayed codes & bad states', async () => {
    const prevClientUrl = process.env.CLIENT_URL;
    process.env.CLIENT_URL = 'https://backlink-management-project.vercel.app';

    const originalAuthenticate = passport.authenticate;
    let capturedOAuthState = null;

    passport.authenticate = (strategyName, optionsOrCb) => {
      if (strategyName === 'google' && optionsOrCb && typeof optionsOrCb === 'object' && optionsOrCb.state) {
        capturedOAuthState = optionsOrCb.state;
        return (_req, res) =>
          res.redirect(
            `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent(
              'https://backlink-management-project.vercel.app/auth/google/callback'
            )}&state=${encodeURIComponent(optionsOrCb.state)}`
          );
      }

      if (strategyName === 'google' && typeof optionsOrCb === 'function') {
        return async (_req, _res) => {
          let user = await User.findOne({ email: 'safari.proxy.oauth@example.com' });
          if (!user) {
            user = await User.create({
              name: 'Safari Proxy User',
              email: 'safari.proxy.oauth@example.com',
              googleId: 'google-proxy-uid-1',
              providers: ['google'],
              role: 'user'
            });
          }
          return optionsOrCb(null, user, {});
        };
      }

      return originalAuthenticate.apply(passport, arguments);
    };

    try {
      const agent = request.agent(app);

      // 1. Initiate OAuth through proxied /api/auth/google (Vercel origin + HTTPS forwarded header)
      const initRes = await agent
        .get('/api/auth/google')
        .set('X-Forwarded-Proto', 'https');
      assert.equal(initRes.status, 302);
      assert.ok(capturedOAuthState, 'Signed OAuth state must be created on initiation');
      const initCookies = initRes.headers['set-cookie'] || [];
      assert.ok(
        initCookies.some((c) => c.startsWith('connect.sid=') && /HttpOnly/i.test(c)),
        'OAuth initiation must set HttpOnly session cookie'
      );

      // 2. Reject invalid / tampered OAuth state
      const badStateRes = await agent
        .get('/auth/google/callback?code=g_bad&state=tampered.state')
        .set('X-Forwarded-Proto', 'https');
      assert.equal(badStateRes.status, 200);
      assert.match(badStateRes.text, /error=invalid_oauth_state/);

      // 3. Reject expired OAuth state
      const expiredState = await oauthStateService.issueOAuthState({
        kind: 'google_login_state',
        sessionBindingHash: null,
        returnTo: '/',
        ttlMs: -1000
      });
      const expiredStateRes = await agent
        .get(`/auth/google/callback?code=g_exp&state=${encodeURIComponent(expiredState)}`)
        .set('X-Forwarded-Proto', 'https');
      assert.equal(expiredStateRes.status, 200);
      assert.match(expiredStateRes.text, /error=invalid_oauth_state/);

      // 4. Valid Google callback at root /auth/google/callback (matching Vercel /auth/* rewrite)
      const cbRes = await agent
        .get(`/auth/google/callback?code=g_valid_code&state=${encodeURIComponent(capturedOAuthState)}`)
        .set('X-Forwarded-Proto', 'https');
      assert.equal(cbRes.status, 200);

      const codeMatch = cbRes.text.match(/oauth=success&code=([^"&]+)/);
      assert.ok(codeMatch, 'Callback redirect HTML must include one-time exchange code');
      assert.equal(/eyJ|token=/i.test(cbRes.text), false, 'JWT must never appear in callback URL');
      const exchangeCode = decodeURIComponent(codeMatch[1]);

      // 5. Same-origin frontend retrieves CSRF token carrying persisted session cookie
      const csrfRes = await agent
        .get('/api/auth/csrf-token')
        .set('Origin', 'https://backlink-management-project.vercel.app')
        .set('X-Forwarded-Proto', 'https');
      assert.equal(csrfRes.status, 200);
      assert.ok(csrfRes.body.csrfToken);

      // Missing session cookie on exchange MUST still fail cleanly with 401
      const noCookieExchange = await request(app)
        .post('/api/auth/google/exchange')
        .set('Origin', 'https://backlink-management-project.vercel.app')
        .send({ code: exchangeCode });
      assert.equal(noCookieExchange.status, 401);

      // 6. Exchange code succeeds with persisted session cookie + CSRF token
      const exchangeRes = await agent
        .post('/api/auth/google/exchange')
        .set('Origin', 'https://backlink-management-project.vercel.app')
        .set('X-CSRF-Token', csrfRes.body.csrfToken)
        .set('X-Forwarded-Proto', 'https')
        .send({ code: exchangeCode });
      assert.equal(exchangeRes.status, 200);
      assert.equal(exchangeRes.body.success, true);
      assert.equal(exchangeRes.body.data.email, 'safari.proxy.oauth@example.com');
      assert.ok(exchangeRes.body.data.token);

      // 7. Replayed exchange code MUST be rejected cleanly (400 OAUTH_CODE_REPLAYED)
      const replayRes = await agent
        .post('/api/auth/google/exchange')
        .set('Origin', 'https://backlink-management-project.vercel.app')
        .set('X-CSRF-Token', exchangeRes.body.csrfToken)
        .send({ code: exchangeCode });
      assert.equal(replayRes.status, 400);
      assert.equal(replayRes.body.code, 'OAUTH_CODE_REPLAYED');

      // 8. Subsequent /api/auth/me works both via persisted session cookie AND Bearer token
      const meCookieRes = await agent
        .get('/api/auth/me')
        .set('Origin', 'https://backlink-management-project.vercel.app');
      assert.equal(meCookieRes.status, 200);
      assert.equal(meCookieRes.body.data.email, 'safari.proxy.oauth@example.com');

      const meBearerRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${exchangeRes.body.data.token}`);
      assert.equal(meBearerRes.status, 200);
      assert.equal(meBearerRes.body.data.email, 'safari.proxy.oauth@example.com');
    } finally {
      passport.authenticate = originalAuthenticate;
      if (prevClientUrl === undefined) delete process.env.CLIENT_URL;
      else process.env.CLIENT_URL = prevClientUrl;
    }
  });

  it('preserves standard password login, logout cookie clearing, and /api/auth/me regression', async () => {
    const agent = request.agent(app);

    const signupRes = await agent
      .post('/api/auth/signup')
      .set('Origin', 'http://localhost:5173')
      .send({
        name: 'Password Proxy User',
        email: 'pw.proxy@example.com',
        password: 'StrongPassword123!',
        confirmPassword: 'StrongPassword123!'
      });
    assert.equal(signupRes.status, 201);
    assert.ok(signupRes.body.csrfToken);

    const logoutRes = await agent
      .post('/api/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', signupRes.body.csrfToken);
    assert.equal(logoutRes.status, 200);

    const loginRes = await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({
        email: 'pw.proxy@example.com',
        password: 'StrongPassword123!'
      });
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.body.data.token);

    const meRes = await agent.get('/api/auth/me');
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.email, 'pw.proxy@example.com');
  });
});
