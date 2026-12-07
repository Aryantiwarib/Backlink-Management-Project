import dns from 'dns/promises';
import net from 'net';
import mongoose from 'mongoose';
import Website from '../../models/Website.js';
import WordPressConnection, {
  WORDPRESS_CONNECTION_STATUSES
} from '../../models/WordPressConnection.js';
import {
  encryptWordPressSecret,
  decryptWordPressSecret,
  resolveWordPressEncryptionKey
} from '../../utils/crypto.js';

const REQUEST_TIMEOUT_MS = Number(process.env.WORDPRESS_REQUEST_TIMEOUT_MS) || 10000;
const MAX_SAFE_REDIRECTS = 2;

let testHttpFetcherOverride = null;
let testDnsResolverOverride = null;

/**
 * Test-only hook mirroring setOpenAIClientOverride / setS3ClientOverride.
 * Pass nulls in after() hooks to reset to live DNS & fetch behavior.
 */
export function setWordPressTestOverrides({ httpFetcher = null, dnsResolver = null } = {}) {
  testHttpFetcherOverride = httpFetcher || null;
  testDnsResolverOverride = dnsResolver || null;
}

function createWpError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function isDisallowedIpv4(ip) {
  const num = ipv4ToInt(ip);
  if (num === null) return true;
  const first = (num >>> 24) & 0xff;
  const second = (num >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8 private
  if (first === 100 && second >= 64 && second <= 127) return true; // CGNAT 100.64.0.0/10
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 private
  if (first === 192 && second === 0 && ((num >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 private
  if (first === 198 && (second === 18 || second === 19)) return true; // benchmark 198.18.0.0/15
  if (first >= 224) return true; // multicast & reserved 224.0.0.0/4+
  return false;
}

export function isDisallowedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  const version = net.isIP(ip);
  if (version === 4) {
    return isDisallowedIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 dotted (::ffff:127.0.0.1) or hex (::ffff:7f00:1)
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) {
        return isDisallowedIpv4(mapped);
      }
      const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isDisallowedIpv4(dotted);
      }
      return true;
    }
    const cleanHex = ip.replace(/^::/, '');
    // ULA fc00::/7 (fc.. or fd..) and link-local fe80::/10 (fe80..febf) and multicast ff..
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)[0-9a-f]*/i.test(cleanHex)) {
      return true;
    }
    return false;
  }
  return true;
}

function isDisallowedHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.localdomain') ||
    h.endsWith('.arpa')
  ) {
    return true;
  }
  if (net.isIP(h)) {
    return isDisallowedIp(h);
  }
  // Must have at least two labels (reject internal single-word service hostnames like "redis" or "db")
  const domainRegex =
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/i;
  return !domainRegex.test(h);
}

/**
 * Synchronously parses and normalizes a WordPress website URL while enforcing
 * strict HTTPS and blocking private/internal hosts, embedded auth, and custom ports.
 */
export function normalizeWordPressUrlSync(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw createWpError('WordPress website URL is required.', 'WP_INVALID_URL', 400);
  }

  let candidate = rawUrl.trim();
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate) || /^[a-zA-Z]+:/.test(candidate);
  if (!hasScheme) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw createWpError(
      'Invalid website URL format. Enter a valid HTTPS domain such as https://example.com.',
      'WP_INVALID_URL',
      400
    );
  }

  if (parsed.protocol !== 'https:') {
    throw createWpError(
      'WordPress connections require HTTPS (https://) so Application Passwords are never transmitted over unencrypted HTTP.',
      'WP_HTTPS_REQUIRED',
      400
    );
  }

  if (parsed.username || parsed.password) {
    throw createWpError(
      'Website URL must not include embedded credentials.',
      'WP_INVALID_URL',
      400
    );
  }

  if (parsed.port && parsed.port !== '443') {
    throw createWpError(
      'Custom non-443 ports are not permitted for WordPress connections.',
      'DISALLOWED_NETWORK_DESTINATION',
      400
    );
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isDisallowedHostname(rawHost)) {
    throw createWpError(
      'Private, local, or internal network destinations are not permitted.',
      'DISALLOWED_NETWORK_DESTINATION',
      400
    );
  }

  // Normalize path cleanly (supports WordPress installed at root or subpath like /blog)
  const rawPath = parsed.pathname || '';
  if (rawPath.includes('..')) {
    throw createWpError('Invalid path in website URL.', 'WP_INVALID_URL', 400);
  }
  const cleanPath = rawPath.replace(/\/+$/, '');
  const normalizedUrl = `https://${rawHost}${cleanPath}`;

  return {
    normalizedUrl,
    hostname: rawHost,
    basePath: cleanPath
  };
}

