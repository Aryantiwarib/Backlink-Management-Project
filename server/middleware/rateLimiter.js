import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

function userAwareKeyGenerator(req) {
  if (req.user?._id) {
    return `user:${req.user._id.toString()}`;
  }
  return `ip:${ipKeyGenerator(req.ip || req.socket?.remoteAddress || '0.0.0.0')}`;
}

export function createEndpointRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 30,
  code = 'RATE_LIMIT_EXCEEDED',
  message = 'Too many requests. Please wait a few minutes before trying again.',
  keyGenerator = userAwareKeyGenerator
} = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    message: {
      success: false,
      code,
      message
    }
  });
}

/**
 * Basic rate limiter for authentication endpoints (prevent brute-force abuse)
 */
export const authLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  code: 'AUTH_RATE_LIMIT_EXCEEDED',
  message: 'Too many authentication attempts from this IP. Please try again after 15 minutes.',
  keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip || req.socket?.remoteAddress || '0.0.0.0')}`
});

/**
 * Rate limiter for discount token validation and redemption endpoints to prevent brute-force code guessing
 */
export const discountTokenLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  code: 'RATE_LIMIT_EXCEEDED',
  message: 'Too many discount token attempts. Please wait a few minutes before trying again.'
});

/**
 * User-aware rate limiter for expensive AI text/chat/email generation endpoints
 */
export const aiGenerationLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  code: 'AI_RATE_LIMIT_EXCEEDED',
  message: 'Too many AI generation requests. Please wait a few minutes before generating again.'
});

/**
 * Stricter user-aware rate limiter for AI image generation requests
 */
export const aiImageLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  code: 'IMAGE_GENERATION_RATE_LIMIT_EXCEEDED',
  message: 'Too many AI image generation requests. Please wait a few minutes before trying again.'
});

/**
 * User-aware rate limiter for CPU/memory-intensive document exports (PDF, DOCX, HTML, Markdown, Executive Reports)
 */
export const exportLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 40,
  code: 'EXPORT_RATE_LIMIT_EXCEEDED',
  message: 'Too many export requests. Please wait a few minutes before exporting again.'
});

/**
 * User-aware rate limiter for prospect/contact discovery & enrichment crawls
 */
export const discoveryLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  code: 'DISCOVERY_RATE_LIMIT_EXCEEDED',
  message: 'Too many discovery requests. Please wait a few minutes before scanning again.'
});

/**
 * User-aware rate limiter for payment checkout, release, verification, and reconciliation endpoints
 */
export const paymentActionLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  code: 'PAYMENT_RATE_LIMIT_EXCEEDED',
  message: 'Too many payment verification or checkout attempts. Please wait a few minutes before trying again.'
});

/**
 * IP-based rate limiter for public unauthenticated email tracking pixels & click redirects
 */
export const publicTrackingLimiter = createEndpointRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  code: 'TRACKING_RATE_LIMIT_EXCEEDED',
  message: 'Too many tracking requests from this IP. Please try again shortly.',
  keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip || req.socket?.remoteAddress || '0.0.0.0')}`
});
