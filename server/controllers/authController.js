import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import passport from 'passport';
import User from '../models/User.js';
import { createAuthToken, revokeAuthToken, revokeAllUserTokens } from '../utils/tokenHelper.js';
import { issueCsrfToken, CSRF_COOKIE_NAME } from '../middleware/csrfMiddleware.js';
import {
  getSessionCookieOptions,
  getCsrfCookieOptions,
  getClearCookieOptions
} from '../config/cookies.js';
import {
  ensureSessionOAuthBinding,
  issueOAuthState,
  verifyAndConsumeOAuthState,
  issueGoogleExchangeCode,
  consumeGoogleExchangeCode
} from '../services/oauthStateService.js';

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getClientUrl() {
  return (process.env.CLIENT_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
}

/**
 * Register a new user with email & password
 * POST /api/auth/signup
 */
export const signup = async (req, res, next) => {
  try {
    const { name, email, password, confirmPassword } = req.body;

    // Validate required fields
    if (!name || !email || !password || !confirmPassword) {
      return res.status(400).json({
        success: false,
        message: 'All fields (name, email, password, confirm password) are required.'
      });
    }

    const trimmedName = name.trim();
    const normalizedEmail = email.trim().toLowerCase();

    if (trimmedName.length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Name must be at least 2 characters long.'
      });
    }

    if (!emailRegex.test(normalizedEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.'
      });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({
        success: false,
        message: 'Passwords do not match.'
      });
    }

    // Check for existing user — never allow public signup to overwrite or attach credentials to an existing account
    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email address already exists. Please log in.'
      });
    }

    // Hash password using bcrypt
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Create new user in MongoDB
    const newUser = new User({
      name: trimmedName,
      email: normalizedEmail,
      password: hashedPassword,
      providers: ['local'],
      role: 'user'
    });

    await newUser.save();

    // Automatically log in the user after successful registration
    req.login(newUser, (loginErr) => {
      if (req.session) {
        req.session.tokenVersion = newUser.tokenVersion ?? 0;
      }
      const token = createAuthToken(newUser);
      if (loginErr) {
        console.error('Auto-login error after signup:', loginErr);
        return res.status(201).json({
          success: true,
          message: 'Account created successfully. Please log in.',
          data: {
            ...newUser.toSafeObject(),
            token
          }
        });
      }

      const csrfToken = issueCsrfToken(req, res);
      return res.status(201).json({
        success: true,
        message: 'Account created and logged in successfully.',
        csrfToken,
        data: {
          ...newUser.toSafeObject(),
          token
        }
      });
    });
  } catch (error) {
    console.error('Signup error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to create user account.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * Authenticate user with Passport Local Strategy
 * POST /api/auth/login
 */
export const login = (req, res, next) => {
  passport.authenticate('local', (err, user, info) => {
    if (err) {
      console.error('Passport authenticate error:', err);
      return next(err);
    }

    if (!user) {
      return res.status(401).json({
        success: false,
        message: info?.message || 'Invalid email or password.'
      });
    }

    req.login(user, (loginErr) => {
      if (loginErr) {
        console.error('req.login error:', loginErr);
        return next(loginErr);
      }

      if (user.isDisabled) {
        return res.status(403).json({
          success: false,
          code: 'ACCOUNT_DISABLED',
          message: 'This account has been disabled. Please contact support.'
        });
      }

      if (req.session) {
        req.session.tokenVersion = user.tokenVersion ?? 0;
      }

      const safeUser = user.toSafeObject ? user.toSafeObject() : user;
      const token = createAuthToken(user);
      const csrfToken = issueCsrfToken(req, res);
      return res.status(200).json({
        success: true,
        message: 'Logged in successfully.',
        csrfToken,
        data: {
          ...safeUser,
          token
        }
      });
    });
  })(req, res, next);
};

/**
 * Log out user and destroy session
 * POST /api/auth/logout
 */
export const logout = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const bearerToken = authHeader.slice(7).trim();
      if (bearerToken) {
        await revokeAuthToken(bearerToken).catch(() => false);
      }
    }
  } catch (_) {}

  req.logout((err) => {
    if (err) {
      console.error('req.logout error:', err);
      return next(err);
    }

    if (req.session) {
      req.session.destroy((sessionErr) => {
        if (sessionErr) {
          console.error('Session destroy error:', sessionErr);
        }
        res.clearCookie('connect.sid', getClearCookieOptions(getSessionCookieOptions()));
        res.clearCookie(CSRF_COOKIE_NAME, getClearCookieOptions(getCsrfCookieOptions()));
        return res.status(200).json({
          success: true,
          message: 'Logged out successfully.'
        });
      });
    } else {
      res.clearCookie('connect.sid', getClearCookieOptions(getSessionCookieOptions()));
      res.clearCookie(CSRF_COOKIE_NAME, getClearCookieOptions(getCsrfCookieOptions()));
      return res.status(200).json({
        success: true,
        message: 'Logged out successfully.'
      });
    }
  });
};

