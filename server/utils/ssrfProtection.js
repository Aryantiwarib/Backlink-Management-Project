import dns from 'dns/promises';
import http from 'http';
import https from 'https';
import net from 'net';

let testDnsResolverOverride = null;
let testHttpFetcherOverride = null;

/**
 * Test-only override hook matching LINKORA integration test patterns.
 */
export function setSsrfTestOverrides({ dnsResolver = null, httpFetcher = null } = {}) {
  testDnsResolverOverride = dnsResolver || null;
  testHttpFetcherOverride = httpFetcher || null;
}

const DISALLOWED_EXACT_HOSTS = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  '169.254.169.254',
  '100.100.100.200'
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function createSsrfError(message, code = 'SSRF_BLOCKED', status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function isDisallowedIpv4(ip) {
  const num = ipv4ToInt(ip);
  if (num === null) return true;
  const first = (num >>> 24) & 0xff;
  const second = (num >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8 ("this network")
  if (first === 10) return true; // 10.0.0.0/8 RFC1918 private
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT / Alibaba metadata 100.100.100.200
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 RFC1918 private
  if (first === 192 && second === 0 && ((num >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24 IETF protocol
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 RFC1918 private
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15 benchmarking
  if (first >= 224) return true; // 224.0.0.0/4 multicast & reserved
  return false;
}

export function isDisallowedIp(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;

  // Strip IPv6 zone ID (e.g. fe80::1%en0)
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }

  const version = net.isIP(ip);
  if (version === 4) {
    return isDisallowedIpv4(ip);
  }

  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1)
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
    // NAT64 prefix 64:ff9b::/96
    if (ip.startsWith('64:ff9b:')) {
      return true;
    }
    // ULA fc00::/7 (fc.. / fd.. including AWS IPv6 metadata fd00:ec2::254), link-local fe80::/10, multicast ff..
    const normalizedFirstGroup = ip.split(':')[0].padStart(4, '0');
    if (/^(fc|fd|fe[89ab]|ff)/i.test(normalizedFirstGroup)) {
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Detect non-canonical / encoded IP representations (hex, octal, integer, shorthand) in raw authority host.
 */
function hasUnsafeNumericHostRepresentation(rawAuthorityHost, normalizedHostname) {
  const raw = String(rawAuthorityHost || '').toLowerCase().replace(/^\[|\]$/g, '');
  const norm = String(normalizedHostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw || !norm) return true;

  // Reject single numeric integer (e.g. 2130706433), hex (0x7f000001), or dotted octal/hex forms
  if (/^\d+$/.test(raw) || /^0x[0-9a-f]+$/i.test(raw)) {
    return true;
  }
  if (raw !== norm && net.isIP(norm)) {
    // URL parser converted a shorthand/octal/hex form into a dotted IP
    return true;
  }
  if (raw.split('.').some((label) => /^0[0-7]+$/.test(label) || /^0x[0-9a-f]+$/i.test(label))) {
    return true;
  }
  return false;
}

function isDisallowedHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  if (!h) return true;

  if (DISALLOWED_EXACT_HOSTS.has(h)) return true;
  if (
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

  const domainRegex =
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
  return !domainRegex.test(h);
}

/**
 * Validate URL syntax, protocol, host safety, and resolve DNS to ensure no private/loopback/metadata IP is targeted.
 * Returns normalized URL + pinned public IP addresses for DNS-rebinding defense.
 */
export async function assertSafePublicUrl(
  rawUrl,
  { allowedProtocols = ['https:', 'http:'], allowCustomPorts = false, dnsResolver = null } = {}
) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw createSsrfError('Target URL is required.', 'SSRF_INVALID_URL', 400);
  }

  const trimmed = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createSsrfError('Invalid target URL format.', 'SSRF_INVALID_URL', 400);
  }

  if (!allowedProtocols.includes(parsed.protocol)) {
    throw createSsrfError('Unsupported URL protocol.', 'SSRF_DISALLOWED_PROTOCOL', 400);
  }

  if (parsed.username || parsed.password) {
    throw createSsrfError('Embedded credentials in target URL are not permitted.', 'SSRF_INVALID_URL', 400);
  }

  if (!allowCustomPorts && parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw createSsrfError('Custom network ports are not permitted.', 'SSRF_DISALLOWED_PORT', 400);
  }

  // Extract raw authority host before URL normalization to catch hex/octal/integer encodings
  const afterScheme = trimmed.slice(parsed.protocol.length + 2);
  const authorityPart = afterScheme.split(/[/?#]/)[0];
  const rawHost = authorityPart.replace(/:\d+$/, '');
  const cleanHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');

  if (hasUnsafeNumericHostRepresentation(rawHost, cleanHost)) {
    throw createSsrfError('Unsafe numeric or encoded IP representation blocked.', 'SSRF_UNSAFE_IP_FORMAT', 400);
  }

  if (isDisallowedHostname(cleanHost)) {
    throw createSsrfError(
      'Private, loopback, link-local, or internal host destinations are blocked.',
      'DISALLOWED_NETWORK_DESTINATION',
      400
    );
  }

  if (net.isIP(cleanHost)) {
    if (isDisallowedIp(cleanHost)) {
      throw createSsrfError('Private or internal IP addresses are blocked.', 'DISALLOWED_NETWORK_DESTINATION', 400);
    }
    return {
      url: parsed.toString(),
      hostname: cleanHost,
      resolvedAddresses: [{ address: cleanHost, family: net.isIP(cleanHost) }]
    };
  }

  const resolver = dnsResolver || testDnsResolverOverride;
  let records;
  try {
    records = resolver
      ? await resolver(cleanHost)
      : await dns.lookup(cleanHost, { all: true, verbatim: true });
  } catch {
    throw createSsrfError('DNS resolution failed for target hostname.', 'SSRF_DNS_FAILED', 400);
  }

  const normalizedRecords = (Array.isArray(records) ? records : [records])
    .map((entry) => {
      if (typeof entry === 'string') {
        const fam = net.isIP(entry);
        return fam ? { address: entry, family: fam } : null;
      }
      if (entry && typeof entry.address === 'string') {
        const fam = entry.family || net.isIP(entry.address);
        return fam ? { address: entry.address, family: fam } : null;
      }
      return null;
    })
    .filter(Boolean);

  if (normalizedRecords.length === 0) {
    throw createSsrfError('DNS returned no valid IP addresses for hostname.', 'SSRF_DNS_FAILED', 400);
  }

  for (const record of normalizedRecords) {
    if (isDisallowedIp(record.address)) {
      throw createSsrfError(
        'Target hostname resolved to a private, loopback, or cloud metadata address.',
        'DISALLOWED_NETWORK_DESTINATION',
        400
      );
    }
  }

  return {
    url: parsed.toString(),
    hostname: cleanHost,
    resolvedAddresses: normalizedRecords
  };
}

function executePinnedHttpRequest({ targetUrl, resolvedAddresses, headers = {}, timeoutMs = 10000, maxBytes = 5 * 1024 * 1024 }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const transport = parsed.protocol === 'https:' ? https : http;
    const pinned = resolvedAddresses[0];

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        headers,
        timeout: timeoutMs,
        // Pin socket connection strictly to the already-validated DNS result to mitigate DNS rebinding
        lookup: (_hostname, opts, cb) => {
          if (typeof opts === 'function') {
            return opts(null, pinned.address, pinned.family);
          }
          if (opts && opts.all) {
            return cb(null, resolvedAddresses);
          }
          return cb(null, pinned.address, pinned.family);
        }
      },
      (res) => {
        const contentLengthHeader = res.headers['content-length'];
        if (contentLengthHeader && Number(contentLengthHeader) > maxBytes) {
          res.destroy();
          return reject(createSsrfError('Remote response exceeds maximum allowed size.', 'SSRF_RESPONSE_TOO_LARGE', 413));
        }

        const chunks = [];
        let receivedBytes = 0;

        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxBytes) {
            res.destroy();
            return reject(createSsrfError('Remote response exceeded maximum allowed size.', 'SSRF_RESPONSE_TOO_LARGE', 413));
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks)
          });
        });

        res.on('error', (err) => reject(err));
      }
    );

    req.on('timeout', () => {
      req.destroy(createSsrfError('External request timed out.', 'SSRF_TIMEOUT', 504));
    });

    req.on('error', (err) => reject(err));
    req.end();
  });
}

