import mongoose from 'mongoose';
import Article, { ARTICLE_STATUSES } from '../../models/Article.js';
import Website from '../../models/Website.js';
import CustomApiConnection, {
  CUSTOM_API_AUTH_TYPES,
  CUSTOM_API_CONNECTION_STATUSES,
  DEFAULT_FIELD_MAPPINGS
} from '../../models/CustomApiConnection.js';
import CustomApiPublishLog from '../../models/CustomApiPublishLog.js';
import {
  encryptCustomApiSecret,
  resolveCustomApiEncryptionKey
} from '../../utils/crypto.js';
import {
  assertSafeWordPressDestination,
  classifyNetworkOrSslError,
  safeWordPressRequest
} from '../wordpress/wordpressConnectionService.js';
import { formatArticleToWordPressHtml } from '../wordpress/wordpressPublishingService.js';

const IN_FLIGHT_STALE_MS = 2 * 60 * 1000;
const REQUEST_TIMEOUT_MS = Number(process.env.CUSTOM_API_TIMEOUT_MS) || 12000;

const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'proxy-authorization',
  'cookie',
  'set-cookie'
]);

const UNSAFE_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

let customApiHttpFetcherOverride = null;
let customApiDnsResolverOverride = null;

/**
 * Isolated test hook for Custom API requests so external HTTP & DNS can be mocked
 * without affecting WordPress tests.
 */
export function setCustomApiTestOverrides({ httpFetcher = null, dnsResolver = null } = {}) {
  customApiHttpFetcherOverride = httpFetcher || null;
  customApiDnsResolverOverride = dnsResolver || null;
}

function createCustomApiError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

const WP_TO_CUSTOM_API_ERROR_CODES = Object.freeze({
  WP_HTTPS_REQUIRED: 'CUSTOM_API_HTTPS_REQUIRED',
  WP_INVALID_URL: 'CUSTOM_API_INVALID_URL',
  WP_SITE_UNREACHABLE: 'CUSTOM_API_UNREACHABLE',
  WP_TIMEOUT: 'CUSTOM_API_TIMEOUT',
  WP_SSL_ERROR: 'CUSTOM_API_SSL_ERROR',
  WP_REDIRECT_BLOCKED: 'CUSTOM_API_REDIRECT_BLOCKED',
  WP_HTTP_UNAVAILABLE: 'CUSTOM_API_HTTP_UNAVAILABLE'
});

const WP_TO_CUSTOM_API_ERROR_MESSAGES = new Map([
  [
    'WordPress connections require HTTPS (https://) so Application Passwords are never transmitted over unencrypted HTTP.',
    'Custom API connections require HTTPS (https://) so API keys and Bearer tokens are never transmitted over unencrypted HTTP.'
  ],
  ['WordPress website URL is required.', 'Custom API endpoint URL is required.'],
  [
    'Invalid website URL format. Enter a valid HTTPS domain such as https://example.com.',
    'Invalid Custom API URL format. Enter a valid HTTPS endpoint such as https://api.example.com/articles.'
  ],
  [
    'Website URL must not include embedded credentials.',
    'Custom API endpoint URL must not include embedded credentials.'
  ],
  [
    'Custom non-443 ports are not permitted for WordPress connections.',
    'Custom non-443 ports are not permitted for Custom API endpoints.'
  ],
  ['Invalid path in website URL.', 'Invalid path in Custom API endpoint URL.'],
  [
    'Could not resolve this WordPress website hostname. Check the domain URL and DNS records.',
    'Could not resolve this Custom API hostname. Check the endpoint URL and DNS records.'
  ],
  [
    'No DNS address records found for this WordPress domain.',
    'No DNS address records found for this Custom API hostname.'
  ],
  [
    'Website domain resolves to a restricted private or internal network address.',
    'Custom API endpoint hostname resolves to a restricted private or internal network address.'
  ],
  [
    'Connection timed out while waiting for the WordPress site to respond.',
    'Connection timed out while waiting for the Custom API endpoint to respond.'
  ],
  [
    'HTTPS/SSL certificate verification failed for this WordPress site.',
    'HTTPS/SSL certificate verification failed for this Custom API endpoint.'
  ],
  [
    'Unable to connect to the WordPress website. Verify the URL and ensure the site is online.',
    'Unable to connect to the Custom API endpoint. Verify the URL and ensure the server is online.'
  ],
  [
    'WordPress endpoint returned an incomplete redirect response.',
    'Custom API endpoint returned an incomplete redirect response.'
  ],
  [
    'Unexpected redirect on WordPress write request was blocked for safety.',
    'Unexpected redirect on Custom API write request was blocked for safety.'
  ],
  [
    'Too many redirects when contacting the WordPress site.',
    'Too many redirects when contacting the Custom API endpoint.'
  ],
  [
    'WordPress endpoint returned an invalid redirect URL.',
    'Custom API endpoint returned an invalid redirect URL.'
  ],
  [
    'Redirect to a different external domain was blocked to protect WordPress credentials.',
    'Redirect to a different external domain was blocked to protect Custom API credentials.'
  ]
]);

/**
 * Translates shared SSRF / HTTPS / network errors into Custom API–specific
 * codes and messages while keeping all validation rules identical.
 */
