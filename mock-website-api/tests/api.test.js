import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { loadConfig } from '../src/config.js';
import { createMockWebsiteApp } from '../src/app.js';

describe('Mock Website API — Endpoint, Auth, Idempotency & Persistence Suite', () => {
  let tmpDir;
  let dataFile;
  let server;
  let baseUrl;
  let config;

  const TEST_BEARER = 'test-bearer-token-alpha-123';
  const TEST_API_KEY = 'test-api-key-beta-456';

  async function startServer() {
    const { app, store } = createMockWebsiteApp(config);
    await store.ensureInitialized();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  async function stopServer() {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  }

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mock-website-api-'));
    dataFile = path.join(tmpDir, 'articles.json');
    config = loadConfig({
      port: 0,
      publicBaseUrl: 'https://mock-cms.example.com',
      dataFile,
      bearerToken: TEST_BEARER,
      apiKey: TEST_API_KEY,
      apiKeyHeader: 'X-API-Key',
      requireAuthOnHealth: false
    });
    await startServer();
  });

  after(async () => {
    await stopServer();
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('1. Serves GET /api/health without exposing secrets and rejects bad health credentials', async () => {
    const okRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);
    assert.equal(okJson.status, 'ok');
    assert.equal(okJson.authConfigured, true);
    assert.equal(JSON.stringify(okJson).includes(TEST_BEARER), false);
    assert.equal(JSON.stringify(okJson).includes(TEST_API_KEY), false);

    // Providing invalid credentials on /api/health returns 401 cleanly
    const badRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Authorization: 'Bearer wrong-token' }
    });
    assert.equal(badRes.status, 401);

    // Valid API Key passes health auth
    const keyHealthRes = await fetch(`${baseUrl}/api/health`, {
      headers: { 'X-API-Key': TEST_API_KEY }
    });
    assert.equal(keyHealthRes.status, 200);
  });

  it('2. Enforces Bearer Token and API Key authentication across article routes', async () => {
    const unauth = await fetch(`${baseUrl}/api/articles`);
    assert.equal(unauth.status, 401);

    const wrongKey = await fetch(`${baseUrl}/api/articles`, {
      headers: { 'X-API-Key': 'wrong-key' }
    });
    assert.equal(wrongKey.status, 401);

    const bearerOk = await fetch(`${baseUrl}/api/articles`, {
      headers: { Authorization: `Bearer ${TEST_BEARER}` }
    });
    assert.equal(bearerOk.status, 200);

    const apiKeyOk = await fetch(`${baseUrl}/api/articles`, {
      headers: { 'X-API-Key': TEST_API_KEY }
    });
    assert.equal(apiKeyOk.status, 200);
  });

  it('3. Creates Draft & Published articles with standard and mapped nested fields and returns id, status, url', async () => {
    const draftRes = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({
        title: 'First Draft via LINKORA',
        content: '<h2>Intro</h2><p>Mock draft article content.</p>',
        slug: 'first-draft-via-linkora',
        excerpt: 'Short draft summary.',
        seoTitle: 'First Draft SEO Title',
        metaDescription: 'Draft meta description.',
        featuredImageUrl: 'https://cdn.example.com/draft.png',
        status: 'draft'
      })
    });
    assert.equal(draftRes.status, 201);
    const draftJson = await draftRes.json();
    assert.equal(draftJson.success, true);
    assert.ok(draftJson.id.startsWith('art_'));
    assert.equal(draftJson.status, 'draft');
    assert.equal(draftJson.url, 'https://mock-cms.example.com/blog/first-draft-via-linkora');

    // Mapped nested fields (like LINKORA custom mappings)
    const mappedRes = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': TEST_API_KEY
      },
      body: JSON.stringify({
        post_title: 'Nested Field Mapping Post',
        body: { html: '<p>Nested HTML body.</p>' },
        seo: {
          metaTitle: 'Nested SEO Title',
          metaDescription: 'Nested meta desc.',
          keyword: 'nested cms'
        },
        heroImageUrl: 'https://cdn.example.com/hero.png',
        publicationState: 'live'
      })
    });
    assert.equal(mappedRes.status, 201);
    const mappedJson = await mappedRes.json();
    assert.equal(mappedJson.status, 'published');
    assert.equal(mappedJson.article.title, 'Nested Field Mapping Post');
    assert.equal(mappedJson.article.seoTitle, 'Nested SEO Title');
    assert.equal(mappedJson.article.featuredImageUrl, 'https://cdn.example.com/hero.png');
  });

  it('4. Handles validation errors, malformed JSON, and missing article 404 responses cleanly', async () => {
    const missingTitle = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({ content: '<p>No title</p>' })
    });
    assert.equal(missingTitle.status, 400);

    const invalidStatus = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({
        title: 'Bad Status Post',
        content: '<p>Body</p>',
        status: 'archived'
      })
    });
    assert.equal(invalidStatus.status, 400);

    const badJson = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: '{not-valid-json'
    });
    assert.equal(badJson.status, 400);

    const notFound = await fetch(`${baseUrl}/api/articles/art_does_not_exist`, {
      headers: { Authorization: `Bearer ${TEST_BEARER}` }
    });
    assert.equal(notFound.status, 404);
  });

  it('5. Deduplicates identical Idempotency-Key retries and rejects payload mismatch conflicts (409)', async () => {
    const payload = {
      title: 'Idempotent Article Test',
      content: '<p>Idempotent content body.</p>',
      status: 'published'
    };

    const first = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`,
        'Idempotency-Key': 'req-idemp-001'
      },
      body: JSON.stringify(payload)
    });
    assert.equal(first.status, 201);
    const firstJson = await first.json();
    assert.equal(firstJson.deduplicated, false);

    const retry = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`,
        'Idempotency-Key': 'req-idemp-001'
      },
      body: JSON.stringify(payload)
    });
    assert.equal(retry.status, 200);
    const retryJson = await retry.json();
    assert.equal(retryJson.deduplicated, true);
    assert.equal(retryJson.id, firstJson.id);

    const conflict = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`,
        'Idempotency-Key': 'req-idemp-001'
      },
      body: JSON.stringify({ ...payload, title: 'Different Payload Title' })
    });
    assert.equal(conflict.status, 409);
  });

  it('6. Supports PUT and PATCH updates and persists articles to JSON across server restarts', async () => {
    const createdRes = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({
        title: 'Persistence Check Article',
        content: '<p>Version 1</p>',
        slug: 'persistence-check-article',
        status: 'draft'
      })
    });
    const created = await createdRes.json();

    // PATCH partial update to published
    const patchRes = await fetch(`${baseUrl}/api/articles/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': TEST_API_KEY
      },
      body: JSON.stringify({
        status: 'published',
        seoTitle: 'Updated Persistence SEO Title'
      })
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.status, 'published');
    assert.equal(patched.article.title, 'Persistence Check Article');
    assert.equal(patched.article.seoTitle, 'Updated Persistence SEO Title');

    // PUT full update
    const putRes = await fetch(`${baseUrl}/api/articles/${created.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({
        title: 'Persistence Check v2',
        content: '<p>Version 2</p>',
        slug: 'persistence-check-v2',
        status: 'published'
      })
    });
    assert.equal(putRes.status, 200);
    const putJson = await putRes.json();
    assert.equal(putJson.url, 'https://mock-cms.example.com/blog/persistence-check-v2');

    // Restart Express server and verify JSON data survived on disk
    await stopServer();
    await startServer();

    const fetchedAfterRestart = await fetch(`${baseUrl}/api/articles/${created.id}`, {
      headers: { Authorization: `Bearer ${TEST_BEARER}` }
    });
    assert.equal(fetchedAfterRestart.status, 200);
    const fetchedJson = await fetchedAfterRestart.json();
    assert.equal(fetchedJson.article.title, 'Persistence Check v2');
    assert.equal(fetchedJson.status, 'published');
  });

  it('7. Uses PUBLIC_BASE_URL env variable (Cloudflare tunnel URL) for created and updated article URLs', async () => {
    const prevBaseUrl = process.env.PUBLIC_BASE_URL;
    const prevBearer = process.env.MOCK_API_BEARER_TOKEN;
    const prevDataFile = process.env.MOCK_DATA_FILE;

    const tunnelDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mock-website-tunnel-'));
    const tunnelDataFile = path.join(tunnelDir, 'articles.json');
    const tunnelUrl = 'https://seventh-phases-combine-copyright.trycloudflare.com';

    let tunnelServer = null;
    try {
      process.env.PUBLIC_BASE_URL = `${tunnelUrl}/`;
      process.env.MOCK_API_BEARER_TOKEN = TEST_BEARER;
      process.env.MOCK_DATA_FILE = tunnelDataFile;

      const envConfig = loadConfig({ port: 0 });
      assert.equal(envConfig.publicBaseUrl, tunnelUrl);

      const { app, store } = createMockWebsiteApp(envConfig);
      await store.ensureInitialized();
      await new Promise((resolve) => {
        tunnelServer = app.listen(0, '127.0.0.1', resolve);
      });
      const tunnelBase = `http://127.0.0.1:${tunnelServer.address().port}`;

      // Create returns public URL using configured PUBLIC_BASE_URL
      const createRes = await fetch(`${tunnelBase}/api/articles`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TEST_BEARER}`
        },
        body: JSON.stringify({
          title: 'Cloudflare Tunnel Publish Test',
          content: '<p>Published via Cloudflare Tunnel.</p>',
          slug: 'cloudflare-tunnel-publish-test',
          status: 'published'
        })
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      assert.equal(created.url, `${tunnelUrl}/blog/cloudflare-tunnel-publish-test`);
      assert.equal(created.article.url, `${tunnelUrl}/blog/cloudflare-tunnel-publish-test`);

      // PATCH update returns updated public URL using configured PUBLIC_BASE_URL
      const patchRes = await fetch(`${tunnelBase}/api/articles/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TEST_BEARER}`
        },
        body: JSON.stringify({
          slug: 'cloudflare-tunnel-updated-slug'
        })
      });
      assert.equal(patchRes.status, 200);
      const patched = await patchRes.json();
      assert.equal(patched.url, `${tunnelUrl}/blog/cloudflare-tunnel-updated-slug`);

      // PUT update preserves configured PUBLIC_BASE_URL
      const putRes = await fetch(`${tunnelBase}/api/articles/${created.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TEST_BEARER}`
        },
        body: JSON.stringify({
          title: 'Cloudflare Tunnel Final Title',
          content: '<p>Final updated body.</p>',
          slug: 'cloudflare-tunnel-final-title',
          status: 'published'
        })
      });
      assert.equal(putRes.status, 200);
      const putJson = await putRes.json();
      assert.equal(putJson.url, `${tunnelUrl}/blog/cloudflare-tunnel-final-title`);
    } finally {
      if (tunnelServer) {
        await new Promise((resolve) => tunnelServer.close(resolve));
      }
      if (prevBaseUrl !== undefined) process.env.PUBLIC_BASE_URL = prevBaseUrl;
      else delete process.env.PUBLIC_BASE_URL;
      if (prevBearer !== undefined) process.env.MOCK_API_BEARER_TOKEN = prevBearer;
      else delete process.env.MOCK_API_BEARER_TOKEN;
      if (prevDataFile !== undefined) process.env.MOCK_DATA_FILE = prevDataFile;
      else delete process.env.MOCK_DATA_FILE;
      await fs.rm(tunnelDir, { recursive: true, force: true });
    }
  });

  it('8. Renders browser-readable HTML on GET /blog/:slug for published articles, updates cleanly, and returns 404 for drafts/missing slugs', async () => {
    // Nonexistent slug returns 404 HTML page without leaking internals
    const missingRes = await fetch(`${baseUrl}/blog/does-not-exist-slug`);
    assert.equal(missingRes.status, 404);
    assert.match(missingRes.headers.get('content-type') || '', /text\/html/i);
    const missingHtml = await missingRes.text();
    assert.match(missingHtml, /Article Not Found/);
    assert.equal(missingHtml.includes(TEST_BEARER), false);
    assert.equal(missingHtml.includes(TEST_API_KEY), false);

    // Draft article must NOT be publicly accessible (404 HTML)
    const draftCreateRes = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({
        title: 'Unpublished Draft Secret Preview',
        content: '<p>Draft-only body text.</p>',
        slug: 'unpublished-draft-secret',
        status: 'draft'
      })
    });
    assert.equal(draftCreateRes.status, 201);
    const draftCreated = await draftCreateRes.json();

    const draftBlogRes = await fetch(`${baseUrl}/blog/unpublished-draft-secret`);
    assert.equal(draftBlogRes.status, 404);
    assert.match(await draftBlogRes.text(), /Article Not Found/);

    // Publish article with headings, paragraphs, list, inline formatting, SEO meta, and featured image
    const pubRes = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({
        title: 'Public HTML Blog Rendering Guide',
        content:
          '<h2>Architecture Overview</h2><p>Includes <strong>bold text</strong> and <em>emphasis</em>.</p><ul><li>Step one</li><li>Step two</li></ul><script>alert("xss")</script>',
        slug: 'public-html-blog-guide',
        excerpt: 'Concise blog intro summary.',
        seoTitle: 'Public HTML Blog SEO Title',
        metaDescription: 'Detailed SEO description for search engines.',
        featuredImageUrl: 'https://cdn.example.com/featured-blog-hero.png',
        status: 'published'
      })
    });
    assert.equal(pubRes.status, 201);

    const htmlRes = await fetch(`${baseUrl}/blog/public-html-blog-guide`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /text\/html/i);
    const html = await htmlRes.text();
    assert.match(html, /<title>Public HTML Blog SEO Title<\/title>/);
    assert.match(
      html,
      /<meta name="description" content="Detailed SEO description for search engines\."/
    );
    assert.match(html, /<h1 class="article-title">Public HTML Blog Rendering Guide<\/h1>/);
    assert.match(html, /src="https:\/\/cdn\.example\.com\/featured-blog-hero\.png"/);
    assert.match(html, /<h2>Architecture Overview<\/h2>/);
    assert.match(html, /<strong>bold text<\/strong>/);
    assert.match(html, /<li>Step one<\/li>/);
    assert.doesNotMatch(html, /<script>/i);
    assert.equal(html.includes(TEST_BEARER), false);
    assert.equal(html.includes(TEST_API_KEY), false);

    // Updating the article via PATCH immediately updates the rendered public page
    const updateRes = await fetch(`${baseUrl}/api/articles/${(await pubRes.json()).id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({
        title: 'Public HTML Blog Rendering Guide (Updated)',
        content: '<h2>Updated Section</h2><p>Fresh updated paragraph content.</p>'
      })
    });
    assert.equal(updateRes.status, 200);

    const updatedHtmlRes = await fetch(`${baseUrl}/blog/public-html-blog-guide`);
    assert.equal(updatedHtmlRes.status, 200);
    const updatedHtml = await updatedHtmlRes.text();
    assert.match(updatedHtml, /Public HTML Blog Rendering Guide \(Updated\)/);
    assert.match(updatedHtml, /Fresh updated paragraph content\./);

    // Reverting draft to published then back or checking existing draft stays hidden
    const revertDraftRes = await fetch(`${baseUrl}/api/articles/${draftCreated.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_BEARER}`
      },
      body: JSON.stringify({ status: 'published' })
    });
    assert.equal(revertDraftRes.status, 200);
    const nowPublishedRes = await fetch(`${baseUrl}/blog/unpublished-draft-secret`);
    assert.equal(nowPublishedRes.status, 200);
    assert.match(await nowPublishedRes.text(), /Unpublished Draft Secret Preview/);
  });
});
