import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Subscription from '../models/Subscription.js';
import MediaAsset, { MEDIA_ASSET_PURPOSES } from '../models/MediaAsset.js';
import Article, { ARTICLE_STATUSES, ARTICLE_TYPES } from '../models/Article.js';
import { PLANS, PLAN_KEYS } from '../config/plans.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { setS3ClientOverride, mediaStorageService } from '../services/mediaStorageService.js';
import { imageCreditService } from '../services/imageCreditService.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidPngBuffer(width, height, rgb = [16, 185, 129]) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * Parses a ZIP/.docx buffer into { [entryName]: Buffer } without external unzip tools.
 */
function readDocxZipEntries(docxBuf) {
  const entries = {};
  let eocdOffset = -1;
  for (let i = docxBuf.length - 22; i >= Math.max(0, docxBuf.length - 65558); i -= 1) {
    if (docxBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.notEqual(eocdOffset, -1, 'Expected valid PKZIP EOCD signature in DOCX');

  const cdOffset = docxBuf.readUInt32LE(eocdOffset + 16);
  const totalEntries = docxBuf.readUInt16LE(eocdOffset + 10);
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(docxBuf.readUInt32LE(cursor), 0x02014b50, 'Expected Central Directory entry');
    const method = docxBuf.readUInt16LE(cursor + 10);
    const compressedSize = docxBuf.readUInt32LE(cursor + 20);
    const nameLen = docxBuf.readUInt16LE(cursor + 28);
    const extraLen = docxBuf.readUInt16LE(cursor + 30);
    const commentLen = docxBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = docxBuf.readUInt32LE(cursor + 42);
    const name = docxBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    const localNameLen = docxBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = docxBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = docxBuf.subarray(dataStart, dataStart + compressedSize);

    entries[name] = method === 8 ? zlib.inflateRawSync(rawSlice) : rawSlice;
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function inspectPdfPages(pdfBuffer) {
  const latin1 = pdfBuffer.toString('latin1');
  const pageMatches = [...latin1.matchAll(/\/Type \/Page\b(?!s)([\s\S]*?)>>/g)];
  return pageMatches.map((m, idx) => {
    const contentsMatch = m[1].match(/\/Contents (\d+) 0 R/);
    if (!contentsMatch) {
      return { pageNumber: idx + 1, streamLength: 0, hasText: false, hasImage: false };
    }
    const objId = contentsMatch[1];
    const objRegex = new RegExp(`\\b${objId} 0 obj\\s*<<([\\s\\S]*?)>>\\s*stream\\r?\\n`);
    const headerMatch = objRegex.exec(latin1);
    if (!headerMatch) {
      return { pageNumber: idx + 1, streamLength: 0, hasText: false, hasImage: false };
    }
    const streamStart = headerMatch.index + headerMatch[0].length;
    const endIdx = latin1.indexOf('\nendstream', streamStart);
    const streamBuf = pdfBuffer.subarray(streamStart, endIdx);
    const decoded = /\/FlateDecode/.test(headerMatch[1]) ? zlib.inflateSync(streamBuf) : streamBuf;
    const streamStr = decoded.toString('latin1');
    return {
      pageNumber: idx + 1,
      streamLength: streamStr.length,
      hasText: /\bBT\b[\s\S]*?\bET\b/.test(streamStr),
      hasImage: /\bDo\b/.test(streamStr)
    };
  });
}

describe('LINKORA — Phase 4 Batch 4: Article Export (HTML, Markdown, DOCX, PDF + R2 Media + Auth)', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let savedEnv = {};

  let userA;
  let tokenA;
  let websiteA;
  let userB;
  let tokenB;
  let s3Objects = new Map();

  before(async () => {
    mongoServer = await MongoMemoryServer.create({
      replSet: { count: 1 }
    });
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = uri;

    await mongoose.connect(uri);
    await Promise.all([
      User.init(),
      Website.init(),
      Subscription.init(),
      MediaAsset.init(),
      Article.init()
    ]);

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
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  after(async () => {
    setS3ClientOverride(null);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;
    await mongoose.disconnect().catch(() => {});
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    savedEnv = {
      MEDIA_STORAGE_PROVIDER: process.env.MEDIA_STORAGE_PROVIDER,
      MEDIA_STORAGE_BUCKET: process.env.MEDIA_STORAGE_BUCKET,
      MEDIA_STORAGE_ENDPOINT: process.env.MEDIA_STORAGE_ENDPOINT,
      MEDIA_STORAGE_ACCESS_KEY_ID: process.env.MEDIA_STORAGE_ACCESS_KEY_ID,
      MEDIA_STORAGE_SECRET_ACCESS_KEY: process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY,
      MEDIA_PUBLIC_BASE_URL: process.env.MEDIA_PUBLIC_BASE_URL
    };

    process.env.MEDIA_STORAGE_PROVIDER = 'r2';
    process.env.MEDIA_STORAGE_BUCKET = 'linkora-export-test';
    process.env.MEDIA_STORAGE_ENDPOINT = 'https://mock-r2.cloudflarestorage.com';
    process.env.MEDIA_STORAGE_ACCESS_KEY_ID = 'r2-super-secret-access-key-do-not-leak';
    process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY = 'r2-super-secret-token-do-not-leak';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-export-test.dev';

    s3Objects = new Map();
    setS3ClientOverride({
      send: async (cmd) => {
        const name = cmd?.constructor?.name || 'UnknownCommand';
        if (name === 'PutObjectCommand') {
          s3Objects.set(`${cmd.input.Bucket}/${cmd.input.Key}`, cmd.input.Body);
          return { ETag: '"mock-r2-etag"' };
        }
        if (name === 'GetObjectCommand') {
          const body = s3Objects.get(`${cmd.input.Bucket}/${cmd.input.Key}`);
          if (!body) throw new Error('R2 object missing');
          return { Body: body };
        }
        if (name === 'DeleteObjectCommand') {
          s3Objects.delete(`${cmd.input.Bucket}/${cmd.input.Key}`);
          return {};
        }
        return {};
      }
    });

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      Subscription.deleteMany({}),
      MediaAsset.deleteMany({}),
      Article.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Export Author',
      email: 'export-a@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    await Subscription.create({
      userId: userA._id,
      plan: PLANS[PLAN_KEYS.GROWTH].id,
      status: 'active'
    });
    tokenA = createAuthToken(userA._id);

    userB = await User.create({
      name: 'Other User B',
      email: 'export-b@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenB = createAuthToken(userB._id);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Alpha Solar Editorial',
      domain: 'alphasolar.example',
      url: 'https://alphasolar.example',
      verificationToken: 'verify-export-123'
    });
  });

  function binaryParser(res, callback) {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => callback(null, Buffer.concat(chunks)));
  }

  async function requestExport(articleId, format, token = tokenA) {
    return request(app)
      .get(`/api/articles/${websiteA._id}/${articleId}/export?format=${format}`)
      .set('Authorization', `Bearer ${token}`)
      .buffer(true)
      .parse(binaryParser);
  }

  it('1. Exports a short text-only article cleanly across HTML, Markdown, DOCX, and PDF without consuming credits', async () => {
    const balBefore = await imageCreditService.getBalance(userA._id);

    const article = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Quick Technical SEO Checklist',
      slug: 'quick-technical-seo-checklist',
      primaryKeyword: 'technical seo checklist',
      articleType: ARTICLE_TYPES.STANDARD,
      status: ARTICLE_STATUSES.DRAFT,
      introduction: 'A concise checklist covering core crawlability fundamentals.',
      sections: [
        {
          heading: 'Verify XML Sitemaps',
          content: 'Ensure canonical URLs appear cleanly in your sitemap index.',
          order: 0
        }
      ],
      conclusion: 'Review crawl reports weekly.',
      metadata: {
        seoTitle: 'Quick Technical SEO Checklist (2026)',
        metaDescription: 'Fast checklist for crawlability and indexing hygiene.',
        slug: 'quick-technical-seo-checklist'
      }
    });

    const htmlRes = await requestExport(article._id, 'html');
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers['content-type'], /text\/html/i);
    assert.match(htmlRes.headers['content-disposition'], /quick-technical-seo-checklist\.html/);
    const html = htmlRes.body.toString('utf8');
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<h1>Quick Technical SEO Checklist<\/h1>/);
    assert.match(html, /Verify XML Sitemaps/);
    assert.match(html, /<meta name="description" content="Fast checklist for crawlability and indexing hygiene\."/);

    const mdRes = await requestExport(article._id, 'markdown');
    assert.equal(mdRes.status, 200);
    assert.match(mdRes.headers['content-type'], /text\/markdown/i);
    assert.match(mdRes.headers['content-disposition'], /quick-technical-seo-checklist\.md/);
    const md = mdRes.body.toString('utf8');
    assert.match(md, /^---/);
    assert.match(md, /# Quick Technical SEO Checklist/);
    assert.match(md, /## Verify XML Sitemaps/);

    const docxRes = await requestExport(article._id, 'docx');
    assert.equal(docxRes.status, 200);
    assert.match(
      docxRes.headers['content-type'],
      /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/
    );
    assert.match(docxRes.headers['content-disposition'], /quick-technical-seo-checklist\.docx/);
    const entries = readDocxZipEntries(docxRes.body);
    assert.ok(entries['word/document.xml']);
    const docXml = entries['word/document.xml'].toString('utf8');
    assert.match(docXml, /Quick Technical SEO Checklist/);
    assert.match(docXml, /Verify XML Sitemaps/);

    const pdfRes = await requestExport(article._id, 'pdf');
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers['content-type'], 'application/pdf');
    assert.match(pdfRes.body.subarray(0, 5).toString('latin1'), /^%PDF-/);
    const pdfPages = inspectPdfPages(pdfRes.body);
    assert.equal(pdfPages.length >= 1, true);
    assert.equal(pdfPages.every((p) => p.hasText), true);

    const balAfter = await imageCreditService.getBalance(userA._id);
    assert.equal(balAfter.totalRemaining, balBefore.totalRemaining);
  });

  it('2. Exports a long multi-heading article cleanly across all 4 formats without blank PDF pages', async () => {
    const sections = Array.from({ length: 8 }, (_, idx) => ({
      heading: `Architecture Pillar ${idx + 1}: Distributed Grid Controls`,
      content: `Section ${idx + 1} explains real-time telemetry across solar inverters and microgrid feeders.\n\n### Sub-pattern ${idx + 1}\n\nMaintain deterministic failover intervals under 50ms for critical loads.`,
      subsections: [
        {
          title: `Operational Guideline ${idx + 1}.1`,
          content: 'Audit breaker coordination curves quarterly and verify SCADA timestamps.'
        }
      ],
      order: idx
    }));

    const longArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Complete Guide to Industrial Microgrid Telemetry & Automation',
      slug: 'industrial-microgrid-telemetry-guide',
      primaryKeyword: 'industrial microgrid telemetry',
      secondaryKeywords: ['scada automation', 'grid stability'],
      articleType: ARTICLE_TYPES.STANDARD,
      status: ARTICLE_STATUSES.READY_FOR_REVIEW,
      introduction: 'Industrial facilities rely on deterministic telemetry pipelines.',
      sections,
      conclusion: 'Standardizing telemetry contracts accelerates plant reliability.',
      faqs: [
        {
          question: 'How often should telemetry thresholds be reviewed?',
          answer: 'Review alarm and droop thresholds every quarter.'
        }
      ],
      metadata: {
        seoTitle: 'Industrial Microgrid Telemetry Guide',
        metaDescription: 'Comprehensive field guide for industrial SCADA and telemetry.'
      }
    });

    const [htmlRes, mdRes, docxRes, pdfRes] = await Promise.all([
      requestExport(longArticle._id, 'html'),
      requestExport(longArticle._id, 'markdown'),
      requestExport(longArticle._id, 'docx'),
      requestExport(longArticle._id, 'pdf')
    ]);

    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.body.toString('utf8'), /Architecture Pillar 8: Distributed Grid Controls/);
    assert.match(htmlRes.body.toString('utf8'), /Operational Guideline 8\.1/);

    assert.equal(mdRes.status, 200);
    assert.match(mdRes.body.toString('utf8'), /## Architecture Pillar 8: Distributed Grid Controls/);
    assert.match(mdRes.body.toString('utf8'), /### Operational Guideline 8\.1/);

    assert.equal(docxRes.status, 200);
    const docxXml = readDocxZipEntries(docxRes.body)['word/document.xml'].toString('utf8');
    assert.match(docxXml, /Architecture Pillar 8: Distributed Grid Controls/);
    assert.match(docxXml, /Frequently Asked Questions/);

    assert.equal(pdfRes.status, 200);
    const pdfPages = inspectPdfPages(pdfRes.body);
    assert.equal(pdfPages.length >= 2, true);
    assert.equal(pdfPages.every((p) => p.hasText), true);
  });

  it('3. Embeds multiple R2 images with preserved aspect ratios in DOCX & PDF and accessible R2 URLs in HTML & Markdown', async () => {
    const heroPng = createSolidPngBuffer(320, 180, [16, 185, 129]); // 16:9 landscape
    const sectionPng = createSolidPngBuffer(160, 240, [30, 64, 175]); // 2:3 portrait

    const heroAsset = await mediaStorageService.uploadImageBuffer({
      userId: userA._id,
      websiteId: websiteA._id,
      buffer: heroPng,
      mimeType: 'image/png',
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE,
      altText: 'Microgrid topology hero graphic'
    });
    const sectionAsset = await mediaStorageService.uploadImageBuffer({
      userId: userA._id,
      websiteId: websiteA._id,
      buffer: sectionPng,
      mimeType: 'image/png',
      purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE,
      altText: 'Inverter cabinet vertical diagram'
    });

    const visualArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Visual Microgrid Architecture Blueprint',
      slug: 'visual-microgrid-blueprint',
      primaryKeyword: 'microgrid blueprint',
      articleType: ARTICLE_TYPES.VISUAL,
      status: ARTICLE_STATUSES.READY_FOR_REVIEW,
      featuredImage: {
        mediaAssetId: heroAsset._id,
        imageUrl: heroAsset.publicUrl,
        altText: 'Microgrid topology hero graphic'
      },
      introduction: 'Visual schematics clarify power flow across distributed nodes.',
      sections: [
        {
          heading: 'Substation Cabinet Sizing',
          content: 'Size enclosure ventilation to match peak inverter thermal load.',
          order: 0,
          mediaAssetId: sectionAsset._id,
          imageUrl: sectionAsset.publicUrl,
          imageAltText: 'Inverter cabinet vertical diagram'
        }
      ],
      conclusion: 'Verified imagery improves operator onboarding.'
    });

    const [htmlRes, mdRes, docxRes, pdfRes] = await Promise.all([
      requestExport(visualArticle._id, 'html'),
      requestExport(visualArticle._id, 'markdown'),
      requestExport(visualArticle._id, 'docx'),
      requestExport(visualArticle._id, 'pdf')
    ]);

    const html = htmlRes.body.toString('utf8');
    assert.match(html, new RegExp(heroAsset.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(html, new RegExp(sectionAsset.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(html, /object-fit:\s*contain/);
    assert.equal(html.includes('r2-super-secret'), false);

    const md = mdRes.body.toString('utf8');
    assert.match(md, new RegExp(`!\\[Microgrid topology hero graphic\\]\\(${heroAsset.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));
    assert.match(md, new RegExp(`!\\[Inverter cabinet vertical diagram\\]\\(${sectionAsset.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));

    const entries = readDocxZipEntries(docxRes.body);
    const mediaKeys = Object.keys(entries).filter((k) => k.startsWith('word/media/'));
    assert.equal(mediaKeys.length, 2, 'DOCX should embed both featured and section images');
    const docxXml = entries['word/document.xml'].toString('utf8');
    assert.match(docxXml, /<a:blip/);
    const extents = [...docxXml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => ({
      cx: Number(m[1]),
      cy: Number(m[2])
    }));
    assert.equal(extents.length, 2);
    assert.ok(extents[0].cx > extents[0].cy, 'Featured 16:9 image should stay landscape in DOCX');
    assert.ok(extents[1].cy > extents[1].cx, 'Section 2:3 image should stay portrait in DOCX');
    assert.equal(docxXml.includes('r2-super-secret'), false);

    const pdfPages = inspectPdfPages(pdfRes.body);
    assert.equal(pdfPages.some((p) => p.hasImage), true, 'PDF should embed raster images');
    assert.equal(pdfPages.every((p) => p.hasText || p.hasImage), true);
  });

  it('4. Preserves lists, links, blockquotes, and tables cleanly across HTML, Markdown, DOCX, and PDF', async () => {
    const richArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'CMS Publishing Formats Benchmark',
      slug: 'cms-publishing-formats-benchmark',
      primaryKeyword: 'cms export formats',
      introduction:
        'Read the [OpenAPI specification](https://spec.openapis.org/oas/latest.html) and note **bold** emphasis.',
      sections: [
        {
          heading: 'Format Comparison Table',
          content: [
            '| Format | Editable | Embedded Images |',
            '| --- | --- | --- |',
            '| HTML | Yes | URL Links |',
            '| DOCX | Yes | Binary Media |',
            '',
            '- Bullet item with [LINKORA docs](https://example.com/docs)',
            '- Second bullet item with `inline code`',
            '',
            '1. First numbered step',
            '2. Second numbered step',
            '',
            '> Structured exports ensure zero lock-in.'
          ].join('\n'),
          order: 0
        }
      ]
    });

    const [htmlRes, mdRes, docxRes, pdfRes] = await Promise.all([
      requestExport(richArticle._id, 'html'),
      requestExport(richArticle._id, 'markdown'),
      requestExport(richArticle._id, 'docx'),
      requestExport(richArticle._id, 'pdf')
    ]);

    const html = htmlRes.body.toString('utf8');
    assert.match(html, /<table>[\s\S]*<th>Format<\/th>[\s\S]*<td>DOCX<\/td>/);
    assert.match(html, /<ul>[\s\S]*<li>Bullet item/);
    assert.match(html, /<ol>[\s\S]*<li>First numbered step<\/li>/);
    assert.match(html, /href="https:\/\/spec\.openapis\.org\/oas\/latest\.html"/);
    assert.match(html, /<blockquote>/);

    const md = mdRes.body.toString('utf8');
    assert.match(md, /\| Format \| Editable \| Embedded Images \|/);
    assert.match(md, /\[OpenAPI specification\]\(https:\/\/spec\.openapis\.org\/oas\/latest\.html\)/);
    assert.match(md, /1\. First numbered step/);

    const docxXml = readDocxZipEntries(docxRes.body)['word/document.xml'].toString('utf8');
    assert.match(docxXml, /<w:tbl/);
    assert.match(docxXml, /<w:hyperlink/);
    assert.match(docxXml, /<w:numPr/);
    assert.match(docxXml, /Structured exports ensure zero lock-in\./);

    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.body.subarray(0, 5).toString('latin1'), /^%PDF-/);
  });

  it('5. Handles missing optional metadata gracefully and enforces auth, ownership, and format validation', async () => {
    const minimalArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Minimal Article Without Optional Metadata',
      slug: '',
      primaryKeyword: 'minimal export',
      introduction: 'Only basic body copy exists here.',
      sections: []
    });

    for (const fmt of ['html', 'markdown', 'docx', 'pdf']) {
      const res = await requestExport(minimalArticle._id, fmt);
      assert.equal(res.status, 200, `Expected ${fmt} export to succeed cleanly`);
      if (fmt === 'html' || fmt === 'markdown') {
        const text = res.body.toString('utf8');
        assert.equal(text.includes('undefined'), false);
        assert.equal(text.includes('null'), false);
      }
    }

    // Invalid format rejected cleanly
    const badFormat = await requestExport(minimalArticle._id, 'xml');
    assert.equal(badFormat.status, 400);
    assert.equal(JSON.parse(badFormat.body.toString('utf8')).code, 'INVALID_EXPORT_FORMAT');

    // Cross-user isolation
    const crossUser = await requestExport(minimalArticle._id, 'html', tokenB);
    assert.equal(crossUser.status, 404);

    // Unauthenticated rejected
    const unauth = await request(app)
      .get(`/api/articles/${websiteA._id}/${minimalArticle._id}/export?format=html`);
    assert.equal(unauth.status, 401);
  });
});