/**
 * Invalidate all active sessions and Bearer tokens for the authenticated user
 * POST /api/auth/logout-all
 */
export const logoutAll = async (req, res, next) => {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({ success: false, message: 'Unauthorized.' });
    }
    await revokeAllUserTokens(req.user._id);
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      await revokeAuthToken(authHeader.slice(7).trim()).catch(() => false);
    }
    req.logout(() => {
      if (req.session) {
        req.session.destroy(() => {
          res.clearCookie('connect.sid', getClearCookieOptions(getSessionCookieOptions()));
          res.clearCookie(CSRF_COOKIE_NAME, getClearCookieOptions(getCsrfCookieOptions()));
          return res.status(200).json({
            success: true,
            message: 'All sessions and tokens revoked.'
          });
        });
      } else {
        res.clearCookie('connect.sid', getClearCookieOptions(getSessionCookieOptions()));
        res.clearCookie(CSRF_COOKIE_NAME, getClearCookieOptions(getCsrfCookieOptions()));
        return res.status(200).json({
          success: true,
          message: 'All sessions and tokens revoked.'
        });
      }
    });
  } catch (err) {
    return next(err);
  }
};

/**
 * Initiate Google OAuth flow
 * GET /api/auth/google
 */
export const initiateGoogleAuth = async (req, res, next) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      return res.status(500).json({
        success: false,
        message: 'Google OAuth is not configured on the server. Please provide GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'
      });
    }

    const sessionBindingHash = ensureSessionOAuthBinding(req, 'google_login');
    const state = await issueOAuthState({
      kind: 'google_login_state',
      sessionBindingHash,
      returnTo: '/'
    });

    const invokePassport = () =>
      passport.authenticate('google', {
        scope: ['profile', 'email'],
        prompt: 'select_account',
        state
      })(req, res, next);

    if (req.session && typeof req.session.save === 'function') {
      req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        return invokePassport();
      });
      return;
    }

    return invokePassport();
  } catch (err) {
    return next(err);
  }
};

/**
 * Render a clean HTML client-side redirect page.
 * This terminates the multi-hop HTTPS -> HTTP cross-port redirect chain cleanly,
 * preventing Safari and other WebKit browsers from throwing "Safari cannot connect to the server".
 */
const escapeHtmlAttr = (val) =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const sendClientRedirect = (res, targetUrl) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  const safeAttrUrl = escapeHtmlAttr(targetUrl);
  const safeJsUrl = JSON.stringify(String(targetUrl || ''));
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'none'; base-uri 'self'; frame-ancestors 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`
  );
  return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="0;url=${safeAttrUrl}">
  <title>Signing in to LINKORA...</title>
  <style nonce="${nonce}">
    body {
      margin: 0;
      background-color: #0B0D10;
      color: #E2E8F0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      text-align: center;
      padding: 20px;
      box-sizing: border-box;
    }
    .spinner {
      width: 44px;
      height: 44px;
      border: 3px solid rgba(16, 185, 129, 0.2);
      border-top-color: #10B981;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
      margin-bottom: 20px;
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    .title {
      font-size: 16px;
      font-weight: 600;
      color: #FFFFFF;
      margin-bottom: 8px;
    }
    .subtitle {
      font-size: 13px;
      color: #94A3B8;
      margin-bottom: 24px;
    }
    .btn {
      display: inline-block;
      padding: 10px 20px;
      background: #10B981;
      color: #000000;
      text-decoration: none;
      font-weight: 600;
      font-size: 13px;
      border-radius: 8px;
      transition: background 0.2s;
    }
    .btn:hover {
      background: #059669;
    }
  </style>
</head>
<body>
  <div class="spinner"></div>
  <div class="title">Signing in with Google...</div>
  <div class="subtitle">Redirecting to your LINKORA dashboard...</div>
  <a class="btn" href="${safeAttrUrl}">Click here if not redirected automatically</a>
  <script nonce="${nonce}">
    // Immediate client-side top-level navigation to bypass Safari cross-port redirect blocks
    try {
      window.location.replace(${safeJsUrl});
    } catch (_) {
      window.location.href = ${safeJsUrl};
    }
  </script>
</body>
</html>`);
};

