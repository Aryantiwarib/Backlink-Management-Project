import { dataForSeoProvider } from './dataForSeoProvider.js';
import { mozProvider, normalizeDomain } from './mozProvider.js';
import { seoCache } from './cacheService.js';

// Cooldown map to avoid rapid double-clicking charges/rate limits (`<provider>:<domain>` -> timestamp)
const requestCooldownMap = new Map();
const COOLDOWN_MS = 15000; // 15 seconds cooldown per provider & domain for non-cached live fetches
const CACHE_TTL_SECONDS = 3600; // 1 hour

const NON_FALLBACK_ERROR_CODES = new Set([
  'PROVIDER_UNCONFIGURED',
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_FORBIDDEN',
  'INVALID_DOMAIN',
  'RATE_LIMIT_COOLDOWN'
]);

/**
 * Determine active provider based on environment variable SEO_PROVIDER (default: 'dataforseo')
 */
export const getActiveProvider = () => {
  const providerType = (process.env.SEO_PROVIDER || 'dataforseo').toLowerCase().trim();
  if (providerType === 'moz') {
    return mozProvider;
  }
  return dataForSeoProvider;
};

export function isMozFallbackEnabled() {
  return String(process.env.SEO_ALLOW_MOZ_FALLBACK || 'false').trim().toLowerCase() === 'true';
}

function shouldAttemptMozFallback(activeProvider, err) {
  if (!activeProvider || activeProvider.id !== 'dataforseo') return false;
  if (!isMozFallbackEnabled()) return false;
  if (!mozProvider.isConfigured()) return false;
  if (NON_FALLBACK_ERROR_CODES.has(err?.code)) return false;
  if (err?.status === 401 || err?.status === 403) return false;
  return true;
}

function enforceProviderCooldown(providerId, normalizedDomain) {
  const cooldownKey = `${providerId}:${normalizedDomain}`;
  const lastFetch = requestCooldownMap.get(cooldownKey);
  if (lastFetch && Date.now() - lastFetch < COOLDOWN_MS) {
    const waitSeconds = Math.ceil((COOLDOWN_MS - (Date.now() - lastFetch)) / 1000);
    const err = new Error(
      `Rate safeguard active: You requested metrics for "${normalizedDomain}" via ${providerId} recently. Please wait ${waitSeconds}s before requesting a live refresh.`
    );
    err.code = 'RATE_LIMIT_COOLDOWN';
    err.status = 429;
    throw err;
  }
  requestCooldownMap.set(cooldownKey, Date.now());
}

export class SeoService {
  /**
   * Resolve active provider dynamically
   */
  get provider() {
    return getActiveProvider();
  }

  /**
   * Reset internal cooldown tracker (for test isolation)
   */
  clearCooldowns() {
    requestCooldownMap.clear();
  }

  /**
   * Get provider integration status
   */
  getProviderStatus() {
    const activeProvider = this.provider;
    const status = activeProvider.getStatus();
    const fallbackEnabled = isMozFallbackEnabled();
    const fallbackConfigured = mozProvider.isConfigured();

    return {
      activeProvider: activeProvider.id,
      availableProviders: ['dataforseo', 'moz'],
      fallbackEnabled,
      fallbackConfigured,
      fallbackProvider:
        activeProvider.id === 'dataforseo' && fallbackEnabled ? 'moz' : null,
      ...status,
      cacheStats: seoCache.getStats(),
      cooldownSeconds: COOLDOWN_MS / 1000
    };
  }

