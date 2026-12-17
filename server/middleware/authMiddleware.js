import { verifyAuthToken, isAuthTokenRevoked } from '../utils/tokenHelper.js';
import User from '../models/User.js';

function extractExplicitBearerHeader(req) {
  const rawAuth = req?.headers?.authorization;
  if (typeof rawAuth !== 'string') return { explicit: false, token: '' };
  const trimmed = rawAuth.trim();
  if (!/^bearer(?:\s+|$)/i.test(trimmed)) {
    return { explicit: false, token: '' };
  }
  return { explicit: true, rawAuth, token: trimmed.slice(6).trim() };
}

/**
 * Validate an explicitly supplied Bearer token once per request (signature, exp, revocation, DB account & tokenVersion).
 * Caches result on req._bearerAuthCache so csrfProtection and ensureAuthenticated never issue duplicate DB queries.
 */
export async function resolveBearerRequest(req) {
  const { explicit, rawAuth, token } = extractExplicitBearerHeader(req);
  if (!explicit) {
    return { explicit: false, valid: false };
  }

  if (req._bearerAuthCache && req._bearerAuthCache.rawAuth === rawAuth) {
    return req._bearerAuthCache;
  }

  const cacheResult = (result) => {
    req._bearerAuthCache = { rawAuth, explicit: true, ...result };
    return req._bearerAuthCache;
  };

  if (!token) {
    return cacheResult({
      valid: false,
      status: 401,
      code: 'INVALID_AUTH_TOKEN',
      message: 'Unauthorized. Please log in to access this resource.'
    });
  }

  const payload = verifyAuthToken(token);
  const userId = payload?.id || payload?.userId;
  if (!payload || !userId) {
    return cacheResult({
      valid: false,
      status: 401,
      code: 'INVALID_AUTH_TOKEN',
      message: 'Unauthorized. Please log in to access this resource.'
    });
  }

  const payloadVersion = Number.isInteger(payload.tokenVersion) ? payload.tokenVersion : 0;

  // Zero-DB-query fast reject if Passport session already loaded this user with a disabled status or newer tokenVersion
  if (req.user && String(req.user._id || req.user.id) === String(userId)) {
    if (req.user.isDisabled) {
      return cacheResult({
        valid: false,
        status: 403,
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Please contact support.'
      });
    }
    const loadedVersion = Number.isInteger(req.user.tokenVersion) ? req.user.tokenVersion : 0;
    if (payloadVersion !== loadedVersion) {
      return cacheResult({
        valid: false,
        status: 401,
        code: 'TOKEN_REVOKED',
        message: 'Authentication token has been invalidated. Please log in again.'
      });
    }
  }

  const revoked = await isAuthTokenRevoked(token);
  if (revoked) {
    return cacheResult({
      valid: false,
      status: 401,
      code: 'TOKEN_REVOKED',
      message: 'Authentication token has been revoked. Please log in again.'
    });
  }

  const user =
    req.user && String(req.user._id || req.user.id) === String(userId)
      ? req.user
      : await User.findById(userId).select('-password');

  if (!user) {
    return cacheResult({
      valid: false,
      status: 401,
      code: 'ACCOUNT_NOT_FOUND',
      message: 'Unauthorized. Account no longer exists.'
    });
  }

  if (user.isDisabled) {
    return cacheResult({
      valid: false,
      status: 403,
      code: 'ACCOUNT_DISABLED',
      message: 'This account has been disabled. Please contact support.'
    });
  }

  const userVersion = Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0;
  if (payloadVersion !== userVersion) {
    return cacheResult({
      valid: false,
      status: 401,
      code: 'TOKEN_REVOKED',
      message: 'Authentication token has been invalidated. Please log in again.'
    });
  }

  return cacheResult({ valid: true, token, payload, user });
}

/**
 * Middleware to ensure the incoming request is from an authenticated session or valid, unrevoked bearer token.
 * Rejects expired/revoked tokens, deleted accounts, and disabled accounts consistently.
 * Never silently falls back to session cookies when an invalid/revoked Bearer token is explicitly supplied.
 */
export const ensureAuthenticated = async (req, res, next) => {
  // 1. Explicit Bearer Token Authentication (never falls back to session cookies if invalid/revoked)
  try {
    const bearerResult = await resolveBearerRequest(req);
    if (bearerResult.explicit) {
      if (bearerResult.valid) {
        req.user = bearerResult.user;
        return next();
      }
      return res.status(bearerResult.status || 401).json({
        success: false,
        code: bearerResult.code || 'INVALID_AUTH_TOKEN',
        message: bearerResult.message || 'Unauthorized. Please log in to access this resource.'
      });
    }
  } catch (err) {
    console.warn('Bearer token verification failed:', err.message);
    return res.status(401).json({
      success: false,
      message: 'Unauthorized. Please log in to access this resource.'
    });
  }

  // 2. Session Cookie Authentication
  if (req.isAuthenticated && req.isAuthenticated() && req.user) {
    if (req.user.isDisabled) {
      if (typeof req.logout === 'function') {
        req.logout(() => {});
      }
      return res.status(403).json({
        success: false,
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled. Please contact support.'
      });
    }

    const sessionTokenVersion = req.session?.tokenVersion;
    const currentTokenVersion = Number.isInteger(req.user.tokenVersion) ? req.user.tokenVersion : 0;
    if (sessionTokenVersion !== undefined && sessionTokenVersion !== currentTokenVersion) {
      if (typeof req.logout === 'function') {
        req.logout(() => {});
      }
      return res.status(401).json({
        success: false,
        code: 'SESSION_REVOKED',
        message: 'Your session is no longer valid. Please log in again.'
      });
    }

    return next();
  }

  return res.status(401).json({
    success: false,
    message: 'Unauthorized. Please log in to access this resource.'
  });
};

/**
 * Authoritative server-side Admin authorization middleware.
 * Never trusts client-supplied role claims and re-verifies current DB role & account status.
 */
export const ensureAdmin = async (req, res, next) => {
  if (!req.user || !req.user._id) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized. Please log in to access this resource.'
    });
  }

  try {
    const authoritativeUser = await User.findById(req.user._id)
      .select('role isDisabled tokenVersion')
      .lean();

    if (!authoritativeUser) {
      return res.status(401).json({
        success: false,
        code: 'ACCOUNT_NOT_FOUND',
        message: 'Unauthorized. Account no longer exists.'
      });
    }

    if (authoritativeUser.isDisabled) {
      return res.status(403).json({
        success: false,
        code: 'ACCOUNT_DISABLED',
        message: 'This account has been disabled.'
      });
    }

    if (authoritativeUser.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Admin privileges required.'
      });
    }

    req.user.role = authoritativeUser.role;
    return next();
  } catch (err) {
    return next(err);
  }
};
