import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'zlib';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import MediaAsset, { MEDIA_ASSET_PURPOSES } from '../models/MediaAsset.js';
import Article from '../models/Article.js';
import { PLANS, PLAN_KEYS } from '../config/plans.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { setS3ClientOverride, mediaStorageService } from '../services/mediaStorageService.js';
import { setOpenAIClientOverride } from '../services/openaiService.js';
import { imageCreditService } from '../services/imageCreditService.js';
import {
  buildFeaturedImagePrompt,
  buildSectionImagePrompt
} from '../services/content/articleImagePromptService.js';
import { generateArticlePdfBuffer } from '../services/content/articlePdfService.js';

function inspectPdfPages(pdfBuffer) {
  const latin1 = pdfBuffer.toString('latin1');
  const pageMatches = [...latin1.matchAll(/\/Type \/Page\b(?!s)([\s\S]*?)>>/g)];
  const pages = pageMatches.map((m, idx) => {
    const dict = m[1];
    const contentsMatch = dict.match(/\/Contents (\d+) 0 R/);
    if (!contentsMatch) {
      return { pageNumber: idx + 1, streamLength: 0, text: '', hasImage: false };
    }
    const objId = contentsMatch[1];
    const objRegex = new RegExp(`\\b${objId} 0 obj\\s*<<([\\s\\S]*?)>>\\s*stream\\r?\\n`);
    const headerMatch = objRegex.exec(latin1);
    if (!headerMatch) {
      return { pageNumber: idx + 1, streamLength: 0, text: '', hasImage: false };
    }
    const streamStart = headerMatch.index + headerMatch[0].length;
    const endIdx = latin1.indexOf('\nendstream', streamStart);
    const streamBuf = pdfBuffer.subarray(streamStart, endIdx);
    const isFlate = /\/FlateDecode/.test(headerMatch[1]);
    let decoded = streamBuf;
    if (isFlate) {
      try {
        decoded = zlib.inflateSync(streamBuf);
      } catch {
        decoded = streamBuf;
      }
    }
    const streamStr = decoded.toString('latin1');
    const hasText = /\bBT\b[\s\S]*?\bET\b/.test(streamStr);
    const hasImage = /\bDo\b/.test(streamStr);
    const hasRealContent = hasText && /[^\s]/.test(streamStr) && !/^[\s\S]*\bPage \d+ of \d+\b[\s\S]*$/.test('')
      ? streamStr
          .replace(/Page \d+ of \d+/g, '')
          .replace(/<[^>]+>/g, (hex) => hex)
          .length > 0
      : false;
    return {
      pageNumber: idx + 1,
      streamLength: streamStr.length,
      streamStr,
      hasText,
      hasImage,
      hasNonFooterDrawing: streamStr.length > 120 || hasImage
    };
  });
  return pages;
}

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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

