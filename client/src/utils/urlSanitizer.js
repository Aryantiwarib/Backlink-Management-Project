import DOMPurify from 'dompurify';

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_DOMPURIFY_URI_RE =
  /^(?:https?:\/\/|\/(?![\\/])|data:image\/(?:png|jpeg|jpg|webp|gif);base64,)/i;

function cleanRawUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  return rawUrl.replace(CONTROL_CHARS_RE, '').trim();
}

/**
 * Validates and sanitizes navigation / external anchor URLs.
 * Allows only explicit http:/https: URLs or safe single-slash relative paths.
 * Rejects javascript:, vbscript:, data:, file:, protocol-relative //, and backslash bypasses.
 *
 * @param {string} rawUrl
 * @returns {string|null}
 */
export function sanitizeSafeHttpUrl(rawUrl) {
  const cleaned = cleanRawUrl(rawUrl);
  if (!cleaned) return null;

  if (cleaned.startsWith('/')) {
    if (cleaned.startsWith('//') || cleaned.includes('\\')) {
      return null;
    }
    return cleaned;
  }

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Normalizes a website domain/URL safely for outbound external links (e.g. prospectUrl / site.url).
 * Prepends https:// only if there is no scheme at all and no colon ambiguity.
 */
export function sanitizeExternalSiteUrl(rawUrl) {
  const cleaned = cleanRawUrl(rawUrl);
  if (!cleaned) return null;
  const direct = sanitizeSafeHttpUrl(cleaned);
  if (direct) return direct;
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/.*)?$/.test(cleaned) && !cleaned.includes(':')) {
    return sanitizeSafeHttpUrl(`https://${cleaned}`);
  }
  return null;
}

/**
 * Validates and sanitizes dynamic image src URLs.
 * Permits http:/https:, safe root-relative paths, and strict base64 raster data images (excluding SVG/HTML).
 *
 * @param {string} rawUrl
 * @returns {string|null}
 */
export function sanitizeImageUrl(rawUrl) {
  const cleaned = cleanRawUrl(rawUrl);
  if (!cleaned) return null;

  if (SAFE_DATA_IMAGE_RE.test(cleaned)) {
    return cleaned;
  }

  return sanitizeSafeHttpUrl(cleaned);
}

/**
 * Sanitizes untrusted or generated HTML strings using DOMPurify (or strict SSR fallback).
 */
export function sanitizeHtmlContent(dirtyHtml) {
  const input = String(dirtyHtml ?? '');
  if (!input) return '';

  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    return DOMPurify.sanitize(input, {
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'svg'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'style'],
      ALLOWED_URI_REGEXP: SAFE_DOMPURIFY_URI_RE
    });
  }

  // Deterministic non-DOM fallback for Node/SSR environments
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<(iframe|object|embed|form|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '');
}