/**
 * Handle Google OAuth callback
 * GET /api/auth/google/callback or GET /auth/google/callback
 */
export const handleGoogleCallback = async (req, res, next) => {
  const clientUrl = getClientUrl();

  if (req.query.error) {
    const errorMsg = encodeURIComponent(String(req.query.error));
    return sendClientRedirect(res, `${clientUrl}/login?error=oauth_error&message=${errorMsg}`);
  }

  try {
    await verifyAndConsumeOAuthState({
      stateToken: String(req.query.state || ''),
      expectedKind: 'google_login_state',
      req,
      bindingPurpose: 'google_login',
      requireSessionBinding: Boolean(req?.session)
    });
  } catch (stateErr) {
    console.warn('[GoogleOAuth] Rejected invalid OAuth state:', stateErr.message);
    const errorMsg = encodeURIComponent(stateErr.message || 'Invalid or expired OAuth state');
    return sendClientRedirect(res, `${clientUrl}/login?error=invalid_oauth_state&message=${errorMsg}`);
  }

  passport.authenticate('google', (err, user, info) => {
    if (err) {
      console.error('Google OAuth callback error:', err.message);
      const errorMsg = encodeURIComponent(err.message || 'Google authentication failed');
      return sendClientRedirect(res, `${clientUrl}/login?error=oauth_error&message=${errorMsg}`);
    }

    if (!user) {
      const infoMsg = encodeURIComponent(info?.message || 'Google authentication was cancelled or failed.');
      return sendClientRedirect(res, `${clientUrl}/login?error=oauth_failed&message=${infoMsg}`);
    }

    req.login(user, async (loginErr) => {
      if (loginErr) {
        console.error('req.login error after Google OAuth:', loginErr);
        return sendClientRedirect(res, `${clientUrl}/login?error=session_error&message=Failed+to+establish+session`);
      }

      try {
        if (req.session) {
          req.session.tokenVersion = user.tokenVersion ?? 0;
        }
        // Establish synchronized CSRF token for browser session
        issueCsrfToken(req, res);

        // Issue a short-lived, single-use OAuth exchange code instead of placing any JWT in URL query params
        const exchangeCode = await issueGoogleExchangeCode(user._id);

        const finishRedirect = () =>
          sendClientRedirect(res, `${clientUrl}/?oauth=success&code=${encodeURIComponent(exchangeCode)}`);

        if (req.session && typeof req.session.save === 'function') {
          return req.session.save((saveErr) => {
            if (saveErr) {
              console.error('Session save error after Google OAuth:', saveErr);
            }
            return finishRedirect();
          });
        }

        return finishRedirect();
      } catch (codeErr) {
        console.error('Failed to issue Google OAuth exchange code:', codeErr.message);
        return sendClientRedirect(res, `${clientUrl}/login?error=oauth_error&message=Failed+to+complete+sign+in`);
      }
    });
  })(req, res, next);
};

/**
 * Exchange a short-lived, single-use Google OAuth exchange code for an authenticated Bearer token
 * POST /api/auth/google/exchange
 */
export const exchangeGoogleCode = async (req, res, next) => {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({
        success: false,
        message: 'Authenticated Google session is required to exchange OAuth code.'
      });
    }

    const { code } = req.body || {};
    const verifiedUserId = await consumeGoogleExchangeCode(code, req.user._id.toString());

    const user = await User.findById(verifiedUserId);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authenticated account not found.'
      });
    }

    const csrfToken = issueCsrfToken(req, res);
    const token = createAuthToken(user);
    const safeUser = user.toSafeObject ? user.toSafeObject() : user;

    return res.status(200).json({
      success: true,
      csrfToken,
      data: {
        ...safeUser,
        token
      }
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        code: error.code || 'OAUTH_EXCHANGE_FAILED',
        message: error.message
      });
    }
    return next(error);
  }
};

/**
 * Get current authenticated user
 * GET /api/auth/me
 */
