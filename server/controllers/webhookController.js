import crypto from 'crypto';
import { billingService } from '../services/billingService.js';
import { logWebhookEvent } from '../utils/webhookLogger.js';

/**
 * POST /api/webhooks/razorpay
 * Public webhook endpoint. Requires exact unparsed raw request body (Buffer) from express.raw().
 */
export async function handleRazorpayWebhook(req, res) {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const rawSignature = req.headers['x-razorpay-signature'];
  const rawEventIdHeader = req.headers['x-razorpay-event-id'];

  const signature = Array.isArray(rawSignature) ? rawSignature[0] : rawSignature;
  const eventIdHeader = Array.isArray(rawEventIdHeader)
    ? rawEventIdHeader[0]
    : rawEventIdHeader;
  const normalizedEventId =
    typeof eventIdHeader === 'string' && eventIdHeader.trim() ? eventIdHeader.trim() : null;

  const logContext = {
    requestId,
    eventId: normalizedEventId
  };

  const rawBodyLength = Buffer.isBuffer(req.body)
    ? req.body.length
    : typeof req.body === 'string'
      ? Buffer.byteLength(req.body, 'utf8')
      : 0;

  logWebhookEvent('info', 'webhook.received', {
    requestId,
    eventId: normalizedEventId,
    hasSignature: Boolean(signature),
    contentType: req.headers['content-type'] || null,
    rawBodyLength
  });

  try {
    if (!Buffer.isBuffer(req.body) && typeof req.body !== 'string') {
      logWebhookEvent('warn', 'webhook.failed', {
        requestId,
        eventId: normalizedEventId,
        outcome: 'failed',
        errorCode: 'RAW_BODY_REQUIRED',
        errorMessage: 'Webhook endpoint requires raw request payload.'
      });

      logWebhookEvent('warn', 'webhook.response', {
        requestId,
        eventId: normalizedEventId,
        outcome: 'failed',
        httpStatus: 400,
        errorCode: 'RAW_BODY_REQUIRED',
        durationMs: Date.now() - startedAt
      });

      return res.status(400).json({
        success: false,
        code: 'RAW_BODY_REQUIRED',
        message: 'Webhook endpoint requires raw request payload.'
      });
    }

    const result = await billingService.processRazorpayWebhook({
      rawBody: req.body,
      signature,
      eventIdHeader,
      logContext
    });

    const outcome =
      logContext.outcome ||
      (result.duplicate ? 'duplicate' : result.ignored ? 'ignored' : 'processed');

    logWebhookEvent('info', 'webhook.response', {
      requestId,
      event: logContext.event || result.event || null,
      eventId: logContext.eventId || result.eventId || normalizedEventId,
      razorpaySubscriptionId:
        logContext.razorpaySubscriptionId || result.razorpaySubscriptionId || null,
      outcome,
      httpStatus: 200,
      durationMs: Date.now() - startedAt
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    const status = err.status || 500;
    const errorCode = err.code || 'WEBHOOK_PROCESSING_FAILED';
    const level = status >= 500 || status === 401 ? 'error' : 'warn';

    logWebhookEvent(level, 'webhook.response', {
      requestId,
      event: logContext.event || null,
      eventId: logContext.eventId || normalizedEventId,
      razorpaySubscriptionId: logContext.razorpaySubscriptionId || null,
      outcome: 'failed',
      httpStatus: status,
      errorCode,
      errorMessage: err.message || 'Failed to process Razorpay webhook.',
      durationMs: Date.now() - startedAt
    });

    return res.status(status).json({
      success: false,
      code: errorCode,
      message: err.message || 'Failed to process Razorpay webhook.'
    });
  }
}