/**
 * Full async SSRF check: syntax normalization + live DNS resolution verifying
 * zero private/loopback/metadata IPs sit behind a public domain name.
 */
export async function assertSafeWordPressDestination(rawUrl, { dnsResolver = null } = {}) {
  const normalized = normalizeWordPressUrlSync(rawUrl);
  const { hostname } = normalized;

  if (net.isIP(hostname)) {
    if (isDisallowedIp(hostname)) {
      throw createWpError(
        'Private or internal IP addresses are not permitted.',
        'DISALLOWED_NETWORK_DESTINATION',
        400
      );
    }
    return normalized;
  }

  const resolver = dnsResolver || testDnsResolverOverride;
  let records;
  try {
    records = resolver
      ? await resolver(hostname)
      : await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (err) {
    throw createWpError(
      'Could not resolve this WordPress website hostname. Check the domain URL and DNS records.',
      'WP_SITE_UNREACHABLE',
      400
    );
  }

  const addressList = Array.isArray(records)
    ? records.map((r) => (typeof r === 'string' ? r : r?.address)).filter(Boolean)
    : [];

  if (addressList.length === 0) {
    throw createWpError(
      'No DNS address records found for this WordPress domain.',
      'WP_SITE_UNREACHABLE',
      400
    );
  }

  for (const addr of addressList) {
    if (isDisallowedIp(addr)) {
      throw createWpError(
        'Website domain resolves to a restricted private or internal network address.',
        'DISALLOWED_NETWORK_DESTINATION',
        400
      );
    }
  }

  return normalized;
}

function isSameLogicalHost(hostA, hostB) {
  const a = String(hostA || '').toLowerCase().replace(/^www\./, '');
  const b = String(hostB || '').toLowerCase().replace(/^www\./, '');
  return Boolean(a && b && a === b);
}

export function classifyNetworkOrSslError(err) {
  if (err?.code && String(err.code).startsWith('WP_')) {
    return err;
  }
  if (err?.code === 'DISALLOWED_NETWORK_DESTINATION') {
    return err;
  }

  const msg = String(err?.message || '').toLowerCase();
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();

  if (err?.name === 'AbortError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || msg.includes('timed out')) {
    return createWpError(
      'Connection timed out while waiting for the WordPress site to respond.',
      'WP_TIMEOUT',
      504
    );
  }

  if (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    msg.includes('certificate') ||
    msg.includes('ssl') ||
    msg.includes('tls')
  ) {
    return createWpError(
      'HTTPS/SSL certificate verification failed for this WordPress site.',
      'WP_SSL_ERROR',
      422
    );
  }

  return createWpError(
    'Unable to connect to the WordPress website. Verify the URL and ensure the site is online.',
    'WP_SITE_UNREACHABLE',
    422
  );
}

/**
 * Executes an HTTPS request to a WordPress endpoint without following arbitrary redirects
 * and without ever exposing credentials on untrusted redirects or logs.
 */
export async function safeWordPressRequest(
  targetUrl,
  {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = REQUEST_TIMEOUT_MS,
    httpFetcher = null,
    dnsResolver = null
  } = {}
) {
  const fetcher = httpFetcher || testHttpFetcherOverride || globalThis.fetch;
  if (typeof fetcher !== 'function') {
    throw createWpError('HTTP client unavailable on server.', 'WP_HTTP_UNAVAILABLE', 500);
  }

  let currentUrl = targetUrl;
  let redirectCount = 0;

  while (true) {
    const { hostname: currentHost } = await assertSafeWordPressDestination(currentUrl, { dnsResolver });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      response = await fetcher(currentUrl, {
        method,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'LINKORA-WordPress-Connector/1.0',
          ...headers
        },
        ...(body !== undefined ? { body } : {}),
        redirect: 'manual',
        signal: controller.signal
      });
    } catch (fetchErr) {
      throw classifyNetworkOrSslError(fetchErr);
    } finally {
      clearTimeout(timer);
    }

    const status = Number(response?.status || 0);
    if (status >= 300 && status < 400) {
      const locationHeader =
        typeof response.headers?.get === 'function'
          ? response.headers.get('location')
          : response.headers?.location;

      if (!locationHeader) {
        throw createWpError(
          'WordPress endpoint returned an incomplete redirect response.',
          'WP_REDIRECT_BLOCKED',
          422
        );
      }

      // Only follow 307/308 or GET redirects cleanly to same canonical domain
      if (method !== 'GET' && status !== 307 && status !== 308) {
        throw createWpError(
          'Unexpected redirect on WordPress write request was blocked for safety.',
          'WP_REDIRECT_BLOCKED',
          422
        );
      }

      if (redirectCount >= MAX_SAFE_REDIRECTS) {
        throw createWpError(
          'Too many redirects when contacting the WordPress site.',
          'WP_REDIRECT_BLOCKED',
          422
        );
      }

      let nextResolved;
      try {
        nextResolved = new URL(locationHeader, currentUrl).toString();
      } catch {
        throw createWpError(
          'WordPress endpoint returned an invalid redirect URL.',
          'WP_REDIRECT_BLOCKED',
          422
        );
      }

      const nextInfo = await assertSafeWordPressDestination(nextResolved, { dnsResolver });
      if (!isSameLogicalHost(currentHost, nextInfo.hostname)) {
        throw createWpError(
          'Redirect to a different external domain was blocked to protect WordPress credentials.',
          'WP_REDIRECT_BLOCKED',
          422
        );
      }

      currentUrl = nextResolved;
      redirectCount += 1;
      continue;
    }

    let rawText = '';
    try {
      rawText = typeof response.text === 'function' ? await response.text() : '';
    } catch {
      rawText = '';
    }

    let json = null;
    if (rawText) {
      try {
        json = JSON.parse(rawText);
      } catch {
        json = null;
      }
    }

    return {
      status,
      ok: status >= 200 && status < 300,
      json,
      finalUrl: currentUrl
    };
  }
}

