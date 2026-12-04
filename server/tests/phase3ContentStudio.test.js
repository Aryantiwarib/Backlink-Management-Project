import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Subscription from '../models/Subscription.js';
import UserUsage from '../models/UserUsage.js';
import KeywordResearch from '../models/KeywordResearch.js';
import TopicCluster from '../models/TopicCluster.js';
import MediaAsset from '../models/MediaAsset.js';
import ImageCreditTransaction from '../models/ImageCreditTransaction.js';
import Article from '../models/Article.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { PLANS, PLAN_KEYS, getIncludedMonthlyImageCredits } from '../config/plans.js';
import { imageCreditService } from '../services/imageCreditService.js';
import { setS3ClientOverride } from '../services/mediaStorageService.js';
import { setOpenAIClientOverride } from '../services/openaiService.js';
import { validateArticleQuality } from '../services/content/articleQualityService.js';

function buildSampleStructuredArticleJson({
  title = 'Technical SEO Audit Checklist for SaaS Growth',
  primaryKeyword = 'technical seo audit',
  secondaryKeywords = ['crawl budget', 'core web vitals']
} = {}) {
  return JSON.stringify({
    title,
    introduction: `A comprehensive ${primaryKeyword} ensures search engines can crawl, index, and understand every strategic landing page across your SaaS site while keeping ${secondaryKeywords[0]} efficient.`,
    sections: [
      {
        heading: `Why ${primaryKeyword} Matters for Indexation`,
        content: `Running a regular ${primaryKeyword} uncovers broken redirects, duplicate canonical tags, and slow templates before organic visibility drops. Teams should monitor ${secondaryKeywords.join(' and ')} each quarter.`,
        subsections: [
          {
            title: 'Crawl Budget Priorities',
            content: `Focus crawler attention on high-intent pages by removing faceted parameter URLs and maintaining clean ${secondaryKeywords[0]} rules.`
          }
        ]
      },
      {
        heading: 'Core Web Vitals and Page Speed Checks',
        content: `Improving ${secondaryKeywords[1] || 'page performance'} reduces bounce rates and helps search bots render critical JavaScript views quickly during a ${primaryKeyword}.`,
        subsections: []
      },
      {
        heading: 'Structured Data and Internal Linking',
        content: `Map contextual internal links from high-authority guides to commercial pages to reinforce topical relevance after completing your ${primaryKeyword}.`,
        subsections: []
      }
    ],
    conclusion: `Make your ${primaryKeyword} a recurring engineering and content habit so new pages launch with clean technical foundations and strong metadata.`,
    faqs: [
      {
        question: `How often should we run a ${primaryKeyword}?`,
        answer: `Run a lightweight check monthly and a full ${primaryKeyword} every quarter or before major migrations.`
      },
      {
        question: 'Does technical SEO guarantee top rankings?',
        answer: 'No, technical health enables clean crawling and indexing, while rankings also depend on relevance, authority, and competition.'
      }
    ],
    metadata: {
      seoTitle: 'Technical SEO Audit Checklist for SaaS Teams',
      metaDescription:
        'Follow our step-by-step technical SEO audit workflow covering crawl budget, Core Web Vitals, schema markup, and internal linking best practices.',
      slug: 'technical-seo-audit-checklist',
      ogTitle: 'Technical SEO Audit Checklist for SaaS Teams',
      ogDescription:
        'Step-by-step technical SEO audit framework covering indexation, page speed, structured data, and internal linking.',
      suggestedHeadings: [
        'Crawlability & Indexation Review',
        'Core Web Vitals Diagnostics',
        'Internal Linking Architecture'
      ],
      featuredImageAltText: 'Illustration of a technical SEO audit workflow dashboard'
    }
  });
}

