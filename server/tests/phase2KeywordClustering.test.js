import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import KeywordResearch from '../models/KeywordResearch.js';
import TopicCluster from '../models/TopicCluster.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { dataForSeoKeywordProvider } from '../services/keywords/dataForSeoKeywordProvider.js';
import { keywordResearchService } from '../services/keywords/keywordResearchService.js';
import { topicClusterService } from '../services/keywords/topicClusterService.js';

function buildMockDataForSeoPayload({
  seed = 'seo audit',
  items = [],
  includeCost = 0.015
} = {}) {
  return {
    version: '0.1.20261203',
    status_code: 20000,
    status_message: 'Ok.',
    cost: includeCost,
    tasks_count: 1,
    tasks_error: 0,
    tasks: [
      {
        status_code: 20000,
        status_message: 'Ok.',
        cost: includeCost,
        result: [
          {
            se_type: 'google',
            seed_keyword_data: {
              keyword: seed,
              keyword_info: {
                search_volume: 5400,
                cpc: 3.1,
                competition: 0.44,
                competition_level: 'MEDIUM',
                monthly_searches: [{ year: 2026, month: 11, search_volume: 5200 }]
              },
              keyword_properties: { keyword_difficulty: 48 },
              search_intent_info: { main_intent: 'informational', foreign_intent: ['commercial'] },
              serp_info: {
                se_results_count: 12000000,
                serp_item_types: ['organic', 'featured_snippet', 'people_also_ask'],
                last_updated_time: '2026-12-01 00:00:00 +00:00'
              }
            },
            items
          }
        ]
      }
    ]
  };
}