  /**
   * Fetch backlink summary with provider-scoped caching, cooldown, and optional Moz fallback
   * @param {string} domain - Target domain
   * @param {Object} options - { forceRefresh: boolean }
   */
  async getBacklinkSummary(domain, { forceRefresh = false } = {}) {
    const activeProvider = this.provider;
    const cleanDomain = normalizeDomain(domain) || String(domain || '').toLowerCase().trim();
    const cacheKey = `seo:summary:${activeProvider.id}:${cleanDomain}`;

    // 1. Check in-memory cache if not forced
    if (!forceRefresh) {
      const cached = seoCache.get(cacheKey);
      if (cached) {
        return {
          ...cached,
          cached: true
        };
      }
    }

    // 2. Provider-specific cooldown check when not bypassing cache
    if (!forceRefresh) {
      enforceProviderCooldown(activeProvider.id, cleanDomain);
    } else {
      requestCooldownMap.set(`${activeProvider.id}:${cleanDomain}`, Date.now());
    }

    // 3. Request from active external provider (with optional controlled Moz fallback)
    let result;
    try {
      result = await activeProvider.fetchBacklinkSummary(cleanDomain);
    } catch (primaryErr) {
      if (!shouldAttemptMozFallback(activeProvider, primaryErr)) {
        throw primaryErr;
      }

      console.warn(
        `[SeoService] DataForSEO summary failed (${primaryErr.code || primaryErr.status}); falling back to Moz for ${cleanDomain}: ${primaryErr.message}`
      );
      requestCooldownMap.set(`moz:${cleanDomain}`, Date.now());
      const fallbackResult = await mozProvider.fetchBacklinkSummary(cleanDomain);
      result = {
        ...fallbackResult,
        fallbackUsed: true,
        primaryProviderId: activeProvider.id,
        fallbackReason: primaryErr.code || primaryErr.message
      };

      const mozCacheKey = `seo:summary:moz:${cleanDomain}`;
      seoCache.set(mozCacheKey, result, CACHE_TTL_SECONDS);

      return {
        ...result,
        cached: false
      };
    }

    // 4. Save to provider-scoped in-memory cache (TTL: 1 hour)
    seoCache.set(cacheKey, result, CACHE_TTL_SECONDS);

    return {
      ...result,
      cached: false
    };
  }

  /**
   * Get domain overview metrics
   */
  async getOverview(domain, options = {}) {
    const summary = await this.getBacklinkSummary(domain, options);
    const d = summary.data || {};
    const avail = summary.availability || {};

    const hasDofollowRatio =
      typeof d.totalBacklinks === 'number' &&
      d.totalBacklinks > 0 &&
      typeof d.dofollowBacklinks === 'number';

    const dofollowRatio = hasDofollowRatio
      ? Math.round((d.dofollowBacklinks / d.totalBacklinks) * 100)
      : null;

    const domainAuthority = d.domainAuthority ?? d.domainRating ?? null;
    const pageAuthority = d.pageAuthority ?? null;

    return {
      success: true,
      domain: summary.domain || domain,
      provider: summary.provider,
      providerId: summary.providerId,
      cached: summary.cached,
      ...(summary.fallbackUsed && {
        fallbackUsed: true,
        primaryProviderId: summary.primaryProviderId,
        fallbackReason: summary.fallbackReason
      }),
      cost: summary.cost,
      attribution: summary.attribution,
      fetchedAt: summary.fetchedAt,
      data: {
        totalBacklinks: d.totalBacklinks ?? null,
        referringDomains: d.referringDomains ?? null,
        domainAuthority,
        pageAuthority,
        domainRating: domainAuthority,
        rawRank: d.rawRank ?? null,
        dofollowBacklinks: d.dofollowBacklinks ?? null,
        nofollowBacklinks: d.nofollowBacklinks ?? null,
        dofollowRatio,
        brokenBacklinks: d.brokenBacklinks ?? null,
        crawledPages: d.crawledPages ?? null,
        spamScore: d.spamScore ?? null
      },
      availability: {
        totalBacklinks: Boolean(avail.totalBacklinks),
        referringDomains: Boolean(avail.referringDomains),
        domainAuthority: Boolean(avail.domainAuthority ?? avail.domainRating),
        pageAuthority: Boolean(avail.pageAuthority ?? false),
        domainRating: Boolean(avail.domainRating),
        dofollowBacklinks: Boolean(avail.dofollowBacklinks ?? false),
        nofollowBacklinks: Boolean(avail.nofollowBacklinks ?? false),
        dofollowRatio: hasDofollowRatio,
        brokenBacklinks: Boolean(avail.brokenBacklinks),
        crawledPages: Boolean(avail.crawledPages ?? false),
        spamScore: Boolean(avail.spamScore)
      }
    };
  }