describe('LINKORA — Phase 3: AI Content Studio (Mocked OpenAI + S3/R2 + MongoMemoryServer)', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let savedEnv = {};

  let userA;
  let tokenA;
  let websiteA;

  let userB;
  let tokenB;
  let websiteB;

  let s3Objects = new Map();
  let chatMockMode = 'article'; // 'article' | 'metadata' | 'fail' | 'malformed'
  let imageMockOutcomes = []; // array of 'ok' | 'fail'; defaults to 'ok'

  function installMocks() {
    s3Objects = new Map();

    setS3ClientOverride({
      send: async (cmd) => {
        const name = cmd?.constructor?.name || 'UnknownCommand';
        if (name === 'PutObjectCommand') {
          s3Objects.set(`${cmd.input.Bucket}/${cmd.input.Key}`, {
            body: cmd.input.Body,
            contentType: cmd.input.ContentType
          });
          return { ETag: '"mock-r2-etag"' };
        }
        if (name === 'DeleteObjectCommand') {
          s3Objects.delete(`${cmd.input.Bucket}/${cmd.input.Key}`);
          return {};
        }
        return {};
      }
    });

    setOpenAIClientOverride({
      chat: {
        completions: {
          create: async (params) => {
            if (chatMockMode === 'fail') {
              const err = new Error('Simulated OpenAI chat completion outage');
              err.status = 502;
              throw err;
            }
            if (chatMockMode === 'malformed') {
              return {
                model: params.model,
                choices: [{ message: { content: 'NOT VALID JSON {{ broken' } }]
              };
            }
            const userMsg = JSON.parse(params.messages[1].content);
            if (chatMockMode === 'metadata' || userMsg.articleTitle !== undefined) {
              return {
                model: params.model,
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        seoTitle: `Updated SEO Title: ${userMsg.primaryKeyword || 'Guide'}`,
                        metaDescription:
                          'Optimized meta description generated by AI with clear actionable value for readers searching this primary topic keyword.',
                        slug: 'updated-seo-metadata-slug',
                        primaryKeyword: userMsg.primaryKeyword || 'technical seo audit',
                        secondaryKeywords: ['schema markup', 'canonical tags'],
                        suggestedHeadings: ['Updated Overview', 'Action Steps', 'Common Pitfalls'],
                        ogTitle: 'Updated Open Graph Title for Social Sharing',
                        ogDescription:
                          'Updated Open Graph description explaining the core takeaways of the article.',
                        featuredImageAltText: 'Updated editorial diagram alt text for featured banner'
                      })
                    }
                  }
                ]
              };
            }

            return {
              model: params.model,
              choices: [
                {
                  message: {
                    content: buildSampleStructuredArticleJson({
                      title: userMsg.titleOrTopic || 'Technical SEO Audit Checklist',
                      primaryKeyword: userMsg.primaryKeyword || 'technical seo audit',
                      secondaryKeywords: userMsg.secondaryKeywords?.length
                        ? userMsg.secondaryKeywords
                        : ['crawl budget', 'core web vitals']
                    })
                  }
                }
              ]
            };
          }
        }
      },
      images: {
        generate: async () => {
          const next = imageMockOutcomes.length > 0 ? imageMockOutcomes.shift() : 'ok';
          if (next === 'fail') {
            const err = new Error('Simulated OpenAI image generation rejection');
            err.status = 500;
            throw err;
          }
          // Minimal valid 1x1 PNG base64
          const pngBase64 =
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
          return {
            data: [{ b64_json: pngBase64 }]
          };
        }
      }
    });
  }

  function restoreEnv() {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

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
      KeywordResearch.init(),
      TopicCluster.init(),
      MediaAsset.init(),
      ImageCreditTransaction.init(),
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
    setS3ClientOverride(null);
    setOpenAIClientOverride(null);
    restoreEnv();

    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;

    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    savedEnv = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      OPENAI_MODEL: process.env.OPENAI_MODEL,
      OPENAI_IMAGE_MODEL: process.env.OPENAI_IMAGE_MODEL,
      MEDIA_STORAGE_PROVIDER: process.env.MEDIA_STORAGE_PROVIDER,
      MEDIA_STORAGE_BUCKET: process.env.MEDIA_STORAGE_BUCKET,
      MEDIA_STORAGE_ENDPOINT: process.env.MEDIA_STORAGE_ENDPOINT,
      MEDIA_STORAGE_ACCESS_KEY_ID: process.env.MEDIA_STORAGE_ACCESS_KEY_ID,
      MEDIA_STORAGE_SECRET_ACCESS_KEY: process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY,
      MEDIA_PUBLIC_BASE_URL: process.env.MEDIA_PUBLIC_BASE_URL
    };

    process.env.OPENAI_API_KEY = 'sk-test-phase3-key';
    process.env.OPENAI_MODEL = 'gpt-4o-mini';
    process.env.OPENAI_IMAGE_MODEL = 'gpt-image-2';
    process.env.MEDIA_STORAGE_PROVIDER = 'r2';
    process.env.MEDIA_STORAGE_BUCKET = 'linkora-test-media';
    process.env.MEDIA_STORAGE_ENDPOINT = 'https://mock-r2.cloudflarestorage.com';
    process.env.MEDIA_STORAGE_ACCESS_KEY_ID = 'mock-key-id';
    process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY = 'mock-secret';
    process.env.MEDIA_PUBLIC_BASE_URL = 'https://cdn.linkora-test.dev';

    chatMockMode = 'article';
    imageMockOutcomes = [];
    installMocks();

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      Subscription.deleteMany({}),
      UserUsage.deleteMany({}),
      KeywordResearch.deleteMany({}),
      TopicCluster.deleteMany({}),
      MediaAsset.deleteMany({}),
      ImageCreditTransaction.deleteMany({}),
      Article.deleteMany({})
    ]);

    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    userA = await User.create({
      name: 'User A',
      email: 'phase3-usera@example.com',
      passwordHash: 'hash',
      subscriptionTier: PLANS[PLAN_KEYS.GROWTH].id
    });
    await Subscription.create({
      userId: userA._id,
      planId: PLANS[PLAN_KEYS.GROWTH].id,
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd
    });

    userB = await User.create({
      name: 'User B',
      email: 'phase3-userb@example.com',
      passwordHash: 'hash',
      subscriptionTier: PLANS[PLAN_KEYS.STARTER].id
    });
    await Subscription.create({
      userId: userB._id,
      planId: PLANS[PLAN_KEYS.STARTER].id,
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd
    });

    tokenA = createAuthToken(userA._id);
    tokenB = createAuthToken(userB._id);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Alpha SaaS',
      domain: 'alpha-saas.example',
      url: 'https://alpha-saas.example',
      verificationToken: 'verify-alpha-123'
    });
    websiteB = await Website.create({
      userId: userB._id,
      name: 'Beta Store',
      domain: 'beta-store.example',
      url: 'https://beta-store.example',
      verificationToken: 'verify-beta-456'
    });
  });

  it('requires authentication and enforces website ownership', async () => {
    const unauth = await request(app).get(`/api/articles/${websiteA._id}`);
    assert.equal(unauth.status, 401);

    const crossUser = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        title: 'Unauthorized Attempt',
        primaryKeyword: 'seo audit',
        articleType: 'standard'
      });
    assert.equal(crossUser.status, 404);
    assert.equal(crossUser.body.code, 'WEBSITE_NOT_FOUND');
  });

  it('generates Standard and Visual articles without consuming image credits and blocks invalid inputs', async () => {
    const initialBal = await imageCreditService.getBalance(userA._id);
    assert.equal(initialBal.totalRemaining, getIncludedMonthlyImageCredits(PLANS[PLAN_KEYS.GROWTH].id));

    // Invalid input
    const badRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ title: 'Missing PK', articleType: 'standard' });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.body.code, 'INVALID_PRIMARY_KEYWORD');

    // Standard article generation
    const stdRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Technical SEO Audit Checklist for SaaS',
        primaryKeyword: 'technical seo audit',
        secondaryKeywords: ['crawl budget', 'core web vitals'],
        tone: 'technical',
        targetWordCount: 1500,
        articleType: 'standard',
        idempotencyKey: 'gen-std-1'
      });

    assert.equal(stdRes.status, 201);
    assert.equal(stdRes.body.article.articleType, 'standard');
    assert.equal(stdRes.body.article.status, 'generated');
    assert.equal(stdRes.body.article.generationStatus, 'completed');
    assert.ok(stdRes.body.article.sections.length >= 3);
    assert.ok(stdRes.body.article.wordCount > 50);
    assert.ok(stdRes.body.article.qualityReport);

    // Duplicate generation request with same idempotencyKey returns deduplicated without creating second record
    const dupRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Technical SEO Audit Checklist for SaaS',
        primaryKeyword: 'technical seo audit',
        articleType: 'standard',
        idempotencyKey: 'gen-std-1'
      });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.body.deduplicated, true);
    assert.equal(String(dupRes.body.article._id), String(stdRes.body.article._id));
    assert.equal(await Article.countDocuments({ userId: userA._id }), 1);

    // Visual article generation (still 0 credits until user selects & generates images)
    const visRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Visual Guide to Core Web Vitals',
        primaryKeyword: 'core web vitals optimization',
        articleType: 'visual',
        idempotencyKey: 'gen-vis-1'
      });
    assert.equal(visRes.status, 201);
    assert.equal(visRes.body.article.articleType, 'visual');

    // Credit balance remains untouched after both text generations
    const afterBal = await imageCreditService.getBalance(userA._id);
    assert.equal(afterBal.totalRemaining, initialBal.totalRemaining);
  });

  it('generates articles from Phase 2 KeywordResearch and TopicCluster sources cleanly', async () => {
    const research = await KeywordResearch.create({
      userId: userA._id,
      websiteId: websiteA._id,
      cacheKey: 'phase3-test-cache-technical-seo',
      seedKeywords: ['technical seo audit'],
      locationCode: 2840,
      locationName: 'United States',
      languageCode: 'en',
      keywordResults: [
        {
          keyword: 'technical seo audit',
          normalizedKeyword: 'technical seo audit',
          searchVolume: 4800,
          keywordDifficulty: 42,
          cpc: 3.4,
          competitionLevel: 'MEDIUM',
          searchIntent: 'informational'
        }
      ],
      selectedKeywords: [
        {
          keyword: 'technical seo audit',
          normalizedKeyword: 'technical seo audit'
        }
      ]
    });

    const cluster = await TopicCluster.create({
      userId: userA._id,
      websiteId: websiteA._id,
      name: 'Technical SEO Architecture',
      normalizedName: 'technical seo architecture',
      primaryKeyword: 'technical seo audit',
      normalizedPrimaryKeyword: 'technical seo audit',
      pillarTopic: {
        title: 'Complete Technical SEO Audit Framework',
        targetKeyword: 'technical seo audit',
        searchIntent: 'informational'
      },
      supportingTopics: [
        {
          title: 'Crawl Budget Optimization Guide',
          targetKeyword: 'crawl budget optimization',
          searchIntent: 'informational',
          brief: 'Explain log analysis and parameter blocking'
        }
      ]
    });

    const res = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Crawl Budget Optimization Guide',
        primaryKeyword: 'technical seo audit',
        secondaryKeywords: ['crawl budget optimization'],
        contentSource: 'supporting_topic',
        sourceKeywordResearchId: String(research._id),
        sourceTopicClusterId: String(cluster._id),
        sourceSupportingTopicId: String(cluster.supportingTopics[0]._id),
        articleType: 'standard'
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.article.contentSource, 'supporting_topic');
    assert.equal(
      res.body.article.qualityReport?.measuredKeywordData?.searchVolume,
      4800,
      'Must attach real Phase 2 measured metrics when saved'
    );
    assert.equal(res.body.article.qualityReport?.measuredKeywordData?.keywordDifficulty, 42);
  });

  it('handles OpenAI failures and malformed AI responses gracefully and supports safe retry without duplicates', async () => {
    chatMockMode = 'malformed';
    const malRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Broken JSON Test',
        primaryKeyword: 'schema markup',
        articleType: 'standard',
        idempotencyKey: 'retry-key-1'
      });
    assert.equal(malRes.status, 502);
    assert.equal(malRes.body.code, 'AI_ARTICLE_INVALID_RESPONSE');
    assert.ok(malRes.body.articleId);

    const failedDoc = await Article.findById(malRes.body.articleId).lean();
    assert.equal(failedDoc.generationStatus, 'failed');

    // Retry with same idempotencyKey + retryFailed: true updates existing doc cleanly
    chatMockMode = 'article';
    const retryRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Recovered Schema Markup Guide',
        primaryKeyword: 'schema markup',
        articleType: 'standard',
        idempotencyKey: 'retry-key-1',
        retryFailed: true
      });
    assert.equal(retryRes.status, 201);
    assert.equal(String(retryRes.body.article._id), String(failedDoc._id));
    assert.equal(retryRes.body.article.generationStatus, 'completed');
    assert.equal(await Article.countDocuments({ userId: userA._id }), 1);

    // Network outage failure does not create multiple broken records
    chatMockMode = 'fail';
    const failRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Outage Test Article',
        primaryKeyword: 'link velocity',
        articleType: 'standard',
        idempotencyKey: 'outage-key-1'
      });
    assert.equal(failRes.status, 502);
    assert.equal(failRes.body.code, 'AI_ARTICLE_GENERATION_FAILED');
  });

  it('supports Content Studio listing, searching, filtering, full editor CRUD, metadata regen (0 credits), preview, and deletion', async () => {
    const gen1 = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Enterprise Link Building Strategy',
        primaryKeyword: 'enterprise link building',
        articleType: 'standard'
      });
    const gen2 = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Visual Infographic SEO Playbook',
        primaryKeyword: 'infographic seo',
        articleType: 'visual'
      });
    const art1 = gen1.body.article;

    // Filter + search
    const searchRes = await request(app)
      .get(`/api/articles/${websiteA._id}?articleType=visual&search=Infographic`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.articles.length, 1);
    assert.equal(String(searchRes.body.articles[0]._id), String(gen2.body.article._id));

    // Editor: add section, reorder sections, remove section, update title & status
    const reordered = [
      art1.sections[1],
      { heading: 'Added Custom Editorial Section', content: 'Detailed implementation steps for enterprise outreach.', subsections: [] },
      art1.sections[0]
    ];
    const patchRes = await request(app)
      .patch(`/api/articles/${websiteA._id}/${art1._id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Updated Enterprise Link Building Strategy',
        status: 'ready_for_review',
        sections: reordered,
        conclusion: 'Updated editorial conclusion for the strategy guide.'
      });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.article.title, 'Updated Enterprise Link Building Strategy');
    assert.equal(patchRes.body.article.status, 'ready_for_review');
    assert.equal(patchRes.body.article.sections[1].heading, 'Added Custom Editorial Section');
    assert.equal(patchRes.body.article.sections[1].order, 1);

    // Block published status in Phase 3
    const pubRes = await request(app)
      .patch(`/api/articles/${websiteA._id}/${art1._id}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'published' });
    assert.equal(pubRes.status, 400);
    assert.equal(pubRes.body.code, 'PUBLISHING_NOT_ENABLED');

    // Cross-user cannot read or edit User A's article
    const crossGet = await request(app)
      .get(`/api/articles/${websiteA._id}/${art1._id}`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossGet.status, 404);

    // Metadata regeneration costs 0 image credits
    const balBeforeMeta = await imageCreditService.getBalance(userA._id);
    chatMockMode = 'metadata';
    const metaRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${art1._id}/generate-metadata`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.body.metadata.slug, 'updated-seo-metadata-slug');
    const balAfterMeta = await imageCreditService.getBalance(userA._id);
    assert.equal(balAfterMeta.totalRemaining, balBeforeMeta.totalRemaining);

    // Preview returns clean structured preview
    const previewRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${art1._id}/preview`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(previewRes.status, 200);
    assert.ok(previewRes.body.preview.readingTimeMinutes >= 1);
    assert.equal(previewRes.body.preview.sections.length, 3);

    // Delete article
    const delRes = await request(app)
      .delete(`/api/articles/${websiteA._id}/${art1._id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.deleted, true);
    assert.equal(await Article.findById(art1._id), null);
  });

  it('enforces Visual-only image generation, Phase 1 credit rules, R2 storage, partial failures, idempotency, and insufficient credits', async () => {
    const stdRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Text Only Article',
        primaryKeyword: 'internal linking',
        articleType: 'standard'
      });

    // Standard articles cannot generate images
    const stdImgAttempt = await request(app)
      .post(`/api/articles/${websiteA._id}/${stdRes.body.article._id}/generate-images`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ includeFeatured: true });
    assert.equal(stdImgAttempt.status, 400);
    assert.equal(stdImgAttempt.body.code, 'STANDARD_ARTICLE_NO_IMAGES');

    // Visual article
    const visRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Visual SEO Architecture Guide',
        primaryKeyword: 'site architecture seo',
        articleType: 'visual'
      });
    const visualArticle = visRes.body.article;
    const firstSectionId = visualArticle.sections[0]._id;
    const secondSectionId = visualArticle.sections[1]._id;

    // 1. Grant both included and purchased credits to confirm included credits are consumed FIRST
    await imageCreditService.grantIncludedCredits({
      userId: userA._id,
      amount: 5,
      idempotencyKey: 'grant-included-phase3-test',
      reason: 'Monthly included test'
    });
    await imageCreditService.grantPurchasedCredits({
      userId: userA._id,
      amount: 10,
      idempotencyKey: 'grant-purchased-phase3-test',
      reason: 'Top-up test'
    });
    const beforeBal = await imageCreditService.getBalance(userA._id);
    const includedBefore = beforeBal.included.remaining;
    const purchasedBefore = beforeBal.purchased.remaining;
    assert.equal(includedBefore, 5);
    assert.equal(purchasedBefore, 10);

    // 2. Partial batch: 2 requested (featured + section 1), second fails => 1 charged, 1 refunded
    imageMockOutcomes = ['ok', 'fail'];
    const partialRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${visualArticle._id}/generate-images`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        includeFeatured: true,
        featuredPrompt: 'Featured architecture diagram',
        featuredAltText: 'Site architecture featured banner',
        sectionRequests: [{ sectionId: firstSectionId, prompt: 'Section 1 diagram', altText: 'Crawl depth chart' }],
        idempotencyKey: 'img-batch-partial-1'
      });

    assert.equal(partialRes.status, 200);
    assert.equal(partialRes.body.imageResult.partialSuccess, true);
    assert.equal(partialRes.body.imageResult.creditsCharged, 1);
    assert.equal(partialRes.body.imageResult.creditsRefunded, 1);
    assert.ok(partialRes.body.article.featuredImage?.imageUrl?.startsWith('https://cdn.linkora-test.dev/'));
    assert.ok(partialRes.body.article.featuredImage?.mediaAssetId);
    assert.equal(s3Objects.size, 1);

    // Included consumed first, purchased untouched!
    const afterPartialBal = await imageCreditService.getBalance(userA._id);
    assert.equal(afterPartialBal.included.remaining, includedBefore - 1);
    assert.equal(afterPartialBal.purchased.remaining, 10);

    // 3. Duplicate idempotencyKey must NOT double charge
    const dupImgRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${visualArticle._id}/generate-images`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        includeFeatured: true,
        sectionRequests: [{ sectionId: firstSectionId }],
        idempotencyKey: 'img-batch-partial-1'
      });
    assert.equal(dupImgRes.status, 200);
    assert.equal(dupImgRes.body.deduplicated, true);
    const afterDupBal = await imageCreditService.getBalance(userA._id);
    assert.equal(afterDupBal.included.remaining, includedBefore - 1);

    // 4. Full batch failure releases ALL reserved credits cleanly
    imageMockOutcomes = ['fail'];
    const allFailRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${visualArticle._id}/generate-images`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        sectionRequests: [{ sectionId: secondSectionId, prompt: 'Will fail' }],
        idempotencyKey: 'img-batch-all-fail'
      });
    assert.equal(allFailRes.status, 502);
    assert.equal(allFailRes.body.code, 'OPENAI_IMAGE_FAILED');
    assert.equal(allFailRes.body.creditsRefunded, 1);
    const afterFailBal = await imageCreditService.getBalance(userA._id);
    assert.equal(afterFailBal.included.remaining, includedBefore - 1);

    // 5. Insufficient credits check using User B (Starter defaults to 0 credits unless granted; grant 2, request 3)
    await imageCreditService.grantIncludedCredits({
      userId: userB._id,
      amount: 2,
      idempotencyKey: 'grant-userb-2-credits',
      reason: 'Insufficient threshold test'
    });
    const visBRes = await request(app)
      .post(`/api/articles/${websiteB._id}/generate`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        title: 'User B Visual Guide',
        primaryKeyword: 'ecommerce seo',
        articleType: 'visual'
      });
    const artB = visBRes.body.article;
    const userBBal = await imageCreditService.getBalance(userB._id);
    assert.equal(userBBal.totalRemaining, 2);
    // Request 3 images (> 2 remaining) to trigger INSUFFICIENT_IMAGE_CREDITS
    const tooManyRequests = Array.from({ length: 3 }, (_, idx) => ({
      sectionId: artB.sections[idx % artB.sections.length]._id,
      prompt: `Diagram ${idx + 1}`
    }));
    const insuffRes = await request(app)
      .post(`/api/articles/${websiteB._id}/${artB._id}/generate-images`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        sectionRequests: tooManyRequests,
        idempotencyKey: 'img-batch-insuff-userb'
      });
    assert.equal(insuffRes.status, 403);
    assert.equal(insuffRes.body.code, 'INSUFFICIENT_IMAGE_CREDITS');
  });

  it('validates content quality accurately and flags missing primary keyword, metadata, and alt text', async () => {
    const genRes = await request(app)
      .post(`/api/articles/${websiteA._id}/generate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Quality Check Baseline Article',
        primaryKeyword: 'semantic html',
        articleType: 'visual'
      });
    const article = genRes.body.article;

    // Strip metadata, primaryKeyword from intro/title/body, and attach image missing alt text via direct quality validator
    const degradedArticle = {
      ...article,
      title: 'Generic Article Without Target Term',
      introduction: 'Short intro missing the keyword entirely.',
      sections: [
        {
          heading: 'Unrelated Heading',
          content: 'Paragraph without target phrase.',
          imageUrl: 'https://cdn.linkora-test.dev/sample.png',
          imageAltText: ''
        }
      ],
      conclusion: 'Short closing remarks.',
      faqs: [],
      metadata: {
        seoTitle: '',
        metaDescription: '',
        slug: ''
      }
    };

    const report = await validateArticleQuality({
      article: degradedArticle,
      userId: userA._id,
      websiteId: websiteA._id
    });

    const checkMap = Object.fromEntries(report.checks.map((c) => [c.key, c]));
    assert.equal(checkMap.primary_keyword_presence.status, 'warning');
    assert.equal(checkMap.keyword_usage_density.status, 'fail');
    assert.equal(checkMap.meta_description_length.status, 'fail');
    assert.equal(checkMap.image_alt_text.status, 'fail');
    assert.ok(report.overallScore < 70);
    assert.match(report.disclaimer, /does not guarantee search engine rankings/i);

    // Endpoint /validate persists report on the Article
    const valRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${article._id}/validate`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(valRes.status, 200);
    assert.ok(valRes.body.qualityReport.checks.length === 12);
  });
});