async function safeWordPressFetch(targetUrl, options = {}) {
  return safeWordPressRequest(targetUrl, { ...options, method: 'GET' });
}

export function buildBasicAuthHeader(username, appPassword) {
  const cleanUser = String(username || '').trim();
  const cleanSecret = String(appPassword || '').trim();
  const encoded = Buffer.from(`${cleanUser}:${cleanSecret}`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}

/**
 * Verifies live WordPress REST API availability, Application Password authentication,
 * and sufficient post editing/publishing permissions before returning rich site info.
 */
export async function verifyWordPressConnection({
  websiteUrl,
  wordpressUsername,
  applicationPassword,
  httpFetcher = null,
  dnsResolver = null
}) {
  const { normalizedUrl } = await assertSafeWordPressDestination(websiteUrl, { dnsResolver });

  const cleanUsername = String(wordpressUsername || '').trim();
  const cleanSecret = String(applicationPassword || '').trim();
  if (!cleanUsername) {
    throw createWpError('WordPress username is required.', 'WP_USERNAME_REQUIRED', 400);
  }
  if (!cleanSecret) {
    throw createWpError(
      'WordPress Application Password is required.',
      'WP_APP_PASSWORD_REQUIRED',
      400
    );
  }

  // 1. Discover WordPress REST API root (/wp-json/)
  const rootRes = await safeWordPressFetch(`${normalizedUrl}/wp-json/`, {
    httpFetcher,
    dnsResolver
  });

  if (rootRes.status === 404 || !rootRes.json || typeof rootRes.json !== 'object') {
    throw createWpError(
      'WordPress REST API (/wp-json/) was not detected at this URL. Verify WordPress permalinks and REST API access.',
      'WP_REST_API_UNAVAILABLE',
      422
    );
  }

  const namespaces = Array.isArray(rootRes.json.namespaces) ? rootRes.json.namespaces : [];
  if (!namespaces.includes('wp/v2')) {
    throw createWpError(
      'WordPress wp/v2 REST API namespace is disabled or blocked on this site.',
      'WP_REST_API_UNAVAILABLE',
      422
    );
  }

  const siteName = String(rootRes.json.name || '').trim();
  const siteUrl = String(rootRes.json.url || rootRes.json.home || normalizedUrl).trim();

  // 2. Authenticate strictly via WordPress Application Password (/wp/v2/users/me?context=edit)
  const authHeader = buildBasicAuthHeader(cleanUsername, cleanSecret);
  let userRes = await safeWordPressFetch(`${normalizedUrl}/wp-json/wp/v2/users/me?context=edit`, {
    headers: { Authorization: authHeader },
    httpFetcher,
    dnsResolver
  });

  if (userRes.status === 401 || userRes.json?.code === 'rest_not_logged_in' || userRes.json?.code === 'incorrect_password' || userRes.json?.code === 'invalid_username') {
    throw createWpError(
      'Authentication failed: Invalid WordPress username or Application Password.',
      'WP_INVALID_CREDENTIALS',
      422
    );
  }

  // Some setups return 403 on context=edit even for valid creds if role lacks edit capability
  if (userRes.status === 403) {
    const basicUserRes = await safeWordPressFetch(`${normalizedUrl}/wp-json/wp/v2/users/me`, {
      headers: { Authorization: authHeader },
      httpFetcher,
      dnsResolver
    });
    if (basicUserRes.status === 401 || !basicUserRes.ok) {
      throw createWpError(
        'WordPress rejected these credentials or your user role lacks REST API permissions.',
        basicUserRes.status === 401 ? 'WP_INVALID_CREDENTIALS' : 'WP_INSUFFICIENT_PERMISSIONS',
        422
      );
    }
    userRes = basicUserRes;
  }

  if (!userRes.ok || !userRes.json || typeof userRes.json !== 'object' || !userRes.json.id) {
    throw createWpError(
      'Unsupported WordPress response while verifying authenticated user.',
      'WP_UNSUPPORTED_CONFIG',
      422
    );
  }

  // 3. Verify publishing capabilities
  const rawCaps =
    userRes.json.capabilities && typeof userRes.json.capabilities === 'object'
      ? userRes.json.capabilities
      : null;

  let canPublishPosts = Boolean(rawCaps?.publish_posts);
  let canEditPosts = Boolean(rawCaps?.edit_posts);
  let canUploadFiles = Boolean(rawCaps?.upload_files);
  let postTypesAvailable = [];

  // Query post types with edit context to confirm post creation capability
  const typesRes = await safeWordPressFetch(`${normalizedUrl}/wp-json/wp/v2/types?context=edit`, {
    headers: { Authorization: authHeader },
    httpFetcher,
    dnsResolver
  }).catch(() => null);

  if (typesRes?.ok && typesRes.json && typeof typesRes.json === 'object') {
    postTypesAvailable = Object.keys(typesRes.json).slice(0, 12);
    if (!rawCaps && postTypesAvailable.includes('post')) {
      canEditPosts = true;
      canPublishPosts = true;
    }
  } else if (rawCaps === null) {
    // Check /wp/v2/types without edit context as fallback
    const publicTypesRes = await safeWordPressFetch(`${normalizedUrl}/wp-json/wp/v2/types`, {
      headers: { Authorization: authHeader },
      httpFetcher,
      dnsResolver
    }).catch(() => null);
    if (publicTypesRes?.ok && publicTypesRes.json && typeof publicTypesRes.json === 'object') {
      postTypesAvailable = Object.keys(publicTypesRes.json).slice(0, 12);
    }
  }

  if (rawCaps && !canEditPosts && !canPublishPosts) {
    throw createWpError(
      'Authenticated WordPress user does not have permission to edit or publish posts (e.g., Subscriber role). Use an Author, Editor, or Administrator account.',
      'WP_INSUFFICIENT_PERMISSIONS',
      422
    );
  }

  if (!rawCaps && !typesRes?.ok) {
    throw createWpError(
      'Authenticated WordPress user lacks publishing/editorial permissions for REST post endpoints.',
      'WP_INSUFFICIENT_PERMISSIONS',
      422
    );
  }

  return {
    verified: true,
    normalizedUrl,
    siteMetadata: {
      siteName: siteName || normalizedUrl.replace(/^https:\/\//, ''),
      siteUrl,
      restApiAvailable: true,
      authenticatedUser: {
        id: Number(userRes.json.id),
        name: String(userRes.json.name || ''),
        username: String(userRes.json.slug || userRes.json.username || cleanUsername),
        roles: Array.isArray(userRes.json.roles) ? userRes.json.roles.map(String) : []
      },
      publishingCapabilities: {
        canPublishPosts,
        canEditPosts,
        canUploadFiles,
        postTypesAvailable
      }
    }
  };
}

async function resolveOptionalOwnedWebsite(websiteId, userId) {
  if (!websiteId) return null;
  if (!mongoose.Types.ObjectId.isValid(String(websiteId))) {
    throw createWpError('Invalid websiteId format.', 'INVALID_WEBSITE_ID', 400);
  }
  const site = await Website.findOne({ _id: websiteId, userId }).lean();
  if (!site) {
    throw createWpError('Selected LINKORA website not found or access denied.', 'WEBSITE_NOT_FOUND', 404);
  }
  return site._id;
}

class WordPressConnectionService {
  async listConnections({ userId, websiteId = null }) {
    const query = { userId };
    if (websiteId) {
      if (!mongoose.Types.ObjectId.isValid(String(websiteId))) {
        throw createWpError('Invalid websiteId filter.', 'INVALID_WEBSITE_ID', 400);
      }
      query.websiteId = websiteId;
    }

    const docs = await WordPressConnection.find(query).sort({ updatedAt: -1 });
    return docs.map((d) => d.toSafeObject());
  }

  async createConnection({
    userId,
    websiteId = null,
    connectionName = '',
    websiteUrl,
    wordpressUsername,
    applicationPassword,
    runTest = true,
    httpFetcher = null,
    dnsResolver = null
  }) {
    // Ensure server encryption key is present before touching DB
    resolveWordPressEncryptionKey();

    const { normalizedUrl, hostname } = await assertSafeWordPressDestination(websiteUrl, { dnsResolver });
    const cleanUsername = String(wordpressUsername || '').trim();
    if (!cleanUsername) {
      throw createWpError('WordPress username is required.', 'WP_USERNAME_REQUIRED', 400);
    }

    const encryptedApplicationPassword = encryptWordPressSecret(applicationPassword);
    const resolvedWebsiteId = await resolveOptionalOwnedWebsite(websiteId, userId);

    const existing = await WordPressConnection.findOne({ userId, websiteUrl: normalizedUrl });
    if (existing) {
      throw createWpError(
        `A WordPress connection already exists for ${normalizedUrl}. Edit or reconnect the existing entry instead.`,
        'WP_DUPLICATE_CONNECTION',
        409
      );
    }

    const cleanName = String(connectionName || '').trim().slice(0, 100) || hostname;

    let connectionStatus = WORDPRESS_CONNECTION_STATUSES.PENDING;
    let lastTestedAt = null;
    let lastErrorCode = null;
    let lastErrorMessage = null;
    let siteMetadata = {};

    if (runTest) {
      try {
        const testRes = await verifyWordPressConnection({
          websiteUrl: normalizedUrl,
          wordpressUsername: cleanUsername,
          applicationPassword,
          httpFetcher,
          dnsResolver
        });
        connectionStatus = WORDPRESS_CONNECTION_STATUSES.CONNECTED;
        lastTestedAt = new Date();
        siteMetadata = testRes.siteMetadata;
        if (!connectionName && testRes.siteMetadata.siteName) {
          // Use WordPress site name if user left optional connectionName blank
        }
      } catch (err) {
        const mapped = classifyNetworkOrSslError(err);
        // Reject saving unverified invalid connections when runTest is explicitly true
        throw mapped;
      }
    }

    const doc = await WordPressConnection.create({
      userId,
      websiteId: resolvedWebsiteId,
      connectionName:
        String(connectionName || '').trim().slice(0, 100) ||
        siteMetadata?.siteName ||
        hostname,
      websiteUrl: normalizedUrl,
      wordpressUsername: cleanUsername,
      encryptedApplicationPassword,
      connectionStatus,
      lastTestedAt,
      lastErrorCode,
      lastErrorMessage,
      siteMetadata
    });

    return {
      connection: doc.toSafeObject()
    };
  }

  /**
   * Tests either draft credentials directly or an existing owned connection (decrypting server-side).
   */
  async testConnection({
    userId,
    connectionId = null,
    websiteUrl = '',
    wordpressUsername = '',
    applicationPassword = '',
    httpFetcher = null,
    dnsResolver = null
  }) {
    let existingDoc = null;
    let targetUrl = websiteUrl;
    let targetUsername = wordpressUsername;
    let targetSecret = applicationPassword;

    if (connectionId) {
      if (!mongoose.Types.ObjectId.isValid(String(connectionId))) {
        throw createWpError('Valid connectionId is required.', 'WP_INVALID_CONNECTION_ID', 400);
      }
      existingDoc = await WordPressConnection.findOne({ _id: connectionId, userId }).select(
        '+encryptedApplicationPassword'
      );
      if (!existingDoc) {
        throw createWpError('WordPress connection not found or access denied.', 'WP_CONNECTION_NOT_FOUND', 404);
      }

      targetUrl = targetUrl || existingDoc.websiteUrl;
      targetUsername = targetUsername || existingDoc.wordpressUsername;
      if (!targetSecret) {
        targetSecret = existingDoc.getDecryptedApplicationPassword();
        if (!targetSecret) {
          throw createWpError(
            'Stored WordPress credentials could not be decrypted. Please re-enter your Application Password.',
            'WP_CREDENTIAL_DECRYPT_FAILED',
            500
          );
        }
      }
    }

    try {
      const verification = await verifyWordPressConnection({
        websiteUrl: targetUrl,
        wordpressUsername: targetUsername,
        applicationPassword: targetSecret,
        httpFetcher,
        dnsResolver
      });

      if (existingDoc) {
        existingDoc.connectionStatus = WORDPRESS_CONNECTION_STATUSES.CONNECTED;
        existingDoc.lastTestedAt = new Date();
        existingDoc.lastErrorCode = null;
        existingDoc.lastErrorMessage = null;
        existingDoc.siteMetadata = verification.siteMetadata;
        await existingDoc.save();
      }

      return {
        verified: true,
        normalizedUrl: verification.normalizedUrl,
        siteMetadata: verification.siteMetadata,
        connection: existingDoc ? existingDoc.toSafeObject() : null
      };
    } catch (err) {
      const mapped = classifyNetworkOrSslError(err);
      if (existingDoc) {
        existingDoc.connectionStatus = WORDPRESS_CONNECTION_STATUSES.FAILED;
        existingDoc.lastTestedAt = new Date();
        existingDoc.lastErrorCode = mapped.code || 'WP_CONNECTION_FAILED';
        existingDoc.lastErrorMessage = String(mapped.message || 'Connection test failed.').slice(0, 400);
        await existingDoc.save();
      }
      throw mapped;
    }
  }

  async updateConnection({
    userId,
    connectionId,
    updates = {},
    runTest = false,
    httpFetcher = null,
    dnsResolver = null
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(connectionId || ''))) {
      throw createWpError('Valid connectionId is required.', 'WP_INVALID_CONNECTION_ID', 400);
    }

    const doc = await WordPressConnection.findOne({ _id: connectionId, userId }).select(
      '+encryptedApplicationPassword'
    );
    if (!doc) {
      throw createWpError('WordPress connection not found or access denied.', 'WP_CONNECTION_NOT_FOUND', 404);
    }

    let credentialsChanged = false;

    if (updates.connectionName !== undefined) {
      doc.connectionName = String(updates.connectionName || '').trim().slice(0, 100) || doc.websiteUrl.replace(/^https:\/\//, '');
    }

    if (updates.websiteId !== undefined) {
      doc.websiteId = updates.websiteId
        ? await resolveOptionalOwnedWebsite(updates.websiteId, userId)
        : null;
    }

    if (updates.websiteUrl !== undefined) {
      const { normalizedUrl } = await assertSafeWordPressDestination(updates.websiteUrl, { dnsResolver });
      if (normalizedUrl !== doc.websiteUrl) {
        const conflict = await WordPressConnection.findOne({
          userId,
          websiteUrl: normalizedUrl,
          _id: { $ne: doc._id }
        });
        if (conflict) {
          throw createWpError(
            `Another connection already uses ${normalizedUrl}.`,
            'WP_DUPLICATE_CONNECTION',
            409
          );
        }
        doc.websiteUrl = normalizedUrl;
        credentialsChanged = true;
      }
    }

    if (updates.wordpressUsername !== undefined) {
      const cleanUser = String(updates.wordpressUsername || '').trim();
      if (!cleanUser) {
        throw createWpError('WordPress username cannot be empty.', 'WP_USERNAME_REQUIRED', 400);
      }
      if (cleanUser !== doc.wordpressUsername) {
        doc.wordpressUsername = cleanUser;
        credentialsChanged = true;
      }
    }

    if (updates.applicationPassword !== undefined && String(updates.applicationPassword).trim() !== '') {
      resolveWordPressEncryptionKey();
      doc.encryptedApplicationPassword = encryptWordPressSecret(updates.applicationPassword);
      credentialsChanged = true;
    }

    if (credentialsChanged && !runTest) {
      doc.connectionStatus = WORDPRESS_CONNECTION_STATUSES.PENDING;
      doc.lastErrorCode = null;
      doc.lastErrorMessage = null;
    }

    if (runTest) {
      const secret = doc.getDecryptedApplicationPassword();
      if (!secret) {
        throw createWpError(
          'Stored WordPress credentials could not be decrypted. Enter your Application Password again.',
          'WP_CREDENTIAL_DECRYPT_FAILED',
          500
        );
      }
      const verification = await verifyWordPressConnection({
        websiteUrl: doc.websiteUrl,
        wordpressUsername: doc.wordpressUsername,
        applicationPassword: secret,
        httpFetcher,
        dnsResolver
      });
      doc.connectionStatus = WORDPRESS_CONNECTION_STATUSES.CONNECTED;
      doc.lastTestedAt = new Date();
      doc.lastErrorCode = null;
      doc.lastErrorMessage = null;
      doc.siteMetadata = verification.siteMetadata;
    }

    await doc.save();
    return {
      connection: doc.toSafeObject()
    };
  }

  async deleteConnection({ userId, connectionId }) {
    if (!mongoose.Types.ObjectId.isValid(String(connectionId || ''))) {
      throw createWpError('Valid connectionId is required.', 'WP_INVALID_CONNECTION_ID', 400);
    }

    const deleted = await WordPressConnection.findOneAndDelete({ _id: connectionId, userId });
    if (!deleted) {
      throw createWpError('WordPress connection not found or access denied.', 'WP_CONNECTION_NOT_FOUND', 404);
    }

    return {
      deleted: true,
      connectionId: deleted._id.toString()
    };
  }
}

export const wordpressConnectionService = new WordPressConnectionService();