/**
 * Safely fetch an external URL with initial SSRF+DNS checks, DNS pinning,
 * manual redirect validation on every hop, timeouts, and response size caps.
 */
export async function safeFetchPublicUrl(
  rawUrl,
  {
    headers = {},
    timeoutMs = 10000,
    maxRedirects = 3,
    maxBytes = 5 * 1024 * 1024,
    allowedProtocols = ['https:', 'http:'],
    dnsResolver = null,
    httpFetcher = null
  } = {}
) {
  let currentUrl = rawUrl;
  const fetcher = httpFetcher || testHttpFetcherOverride;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await assertSafePublicUrl(currentUrl, {
      allowedProtocols,
      dnsResolver
    });

    const response = fetcher
      ? await fetcher(validated.url, { headers, timeoutMs, maxBytes, resolvedAddresses: validated.resolvedAddresses })
      : await executePinnedHttpRequest({
          targetUrl: validated.url,
          resolvedAddresses: validated.resolvedAddresses,
          headers,
          timeoutMs,
          maxBytes
        });

    const status = Number(response?.status || 0);
    if (REDIRECT_STATUSES.has(status)) {
      const locationHeader = response?.headers?.get
        ? response.headers.get('location')
        : response?.headers?.location || response?.headers?.Location;

      if (!locationHeader) {
        throw createSsrfError('Redirect response missing Location header.', 'SSRF_INVALID_REDIRECT', 400);
      }
      if (hop >= maxRedirects) {
        throw createSsrfError('Exceeded maximum safe redirect limit.', 'SSRF_TOO_MANY_REDIRECTS', 400);
      }

      currentUrl = new URL(String(locationHeader), validated.url).toString();
      continue;
    }

    const bodyBuffer = Buffer.isBuffer(response?.body)
      ? response.body
      : typeof response?.body === 'string'
        ? Buffer.from(response.body, 'utf8')
        : Buffer.alloc(0);

    if (bodyBuffer.length > maxBytes) {
      throw createSsrfError('Remote response exceeds maximum allowed size.', 'SSRF_RESPONSE_TOO_LARGE', 413);
    }

    return {
      status,
      headers: response?.headers || {},
      body: bodyBuffer,
      finalUrl: validated.url
    };
  }

  throw createSsrfError('Exceeded maximum safe redirect limit.', 'SSRF_TOO_MANY_REDIRECTS', 400);
}