function sanitizeCustomApiNetworkError(err) {
  const rawMessage = String(err?.message || 'Custom API network validation failed.');
  let mappedMessage = WP_TO_CUSTOM_API_ERROR_MESSAGES.get(rawMessage) || rawMessage;
  mappedMessage = mappedMessage
    .replace(/WordPress Application Passwords?/gi, 'API credentials')
    .replace(/Application Passwords?/gi, 'API credentials')
    .replace(/WordPress\s+website/gi, 'Custom API endpoint')
    .replace(/WordPress\s+connections?/gi, 'Custom API connections')
    .replace(/WordPress\s+endpoint/gi, 'Custom API endpoint')
    .replace(/WordPress/gi, 'Custom API');

  const rawCode = err?.code || 'CUSTOM_API_ERROR';
  const mappedCode = WP_TO_CUSTOM_API_ERROR_CODES[rawCode] || rawCode;

  return createCustomApiError(mappedMessage, mappedCode, err?.status || 400, {
    ...(err?.httpStatus !== undefined ? { httpStatus: err.httpStatus } : {})
  });
}

async function assertSafeCustomApiDestination(rawUrl, options = {}) {
  try {
    return await assertSafeWordPressDestination(rawUrl, options);
  } catch (err) {
    throw sanitizeCustomApiNetworkError(err);
  }
}

async function safeCustomApiRequest(targetUrl, options = {}) {
  try {
    return await safeWordPressRequest(targetUrl, {
      ...options,
      headers: {
        'User-Agent': 'LINKORA-Custom-API-Connector/1.0',
        ...(options.headers || {})
      }
    });
  } catch (err) {
    throw sanitizeCustomApiNetworkError(err);
  }
}

function classifyCustomApiNetworkOrSslError(err) {
  return sanitizeCustomApiNetworkError(classifyNetworkOrSslError(err));
}

function redactSecretString(text, secrets = []) {
  let output = String(text || '');
  for (const s of secrets) {
    if (s && typeof s === 'string' && s.trim().length >= 3) {
      output = output.split(s).join('[REDACTED]');
    }
  }
  return output;
}

function sanitizeHeaderName(name) {
  const clean = String(name || '')
    .trim()
    .replace(/[\r\n:]/g, '');
  if (!clean || !/^[a-zA-Z0-9-]+$/.test(clean)) {
    throw createCustomApiError(
      `Invalid header name "${clean || name}". Use alphanumeric characters and hyphens only.`,
      'CUSTOM_API_INVALID_HEADER',
      400
    );
  }
  if (FORBIDDEN_CUSTOM_HEADERS.has(clean.toLowerCase())) {
    throw createCustomApiError(
      `Header "${clean}" is restricted and cannot be overridden.`,
      'CUSTOM_API_FORBIDDEN_HEADER',
      400
    );
  }
  return clean;
}

function normalizeCustomHeadersList(list) {
  if (!Array.isArray(list)) return [];
  const cleaned = [];
  for (const item of list.slice(0, 10)) {
    const rawName = String(item?.name || '').trim();
    if (!rawName) continue;
    const name = sanitizeHeaderName(rawName);
    const value = String(item?.value || '')
      .replace(/[\r\n]/g, '')
      .trim()
      .slice(0, 500);
    cleaned.push({ name, value });
  }
  return cleaned;
}

function normalizeFieldMappings(rawMappings = {}) {
  const result = {};
  for (const [fieldKey, defaults] of Object.entries(DEFAULT_FIELD_MAPPINGS)) {
    const incoming = rawMappings?.[fieldKey];
    if (incoming && typeof incoming === 'object') {
      const targetKey = String(incoming.targetKey || defaults.targetKey)
        .trim()
        .replace(/\s+/g, '');
      const segments = targetKey.split('.').filter(Boolean);
      if (segments.some((seg) => UNSAFE_PATH_SEGMENTS.has(seg))) {
        throw createCustomApiError('Invalid field mapping key path.', 'CUSTOM_API_INVALID_MAPPING', 400);
      }
      result[fieldKey] = {
        enabled: incoming.enabled !== false && Boolean(targetKey),
        targetKey: targetKey || defaults.targetKey
      };
    } else {
      result[fieldKey] = { ...defaults };
    }
  }
  return result;
}

function normalizeResponseMappings(rawResp = {}) {
  const idPath = String(rawResp?.articleIdPath || 'id')
    .trim()
    .slice(0, 100);
  const urlPath = String(rawResp?.articleUrlPath || 'url')
    .trim()
    .slice(0, 100);

  for (const p of [idPath, urlPath]) {
    const segs = p.split('.').filter(Boolean);
    if (segs.some((s) => UNSAFE_PATH_SEGMENTS.has(s))) {
      throw createCustomApiError('Invalid response mapping path.', 'CUSTOM_API_INVALID_MAPPING', 400);
    }
  }

  return {
    articleIdPath: idPath || 'id',
    articleUrlPath: urlPath || 'url'
  };
}

function setNestedValue(target, dotPath, value) {
  const segments = String(dotPath || '')
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);

  if (segments.length === 0) return;
  if (segments.some((seg) => UNSAFE_PATH_SEGMENTS.has(seg))) return;

  let cursor = target;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!cursor[seg] || typeof cursor[seg] !== 'object' || Array.isArray(cursor[seg])) {
      cursor[seg] = Object.create(null);
    }
    cursor = cursor[seg];
  }
  cursor[segments[segments.length - 1]] = value;
}

function getNestedValue(obj, dotPath) {
  if (!obj || typeof obj !== 'object' || !dotPath) return undefined;
  const segments = String(dotPath)
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.some((seg) => UNSAFE_PATH_SEGMENTS.has(seg))) return undefined;

  let cursor = obj;
  for (const seg of segments) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(cursor, seg)) {
      return undefined;
    }
    cursor = cursor[seg];
  }
  return cursor;
}

