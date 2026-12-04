import crypto from 'crypto';
import mongoose from 'mongoose';
import { getRazorpayConfigStatus } from '../config/razorpay.js';
import { imageCreditPurchaseService } from '../services/imageCreditPurchaseService.js';
import { imageCreditService } from '../services/imageCreditService.js';
import { logWebhookEvent } from '../utils/webhookLogger.js';

function handlePurchaseError(err, res, next) {
  if (err && typeof err.status === 'number' && err.status >= 400 && err.status <= 504) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'IMAGE_CREDIT_ERROR',
      message: err.message
    });
  }
  return next(err);
}

/**
 * GET /api/image-credits/packages
 */
export async function listPackages(req, res, next) {
  try {
    const packages = imageCreditPurchaseService.getPackages();
    return res.status(200).json({
      success: true,
      packages,
      paymentGateway: getRazorpayConfigStatus()
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * GET /api/image-credits/balance
 */
export async function getImageCreditBalance(req, res, next) {
  try {
    const balance = await imageCreditPurchaseService.getBalance(req.user._id);
    return res.status(200).json({
      success: true,
      balance
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * POST /api/image-credits/checkout
 */
export async function createImageCreditCheckout(req, res, next) {
  try {
    const userId = req.user._id;
    const { packageId } = req.body || {};

    const result = await imageCreditPurchaseService.createCheckoutOrder({
      userId,
      packageId
    });

    return res.status(201).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * POST /api/image-credits/verify
 */
export async function verifyImageCreditPurchase(req, res, next) {
  try {
    const userId = req.user._id;
    const {
      razorpay_order_id,
      razorpayOrderId,
      razorpay_payment_id,
      razorpayPaymentId,
      razorpay_signature,
      razorpaySignature
    } = req.body || {};

    const result = await imageCreditPurchaseService.verifyCheckoutPayment({
      userId,
      razorpayOrderId: razorpay_order_id ?? razorpayOrderId,
      razorpayPaymentId: razorpay_payment_id ?? razorpayPaymentId,
      razorpaySignature: razorpay_signature ?? razorpaySignature
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * POST /api/image-credits/reconcile
 */
export async function reconcileImageCreditPurchase(req, res, next) {
  try {
    const userId = req.user._id;
    const { purchaseId } = req.body || {};
    const result = await imageCreditPurchaseService.reconcilePurchase({
      userId,
      purchaseId,
      isAdmin: false
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * GET /api/image-credits/purchase-history
 */
export async function getImageCreditPurchaseHistory(req, res, next) {
  try {
    const userId = req.user._id;
    const { page, limit, status } = req.query;
    const result = await imageCreditPurchaseService.getPurchaseHistory({
      userId,
      page,
      limit,
      status
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * POST /api/image-credits/webhook (Raw body handler mounted before express.json)
 */
export async function handleImageCreditWebhook(req, res) {
  const requestId = crypto.randomUUID();
  const rawSignature = req.headers['x-razorpay-signature'];
  const rawEventIdHeader = req.headers['x-razorpay-event-id'];
  const signature = Array.isArray(rawSignature) ? rawSignature[0] : rawSignature;
  const eventIdHeader = Array.isArray(rawEventIdHeader) ? rawEventIdHeader[0] : rawEventIdHeader;

  try {
    if (!Buffer.isBuffer(req.body) && typeof req.body !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'RAW_BODY_REQUIRED',
        message: 'Webhook endpoint requires raw request payload.'
      });
    }

    const result = await imageCreditPurchaseService.processWebhookEvent({
      rawBody: req.body,
      signature,
      eventIdHeader,
      logContext: { requestId }
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    const status = err.status || 500;
    logWebhookEvent(status >= 500 || status === 401 ? 'error' : 'warn', 'image_credit_webhook.error', {
      requestId,
      httpStatus: status,
      errorCode: err.code || 'WEBHOOK_PROCESSING_FAILED',
      errorMessage: err.message || 'Webhook processing error'
    });
    return res.status(status).json({
      success: false,
      code: err.code || 'WEBHOOK_PROCESSING_FAILED',
      message: err.message || 'Failed to process image credit webhook.'
    });
  }
}

/**
 * GET /api/admin/image-credits/purchases
 */
export async function adminListImageCreditPurchases(req, res, next) {
  try {
    const { page, limit, status, search } = req.query;
    const result = await imageCreditPurchaseService.adminListPurchases({
      page,
      limit,
      status,
      search
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * POST /api/admin/image-credits/purchases/:purchaseId/reconcile
 */
export async function adminReconcileImageCreditPurchase(req, res, next) {
  try {
    const result = await imageCreditPurchaseService.reconcilePurchase({
      purchaseId: req.params.purchaseId,
      isAdmin: true
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}

/**
 * POST /api/admin/image-credits/adjust
 * Auditable admin-only manual adjustment routed through imageCreditService.adjustCredits.
 */
export async function adminAdjustImageCredits(req, res, next) {
  try {
    const { userId, creditPool, delta, reason } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(String(userId || ''))) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_USER_ID',
        message: 'Valid target userId is required.'
      });
    }
    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim() : null;
    if (!cleanReason) {
      return res.status(400).json({
        success: false,
        code: 'REASON_REQUIRED',
        message: 'An audit reason is required for admin credit adjustments.'
      });
    }

    const result = await imageCreditService.adjustCredits({
      userId,
      creditPool,
      delta,
      reason: `[Admin ${req.user.email}] ${cleanReason}`,
      actorUserId: req.user._id,
      metadata: {
        adjustedByEmail: req.user.email,
        adjustedById: String(req.user._id),
        auditSource: 'admin_image_credits_endpoint'
      }
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handlePurchaseError(err, res, next);
  }
}
