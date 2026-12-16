import crypto from 'crypto';
import { isOriginAllowed } from './corsConfig.js';
import { verifyAuthToken } from '../utils/tokenHelper.js';

export const CSRF_COOKIE_NAME = 'linkora_csrf';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function hasValidBearerAuthorization(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return false;
  const decoded = verifyAuthToken(token);
  return Boolean(decoded && (decoded.id || decoded.userId));
}

function extractRefererOrigin(referer) {
  if (!referer || typeof referer !== 'string') return '';
  try {
    return new URL(referer).origin;
  } catch {
    return '';
  }
}

/**
 * Ensure a per-session CSPRNG CSRF token exists and synchronize it to the client cookie.
 */
export function issueCsrfToken(req, res) {
  if (!req.session) {
    return null;
  }

  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }

  const isProd = process.env.NODE_ENV === 'production';
  res.cookie(CSRF_COOKIE_NAME, req.session.csrfToken, {
    httpOnly: false,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000
  });

  return req.session.csrfToken;
}

/**
 * Enforce CSRF protection on cookie/session-authenticated state-changing requests.
 * - Rejects untrusted Origin or Referer headers when present.
 * - Requires a valid X-CSRF-Token matching req.session.csrfToken for cookie-authenticated mutations.
 * - Never permits pre-existing session cookie mutations without CSRF verification.
 */
export function csrfProtection(req, res, next) {
  // Always ensure authenticated sessions maintain a synchronized CSRF cookie
  if (req.session && (req.session.csrfToken || (req.isAuthenticated && req.isAuthenticated()))) {
    issueCsrfToken(req, res);
  }

  if (SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
    return next();
  }

  // Enforce Origin allowlist even if non-preflighted cross-origin POST reaches middleware
  const requestOrigin = req.headers.origin;
  if (requestOrigin && !isOriginAllowed(requestOrigin)) {
    return res.status(403).json({
      success: false,
      code: 'CSRF_ORIGIN_FORBIDDEN',
      message: 'Cross-origin state-changing request rejected.'
    });
  }

  const cookies = parseCookies(req.headers.cookie);
  const hasSessionCookie = Boolean(cookies['connect.sid']);
  const isCookieSessionActive = Boolean(
    (req.isAuthenticated && req.isAuthenticated()) ||
    req.session?.passport?.user
  );

  // Enforce Referer origin on any mutation carrying a session cookie when Origin is omitted
  if ((isCookieSessionActive || hasSessionCookie) && !requestOrigin && req.headers.referer) {
    const refererOrigin = extractRefererOrigin(req.headers.referer);
    if (!refererOrigin || !isOriginAllowed(refererOrigin)) {
      return res.status(403).json({
        success: false,
        code: 'CSRF_ORIGIN_FORBIDDEN',
        message: 'Untrusted request referer rejected.'
      });
    }
  }

  // If request relies on an authenticated cookie session without a verified non-cookie Bearer token,
  // or if an X-CSRF-Token header is explicitly provided, verify against session CSRF token.
  const providedHeaderToken = req.headers['x-csrf-token'];
  const usesVerifiedBearer = hasValidBearerAuthorization(req);

  if (isCookieSessionActive && !usesVerifiedBearer) {
    const sessionToken = req.session?.csrfToken;
    const headerStr = Array.isArray(providedHeaderToken) ? providedHeaderToken[0] : providedHeaderToken;

    if (!sessionToken || !timingSafeEqualString(headerStr, sessionToken)) {
      return res.status(403).json({
        success: false,
        code: 'CSRF_TOKEN_INVALID',
        message: 'Invalid or missing CSRF token.'
      });
    }
  } else if (providedHeaderToken && req.session?.csrfToken) {
    const headerStr = Array.isArray(providedHeaderToken) ? providedHeaderToken[0] : providedHeaderToken;
    if (!timingSafeEqualString(headerStr, req.session.csrfToken)) {
      return res.status(403).json({
        success: false,
        code: 'CSRF_TOKEN_INVALID',
        message: 'Invalid CSRF token.'
      });
    }
  }

  return next();
}
