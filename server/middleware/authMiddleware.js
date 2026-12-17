import { verifyAuthToken, isAuthTokenRevoked } from '../utils/tokenHelper.js';
import User from '../models/User.js';

/**
 * Middleware to ensure the incoming request is from an authenticated session or valid, unrevoked bearer token.
 * Rejects expired/revoked tokens, deleted accounts, and disabled accounts consistently.
 */
export const ensureAuthenticated = async (req, res, next) => {
  // 1. Session Cookie Authentication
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

  // 2. Bearer Token Authentication
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const payload = verifyAuthToken(token);

    if (payload && payload.id) {
      try {
        const revoked = await isAuthTokenRevoked(token);
        if (revoked) {
          return res.status(401).json({
            success: false,
            code: 'TOKEN_REVOKED',
            message: 'Authentication token has been revoked. Please log in again.'
          });
        }

        const user = await User.findById(payload.id).select('-password');
        if (!user) {
          return res.status(401).json({
            success: false,
            code: 'ACCOUNT_NOT_FOUND',
            message: 'Unauthorized. Account no longer exists.'
          });
        }

        if (user.isDisabled) {
          return res.status(403).json({
            success: false,
            code: 'ACCOUNT_DISABLED',
            message: 'This account has been disabled. Please contact support.'
          });
        }

        const payloadVersion = Number.isInteger(payload.tokenVersion) ? payload.tokenVersion : 0;
        const userVersion = Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0;
        if (payloadVersion !== userVersion) {
          return res.status(401).json({
            success: false,
            code: 'TOKEN_REVOKED',
            message: 'Authentication token has been invalidated. Please log in again.'
          });
        }

        req.user = user;
        return next();
      } catch (err) {
        console.warn('Bearer token user lookup failed:', err.message);
      }
    }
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
