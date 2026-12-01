import express from 'express';
import { handleRazorpayWebhook } from '../controllers/webhookController.js';

const router = express.Router();

/**
 * POST /api/webhooks/razorpay
 * Uses express.raw() exclusively so Razorpay HMAC signature verification
 * runs against the exact original request bytes before any JSON re-serialization.
 */
router.post(
  '/razorpay',
  express.raw({ type: 'application/json', limit: '2mb' }),
  handleRazorpayWebhook
);

export default router;
