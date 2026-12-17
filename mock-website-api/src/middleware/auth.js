import crypto from 'crypto';

function safeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractPresentedCredentials(req, apiKeyHeader) {
  const authHeader = req.get('authorization') || '';
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
  const bearerCandidate = bearerMatch ? bearerMatch[1].trim() : '';

  const apiKeyCandidate = String(req.get(apiKeyHeader) || '').trim();
  const hasAnyAuthHeader = Boolean(authHeader.trim() || apiKeyCandidate);

  return {
    bearerCandidate,
    apiKeyCandidate,
    hasAnyAuthHeader
  };
}

function verifyCredentials(req, config) {
  if (!config.bearerToken && !config.apiKey) {
    return {
      configured: false,
      authenticated: false
    };
  }

  const { bearerCandidate, apiKeyCandidate } = extractPresentedCredentials(
    req,
    config.apiKeyHeader || 'x-api-key'
  );

  const validBearer =
    Boolean(config.bearerToken) && safeEqualString(bearerCandidate, config.bearerToken);
  const validApiKey = Boolean(config.apiKey) && safeEqualString(apiKeyCandidate, config.apiKey);

  return {
    configured: true,
    authenticated: validBearer || validApiKey,
    authMethod: validBearer ? 'bearer' : validApiKey ? 'api_key' : null
  };
}

export function createAuthMiddleware(config) {
  return function requireApiAuth(req, res, next) {
    const result = verifyCredentials(req, config);
    if (!result.configured) {
      return res.status(503).json({
        success: false,
        code: 'AUTH_NOT_CONFIGURED',
        message: 'Server API credentials are not configured. Set MOCK_API_BEARER_TOKEN or MOCK_API_KEY.'
      });
    }

    if (!result.authenticated) {
      return res.status(401).json({
        success: false,
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Provide a valid Bearer Token or API Key header.'
      });
    }

    req.authMethod = result.authMethod;
    return next();
  };
}

export function createHealthAuthMiddleware(config) {
  return function optionalHealthAuth(req, res, next) {
    const { hasAnyAuthHeader } = extractPresentedCredentials(
      req,
      config.apiKeyHeader || 'x-api-key'
    );

    if (!config.requireAuthOnHealth && !hasAnyAuthHeader) {
      return next();
    }

    return createAuthMiddleware(config)(req, res, next);
  };
}
