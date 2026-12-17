import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import WordPressConnection, {
  WORDPRESS_CONNECTION_STATUSES
} from '../models/WordPressConnection.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import {
  encryptWordPressSecret,
  decryptWordPressSecret,
  resolveWordPressEncryptionKey
} from '../utils/crypto.js';
import {
  normalizeWordPressUrlSync,
  assertSafeWordPressDestination,
  setWordPressTestOverrides
} from '../services/wordpress/wordpressConnectionService.js';

function makeJsonResponse(status, body, headers = {}) {
  return {
    status,
    headers: {
      get: (k) => headers[String(k || '').toLowerCase()] ?? headers[k] ?? null
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

describe('LINKORA — Phase 4 Batch 1: WordPress Integration & Connection Setup (Mocked WP REST API + MongoMemoryServer)', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let origWpKey;

  let userA;
  let tokenA;
  let websiteA;
  let userB;
  let tokenB;

  before(async () => {
    mongoServer = await MongoMemoryServer.create({
      replSet: { count: 1 }
    });
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    origWpKey = process.env.WORDPRESS_ENCRYPTION_KEY;
    process.env.MONGODB_URI = uri;
    process.env.WORDPRESS_ENCRYPTION_KEY = 'test-wp-env-key-32-bytes-minimum-secure!';

    await mongoose.connect(uri);
    await Promise.all([User.init(), Website.init(), WordPressConnection.init()]);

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
    setWordPressTestOverrides({ httpFetcher: null, dnsResolver: null });
    if (origWpKey === undefined) delete process.env.WORDPRESS_ENCRYPTION_KEY;
    else process.env.WORDPRESS_ENCRYPTION_KEY = origWpKey;

    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;

    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    process.env.WORDPRESS_ENCRYPTION_KEY = 'test-wp-env-key-32-bytes-minimum-secure!';
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: null
    });

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      WordPressConnection.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Alice WP Admin',
      email: 'alice-wp@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenA = createAuthToken(userA._id);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Alice Editorial Blog',
      domain: 'aliceblog.example',
      url: 'https://aliceblog.example',
      verificationToken: 'verify-alice-wp-123'
    });

    userB = await User.create({
      name: 'Bob Other User',
      email: 'bob-wp@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenB = createAuthToken(userB._id);
  });

  it('encrypts and decrypts WordPress Application Passwords with server env key and fails safely without hardcoded key', () => {
    const sampleSecret = 'abcd 1234 EFGH 5678 wxyz 9012';
    const cipher1 = encryptWordPressSecret(sampleSecret);
    const cipher2 = encryptWordPressSecret(sampleSecret);

    assert.ok(cipher1.startsWith('wp_v1:'));
    assert.notEqual(cipher1, cipher2); // Fresh random IV per encryption
    assert.equal(cipher1.includes(sampleSecret), false);
    assert.equal(decryptWordPressSecret(cipher1), sampleSecret);

    // Tampered ciphertext returns null
    const tampered = `${cipher1.slice(0, -4)}0000`;
    assert.equal(decryptWordPressSecret(tampered), null);

    // Missing encryption key fails explicitly (no hardcoded fallback)
    const prevWp = process.env.WORDPRESS_ENCRYPTION_KEY;
    const prevEnc = process.env.ENCRYPTION_KEY;
    delete process.env.WORDPRESS_ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY;
    try {
      assert.throws(() => resolveWordPressEncryptionKey(), {
        code: 'WORDPRESS_ENCRYPTION_KEY_MISSING'
      });
    } finally {
      process.env.WORDPRESS_ENCRYPTION_KEY = prevWp;
      if (prevEnc !== undefined) process.env.ENCRYPTION_KEY = prevEnc;
    }
  });

  it('enforces HTTPS normalization and blocks SSRF internal IPs, private DNS resolution, and untrusted redirects', async () => {
    const norm = normalizeWordPressUrlSync('MySite.Example/blog/');
    assert.equal(norm.normalizedUrl, 'https://mysite.example/blog');

    assert.throws(() => normalizeWordPressUrlSync('http://mysite.example'), {
      code: 'WP_HTTPS_REQUIRED',
      message:
        'WordPress connections require HTTPS (https://) so Application Passwords are never transmitted over unencrypted HTTP.'
    });

    const wpHttpTestRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'http://mysite.example',
        wordpressUsername: 'alice',
        applicationPassword: 'secret-wp-password'
      });
    assert.equal(wpHttpTestRes.status, 400);
    assert.equal(wpHttpTestRes.body.code, 'WP_HTTPS_REQUIRED');
    assert.equal(
      wpHttpTestRes.body.message,
      'WordPress connections require HTTPS (https://) so Application Passwords are never transmitted over unencrypted HTTP.'
    );
    assert.throws(() => normalizeWordPressUrlSync('https://localhost/wp'), {
      code: 'DISALLOWED_NETWORK_DESTINATION'
    });
    assert.throws(() => normalizeWordPressUrlSync('https://127.0.0.1/wp'), {
      code: 'DISALLOWED_NETWORK_DESTINATION'
    });
    assert.throws(() => normalizeWordPressUrlSync('https://169.254.169.254/latest/meta-data/'), {
      code: 'DISALLOWED_NETWORK_DESTINATION'
    });
    assert.throws(() => normalizeWordPressUrlSync('https://[::ffff:127.0.0.1]/'), {
      code: 'DISALLOWED_NETWORK_DESTINATION'
    });
    assert.throws(() => normalizeWordPressUrlSync('https://user:pass@mysite.example'), {
      code: 'WP_INVALID_URL'
    });

    // Public hostname resolving via DNS to private IP (DNS rebinding / SSRF protection)
    await assert.rejects(
      () =>
        assertSafeWordPressDestination('https://rebind-internal.example', {
          dnsResolver: async () => [{ address: '192.168.1.10', family: 4 }]
        }),
      { code: 'DISALLOWED_NETWORK_DESTINATION' }
    );

    // Cross-domain redirect must be blocked without forwarding Basic Auth credentials
    const capturedTargets = [];
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url) => {
        capturedTargets.push(url);
        return makeJsonResponse(302, '', { location: 'https://evil-attacker.example/steal' });
      }
    });

    const redirectTestRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'https://aliceblog.example',
        wordpressUsername: 'alice',
        applicationPassword: 'secret-wp-password'
      });

    assert.equal(redirectTestRes.status, 422);
    assert.equal(redirectTestRes.body.code, 'WP_REDIRECT_BLOCKED');
    assert.equal(capturedTargets.length, 1);
  });

  it('connects, tests, lists, updates, re-verifies, and disconnects WordPress site while never exposing secrets in API responses or MongoDB plaintext', async () => {
    const rawSecret = 'xxxx yyyy zzzz 1111 2222 3333';
    const updatedSecret = 'aaaa bbbb cccc 4444 5555 6666';

    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, options = {}) => {
        if (url === 'https://aliceblog.example/wp-json/') {
          return makeJsonResponse(200, {
            name: 'Alice Tech Journal',
            url: 'https://aliceblog.example',
            namespaces: ['oembed/1.0', 'wp/v2']
          });
        }
        const auth = options.headers?.Authorization || '';
        const expectedValid = `Basic ${Buffer.from(`alice_editor:${rawSecret}`).toString('base64')}`;
        const expectedUpdated = `Basic ${Buffer.from(`alice_editor:${updatedSecret}`).toString('base64')}`;

        if (auth !== expectedValid && auth !== expectedUpdated) {
          return makeJsonResponse(401, {
            code: 'incorrect_password',
            message: 'The provided application password is incorrect.'
          });
        }

        if (url.includes('/wp/v2/users/me')) {
          return makeJsonResponse(200, {
            id: 7,
            name: 'Alice Editor',
            slug: 'alice_editor',
            roles: ['editor'],
            capabilities: {
              publish_posts: true,
              edit_posts: true,
              upload_files: true
            }
          });
        }

        if (url.includes('/wp/v2/types')) {
          return makeJsonResponse(200, {
            post: { slug: 'post' },
            page: { slug: 'page' }
          });
        }

        return makeJsonResponse(404, {});
      }
    });

    // 1. Test draft credentials before saving
    const preTestRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'aliceblog.example/',
        wordpressUsername: 'alice_editor',
        applicationPassword: rawSecret
      });

    assert.equal(preTestRes.status, 200);
    assert.equal(preTestRes.body.verified, true);
    assert.equal(preTestRes.body.normalizedUrl, 'https://aliceblog.example');
    assert.equal(preTestRes.body.siteMetadata.siteName, 'Alice Tech Journal');
    assert.equal(preTestRes.body.siteMetadata.restApiAvailable, true);
    assert.equal(preTestRes.body.siteMetadata.publishingCapabilities.canPublishPosts, true);
    assert.equal(JSON.stringify(preTestRes.body).includes(rawSecret), false);

    // 2. Create connection linked to Alice's LINKORA website without duplicating Website model rows
    const beforeWebsitesCount = await Website.countDocuments({ userId: userA._id });
    const createRes = await request(app)
      .post('/api/integrations/wordpress')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteId: String(websiteA._id),
        connectionName: 'Main Editorial Blog',
        websiteUrl: 'https://aliceblog.example',
        wordpressUsername: 'alice_editor',
        applicationPassword: rawSecret
      });

    assert.equal(createRes.status, 201);
    const conn = createRes.body.connection;
    assert.equal(conn.connectionStatus, WORDPRESS_CONNECTION_STATUSES.CONNECTED);
    assert.equal(conn.connectionName, 'Main Editorial Blog');
    assert.equal(conn.websiteUrl, 'https://aliceblog.example');
    assert.equal(conn.hasApplicationPassword, true);
    assert.equal(conn.encryptedApplicationPassword, undefined);
    assert.equal(JSON.stringify(createRes.body).includes(rawSecret), false);
    assert.equal(await Website.countDocuments({ userId: userA._id }), beforeWebsitesCount);

    // Verify stored MongoDB field is encrypted & never plaintext
    const storedDoc = await WordPressConnection.findById(conn.id).select('+encryptedApplicationPassword');
    assert.ok(storedDoc.encryptedApplicationPassword.startsWith('wp_v1:'));
    assert.equal(storedDoc.encryptedApplicationPassword.includes(rawSecret), false);

    // 3. List connections & verify no secret leakage
    const listRes = await request(app)
      .get('/api/integrations/wordpress')
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.connections.length, 1);
    assert.equal(listRes.body.connections[0].encryptedApplicationPassword, undefined);
    assert.equal(JSON.stringify(listRes.body).includes(rawSecret), false);

    // 4. Rename connection without touching password, then update password + re-verify
    const renameRes = await request(app)
      .patch(`/api/integrations/wordpress/${conn.id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ connectionName: 'Renamed Production Blog' });
    assert.equal(renameRes.status, 200);
    assert.equal(renameRes.body.connection.connectionName, 'Renamed Production Blog');
    assert.equal(renameRes.body.connection.connectionStatus, 'connected');

    const rotateRes = await request(app)
      .patch(`/api/integrations/wordpress/${conn.id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ applicationPassword: updatedSecret, runTest: true });
    assert.equal(rotateRes.status, 200);
    assert.equal(rotateRes.body.connection.connectionStatus, 'connected');
    assert.equal(JSON.stringify(rotateRes.body).includes(updatedSecret), false);

    // 5. Re-test saved connection using stored server-side decrypted password
    const retestRes = await request(app)
      .post(`/api/integrations/wordpress/${conn.id}/test`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(retestRes.status, 200);
    assert.equal(retestRes.body.verified, true);
    assert.equal(JSON.stringify(retestRes.body).includes(updatedSecret), false);

    // 6. Delete / disconnect connection
    const delRes = await request(app)
      .delete(`/api/integrations/wordpress/${conn.id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.deleted, true);
    assert.equal(await WordPressConnection.countDocuments({ userId: userA._id }), 0);
  });

  it('handles invalid credentials, unavailable WP REST API, insufficient permissions, SSL failures, and timeouts explicitly', async () => {
    // A. Invalid credentials (401 from WP)
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url) => {
        if (url.endsWith('/wp-json/')) {
          return makeJsonResponse(200, { name: 'Test WP', namespaces: ['wp/v2'] });
        }
        return makeJsonResponse(401, { code: 'incorrect_password', message: 'Invalid password' });
      }
    });
    const invalidCredRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'https://testwp.example',
        wordpressUsername: 'admin',
        applicationPassword: 'wrong-app-password'
      });
    assert.equal(invalidCredRes.status, 422);
    assert.equal(invalidCredRes.body.code, 'WP_INVALID_CREDENTIALS');
    assert.equal(JSON.stringify(invalidCredRes.body).includes('wrong-app-password'), false);

    // B. Unavailable WordPress REST API (non-WP HTML / 404 on /wp-json/)
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => makeJsonResponse(404, '<html>Not Found</html>')
    });
    const noRestRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'https://static-site.example',
        wordpressUsername: 'admin',
        applicationPassword: 'any'
      });
    assert.equal(noRestRes.status, 422);
    assert.equal(noRestRes.body.code, 'WP_REST_API_UNAVAILABLE');

    // C. Insufficient permissions (Subscriber account without publish_posts / edit_posts)
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url) => {
        if (url.endsWith('/wp-json/')) {
          return makeJsonResponse(200, { name: 'Subscriber WP', namespaces: ['wp/v2'] });
        }
        if (url.includes('/wp/v2/users/me')) {
          return makeJsonResponse(200, {
            id: 22,
            name: 'Sub User',
            roles: ['subscriber'],
            capabilities: { read: true, edit_posts: false, publish_posts: false }
          });
        }
        return makeJsonResponse(403, {});
      }
    });
    const permRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'https://sub-wp.example',
        wordpressUsername: 'sub_user',
        applicationPassword: 'valid-sub-app-password'
      });
    assert.equal(permRes.status, 422);
    assert.equal(permRes.body.code, 'WP_INSUFFICIENT_PERMISSIONS');

    // D. SSL certificate error & network timeout
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => {
        const err = new Error('unable to verify the first certificate');
        err.code = 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
        throw err;
      }
    });
    const sslRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'https://bad-ssl.example',
        wordpressUsername: 'admin',
        applicationPassword: 'any'
      });
    assert.equal(sslRes.status, 422);
    assert.equal(sslRes.body.code, 'WP_SSL_ERROR');

    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
    });
    const timeoutRes = await request(app)
      .post('/api/integrations/wordpress/test')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        websiteUrl: 'https://slow-site.example',
        wordpressUsername: 'admin',
        applicationPassword: 'any'
      });
    assert.equal(timeoutRes.status, 504);
    assert.equal(timeoutRes.body.code, 'WP_TIMEOUT');
  });

  it('enforces authentication and strict per-user ownership isolation across WordPress endpoints', async () => {
    const connA = await WordPressConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Alice Only Site',
      websiteUrl: 'https://alice-private.example',
      wordpressUsername: 'alice',
      encryptedApplicationPassword: encryptWordPressSecret('alice-super-secret'),
      connectionStatus: WORDPRESS_CONNECTION_STATUSES.CONNECTED
    });

    // Unauthenticated rejected
    const unauth = await request(app).get('/api/integrations/wordpress');
    assert.equal(unauth.status, 401);

    // User B cannot see, test, update, or delete User A's connection
    const listB = await request(app)
      .get('/api/integrations/wordpress')
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(listB.status, 200);
    assert.equal(listB.body.connections.length, 0);

    const testB = await request(app)
      .post(`/api/integrations/wordpress/${connA._id}/test`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(testB.status, 404);

    const patchB = await request(app)
      .patch(`/api/integrations/wordpress/${connA._id}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ connectionName: 'Hijacked' });
    assert.equal(patchB.status, 404);

    const delB = await request(app)
      .delete(`/api/integrations/wordpress/${connA._id}`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(delB.status, 404);

    // User B cannot link a new connection to User A's websiteId
    const crossSiteCreate = await request(app)
      .post('/api/integrations/wordpress')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        websiteId: String(websiteA._id),
        websiteUrl: 'https://bob-blog.example',
        wordpressUsername: 'bob',
        applicationPassword: 'bob-secret-password',
        runTest: false
      });
    assert.equal(crossSiteCreate.status, 404);

    // Alice's connection remained untouched
    const verifyAlice = await WordPressConnection.findById(connA._id);
    assert.equal(verifyAlice.connectionName, 'Alice Only Site');
  });
});
