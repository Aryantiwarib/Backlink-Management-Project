/**
 * DataForSEO Keyword Intelligence Provider (v3 Labs API)
 *
 * Uses official DataForSEO Labs Google Keyword Suggestions Live endpoint:
 * POST https://api.dataforseo.com/v3/dataforseo_labs/google/keyword_suggestions/live
 * Authentication: HTTP Basic Auth (DATAFORSEO_LOGIN + DATAFORSEO_PASSWORD)
 */

const PLACEHOLDER_RX = /^your_dataforseo_/i;

function createProviderError(message, code, status = 500, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function isRealValue(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return Boolean(trimmed && !PLACEHOLDER_RX.test(trimmed));
}

function toFiniteNumberOrNull(val) {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function normalizeKeywordText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function computeSeedRelevance(candidateKeyword, normalizedSeeds) {
  const normalizedCandidate = normalizeKeywordText(candidateKeyword);
  if (!normalizedCandidate || normalizedSeeds.length === 0) return null;

  if (normalizedSeeds.includes(normalizedCandidate)) {
    return 100;
  }

  const candidateTokens = new Set(normalizedCandidate.split(' ').filter(Boolean));
  let bestOverlap = 0;

  for (const seed of normalizedSeeds) {
    if (normalizedCandidate.includes(seed)) {
      bestOverlap = Math.max(bestOverlap, 85);
      continue;
    }
    const seedTokens = seed.split(' ').filter(Boolean);
    if (seedTokens.length === 0) continue;
    let matches = 0;
    for (const token of seedTokens) {
      if (candidateTokens.has(token)) matches += 1;
    }
    const score = Math.round((matches / seedTokens.length) * 75);
    if (score > bestOverlap) bestOverlap = score;
  }

  return bestOverlap;
}

export class DataForSeoKeywordProvider {
  constructor() {
    this.id = 'dataforseo';
    this.name = 'DataForSEO Keywords';
    this.apiBase = 'https://api.dataforseo.com/v3';
    this.endpointPath = '/dataforseo_labs/google/keyword_suggestions/live';
    this.timeoutMs = 20000;
  }

  isConfigured() {
    return (
      isRealValue(process.env.DATAFORSEO_LOGIN) &&
      isRealValue(process.env.DATAFORSEO_PASSWORD)
    );
  }

  getStatus() {
    const configured = this.isConfigured();
    const missingEnvVars = [];
    if (!isRealValue(process.env.DATAFORSEO_LOGIN)) {
      missingEnvVars.push('DATAFORSEO_LOGIN');
    }
    if (!isRealValue(process.env.DATAFORSEO_PASSWORD)) {
      missingEnvVars.push('DATAFORSEO_PASSWORD');
    }

    return {
      providerId: this.id,
      providerName: this.name,
      configured,
      authMethod: 'HTTP Basic Auth',
      endpoint: `${this.apiBase}${this.endpointPath}`,
      docsUrl: 'https://docs.dataforseo.com/v3/dataforseo_labs/google/keyword_suggestions/live/',
      supportedMetrics: [
        'searchVolume',
        'keywordDifficulty',
        'cpc',
        'competition',
        'competitionLevel',
        'searchIntent',
        'serpInfo',
        'monthlySearches'
      ],
      missingEnvVars
    };
  }

  getAuthHeader() {
    if (!this.isConfigured()) {
      throw createProviderError(
        'DataForSEO keyword research credentials are not configured. Set DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD on the backend server.',
        'PROVIDER_UNCONFIGURED',
        503,
        { missingEnvVars: ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'] }
      );
    }

    const login = process.env.DATAFORSEO_LOGIN.trim();
    const password = process.env.DATAFORSEO_PASSWORD.trim();
    const token = Buffer.from(`${login}:${password}`).toString('base64');
    return `Basic ${token}`;
  }

  async _postLiveTask(payload, fetchImpl = globalThis.fetch) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    let response;
    try {
      response = await fetchImpl(`${this.apiBase}${this.endpointPath}`, {
        method: 'POST',
        headers: {
          Authorization: this.getAuthHeader(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (fetchErr) {
      if (fetchErr?.name === 'AbortError') {
        throw createProviderError(
          `DataForSEO keyword request timed out after ${Math.round(this.timeoutMs / 1000)}s.`,
          'PROVIDER_TIMEOUT',
          504
        );
      }
      throw createProviderError(
        `Network error while communicating with DataForSEO: ${fetchErr.message}`,
        'PROVIDER_NETWORK_ERROR',
        502
      );
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      let parsedErr = null;
      try {
        parsedErr = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsedErr = null;
      }

      const upstreamStatusCode =
        typeof parsedErr?.status_code === 'number' ? parsedErr.status_code : null;
      const upstreamMessage =
        typeof parsedErr?.status_message === 'string' ? parsedErr.status_message.trim() : '';

      if (response.status === 401 || upstreamStatusCode === 40100) {
        throw createProviderError(
          'DataForSEO authentication failed. Please verify DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD.',
          'PROVIDER_AUTH_FAILED',
          401,
          ...(upstreamStatusCode ? [{ upstreamStatusCode }] : [])
        );
      }

      if (response.status === 403) {
        const isVerificationRequired =
          upstreamStatusCode === 40104 || /verify your account/i.test(upstreamMessage);
        const message = isVerificationRequired
          ? `DataForSEO account verification required before using the API${upstreamStatusCode ? ` (${upstreamStatusCode})` : ''}. Complete verification in your DataForSEO dashboard.`
          : `DataForSEO access denied (HTTP 403${upstreamStatusCode ? `, status ${upstreamStatusCode}` : ''}). Check account verification status, API permissions, or IP whitelist settings.${upstreamMessage ? ` Upstream: ${upstreamMessage}` : ''}`;

        throw createProviderError(
          message,
          isVerificationRequired ? 'PROVIDER_ACCOUNT_UNVERIFIED' : 'PROVIDER_ACCESS_DENIED',
          403,
          ...(upstreamStatusCode ? [{ upstreamStatusCode }] : [])
        );
      }

      if (response.status === 402 || upstreamStatusCode === 40200 || upstreamStatusCode === 40202) {
        throw createProviderError(
          upstreamMessage || 'DataForSEO account balance is insufficient to execute keyword research.',
          'PROVIDER_INSUFFICIENT_FUNDS',
          402,
          ...(upstreamStatusCode ? [{ upstreamStatusCode }] : [])
        );
      }

      if (response.status === 429 || upstreamStatusCode === 42900) {
        throw createProviderError(
          upstreamMessage || 'DataForSEO rate limit exceeded. Please wait before retrying.',
          'PROVIDER_RATE_LIMIT',
          429,
          ...(upstreamStatusCode ? [{ upstreamStatusCode }] : [])
        );
      }

      throw createProviderError(
        `DataForSEO HTTP ${response.status}${upstreamStatusCode ? ` (${upstreamStatusCode})` : ''}: ${upstreamMessage || rawText || response.statusText}`,
        'PROVIDER_HTTP_ERROR',
        response.status >= 400 && response.status < 600 ? response.status : 502,
        ...(upstreamStatusCode ? [{ upstreamStatusCode }] : [])
      );
    }

    const data = await response.json();
    return this._validateResponsePayload(data);
  }

  _validateResponsePayload(rawResponse) {
    if (!rawResponse || typeof rawResponse !== 'object') {
      throw createProviderError('DataForSEO returned an invalid JSON response.', 'PROVIDER_API_ERROR', 502);
    }

    if (rawResponse.status_code && rawResponse.status_code !== 20000) {
      if (rawResponse.status_code === 40100) {
        throw createProviderError(
          'DataForSEO authentication failed. Please verify DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD.',
          'PROVIDER_AUTH_FAILED',
          401,
          { upstreamStatusCode: rawResponse.status_code }
        );
      }
      if (rawResponse.status_code === 40104) {
        throw createProviderError(
          'DataForSEO account verification required before using the API (40104). Complete verification in your DataForSEO dashboard.',
          'PROVIDER_ACCOUNT_UNVERIFIED',
          403,
          { upstreamStatusCode: rawResponse.status_code }
        );
      }
      if (rawResponse.status_code === 40300 || rawResponse.status_code === 40301) {
        throw createProviderError(
          rawResponse.status_message || 'DataForSEO access denied (IP restriction or insufficient permissions).',
          'PROVIDER_ACCESS_DENIED',
          403,
          { upstreamStatusCode: rawResponse.status_code }
        );
      }
      if (rawResponse.status_code === 40200 || rawResponse.status_code === 40202) {
        throw createProviderError(
          rawResponse.status_message || 'DataForSEO account funds insufficient.',
          'PROVIDER_INSUFFICIENT_FUNDS',
          402,
          { upstreamStatusCode: rawResponse.status_code }
        );
      }
      if (rawResponse.status_code === 42900) {
        throw createProviderError(
          rawResponse.status_message || 'DataForSEO API rate limit exceeded.',
          'PROVIDER_RATE_LIMIT',
          429,
          { upstreamStatusCode: rawResponse.status_code }
        );
      }
      throw createProviderError(
        `DataForSEO error (${rawResponse.status_code}): ${rawResponse.status_message || 'Provider error'}`,
        'PROVIDER_API_ERROR',
        502,
        { upstreamStatusCode: rawResponse.status_code }
      );
    }

    const task = rawResponse.tasks?.[0];
    if (!task) {
      throw createProviderError('DataForSEO returned no task result.', 'PROVIDER_API_ERROR', 502);
    }

    if (task.status_code && task.status_code !== 20000) {
      if (task.status_code === 40200 || task.status_code === 40202) {
        throw createProviderError(
          task.status_message || 'DataForSEO balance insufficient.',
          'PROVIDER_INSUFFICIENT_FUNDS',
          402
        );
      }
      if (task.status_code === 42900) {
        throw createProviderError(
          task.status_message || 'DataForSEO rate limit exceeded.',
          'PROVIDER_RATE_LIMIT',
          429
        );
      }
      throw createProviderError(
        `DataForSEO task failed (${task.status_code}): ${task.status_message || 'Task error'}`,
        'PROVIDER_TASK_ERROR',
        400
      );
    }

    return rawResponse;
  }

  /**
   * Normalize raw DataForSEO suggestion item strictly without fabricating missing metrics.
   */
  normalizeSuggestionItem(item, normalizedSeeds = []) {
    if (!item || typeof item.keyword !== 'string' || !item.keyword.trim()) {
      return null;
    }

    const keyword = item.keyword.trim();
    const normalizedKeyword = normalizeKeywordText(keyword);
    const info = item.keyword_info || {};
    const props = item.keyword_properties || {};
    const intentInfo = item.search_intent_info || {};
    const rawSerp = item.serp_info || null;

    const serpItemTypes = Array.isArray(rawSerp?.serp_item_types)
      ? rawSerp.serp_item_types.filter((t) => typeof t === 'string' && t.trim())
      : [];

    const serpInfo = rawSerp
      ? {
          seResultsCount: toFiniteNumberOrNull(rawSerp.se_results_count),
          serpItemTypes,
          hasFeaturedSnippet:
            serpItemTypes.length > 0 ? serpItemTypes.includes('featured_snippet') : null,
          lastUpdatedTime:
            typeof rawSerp.last_updated_time === 'string' ? rawSerp.last_updated_time : null
        }
      : null;

    const monthlySearches = Array.isArray(info.monthly_searches)
      ? info.monthly_searches
          .filter(
            (m) =>
              m &&
              typeof m.year === 'number' &&
              typeof m.month === 'number'
          )
          .slice(0, 12)
          .map((m) => ({
            year: m.year,
            month: m.month,
            searchVolume: toFiniteNumberOrNull(m.search_volume)
          }))
      : [];

    const rawDifficulty =
      toFiniteNumberOrNull(props.keyword_difficulty) ??
      toFiniteNumberOrNull(item.keyword_difficulty);

    const searchIntent =
      typeof intentInfo.main_intent === 'string' && intentInfo.main_intent.trim()
        ? intentInfo.main_intent.trim().toLowerCase()
        : null;

    const secondaryIntents = Array.isArray(intentInfo.foreign_intent)
      ? intentInfo.foreign_intent
          .filter((v) => typeof v === 'string' && v.trim())
          .map((v) => v.trim().toLowerCase())
      : [];

    const competitionLevel =
      typeof info.competition_level === 'string' && info.competition_level.trim()
        ? info.competition_level.trim().toUpperCase()
        : null;

    return {
      keyword,
      normalizedKeyword,
      searchVolume: toFiniteNumberOrNull(info.search_volume),
      keywordDifficulty: rawDifficulty,
      cpc: toFiniteNumberOrNull(info.cpc),
      competition: toFiniteNumberOrNull(info.competition),
      competitionLevel,
      searchIntent,
      secondaryIntents,
      relatedKeywords: [],
      serpInfo,
      monthlySearches,
      relevanceScore: computeSeedRelevance(keyword, normalizedSeeds),
      isSeedMatch: normalizedSeeds.includes(normalizedKeyword)
    };
  }

  /**
   * Research keyword suggestions for one or more seed keywords using DataForSEO Labs v3.
   */
  async searchKeywords({
    seedKeywords = [],
    locationCode = 2840,
    language = 'en',
    limit = 50,
    fetchImpl = globalThis.fetch
  }) {
    if (!this.isConfigured()) {
      throw createProviderError(
        'DataForSEO credentials are not configured. Set DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD on the server.',
        'PROVIDER_UNCONFIGURED',
        503,
        { missingEnvVars: ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'] }
      );
    }

    const cleanedSeeds = Array.from(
      new Set(
        (Array.isArray(seedKeywords) ? seedKeywords : [])
          .map((s) => String(s || '').trim())
          .filter(Boolean)
      )
    ).slice(0, 5);

    if (cleanedSeeds.length === 0) {
      throw createProviderError('At least one valid seed keyword is required.', 'INVALID_INPUT', 400);
    }

    const normalizedSeeds = cleanedSeeds.map(normalizeKeywordText);
    const perSeedLimit = Math.max(10, Math.min(100, Math.ceil(limit / cleanedSeeds.length)));

    const mergedByKeyword = new Map();
    let totalApiCost = 0;
    let hasApiCost = false;

    for (const seed of cleanedSeeds) {
      const payload = [
        {
          keyword: seed,
          location_code: locationCode,
          language_code: language,
          include_seed_keyword: true,
          include_serp_info: true,
          limit: perSeedLimit
        }
      ];

      const rawResponse = await this._postLiveTask(payload, fetchImpl);
      if (typeof rawResponse.cost === 'number' && Number.isFinite(rawResponse.cost)) {
        totalApiCost += rawResponse.cost;
        hasApiCost = true;
      }

      const task = rawResponse.tasks?.[0];
      const resultBlock = task?.result?.[0];
      const items = Array.isArray(resultBlock?.items) ? resultBlock.items : [];
      const seedEntry = resultBlock?.seed_keyword_data
        ? this.normalizeSuggestionItem(resultBlock.seed_keyword_data, normalizedSeeds)
        : null;

      if (seedEntry && !mergedByKeyword.has(seedEntry.normalizedKeyword)) {
        mergedByKeyword.set(seedEntry.normalizedKeyword, seedEntry);
      }

      const peerKeywords = [];
      for (const rawItem of items) {
        const normalized = this.normalizeSuggestionItem(rawItem, normalizedSeeds);
        if (!normalized) continue;
        peerKeywords.push(normalized.keyword);
        if (!mergedByKeyword.has(normalized.normalizedKeyword)) {
          mergedByKeyword.set(normalized.normalizedKeyword, normalized);
        }
      }

      // Attach sibling suggestions returned by the provider as related keywords
      for (const peer of peerKeywords) {
        const key = normalizeKeywordText(peer);
        const existing = mergedByKeyword.get(key);
        if (existing) {
          existing.relatedKeywords = peerKeywords
            .filter((k) => normalizeKeywordText(k) !== key)
            .slice(0, 6);
        }
      }
    }

    const results = Array.from(mergedByKeyword.values())
      .sort((a, b) => {
        if (a.isSeedMatch !== b.isSeedMatch) return a.isSeedMatch ? -1 : 1;
        return (b.searchVolume ?? -1) - (a.searchVolume ?? -1);
      })
      .slice(0, limit);

    return {
      provider: this.id,
      providerName: this.name,
      keywords: results,
      totalCount: results.length,
      apiCost: hasApiCost ? Number(totalApiCost.toFixed(6)) : null
    };
  }
}

export const dataForSeoKeywordProvider = new DataForSeoKeywordProvider();
