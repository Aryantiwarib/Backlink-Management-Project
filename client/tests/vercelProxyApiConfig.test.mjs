import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('Production Vercel Same-Origin Proxy & Frontend API Config', () => {
  let vite;
  let resolveApiConfig;

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    ({ resolveApiConfig } = await vite.ssrLoadModule('/src/config/api.js'));
  });

  after(async () => {
    if (vite) {
      await vite.close();
    }
  });

  it('defines ordered Vercel rewrites for /api/:path*, /auth/:path*, and SPA fallback excluding backend prefixes', () => {
    const vercelPath = path.join(clientRoot, 'vercel.json');
    assert.equal(fs.existsSync(vercelPath), true, 'client/vercel.json must exist');

    const rootVercelPath = path.resolve(clientRoot, '..', 'vercel.json');
    assert.equal(fs.existsSync(rootVercelPath), false, 'Do not create duplicate root vercel.json');

    const config = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
    assert.ok(Array.isArray(config.rewrites) && config.rewrites.length === 3);

    assert.deepEqual(config.rewrites[0], {
      source: '/api/:path*',
      destination: 'https://backlink-management-project-2.onrender.com/api/:path*'
    });
    assert.deepEqual(config.rewrites[1], {
      source: '/auth/:path*',
      destination: 'https://backlink-management-project-2.onrender.com/auth/:path*'
    });
    assert.equal(config.rewrites[2].destination, '/index.html');

    // Verify SPA fallback regex matches React Router paths cleanly while excluding /api and /auth
    const spaRe = new RegExp(`^${config.rewrites[2].source}$`);
    assert.equal(spaRe.test('/login'), true);
    assert.equal(spaRe.test('/content-studio/123'), true);
    assert.equal(spaRe.test('/api/auth/google'), false);
    assert.equal(spaRe.test('/api'), false);
    assert.equal(spaRe.test('/auth/google/callback'), false);
    assert.equal(spaRe.test('/auth'), false);
  });

  it('generates relative same-origin /api paths in production and prevents bypassing proxy to Render', () => {
    const prodVercelNoEnv = resolveApiConfig({
      env: { PROD: true, MODE: 'production' },
      hostname: 'backlink-management-project.vercel.app',
      origin: 'https://backlink-management-project.vercel.app'
    });
    assert.deepEqual(prodVercelNoEnv, {
      BACKEND_URL: '',
      API_BASE: '/api',
      GOOGLE_AUTH_URL: '/api/auth/google'
    });

    // Even if stale Render env vars exist in Vercel build env, production must NOT call onrender.com directly
    const prodVercelStaleRenderEnv = resolveApiConfig({
      env: {
        PROD: true,
        MODE: 'production',
        VITE_BACKEND_URL: 'https://backlink-management-project-2.onrender.com',
        VITE_API_URL: 'https://backlink-management-project-2.onrender.com/api'
      },
      hostname: 'backlink-management-project.vercel.app',
      origin: 'https://backlink-management-project.vercel.app'
    });
    assert.deepEqual(prodVercelStaleRenderEnv, {
      BACKEND_URL: '',
      API_BASE: '/api',
      GOOGLE_AUTH_URL: '/api/auth/google'
    });

    const prodRelativeEnv = resolveApiConfig({
      env: {
        PROD: true,
        MODE: 'production',
        VITE_API_URL: '/api/'
      },
      hostname: 'backlink-management-project.vercel.app',
      origin: 'https://backlink-management-project.vercel.app'
    });
    assert.deepEqual(prodRelativeEnv, {
      BACKEND_URL: '',
      API_BASE: '/api',
      GOOGLE_AUTH_URL: '/api/auth/google'
    });
  });

  it('preserves local development API URLs with Vite and local port 5002 backend', () => {
    const localDefault = resolveApiConfig({
      env: { PROD: false, MODE: 'development' },
      hostname: 'localhost',
      origin: 'http://localhost:5173'
    });
    assert.deepEqual(localDefault, {
      BACKEND_URL: 'http://localhost:5002',
      API_BASE: 'http://localhost:5002/api',
      GOOGLE_AUTH_URL: 'http://localhost:5002/api/auth/google'
    });

    const localExplicit = resolveApiConfig({
      env: {
        PROD: false,
        MODE: 'development',
        VITE_BACKEND_URL: 'http://localhost:5002/',
        VITE_API_URL: 'http://localhost:5002/api/'
      },
      hostname: '127.0.0.1',
      origin: 'http://127.0.0.1:5173'
    });
    assert.deepEqual(localExplicit, {
      BACKEND_URL: 'http://localhost:5002',
      API_BASE: 'http://localhost:5002/api',
      GOOGLE_AUTH_URL: 'http://localhost:5002/api/auth/google'
    });
  });

  it('ensures authService requests retain credentials: include for session cookies', () => {
    const authServiceSrc = fs.readFileSync(path.join(clientRoot, 'src/api/authService.js'), 'utf8');
    assert.match(authServiceSrc, /credentials:\s*'include'/);
    assert.match(authServiceSrc, /exchangeGoogleCode\(/);
    assert.match(authServiceSrc, /\/auth\/google\/exchange/);
  });
});
