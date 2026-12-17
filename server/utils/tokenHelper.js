import crypto from 'crypto';
import mongoose from 'mongoose';
import { resolveJwtSecret } from '../config/secrets.js';
import RevokedToken from '../models/RevokedToken.js';
import User from '../models/User.js';

const DEFAULT_AUTH_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function getSecret() {
  return resolveJwtSecret();
}

export function getDefaultAuthTokenTtlMs() {
  const configured = Number.parseInt(process.env.AUTH_TOKEN_TTL_MS || '', 10);
  if (Number.isInteger(configured) && configured > 0) {
    return configured;
  }
  return DEFAULT_AUTH_TOKEN_TTL_MS;
}

function hashTokenValue(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Creates an HMAC-SHA256 signed bearer token with unique jti and tokenVersion claim
 * so logout and account disablement/revocation can invalidate issued tokens server-side.
 *
 * @param {Object} user - User document or object with _id/id, email, role, tokenVersion
 * @param {number} expiresInMs - Expiration duration in milliseconds (default: 24 hours)
 * @returns {string} URL-safe signed bearer token
 */
export function createAuthToken(user, expiresInMs = getDefaultAuthTokenTtlMs()) {
  const userId = user._id ? user._id.toString() : user.id ? user.id.toString() : '';
  const now = Date.now();
  const payload = {
    id: userId,
    email: user.email || '',
    role: user.role || 'user',
    tokenVersion: Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + expiresInMs
  };

  const payloadStr = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSecret())
    .update(payloadStr)
    .digest('base64url');

  return `${payloadStr}.${signature}`;
}

/**
 * Verifies the HMAC-SHA256 signature and expiration of an auth token.
 *
 * @param {string} token - Signed bearer token
 * @returns {Object|null} Decoded payload or null if invalid/expired
 */
export function verifyAuthToken(token) {
  if (!token || typeof token !== 'string') return null;

  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [payloadStr, signature] = parts;
  if (!payloadStr || !signature) return null;

  // Re-generate signature to verify integrity
  const expectedSignature = crypto
    .createHmac('sha256', getSecret())
    .update(payloadStr)
    .digest('base64url');

  // Constant-time comparison to prevent timing attacks
  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadStr, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object' || !payload.id) {
      return null;
    }
    if (!payload.exp || Date.now() > payload.exp) {
      return null; // Expired
    }
    if (payload.iat && payload.iat > Date.now() + 60 * 1000) {
      return null; // Reject far-future issued timestamps
    }
    return payload;
  } catch (_) {
    return null;
  }
}

/**
 * Revoke a specific Bearer token immediately on logout.
 */
export async function revokeAuthToken(token) {
  const payload = verifyAuthToken(token);
  if (!payload) return false;
  if (mongoose.connection.readyState !== 1) return false;

  const tokenHash = hashTokenValue(token);
  const expiresAt = new Date(payload.exp || Date.now() + getDefaultAuthTokenTtlMs());

  await RevokedToken.updateOne(
    { tokenHash },
    {
      $setOnInsert: {
        tokenHash,
        jti: payload.jti || null,
        userId: mongoose.Types.ObjectId.isValid(payload.id) ? payload.id : null,
        expiresAt
      }
    },
    { upsert: true }
  );

  return true;
}

/**
 * Check whether a verified Bearer token has been explicitly revoked.
 */
export async function isAuthTokenRevoked(token) {
  if (!token || mongoose.connection.readyState !== 1) return false;
  const tokenHash = hashTokenValue(token);
  const record = await RevokedToken.findOne({ tokenHash }).select('_id').lean();
  return Boolean(record);
}

/**
 * Invalidate all previously issued sessions and Bearer tokens for a user.
 */
export async function revokeAllUserTokens(userId) {
  if (!userId || mongoose.connection.readyState !== 1) return;
  await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
}
