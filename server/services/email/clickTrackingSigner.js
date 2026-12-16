import crypto from 'crypto';
import { resolveClickTrackingSecret } from '../../config/secrets.js';

const DEFAULT_LINK_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 year

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Compute an HMAC-SHA256 signature binding trackingId, expiry timestamp, and destination URL.
 */
export function signClickTrackingParams(trackingId, destinationUrl, ttlMs = DEFAULT_LINK_TTL_MS) {
  const exp = String(Date.now() + ttlMs);
  const message = `v1:${String(trackingId)}:${exp}:${String(destinationUrl)}`;
  const sig = crypto
    .createHmac('sha256', resolveClickTrackingSecret())
    .update(message)
    .digest('base64url');
  return { exp, sig };
}

/**
 * Verify cryptographic click-tracking link parameters (signature & expiration).
 */
export function verifyClickTrackingParams({ trackingId, destinationUrl, exp, sig }) {
  if (!trackingId || !destinationUrl || !exp || !sig) {
    return { valid: false, reason: 'missing_signature' };
  }
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= Date.now()) {
    return { valid: false, reason: 'expired' };
  }

  const message = `v1:${String(trackingId)}:${String(exp)}:${String(destinationUrl)}`;
  const expectedSig = crypto
    .createHmac('sha256', resolveClickTrackingSecret())
    .update(message)
    .digest('base64url');

  if (!timingSafeEqualString(String(sig), expectedSig)) {
    return { valid: false, reason: 'invalid_signature' };
  }
  return { valid: true };
}
