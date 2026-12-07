import crypto from 'crypto';

// Use ENCRYPTION_KEY if set, otherwise derive key from SESSION_SECRET or fallback
const RAW_KEY = process.env.ENCRYPTION_KEY || process.env.SESSION_SECRET || 'linkora-encryption-secret-key-32chars!';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const TAG_LENGTH = 16;

// Ensure 32-byte key using SHA-256
const KEY = crypto.createHash('sha256').update(String(RAW_KEY)).digest();

/**
 * Encrypt a plaintext string token at rest using AES-256-GCM.
 * Format: iv:authTag:encryptedHex
 */
export function encryptToken(text) {
  if (!text || typeof text !== 'string') return null;
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, KEY, iv);
  
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * Decrypt an AES-256-GCM encrypted token.
 */
export function decryptToken(encryptedData) {
  if (!encryptedData || typeof encryptedData !== 'string') return null;
  
  const parts = encryptedData.split(':');
  if (parts.length !== 3) {
    // If not encrypted in standard format, return as-is for backward safety
    return encryptedData;
  }
  
  const [ivHex, tagHex, encryptedHex] = parts;
  try {
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    const decipher = crypto.createDecipheriv(ALGORITHM, KEY, iv);
    decipher.setAuthTag(authTag);
    
    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (err) {
    console.error('[Crypto] Failed to decrypt token:', err.message);
    return null;
  }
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