  /**
   * Get domain-level metrics
   */
  async getDomainMetrics(domain, options = {}) {
    const summary = await this.getBacklinkSummary(domain, options);
    const d = summary.data || {};
    const avail = summary.availability || {};

    const domainAuthority = d.domainAuthority ?? d.domainRating ?? null;

    return {
      success: true,
      domain: summary.domain || domain,
      provider: summary.provider,
      providerId: summary.providerId,
      cached: summary.cached,
      attribution: summary.attribution,
      fetchedAt: summary.fetchedAt,
      data: {
        domainAuthority,
        pageAuthority: d.pageAuthority ?? null,
        domainRating: domainAuthority,
        rawRank: d.rawRank ?? null,
        referringMainDomains: d.referringMainDomains ?? null,
        referringIps: d.referringIps ?? null,
        referringSubnets: d.referringSubnets ?? null,
        crawledPages: d.crawledPages ?? null,
        brokenPages: d.brokenPages ?? null
      },
      availability: {
        domainAuthority: Boolean(avail.domainAuthority ?? avail.domainRating),
        pageAuthority: Boolean(avail.pageAuthority ?? false),
        domainRating: Boolean(avail.domainRating),
        rawRank: Boolean(avail.rawRank),
        referringMainDomains: Boolean(avail.referringMainDomains),
        referringIps: Boolean(avail.referringIps),
        referringSubnets: Boolean(avail.referringSubnets),
        crawledPages: Boolean(avail.crawledPages),
        brokenPages: Boolean(avail.brokenPages)
      }
    };
  }

  /**
   * Fetch individual backlinks from active provider with provider-scoped caching & optional Moz fallback
   */
  async fetchBacklinks(domain, { limit = 25, forceRefresh = false } = {}) {
    const activeProvider = this.provider;
    if (typeof activeProvider.fetchBacklinks !== 'function') {
      return [];
    }

    const cleanDomain = normalizeDomain(domain) || String(domain || '').toLowerCase().trim();
    const safeLimit = Math.min(Math.max(1, Number(limit) || 25), 50);
    const cacheKey = `seo:links:${activeProvider.id}:${cleanDomain}:${safeLimit}`;

    if (!forceRefresh) {
      const cachedRows = seoCache.get(cacheKey);
      if (Array.isArray(cachedRows)) {
        return cachedRows.map((row) => ({ ...row, meta: row.meta ? { ...row.meta } : {} }));
      }
    }

    let rows;
    try {
      rows = await activeProvider.fetchBacklinks(cleanDomain, { limit: safeLimit });
    } catch (primaryErr) {
      if (!shouldAttemptMozFallback(activeProvider, primaryErr)) {
        throw primaryErr;
      }

      console.warn(
        `[SeoService] DataForSEO backlinks fetch failed (${primaryErr.code || primaryErr.status}); falling back to Moz for ${cleanDomain}: ${primaryErr.message}`
      );
      const fallbackRows = await mozProvider.fetchBacklinks(cleanDomain, { limit: safeLimit });
      const mozCacheKey = `seo:links:moz:${cleanDomain}:${safeLimit}`;
      if (Array.isArray(fallbackRows)) {
        seoCache.set(mozCacheKey, fallbackRows, CACHE_TTL_SECONDS);
      }
      return Array.isArray(fallbackRows) ? fallbackRows : [];
    }

    if (Array.isArray(rows)) {
      seoCache.set(cacheKey, rows, CACHE_TTL_SECONDS);
      return rows;
    }

    return [];
  }
}

export const seoService = new SeoService();
