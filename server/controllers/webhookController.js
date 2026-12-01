import { billingService } from '../services/billingService.js';

/**
 * POST /api/webhooks/razorpay
 * Public webhook endpoint. Requires exact unparsed raw request body (Buffer) from express.raw().
 */
export async function handleRazorpayWebhook(req, res) {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const eventIdHeader = req.headers['x-razorpay-event-id'];

    if (!Buffer.isBuffer(req.body) && typeof req.body !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'RAW_BODY_REQUIRED',
        message: 'Webhook endpoint requires raw request payload.'
      });
    }

    const result = await billingService.processRazorpayWebhook({
      rawBody: req.body,
      signature: Array.isArray(signature) ? signature[0] : signature,
      eventIdHeader: Array.isArray(eventIdHeader) ? eventIdHeader[0] : eventIdHeader
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('[RazorpayWebhook] Webhook processing error:', err.message);
    }
    return res.status(status).json({
      success: false,
      code: err.code || 'WEBHOOK_PROCESSING_FAILED',
      message: err.message || 'Failed to process Razorpay webhook.'
    });
  }
}