export function extractCustomApiResponseFields(json, responseMappings = {}) {
  if (!json || typeof json !== 'object') {
    return { destinationArticleId: null, destinationUrl: null };
  }

  const idPath = responseMappings?.articleIdPath || 'id';
  const urlPath = responseMappings?.articleUrlPath || 'url';

  let rawId = getNestedValue(json, idPath);
  if (rawId === undefined && idPath === 'id') {
    for (const fallbackPath of ['_id', 'postId', 'articleId', 'data.id', 'data._id', 'article.id', 'post.id']) {
      const candidate = getNestedValue(json, fallbackPath);
      if (candidate !== undefined && candidate !== null && String(candidate).trim() !== '') {
        rawId = candidate;
        break;
      }
    }
  }

  let rawUrl = getNestedValue(json, urlPath);
  if (rawUrl === undefined && urlPath === 'url') {
    for (const fallbackPath of ['data.url', 'article.url', 'post.url', 'permalink', 'link', 'data.link']) {
      const candidate = getNestedValue(json, fallbackPath);
      if (typeof candidate === 'string' && candidate.trim() !== '') {
        rawUrl = candidate;
        break;
      }
    }
  }

  const destinationArticleId =
    rawId !== undefined && rawId !== null && String(rawId).trim() !== ''
      ? String(rawId).trim().slice(0, 200)
      : null;

  const trimmedUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const destinationUrl = /^https?:\/\/.+/i.test(trimmedUrl) ? trimmedUrl.slice(0, 1000) : null;

  return { destinationArticleId, destinationUrl };
}