describe('LINKORA — Phase 2: Keyword Research & Topic Clustering (Mocked Provider + MongoMemoryServer)', () => {
  let mongoServer;
  let app;
  let origEnv = {};
  let origMongoUri;

  let userA;
  let tokenA;
  let websiteA;

  let userB;
  let tokenB;
  let websiteB;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = uri;

    await mongoose.connect(uri);
    await Promise.all([
      User.init(),
      Website.init(),
      KeywordResearch.init(),
      TopicCluster.init()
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
    if (origEnv.DATAFORSEO_LOGIN === undefined) delete process.env.DATAFORSEO_LOGIN;
    else process.env.DATAFORSEO_LOGIN = origEnv.DATAFORSEO_LOGIN;
    if (origEnv.DATAFORSEO_PASSWORD === undefined) delete process.env.DATAFORSEO_PASSWORD;
    else process.env.DATAFORSEO_PASSWORD = origEnv.DATAFORSEO_PASSWORD;

    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;

    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
  });

  beforeEach(async () => {
    origEnv = {
      DATAFORSEO_LOGIN: process.env.DATAFORSEO_LOGIN,
      DATAFORSEO_PASSWORD: process.env.DATAFORSEO_PASSWORD
    };
    process.env.DATAFORSEO_LOGIN = 'mock_dfs_login';
    process.env.DATAFORSEO_PASSWORD = 'mock_dfs_password';

    keywordResearchService._resetTransientStateForTests();

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      KeywordResearch.deleteMany({}),
      TopicCluster.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Phase2 Owner A',
      email: 'phase2-a@linkora-test.io',
      password: 'hashed_password_1',
      role: 'user'
    });
    tokenA = createAuthToken(userA);
    websiteA = await Website.create({
      userId: userA._id,
      name: 'Site Alpha',
      domain: 'alpha-seo.example',
      url: 'https://alpha-seo.example',
      verificationToken: 'verify-token-alpha',
      verificationStatus: 'verified'
    });

    userB = await User.create({
      name: 'Phase2 Owner B',
      email: 'phase2-b@linkora-test.io',
      password: 'hashed_password_2',
      role: 'user'
    });
    tokenB = createAuthToken(userB);
    websiteB = await Website.create({
      userId: userB._id,
      name: 'Site Beta',
      domain: 'beta-seo.example',
      url: 'https://beta-seo.example',
      verificationToken: 'verify-token-beta',
      verificationStatus: 'verified'
    });
  });

  it('1. validates unconfigured credentials, invalid inputs, auth failures (401), and rate limits (429 + cooldown)', async () => {
    // Unconfigured / placeholder credentials -> 503 PROVIDER_UNCONFIGURED
    process.env.DATAFORSEO_LOGIN = 'your_dataforseo_api_login_here';
    assert.equal(dataForSeoKeywordProvider.isConfigured(), false);
    await assert.rejects(
      () =>
        keywordResearchService.researchKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          seedKeywords: ['seo audit']
        }),
      (err) => err.code === 'PROVIDER_UNCONFIGURED' && err.status === 503
    );

    // Invalid inputs -> 400
    process.env.DATAFORSEO_LOGIN = 'mock_dfs_login';
    await assert.rejects(
      () =>
        keywordResearchService.researchKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          seedKeywords: []
        }),
      (err) => err.code === 'INVALID_SEED_KEYWORDS' && err.status === 400
    );
    await assert.rejects(
      () =>
        keywordResearchService.researchKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          seedKeywords: ['seo audit'],
          country: 'ZZ'
        }),
      (err) => err.code === 'INVALID_COUNTRY' && err.status === 400
    );
    await assert.rejects(
      () =>
        keywordResearchService.researchKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          seedKeywords: ['seo audit'],
          language: 'xx'
        }),
      (err) => err.code === 'INVALID_LANGUAGE' && err.status === 400
    );

    // Mocked DataForSEO HTTP 401 -> PROVIDER_AUTH_FAILED
    await assert.rejects(
      () =>
        keywordResearchService.researchKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          seedKeywords: ['seo audit'],
          fetchImpl: async () => new Response('Unauthorized', { status: 401 })
        }),
      (err) => err.code === 'PROVIDER_AUTH_FAILED' && err.status === 401
    );

    // Mocked DataForSEO HTTP 429 -> PROVIDER_RATE_LIMIT
    await assert.rejects(
      () =>
        keywordResearchService.researchKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          seedKeywords: ['seo audit'],
          fetchImpl: async () => new Response('Rate limited', { status: 429 })
        }),
      (err) => err.code === 'PROVIDER_RATE_LIMIT' && err.status === 429
    );

    // Rapid second live request triggers cooldown (RATE_LIMIT_COOLDOWN 429)
    await assert.rejects(
      () =>
        keywordResearchService.researchKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          seedKeywords: ['different keyword'],
          fetchImpl: async () =>
            new Response(JSON.stringify(buildMockDataForSeoPayload()), { status: 200 })
        }),
      (err) => err.code === 'RATE_LIMIT_COOLDOWN' && err.status === 429
    );
  });

  it('2. executes keyword research (mocked DataForSEO), preserves null for missing metrics, and serves cached results without duplicate calls', async () => {
    let providerCalls = 0;
    const mockFetch = async () => {
      providerCalls += 1;
      return new Response(
        JSON.stringify(
          buildMockDataForSeoPayload({
            seed: 'technical seo',
            items: [
              {
                keyword: 'technical seo checklist',
                keyword_info: { search_volume: 2900, cpc: 2.1, competition: 0.3, competition_level: 'LOW' },
                keyword_properties: { keyword_difficulty: 32 },
                search_intent_info: { main_intent: 'informational' },
                serp_info: { se_results_count: 850000, serp_item_types: ['organic', 'people_also_ask'] }
              },
              {
                // Partial metrics: missing KD & CPC -> MUST stay null (never fabricated)
                keyword: 'technical seo agency pricing',
                keyword_info: { search_volume: 480 },
                keyword_properties: {},
                search_intent_info: {}
              }
            ]
          })
        ),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const first = await keywordResearchService.researchKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      seedKeywords: ['technical seo'],
      country: 'US',
      language: 'en',
      fetchImpl: mockFetch
    });

    assert.equal(first.cached, false);
    assert.equal(providerCalls, 1);
    assert.equal(first.research.keywordResults.length, 3);

    const noFabricationRow = first.research.keywordResults.find(
      (k) => k.keyword === 'technical seo agency pricing'
    );
    assert.equal(noFabricationRow.searchVolume, 480);
    assert.equal(noFabricationRow.keywordDifficulty, null);
    assert.equal(noFabricationRow.cpc, null);
    assert.equal(noFabricationRow.searchIntent, null);
    assert.equal(noFabricationRow.serpInfo, null);

    // Second call with identical query -> served from memory cache with 0 extra provider calls
    const second = await keywordResearchService.researchKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      seedKeywords: ['technical seo'],
      country: 'US',
      language: 'en',
      fetchImpl: mockFetch
    });
    assert.equal(second.cached, true);
    assert.equal(second.cacheSource, 'memory');
    assert.equal(providerCalls, 1);

    // Clear memory cache -> served from MongoDB research cache with 0 extra provider calls
    keywordResearchService._resetTransientStateForTests();
    const third = await keywordResearchService.researchKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      seedKeywords: ['technical seo'],
      country: 'US',
      language: 'en',
      fetchImpl: mockFetch
    });
    assert.equal(third.cached, true);
    assert.equal(third.cacheSource, 'database');
    assert.equal(providerCalls, 1);
  });

  it('3. filters research results, saves/removes keywords, and enforces strict authentication & website ownership', async () => {
    const res = await keywordResearchService.researchKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      seedKeywords: ['seo software'],
      fetchImpl: async () =>
        new Response(
          JSON.stringify(
            buildMockDataForSeoPayload({
              seed: 'seo software',
              items: [
                {
                  keyword: 'best seo software',
                  keyword_info: { search_volume: 12000, cpc: 8.5, competition_level: 'HIGH' },
                  keyword_properties: { keyword_difficulty: 78 },
                  search_intent_info: { main_intent: 'commercial' }
                },
                {
                  keyword: 'free seo audit tool',
                  keyword_info: { search_volume: 3200, cpc: 1.4, competition_level: 'LOW' },
                  keyword_properties: { keyword_difficulty: 24 },
                  search_intent_info: { main_intent: 'transactional' }
                }
              ]
            })
          ),
          { status: 200 }
        )
    });

    // Save 2 keywords
    const saveRes = await keywordResearchService.setKeywordSavedState({
      userId: userA._id,
      websiteId: websiteA._id,
      researchId: res.research._id,
      keywords: ['best seo software', 'free seo audit tool'],
      isSaved: true
    });
    assert.equal(saveRes.updatedCount, 2);

    // Filter saved keywords (maxDifficulty: 30, intent: transactional)
    const filteredSaved = await keywordResearchService.getSavedKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      filters: { maxDifficulty: 30, intent: 'transactional' }
    });
    assert.equal(filteredSaved.length, 1);
    assert.equal(filteredSaved[0].keyword, 'free seo audit tool');

    // Delete one saved keyword
    await keywordResearchService.removeSavedKeywordEverywhere({
      userId: userA._id,
      websiteId: websiteA._id,
      keyword: 'free seo audit tool'
    });
    const remainingSaved = await keywordResearchService.getSavedKeywords({
      userId: userA._id,
      websiteId: websiteA._id
    });
    assert.equal(remainingSaved.length, 1);

    // Cross-tenant website ownership check -> User B rejected cleanly with 404
    await assert.rejects(
      () =>
        keywordResearchService.getResearchById({
          userId: userB._id,
          websiteId: websiteA._id,
          researchId: res.research._id
        }),
      (err) => err.status === 404 && err.code === 'WEBSITE_NOT_FOUND'
    );

    // Supertest HTTP checks: unauthenticated -> 401, authenticated User B -> 404 on Website A
    const unauth = await request(app).get('/api/keywords/status');
    assert.equal(unauth.status, 401);

    const authStatus = await request(app)
      .get('/api/keywords/status')
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.provider.providerId, 'dataforseo');

    const crossTenantHttp = await request(app)
      .get(`/api/keywords/${websiteA._id}/saved`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossTenantHttp.status, 404);
  });

  it('4. creates, edits, assigns deduplicated keywords, enforces duplicate cluster protection, and preserves research on delete', async () => {
    const res = await keywordResearchService.researchKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      seedKeywords: ['link building'],
      fetchImpl: async () =>
        new Response(
          JSON.stringify(
            buildMockDataForSeoPayload({
              seed: 'link building',
              items: [
                {
                  keyword: 'white hat link building',
                  keyword_info: { search_volume: 1900, cpc: 4.2, competition_level: 'MEDIUM' },
                  keyword_properties: { keyword_difficulty: 41 },
                  search_intent_info: { main_intent: 'informational' }
                }
              ]
            })
          ),
          { status: 200 }
        )
    });

    const cluster = await topicClusterService.createCluster({
      userId: userA._id,
      websiteId: websiteA._id,
      name: 'Link Building Guides',
      primaryKeyword: 'link building',
      secondaryKeywords: ['white hat link building', 'white hat link building'],
      pillarTopic: {
        title: 'Ultimate Link Building Guide',
        targetKeyword: 'link building',
        angle: 'Actionable white-hat tactics'
      },
      supportingTopics: [
        {
          title: 'White Hat Link Building Strategies',
          targetKeyword: 'white hat link building',
          searchIntent: 'informational',
          keywords: ['white hat link building']
        }
      ]
    });

    // Deduplicated secondary keyword & DB metrics attached accurately
    assert.equal(cluster.secondaryKeywords.length, 1);
    assert.equal(cluster.secondaryKeywords[0].searchVolume, 1900);
    assert.equal(cluster.primaryKeywordMetrics.searchVolume, 5400);

    // Duplicate cluster creation blocked with 409 DUPLICATE_TOPIC_CLUSTER unless confirmDuplicate=true
    await assert.rejects(
      () =>
        topicClusterService.createCluster({
          userId: userA._id,
          websiteId: websiteA._id,
          name: 'Another Name',
          primaryKeyword: 'Link Building'
        }),
      (err) => err.code === 'DUPLICATE_TOPIC_CLUSTER' && err.status === 409
    );

    // Assigning keywords skips duplicates
    const addRes = await topicClusterService.addKeywordsToCluster({
      userId: userA._id,
      websiteId: websiteA._id,
      clusterId: cluster._id,
      keywords: ['white hat link building', 'guest posting outreach']
    });
    assert.equal(addRes.addedCount, 1);
    assert.equal(addRes.skippedDuplicates.length, 1);

    // Editing cluster & removing secondary keyword
    const updated = await topicClusterService.updateCluster({
      userId: userA._id,
      websiteId: websiteA._id,
      clusterId: cluster._id,
      updates: {
        pillarTopic: {
          title: 'Updated Link Building Blueprint',
          targetKeyword: 'link building',
          angle: 'Updated editorial angle'
        }
      }
    });
    assert.equal(updated.pillarTopic.title, 'Updated Link Building Blueprint');

    const remRes = await topicClusterService.removeKeywordFromCluster({
      userId: userA._id,
      websiteId: websiteA._id,
      clusterId: cluster._id,
      keyword: 'guest posting outreach'
    });
    assert.equal(remRes.removed, true);
    assert.equal(remRes.cluster.secondaryKeywords.length, 1);

    // Cross-user cluster access blocked -> 404
    const crossClusterRes = await request(app)
      .get(`/api/clusters/${websiteA._id}/${cluster._id}`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossClusterRes.status, 404);

    // Deleting cluster leaves original KeywordResearch intact!
    await topicClusterService.deleteCluster({
      userId: userA._id,
      websiteId: websiteA._id,
      clusterId: cluster._id
    });
    assert.equal(await TopicCluster.countDocuments({ userId: userA._id }), 0);
    const researchStillExists = await KeywordResearch.findById(res.research._id);
    assert.ok(researchStillExists, 'Original KeywordResearch must remain after cluster deletion');
  });

  it('5. performs AI keyword grouping cleanly with valid JSON, rejects malformed responses, and preserves verified metrics', async () => {
    await keywordResearchService.researchKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      seedKeywords: ['backlink audit'],
      fetchImpl: async () =>
        new Response(
          JSON.stringify(
            buildMockDataForSeoPayload({
              seed: 'backlink audit',
              items: [
                {
                  keyword: 'toxic backlinks checker',
                  keyword_info: { search_volume: 1600, cpc: 3.4, competition_level: 'MEDIUM' },
                  keyword_properties: { keyword_difficulty: 39 },
                  search_intent_info: { main_intent: 'commercial' }
                },
                {
                  keyword: 'disavow bad backlinks',
                  keyword_info: { search_volume: 880, cpc: 1.9, competition_level: 'LOW' },
                  keyword_properties: { keyword_difficulty: 28 },
                  search_intent_info: { main_intent: 'informational' }
                }
              ]
            })
          ),
          { status: 200 }
        )
    });

    // Invalid / malformed AI response -> 502 AI_CLUSTERING_INVALID_RESPONSE
    await assert.rejects(
      () =>
        topicClusterService.aiGroupKeywords({
          userId: userA._id,
          websiteId: websiteA._id,
          keywords: ['backlink audit', 'toxic backlinks checker', 'disavow bad backlinks'],
          mockHandler: async () => ({ content: '{not-valid-json' })
        }),
      (err) => err.code === 'AI_CLUSTERING_INVALID_RESPONSE' && err.status === 502
    );

    // Valid AI response (even if AI hallucinates an unlisted keyword, it is stripped; DB metrics preserved)
    const grouped = await topicClusterService.aiGroupKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      keywords: ['backlink audit', 'toxic backlinks checker', 'disavow bad backlinks'],
      save: true,
      mockHandler: async () => ({
        model: 'gpt-4o-mini',
        content: JSON.stringify({
          clusters: [
            {
              name: 'Backlink Audit & Cleanup',
              primaryKeyword: 'backlink audit',
              secondaryKeywords: [
                'toxic backlinks checker',
                'disavow bad backlinks',
                'invented hallucinated keyword'
              ],
              intentSummary: 'Mixed audit workflow & tool comparison',
              pillarTopic: {
                title: 'How to Run a Backlink Audit & Remove Toxic Links',
                targetKeyword: 'backlink audit',
                angle: 'Step-by-step audit and cleanup SOP'
              },
              supportingTopics: [
                {
                  title: 'Best Toxic Backlinks Checkers Compared',
                  targetKeyword: 'toxic backlinks checker',
                  searchIntent: 'commercial',
                  keywords: ['toxic backlinks checker'],
                  notes: 'Tool walkthrough'
                }
              ]
            }
          ]
        })
      })
    });

    assert.equal(grouped.saved, true);
    assert.equal(grouped.clusters.length, 1);
    const savedCluster = grouped.clusters[0];
    assert.equal(savedCluster.generationSource, 'ai');
    // Unlisted hallucinated keyword stripped; only the 2 valid secondary keywords remain with DB metrics
    assert.equal(savedCluster.secondaryKeywords.length, 2);
    assert.equal(savedCluster.secondaryKeywords[0].searchVolume, 1600);
    assert.equal(savedCluster.secondaryKeywords[1].keywordDifficulty, 28);

    // Running again without confirmDuplicate skips duplicate safely
    const secondRun = await topicClusterService.aiGroupKeywords({
      userId: userA._id,
      websiteId: websiteA._id,
      keywords: ['backlink audit', 'toxic backlinks checker', 'disavow bad backlinks'],
      save: true,
      confirmDuplicate: false,
      mockHandler: async () => ({
        model: 'gpt-4o-mini',
        content: JSON.stringify({
          clusters: [
            {
              name: 'Backlink Audit & Cleanup',
              primaryKeyword: 'backlink audit',
              secondaryKeywords: ['toxic backlinks checker']
            }
          ]
        })
      })
    });
    assert.equal(secondRun.clusters.length, 0);
    assert.equal(secondRun.skippedDuplicates.length, 1);
  });
});
