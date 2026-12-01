const SECRET_OR_KEY_PATTERN = /(rzp_(?:test|live)_[A-Za-z0-9_]+|whsec_[A-Za-z0-9_]+)/gi;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LONG_DIGIT_RUN_PATTERN = /(?<![A-Za-z0-9_])\+?\d[\d\s-]{8,}\d(?![A-Za-z0-9_])/g;

const ALLOWED_META_KEYS = new Set([
  'requestId',
  'event',
  'eventId',
  'signatureVerified',
  'outcome',
  'httpStatus',
  'razorpaySubscriptionId',
  'reason',
  'errorCode',
  'errorMessage',
  'attempts',
  'durationMs',
  'hasSignature',
  'contentType',
  'rawBodyLength'
]);

let customLogSink = null;

/**
 * Allows automated tests to capture structured webhook log records cleanly
 * alongside normal console output, without altering production behavior.
 */
export function setWebhookLogSink(fn) {
  customLogSink = typeof fn === 'function' ? fn : null;
}

function sanitizeText(value, maxLen = 240) {
  if (typeof value !== 'string') return value;
  return value
    .replace(SECRET_OR_KEY_PATTERN, '[REDACTED_KEY]')
    .replace(EMAIL_PATTERN, '[REDACTED_EMAIL]')
    .replace(LONG_DIGIT_RUN_PATTERN, '[REDACTED_NUMBER]')
    .slice(0, maxLen);
}

function sanitizeMeta(meta = {}) {
  const safe = {};
  for (const key of ALLOWED_META_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(meta, key)) continue;
    const val = meta[key];
    if (val === undefined) continue;

    if (typeof val === 'string') {
      safe[key] = sanitizeText(val);
    } else if (typeof val === 'number' || typeof val === 'boolean' || val === null) {
      safe[key] = val;
    }
  }
  return safe;
}

/**
 * Emit a single-line structured JSON log for Razorpay webhook observability.
 * Strictly strips any unrecognized or sensitive fields (secrets, full payment objects, phone, email).
 */
export function logWebhookEvent(level, stage, meta = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    service: 'linkora-razorpay-webhook',
    level,
    stage,
    ...sanitizeMeta(meta)
  };

  if (customLogSink) {
    customLogSink(entry);
  }

  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }

  return entry;
}

export default {
  logWebhookEvent,
  setWebhookLogSink
};
