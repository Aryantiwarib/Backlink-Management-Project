const LOCAL_DEV_ORIGIN_REGEX = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

function normalizeOrigin(rawOrigin) {
  if (!rawOrigin || typeof rawOrigin !== 'string') return '';
  return rawOrigin.trim().replace(/\/+$/, '');
}

/**
 * Build the explicit set of allowed CORS origins from environment configuration.
 * In production, only explicitly configured origins are permitted.
 * In non-production environments, standard local development origins are also allowed.
 */
export function getAllowedOrigins() {
  const origins = new Set();

  const configuredSingle = normalizeOrigin(process.env.CLIENT_URL);
  if (configuredSingle) {
    origins.add(configuredSingle);
  }

  const configuredLists = [
    process.env.ALLOWED_ORIGINS,
    process.env.CORS_ALLOWED_ORIGINS
  ];

  for (const listValue of configuredLists) {
    if (!listValue || typeof listValue !== 'string') continue;
    for (const item of listValue.split(',')) {
      const normalized = normalizeOrigin(item);
      if (normalized) {
        origins.add(normalized);
      }
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }

  return origins;
}

/**
 * Determine whether a request Origin header is permitted by the allowlist.
 */
export function isOriginAllowed(origin) {
  if (!origin) return false;
  const cleanOrigin = normalizeOrigin(origin);
  if (!cleanOrigin || cleanOrigin.toLowerCase() === 'null') {
    return false;
  }

  const allowedOrigins = getAllowedOrigins();
  if (allowedOrigins.has(cleanOrigin)) {
    return true;
  }

  if (process.env.NODE_ENV !== 'production' && LOCAL_DEV_ORIGIN_REGEX.test(cleanOrigin)) {
    return true;
  }

  return false;
}

/**
 * Express CORS options factory that enforces the explicit origin allowlist
 * and never reflects arbitrary untrusted Origin headers.
 */
export function createCorsOptions() {
  return {
    origin: (origin, callback) => {
      // Allow non-browser / same-origin requests that do not send an Origin header
      if (!origin) {
        return callback(null, true);
      }

      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }

      const corsError = new Error('Origin not allowed by CORS policy');
      corsError.status = 403;
      corsError.code = 'CORS_ORIGIN_FORBIDDEN';
      return callback(corsError);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Accept',
      'Origin',
      'X-CSRF-Token'
    ],
    exposedHeaders: ['Set-Cookie']
  };
}
