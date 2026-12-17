import crypto from 'crypto';
import mongoose from 'mongoose';
import OAuthState from '../models/OAuthState.js';
import { resolveOAuthStateSecret } from '../config/secrets.js';

const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_EXCHANGE_CODE_TTL_MS = 90 * 1000; // 90 seconds

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signPayload(payloadObj) {
  const payloadStr = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', resolveOAuthStateSecret())
    .update(payloadStr)
    .digest('base64url');
  return `${payloadStr}.${sig}`;
}

function verifySignedToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadStr, sig] = parts;
  if (!payloadStr || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', resolveOAuthStateSecret())
    .update(payloadStr)
    .digest('base64url');

  if (!timingSafeEqualString(sig, expectedSig)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(payloadStr, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function sanitizeReturnTo(rawReturnTo, fallback = '/outreach') {
  if (!rawReturnTo || typeof rawReturnTo !== 'string') return fallback;
  const trimmed = rawReturnTo.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  if (/[\r\n\0]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

/**
 * Bind an OAuth flow to the caller's Express session using a CSPRNG secret held in session state.
 */
export function ensureSessionOAuthBinding(req, purpose = 'default') {
  if (!req || !req.session) return null;
  if (!req.session.oauthBindings || typeof req.session.oauthBindings !== 'object') {
    req.session.oauthBindings = {};
  }
  if (!req.session.oauthBindings[purpose]) {
    req.session.oauthBindings[purpose] = crypto.randomBytes(24).toString('hex');
  }
  return sha256Hex(req.session.oauthBindings[purpose]);
}

export function readSessionOAuthBindingHash(req, purpose = 'default') {
  const secret = req?.session?.oauthBindings?.[purpose];
  if (!secret || typeof secret !== 'string') return null;
  return sha256Hex(secret);
}

function createOAuthStateError(message, code = 'INVALID_OAUTH_STATE', status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

/**
 * Create a cryptographically random, signed, single-use OAuth state token stored server-side.
 */
export async function issueOAuthState({
  kind,
  userId = null,
  sessionBindingHash = null,
  returnTo = '/outreach',
  ttlMs = DEFAULT_STATE_TTL_MS
}) {
  const nonce = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const expiresAtMs = now + ttlMs;
  const safeReturnTo = sanitizeReturnTo(returnTo);

  if (mongoose.connection.readyState === 1) {
    await OAuthState.create({
      kind,
      tokenHash: sha256Hex(nonce),
      userId: userId || null,
      sessionBindingHash: sessionBindingHash || null,
      returnTo: safeReturnTo,
      expiresAt: new Date(expiresAtMs),
      usedAt: null
    });
  }

  return signPayload({
    v: 1,
    kind,
    nonce,
    uid: userId ? String(userId) : null,
    rt: safeReturnTo,
    iat: now,
    exp: expiresAtMs
  });
}

/**
 * Verify signature, expiry, session binding, user ownership, and atomically consume single-use OAuth state.
 */
export async function verifyAndConsumeOAuthState({
  stateToken,
  expectedKind,
  req = null,
  bindingPurpose = 'default',
  authenticatedUserId = null,
  requireSessionBinding = true
}) {
  const payload = verifySignedToken(stateToken);
  if (!payload || payload.v !== 1 || payload.kind !== expectedKind || !payload.nonce) {
    throw createOAuthStateError('Invalid or tampered OAuth state parameter.', 'INVALID_OAUTH_STATE', 400);
  }

  if (!payload.exp || Date.now() > Number(payload.exp)) {
    throw createOAuthStateError('OAuth state has expired. Please try again.', 'EXPIRED_OAUTH_STATE', 400);
  }

  if ((expectedKind === 'gmail_state' || expectedKind === 'gsc_state') && !payload.uid) {
    throw createOAuthStateError('OAuth state missing user binding.', 'INVALID_OAUTH_STATE', 400);
  }

  // Reject cross-user callbacks before touching persistent state
  if (authenticatedUserId && payload.uid && String(authenticatedUserId) !== String(payload.uid)) {
    throw createOAuthStateError(
      'OAuth state belongs to a different LINKORA user session.',
      'CROSS_USER_OAUTH_STATE',
      403
    );
  }

  const tokenHash = sha256Hex(payload.nonce);

  if (mongoose.connection.readyState !== 1) {
    throw createOAuthStateError('OAuth state verification store unavailable.', 'OAUTH_STORE_UNAVAILABLE', 503);
  }

  // Inspect existing record first so session/user checks cannot accidentally consume another user's state
  const existing = await OAuthState.findOne({ kind: expectedKind, tokenHash });
  if (!existing) {
    throw createOAuthStateError('OAuth state is unrecognized or invalid.', 'INVALID_OAUTH_STATE', 400);
  }
  if (existing.usedAt) {
    throw createOAuthStateError('OAuth state has already been used.', 'REPLAYED_OAUTH_STATE', 400);
  }
  if (existing.expiresAt.getTime() <= Date.now()) {
    throw createOAuthStateError('OAuth state has expired. Please try again.', 'EXPIRED_OAUTH_STATE', 400);
  }

  if (authenticatedUserId && existing.userId && String(existing.userId) !== String(authenticatedUserId)) {
    throw createOAuthStateError(
      'OAuth state belongs to a different LINKORA user.',
      'CROSS_USER_OAUTH_STATE',
      403
    );
  }

  const callerBindingHash = req ? readSessionOAuthBindingHash(req, bindingPurpose) : null;
  if (existing.sessionBindingHash) {
    if (!callerBindingHash || !timingSafeEqualString(callerBindingHash, existing.sessionBindingHash)) {
      throw createOAuthStateError(
        'OAuth session binding mismatch. Start the connection flow again from the same browser session.',
        'SESSION_MISMATCH_OAUTH_STATE',
        403
      );
    }
  } else if (requireSessionBinding && req?.session) {
    throw createOAuthStateError('Missing session binding on OAuth state.', 'SESSION_MISMATCH_OAUTH_STATE', 403);
  }

  // Atomically mark state consumed exactly once
  const consumed = await OAuthState.findOneAndUpdate(
    {
      _id: existing._id,
      kind: expectedKind,
      usedAt: null,
      expiresAt: { $gt: new Date() }
    },
    { $set: { usedAt: new Date() } },
    { returnDocument: 'after' }
  );

  if (!consumed) {
    throw createOAuthStateError('OAuth state has already been consumed or expired.', 'REPLAYED_OAUTH_STATE', 400);
  }

  return {
    userId: consumed.userId ? consumed.userId.toString() : null,
    returnTo: sanitizeReturnTo(consumed.returnTo || payload.rt),
    nonce: payload.nonce
  };
}

/**
 * Inspect state returnTo cleanly ONLY when signature validates (used on provider error redirects).
 */
export function extractVerifiedReturnTo(stateToken, expectedKind, fallback = '/outreach') {
  const payload = verifySignedToken(stateToken);
  if (!payload || payload.kind !== expectedKind) {
    return fallback;
  }
  return sanitizeReturnTo(payload.rt, fallback);
}

/**
 * Issue a short-lived, cryptographically random, single-use OAuth login exchange code.
 */
export async function issueGoogleExchangeCode(userId, ttlMs = DEFAULT_EXCHANGE_CODE_TTL_MS) {
  const code = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlMs);

  await OAuthState.create({
    kind: 'google_exchange_code',
    tokenHash: sha256Hex(code),
    userId,
    expiresAt,
    usedAt: null
  });

  return code;
}

/**
 * Verify and consume a short-lived single-use Google OAuth exchange code.
 */
export async function consumeGoogleExchangeCode(code, authenticatedUserId = null) {
  if (!code || typeof code !== 'string' || !code.trim()) {
    throw createOAuthStateError('OAuth exchange code is required.', 'OAUTH_CODE_REQUIRED', 400);
  }

  const tokenHash = sha256Hex(code.trim());
  const existing = await OAuthState.findOne({
    kind: 'google_exchange_code',
    tokenHash
  });

  if (!existing) {
    throw createOAuthStateError('Invalid OAuth exchange code.', 'OAUTH_CODE_INVALID', 400);
  }

  if (existing.usedAt) {
    throw createOAuthStateError('OAuth exchange code has already been used.', 'OAUTH_CODE_REPLAYED', 400);
  }

  if (existing.expiresAt.getTime() <= Date.now()) {
    throw createOAuthStateError('OAuth exchange code has expired.', 'OAUTH_CODE_EXPIRED', 400);
  }

  if (
    authenticatedUserId &&
    existing.userId &&
    String(existing.userId) !== String(authenticatedUserId)
  ) {
    throw createOAuthStateError(
      'OAuth exchange code does not belong to the authenticated session.',
      'OAUTH_CODE_USER_MISMATCH',
      403
    );
  }

  const consumed = await OAuthState.findOneAndUpdate(
    {
      _id: existing._id,
      kind: 'google_exchange_code',
      usedAt: null,
      expiresAt: { $gt: new Date() }
    },
    { $set: { usedAt: new Date() } },
    { returnDocument: 'after' }
  );

  if (!consumed) {
    throw createOAuthStateError('OAuth exchange code has already been consumed or expired.', 'OAUTH_CODE_REPLAYED', 400);
  }

  return consumed.userId.toString();
}
