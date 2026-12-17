import mongoose from 'mongoose';
import { google } from 'googleapis';
import SearchConsoleConnection, { GSC_CONNECTION_STATUSES } from '../../models/SearchConsoleConnection.js';
import SearchConsoleCache from '../../models/SearchConsoleCache.js';
import Website from '../../models/Website.js';
import { issueOAuthState } from '../oauthStateService.js';
import { encryptToken } from '../../utils/crypto.js';

export const GSC_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/webmasters.readonly'
]);

export const GSC_REPORTING_DELAY_DAYS = 2;
export const GSC_CACHE_TTL_MS = 60 * 60 * 1000;
export const GSC_MAX_CUSTOM_DAYS = 500;

export const GSC_DATE_RANGES = Object.freeze({
  '7d': 7,
  '28d': 28,
  '3m': 90,
  '6m': 180,
  custom: null
});

let googleFactoryOverride = null;

/**
 * Test-only hook to swap the Google API client module in automated tests.
 */
export function setSearchConsoleTestOverrides({ googleFactory = null } = {}) {
  googleFactoryOverride = typeof googleFactory === 'function' ? googleFactory : null;
}

function getGoogleModule() {
  return googleFactoryOverride ? googleFactoryOverride() : google;
}

function createServiceError(message, statusCode = 500, code = 'GSC_ERROR', extra = {}) {
  const err = new Error(message);
  err.status = statusCode;
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

export function classifyPropertyType(siteUrl) {
  return String(siteUrl || '').trim().startsWith('sc-domain:') ? 'domain' : 'url_prefix';
}

function extractComparableDomain(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('sc-domain:')) {
    return raw.slice('sc-domain:'.length).replace(/^www\./, '').replace(/\/+$/, '');
  }
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return parsed.hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return raw.replace(/^www\./, '').split('/')[0];
  }
}

function formatUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

function parseIsoDateOnly(value) {
  const str = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return null;
  }
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

function addUtcDays(date, days) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/**
 * Resolves supported date ranges while honoring Google Search Console's ~2-day reporting delay.
 */
export function resolveSearchConsoleDateRange({
  range = '28d',
  startDate = null,
  endDate = null,
  now = new Date()
} = {}) {
  const normalizedRange = String(range || '28d').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(GSC_DATE_RANGES, normalizedRange)) {
    throw createServiceError(
      `Invalid date range '${range}'. Supported values: 7d, 28d, 3m, 6m, custom.`,
      400,
      'GSC_INVALID_DATE_RANGE'
    );
  }

  const utcToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dataAvailableThroughDate = addUtcDays(utcToday, -GSC_REPORTING_DELAY_DAYS);
  const dataAvailableThrough = formatUtcDate(dataAvailableThroughDate);
  const todayStr = formatUtcDate(utcToday);

  if (normalizedRange === 'custom') {
    const parsedStart = parseIsoDateOnly(startDate);
    const parsedEnd = parseIsoDateOnly(endDate);
    if (!parsedStart || !parsedEnd) {
      throw createServiceError(
        'Custom date range requires valid YYYY-MM-DD startDate and endDate values.',
        400,
        'GSC_INVALID_DATE_RANGE'
      );
    }
    if (parsedStart > parsedEnd) {
      throw createServiceError('startDate cannot be later than endDate.', 400, 'GSC_INVALID_DATE_RANGE');
    }
    if (parsedStart > utcToday) {
      throw createServiceError('startDate cannot be in the future.', 400, 'GSC_INVALID_DATE_RANGE');
    }

    const effectiveEnd = parsedEnd > utcToday ? utcToday : parsedEnd;
    const diffDays = Math.floor((effectiveEnd.getTime() - parsedStart.getTime()) / 86400000) + 1;
    if (diffDays > GSC_MAX_CUSTOM_DAYS) {
      throw createServiceError(
        `Custom date range cannot exceed ${GSC_MAX_CUSTOM_DAYS} days.`,
        400,
        'GSC_INVALID_DATE_RANGE'
      );
    }

    return {
      range: 'custom',
      startDate: formatUtcDate(parsedStart),
      endDate: formatUtcDate(effectiveEnd),
      today: todayStr,
      dataAvailableThrough,
      reportingDelayDays: GSC_REPORTING_DELAY_DAYS,
      isPartialWindow: effectiveEnd > dataAvailableThroughDate,
      days: diffDays
    };
  }

  const days = GSC_DATE_RANGES[normalizedRange];
  const resolvedEnd = dataAvailableThroughDate;
  const resolvedStart = addUtcDays(resolvedEnd, -(days - 1));

  return {
    range: normalizedRange,
    startDate: formatUtcDate(resolvedStart),
    endDate: formatUtcDate(resolvedEnd),
    today: todayStr,
    dataAvailableThrough,
    reportingDelayDays: GSC_REPORTING_DELAY_DAYS,
    isPartialWindow: false,
    days
  };
}

