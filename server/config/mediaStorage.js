/**
 * Persistent Media Storage Configuration (S3-compatible: Cloudflare R2 or AWS S3).
 * Never falls back to ephemeral local container disk for permanent media URLs.
 */

export const STORAGE_PROVIDERS = Object.freeze({
  R2: 'r2',
  S3: 's3'
});

function cleanEnv(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function getMediaStorageConfig() {
  const rawProvider = (cleanEnv(process.env.MEDIA_STORAGE_PROVIDER) || STORAGE_PROVIDERS.S3).toLowerCase();
  const provider =
    rawProvider === STORAGE_PROVIDERS.R2 ? STORAGE_PROVIDERS.R2 : STORAGE_PROVIDERS.S3;

  const bucket =
    cleanEnv(process.env.MEDIA_STORAGE_BUCKET) || cleanEnv(process.env.S3_BUCKET) || null;

  const endpoint =
    cleanEnv(process.env.MEDIA_STORAGE_ENDPOINT) ||
    cleanEnv(process.env.R2_ENDPOINT) ||
    cleanEnv(process.env.S3_ENDPOINT) ||
    null;

  const region =
    cleanEnv(process.env.MEDIA_STORAGE_REGION) ||
    cleanEnv(process.env.S3_REGION) ||
    (provider === STORAGE_PROVIDERS.R2 ? 'auto' : 'us-east-1');

  const accessKeyId =
    cleanEnv(process.env.MEDIA_STORAGE_ACCESS_KEY_ID) ||
    cleanEnv(process.env.S3_ACCESS_KEY_ID) ||
    null;

  const secretAccessKey =
    cleanEnv(process.env.MEDIA_STORAGE_SECRET_ACCESS_KEY) ||
    cleanEnv(process.env.S3_SECRET_ACCESS_KEY) ||
    null;

  const publicBaseUrlRaw = cleanEnv(process.env.MEDIA_PUBLIC_BASE_URL);
  const publicBaseUrl = publicBaseUrlRaw ? publicBaseUrlRaw.replace(/\/+$/, '') : null;

  const forcePathStyleEnv = cleanEnv(process.env.MEDIA_FORCE_PATH_STYLE);
  const forcePathStyle =
    forcePathStyleEnv !== null
      ? forcePathStyleEnv === 'true'
      : provider === STORAGE_PROVIDERS.R2 || Boolean(endpoint);

  return {
    provider,
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl,
    forcePathStyle
  };
}

export function isMediaStorageConfigured() {
  const cfg = getMediaStorageConfig();
  const hasCreds = Boolean(cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey);
  if (!hasCreds) return false;
  if (cfg.provider === STORAGE_PROVIDERS.R2) {
    return Boolean(cfg.endpoint && cfg.publicBaseUrl);
  }
  return Boolean(cfg.region);
}

export function getMediaStorageStatus() {
  const cfg = getMediaStorageConfig();
  const missingEnvVars = [];
  if (!cfg.bucket) missingEnvVars.push('MEDIA_STORAGE_BUCKET');
  if (!cfg.accessKeyId) missingEnvVars.push('MEDIA_STORAGE_ACCESS_KEY_ID');
  if (!cfg.secretAccessKey) missingEnvVars.push('MEDIA_STORAGE_SECRET_ACCESS_KEY');
  if (cfg.provider === STORAGE_PROVIDERS.R2 && !cfg.endpoint) {
    missingEnvVars.push('MEDIA_STORAGE_ENDPOINT');
  }
  if (cfg.provider === STORAGE_PROVIDERS.R2 && !cfg.publicBaseUrl) {
    missingEnvVars.push('MEDIA_PUBLIC_BASE_URL');
  }

  return {
    provider: cfg.provider,
    configured: isMediaStorageConfigured(),
    bucket: cfg.bucket,
    region: cfg.region,
    endpointConfigured: Boolean(cfg.endpoint),
    publicBaseUrlConfigured: Boolean(cfg.publicBaseUrl),
    missingEnvVars
  };
}