export function buildMappedArticlePayload(article, overrides = {}, connection = {}) {
  const mappings = connection.fieldMappings || DEFAULT_FIELD_MAPPINGS;
  const payload = {};
  const mappedFieldsSent = [];

  const sectionMediaMap = new Map();
  const orderedSections = [...(article.sections || [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0)
  );
  orderedSections.forEach((sec, idx) => {
    if (sec.imageUrl) {
      sectionMediaMap.set(`section-${sec._id || idx}`, { sourceUrl: sec.imageUrl });
    }
  });

  const title = String(overrides.title !== undefined ? overrides.title : article.title || '').trim();
  const contentHtml =
    overrides.contentHtml !== undefined
      ? String(overrides.contentHtml)
      : formatArticleToWordPressHtml(article, sectionMediaMap);
  const slug = String(
    overrides.slug !== undefined ? overrides.slug : article.slug || article.metadata?.slug || ''
  ).trim();
  const seoTitle = String(
    overrides.seoTitle !== undefined
      ? overrides.seoTitle
      : article.metadata?.seoTitle || title
  ).trim();
  const metaDescription = String(
    overrides.metaDescription !== undefined
      ? overrides.metaDescription
      : article.metadata?.metaDescription || ''
  ).trim();
  const excerpt = String(
    overrides.excerpt !== undefined
      ? overrides.excerpt
      : metaDescription || article.introduction || ''
  )
    .trim()
    .slice(0, 500);
  const focusKeyword = String(
    overrides.focusKeyword !== undefined
      ? overrides.focusKeyword
      : article.primaryKeyword || article.metadata?.primaryKeyword || ''
  ).trim();
  const featuredImageUrl =
    overrides.featuredImageUrl !== undefined
      ? overrides.featuredImageUrl
        ? String(overrides.featuredImageUrl).trim()
        : ''
      : article.featuredImage?.imageUrl || '';

  const publishStatus = overrides.publishStatus === 'draft' ? 'draft' : 'published';
  const mappedStatusValue =
    publishStatus === 'draft'
      ? connection.draftStatusValue || 'draft'
      : connection.publishStatusValue || 'published';

  const valuesByLogicalField = {
    title,
    contentHtml,
    slug,
    excerpt,
    seoTitle,
    metaDescription,
    focusKeyword,
    featuredImageUrl: featuredImageUrl || null,
    status: mappedStatusValue
  };

  for (const [logicalKey, value] of Object.entries(valuesByLogicalField)) {
    const cfg = mappings[logicalKey];
    if (!cfg || cfg.enabled === false || !cfg.targetKey) continue;
    if (value === null || value === '') continue;
    setNestedValue(payload, cfg.targetKey, value);
    mappedFieldsSent.push(`${logicalKey} -> ${cfg.targetKey}`);
  }

  return { payload, mappedFieldsSent };
}

function buildAuthHeaders(authType, authHeaderName, authSecret, customHeaders = []) {
  const headers = {};
  for (const h of customHeaders || []) {
    if (h?.name) {
      headers[sanitizeHeaderName(h.name)] = String(h.value || '');
    }
  }

  const headerName = sanitizeHeaderName(
    authHeaderName || (authType === CUSTOM_API_AUTH_TYPES.API_KEY ? 'X-API-Key' : 'Authorization')
  );
  const cleanSecret = String(authSecret || '').trim();
  if (!cleanSecret) {
    throw createCustomApiError('API authentication credential is required.', 'CUSTOM_API_SECRET_REQUIRED', 400);
  }

  if (authType === CUSTOM_API_AUTH_TYPES.BEARER) {
    headers[headerName] = /^bearer\s+/i.test(cleanSecret) ? cleanSecret : `Bearer ${cleanSecret}`;
  } else {
    headers[headerName] = cleanSecret;
  }

  return headers;
}

async function resolveOptionalOwnedWebsite(websiteId, userId) {
  if (!websiteId) return null;
  if (!mongoose.Types.ObjectId.isValid(String(websiteId))) {
    throw createCustomApiError('Invalid websiteId format.', 'INVALID_WEBSITE_ID', 400);
  }
  const site = await Website.findOne({ _id: websiteId, userId }).lean();
  if (!site) {
    throw createCustomApiError('Selected LINKORA website not found or access denied.', 'WEBSITE_NOT_FOUND', 404);
  }
  return site._id;
}

async function validateUpdateEndpointTemplate(rawTemplate, dnsResolver) {
  const clean = String(rawTemplate || '').trim();
  if (!clean) return '';
  const sampleUrl = clean.replace(/\{id\}/g, 'sample-id-123');
  const { normalizedUrl } = await assertSafeCustomApiDestination(sampleUrl, { dnsResolver });
  if (clean.includes('{id}')) {
    return normalizedUrl.replace(/sample-id-123/g, '{id}');
  }
  return normalizedUrl;
}

function resolveTargetPublishUrl(connection, operationType, destinationArticleId, baseNormalizedUrl) {
  if (operationType !== 'update') {
    return baseNormalizedUrl;
  }
  const encodedId = encodeURIComponent(String(destinationArticleId || ''));
  if (connection.updateEndpointUrl) {
    return connection.updateEndpointUrl.includes('{id}')
      ? connection.updateEndpointUrl.replace(/\{id\}/g, encodedId)
      : `${connection.updateEndpointUrl.replace(/\/+$/, '')}/${encodedId}`;
  }
  if (connection.updateMethod === 'PUT' || connection.updateMethod === 'PATCH') {
    const cleanBase = baseNormalizedUrl.replace(/\/+$/, '');
    return cleanBase.endsWith(`/${encodedId}`) ? cleanBase : `${cleanBase}/${encodedId}`;
  }
  return baseNormalizedUrl;
}

class CustomApiService {
  async listConnections({ userId, websiteId = null }) {
    const query = { userId };
    if (websiteId) {
      if (!mongoose.Types.ObjectId.isValid(String(websiteId))) {
        throw createCustomApiError('Invalid websiteId filter.', 'INVALID_WEBSITE_ID', 400);
      }
      query.websiteId = websiteId;
    }

    const docs = await CustomApiConnection.find(query).sort({ updatedAt: -1 });
    return docs.map((d) => d.toSafeObject());
  }

  async createConnection({
    userId,
    input = {},
    dnsResolver = null
  }) {
    resolveCustomApiEncryptionKey();

    const resolver = dnsResolver || customApiDnsResolverOverride;
    const connectionName = String(input.connectionName || '').trim().slice(0, 100);
    if (!connectionName) {
      throw createCustomApiError('Connection name is required.', 'CUSTOM_API_NAME_REQUIRED', 400);
    }

    const resolvedWebsiteId = await resolveOptionalOwnedWebsite(input.websiteId || null, userId);
    const { normalizedUrl } = await assertSafeCustomApiDestination(input.endpointUrl, {
      dnsResolver: resolver
    });
    const updateEndpointUrl = await validateUpdateEndpointTemplate(input.updateEndpointUrl, resolver);

    const authType = Object.values(CUSTOM_API_AUTH_TYPES).includes(input.authType)
      ? input.authType
      : CUSTOM_API_AUTH_TYPES.BEARER;
    const authHeaderName = sanitizeHeaderName(
      input.authHeaderName || (authType === CUSTOM_API_AUTH_TYPES.API_KEY ? 'X-API-Key' : 'Authorization')
    );

    const encryptedAuthSecret = encryptCustomApiSecret(input.authSecret);

    let testEndpointUrl = '';
    if (input.testConfig?.testEndpointUrl) {
      const checkedTestUrl = await assertSafeCustomApiDestination(input.testConfig.testEndpointUrl, {
        dnsResolver: resolver
      });
      testEndpointUrl = checkedTestUrl.normalizedUrl;
    }

    const testMethod = ['GET', 'HEAD', 'OPTIONS', 'POST'].includes(input.testConfig?.testMethod)
      ? input.testConfig.testMethod
      : 'GET';

    const doc = await CustomApiConnection.create({
      userId,
      websiteId: resolvedWebsiteId,
      connectionName,
      endpointUrl: normalizedUrl,
      updateEndpointUrl,
      createMethod: ['POST', 'PUT'].includes(input.createMethod) ? input.createMethod : 'POST',
      updateMethod: ['PUT', 'PATCH', 'POST'].includes(input.updateMethod) ? input.updateMethod : 'PUT',
      supportsDraftStatus: input.supportsDraftStatus !== false,
      supportsUpdate: input.supportsUpdate !== false,
      draftStatusValue: String(input.draftStatusValue || 'draft').trim().slice(0, 40) || 'draft',
      publishStatusValue: String(input.publishStatusValue || 'published').trim().slice(0, 40) || 'published',
      authType,
      authHeaderName,
      encryptedAuthSecret,
      testConfig: {
        testEndpointUrl,
        testMethod,
        customHeaders: normalizeCustomHeadersList(input.testConfig?.customHeaders)
      },
      fieldMappings: normalizeFieldMappings(input.fieldMappings),
      responseMappings: normalizeResponseMappings(input.responseMappings),
      connectionStatus: CUSTOM_API_CONNECTION_STATUSES.PENDING
    });

    return {
      connection: doc.toSafeObject()
    };
  }

  async updateConnection({ userId, connectionId, updates = {}, dnsResolver = null }) {
    if (!mongoose.Types.ObjectId.isValid(String(connectionId || ''))) {
      throw createCustomApiError('Valid connectionId is required.', 'CUSTOM_API_INVALID_ID', 400);
    }

    const doc = await CustomApiConnection.findOne({ _id: connectionId, userId }).select(
      '+encryptedAuthSecret'
    );
    if (!doc) {
      throw createCustomApiError('Custom API connection not found or access denied.', 'CUSTOM_API_NOT_FOUND', 404);
    }

    const resolver = dnsResolver || customApiDnsResolverOverride;
    let endpointOrAuthChanged = false;

    if (updates.connectionName !== undefined) {
      const cleanName = String(updates.connectionName || '').trim().slice(0, 100);
      if (!cleanName) {
        throw createCustomApiError('Connection name cannot be empty.', 'CUSTOM_API_NAME_REQUIRED', 400);
      }
      doc.connectionName = cleanName;
    }

    if (updates.websiteId !== undefined) {
      doc.websiteId = updates.websiteId
        ? await resolveOptionalOwnedWebsite(updates.websiteId, userId)
        : null;
    }

    if (updates.endpointUrl !== undefined) {
      const { normalizedUrl } = await assertSafeCustomApiDestination(updates.endpointUrl, {
        dnsResolver: resolver
      });
      if (normalizedUrl !== doc.endpointUrl) {
        doc.endpointUrl = normalizedUrl;
        endpointOrAuthChanged = true;
      }
    }

    if (updates.updateEndpointUrl !== undefined) {
      doc.updateEndpointUrl = await validateUpdateEndpointTemplate(updates.updateEndpointUrl, resolver);
    }

    if (updates.createMethod && ['POST', 'PUT'].includes(updates.createMethod)) {
      doc.createMethod = updates.createMethod;
    }
    if (updates.updateMethod && ['PUT', 'PATCH', 'POST'].includes(updates.updateMethod)) {
      doc.updateMethod = updates.updateMethod;
    }
    if (updates.supportsDraftStatus !== undefined) {
      doc.supportsDraftStatus = Boolean(updates.supportsDraftStatus);
    }
    if (updates.supportsUpdate !== undefined) {
      doc.supportsUpdate = Boolean(updates.supportsUpdate);
    }
    if (updates.draftStatusValue !== undefined) {
      doc.draftStatusValue = String(updates.draftStatusValue || 'draft').trim().slice(0, 40) || 'draft';
    }
    if (updates.publishStatusValue !== undefined) {
      doc.publishStatusValue = String(updates.publishStatusValue || 'published').trim().slice(0, 40) || 'published';
    }

    if (updates.authType && Object.values(CUSTOM_API_AUTH_TYPES).includes(updates.authType)) {
      if (updates.authType !== doc.authType) {
        doc.authType = updates.authType;
        endpointOrAuthChanged = true;
      }
    }

    if (updates.authHeaderName !== undefined) {
      const cleanHeader = sanitizeHeaderName(updates.authHeaderName);
      if (cleanHeader !== doc.authHeaderName) {
        doc.authHeaderName = cleanHeader;
        endpointOrAuthChanged = true;
      }
    }

    if (updates.authSecret !== undefined && String(updates.authSecret).trim() !== '') {
      resolveCustomApiEncryptionKey();
      doc.encryptedAuthSecret = encryptCustomApiSecret(updates.authSecret);
      endpointOrAuthChanged = true;
    }

    if (updates.testConfig && typeof updates.testConfig === 'object') {
      const nextTestUrl = updates.testConfig.testEndpointUrl
        ? (await assertSafeCustomApiDestination(updates.testConfig.testEndpointUrl, { dnsResolver: resolver }))
            .normalizedUrl
        : '';
      const nextMethod = ['GET', 'HEAD', 'OPTIONS', 'POST'].includes(updates.testConfig.testMethod)
        ? updates.testConfig.testMethod
        : doc.testConfig?.testMethod || 'GET';

      doc.testConfig = {
        testEndpointUrl: nextTestUrl,
        testMethod: nextMethod,
        customHeaders:
          updates.testConfig.customHeaders !== undefined
            ? normalizeCustomHeadersList(updates.testConfig.customHeaders)
            : doc.testConfig?.customHeaders || []
      };
    }

    if (updates.fieldMappings && typeof updates.fieldMappings === 'object') {
      doc.fieldMappings = normalizeFieldMappings(updates.fieldMappings);
    }

    if (updates.responseMappings && typeof updates.responseMappings === 'object') {
      doc.responseMappings = normalizeResponseMappings(updates.responseMappings);
    }

    if (endpointOrAuthChanged) {
      doc.connectionStatus = CUSTOM_API_CONNECTION_STATUSES.PENDING;
      doc.lastErrorCode = null;
      doc.lastErrorMessage = null;
    }

    await doc.save();
    return { connection: doc.toSafeObject() };
  }

  async deleteConnection({ userId, connectionId }) {
    if (!mongoose.Types.ObjectId.isValid(String(connectionId || ''))) {
      throw createCustomApiError('Valid connectionId is required.', 'CUSTOM_API_INVALID_ID', 400);
    }

    const deleted = await CustomApiConnection.findOneAndDelete({ _id: connectionId, userId });
    if (!deleted) {
      throw createCustomApiError('Custom API connection not found or access denied.', 'CUSTOM_API_NOT_FOUND', 404);
    }

    return { deleted: true, connectionId: deleted._id.toString() };
  }

  /**
   * Tests either draft Custom API settings or a saved owned connection safely.
   * Never marks a connection connected on failure and never leaks secrets.
   */
  async testConnection({
    userId,
    connectionId = null,
    input = {},
    httpFetcher = null,
    dnsResolver = null
  }) {
    const fetcher = httpFetcher || customApiHttpFetcherOverride;
    const resolver = dnsResolver || customApiDnsResolverOverride;

    let doc = null;
    let endpointUrl = input.endpointUrl || '';
    let authType = input.authType || CUSTOM_API_AUTH_TYPES.BEARER;
    let authHeaderName = input.authHeaderName || '';
    let authSecret = input.authSecret || '';
    let testEndpointUrl = input.testConfig?.testEndpointUrl || input.testEndpointUrl || '';
    let testMethod = input.testConfig?.testMethod || input.testMethod || 'GET';
    let customHeaders = input.testConfig?.customHeaders || input.customHeaders || [];

    if (connectionId) {
      if (!mongoose.Types.ObjectId.isValid(String(connectionId))) {
        throw createCustomApiError('Valid connectionId is required.', 'CUSTOM_API_INVALID_ID', 400);
      }
      doc = await CustomApiConnection.findOne({ _id: connectionId, userId }).select(
        '+encryptedAuthSecret'
      );
      if (!doc) {
        throw createCustomApiError('Custom API connection not found or access denied.', 'CUSTOM_API_NOT_FOUND', 404);
      }

      endpointUrl = endpointUrl || doc.endpointUrl;
      authType = input.authType || doc.authType;
      authHeaderName = authHeaderName || doc.authHeaderName;
      testEndpointUrl = testEndpointUrl || doc.testConfig?.testEndpointUrl || '';
      testMethod = input.testConfig?.testMethod || input.testMethod || doc.testConfig?.testMethod || 'GET';
      customHeaders =
        input.testConfig?.customHeaders || input.customHeaders || doc.testConfig?.customHeaders || [];

      if (!authSecret) {
        authSecret = doc.getDecryptedSecret();
        if (!authSecret) {
          throw createCustomApiError(
            'Stored API credential could not be decrypted. Please re-enter your API Key / Bearer Token.',
            'CUSTOM_API_DECRYPT_FAILED',
            500
          );
        }
      }
    }

    const safeMethod = ['GET', 'HEAD', 'OPTIONS', 'POST'].includes(testMethod) ? testMethod : 'GET';
    const rawTarget = testEndpointUrl || endpointUrl;
    const { normalizedUrl: targetUrl } = await assertSafeCustomApiDestination(rawTarget, {
      dnsResolver: resolver
    });
    const normalizedCustomHeaders = normalizeCustomHeadersList(customHeaders);
    const headers = buildAuthHeaders(authType, authHeaderName, authSecret, normalizedCustomHeaders);

    try {
      const res = await safeCustomApiRequest(targetUrl, {
        method: safeMethod,
        headers,
        timeoutMs: REQUEST_TIMEOUT_MS,
        httpFetcher: fetcher,
        dnsResolver: resolver
      });

      if (!res.ok) {
        const errCode =
          res.status === 401 || res.status === 403 ? 'CUSTOM_API_AUTH_FAILED' : 'CUSTOM_API_TEST_FAILED';
        const safeErrMsg =
          res.status === 401 || res.status === 403
            ? `Authentication rejected by endpoint (HTTP ${res.status}). Check your API Key or Bearer Token.`
            : `Endpoint returned non-success status HTTP ${res.status}.`;

        if (doc) {
          doc.connectionStatus = CUSTOM_API_CONNECTION_STATUSES.FAILED;
          doc.lastTestedAt = new Date();
          doc.lastTestHttpStatus = res.status;
          doc.lastErrorCode = errCode;
          doc.lastErrorMessage = safeErrMsg;
          await doc.save();
        }

        throw createCustomApiError(safeErrMsg, errCode, 422, { httpStatus: res.status });
      }

      if (doc) {
        doc.connectionStatus = CUSTOM_API_CONNECTION_STATUSES.CONNECTED;
        doc.lastTestedAt = new Date();
        doc.lastTestHttpStatus = res.status;
        doc.lastErrorCode = null;
        doc.lastErrorMessage = null;
        await doc.save();
      }

      return {
        verified: true,
        httpStatus: res.status,
        testedUrl: targetUrl,
        testedMethod: safeMethod,
        connection: doc ? doc.toSafeObject() : null
      };
    } catch (err) {
      const mapped = err?.code ? sanitizeCustomApiNetworkError(err) : classifyCustomApiNetworkOrSslError(err);
      const sanitizedMessage = redactSecretString(mapped.message, [authSecret]);
      if (doc && mapped.code !== 'CUSTOM_API_TEST_FAILED' && mapped.code !== 'CUSTOM_API_AUTH_FAILED') {
        doc.connectionStatus = CUSTOM_API_CONNECTION_STATUSES.FAILED;
        doc.lastTestedAt = new Date();
        doc.lastTestHttpStatus = mapped.httpStatus || null;
        doc.lastErrorCode = mapped.code || 'CUSTOM_API_TEST_FAILED';
        doc.lastErrorMessage = sanitizedMessage.slice(0, 400);
        await doc.save();
      }
      throw createCustomApiError(sanitizedMessage, mapped.code || 'CUSTOM_API_TEST_FAILED', mapped.status || 422, {
        httpStatus: mapped.httpStatus || null
      });
    }
  }

  async listPublishHistory({ userId, websiteId, articleId }) {
    if (
      !mongoose.Types.ObjectId.isValid(String(websiteId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(articleId || ''))
    ) {
      throw createCustomApiError('Valid websiteId and articleId are required.', 'INVALID_ID', 400);
    }

    const article = await Article.findOne({ _id: articleId, userId, websiteId })
      .select('_id title slug customApiPublishing')
      .lean();
    if (!article) {
      throw createCustomApiError('Article not found or access denied.', 'ARTICLE_NOT_FOUND', 404);
    }

    const history = await CustomApiPublishLog.find({ userId, articleId })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    return {
      customApiPublishing: article.customApiPublishing || null,
      history
    };
  }

  async publishArticle({
    userId,
    websiteId,
    articleId,
    connectionId,
    publishOptions = {},
    httpFetcher = null,
    dnsResolver = null
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(websiteId || ''))) {
      throw createCustomApiError('Valid websiteId is required.', 'INVALID_WEBSITE_ID', 400);
    }
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createCustomApiError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }
    if (!mongoose.Types.ObjectId.isValid(String(connectionId || ''))) {
      throw createCustomApiError('Valid connectionId is required.', 'CUSTOM_API_INVALID_ID', 400);
    }

    const fetcher = httpFetcher || customApiHttpFetcherOverride;
    const resolver = dnsResolver || customApiDnsResolverOverride;

    const [website, article, connection] = await Promise.all([
      Website.findOne({ _id: websiteId, userId }).lean(),
      Article.findOne({ _id: articleId, userId, websiteId }),
      CustomApiConnection.findOne({ _id: connectionId, userId }).select('+encryptedAuthSecret')
    ]);

    if (!website) {
      throw createCustomApiError('Website not found or access denied.', 'WEBSITE_NOT_FOUND', 404);
    }
    if (!article) {
      throw createCustomApiError('Article not found or access denied.', 'ARTICLE_NOT_FOUND', 404);
    }
    if (!connection) {
      throw createCustomApiError('Custom API connection not found or access denied.', 'CUSTOM_API_NOT_FOUND', 404);
    }

    if (connection.connectionStatus === CUSTOM_API_CONNECTION_STATUSES.DISCONNECTED) {
      throw createCustomApiError(
        'This Custom API connection is disconnected. Reconnect it before publishing.',
        'CUSTOM_API_DISCONNECTED',
        400
      );
    }

    const secret = connection.getDecryptedSecret();
    if (!secret) {
      throw createCustomApiError(
        'Stored API credential could not be decrypted. Update your API Key or Token first.',
        'CUSTOM_API_DECRYPT_FAILED',
        500
      );
    }

    const publishStatus = publishOptions.publishStatus === 'draft' ? 'draft' : 'published';
    if (publishStatus === 'draft' && !connection.supportsDraftStatus) {
      throw createCustomApiError(
        'This Custom API connection is configured without draft support.',
        'CUSTOM_API_DRAFT_NOT_SUPPORTED',
        400
      );
    }

    const { normalizedUrl: baseNormalizedUrl } = await assertSafeCustomApiDestination(
      connection.endpointUrl,
      { dnsResolver: resolver }
    );

    const publishAsNewPost = Boolean(publishOptions.publishAsNewPost);
    const requestedMode = publishOptions.mode || 'auto'; // 'auto' | 'create' | 'update'
    const existingDestId = article.customApiPublishing?.destinationArticleId || null;
    const sameConnection =
      article.customApiPublishing?.connectionId &&
      String(article.customApiPublishing.connectionId) === String(connection._id);

    let operationType = 'create';
    let targetDestId = null;

    if (!publishAsNewPost && requestedMode !== 'create' && existingDestId && sameConnection) {
      if (!connection.supportsUpdate) {
        throw createCustomApiError(
          'This article was already published to this connection and updates are disabled. Enable "Publish as New Article" to post separately.',
          'CUSTOM_API_UPDATE_NOT_SUPPORTED',
          400
        );
      }
      operationType = 'update';
      targetDestId = existingDestId;
    } else if (requestedMode === 'update') {
      if (!existingDestId) {
        throw createCustomApiError(
          'No previous Custom API article ID exists to update.',
          'CUSTOM_API_NO_EXISTING_POST',
          400
        );
      }
      if (!connection.supportsUpdate) {
        throw createCustomApiError(
          'This Custom API connection does not support updating existing articles.',
          'CUSTOM_API_UPDATE_NOT_SUPPORTED',
          400
        );
      }
      operationType = 'update';
      targetDestId = existingDestId;
    }

    const idempotencyKey = publishOptions.idempotencyKey
      ? String(publishOptions.idempotencyKey).trim().slice(0, 120)
      : null;

    if (idempotencyKey) {
      const existingLog = await CustomApiPublishLog.findOne({
        userId,
        articleId: article._id,
        idempotencyKey
      }).lean();

      if (existingLog) {
        if (existingLog.resultStatus === 'succeeded') {
          return {
            deduplicated: true,
            article: article.toObject(),
            log: existingLog,
            publishResult: {
              destinationArticleId: existingLog.destinationArticleId,
              destinationUrl: existingLog.destinationUrl,
              publishStatus: existingLog.publishStatus,
              operationType: existingLog.operationType,
              httpStatusCode: existingLog.httpStatusCode,
              mappedFieldsSent: existingLog.mappedFieldsSent || []
            }
          };
        }
        if (existingLog.resultStatus === 'in_progress') {
          throw createCustomApiError(
            'A Custom API publish request is already in progress.',
            'CUSTOM_API_PUBLISH_IN_PROGRESS',
            409
          );
        }
      }
    }

    const inFlight = await CustomApiPublishLog.findOne({
      userId,
      articleId: article._id,
      resultStatus: 'in_progress',
      createdAt: { $gte: new Date(Date.now() - IN_FLIGHT_STALE_MS) }
    }).lean();
    if (inFlight) {
      throw createCustomApiError(
        'Publishing via Custom API is already in progress for this article.',
        'CUSTOM_API_PUBLISH_IN_PROGRESS',
        409
      );
    }

    const { payload, mappedFieldsSent } = buildMappedArticlePayload(
      article,
      { ...publishOptions, publishStatus },
      connection
    );

    const targetUrl = resolveTargetPublishUrl(
      connection,
      operationType,
      targetDestId,
      baseNormalizedUrl
    );
    await assertSafeCustomApiDestination(targetUrl, { dnsResolver: resolver });

    const method = operationType === 'update' ? connection.updateMethod || 'PUT' : connection.createMethod || 'POST';
    const headers = {
      ...buildAuthHeaders(
        connection.authType,
        connection.authHeaderName,
        secret,
        connection.testConfig?.customHeaders || []
      ),
      'Content-Type': 'application/json'
    };

    const publishLog = await CustomApiPublishLog.create({
      userId,
      websiteId: website._id,
      articleId: article._id,
      connectionId: connection._id,
      destinationArticleId: targetDestId,
      publishStatus,
      operationType,
      resultStatus: 'in_progress',
      idempotencyKey,
      mappedFieldsSent
    });

    try {
      const apiRes = await safeCustomApiRequest(targetUrl, {
        method,
        headers,
        body: JSON.stringify(payload),
        timeoutMs: REQUEST_TIMEOUT_MS,
        httpFetcher: fetcher,
        dnsResolver: resolver
      });

      if (apiRes.status === 401 || apiRes.status === 403) {
        connection.connectionStatus = CUSTOM_API_CONNECTION_STATUSES.FAILED;
        connection.lastTestedAt = new Date();
        connection.lastTestHttpStatus = apiRes.status;
        connection.lastErrorCode = 'CUSTOM_API_AUTH_FAILED';
        connection.lastErrorMessage = `Endpoint rejected credentials (HTTP ${apiRes.status}).`;
        await connection.save().catch(() => {});

        throw createCustomApiError(
          `Destination API rejected authentication credentials (HTTP ${apiRes.status}). Update your API Key or Token.`,
          'CUSTOM_API_AUTH_FAILED',
          422,
          { httpStatus: apiRes.status }
        );
      }

      if (!apiRes.ok) {
        throw createCustomApiError(
          `Destination API returned HTTP ${apiRes.status || 'unknown'}.`,
          'CUSTOM_API_PUBLISH_FAILED',
          502,
          { httpStatus: apiRes.status || null }
        );
      }

      // Reject explicit { success: false } error payloads wrapped in 200 OK
      if (apiRes.json && typeof apiRes.json === 'object' && apiRes.json.success === false) {
        throw createCustomApiError(
          redactSecretString(apiRes.json.message || 'Destination API reported failure.', [secret]).slice(0, 300),
          'CUSTOM_API_PUBLISH_FAILED',
          422,
          { httpStatus: apiRes.status }
        );
      }

      const extracted = extractCustomApiResponseFields(apiRes.json, connection.responseMappings);
      const finalDestId = extracted.destinationArticleId || targetDestId || null;
      const finalDestUrl = extracted.destinationUrl || (sameConnection ? article.customApiPublishing?.destinationUrl : null) || null;

      const now = new Date();
      article.customApiPublishing = {
        connectionId: connection._id,
        destinationArticleId: finalDestId,
        destinationUrl: finalDestUrl,
        publishStatus,
        endpointUrl: connection.endpointUrl,
        lastPublishedAt: article.customApiPublishing?.lastPublishedAt || now,
        lastUpdatedAt: now
      };
      if (publishStatus === 'published') {
        article.status = ARTICLE_STATUSES.PUBLISHED;
      }
      await article.save();

      if (connection.connectionStatus !== CUSTOM_API_CONNECTION_STATUSES.CONNECTED) {
        connection.connectionStatus = CUSTOM_API_CONNECTION_STATUSES.CONNECTED;
        connection.lastTestedAt = now;
        connection.lastTestHttpStatus = apiRes.status;
        connection.lastErrorCode = null;
        connection.lastErrorMessage = null;
        await connection.save().catch(() => {});
      }

      publishLog.destinationArticleId = finalDestId;
      publishLog.destinationUrl = finalDestUrl;
      publishLog.httpStatusCode = apiRes.status;
      publishLog.resultStatus = 'succeeded';
      await publishLog.save();

      return {
        deduplicated: false,
        article: article.toObject(),
        log: publishLog.toObject(),
        publishResult: {
          destinationArticleId: finalDestId,
          destinationUrl: finalDestUrl,
          publishStatus,
          operationType,
          httpStatusCode: apiRes.status,
          mappedFieldsSent
        }
      };
    } catch (err) {
      const mapped = err?.code ? sanitizeCustomApiNetworkError(err) : classifyCustomApiNetworkOrSslError(err);
      const sanitizedMsg = redactSecretString(mapped.message || 'Custom API publish failed.', [secret]).slice(0, 400);
      publishLog.resultStatus = 'failed';
      publishLog.httpStatusCode = mapped.httpStatus || null;
      publishLog.sanitizedErrorCode = mapped.code || 'CUSTOM_API_PUBLISH_FAILED';
      publishLog.sanitizedErrorMessage = sanitizedMsg;
      await publishLog.save().catch(() => {});
      throw createCustomApiError(sanitizedMsg, mapped.code || 'CUSTOM_API_PUBLISH_FAILED', mapped.status || 422, {
        httpStatus: mapped.httpStatus || null
      });
    }
  }
}

export const customApiService = new CustomApiService();
