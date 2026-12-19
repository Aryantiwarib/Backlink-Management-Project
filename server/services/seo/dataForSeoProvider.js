/**
 * DataForSEO External SEO Data Provider
 *
 * Implements direct HTTP integration with the official DataForSEO Backlinks API v3.
 * Official Docs: https://docs.dataforseo.com/v3/backlinks/summary/live/
 */
import { normalizeDomain, extractDomainFromUrl } from './mozProvider.js';

const PLACEHOLDER_CREDENTIAL_PATTERNS = [
  /^your_dataforseo_/i,
  /^your_login/i,
  /^your_email/i,
  /^your_api_password/i,
  /^your_password/i,
  /^changeme$/i,
  /^placeholder$/i
];

function isValidCredentialValue(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !PLACEHOLDER_CREDENTIAL_PATTERNS.some((rx) => rx.test(trimmed));
}

function createProviderError(message, code, status = 500, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function mapDataForSeoStatusCode(statusCode, statusMessage, fallbackCode = 'PROVIDER_API_ERROR') {
  const numeric = Number(statusCode);
  const cleanMessage = String(statusMessage || '').trim();

  if (numeric === 40100 || numeric === 40101) {
    return createProviderError(
      'DataForSEO authentication failed. Please verify DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD.',
      'PROVIDER_AUTH_FAILED',
      401,
      { providerStatusCode: numeric }
    );
  }

  if (numeric === 40202 || numeric === 40102) {
    return createProviderError(
      'DataForSEO rate limit exceeded. Please wait before sending another request.',
      'PROVIDER_RATE_LIMIT',
      429,
      { providerStatusCode: numeric }
    );
  }

  if (numeric === 40200 || numeric === 40201 || numeric === 40203 || numeric === 40204) {
    return createProviderError(
      cleanMessage || 'DataForSEO account has insufficient balance/credits to complete this request.',
      'PROVIDER_INSUFFICIENT_FUNDS',
      402,
      { providerStatusCode: numeric }
    );
  }

  if (numeric >= 40300 && numeric < 40400) {
    return createProviderError(
      `DataForSEO access denied (${numeric}): ${cleanMessage || 'Verify DataForSEO Backlinks API access.'}`,
      'PROVIDER_FORBIDDEN',
      403,
      { providerStatusCode: numeric }
    );
  }

  const httpStatus = numeric >= 50000 ? 502 : 400;
  return createProviderError(
    `DataForSEO error${numeric ? ` (${numeric})` : ''}: ${cleanMessage || 'Unrecognized error from provider'}`,
    fallbackCode,
    httpStatus,
    { providerStatusCode: numeric || null }
  );
}

function parseValidDateOrNull(rawDate) {
  if (!rawDate) return null;
  const parsed = new Date(rawDate);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export class DataForSeoProvider {
  constructor() {
    this.name = 'DataForSEO';
    this.id = 'dataforseo';
    this.apiBase = 'https://api.dataforseo.com/v3';
    this.timeoutMs = 12000; // 12 seconds timeout
  }

  /**
   * Check if non-placeholder credentials are configured in environment variables
   */
  isConfigured() {
    return (
      isValidCredentialValue(process.env.DATAFORSEO_LOGIN) &&
      isValidCredentialValue(process.env.DATAFORSEO_PASSWORD)
    );
  }

  /**
   * Get provider configuration status and metadata
   */
  getStatus() {
    const configured = this.isConfigured();
    const missingEnvVars = [];
    if (!isValidCredentialValue(process.env.DATAFORSEO_LOGIN)) {
      missingEnvVars.push('DATAFORSEO_LOGIN');
    }
    if (!isValidCredentialValue(process.env.DATAFORSEO_PASSWORD)) {
      missingEnvVars.push('DATAFORSEO_PASSWORD');
    }

    return {
      provider: this.name,
      id: this.id,
      configured,
      authMethod: 'HTTP Basic Auth',
      costModel: 'Pay-per-request (~$0.02 to $0.05 per Live summary call)',
      apiBase: this.apiBase,
      docsUrl: 'https://docs.dataforseo.com/v3/backlinks/summary/live/',
      supportedMetrics: [
        'totalBacklinks',
        'referringDomains',
        'domainRank',
        'domainRating',
        'referringMainDomains',
        'referringIps',
        'referringSubnets',
        'dofollowBacklinks',
        'nofollowBacklinks',
        'brokenBacklinks',
        'brokenPages',
        'spamScore',
        'crawledPages'
      ],
      unsupportedMetrics: [
        'pageAuthority',
        'newBacklinks',
        'lostBacklinks'
      ],
      missingEnvVars,
      attribution: 'Data provided by DataForSEO Backlinks API v3'
    };
  }

  /**
   * Generate Basic Auth header
   */
  getAuthHeader() {
    if (!this.isConfigured()) {
      throw createProviderError(
        'SEO Data Provider (DataForSEO) is not configured. Please set valid DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD environment variables.',
        'PROVIDER_UNCONFIGURED',
        503,
        {
          setup: {
            provider: 'DataForSEO',
            requiredEnvVars: ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'],
            signupUrl: 'https://app.dataforseo.com/register',
            docsUrl: 'https://docs.dataforseo.com/v3/backlinks/summary/live/'
          }
        }
      );
    }
    const login = process.env.DATAFORSEO_LOGIN.trim();
    const password = process.env.DATAFORSEO_PASSWORD.trim();
    const token = Buffer.from(`${login}:${password}`).toString('base64');
    return `Basic ${token}`;
  }

  /**
   * Execute an authenticated POST request against DataForSEO v3 with 12s timeout and typed error handling
   */
  async postJson(path, payload, cleanDomain) {
    const authHeader = this.getAuthHeader();
    const endpoint = `${this.apiBase}${path}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (fetchError) {
      if (fetchError?.name === 'AbortError') {
        throw createProviderError(
          `DataForSEO request timed out after ${this.timeoutMs / 1000}s while querying ${cleanDomain}.`,
          'PROVIDER_TIMEOUT',
          504
        );
      }
      throw createProviderError(
        `Network failure communicating with DataForSEO: ${fetchError?.message || 'Network error'}`,
        'PROVIDER_NETWORK_ERROR',
        502
      );
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      let parsedBody = null;
      try {
        parsedBody = rawText ? JSON.parse(rawText) : null;
      } catch (_) {
        parsedBody = null;
      }
      const upstreamMessage =
        parsedBody?.status_message ||
        parsedBody?.tasks?.[0]?.status_message ||
        parsedBody?.message ||
        rawText ||
        response.statusText;

      if (response.status === 401) {
        throw createProviderError(
          'DataForSEO authentication failed. Please verify DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in server environment configuration.',
          'PROVIDER_AUTH_FAILED',
          401
        );
      }

      if (response.status === 402) {
        throw createProviderError(
          'DataForSEO account has insufficient balance/credits to complete this request.',
          'PROVIDER_INSUFFICIENT_FUNDS',
          402
        );
      }

      if (response.status === 403) {
        throw createProviderError(
          `DataForSEO access denied (HTTP 403): ${String(upstreamMessage || 'Forbidden').slice(0, 240)}. Check DataForSEO Backlinks API subscription or IP restrictions.`,
          'PROVIDER_FORBIDDEN',
          403
        );
      }

      if (response.status === 429) {
        throw createProviderError(
          'DataForSEO rate limit exceeded. Please wait a moment before sending another request.',
          'PROVIDER_RATE_LIMIT',
          429
        );
      }

      throw createProviderError(
        `DataForSEO returned HTTP ${response.status}: ${String(upstreamMessage || 'Upstream HTTP error').slice(0, 240)}`,
        'PROVIDER_HTTP_ERROR',
        response.status
      );
    }

    try {
      return await response.json();
    } catch (_) {
      throw createProviderError(
        'DataForSEO returned an unreadable JSON response.',
        'PROVIDER_INVALID_RESPONSE',
        502
      );
    }
  }

  /**
   * Validate DataForSEO envelope and return primary task object
   */
  extractValidatedTask(rawResponse) {
    if (!rawResponse || typeof rawResponse !== 'object') {
      throw createProviderError(
        'DataForSEO returned an empty or invalid response envelope.',
        'PROVIDER_INVALID_RESPONSE',
        502
      );
    }

    if (rawResponse.status_code && rawResponse.status_code !== 20000) {
      throw mapDataForSeoStatusCode(
        rawResponse.status_code,
        rawResponse.status_message,
        'PROVIDER_API_ERROR'
      );
    }

    const task = rawResponse.tasks?.[0];
    if (!task || typeof task !== 'object') {
      throw createProviderError(
        'DataForSEO returned an empty task payload.',
        'PROVIDER_TASK_ERROR',
        502
      );
    }

    if (task.status_code && task.status_code !== 20000) {
      throw mapDataForSeoStatusCode(
        task.status_code,
        task.status_message,
        'PROVIDER_TASK_ERROR'
      );
    }

    return task;
  }

  /**
   * Fetch live backlink and domain summary from DataForSEO
   * @param {string} domain - Target domain or URL (e.g. "example.com")
   * @returns {Promise<Object>} Normalized SEO metrics
   */
  async fetchBacklinkSummary(domain) {
    const cleanDomain = normalizeDomain(domain);
    if (!cleanDomain) {
      throw createProviderError(
        'A valid domain is required to fetch SEO metrics.',
        'INVALID_DOMAIN',
        400
      );
    }

    const payload = [
      {
        target: cleanDomain,
        internal_list_limit: 10,
        include_subdomains: true
      }
    ];

    const data = await this.postJson('/backlinks/summary/live', payload, cleanDomain);
    return this.normalizeBacklinkSummaryResponse(cleanDomain, data);
  }

  /**
   * Normalize DataForSEO raw summary response into our canonical Linkora schema
   */
  normalizeBacklinkSummaryResponse(domain, rawResponse) {
    const cleanDomain = normalizeDomain(domain) || String(domain || '').trim().toLowerCase();
    const task = this.extractValidatedTask(rawResponse);

    const result = task.result?.[0];
    const summary = result?.items?.[0] || {};

    const rawRank = typeof summary.rank === 'number' ? summary.rank : null;
    // DataForSEO rank is on a 0-1000 scale; compute a 0-100 normalized domain rating
    const domainRating = rawRank !== null ? Math.round(rawRank / 10) : null;

    const attributes = summary.referring_links_attributes || {};

    const metrics = {
      totalBacklinks: typeof summary.backlinks === 'number' ? summary.backlinks : null,
      referringDomains: typeof summary.referring_domains === 'number' ? summary.referring_domains : null,
      domainRating,
      domainAuthority: domainRating,
      pageAuthority: null,
      rawRank,
      referringMainDomains: typeof summary.referring_main_domains === 'number' ? summary.referring_main_domains : null,
      referringIps: typeof summary.referring_ips === 'number' ? summary.referring_ips : null,
      referringSubnets: typeof summary.referring_subnets === 'number' ? summary.referring_subnets : null,
      dofollowBacklinks: typeof attributes.dofollow === 'number' ? attributes.dofollow : null,
      nofollowBacklinks: typeof attributes.nofollow === 'number' ? attributes.nofollow : null,
      brokenBacklinks: typeof summary.broken_backlinks === 'number' ? summary.broken_backlinks : null,
      brokenPages: typeof summary.broken_pages === 'number' ? summary.broken_pages : null,
      spamScore: typeof summary.backlinks_spam_score === 'number' ? Math.round(summary.backlinks_spam_score) : null,
      crawledPages: typeof summary.crawled_pages === 'number' ? summary.crawled_pages : null,
      newBacklinks: null,
      lostBacklinks: null
    };

    const availability = {
      totalBacklinks: metrics.totalBacklinks !== null,
      referringDomains: metrics.referringDomains !== null,
      domainRating: metrics.domainRating !== null,
      domainAuthority: metrics.domainAuthority !== null,
      pageAuthority: false,
      rawRank: metrics.rawRank !== null,
      referringMainDomains: metrics.referringMainDomains !== null,
      referringIps: metrics.referringIps !== null,
      referringSubnets: metrics.referringSubnets !== null,
      dofollowBacklinks: metrics.dofollowBacklinks !== null,
      nofollowBacklinks: metrics.nofollowBacklinks !== null,
      brokenBacklinks: metrics.brokenBacklinks !== null,
      brokenPages: metrics.brokenPages !== null,
      spamScore: metrics.spamScore !== null,
      crawledPages: metrics.crawledPages !== null,
      newBacklinks: false,
      lostBacklinks: false
    };

    return {
      success: true,
      domain: cleanDomain,
      provider: this.name,
      providerId: this.id,
      cost: task.cost ?? rawResponse.cost ?? null,
      data: metrics,
      availability,
      attribution: 'Data provided by DataForSEO Backlinks API v3',
      fetchedAt: new Date().toISOString()
    };
  }

  /**
   * Fetch individual backlinks from DataForSEO v3 Backlinks endpoint
   * POST https://api.dataforseo.com/v3/backlinks/backlinks/live
   */
  async fetchBacklinks(domain, { limit = 25 } = {}) {
    const cleanDomain = normalizeDomain(domain);
    if (!cleanDomain) {
      throw createProviderError(
        'A valid domain is required to fetch backlinks.',
        'INVALID_DOMAIN',
        400
      );
    }

    const payload = [
      {
        target: cleanDomain,
        limit: Math.min(Math.max(1, Number(limit) || 25), 50),
        mode: 'as_is'
      }
    ];

    const raw = await this.postJson('/backlinks/backlinks/live', payload, cleanDomain);
    return this.normalizeBacklinksResponse(cleanDomain, raw);
  }

  /**
   * Normalize DataForSEO Backlinks API v3 row items into Linkora canonical backlink records
   */
  normalizeBacklinksResponse(domain, rawResponse) {
    const cleanDomain = normalizeDomain(domain) || String(domain || '').trim().toLowerCase();
    const task = this.extractValidatedTask(rawResponse);
    const items = task.result?.[0]?.items;
    if (!Array.isArray(items) || items.length === 0) {
      return [];
    }

    return items
      .map((item) => {
        if (!item || typeof item !== 'object') return null;

        const rawSource = typeof item.url_from === 'string' ? item.url_from.trim() : '';
        if (!rawSource) return null;

        const sourceUrl =
          rawSource.startsWith('http://') || rawSource.startsWith('https://')
            ? rawSource
            : `https://${rawSource}`;

        const rawTarget =
          typeof item.url_to === 'string' && item.url_to.trim()
            ? item.url_to.trim()
            : `https://${cleanDomain}`;
        const targetUrl =
          rawTarget.startsWith('http://') || rawTarget.startsWith('https://')
            ? rawTarget
            : `https://${rawTarget}`;

        const sourceDomain = (
          normalizeDomain(item.domain_from) ||
          extractDomainFromUrl(sourceUrl)
        ).toLowerCase();

        const rawDomainRank =
          typeof item.domain_from_rank === 'number'
            ? item.domain_from_rank
            : typeof item.rank === 'number'
              ? item.rank
              : null;

        const sourceDomainAuthority =
          rawDomainRank !== null ? Math.round(rawDomainRank / 10) : null;

        const sourcePageAuthority =
          typeof item.page_from_rank === 'number'
            ? Math.round(item.page_from_rank / 10)
            : null;

        const linkType =
          typeof item.dofollow === 'boolean'
            ? item.dofollow
              ? 'dofollow'
              : 'nofollow'
            : 'unknown';

        return {
          sourceUrl,
          sourceDomain,
          targetUrl,
          anchorText: typeof item.anchor === 'string' ? item.anchor.trim() : '',
          linkType,
          sourceDomainAuthority,
          sourcePageAuthority,
          firstSeen: parseValidDateOrNull(item.first_seen),
          lastSeen: parseValidDateOrNull(item.last_seen),
          provider: this.id,
          meta: {
            isBroken: Boolean(item.is_broken),
            sourceTitle: typeof item.page_from_title === 'string' ? item.page_from_title.trim() : '',
            spamScore:
              typeof item.backlink_spam_score === 'number'
                ? Math.round(item.backlink_spam_score)
                : null,
            nofollow: typeof item.dofollow === 'boolean' ? !item.dofollow : null
          }
        };
      })
      .filter((b) => b && b.sourceUrl && b.targetUrl);
  }
}

export const dataForSeoProvider = new DataForSeoProvider();