function extractGoogleApiErrorInfo(err) {
  const httpStatus = Number(err?.response?.status || err?.status || err?.code) || null;
  const rawErrField = err?.response?.data?.error;
  const errorObj = rawErrField && typeof rawErrField === 'object' ? rawErrField : null;
  const oauthError = typeof rawErrField === 'string' ? rawErrField.toLowerCase() : '';
  const googleStatus = errorObj?.status ? String(errorObj.status) : null;
  const apiErrors = Array.isArray(errorObj?.errors)
    ? errorObj.errors
    : Array.isArray(err?.errors)
      ? err.errors
      : [];
  const details = Array.isArray(errorObj?.details) ? errorObj.details : [];
  const reasons = [
    ...apiErrors.map((e) => e?.reason).filter(Boolean),
    ...details.map((d) => d?.reason).filter(Boolean)
  ].map((r) => String(r));
  const rawGoogleMessage = String(
    errorObj?.message ||
      apiErrors[0]?.message ||
      err?.response?.data?.error_description ||
      err?.message ||
      ''
  ).trim();
  // Strip bearer/token strings just in case a third-party message echoes a parameter
  const safeGoogleMessage = rawGoogleMessage
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 320);

  return {
    httpStatus,
    oauthError,
    googleStatus,
    reasons,
    reasonsLower: reasons.map((r) => r.toLowerCase()),
    safeGoogleMessage,
    rawMessageLower: safeGoogleMessage.toLowerCase()
  };
}

