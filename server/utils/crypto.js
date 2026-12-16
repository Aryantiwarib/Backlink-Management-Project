import crypto from 'crypto';
import { resolveEncryptionSecret, isWeakOrPlaceholderSecret } from '../config/secrets.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const TAG_LENGTH = 16;
const GMAIL_SECRET_PREFIX = 'gm_v1';
const LEGACY_HEX_RE = /^[0-9a-f]{32}$/i;
const HEX_DATA_RE = /^[0-9a-f]+$/i;

function resolveGmailEncryptionKey() {
  const secret = resolveEncryptionSecret(['GMAIL_ENCRYPTION_KEY', 'ENCRYPTION_KEY']);
  return crypto
    .createHash('sha256')
    .update(`linkora-gmail-cred-v1:${secret}`)
    .digest();
}

function getLegacyKeyCandidates() {
  const candidates = [];
  const rawVars = [
    process.env.LEGACY_ENCRYPTION_KEY?.trim(),
    process.env.GMAIL_ENCRYPTION_KEY?.trim(),
    process.env.ENCRYPTION_KEY?.trim(),
    process.env.SESSION_SECRET?.trim()
  ];
  for (const raw of rawVars) {
    if (!raw || isWeakOrPlaceholderSecret(raw, 12)) continue;
    candidates.push(crypto.createHash('sha256').update(String(raw)).digest());
  }
  return candidates;
}

/**
 * Validate whether a stored value matches either versioned gm_v1 or legacy 3-part AES-GCM ciphertext.
 */
export function isEncryptedTokenFormat(value) {
  if (!value || typeof value !== 'string') return false;
  const parts = value.split(':');
  if (parts.length === 4 && parts[0] === GMAIL_SECRET_PREFIX) {
    return (
      LEGACY_HEX_RE.test(parts[1]) &&
      LEGACY_HEX_RE.test(parts[2]) &&
      parts[3].length > 0 &&
      parts[3].length % 2 === 0 &&
      HEX_DATA_RE.test(parts[3])
    );
  }
  if (parts.length === 3) {
    return (
      LEGACY_HEX_RE.test(parts[0]) &&
      LEGACY_HEX_RE.test(parts[1]) &&
      parts[2].length > 0 &&
      parts[2].length % 2 === 0 &&
      HEX_DATA_RE.test(parts[2])
    );
  }
  return false;
}

export function needsGmailTokenReencryption(value) {
  if (!isEncryptedTokenFormat(value)) return false;
  return !value.startsWith(`${GMAIL_SECRET_PREFIX}:`);
}

/**
 * Encrypt a plaintext string token at rest using AES-256-GCM.
 * Format: gm_v1:<ivHex>:<authTagHex>:<encryptedHex>
 */
