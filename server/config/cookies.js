const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ALLOWED_SAME_SITE = new Set(['lax', 'none', 'strict']);

function extractOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('/')) return '';
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Determine if frontend and backend auth URLs share the exact same origin
 * (e.g., via Vercel same-origin /api & /auth proxy rewrites).
 */
export function isSameOriginProxyDeployment(env = process.env) {
  const clientUrl = env.clientUrl ?? env.CLIENT_URL;
  const backendUrl = env.backendUrl ?? env.BACKEND_URL ?? env.SERVER_URL;
  const googleCallbackUrl = env.googleCallbackUrl ?? env.GOOGLE_CALLBACK_URL;

  const clientOrigin = extractOrigin(clientUrl);
  if (!clientOrigin) return false;

  const callbackOrigin = extractOrigin(googleCallbackUrl);
  const backendOrigin = extractOrigin(backendUrl);

  if (callbackOrigin && callbackOrigin === clientOrigin) {
    return true;
  }
  if (backendOrigin && backendOrigin === clientOrigin) {
    return true;
  }
  return false;
}

/**
 * Resolve secure session and CSRF cookie attributes from environment.
 * - Production always requires Secure HTTPS cookies.
 * - Production defaults to SameSite=Lax when using the Vercel same-origin proxy (or COOKIE_DOMAIN / COOKIE_SAME_SITE=lax).
 * - Host-only cookies are used by default unless COOKIE_DOMAIN is explicitly configured.
 */
export function resolveCookieSecuritySettings(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const configuredSameSite = String(env.COOKIE_SAME_SITE || '').trim().toLowerCase();
  const configuredDomain = String(env.COOKIE_DOMAIN || '').trim();

  let sameSite = 'lax';
  if (ALLOWED_SAME_SITE.has(configuredSameSite)) {
    sameSite = configuredSameSite;
  } else if (isProd) {
    const sameOrigin = isSameOriginProxyDeployment(env);
    sameSite = sameOrigin || configuredDomain ? 'lax' : 'none';
  }

  const secure = isProd || sameSite === 'none';

  return {
    path: '/',
    sameSite,
    secure,
    ...(configuredDomain ? { domain: configuredDomain } : {})
  };
}

export function getSessionCookieOptions(env = process.env) {
  const base = resolveCookieSecuritySettings(env);
  return {
    httpOnly: true,
    ...base,
    maxAge: DEFAULT_MAX_AGE_MS
  };
}

export function getCsrfCookieOptions(env = process.env) {
  const base = resolveCookieSecuritySettings(env);
  return {
    httpOnly: false,
    ...base,
    maxAge: DEFAULT_MAX_AGE_MS
  };
}

/**
 * Build matching attributes (without maxAge/expires) for res.clearCookie()
 * so session and CSRF cookies clear identically regardless of SameSite or Domain config.
 */
export function getClearCookieOptions(cookieOptions) {
  const clearOpts = {
    path: cookieOptions?.path || '/',
    httpOnly: Boolean(cookieOptions?.httpOnly),
    secure: Boolean(cookieOptions?.secure),
    sameSite: cookieOptions?.sameSite || 'lax'
  };
  if (cookieOptions?.domain) {
    clearOpts.domain = cookieOptions.domain;
  }
  return clearOpts;
}