function mapGoogleApiError(err, fallbackMessage = 'Google Search Console request failed.') {
  if (err?.statusCode && err?.code) {
    return err;
  }

  const {
    httpStatus,
    oauthError,
    googleStatus,
    reasons,
    reasonsLower,
    safeGoogleMessage,
    rawMessageLower
  } = extractGoogleApiErrorInfo(err);

  if (httpStatus || googleStatus || reasons.length > 0 || oauthError) {
    console.error('[SearchConsoleService] Google API error:', {
      httpStatus,
      oauthError: oauthError || undefined,
      googleStatus: googleStatus || undefined,
      reasons: reasons.length ? reasons : undefined,
      message: safeGoogleMessage || undefined
    });
  }

  const hasReason = (...targets) => targets.some((t) => reasonsLower.includes(t.toLowerCase()));
  const safeDetails = {
    ...(googleStatus && { googleStatus }),
    ...(reasons.length > 0 && { reasons })
  };
  const extra = Object.keys(safeDetails).length > 0 ? { gscDetails: safeDetails } : {};

  if (
    oauthError === 'invalid_grant' ||
    rawMessageLower.includes('invalid_grant') ||
    httpStatus === 401 ||
    hasReason('authError', 'UNAUTHENTICATED')
  ) {
    return createServiceError(
      'Google Search Console authorization expired or was revoked. Please reconnect your Google account.',
      401,
      'GSC_TOKEN_REVOKED',
      extra
    );
  }

  if (
    httpStatus === 429 ||
    hasReason('rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded')
  ) {
    return createServiceError(
      'Google Search Console API rate limit reached. Please wait a few minutes and try again.',
      429,
      'GSC_RATE_LIMITED',
      extra
    );
  }

  if (
    hasReason('accessNotConfigured', 'SERVICE_DISABLED') ||
    rawMessageLower.includes('has not been used in project') ||
    (rawMessageLower.includes('search console api') && rawMessageLower.includes('disabled'))
  ) {
    return createServiceError(
      'Google Search Console API (searchconsole.googleapis.com) is not enabled in the Google Cloud Console project for this OAuth app. Enable it in Google Cloud Console and retry.',
      403,
      'GSC_API_NOT_ENABLED',
      extra
    );
  }

  if (
    hasReason('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') ||
    rawMessageLower.includes('insufficient authentication scopes') ||
    rawMessageLower.includes('insufficient permission')
  ) {
    return createServiceError(
      'Google account authorization does not include the required Search Console permission (webmasters.readonly). Disconnect and reconnect Google Search Console while checking the Search Console permission box.',
      403,
      'GSC_INSUFFICIENT_SCOPE',
      extra
    );
  }

  if (httpStatus === 403 || googleStatus === 'PERMISSION_DENIED' || hasReason('forbidden')) {
    const detailedSuffix =
      safeGoogleMessage && safeGoogleMessage.toLowerCase() !== 'forbidden'
        ? ` (${safeGoogleMessage})`
        : '';
    return createServiceError(
      `Access denied by Google Search Console for this property or account${detailedSuffix}.`,
      403,
      'GSC_FORBIDDEN',
      extra
    );
  }

  if (httpStatus === 400 || oauthError === 'invalid_request') {
    return createServiceError(
      safeGoogleMessage || fallbackMessage,
      400,
      'GSC_BAD_REQUEST',
      extra
    );
  }

  if (['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(String(err?.code || ''))) {
    return createServiceError(
      'Unable to reach Google Search Console APIs right now. Please try again shortly.',
      503,
      'GSC_UPSTREAM_UNAVAILABLE'
    );
  }

  return createServiceError(safeGoogleMessage || fallbackMessage, 502, 'GSC_API_ERROR', extra);
}

function normalizeMetricRow(row, keyField) {
  const clicks = Number(row?.clicks ?? 0);
  const impressions = Number(row?.impressions ?? 0);
  const ctr = typeof row?.ctr === 'number' ? row.ctr : impressions > 0 ? clicks / impressions : 0;
  const position = typeof row?.position === 'number' ? row.position : 0;
  return {
    [keyField]: Array.isArray(row?.keys) ? String(row.keys[0] || '') : '',
    clicks: Math.round(clicks),
    impressions: Math.round(impressions),
    ctr: Number(ctr.toFixed(6)),
    ctrPercent: Number((ctr * 100).toFixed(2)),
    position: Number(position.toFixed(2))
  };
}

class SearchConsoleService {
  isConfigured() {
    return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
  }

  getRedirectUri() {
    const explicitCallback =
      process.env.GOOGLE_SEARCH_CONSOLE_CALLBACK_URL?.trim() ||
      process.env.GOOGLE_GSC_CALLBACK_URL?.trim();
    if (explicitCallback) {
      return explicitCallback;
    }

    const rawBaseUrl =
      process.env.BACKEND_URL ||
      process.env.SERVER_URL ||
      process.env.VITE_BACKEND_URL ||
      `http://localhost:${process.env.PORT || 5002}`;

    return `${String(rawBaseUrl).replace(/\/+$/, '')}/api/gsc/connect/google/callback`;
  }

  getOAuth2Client() {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw createServiceError(
        'Google OAuth is not configured on this server (missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET).',
        503,
        'GSC_OAUTH_NOT_CONFIGURED'
      );
    }

    const googleMod = getGoogleModule();
    return new googleMod.auth.OAuth2(clientId, clientSecret, this.getRedirectUri());
  }

  async verifyOwnedWebsite(userId, websiteId) {
    if (!websiteId || !mongoose.Types.ObjectId.isValid(String(websiteId))) {
      throw createServiceError('Valid websiteId is required.', 400, 'INVALID_WEBSITE_ID');
    }
    const website = await Website.findOne({ _id: websiteId, userId });
    if (!website) {
      throw createServiceError('Website not found or access denied.', 404, 'WEBSITE_NOT_FOUND');
    }
    return website;
  }

  async generateAuthUrl(
    userId,
    returnTo = '/analytics?tab=search-console',
    { sessionBindingHash = null, websiteId = null } = {}
  ) {
    if (websiteId) {
      await this.verifyOwnedWebsite(userId, websiteId);
    }

    const oauth2Client = this.getOAuth2Client();
    const stateToken = await issueOAuthState({
      kind: 'gsc_state',
      userId,
      sessionBindingHash,
      returnTo
    });

    return oauth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: [...GSC_SCOPES],
      prompt: 'consent',
      include_granted_scopes: false,
      state: stateToken
    });
  }

  async handleOAuthCallback(code, userId) {
    if (!code || typeof code !== 'string') {
      throw createServiceError('Missing Google authorization code.', 400, 'GSC_MISSING_CODE');
    }
    if (!userId) {
      throw createServiceError('Missing user context for Search Console OAuth callback.', 401, 'UNAUTHORIZED');
    }

    const oauth2Client = this.getOAuth2Client();
    let tokens;
    try {
      const tokenResponse = await oauth2Client.getToken(code);
      tokens = tokenResponse?.tokens || {};
    } catch (err) {
      throw mapGoogleApiError(err, 'Failed to exchange Google Search Console authorization code.');
    }

    if (!tokens.access_token && !tokens.refresh_token) {
      throw createServiceError(
        'Google did not return valid OAuth credentials for Search Console.',
        502,
        'GSC_EMPTY_TOKENS'
      );
    }

    const grantedScopes = typeof tokens.scope === 'string'
      ? tokens.scope.split(/\s+/).map((s) => s.trim()).filter(Boolean)
      : [];

    if (
      grantedScopes.length > 0 &&
      !grantedScopes.includes('https://www.googleapis.com/auth/webmasters.readonly') &&
      !grantedScopes.includes('https://www.googleapis.com/auth/webmasters')
    ) {
      throw createServiceError(
        'Google Search Console read-only permission (webmasters.readonly) was not granted. Please reconnect and allow Search Console access.',
        403,
        'GSC_INSUFFICIENT_SCOPE'
      );
    }

    let connection = await SearchConsoleConnection.findOne({ userId }).select('+accessToken +refreshToken');
    if (!connection) {
      connection = new SearchConsoleConnection({ userId });
    }

    if (tokens.access_token) {
      connection.accessToken = encryptToken(tokens.access_token);
    }
    if (tokens.refresh_token) {
      connection.refreshToken = encryptToken(tokens.refresh_token);
    } else if (!connection.refreshToken) {
      // Clear warning flag in status while still allowing immediate session use if access_token exists
      connection.lastErrorCode = 'GSC_NO_REFRESH_TOKEN';
      connection.lastErrorMessage =
        'Offline refresh token was not granted; reconnect if authorization expires.';
    }

    if (tokens.expiry_date) {
      connection.tokenExpiry = new Date(tokens.expiry_date);
    } else if (tokens.expires_in) {
      connection.tokenExpiry = new Date(Date.now() + Number(tokens.expires_in) * 1000);
    } else {
      connection.tokenExpiry = new Date(Date.now() + 55 * 60 * 1000);
    }

    connection.scope = grantedScopes.length > 0 ? grantedScopes : [...GSC_SCOPES];
    connection.status = GSC_CONNECTION_STATUSES.CONNECTED;
    if (tokens.refresh_token || connection.refreshToken) {
      connection.lastErrorCode = null;
      connection.lastErrorMessage = null;
    }

    await connection.save();
    return connection.toSafeObject();
  }

  async getAuthorizedClient(userId) {
    const connection = await SearchConsoleConnection.findOne({ userId }).select('+accessToken +refreshToken');
    if (!connection || connection.status === GSC_CONNECTION_STATUSES.DISCONNECTED) {
      throw createServiceError(
        'Google Search Console account is not connected.',
        401,
        'GSC_NOT_CONNECTED'
      );
    }

    if (connection.status === GSC_CONNECTION_STATUSES.REVOKED) {
      throw createServiceError(
        'Google Search Console access was revoked. Please reconnect your Google account.',
        401,
        'GSC_TOKEN_REVOKED'
      );
    }

    const { accessToken, refreshToken } = connection.getDecryptedTokens();
    if (!accessToken && !refreshToken) {
      throw createServiceError(
        'Google Search Console credentials are missing or invalid. Please reconnect.',
        401,
        'GSC_NOT_CONNECTED'
      );
    }

    const oauth2Client = this.getOAuth2Client();
    oauth2Client.setCredentials({
      access_token: accessToken || undefined,
      refresh_token: refreshToken || undefined,
      expiry_date: connection.tokenExpiry ? new Date(connection.tokenExpiry).getTime() : undefined
    });

    const expiryMs = connection.tokenExpiry ? new Date(connection.tokenExpiry).getTime() : 0;
    const isExpired = !accessToken || !expiryMs || Date.now() >= expiryMs - 60 * 1000;

    if (isExpired) {
      if (!refreshToken) {
        connection.status = GSC_CONNECTION_STATUSES.EXPIRED;
        connection.lastErrorCode = 'GSC_TOKEN_EXPIRED';
        connection.lastErrorMessage = 'Access token expired and no refresh token is available.';
        await connection.save();
        throw createServiceError(
          'Google Search Console session expired. Please reconnect your Google account.',
          401,
          'GSC_TOKEN_EXPIRED'
        );
      }

      try {
        const refreshed = await oauth2Client.refreshAccessToken();
        const creds = refreshed?.credentials || refreshed?.res?.data || {};
        if (creds.access_token) {
          connection.accessToken = encryptToken(creds.access_token);
        }
        if (creds.refresh_token) {
          connection.refreshToken = encryptToken(creds.refresh_token);
        }
        connection.tokenExpiry = creds.expiry_date
          ? new Date(creds.expiry_date)
          : creds.expires_in
            ? new Date(Date.now() + Number(creds.expires_in) * 1000)
            : new Date(Date.now() + 55 * 60 * 1000);
        connection.status = GSC_CONNECTION_STATUSES.CONNECTED;
        connection.lastErrorCode = null;
        connection.lastErrorMessage = null;
        await connection.save();

        oauth2Client.setCredentials({
          access_token: creds.access_token || accessToken,
          refresh_token: creds.refresh_token || refreshToken,
          expiry_date: connection.tokenExpiry.getTime()
        });
      } catch (err) {
        const mapped = mapGoogleApiError(err, 'Unable to refresh Google Search Console authorization.');
        if (mapped.code === 'GSC_TOKEN_REVOKED' || mapped.statusCode === 401) {
          connection.status = GSC_CONNECTION_STATUSES.REVOKED;
          connection.accessToken = null;
          connection.refreshToken = null;
          connection.lastErrorCode = mapped.code;
          connection.lastErrorMessage = mapped.message;
          await connection.save();
        }
        throw mapped;
      }
    }

    return { oauth2Client, connection };
  }

  async getStatus(userId, websiteId = null) {
    let website = null;
    if (websiteId) {
      website = await this.verifyOwnedWebsite(userId, websiteId);
    }

    const connection = await SearchConsoleConnection.findOne({ userId });
    const safeConnection = connection ? connection.toSafeObject() : null;
    const isConnected = Boolean(
      safeConnection && safeConnection.status === GSC_CONNECTION_STATUSES.CONNECTED
    );

    return {
      configured: this.isConfigured(),
      connected: isConnected,
      status: safeConnection?.status || GSC_CONNECTION_STATUSES.DISCONNECTED,
      connection: safeConnection,
      selectedProperty: website?.searchConsole?.siteUrl ? website.searchConsole : null
    };
  }

  async disconnectAccount(userId) {
    const connection = await SearchConsoleConnection.findOne({ userId }).select('+accessToken +refreshToken');
    if (connection) {
      connection.status = GSC_CONNECTION_STATUSES.DISCONNECTED;
      connection.accessToken = null;
      connection.refreshToken = null;
      connection.tokenExpiry = null;
      connection.websiteId = null;
      connection.selectedProperty = { siteUrl: null, propertyType: null, permissionLevel: null };
      connection.lastErrorCode = null;
      connection.lastErrorMessage = null;
      await connection.save();
    }

    await Promise.all([
      Website.updateMany({ userId }, { $unset: { searchConsole: 1 } }),
      SearchConsoleCache.deleteMany({ userId })
    ]);

    return {
      connected: false,
      status: GSC_CONNECTION_STATUSES.DISCONNECTED
    };
  }

  async listProperties(userId, websiteId = null) {
    let website = null;
    if (websiteId) {
      website = await this.verifyOwnedWebsite(userId, websiteId);
    }

    const { oauth2Client, connection } = await this.getAuthorizedClient(userId);
    const googleMod = getGoogleModule();
    const searchconsole = googleMod.searchconsole({ version: 'v1', auth: oauth2Client });

    let response;
    try {
      response = await searchconsole.sites.list();
      if (connection.lastErrorCode || connection.lastErrorMessage) {
        connection.lastErrorCode = null;
        connection.lastErrorMessage = null;
        await connection.save();
      }
    } catch (err) {
      const mapped = mapGoogleApiError(err, 'Failed to fetch verified Search Console properties.');
      if (mapped.code === 'GSC_TOKEN_REVOKED') {
        connection.status = GSC_CONNECTION_STATUSES.REVOKED;
        connection.accessToken = null;
        connection.refreshToken = null;
      }
      connection.lastErrorCode = mapped.code;
      connection.lastErrorMessage = String(mapped.message || '').slice(0, 400);
      await connection.save();
      throw mapped;
    }

    const targetHost = website ? extractComparableDomain(website.domain) : '';
    const entries = Array.isArray(response?.data?.siteEntry) ? response.data.siteEntry : [];

    const verifiedProperties = [];
    let unverifiedCount = 0;

    for (const entry of entries) {
      const siteUrl = String(entry?.siteUrl || '').trim();
      if (!siteUrl) continue;
      const permissionLevel = String(entry?.permissionLevel || 'siteRestrictedUser').trim();
      if (permissionLevel === 'siteUnverifiedUser') {
        unverifiedCount += 1;
        continue;
      }

      const propHost = extractComparableDomain(siteUrl);
      const matchesWebsiteDomain = Boolean(
        targetHost &&
        propHost &&
        (propHost === targetHost || propHost.endsWith(`.${targetHost}`) || targetHost.endsWith(`.${propHost}`))
      );

      verifiedProperties.push({
        siteUrl,
        propertyType: classifyPropertyType(siteUrl),
        permissionLevel,
        matchesWebsiteDomain
      });
    }

    verifiedProperties.sort((a, b) => {
      if (a.matchesWebsiteDomain !== b.matchesWebsiteDomain) {
        return a.matchesWebsiteDomain ? -1 : 1;
      }
      if (a.propertyType !== b.propertyType) {
        return a.propertyType === 'domain' ? -1 : 1;
      }
      return a.siteUrl.localeCompare(b.siteUrl);
    });

    return {
      properties: verifiedProperties,
      unverifiedCount,
      selectedSiteUrl: website?.searchConsole?.siteUrl || null
    };
  }

  async selectProperty(userId, websiteId, siteUrl) {
    const requestedSiteUrl = String(siteUrl || '').trim();
    if (!requestedSiteUrl) {
      throw createServiceError('A verified Search Console siteUrl is required.', 400, 'GSC_SITE_URL_REQUIRED');
    }

    const website = await this.verifyOwnedWebsite(userId, websiteId);
    const { properties } = await this.listProperties(userId, websiteId);

    const matched = properties.find((item) => item.siteUrl === requestedSiteUrl);
    if (!matched) {
      throw createServiceError(
        'Selected property was not found or is not verified in your connected Google Search Console account.',
        400,
        'GSC_PROPERTY_NOT_FOUND'
      );
    }

    const now = new Date();
    website.searchConsole = {
      siteUrl: matched.siteUrl,
      propertyType: matched.propertyType,
      permissionLevel: matched.permissionLevel,
      selectedAt: now,
      lastSyncAt: website.searchConsole?.lastSyncAt || null
    };
    await website.save();

    await SearchConsoleConnection.updateOne(
      { userId },
      {
        $set: {
          websiteId: website._id,
          selectedProperty: {
            siteUrl: matched.siteUrl,
            propertyType: matched.propertyType,
            permissionLevel: matched.permissionLevel
          }
        }
      }
    );

    await SearchConsoleCache.deleteMany({ userId, websiteId: website._id });

    return {
      property: website.searchConsole,
      website: website.toSafeObject()
    };
  }

  async disconnectProperty(userId, websiteId) {
    const website = await this.verifyOwnedWebsite(userId, websiteId);
    await Website.updateOne({ _id: website._id, userId }, { $unset: { searchConsole: 1 } });

    await Promise.all([
      SearchConsoleConnection.updateOne(
        { userId, websiteId: website._id },
        {
          $set: {
            websiteId: null,
            selectedProperty: { siteUrl: null, propertyType: null, permissionLevel: null }
          }
        }
      ),
      SearchConsoleCache.deleteMany({ userId, websiteId: website._id })
    ]);

    return {
      disconnected: true,
      websiteId: website._id.toString()
    };
  }

  async getSearchAnalytics(
    userId,
    websiteId,
    { range = '28d', startDate = null, endDate = null, refresh = false, rowLimit = 25 } = {}
  ) {
    const website = await this.verifyOwnedWebsite(userId, websiteId);
    const siteUrl = website.searchConsole?.siteUrl;
    if (!siteUrl) {
      throw createServiceError(
        'No Google Search Console property is linked to this website yet.',
        400,
        'GSC_PROPERTY_NOT_SELECTED'
      );
    }

    const resolvedRange = resolveSearchConsoleDateRange({ range, startDate, endDate });
    const safeRowLimit = Math.min(Math.max(parseInt(rowLimit, 10) || 25, 5), 100);
    const cacheKey = `${siteUrl}::${resolvedRange.range}::${resolvedRange.startDate}::${resolvedRange.endDate}::${safeRowLimit}`;

    if (!refresh) {
      const cached = await SearchConsoleCache.findOne({
        userId,
        websiteId: website._id,
        cacheKey,
        expiresAt: { $gt: new Date() }
      }).lean();

      if (cached?.payload) {
        return {
          ...cached.payload,
          cached: true,
          fetchedAt: cached.fetchedAt
        };
      }
    }

    const { oauth2Client, connection } = await this.getAuthorizedClient(userId);
    const googleMod = getGoogleModule();
    const searchconsole = googleMod.searchconsole({ version: 'v1', auth: oauth2Client });

    let dateRes;
    let queryRes;
    let pageRes;
    try {
      [dateRes, queryRes, pageRes] = await Promise.all([
        searchconsole.searchanalytics.query({
          siteUrl,
          requestBody: {
            startDate: resolvedRange.startDate,
            endDate: resolvedRange.endDate,
            dimensions: ['date'],
            rowLimit: 1000
          }
        }),
        searchconsole.searchanalytics.query({
          siteUrl,
          requestBody: {
            startDate: resolvedRange.startDate,
            endDate: resolvedRange.endDate,
            dimensions: ['query'],
            rowLimit: safeRowLimit
          }
        }),
        searchconsole.searchanalytics.query({
          siteUrl,
          requestBody: {
            startDate: resolvedRange.startDate,
            endDate: resolvedRange.endDate,
            dimensions: ['page'],
            rowLimit: safeRowLimit
          }
        })
      ]);
    } catch (err) {
      const mapped = mapGoogleApiError(err, 'Failed to query Google Search Console analytics.');
      if (mapped.code === 'GSC_TOKEN_REVOKED') {
        connection.status = GSC_CONNECTION_STATUSES.REVOKED;
        connection.accessToken = null;
        connection.refreshToken = null;
        connection.lastErrorCode = mapped.code;
        connection.lastErrorMessage = mapped.message;
        await connection.save();
      }
      throw mapped;
    }

    const rawDateRows = Array.isArray(dateRes?.data?.rows) ? dateRes.data.rows : [];
    const rawQueryRows = Array.isArray(queryRes?.data?.rows) ? queryRes.data.rows : [];
    const rawPageRows = Array.isArray(pageRes?.data?.rows) ? pageRes.data.rows : [];

    const timeseries = rawDateRows
      .map((row) => normalizeMetricRow(row, 'date'))
      .filter((row) => Boolean(row.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    const topQueries = rawQueryRows
      .map((row) => normalizeMetricRow(row, 'query'))
      .filter((row) => Boolean(row.query));

    const topPages = rawPageRows
      .map((row) => normalizeMetricRow(row, 'page'))
      .filter((row) => Boolean(row.page));

    const hasData = timeseries.length > 0 || topQueries.length > 0 || topPages.length > 0;

    let totals;
    if (!hasData) {
      totals = {
        clicks: null,
        impressions: null,
        ctr: null,
        ctrPercent: null,
        position: null
      };
    } else {
      const aggregateSource = timeseries.length > 0 ? timeseries : topPages.length > 0 ? topPages : topQueries;
      const totalClicks = aggregateSource.reduce((sum, item) => sum + item.clicks, 0);
      const totalImpressions = aggregateSource.reduce((sum, item) => sum + item.impressions, 0);
      const avgCtr = totalImpressions > 0 ? totalClicks / totalImpressions : 0;

      const weightedPosSum = aggregateSource.reduce(
        (sum, item) => sum + item.position * (item.impressions || 0),
        0
      );
      const avgPosition =
        totalImpressions > 0
          ? weightedPosSum / totalImpressions
          : aggregateSource.reduce((sum, item) => sum + item.position, 0) / aggregateSource.length;

      totals = {
        clicks: Math.round(totalClicks),
        impressions: Math.round(totalImpressions),
        ctr: Number(avgCtr.toFixed(6)),
        ctrPercent: Number((avgCtr * 100).toFixed(2)),
        position: Number(avgPosition.toFixed(2))
      };
    }

    const now = new Date();
    const dataStatus = !hasData
      ? 'unavailable'
      : resolvedRange.isPartialWindow
        ? 'partial'
        : 'complete';

    const notice = !hasData
      ? 'No Search Console data is available for this property in the selected window yet (new properties or recent days may still be processing due to Google’s ~2-day reporting delay).'
      : resolvedRange.isPartialWindow
        ? `Includes recent dates up to ${resolvedRange.endDate}; metrics after ${resolvedRange.dataAvailableThrough} may be incomplete until Google finalizes reporting.`
        : `Finalized Search Console metrics through ${resolvedRange.endDate} (accounting for Google’s ~${GSC_REPORTING_DELAY_DAYS}-day reporting lag).`;

    const payload = {
      websiteId: website._id.toString(),
      property: {
        siteUrl: website.searchConsole.siteUrl,
        propertyType: website.searchConsole.propertyType || classifyPropertyType(siteUrl),
        permissionLevel: website.searchConsole.permissionLevel || null,
        selectedAt: website.searchConsole.selectedAt || null
      },
      dateRange: resolvedRange,
      hasData,
      dataStatus,
      notice,
      reportingDelayDays: GSC_REPORTING_DELAY_DAYS,
      dataAvailableThrough: resolvedRange.dataAvailableThrough,
      isPartialWindow: resolvedRange.isPartialWindow,
      totals,
      timeseries,
      topQueries,
      topPages,
      lastSyncedAt: now.toISOString()
    };

    const expiresAt = new Date(now.getTime() + GSC_CACHE_TTL_MS);
    await Promise.all([
      SearchConsoleCache.findOneAndUpdate(
        { userId, websiteId: website._id, cacheKey },
        {
          $set: {
            propertyUrl: siteUrl,
            range: resolvedRange.range,
            startDate: resolvedRange.startDate,
            endDate: resolvedRange.endDate,
            payload,
            fetchedAt: now,
            expiresAt
          }
        },
        { upsert: true, returnDocument: 'after' }
      ),
      Website.updateOne(
        { _id: website._id, userId },
        { $set: { 'searchConsole.lastSyncAt': now } }
      ),
      SearchConsoleConnection.updateOne(
        { userId },
        { $set: { lastSyncAt: now, lastErrorCode: null, lastErrorMessage: null } }
      )
    ]);

    return {
      ...payload,
      cached: false,
      fetchedAt: now.toISOString()
    };
  }
}

export const searchConsoleService = new SearchConsoleService();
export default searchConsoleService;
