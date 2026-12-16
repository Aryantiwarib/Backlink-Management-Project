import crypto from 'crypto';

const DISALLOWED_PLACEHOLDER_SECRETS = new Set([
  'linkora_development_session_secret_2026',
  'linkora_development_session_secret_2026_growth_seo',
  'linkora_docker_session_secret_2026',
  'linkora-encryption-secret-key-32chars!',
  'changeme',
  'secret',
  'default',
  'test-secret',
  'dev-secret'
]);

const ephemeralDevSecrets = new Map();

function getEphemeralDevSecret(scope) {
  if (process.env.NODE_ENV === 'production') {
    throw createSecretError(
      `Missing required secret "${scope}" in production environment.`,
      'PRODUCTION_SECRET_MISSING'
    );
  }
  if (!ephemeralDevSecrets.has(scope)) {
    ephemeralDevSecrets.set(scope, crypto.randomBytes(32).toString('hex'));
  }
  return ephemeralDevSecrets.get(scope);
}

function createSecretError(message, code) {
  const err = new Error(message);
  err.code = code;
  err.status = 500;
  return err;
}

export function isWeakOrPlaceholderSecret(value, minLength = 16) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < minLength) return true;
  if (DISALLOWED_PLACEHOLDER_SECRETS.has(trimmed)) return true;
  // Reject trivial repeated-character secrets (e.g. "aaaaaaaaaaaaaaaa")
  if (new Set(trimmed).size < 6) return true;
  return false;
}

/**
 * Resolve the Express session secret.
 * Production requires a strong configured SESSION_SECRET (>= 32 chars).
 * Development/test uses configured SESSION_SECRET when present, or an ephemeral runtime CSPRNG secret.
 */
export function resolveSessionSecret() {
  const configured = process.env.SESSION_SECRET?.trim() || '';
  if (process.env.NODE_ENV === 'production') {
    if (!configured) {
      throw createSecretError(
        'SESSION_SECRET environment variable is required in production.',
        'SESSION_SECRET_MISSING'
      );
    }
    if (isWeakOrPlaceholderSecret(configured, 32)) {
      throw createSecretError(
        'SESSION_SECRET must be at least 32 characters and must not use a placeholder value in production.',
        'SESSION_SECRET_INVALID'
      );
    }
    return configured;
  }

  if (configured) {
    return configured;
  }
  return getEphemeralDevSecret('session');
}

/**
 * Resolve the HMAC signing secret for auth Bearer tokens.
 */
export function resolveJwtSecret() {
  const configured = process.env.JWT_SECRET?.trim() || '';
  if (configured) {
    if (process.env.NODE_ENV === 'production' && isWeakOrPlaceholderSecret(configured, 32)) {
      throw createSecretError(
        'JWT_SECRET must be at least 32 characters and must not use a placeholder value in production.',
        'JWT_SECRET_INVALID'
      );
    }
    return configured;
  }
  return resolveSessionSecret();
}

/**
 * Resolve encryption key material for Gmail OAuth credentials (and generic token encryption).
 * Rejects short or invalid configured keys across environments and forbids missing keys in production.
 */
export function resolveEncryptionSecret(envVars = ['GMAIL_ENCRYPTION_KEY', 'ENCRYPTION_KEY']) {
  for (const name of envVars) {
    const val = process.env[name]?.trim();
    if (val) {
      const minLen = process.env.NODE_ENV === 'production' ? 32 : 16;
      if (isWeakOrPlaceholderSecret(val, minLen)) {
        throw createSecretError(
          `Encryption key "${name}" is invalid: must be at least ${minLen} characters, high-entropy, and non-placeholder.`,
          'INVALID_ENCRYPTION_KEY'
        );
      }
      return val;
    }
  }

  if (process.env.NODE_ENV === 'production') {
    throw createSecretError(
      `Missing required encryption key in production (${envVars.join(' or ')}).`,
      'ENCRYPTION_KEY_MISSING'
    );
  }

  return getEphemeralDevSecret(`encryption:${envVars.join(',')}`);
}

/**
 * Resolve dedicated domain-separated secret for OAuth state and tracking signatures.
 */
export function resolveOAuthStateSecret() {
  const explicit = process.env.OAUTH_STATE_SECRET?.trim();
  if (explicit) {
    if (process.env.NODE_ENV === 'production' && isWeakOrPlaceholderSecret(explicit, 32)) {
      throw createSecretError(
        'OAUTH_STATE_SECRET must be at least 32 characters in production.',
        'OAUTH_STATE_SECRET_INVALID'
      );
    }
    return crypto.createHash('sha256').update(`linkora-oauth-state-v1:${explicit}`).digest();
  }
  return crypto
    .createHash('sha256')
    .update(`linkora-oauth-state-v1:${resolveSessionSecret()}`)
    .digest();
}

export function resolveClickTrackingSecret() {
  const explicit = process.env.TRACKING_SIGNING_SECRET?.trim();
  if (explicit) {
    if (process.env.NODE_ENV === 'production' && isWeakOrPlaceholderSecret(explicit, 32)) {
      throw createSecretError(
        'TRACKING_SIGNING_SECRET must be at least 32 characters in production.',
        'TRACKING_SECRET_INVALID'
      );
    }
    return crypto.createHash('sha256').update(`linkora-click-track-v1:${explicit}`).digest();
  }
  return crypto
    .createHash('sha256')
    .update(`linkora-click-track-v1:${resolveSessionSecret()}`)
    .digest();
}

/**
 * Validate all mandatory production secrets at startup so misconfigured deployments fail fast.
 */
export function validateProductionSecrets() {
  resolveSessionSecret();
  resolveJwtSecret();
  resolveEncryptionSecret(['GMAIL_ENCRYPTION_KEY', 'ENCRYPTION_KEY']);
}