export function encryptToken(text) {
  if (!text || typeof text !== 'string') return null;
  const key = resolveGmailEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${GMAIL_SECRET_PREFIX}:${iv.toString('hex')}:${authTag}:${encrypted}`;
}

function decryptWithKey(key, ivHex, tagHex, encryptedHex) {
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  if (iv.length !== IV_LENGTH || authTag.length !== TAG_LENGTH) {
    return null;
  }
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

/**
 * Decrypt an AES-256-GCM encrypted token.
 * Rejects invalid/malformed ciphertext rather than returning it as plaintext.
 * Supports safe backward-compatible decryption of legacy 3-part AES-GCM ciphertext for migration.
 */
export function decryptToken(encryptedData) {
  if (!encryptedData || typeof encryptedData !== 'string') return null;
  if (!isEncryptedTokenFormat(encryptedData)) {
    return null;
  }

  const parts = encryptedData.split(':');
  if (parts.length === 4 && parts[0] === GMAIL_SECRET_PREFIX) {
    const [, ivHex, tagHex, encryptedHex] = parts;
    try {
      return decryptWithKey(resolveGmailEncryptionKey(), ivHex, tagHex, encryptedHex);
    } catch {
      return null;
    }
  }

  // Legacy 3-part format: ivHex:tagHex:encryptedHex (try current domain key then legacy SHA-256 key)
  if (parts.length === 3) {
    const [ivHex, tagHex, encryptedHex] = parts;
    const keysToTry = [resolveGmailEncryptionKey(), ...getLegacyKeyCandidates()];
    for (const candidateKey of keysToTry) {
      try {
        const plain = decryptWithKey(candidateKey, ivHex, tagHex, encryptedHex);
        if (plain !== null) return plain;
      } catch {
        // Continue to next legacy candidate key
      }
    }
  }

  return null;
}

/**
 * Safely migrate legacy 3-part Gmail credentials on a ConnectedEmailAccount document to gm_v1 format.
 */
export async function migrateGmailAccountTokens(account) {
  if (!account) return false;
  let updated = false;

  if (account.accessToken && needsGmailTokenReencryption(account.accessToken)) {
    const plainAccess = decryptToken(account.accessToken);
    if (plainAccess) {
      account.accessToken = encryptToken(plainAccess);
      updated = true;
    }
  }

  if (account.refreshToken && needsGmailTokenReencryption(account.refreshToken)) {
    const plainRefresh = decryptToken(account.refreshToken);
    if (plainRefresh) {
      account.refreshToken = encryptToken(plainRefresh);
      updated = true;
    }
  }

  if (updated && typeof account.save === 'function') {
    await account.save();
  }
  return updated;
}

const WP_SECRET_PREFIX = 'wp_v1';

/**
 * Resolves the server-side encryption key strictly from environment configuration.
 * Never falls back to hardcoded secrets for WordPress credentials.
 */
export function resolveWordPressEncryptionKey() {
  const configured =
    process.env.WORDPRESS_ENCRYPTION_KEY?.trim() ||
    process.env.ENCRYPTION_KEY?.trim() ||
    '';

  if (!configured) {
    const err = new Error(
      'Server encryption key is not configured (WORDPRESS_ENCRYPTION_KEY or ENCRYPTION_KEY).'
    );
    err.code = 'WORDPRESS_ENCRYPTION_KEY_MISSING';
    err.status = 500;
    throw err;
  }

  return crypto
    .createHash('sha256')
    .update(`linkora-wordpress-cred-v1:${configured}`)
    .digest();
}

/**
 * Encrypt a WordPress Application Password using AES-256-GCM and a fresh 16-byte IV.
 * Output format: wp_v1:<ivHex>:<authTagHex>:<cipherHex>
 */
export function encryptWordPressSecret(plaintext) {
  if (!plaintext || typeof plaintext !== 'string' || !plaintext.trim()) {
    const err = new Error('WordPress Application Password cannot be empty.');
    err.code = 'WP_APP_PASSWORD_REQUIRED';
    err.status = 400;
    throw err;
  }

  const key = resolveWordPressEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${WP_SECRET_PREFIX}:${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * Decrypt a stored WordPress Application Password strictly verifying prefix & GCM tag.
 */
export function decryptWordPressSecret(encryptedPayload) {
  if (!encryptedPayload || typeof encryptedPayload !== 'string') {
    return null;
  }

  const parts = encryptedPayload.split(':');
  if (parts.length !== 4 || parts[0] !== WP_SECRET_PREFIX) {
    return null;
  }

  const [, ivHex, tagHex, cipherHex] = parts;
  const key = resolveWordPressEncryptionKey();

  try {
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    if (iv.length !== IV_LENGTH || authTag.length !== TAG_LENGTH) {
      return null;
    }

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return null;
  }
}

const CUSTOM_API_SECRET_PREFIX = 'capi_v1';

/**
 * Resolves encryption key for Custom API credentials strictly from environment variables.
 */
export function resolveCustomApiEncryptionKey() {
  const configured =
    process.env.CUSTOM_API_ENCRYPTION_KEY?.trim() ||
    process.env.WORDPRESS_ENCRYPTION_KEY?.trim() ||
    process.env.ENCRYPTION_KEY?.trim() ||
    '';

  if (!configured) {
    const err = new Error(
      'Server encryption key is not configured (CUSTOM_API_ENCRYPTION_KEY, WORDPRESS_ENCRYPTION_KEY, or ENCRYPTION_KEY).'
    );
    err.code = 'CUSTOM_API_ENCRYPTION_KEY_MISSING';
    err.status = 500;
    throw err;
  }

  return crypto
    .createHash('sha256')
    .update(`linkora-custom-api-cred-v1:${configured}`)
    .digest();
}

export function encryptCustomApiSecret(plaintext) {
  if (!plaintext || typeof plaintext !== 'string' || !plaintext.trim()) {
    const err = new Error('API credential value cannot be empty.');
    err.code = 'CUSTOM_API_SECRET_REQUIRED';
    err.status = 400;
    throw err;
  }

  const key = resolveCustomApiEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${CUSTOM_API_SECRET_PREFIX}:${iv.toString('hex')}:${authTag}:${encrypted}`;
}

export function decryptCustomApiSecret(encryptedPayload) {
  if (!encryptedPayload || typeof encryptedPayload !== 'string') {
    return null;
  }

  const parts = encryptedPayload.split(':');
  if (parts.length !== 4 || parts[0] !== CUSTOM_API_SECRET_PREFIX) {
    return null;
  }

  const [, ivHex, tagHex, cipherHex] = parts;
  const key = resolveCustomApiEncryptionKey();

  try {
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    if (iv.length !== IV_LENGTH || authTag.length !== TAG_LENGTH) {
      return null;
    }

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return null;
  }
}