export const getMe = (req, res) => {
  if (!req.user && (!req.isAuthenticated || !req.isAuthenticated())) {
    return res.status(401).json({
      success: false,
      message: 'Not authenticated.'
    });
  }

  const csrfToken = issueCsrfToken(req, res);
  const safeUser = req.user.toSafeObject ? req.user.toSafeObject() : req.user;
  return res.status(200).json({
    success: true,
    csrfToken,
    data: safeUser
  });
};

/**
 * Check whether the user is currently authenticated
 * GET /api/auth/status
 */
export const getStatus = (req, res) => {
  const isAuth = !!req.user || (req.isAuthenticated ? req.isAuthenticated() : false);
  const safeUser = isAuth && req.user ? (req.user.toSafeObject ? req.user.toSafeObject() : req.user) : null;
  const csrfToken = isAuth || req.session?.csrfToken ? issueCsrfToken(req, res) : null;

  return res.status(200).json({
    success: true,
    isAuthenticated: isAuth,
    csrfToken,
    user: safeUser
  });
};

/**
 * Issue or retrieve the current session CSRF token
 * GET /api/auth/csrf-token
 */
export const getCsrfToken = (req, res) => {
  const csrfToken = issueCsrfToken(req, res);
  return res.status(200).json({
    success: true,
    csrfToken
  });
};

/**
 * Set or update local password for an authenticated account
 * POST /api/auth/set-password
 * - Google-only accounts without a local password must be currently authenticated.
 * - Accounts that already have a local password must verify currentPassword.
 * - Preserves existing roles (e.g. admin), Google link, and account ownership.
 */
export const setPassword = async (req, res, next) => {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required to set or update a password.'
      });
    }

    const { password, confirmPassword, currentPassword, confirmEmail, email } = req.body || {};

    if (!password || typeof password !== 'string' || !confirmPassword || typeof confirmPassword !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Password and confirmPassword are required.'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.'
      });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({
        success: false,
        message: 'Passwords do not match.'
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authenticated account not found.'
      });
    }

    const suppliedEmail = confirmEmail ?? email;
    if (suppliedEmail !== undefined) {
      if (typeof suppliedEmail !== 'string' || suppliedEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
        return res.status(403).json({
          success: false,
          message: 'Confirmed email does not match the authenticated account.'
        });
      }
    }

    if (user.password) {
      if (!currentPassword || typeof currentPassword !== 'string') {
        return res.status(400).json({
          success: false,
          message: 'Current password is required to change an existing password.'
        });
      }
      const isMatch = await user.comparePassword(currentPassword);
      if (!isMatch) {
        return res.status(401).json({
          success: false,
          message: 'Current password is incorrect.'
        });
      }
    } else {
      const isGoogleLinked = Boolean(
        user.googleId || (Array.isArray(user.providers) && user.providers.includes('google'))
      );
      if (!isGoogleLinked) {
        return res.status(403).json({
          success: false,
          message: 'Account state cannot set a local password without existing authentication provider verification.'
        });
      }
    }

    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(password, salt);
    if (!Array.isArray(user.providers)) {
      user.providers = ['local'];
    } else if (!user.providers.includes('local')) {
      user.providers.push('local');
    }

    // Invalidate all prior sessions and Bearer tokens upon password setup/change
    user.tokenVersion = (Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0) + 1;

    await user.save();

    // Explicitly revoke the caller's old Bearer token if presented
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && /^bearer\s+/i.test(authHeader.trim())) {
      const oldBearerToken = authHeader.trim().slice(6).trim();
      if (oldBearerToken) {
        await revokeAuthToken(oldBearerToken).catch(() => false);
      }
    }

    req.user = user;
    if (req.session) {
      req.session.tokenVersion = user.tokenVersion;
    }

    const csrfToken = issueCsrfToken(req, res);
    const refreshedToken = createAuthToken(user);

    const sendResponse = () =>
      res.status(200).json({
        success: true,
        message: 'Local password configured successfully.',
        csrfToken,
        data: {
          ...user.toSafeObject(),
          token: refreshedToken
        }
      });

    if (req.session && typeof req.session.save === 'function') {
      return req.session.save((saveErr) => {
        if (saveErr) {
          console.error('Session save error after password update:', saveErr);
        }
        return sendResponse();
      });
    }

    return sendResponse();
  } catch (error) {
    return next(error);
  }
};
