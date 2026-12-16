import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import passport from 'passport';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongoServer;
let app;
let User;
let Website;
let ConnectedEmailAccount;
let OutreachEmail;
let EmailActivity;
let OAuthState;
let gmailService;
let contactDiscoveryService;
let loadArticleImageBuffer;
let assertSafePublicUrl;
let safeFetchPublicUrl;
let setSsrfTestOverrides;
let setS3ClientOverride;
let encryptToken;
let decryptToken;
let migrateGmailAccountTokens;
let isEncryptedTokenFormat;
let validateProductionSecrets;
let resolveSessionSecret;
let resolveEncryptionSecret;
let createAuthToken;

describe('Security Remediation Batch 2: Secrets, OAuth State, SSRF, Google Login & Click Redirects', () => {
  before(async () => {
    process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'test-google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || 'test-google-client-secret';

    mongoServer = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongoServer.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    const appModule = await import('../app.js');
    app = appModule.default;

    User = (await import('../models/User.js')).default;
    Website = (await import('../models/Website.js')).default;
    ConnectedEmailAccount = (await import('../models/ConnectedEmailAccount.js')).default;
    OutreachEmail = (await import('../models/OutreachEmail.js')).default;
    EmailActivity = (await import('../models/EmailActivity.js')).default;
    OAuthState = (await import('../models/OAuthState.js')).default;
    gmailService = (await import('../services/email/gmailService.js')).gmailService;
    contactDiscoveryService = (await import('../services/discovery/contactDiscoveryService.js')).contactDiscoveryService;
    loadArticleImageBuffer = (await import('../services/content/articlePdfService.js')).loadArticleImageBuffer;
    const ssrfMod = await import('../utils/ssrfProtection.js');
    assertSafePublicUrl = ssrfMod.assertSafePublicUrl;
    safeFetchPublicUrl = ssrfMod.safeFetchPublicUrl;
    setSsrfTestOverrides = ssrfMod.setSsrfTestOverrides;
    setS3ClientOverride = (await import('../services/mediaStorageService.js')).setS3ClientOverride;
    const cryptoMod = await import('../utils/crypto.js');
    encryptToken = cryptoMod.encryptToken;
    decryptToken = cryptoMod.decryptToken;
    migrateGmailAccountTokens = cryptoMod.migrateGmailAccountTokens;
    isEncryptedTokenFormat = cryptoMod.isEncryptedTokenFormat;
    const secretsMod = await import('../config/secrets.js');
    validateProductionSecrets = secretsMod.validateProductionSecrets;
    resolveSessionSecret = secretsMod.resolveSessionSecret;
    resolveEncryptionSecret = secretsMod.resolveEncryptionSecret;
    createAuthToken = (await import('../utils/tokenHelper.js')).createAuthToken;
  });

  after(async () => {
    setSsrfTestOverrides();
    setS3ClientOverride(null);
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  beforeEach(async () => {
    setSsrfTestOverrides();
    setS3ClientOverride(null);
    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      ConnectedEmailAccount.deleteMany({}),
      OutreachEmail.deleteMany({}),
      EmailActivity.deleteMany({}),
      OAuthState.deleteMany({})
    ]);
  });

  describe('1. Hardcoded Fallback Secrets & Credential Encryption', () => {
    it('fails production startup when mandatory secrets are missing or use insecure placeholders', () => {
      const prevEnv = process.env.NODE_ENV;
      const prevSession = process.env.SESSION_SECRET;
      const prevEnc = process.env.ENCRYPTION_KEY;
      const prevGmailEnc = process.env.GMAIL_ENCRYPTION_KEY;

      try {
        process.env.NODE_ENV = 'production';
        delete process.env.SESSION_SECRET;
        delete process.env.ENCRYPTION_KEY;
        delete process.env.GMAIL_ENCRYPTION_KEY;

        assert.throws(() => validateProductionSecrets(), /SESSION_SECRET/i);
        assert.throws(() => resolveSessionSecret(), (err) => err.code === 'SESSION_SECRET_MISSING');
        assert.throws(() => createAuthToken({ _id: '123', email: 'a@b.com', role: 'user' }));

        // Reject hardcoded placeholder even if placed into env
        process.env.SESSION_SECRET = 'linkora_development_session_secret_2026';
        assert.throws(() => resolveSessionSecret(), (err) => err.code === 'SESSION_SECRET_INVALID');

        process.env.SESSION_SECRET = 'A9k!mP2xQ7vL4zW8nB3cR6tY1uH5jD0sF';
        assert.throws(() => validateProductionSecrets(), /Missing required encryption key/i);

        // Short / invalid encryption key rejected
        process.env.ENCRYPTION_KEY = 'too-short';
        assert.throws(() => resolveEncryptionSecret(), (err) => err.code === 'INVALID_ENCRYPTION_KEY');

        // Placeholder encryption key rejected
        process.env.ENCRYPTION_KEY = 'linkora-encryption-secret-key-32chars!';
        assert.throws(() => resolveEncryptionSecret(), (err) => err.code === 'INVALID_ENCRYPTION_KEY');

        // Strong production secrets pass validation cleanly
        process.env.ENCRYPTION_KEY = 'P8r$K2vN9wQ4zX7mC1bT6yH3jL5dF0aG';
        assert.doesNotThrow(() => validateProductionSecrets());
      } finally {
        process.env.NODE_ENV = prevEnv;
        if (prevSession === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = prevSession;
        if (prevEnc === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = prevEnc;
        if (prevGmailEnc === undefined) delete process.env.GMAIL_ENCRYPTION_KEY;
        else process.env.GMAIL_ENCRYPTION_KEY = prevGmailEnc;
      }
    });

    it('rejects invalid ciphertext instead of returning plaintext and safely migrates legacy Gmail tokens', async () => {
      const prevEnc = process.env.ENCRYPTION_KEY;
      const prevSession = process.env.SESSION_SECRET;
      process.env.SESSION_SECRET = 'migration-test-session-secret-32chars!';
      process.env.ENCRYPTION_KEY = 'migration-test-encryption-key-32chars!';

      try {
        // Non-ciphertext / plaintext values MUST never be returned by decryptToken
        assert.equal(decryptToken('plaintext-token-should-never-pass'), null);
        assert.equal(decryptToken('not:three:parts:here:extra'), null);
        assert.equal(decryptToken('corrupted:badtag:deadbeef'), null);
        assert.equal(decryptToken('ab:cd'), null);
        assert.equal(isEncryptedTokenFormat('plaintext:value'), false);

        // Versioned gm_v1 format encrypts and decrypts cleanly
        const v1Cipher = encryptToken('ya29.fresh-access-token');
        assert.ok(v1Cipher.startsWith('gm_v1:'));
        assert.equal(decryptToken(v1Cipher), 'ya29.fresh-access-token');

        // Legacy 3-part AES-256-GCM ciphertext (originally derived via SHA-256(SESSION_SECRET))
        const legacyKey = crypto.createHash('sha256').update(process.env.SESSION_SECRET).digest();
        const iv = crypto.randomBytes(16);
        const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv);
        let hex = cipher.update('1//legacy-refresh-token', 'utf8', 'hex');
        hex += cipher.final('hex');
        const tag = cipher.getAuthTag().toString('hex');
        const legacyCipher = `${iv.toString('hex')}:${tag}:${hex}`;

        assert.equal(isEncryptedTokenFormat(legacyCipher), true);
        assert.equal(decryptToken(legacyCipher), '1//legacy-refresh-token');

        const user = await User.create({
          name: 'Legacy Gmail User',
          email: 'legacy.gmail@example.com',
          password: 'Password123!'
        });

        const account = await ConnectedEmailAccount.create({
          userId: user._id,
          email: 'legacy.gmail@gmail.com',
          provider: 'gmail',
          accessToken: legacyCipher,
          refreshToken: legacyCipher,
          status: 'connected'
        });

        const migrated = await migrateGmailAccountTokens(account);
        assert.equal(migrated, true);

        const reloaded = await ConnectedEmailAccount.findById(account._id).select('+accessToken +refreshToken');
        assert.ok(reloaded.accessToken.startsWith('gm_v1:'));
        assert.ok(reloaded.refreshToken.startsWith('gm_v1:'));
        assert.equal(reloaded.getDecryptedTokens().refreshToken, '1//legacy-refresh-token');
      } finally {
        if (prevEnc === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = prevEnc;
        if (prevSession === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = prevSession;
      }
    });
  });

  describe('2. Gmail OAuth State Protection', () => {
    it('accepts valid session-bound state once and rejects tampered, expired, replayed, and cross-user states', async () => {
      await request(app).post('/api/auth/signup').send({
        name: 'User A',
        email: 'usera.gmail@example.com',
        password: 'Password123!',
        confirmPassword: 'Password123!'
      });
      await request(app).post('/api/auth/signup').send({
        name: 'User B',
        email: 'userb.gmail@example.com',
        password: 'Password123!',
        confirmPassword: 'Password123!'
      });

      const agentA = request.agent(app);
      await agentA.post('/api/auth/login').send({
        email: 'usera.gmail@example.com',
        password: 'Password123!'
      });

      const agentB = request.agent(app);
      await agentB.post('/api/auth/login').send({
        email: 'userb.gmail@example.com',
        password: 'Password123!'
      });

      let oauthCallbackCalls = 0;
      const origHandleCallback = gmailService.handleOAuthCallback;
      gmailService.handleOAuthCallback = async (code, uid) => {
        oauthCallbackCalls += 1;
        return { id: 'mock', userId: uid };
      };

      try {
        // Initiate Gmail OAuth as User A
        const initRes = await agentA.get('/api/outreach/connect/google?returnTo=/outreach');
        assert.equal(initRes.status, 200);
        const validState = new URL(initRes.body.authUrl).searchParams.get('state');
        assert.ok(validState && validState.includes('.'));

        // 1) Tampered state fails cleanly without invoking token exchange
        const tamperedState = `${validState.slice(0, -4)}AAAA`;
        const tamperRes = await agentA.get(
          `/api/outreach/connect/google/callback?code=auth_123&state=${encodeURIComponent(tamperedState)}`
        );
        assert.equal(tamperRes.status, 302);
        assert.match(tamperRes.headers.location, /gmail_error=/);
        assert.equal(oauthCallbackCalls, 0);

        // 2) Cross-user attempt: User B submits User A's valid state
        const crossUserRes = await agentB.get(
          `/api/outreach/connect/google/callback?code=auth_123&state=${encodeURIComponent(validState)}`
        );
        assert.equal(crossUserRes.status, 302);
        assert.match(crossUserRes.headers.location, /gmail_error=/);
        assert.equal(oauthCallbackCalls, 0);

        // 3) Valid User A callback consumes state once and succeeds
        const successRes = await agentA.get(
          `/api/outreach/connect/google/callback?code=auth_123&state=${encodeURIComponent(validState)}`
        );
        assert.equal(successRes.status, 302);
        assert.match(successRes.headers.location, /gmail_connected=true/);
        assert.equal(oauthCallbackCalls, 1);

        // 4) Replay of the same valid state fails
        const replayRes = await agentA.get(
          `/api/outreach/connect/google/callback?code=auth_123&state=${encodeURIComponent(validState)}`
        );
        assert.equal(replayRes.status, 302);
        assert.match(replayRes.headers.location, /gmail_error=/);
        assert.equal(oauthCallbackCalls, 1);

        // 5) Expired state fails
        const initRes2 = await agentA.get('/api/outreach/connect/google?returnTo=/outreach');
        const expiringState = new URL(initRes2.body.authUrl).searchParams.get('state');
        await OAuthState.updateMany(
          { kind: 'gmail_state', usedAt: null },
          { $set: { expiresAt: new Date(Date.now() - 1000) } }
        );
        const expiredRes = await agentA.get(
          `/api/outreach/connect/google/callback?code=auth_123&state=${encodeURIComponent(expiringState)}`
        );
        assert.equal(expiredRes.status, 302);
        assert.match(expiredRes.headers.location, /gmail_error=/);
        assert.equal(oauthCallbackCalls, 1);
      } finally {
        gmailService.handleOAuthCallback = origHandleCallback;
      }
    });
  });

  describe('3. SSRF Protection (Contact Discovery & PDF/DOCX Image Fetch)', () => {
    it('blocks private IPv4/IPv6, loopback, link-local, metadata, unsafe IP formats, and DNS failures while allowing public/R2 assets', async () => {
      const blockedTargets = [
        'http://127.0.0.1/admin',
        'http://localhost:8080/internal',
        'http://10.0.0.5/secret',
        'http://172.16.4.12/status',
        'http://192.168.1.50/router',
        'http://169.254.169.254/latest/meta-data/',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://[::1]/secret',
        'http://[fd00:ec2::254]/latest/meta-data/',
        'http://[::ffff:127.0.0.1]/admin',
        'http://0x7f000001/',
        'http://2130706433/',
        'http://0177.0.0.1/'
      ];

      for (const badUrl of blockedTargets) {
        await assert.rejects(
          () => assertSafePublicUrl(badUrl),
          (err) => Boolean(err.code),
          `Expected ${badUrl} to be blocked`
        );
        await assert.rejects(() => loadArticleImageBuffer({ userId: new mongoose.Types.ObjectId(), imageUrl: badUrl }));
      }

      // Redirects to private/metadata IPs MUST be blocked in both contactDiscoveryService and articlePdfService
      setSsrfTestOverrides({
        dnsResolver: async (hostname) => {
          if (hostname === 'public-site.example') return [{ address: '93.184.216.34', family: 4 }];
          if (hostname === 'rebind-evil.example') return [{ address: '169.254.169.254', family: 4 }];
          throw new Error('ENOTFOUND');
        },
        httpFetcher: async (url) => {
          if (url.startsWith('https://public-site.example/redirect-private')) {
            return {
              status: 302,
              headers: { location: 'http://169.254.169.254/latest/meta-data/' },
              body: Buffer.alloc(0)
            };
          }
          if (url.startsWith('https://public-site.example/redirect-rebind')) {
            return {
              status: 302,
              headers: { location: 'https://rebind-evil.example/secret.png' },
              body: Buffer.alloc(0)
            };
          }
          if (url.startsWith('https://public-site.example/contact')) {
            return {
              status: 200,
              headers: { 'content-type': 'text/html' },
              body: Buffer.from('<a href="mailto:editor@public-site.example">Email</a>')
            };
          }
          if (url.startsWith('https://public-site.example/hero.png')) {
            return {
              status: 200,
              headers: { 'content-type': 'image/png' },
              body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
            };
          }
          return { status: 404, headers: {}, body: Buffer.alloc(0) };
        }
      });

      // Public contact discovery succeeds
      const html = await contactDiscoveryService.fetchPage('https://public-site.example/contact', 3000);
      assert.match(html, /editor@public-site\.example/);

      // Redirect to metadata / private DNS blocked cleanly in contact discovery (returns null)
      const redirectBlocked = await contactDiscoveryService.fetchPage(
        'https://public-site.example/redirect-private',
        3000
      );
      assert.equal(redirectBlocked, null);

      const rebindBlocked = await contactDiscoveryService.fetchPage(
        'https://public-site.example/redirect-rebind',
        3000
      );
      assert.equal(rebindBlocked, null);

      // DNS failure handled safely
      const dnsFailPage = await contactDiscoveryService.fetchPage('https://nonexistent.example/about', 3000);
      assert.equal(dnsFailPage, null);

      // Public image fetch succeeds cleanly while redirect to metadata fails
      const publicImg = await loadArticleImageBuffer({
        userId: new mongoose.Types.ObjectId(),
        imageUrl: 'https://public-site.example/hero.png'
      });
      assert.ok(Buffer.isBuffer(publicImg) && publicImg.length === 8);

      await assert.rejects(
        () =>
          loadArticleImageBuffer({
            userId: new mongoose.Types.ObjectId(),
            imageUrl: 'https://public-site.example/redirect-rebind'
          }),
        (err) => err.code === 'DISALLOWED_NETWORK_DESTINATION'
      );

      // Legitimate R2 MediaAsset fetch still works via S3 client
      const MediaAsset = (await import('../models/MediaAsset.js')).default;
      const ownerId = new mongoose.Types.ObjectId();
      const asset = await MediaAsset.create({
        userId: ownerId,
        provider: 'r2',
        bucket: 'linkora-test-bucket',
        storageKey: 'articles/test-image.png',
        publicUrl: 'https://cdn.linkora.example/articles/test-image.png',
        mimeType: 'image/png',
        sizeBytes: 4,
        sha256: crypto.createHash('sha256').update(Buffer.from([1, 2, 3, 4])).digest('hex')
      });
      setS3ClientOverride({
        send: async () => ({ Body: Buffer.from([1, 2, 3, 4]) })
      });
      const r2Buf = await loadArticleImageBuffer({ userId: ownerId, mediaAssetId: asset._id });
      assert.deepEqual(r2Buf, Buffer.from([1, 2, 3, 4]));
      await MediaAsset.deleteMany({});
    });
  });

  describe('4. Google Login OAuth State, Email Verification & Single-Use Exchange Code', () => {
    it('enforces Google OAuth state, requires verified email, excludes JWTs from URLs, and swaps one-time code safely', async () => {
      // Seed an existing Google-linked administrator account to confirm role preservation
      const existingAdmin = await User.create({
        name: 'Existing Google Admin',
        email: 'admin.oauth@example.com',
        role: 'admin',
        providers: ['local']
      });

      // Test Passport Google strategy verification behavior directly (unverified vs verified profile)
      const googleStrategy = passport._strategy('google');
      assert.ok(googleStrategy, 'Google Passport strategy is registered');

      await new Promise((resolve) => {
        googleStrategy._verify(
          {},
          'ga',
          'gr',
          {
            id: 'google-unverified-1',
            displayName: 'Unverified',
            emails: [{ value: 'admin.oauth@example.com', verified: false }],
            _json: { email_verified: false }
          },
          (err, user) => {
            assert.ok(err && /not verified/i.test(err.message), 'Rejects unverified Google email');
            assert.equal(user, null);
            resolve();
          }
        );
      });

      // Mock Passport Google authenticate for callback route testing (state + exchange code)
      const origAuthenticate = passport.authenticate.bind(passport);
      let nextMockUser = null;
      passport.authenticate = (strategy, options, callback) => {
        if (strategy === 'google' && typeof options === 'function') {
          return (req, res, next) => options(null, nextMockUser, null);
        }
        return (req, res, next) => {
          const redirect = new URL('https://accounts.google.com/o/oauth2/v2/auth');
          redirect.searchParams.set('state', options?.state || '');
          return res.redirect(redirect.toString());
        };
      };

      try {
        const agent = request.agent(app);

        // 1) Initiate login OAuth -> issues signed session-bound state
        const startRes = await agent.get('/api/auth/google');
        assert.equal(startRes.status, 302);
        const loginState = new URL(startRes.headers.location).searchParams.get('state');
        assert.ok(loginState && loginState.includes('.'));

        // 2) Tampered/missing state is rejected cleanly without login
        const badStateRes = await agent.get('/api/auth/google/callback?code=g_code&state=tampered.state');
        assert.equal(badStateRes.status, 200);
        assert.match(badStateRes.text, /invalid_oauth_state/);

        // 3) Valid verified admin callback redirects ONLY with short-lived code (NO token in URL)
        nextMockUser = existingAdmin;
        // Simulate linking google provider as verified strategy does
        await new Promise((resolve) => {
          googleStrategy._verify(
            {},
            'ga',
            'gr',
            {
              id: 'google-verified-admin-1',
              displayName: 'Admin OAuth',
              emails: [{ value: 'admin.oauth@example.com', verified: true }],
              _json: { email_verified: true }
            },
            (err, user) => {
              assert.ifError(err);
              assert.equal(user.role, 'admin', 'Admin role must never be overwritten during Google linking');
              nextMockUser = user;
              resolve();
            }
          );
        });

        const cbRes = await agent.get(
          `/api/auth/google/callback?code=g_code_ok&state=${encodeURIComponent(loginState)}`
        );
        assert.equal(cbRes.status, 200);
        assert.ok(!cbRes.text.includes('token='), 'Callback redirect URL MUST NOT contain JWT token');
        const codeMatch = cbRes.text.match(/\?oauth=success&code=([^"&]+)/);
        assert.ok(codeMatch && codeMatch[1], 'Callback redirect provides single-use exchange code');
        const exchangeCode = decodeURIComponent(codeMatch[1]);

        // Replaying the same OAuth login callback state MUST fail
        const replayStateRes = await agent.get(
          `/api/auth/google/callback?code=g_code_ok&state=${encodeURIComponent(loginState)}`
        );
        assert.match(replayStateRes.text, /invalid_oauth_state/);

        // Fetch CSRF token for authenticated session
        const csrfRes = await agent.get('/api/auth/csrf-token');
        const csrfToken = csrfRes.body.csrfToken;
        assert.ok(csrfToken);

        // Unauthenticated caller attempting to redeem code fails (401)
        const unauthExchangeRes = await request(app)
          .post('/api/auth/google/exchange')
          .send({ code: exchangeCode });
        assert.equal(unauthExchangeRes.status, 401);

        // Missing CSRF token with cookie session is blocked by Batch 1 CSRF defense (403)
        const noCsrfExchangeRes = await agent
          .post('/api/auth/google/exchange')
          .send({ code: exchangeCode });
        assert.equal(noCsrfExchangeRes.status, 403);

        // Valid authenticated exchange consumes code once and returns token + preserves admin role
        const exchangeRes = await agent
          .post('/api/auth/google/exchange')
          .set('X-CSRF-Token', csrfToken)
          .send({ code: exchangeCode });
        assert.equal(exchangeRes.status, 200);
        assert.equal(exchangeRes.body.success, true);
        assert.ok(exchangeRes.body.data.token);
        assert.equal(exchangeRes.body.data.role, 'admin');

        // Reusing the same exchange code fails cleanly
        const replayExchangeRes = await agent
          .post('/api/auth/google/exchange')
          .set('X-CSRF-Token', csrfToken)
          .send({ code: exchangeCode });
        assert.equal(replayExchangeRes.status, 400);
        assert.equal(replayExchangeRes.body.code, 'OAUTH_CODE_REPLAYED');

        // Expired exchange code is rejected cleanly
        const startRes2 = await agent.get('/api/auth/google');
        const state2 = new URL(startRes2.headers.location).searchParams.get('state');
        const cbRes2 = await agent.get(`/api/auth/google/callback?code=g_ok2&state=${encodeURIComponent(state2)}`);
        const codeMatch2 = cbRes2.text.match(/\?oauth=success&code=([^"&]+)/);
        const expiringCode = decodeURIComponent(codeMatch2[1]);
        await OAuthState.updateMany(
          { kind: 'google_exchange_code', usedAt: null },
          { $set: { expiresAt: new Date(Date.now() - 5000) } }
        );
        const csrfRes2 = await agent.get('/api/auth/csrf-token');
        const expiredExchangeRes = await agent
          .post('/api/auth/google/exchange')
          .set('X-CSRF-Token', csrfRes2.body.csrfToken)
          .send({ code: expiringCode });
        assert.equal(expiredExchangeRes.status, 400);
        assert.equal(expiredExchangeRes.body.code, 'OAUTH_CODE_EXPIRED');
      } finally {
        passport.authenticate = origAuthenticate;
      }
    });
  });

  describe('5. Click Tracking Open Redirect Prevention', () => {
    it('redirects valid signed links, rejects nonexistent tracking IDs, and blocks external URL injection / tampered signatures', async () => {
      const userId = new mongoose.Types.ObjectId();
      const websiteId = new mongoose.Types.ObjectId();
      const prospectId = new mongoose.Types.ObjectId();
      const connectedAccountId = new mongoose.Types.ObjectId();

      const emailDoc = await OutreachEmail.create({
        userId,
        websiteId,
        prospectId,
        connectedAccountId,
        recipientEmail: 'editor@partner-site.example',
        senderEmail: 'sender@linkora.example',
        subject: 'Guest collaboration',
        bodyHtml: '<p>Check our guide: <a href="https://trusted-partner.example/article">Read more</a></p>',
        status: 'sent'
      });

      const rawBase64Url = gmailService.createRawEmail({
        to: emailDoc.recipientEmail,
        from: emailDoc.senderEmail,
        subject: emailDoc.subject,
        htmlBody: emailDoc.bodyHtml,
        trackingId: emailDoc.trackingId,
        trackingBaseUrl: 'https://api.linkora.example'
      });

      // Extract signed tracking URL from constructed raw MIME body
      const mimeText = Buffer.from(rawBase64Url.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      const b64Part = mimeText.split('\r\n\r\n')[1];
      const decodedHtml = Buffer.from(b64Part, 'base64').toString('utf8');
      const signedMatch = decodedHtml.match(/href="(https:\/\/api\.linkora\.example\/api\/outreach\/track\/click\/[^"]+)"/);
      assert.ok(signedMatch && signedMatch[1], 'Generated email contains signed click tracking URL');

      const signedUrl = new URL(signedMatch[1]);

      // 1) Valid signed public tracking link redirects 302 and increments clickCount without requiring login
      const validRes = await request(app).get(`${signedUrl.pathname}${signedUrl.search}`);
      assert.equal(validRes.status, 302);
      assert.equal(validRes.headers.location, 'https://trusted-partner.example/article');

      // 2) Nonexistent tracking ID fails with 404 (never redirects)
      const missingRes = await request(app).get(
        `/api/outreach/track/click/nonexistenttrackingid1234?url=${encodeURIComponent('https://evil.example')}`
      );
      assert.equal(missingRes.status, 404);
      assert.equal(missingRes.headers.location, undefined);

      // 3) Arbitrary external URL injection against a REAL tracking ID is rejected (403, never redirects)
      const injectRes = await request(app).get(
        `/api/outreach/track/click/${emailDoc.trackingId}?url=${encodeURIComponent('https://evil-phish.example/steal')}`
      );
      assert.equal(injectRes.status, 403);
      assert.equal(injectRes.headers.location, undefined);

      // 4) Tampered destination with original signature fails (403)
      const tamperedDestUrl = new URL(signedUrl.toString());
      tamperedDestUrl.searchParams.set('url', 'https://evil-phish.example/steal');
      const tamperSigRes = await request(app).get(`${tamperedDestUrl.pathname}${tamperedDestUrl.search}`);
      assert.equal(tamperSigRes.status, 403);
      assert.equal(tamperSigRes.headers.location, undefined);

      // 5) Tampered signature fails (403)
      const badSigUrl = new URL(signedUrl.toString());
      badSigUrl.searchParams.set('sig', 'tamperedSignatureValue');
      const badSigRes = await request(app).get(`${badSigUrl.pathname}${badSigUrl.search}`);
      assert.equal(badSigRes.status, 403);
      assert.equal(badSigRes.headers.location, undefined);
    });
  });
});