describe('LINKORA — Article Preview, Uncropped R2 Images & PDF Export Integration', () => {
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
  let simulateGetObjectError = false;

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
      UserUsage.init(),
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
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  after(async () => {
    setOpenAIClientOverride(null);
    setS3ClientOverride(null);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;

    await mongoose.disconnect();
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
    process.env.MEDIA_STORAGE_BUCKET = 'linkora-test-media';
    process.env.MEDIA_STORAGE_ENDPOINT = 'https://mock-r2.cloudflarestorage.com';
    process.env.MEDIA_STORAGE_ACCESS_KEY_ID = 'mock-key';
    process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY = 'mock-secret';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-test.dev';

    s3Objects = new Map();
    simulateGetObjectError = false;
    setS3ClientOverride({
      send: async (cmd) => {
        const name = cmd?.constructor?.name || 'UnknownCommand';
        if (name === 'PutObjectCommand') {
          s3Objects.set(`${cmd.input.Bucket}/${cmd.input.Key}`, cmd.input.Body);
          return { ETag: '"mock-r2-etag"' };
        }
        if (name === 'GetObjectCommand') {
          if (simulateGetObjectError) {
            throw new Error('Simulated R2 GetObject outage');
          }
          const body = s3Objects.get(`${cmd.input.Bucket}/${cmd.input.Key}`);
          if (!body) throw new Error('Object not found in mock R2');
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
      UserUsage.deleteMany({}),
      MediaAsset.deleteMany({}),
      Article.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Preview Author',
      email: 'preview-author@example.com',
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
      name: 'Other User',
      email: 'other-preview@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenB = createAuthToken(userB._id);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Preview Blog',
      domain: 'preview-blog.example',
      url: 'https://preview-blog.example',
      verificationToken: 'verify-preview-123'
    });
  });

  it('exports text-only and multi-page visual articles (portrait, landscape, square R2 images) to valid PDFs at 0 image credits', async () => {
    const initialBal = await imageCreditService.getBalance(userA._id);

    // 1. Text-only article with markdown headings, lists, and blockquotes
    const textArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Text-Only Editorial Guide to Crawl Budget',
      slug: 'crawl-budget-guide',
      articleType: 'standard',
      status: 'generated',
      primaryKeyword: 'crawl budget',
      secondaryKeywords: ['robots.txt', 'xml sitemaps'],
      introduction: 'Understanding **crawl budget** keeps large websites healthy.\n\n> Quality indexing starts with clean architecture.',
      sections: [
        {
          heading: 'Core Optimization Checklist',
          content: '- Remove duplicate parameter URLs\n- Consolidate redirect chains\n\n1. Audit server logs\n2. Submit focused sitemaps',
          order: 0,
          subsections: [
            {
              title: 'Log File Signals',
              content: 'Monitor status code trends weekly.'
            }
          ]
        }
      ],
      conclusion: 'Review crawl efficiency after every release.',
      faqs: [
        { question: 'Does crawl budget matter for small sites?', answer: 'Mostly for sites with thousands of URLs.' }
      ],
      metadata: {
        seoTitle: 'Crawl Budget Guide',
        metaDescription: 'A clear architectural walkthrough on managing search crawler efficiency.'
      },
      wordCount: 420
    });

    const textPdfRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${textArticle._id}/pdf`)
      .set('Authorization', `Bearer ${tokenA}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    assert.equal(textPdfRes.status, 200);
    assert.match(textPdfRes.headers['content-type'], /application\/pdf/);
    assert.match(textPdfRes.headers['content-disposition'], /crawl-budget-guide\.pdf/);
    assert.equal(textPdfRes.body.subarray(0, 5).toString('utf8'), '%PDF-');

    // 2. Multi-page Visual article with Portrait (40x100), Landscape (160x50), and Square (80x80) R2 PNGs
    const portraitAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(40, 100, [16, 185, 129]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE,
      altText: 'Portrait aspect ratio featured banner'
    });
    const landscapeAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(160, 50, [59, 130, 246]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE,
      altText: 'Landscape diagram'
    });
    const squareAsset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(80, 80, [245, 158, 11]),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE,
      altText: 'Square matrix visual'
    });

    const longParagraph = Array.from({ length: 18 }, () =>
      'Technical search optimization requires consistent HTML semantics, fast rendering performance, clean canonical URLs, and well-structured internal linking hierarchies.'
    ).join(' ');

    const visualArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Visual Guide to Modern Technical SEO Architecture',
      slug: 'visual-technical-seo-guide',
      articleType: 'visual',
      status: 'ready_for_review',
      primaryKeyword: 'technical seo',
      featuredImage: {
        mediaAssetId: portraitAsset._id,
        imageUrl: portraitAsset.publicUrl,
        altText: 'Portrait featured illustration'
      },
      introduction: longParagraph,
      sections: [
        {
          heading: 'Section One: Landscape Data Flow',
          content: longParagraph,
          order: 0,
          mediaAssetId: landscapeAsset._id,
          imageUrl: landscapeAsset.publicUrl,
          imageAltText: 'Landscape data flow chart'
        },
        {
          heading: 'Section Two: Square Architecture Matrix',
          content: longParagraph,
          order: 1,
          mediaAssetId: squareAsset._id,
          imageUrl: squareAsset.publicUrl,
          imageAltText: 'Square matrix visual'
        },
        {
          heading: 'Section Three: Multi-Page Depth',
          content: longParagraph,
          order: 2
        }
      ],
      conclusion: 'Consistent visual documentation pairs cleanly with clean technical foundations.',
      faqs: [
        { question: 'Why export as PDF?', answer: 'PDF preserves complete article structure for offline editorial review.' }
      ],
      metadata: {
        metaDescription: 'Complete visual reference covering crawlability, internal linking, and page performance.'
      },
      wordCount: 950
    });

    const visualPdfRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${visualArticle._id}/pdf`)
      .set('Authorization', `Bearer ${tokenA}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    assert.equal(visualPdfRes.status, 200);
    assert.equal(visualPdfRes.body.subarray(0, 5).toString('utf8'), '%PDF-');
    const pdfText = visualPdfRes.body.toString('latin1');
    const pageMatches = pdfText.match(/\/Type \/Page\b/g) || [];
    assert.ok(pageMatches.length >= 2, `Expected multi-page PDF (>= 2 pages), got ${pageMatches.length}`);

    // Credit balance remains untouched after both PDF downloads
    const afterBal = await imageCreditService.getBalance(userA._id);
    assert.equal(afterBal.totalRemaining, initialBal.totalRemaining);
  });

  it('enforces authentication/ownership and returns clear error when R2 image load fails during PDF generation', async () => {
    const asset = await mediaStorageService.uploadImageBuffer({
      buffer: createSolidPngBuffer(60, 60),
      mimeType: 'image/png',
      userId: userA._id,
      websiteId: websiteA._id,
      purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE
    });

    const article = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Protected PDF Article',
      slug: 'protected-pdf',
      articleType: 'visual',
      primaryKeyword: 'pdf test',
      featuredImage: { mediaAssetId: asset._id, imageUrl: asset.publicUrl, altText: 'Banner' },
      sections: [{ heading: 'Overview', content: 'Test section content', order: 0 }]
    });

    const unauth = await request(app).get(`/api/articles/${websiteA._id}/${article._id}/pdf`);
    assert.equal(unauth.status, 401);

    const crossUser = await request(app)
      .get(`/api/articles/${websiteA._id}/${article._id}/pdf`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossUser.status, 404);

    simulateGetObjectError = true;
    const errRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${article._id}/pdf`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(errRes.status, 502);
    assert.equal(errRes.body.code, 'PDF_IMAGE_LOAD_FAILED');
  });

  it('prevents spurious blank PDF pages across short, single-image, multi-section-image, and long headings/lists articles', async () => {
    const imgFetcher = async ({ imageUrl }) => {
      if (String(imageUrl || '').includes('tall')) return createSolidPngBuffer(80, 140, [30, 64, 175]);
      return createSolidPngBuffer(140, 90, [15, 118, 110]);
    };

    // 1. Short text-only article -> strictly 1 page (previously produced 3 pages with 2 blanks)
    const shortPdf = await generateArticlePdfBuffer({
      article: {
        title: 'Short SEO Note',
        metadata: { metaDescription: 'Quick summary.' },
        introduction: 'A concise intro paragraph.',
        sections: [{ heading: 'Only Section', content: 'Short paragraph text.', subsections: [] }],
        conclusion: 'Brief conclusion.'
      },
      websiteDomain: 'preview-blog.example',
      userId: userA._id,
      customImageFetcher: imgFetcher
    });
    const shortPages = inspectPdfPages(shortPdf);
    assert.equal(shortPages.length, 1);
    assert.ok(shortPages[0].hasText && shortPages[0].hasNonFooterDrawing);

    // 2. Single featured-image article -> compact 1-2 pages, every page non-empty
    const featuredOnlyPdf = await generateArticlePdfBuffer({
      article: {
        title: 'Single Image Editorial Overview',
        featuredImage: {
          imageUrl: 'https://cdn.linkora-test.dev/hero-tall.png',
          altText: 'Hero diagram'
        },
        introduction: 'Focused introduction covering architecture and structured markup.',
        sections: [{ heading: 'Core Concepts', content: 'Concise section walkthrough.', subsections: [] }],
        conclusion: 'Wrap up cleanly.'
      },
      websiteDomain: 'preview-blog.example',
      userId: userA._id,
      customImageFetcher: imgFetcher
    });
    const featuredPages = inspectPdfPages(featuredOnlyPdf);
    assert.ok(featuredPages.length >= 1 && featuredPages.length <= 2, `Unexpected page count ${featuredPages.length}`);
    for (const p of featuredPages) {
      assert.ok(p.hasText, `Page ${p.pageNumber} missing text stream`);
      assert.ok(p.hasNonFooterDrawing || p.hasImage, `Page ${p.pageNumber} looks blank`);
    }

    // 3. Long multi-section visual article with 3 section images, long headings, lists, and blockquotes -> 0 blank pages
    const longVisualPdf = await generateArticlePdfBuffer({
      article: {
        title: 'Complete Guide to Residential Solar Energy Systems & Battery Architecture',
        metadata: {
          metaDescription: 'Comprehensive technical reference on solar efficiency, installation workflows, and home energy storage.'
        },
        introduction: Array.from({ length: 6 }, () =>
          'Modern rooftop photovoltaic installations combine high-efficiency monocrystalline cells with smart microinverters.'
        ).join(' '),
        featuredImage: {
          imageUrl: 'https://cdn.linkora-test.dev/solar-featured.png',
          altText: 'Residential rooftop solar'
        },
        sections: [
          {
            heading: 'Section 1: Financial and Environmental Benefits of Solar Energy for Modern Homeowners',
            order: 0,
            imageUrl: 'https://cdn.linkora-test.dev/solar-benefits.png',
            imageAltText: 'Energy bill reductions',
            content:
              'Homeowners reduce monthly utility expenses and stabilize energy predictability.\n\n- Lower peak grid reliance\n- Measurable carbon reduction\n\n> Long-term solar ROI improves rapidly with time-of-use utility billing.',
            subsections: [
              {
                title: '1.1 Annual Savings Drivers',
                content: 'Compare net-metering tariffs and seasonal roof irradiance profiles across billing cycles.'
              }
            ]
          },
          {
            heading: 'Section 2: Step-by-Step Roof Assessment, Racking, and Solar Panel Installation',
            order: 1,
            imageUrl: 'https://cdn.linkora-test.dev/solar-install-tall.png',
            imageAltText: 'Mounting roof rails and wiring',
            content: Array.from({ length: 6 }, () =>
              'Licensed crews inspect rafters, flash roof penetrations against moisture, torque racking rails, and wire conduit cleanly.'
            ).join(' ')
          },
          {
            heading: 'Section 3: Home Lithium Battery Backup and Evening Solar Energy Storage',
            order: 2,
            imageUrl: 'https://cdn.linkora-test.dev/solar-storage.png',
            imageAltText: 'Wall-mounted battery storage',
            content: Array.from({ length: 6 }, () =>
              'Integrated hybrid inverters route midday solar surplus into lithium iron phosphate battery banks for nighttime resilience.'
            ).join(' ')
          }
        ],
        conclusion: 'Pair thoughtful panel sizing with modular storage for multi-decade reliability.',
        faqs: [
          { question: 'How much maintenance is needed?', answer: 'Annual visual inspections and occasional panel rinsing.' }
        ]
      },
      websiteDomain: 'preview-blog.example',
      userId: userA._id,
      customImageFetcher: imgFetcher
    });

    const longVisualPages = inspectPdfPages(longVisualPdf);
    // Without footer auto-pagination inflation, this fits comfortably in <= 6 real pages (before fix it inflated 3x!)
    assert.ok(
      longVisualPages.length >= 2 && longVisualPages.length <= 6,
      `Expected compact 2-6 pages without blank pagination bloat, got ${longVisualPages.length}`
    );
    for (const p of longVisualPages) {
      assert.ok(p.hasText, `Page ${p.pageNumber} missing rendered text`);
      assert.ok(
        p.hasNonFooterDrawing || p.hasImage,
        `Page ${p.pageNumber} appears blank (streamLength=${p.streamLength})`
      );
    }
  });

  it('builds unique context-specific image prompts for each article section and persists distinct prompts via generate-images without breaking credit accounting', async () => {
    const solarArticleSpec = {
      title: 'Residential Solar Energy Guide',
      primaryKeyword: 'solar energy',
      introduction: 'Solar power gives homeowners predictable electricity generation and lower emissions.',
      sections: [
        {
          heading: 'Benefits of Solar Energy',
          order: 0,
          content: 'Lower utility bills, clean renewable daytime output, and long-term property value growth.',
          subsections: [{ title: 'Utility Bill Predictability', content: 'Reduce exposure to seasonal peak electricity tariffs.' }]
        },
        {
          heading: 'Solar Panel Installation',
          order: 1,
          content: 'Technicians measure roof pitch, bolt aluminum rails, connect microinverters, and test breaker panel tie-in.',
          subsections: [{ title: 'Racking & Weatherproofing', content: 'Use flashed lag bolts across roof rafters.' }]
        },
        {
          heading: 'Solar Energy Storage',
          order: 2,
          content: 'Lithium iron phosphate battery walls store daytime surplus power for outage backup and evening demand.',
          subsections: [{ title: 'Hybrid Inverter Switching', content: 'Instant failover keeps critical home circuits energized.' }]
        }
      ]
    };

    const usedArchetypes = new Set();
    const featuredPrompt = buildFeaturedImagePrompt({ article: solarArticleSpec });
    const prompt1 = buildSectionImagePrompt({
      article: solarArticleSpec,
      section: solarArticleSpec.sections[0],
      sectionIndex: 0,
      usedArchetypes
    });
    const prompt2 = buildSectionImagePrompt({
      article: solarArticleSpec,
      section: solarArticleSpec.sections[1],
      sectionIndex: 1,
      usedArchetypes
    });
    const prompt3 = buildSectionImagePrompt({
      article: solarArticleSpec,
      section: solarArticleSpec.sections[2],
      sectionIndex: 2,
      usedArchetypes
    });

    assert.equal(new Set([featuredPrompt, prompt1, prompt2, prompt3]).size, 4);
    assert.match(prompt1, /Benefits of Solar Energy/i);
    assert.match(prompt1, /utility bills|property value/i);
    assert.match(prompt2, /Solar Panel Installation/i);
    assert.match(prompt2, /roof pitch|aluminum rails|microinverters/i);
    assert.match(prompt3, /Solar Energy Storage/i);
    assert.match(prompt3, /battery walls|outage backup/i);

    // End-to-end controller verification with mocked OpenAI + mock R2 + real credit balance accounting
    const capturedOpenAiPrompts = [];
    const tinyPngB64 = createSolidPngBuffer(32, 32, [250, 204, 21]).toString('base64');
    setOpenAIClientOverride({
      images: {
        generate: async (params) => {
          capturedOpenAiPrompts.push(params.prompt);
          return {
            data: [{ b64_json: tinyPngB64 }],
            usage: { input_tokens: 180, output_tokens: 150, total_tokens: 330 }
          };
        }
      }
    });

    const articleDoc = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      slug: 'residential-solar-energy-guide',
      articleType: 'visual',
      status: 'generated',
      ...solarArticleSpec
    });

    const beforeBalance = await imageCreditService.getBalance(userA._id);
    const genRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleDoc._id}/generate-images`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        includeFeatured: true,
        sectionRequests: articleDoc.sections.map((sec) => ({ sectionId: String(sec._id) }))
      });

    assert.equal(genRes.status, 200);
    assert.equal(capturedOpenAiPrompts.length, 4);
    assert.equal(new Set(capturedOpenAiPrompts).size, 4);

    // Verify all 4 generated assets are unique prompts, stored in R2, and billed cleanly (1 credit per image = 4 credits)
    const afterBalance = await imageCreditService.getBalance(userA._id);
    assert.equal(afterBalance.totalRemaining, beforeBalance.totalRemaining - 4);

    const updated = genRes.body.article;
    const linkedAssetIds = [
      updated.featuredImage?.mediaAssetId,
      ...(updated.sections || []).map((s) => s.mediaAssetId)
    ].filter(Boolean);
    assert.equal(linkedAssetIds.length, 4);

    const savedAssets = await MediaAsset.find({ _id: { $in: linkedAssetIds } }).lean();
    assert.equal(savedAssets.length, 4);
    const savedPrompts = savedAssets.map((a) => a.aiMetadata?.prompt).filter(Boolean);
    assert.equal(savedPrompts.length, 4);
    assert.equal(new Set(savedPrompts).size, 4);
  });

  it('produces genuinely varied quality scores across 6 diverse article profiles and re-evaluates live edited drafts cleanly', async () => {
    const { validateArticleQuality } = await import('../services/content/articleQualityService.js');

    const richMetadata = (title, kw) => ({
      seoTitle: title.slice(0, 56),
      metaDescription: `Comprehensive editorial walkthrough on ${kw}, covering setup architecture, measurable workflows, and long-term maintenance practices.`,
      slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60),
      ogTitle: title.slice(0, 60),
      ogDescription: `Practical guide to ${kw} for modern teams.`
    });

    // 1. Very short article with no headings
    const shortNoHeadings = {
      title: 'Quick Tip',
      primaryKeyword: 'cloud backup',
      articleType: 'standard',
      introduction: 'Cloud backup protects files.',
      sections: [],
      conclusion: '',
      metadata: {}
    };

    // 2. Well-structured medium article (intro, headings, conclusion, lists)
    const mediumStructured = {
      title: 'Practical Guide to Automated Cloud Backup Workflows',
      primaryKeyword: 'cloud backup',
      articleType: 'standard',
      introduction:
        'Automated cloud backup keeps business records safe from hardware failure and accidental deletion. Implementing scheduled snapshots ensures reliable recovery when outages strike.',
      sections: [
        {
          heading: 'Core Benefits of Automated Cloud Backup',
          content:
            'Scheduled off-site replication eliminates manual copying mistakes.\n\n- Daily incremental snapshots lower bandwidth cost\n- Immutable storage defends against ransomware\n\nSeparate backups geographically from primary production servers so a single regional failure never wipes both copies.'
        },
        {
          heading: 'Selecting Backup Retention Tiers',
          content:
            'Balance compliance rules against monthly cold-storage pricing. Keep thirty days of hourly restore points for active databases and archive monthly snapshots for long-term audits.'
        },
        {
          heading: 'Testing Recovery Procedures Regularly',
          content:
            'Unverified backups often fail during real emergencies. Schedule quarterly restoration drills in a staging namespace so engineering teams measure exact recovery time.'
        }
      ],
      conclusion:
        'Effective cloud backup pairs daily automation with encrypted off-site retention and routine restore drills so recovery remains predictable.',
      faqs: [{ question: 'How often should cloud backup run?', answer: 'Hourly for databases and daily for static files.' }],
      metadata: richMetadata('Automated Cloud Backup Workflow Guide (2026)', 'cloud backup')
    };

    // 3. Repeated paragraphs + keyword stuffing
    const repeatedParagraph =
      'Automated cloud backup systems require careful planning across encrypted cloud backup vaults and redundant cloud backup regions to keep data recoverable.';
    const stuffedAndRepeated = {
      title: 'Cloud Backup Cloud Backup Strategy Overview Guide',
      primaryKeyword: 'cloud backup',
      articleType: 'standard',
      introduction: `${repeatedParagraph} Use cloud backup daily for cloud backup resilience.`,
      sections: [
        {
          heading: 'Cloud Backup Advantages',
          content: `${repeatedParagraph}\n\n${repeatedParagraph}\n\nUse cloud backup everywhere for cloud backup safety and cloud backup peace of mind.`
        },
        {
          heading: 'Cloud Backup Advantages',
          content: `${repeatedParagraph}\n\nAlways choose cloud backup tools that verify cloud backup archives automatically.`
        }
      ],
      conclusion: 'Cloud backup completes the cloud backup plan.',
      metadata: richMetadata('Cloud Backup Setup & Cloud Backup Strategy Guide', 'cloud backup')
    };

    // 4. Substantial well-organized article WITH conclusion vs identical copy MISSING conclusion
    const makeSubstantial = (includeConclusion = true) => ({
      title: 'Enterprise Cloud Backup Architecture: Resilient Recovery Playbook',
      primaryKeyword: 'cloud backup',
      articleType: 'standard',
      introduction:
        'Designing resilient cloud backup infrastructure requires clear recovery targets, immutable off-site storage, and predictable audit automation. This engineering playbook outlines how technical teams structure multi-tier backups cleanly across production databases and object stores.',
      sections: [
        {
          heading: 'Defining Recovery Time and Point Objectives for Cloud Backup',
          content:
            'Every durable cloud backup design starts by measuring acceptable downtime alongside maximum tolerated data loss across customer services.\n\nProduction transactional stores frequently target fifteen-minute recovery points, whereas internal analytics warehouses function safely on six-hour snapshot cadences.\n\n- Document tier-zero database criticality metrics before provisioning storage\n- Separate operational availability budgets from archival compliance obligations',
          subsections: [
            {
              title: 'Aligning Snapshot Schedules to Workload Writes',
              content:
                'High-churn relational databases benefit from continuous write-ahead log shipping combined with nightly full snapshots. Static asset buckets rely on event-driven cross-region object replication.'
            }
          ]
        },
        {
          heading: 'Immutable Storage Vaults and Zero-Trust Key Isolation',
          content:
            'Ransomware incidents commonly target backup management consoles right after compromising primary credentials. Locking snapshot buckets with write-once-read-many policies prevents premature deletion even from administrative sessions.\n\nEncrypt backup artifacts using isolated customer-managed keys stored outside the source compute environment. Automated key rotation schedules limit exposure windows while preserving decryptability for older archives.',
          subsections: [
            {
              title: 'Cross-Account Replication Guardrails',
              content:
                'Isolate destination replication accounts under separate billing and identity policies so compromised staging or production roles cannot alter vault retention timers.'
            }
          ]
        },
        {
          heading: 'Cost Governance Across Hot, Cool, and Glacier Tiers',
          content:
            'Unchecked retention growth inflates cloud storage invoices unnecessarily. Apply lifecycle rules that graduate snapshots from instant-restore hot storage into warm access after thirty days and deep cold vaults after ninety days.\n\n1. Audit orphaned snapshots left by decommissioned ephemeral clusters\n2. Enable block-level deduplication and Zstandard compression before transfer\n3. Tag backup buckets cleanly by service owner and environment'
        },
        {
          heading: 'Automated Restore Testing and Integrity Verification',
          content:
            'Snapshots only prove their worth after successful end-to-end restoration under realistic load. Ephemeral staging environments should replay sanitized database dumps weekly while validating row checksums, foreign key constraints, and startup migrations.\n\n> An untested backup is merely an optimistic assumption until an actual restore drill proves exact recovery timing.'
        }
      ],
      conclusion: includeConclusion
        ? 'Reliable enterprise cloud backup combines explicit recovery objectives, immutable cross-account storage vaults, disciplined tiering lifecycle rules, and automated weekly restore verification so engineering teams recover calmly under pressure.'
        : '',
      faqs: [
        {
          question: 'How does the 3-2-1 rule apply to cloud backup?',
          answer: 'Maintain three copies across two distinct storage classes, with at least one immutable off-region vault isolated from production IAM roles.'
        },
        {
          question: 'How often should backup restores be tested?',
          answer: 'Run automated staging restores weekly for tier-zero transactional databases and monthly for secondary services.'
        }
      ],
      metadata: richMetadata('Enterprise Cloud Backup Architecture Playbook', 'cloud backup')
    });

    const missingConclusionArticle = makeSubstantial(false);
    const substantialCompleteArticle = makeSubstantial(true);

    // 5. Poor paragraph structure (huge unbroken paragraphs + long run-on sentences + zero lists)
    const runOnClause = Array.from({ length: 42 }, () => 'operational database backup validation pipelines').join(' ');
    const hugeParagraph = Array.from({ length: 185 }, () => 'backup').join(' ');
    const poorParagraphStructure = {
      title: 'Cloud Backup Engineering Operations Review',
      primaryKeyword: 'cloud backup',
      articleType: 'standard',
      introduction: `Teams monitor cloud backup schedules because ${runOnClause}.`,
      sections: [
        {
          heading: 'Single Unformatted Operations Section',
          content: `${hugeParagraph} furthermore cloud backup workflows rely on ${runOnClause} while teams review storage logs carefully.`
        },
        {
          heading: 'Secondary Unsplit Paragraph Section',
          content: `${hugeParagraph} additionally recovery checks must validate snapshots.`
        }
      ],
      conclusion: 'Maintain disciplined monitoring across all backup schedules.',
      metadata: richMetadata('Cloud Backup Operations Review and Audit Notes', 'cloud backup')
    };

    const [rShort, rMedium, rStuffed, rNoConc, rPoorPara, rSubstantial] = await Promise.all([
      validateArticleQuality({ article: shortNoHeadings, userId: userA._id, websiteId: websiteA._id }),
      validateArticleQuality({ article: mediumStructured, userId: userA._id, websiteId: websiteA._id }),
      validateArticleQuality({ article: stuffedAndRepeated, userId: userA._id, websiteId: websiteA._id }),
      validateArticleQuality({ article: missingConclusionArticle, userId: userA._id, websiteId: websiteA._id }),
      validateArticleQuality({ article: poorParagraphStructure, userId: userA._id, websiteId: websiteA._id }),
      validateArticleQuality({ article: substantialCompleteArticle, userId: userA._id, websiteId: websiteA._id })
    ]);

    console.log('QUALITY_SCORES_BY_SAMPLE:', {
      shortNoHeadings: rShort.overallScore,
      mediumStructured: rMedium.overallScore,
      stuffedAndRepeated: rStuffed.overallScore,
      missingConclusionArticle: rNoConc.overallScore,
      poorParagraphStructure: rPoorPara.overallScore,
      substantialCompleteArticle: rSubstantial.overallScore
    });

    // Verify genuine differentiation — never frozen on 88%
    assert.ok(rShort.overallScore < 40, `Expected short article < 40, got ${rShort.overallScore}`);
    assert.ok(
      rSubstantial.overallScore >= 85 && rSubstantial.overallScore > rMedium.overallScore,
      `Expected substantial (${rSubstantial.overallScore}) >= 85 and > medium (${rMedium.overallScore})`
    );
    assert.ok(
      rNoConc.overallScore < rSubstantial.overallScore,
      `Expected missing conclusion (${rNoConc.overallScore}) < complete (${rSubstantial.overallScore})`
    );
    assert.ok(
      rStuffed.overallScore < rMedium.overallScore,
      `Expected stuffed/repeated (${rStuffed.overallScore}) < medium (${rMedium.overallScore})`
    );
    assert.ok(
      rPoorPara.overallScore < rMedium.overallScore,
      `Expected poor paragraph structure (${rPoorPara.overallScore}) < medium (${rMedium.overallScore})`
    );

    const noConcMap = Object.fromEntries(rNoConc.checks.map((c) => [c.key, c]));
    assert.equal(noConcMap.conclusion_quality.status, 'fail');
    assert.ok(rNoConc.warnings.some((w) => /Conclusion is missing/i.test(w)));

    const stuffedMap = Object.fromEntries(rStuffed.checks.map((c) => [c.key, c]));
    assert.equal(stuffedMap.repetition_duplication.status, 'fail');
    assert.equal(stuffedMap.keyword_usage_density.status, 'fail');
    assert.ok(rStuffed.warnings.some((w) => /Keyword stuffing/i.test(w)));
    assert.ok(rStuffed.warnings.some((w) => /duplication|duplicated/i.test(w)));

    const poorParaMap = Object.fromEntries(rPoorPara.checks.map((c) => [c.key, c]));
    assert.equal(poorParaMap.paragraph_length.status, 'fail');
    assert.equal(poorParaMap.readability.status, 'fail');

    // End-to-end API /validate with live draftSnapshot recalculates score on edited article content
    const savedDoc = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      slug: 'enterprise-cloud-backup-test',
      status: 'draft',
      ...shortNoHeadings
    });

    const firstVal = await request(app)
      .post(`/api/articles/${websiteA._id}/${savedDoc._id}/validate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ draftSnapshot: shortNoHeadings });
    assert.equal(firstVal.status, 200);
    const firstScore = firstVal.body.qualityReport.overallScore;

    const editedVal = await request(app)
      .post(`/api/articles/${websiteA._id}/${savedDoc._id}/validate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ draftSnapshot: substantialCompleteArticle });
    assert.equal(editedVal.status, 200);
    assert.equal(editedVal.body.validatedUnsavedDraft, true);
    const updatedScore = editedVal.body.qualityReport.overallScore;
    assert.ok(
      updatedScore > firstScore + 30,
      `Expected live edit recheck to raise score substantially (${firstScore} -> ${updatedScore})`
    );
  });
});
