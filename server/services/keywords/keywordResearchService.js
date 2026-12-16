import crypto from 'crypto';
import mongoose from 'mongoose';
import Website from '../../models/Website.js';
import KeywordResearch from '../../models/KeywordResearch.js';
import TopicCluster from '../../models/TopicCluster.js';
import { seoCache } from '../seo/cacheService.js';
import { getActiveKeywordProvider, getKeywordProviderStatus } from './keywordProvider.js';
import {
  COUNTRY_LOCATIONS,
  SUPPORTED_LANGUAGES,
  resolveCountryOption,
  resolveLanguageOption
} from './keywordLocations.js';

const COOLDOWN_MS = 15 * 1000;
const DB_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MEMORY_CACHE_TTL_SECONDS = 3600;

const userCooldownMap = new Map();
const inFlightRequests = new Map();

function createServiceError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

export function normalizeKeyword(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function buildCacheKey({ providerId, seedKeywords, country, language }) {
  const normalizedSeeds = [...seedKeywords]
    .map((s) => normalizeKeyword(s))
    .filter(Boolean)
    .sort();
  const payload = JSON.stringify({ providerId, seeds: normalizedSeeds, country, language });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function parseFiniteFilterNumber(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function filterAndSortKeywords(items = [], filters = {}) {
  const minVolume = parseFiniteFilterNumber(filters.minVolume);
  const maxVolume = parseFiniteFilterNumber(filters.maxVolume);
  const minDifficulty = parseFiniteFilterNumber(filters.minDifficulty);
  const maxDifficulty = parseFiniteFilterNumber(filters.maxDifficulty);
  const intentFilter =
    typeof filters.intent === 'string' && filters.intent.trim() && filters.intent !== 'all'
      ? filters.intent.trim().toLowerCase()
      : null;
  const competitionFilter =
    typeof filters.competitionLevel === 'string' &&
    filters.competitionLevel.trim() &&
    filters.competitionLevel !== 'all'
      ? filters.competitionLevel.trim().toUpperCase()
      : null;
  const searchText =
    typeof filters.search === 'string' && filters.search.trim()
      ? filters.search.trim().toLowerCase()
      : null;
  const minRelevance = parseFiniteFilterNumber(filters.minRelevance);

  const filtered = (Array.isArray(items) ? items : []).filter((item) => {
    if (minVolume !== null && (item.searchVolume === null || item.searchVolume < minVolume)) {
      return false;
    }
    if (maxVolume !== null && (item.searchVolume === null || item.searchVolume > maxVolume)) {
      return false;
    }
    if (
      minDifficulty !== null &&
      (item.keywordDifficulty === null || item.keywordDifficulty < minDifficulty)
    ) {
      return false;
    }
    if (
      maxDifficulty !== null &&
      (item.keywordDifficulty === null || item.keywordDifficulty > maxDifficulty)
    ) {
      return false;
    }
    if (
      intentFilter &&
      String(item.searchIntent || '').toLowerCase() !== intentFilter
    ) {
      return false;
    }
    if (
      competitionFilter &&
      String(item.competitionLevel || '').toUpperCase() !== competitionFilter
    ) {
      return false;
    }
    if (
      minRelevance !== null &&
      (item.relevanceScore === null || item.relevanceScore < minRelevance)
    ) {
      return false;
    }
    if (searchText && !String(item.keyword || '').toLowerCase().includes(searchText)) {
      return false;
    }
    return true;
  });

  const sortBy = filters.sortBy || 'searchVolume';
  const sortOrder = filters.sortOrder === 'asc' ? 1 : -1;

  return [...filtered].sort((a, b) => {
    if (sortBy === 'keyword') {
      return String(a.keyword || '').localeCompare(String(b.keyword || '')) * sortOrder;
    }
    const valA = a?.[sortBy];
    const valB = b?.[sortBy];
    if (valA === null || valA === undefined) return 1;
    if (valB === null || valB === undefined) return -1;
    return (valA - valB) * sortOrder;
  });
}

async function verifyOwnedWebsite(websiteId, userId) {
  if (!websiteId || !mongoose.Types.ObjectId.isValid(String(websiteId))) {
    throw createServiceError('Valid websiteId is required.', 'INVALID_WEBSITE_ID', 400);
  }
  const website = await Website.findOne({
    _id: websiteId,
    userId,
    isDeleting: { $ne: true }
  });
  if (!website) {
    throw createServiceError(
      'Website not found or does not belong to the authenticated user.',
      'WEBSITE_NOT_FOUND',
      404
    );
  }
  return website;
}

export class KeywordResearchService {
  getOptionsAndStatus() {
    return {
      provider: getKeywordProviderStatus(),
      countries: COUNTRY_LOCATIONS,
      languages: SUPPORTED_LANGUAGES
    };
  }

  validateSearchInput({ seedKeywords, country = 'US', language = 'en', limit = 50 }) {
    const rawList = Array.isArray(seedKeywords)
      ? seedKeywords
      : typeof seedKeywords === 'string'
      ? seedKeywords.split(',')
      : [];

    const cleanedSeeds = [];
    const seen = new Set();
    for (const raw of rawList) {
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      if (!trimmed) continue;
      if (trimmed.length > 120) {
        throw createServiceError(
          'Each seed keyword must be 120 characters or fewer.',
          'INVALID_SEED_KEYWORD',
          400
        );
      }
      const norm = normalizeKeyword(trimmed);
      if (!seen.has(norm)) {
        seen.add(norm);
        cleanedSeeds.push(trimmed);
      }
    }

    if (cleanedSeeds.length === 0 || cleanedSeeds.length > 10) {
      throw createServiceError(
        'Provide between 1 and 10 non-empty seed keywords.',
        'INVALID_SEED_KEYWORDS',
        400
      );
    }

    const countryOption = resolveCountryOption(country);
    if (!countryOption) {
      throw createServiceError(
        `Unsupported country code "${country}".`,
        'INVALID_COUNTRY',
        400
      );
    }

    const languageOption = resolveLanguageOption(language);
    if (!languageOption) {
      throw createServiceError(
        `Unsupported language code "${language}".`,
        'INVALID_LANGUAGE',
        400
      );
    }

    const parsedLimit = Number.parseInt(String(limit ?? 50), 10);
    const boundedLimit = Number.isInteger(parsedLimit)
      ? Math.max(10, Math.min(100, parsedLimit))
      : 50;

    return {
      seedKeywords: cleanedSeeds,
      country: countryOption.code,
      locationCode: countryOption.locationCode,
      language: languageOption.code,
      limit: boundedLimit
    };
  }

  /**
   * Execute or return cached keyword research for a user-owned website.
   */
  async researchKeywords({
    userId,
    websiteId,
    seedKeywords,
    country = 'US',
    language = 'en',
    limit = 50,
    forceRefresh = false,
    providerOverride = null,
    fetchImpl = globalThis.fetch
  }) {
    if (!userId) {
      throw createServiceError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    await verifyOwnedWebsite(websiteId, userId);
    const validated = this.validateSearchInput({ seedKeywords, country, language, limit });
    const provider = providerOverride || getActiveKeywordProvider();
    const cacheKey = buildCacheKey({
      providerId: provider.id,
      seedKeywords: validated.seedKeywords,
      country: validated.country,
      language: validated.language
    });

    const memCacheKey = `kw:${userId}:${websiteId}:${cacheKey}`;

    // 1. Check in-memory TTL cache + recent MongoDB research cache unless forceRefresh
    if (!forceRefresh) {
      const cachedMemId = seoCache.get(memCacheKey);
      if (cachedMemId) {
        const memDoc = await KeywordResearch.findOne({
          _id: cachedMemId,
          userId,
          websiteId
        }).lean();
        if (memDoc) {
          return {
            research: memDoc,
            cached: true,
            cacheSource: 'memory'
          };
        }
      }

      const recentDbDoc = await KeywordResearch.findOne({
        userId,
        websiteId,
        cacheKey,
        expiresAt: { $gt: new Date() }
      })
        .sort({ createdAt: -1 })
        .lean();

      if (recentDbDoc) {
        seoCache.set(memCacheKey, recentDbDoc._id.toString(), MEMORY_CACHE_TTL_SECONDS);
        return {
          research: recentDbDoc,
          cached: true,
          cacheSource: 'database'
        };
      }
    }

    // 2. Prevent overlapping duplicate in-flight requests for same user + website + query
    const flightKey = `${userId}:${websiteId}:${cacheKey}`;
    if (inFlightRequests.has(flightKey)) {
      const research = await inFlightRequests.get(flightKey);
      return {
        research,
        cached: true,
        cacheSource: 'inflight'
      };
    }

    // 3. Enforce cooldown between live external API calls per user + website
    const cooldownKey = `${userId}:${websiteId}`;
    const lastLiveCall = userCooldownMap.get(cooldownKey);
    if (lastLiveCall && Date.now() - lastLiveCall < COOLDOWN_MS) {
      const waitSeconds = Math.ceil((COOLDOWN_MS - (Date.now() - lastLiveCall)) / 1000);
      throw createServiceError(
        `Keyword provider cooldown active. Please wait ${waitSeconds}s before running a new live search.`,
        'RATE_LIMIT_COOLDOWN',
        429,
        { retryAfterSeconds: waitSeconds }
      );
    }

    // Ensure provider is configured BEFORE consuming cooldown slot
    if (typeof provider.isConfigured === 'function' && !provider.isConfigured()) {
      const status = typeof provider.getStatus === 'function' ? provider.getStatus() : {};
      throw createServiceError(
        `Keyword provider (${status.providerName || provider.id}) is not configured. Missing: ${(status.missingEnvVars || []).join(', ')}`,
        'PROVIDER_UNCONFIGURED',
        503,
        { missingEnvVars: status.missingEnvVars || [] }
      );
    }

    const workPromise = (async () => {
      userCooldownMap.set(cooldownKey, Date.now());
      let providerResponse;
      try {
        providerResponse = await provider.searchKeywords({
          seedKeywords: validated.seedKeywords,
          locationCode: validated.locationCode,
          language: validated.language,
          limit: validated.limit,
          fetchImpl
        });
      } catch (err) {
        // Do not penalize cooldown on unconfigured, auth, or access denied errors
        if (
          err.code === 'PROVIDER_UNCONFIGURED' ||
          err.code === 'PROVIDER_AUTH_FAILED' ||
          err.code === 'PROVIDER_ACCESS_DENIED' ||
          err.code === 'PROVIDER_ACCOUNT_UNVERIFIED'
        ) {
          userCooldownMap.delete(cooldownKey);
        }
        throw err;
      }

      const created = await KeywordResearch.create({
        userId,
        websiteId,
        seedKeywords: validated.seedKeywords,
        country: validated.country,
        locationCode: validated.locationCode,
        language: validated.language,
        provider: providerResponse.provider || provider.id,
        cacheKey,
        keywordResults: providerResponse.keywords || [],
        totalResultsCount: providerResponse.totalCount ?? (providerResponse.keywords || []).length,
        apiCost: providerResponse.apiCost ?? null,
        expiresAt: new Date(Date.now() + DB_CACHE_TTL_MS)
      });

      const docObj = created.toObject();
      seoCache.set(memCacheKey, created._id.toString(), MEMORY_CACHE_TTL_SECONDS);
      return docObj;
    })();

    inFlightRequests.set(flightKey, workPromise);
    try {
      const research = await workPromise;
      return {
        research,
        cached: false,
        cacheSource: 'live'
      };
    } finally {
      inFlightRequests.delete(flightKey);
    }
  }

  async getHistory({ userId, websiteId, page = 1, limit = 20 }) {
    await verifyOwnedWebsite(websiteId, userId);
    const parsedLimit = Math.max(1, Math.min(50, Number.parseInt(limit, 10) || 20));
    const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
    const skip = (parsedPage - 1) * parsedLimit;

    const [items, total] = await Promise.all([
      KeywordResearch.find({ userId, websiteId })
        .select('seedKeywords country language provider totalResultsCount apiCost createdAt updatedAt keywordResults.isSaved')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parsedLimit)
        .lean(),
      KeywordResearch.countDocuments({ userId, websiteId })
    ]);

    const history = items.map((doc) => ({
      _id: doc._id,
      seedKeywords: doc.seedKeywords,
      country: doc.country,
      language: doc.language,
      provider: doc.provider,
      totalResultsCount: doc.totalResultsCount,
      savedCount: (doc.keywordResults || []).filter((k) => k.isSaved).length,
      apiCost: doc.apiCost,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt
    }));

    return {
      history,
      total,
      page: parsedPage,
      totalPages: Math.max(1, Math.ceil(total / parsedLimit))
    };
  }

  async getResearchById({ userId, websiteId, researchId, filters = {} }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(researchId || ''))) {
      throw createServiceError('Valid researchId is required.', 'INVALID_RESEARCH_ID', 400);
    }

    const doc = await KeywordResearch.findOne({ _id: researchId, userId, websiteId }).lean();
    if (!doc) {
      throw createServiceError('Keyword research record not found.', 'RESEARCH_NOT_FOUND', 404);
    }

    const filteredKeywords = filterAndSortKeywords(doc.keywordResults, filters);
    return {
      ...doc,
      keywordResults: filteredKeywords,
      filteredCount: filteredKeywords.length
    };
  }

  async deleteResearch({ userId, websiteId, researchId }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(researchId || ''))) {
      throw createServiceError('Valid researchId is required.', 'INVALID_RESEARCH_ID', 400);
    }

    const deleted = await KeywordResearch.findOneAndDelete({
      _id: researchId,
      userId,
      websiteId
    });
    if (!deleted) {
      throw createServiceError('Keyword research record not found.', 'RESEARCH_NOT_FOUND', 404);
    }

    seoCache.delete(`kw:${userId}:${websiteId}:${deleted.cacheKey}`);
    return { deleted: true, researchId: deleted._id };
  }

  async setKeywordSavedState({
    userId,
    websiteId,
    researchId,
    keywords = [],
    isSaved = true
  }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(researchId || ''))) {
      throw createServiceError('Valid researchId is required.', 'INVALID_RESEARCH_ID', 400);
    }

    const targetNorms = Array.from(
      new Set(
        (Array.isArray(keywords) ? keywords : [keywords])
          .map((k) => normalizeKeyword(typeof k === 'string' ? k : k?.keyword))
          .filter(Boolean)
      )
    );
    if (targetNorms.length === 0) {
      throw createServiceError('At least one keyword is required.', 'INVALID_KEYWORDS', 400);
    }

    const doc = await KeywordResearch.findOne({ _id: researchId, userId, websiteId });
    if (!doc) {
      throw createServiceError('Keyword research record not found.', 'RESEARCH_NOT_FOUND', 404);
    }

    const targetSet = new Set(targetNorms);
    const now = new Date();
    let updatedCount = 0;

    for (const row of doc.keywordResults) {
      if (targetSet.has(row.normalizedKeyword)) {
        row.isSaved = Boolean(isSaved);
        row.savedAt = isSaved ? row.savedAt || now : null;
        updatedCount += 1;
      }
    }

    if (updatedCount === 0) {
      throw createServiceError(
        'None of the specified keywords exist in this research record.',
        'KEYWORD_NOT_FOUND',
        404
      );
    }

    await doc.save();
    return {
      updatedCount,
      isSaved: Boolean(isSaved),
      researchId: doc._id
    };
  }

  async getSavedKeywords({ userId, websiteId, filters = {} }) {
    await verifyOwnedWebsite(websiteId, userId);

    const [docs, clusters] = await Promise.all([
      KeywordResearch.find({
        userId,
        websiteId,
        'keywordResults.isSaved': true
      })
        .sort({ updatedAt: -1 })
        .lean(),
      TopicCluster.find({ userId, websiteId })
        .select('name primaryKeyword normalizedPrimaryKeyword secondaryKeywords.normalizedKeyword')
        .lean()
    ]);

    const clusterMembershipMap = new Map();
    for (const c of clusters) {
      const addCluster = (normKw) => {
        if (!normKw) return;
        if (!clusterMembershipMap.has(normKw)) clusterMembershipMap.set(normKw, []);
        clusterMembershipMap.get(normKw).push({ _id: c._id, name: c.name });
      };
      addCluster(c.normalizedPrimaryKeyword);
      for (const sec of c.secondaryKeywords || []) {
        addCluster(sec.normalizedKeyword);
      }
    }

    const dedupMap = new Map();
    for (const doc of docs) {
      for (const row of doc.keywordResults || []) {
        if (!row.isSaved) continue;
        const norm = row.normalizedKeyword;
        if (!dedupMap.has(norm)) {
          dedupMap.set(norm, {
            ...row,
            researchId: doc._id,
            country: doc.country,
            language: doc.language,
            provider: doc.provider,
            clusters: clusterMembershipMap.get(norm) || []
          });
        }
      }
    }

    return filterAndSortKeywords(Array.from(dedupMap.values()), filters);
  }

  async removeSavedKeywordEverywhere({ userId, websiteId, keyword, researchId = null }) {
    await verifyOwnedWebsite(websiteId, userId);
    const norm = normalizeKeyword(keyword);
    if (!norm) {
      throw createServiceError('A valid keyword is required.', 'INVALID_KEYWORD', 400);
    }

    const filter = {
      userId,
      websiteId,
      ...(researchId && mongoose.Types.ObjectId.isValid(String(researchId))
        ? { _id: researchId }
        : {})
    };

    const res = await KeywordResearch.updateMany(
      { ...filter, 'keywordResults.normalizedKeyword': norm },
      {
        $set: {
          'keywordResults.$[elem].isSaved': false,
          'keywordResults.$[elem].savedAt': null
        }
      },
      {
        arrayFilters: [{ 'elem.normalizedKeyword': norm }]
      }
    );

    return {
      removed: (res?.modifiedCount || 0) > 0,
      modifiedDocuments: res?.modifiedCount || 0
    };
  }

  /**
   * Helper for tests to clear transient in-memory cooldowns and caches.
   */
  _resetTransientStateForTests() {
    userCooldownMap.clear();
    inFlightRequests.clear();
    seoCache.clear();
  }
}

export const keywordResearchService = new KeywordResearchService();
