import crypto from 'crypto';
import mongoose from 'mongoose';
import ImageCreditPurchase, { IMAGE_CREDIT_PURCHASE_STATUSES } from '../models/ImageCreditPurchase.js';
import ImageCreditTransaction from '../models/ImageCreditTransaction.js';
import User from '../models/User.js';
import WebhookEvent from '../models/WebhookEvent.js';
import { GATEWAYS } from '../config/plans.js';
import {
  listActiveImageCreditPackages,
  getImageCreditPackage
} from '../config/imageCreditPackages.js';
import {
  getRazorpayCredentials,
  verifyOrderPaymentSignature,
  verifyWebhookSignature
} from '../config/razorpay.js';
import { razorpayService } from './razorpayService.js';
import { imageCreditService } from './imageCreditService.js';
import { logWebhookEvent } from '../utils/webhookLogger.js';

const userPurchaseLocks = new Map();
const STALE_WEBHOOK_LOCK_MS = 60 * 1000;

function createPurchaseError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

async function withUserPurchaseLock(userId, fn) {
  const key = String(userId);
  const previous = userPurchaseLocks.get(key) || Promise.resolve();
  let releaseLock;
  const current = new Promise((resolve) => {
    releaseLock = resolve;
  });
  const chained = previous.then(() => current);
  userPurchaseLocks.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    releaseLock();
    if (userPurchaseLocks.get(key) === chained) {
      userPurchaseLocks.delete(key);
    }
  }
}

function fromRazorpayTimestamp(unixSeconds) {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return null;
  }
  const ms = unixSeconds > 1e12 ? unixSeconds : unixSeconds * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d;
}

function sanitizePurchaseRecord(doc) {
  if (!doc) return null;
  const plain = doc.toObject ? doc.toObject() : doc;
  const maskedPaymentId = plain.razorpayPaymentId
    ? `****${String(plain.razorpayPaymentId).slice(-6)}`
    : null;
  return {
    _id: String(plain._id),
    userId: String(plain.userId),
    packageId: plain.packageId,
    packageName: plain.packageName,
    credits: plain.credits,
    amountPaise: plain.amountPaise,
    amountInr: plain.amountInr,
    currency: plain.currency,
    status: plain.status,
    creditGranted: Boolean(plain.creditGranted),
    razorpayOrderId: plain.razorpayOrderId,
    razorpayPaymentId: plain.razorpayPaymentId || null,
    razorpayPaymentRefMasked: maskedPaymentId,
    signatureVerified: Boolean(plain.signatureVerified),
    paidAt: plain.paidAt || null,
    creditsGrantedAt: plain.creditsGrantedAt || null,
    failureCode: plain.failureCode || null,
    failureReason: plain.failureReason || null,
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt
  };
}

export class ImageCreditPurchaseService {
  getPackages() {
    return listActiveImageCreditPackages();
  }

  async getBalance(userId) {
    return imageCreditService.getBalance(userId);
  }

  /**
   * Create a Razorpay Order for one-time image credit package checkout.
   * Package credits, currency, and paise amount are derived strictly server-side.
   */
  async createCheckoutOrder({ userId, packageId }) {
    if (!userId) {
      throw createPurchaseError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const pkg = getImageCreditPackage(packageId);
    if (!pkg) {
      throw createPurchaseError(
        'Selected image credit package is invalid or inactive.',
        'INVALID_CREDIT_PACKAGE',
        400
      );
    }

    const creds = getRazorpayCredentials();
    if (!creds.keyId || !creds.keySecret) {
      throw createPurchaseError(
        'Razorpay payment gateway credentials are not configured on the server.',
        'RAZORPAY_NOT_CONFIGURED',
        503
      );
    }

    const shortUser = String(userId).slice(-8);
    const receipt = `imgcrd_${shortUser}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

    const rzpOrder = await razorpayService.createOrder({
      amountPaise: pkg.amountInPaise,
      currency: pkg.currency,
      receipt,
      notes: {
        purpose: 'image_credit_package',
        userId: String(userId),
        packageId: pkg.packageId,
        credits: String(pkg.credits)
      }
    });

    if (!rzpOrder || !rzpOrder.id) {
      throw createPurchaseError(
        'Failed to create Razorpay checkout order.',
        'RAZORPAY_ORDER_FAILED',
        502
      );
    }

    const purchase = await ImageCreditPurchase.create({
      userId,
      packageId: pkg.packageId,
      packageName: pkg.name,
      credits: pkg.credits,
      amountPaise: pkg.amountInPaise,
      amountInr: pkg.amountInr,
      currency: pkg.currency,
      gateway: GATEWAYS.RAZORPAY,
      receipt,
      razorpayOrderId: rzpOrder.id,
      status: IMAGE_CREDIT_PURCHASE_STATUSES.CREATED,
      creditGranted: false
    });

    return {
      purchase: sanitizePurchaseRecord(purchase),
      order: {
        orderId: rzpOrder.id,
        amountPaise: pkg.amountInPaise,
        amountInr: pkg.amountInr,
        currency: pkg.currency,
        keyId: creds.keyId,
        receipt
      },
      package: pkg
    };
  }

  /**
   * Authoritatively validate Razorpay payment data against stored purchase, mark captured,
   * and idempotently grant purchased credits exactly once. Never issues automatic refunds.
   */
  async _settlePaymentOnPurchase({
    purchase,
    rzpPayment,
    signatureVerified = false,
    source = 'verify'
  }) {
    if (!purchase || !rzpPayment || !rzpPayment.id) {
      throw createPurchaseError('Missing purchase or payment record.', 'INVALID_PAYMENT_DATA', 400);
    }

    return withUserPurchaseLock(purchase.userId, async () => {
      const freshPurchase = await ImageCreditPurchase.findById(purchase._id);
      if (!freshPurchase) {
        throw createPurchaseError('Purchase record not found.', 'PURCHASE_NOT_FOUND', 404);
      }

      if (freshPurchase.creditGranted && freshPurchase.status === IMAGE_CREDIT_PURCHASE_STATUSES.COMPLETED) {
        const balance = await imageCreditService.getBalance(freshPurchase.userId);
        return {
          completed: true,
          deduplicated: true,
          purchase: sanitizePurchaseRecord(freshPurchase),
          balance
        };
      }

      // Cross-check payment belongs to this exact order & user
      if (rzpPayment.order_id && rzpPayment.order_id !== freshPurchase.razorpayOrderId) {
        throw createPurchaseError(
          'Payment order ID does not match the checkout order.',
          'ORDER_MISMATCH',
          400
        );
      }

      const noteUserId = rzpPayment.notes?.userId;
      if (noteUserId && String(noteUserId) !== String(freshPurchase.userId)) {
        throw createPurchaseError(
          'Payment ownership mismatch detected.',
          'OWNERSHIP_MISMATCH',
          403
        );
      }

      // Ensure this payment ID is not claimed by a different purchase
      const conflictingPurchase = await ImageCreditPurchase.findOne({
        razorpayPaymentId: rzpPayment.id,
        _id: { $ne: freshPurchase._id }
      }).lean();
      if (conflictingPurchase) {
        throw createPurchaseError(
          'Razorpay payment ID is already associated with a different order.',
          'PAYMENT_ALREADY_BOUND',
          409
        );
      }

      // Validate exact integer paise amount & currency
      const paidAmount = Number(rzpPayment.amount);
      if (!Number.isInteger(paidAmount) || paidAmount !== freshPurchase.amountPaise) {
        freshPurchase.status = IMAGE_CREDIT_PURCHASE_STATUSES.FAILED;
        freshPurchase.razorpayPaymentId = rzpPayment.id;
        freshPurchase.failureCode = 'AMOUNT_MISMATCH';
        freshPurchase.failureReason = `Expected ${freshPurchase.amountPaise} paise, got ${paidAmount}.`;
        await freshPurchase.save();
        throw createPurchaseError(
          'Payment amount mismatch detected. Credits were not granted.',
          'AMOUNT_MISMATCH',
          400
        );
      }

      const paidCurrency = typeof rzpPayment.currency === 'string'
        ? rzpPayment.currency.trim().toUpperCase()
        : '';
      if (paidCurrency !== freshPurchase.currency) {
        freshPurchase.status = IMAGE_CREDIT_PURCHASE_STATUSES.FAILED;
        freshPurchase.razorpayPaymentId = rzpPayment.id;
        freshPurchase.failureCode = 'CURRENCY_MISMATCH';
        freshPurchase.failureReason = `Expected ${freshPurchase.currency}, got ${paidCurrency || 'unknown'}.`;
        await freshPurchase.save();
        throw createPurchaseError(
          'Payment currency mismatch detected. Credits were not granted.',
          'CURRENCY_MISMATCH',
          400
        );
      }

      const rzpStatus = typeof rzpPayment.status === 'string' ? rzpPayment.status.toLowerCase() : '';

      if (rzpStatus === 'failed') {
        if (!freshPurchase.creditGranted) {
          freshPurchase.status = IMAGE_CREDIT_PURCHASE_STATUSES.FAILED;
          freshPurchase.razorpayPaymentId = rzpPayment.id;
          freshPurchase.failureCode = rzpPayment.error_code || 'PAYMENT_FAILED';
          freshPurchase.failureReason =
            rzpPayment.error_description ||
            rzpPayment.error_reason ||
            'Payment failed at Razorpay gateway.';
          freshPurchase.lastReconciledAt = new Date();
          await freshPurchase.save();
        }
        const balance = await imageCreditService.getBalance(freshPurchase.userId);
        return {
          completed: false,
          failed: true,
          deduplicated: false,
          purchase: sanitizePurchaseRecord(freshPurchase),
          balance
        };
      }

      if (rzpStatus !== 'captured') {
        // Authorized / created but not yet captured -> mark pending and do NOT grant credits yet
        freshPurchase.status = IMAGE_CREDIT_PURCHASE_STATUSES.PENDING;
        freshPurchase.razorpayPaymentId = freshPurchase.razorpayPaymentId || rzpPayment.id;
        freshPurchase.signatureVerified = freshPurchase.signatureVerified || Boolean(signatureVerified);
        freshPurchase.lastReconciledAt = new Date();
        await freshPurchase.save();
        const balance = await imageCreditService.getBalance(freshPurchase.userId);
        return {
          completed: false,
          pending: true,
          deduplicated: false,
          purchase: sanitizePurchaseRecord(freshPurchase),
          balance
        };
      }

      // Payment is authoritatively CAPTURED -> persist captured state BEFORE attempting credit grant
      // so any transient credit grant failure remains recoverable as captured without duplicate grant or refund.
      freshPurchase.razorpayPaymentId = rzpPayment.id;
      freshPurchase.signatureVerified = freshPurchase.signatureVerified || Boolean(signatureVerified);
      freshPurchase.paidAt =
        freshPurchase.paidAt || fromRazorpayTimestamp(rzpPayment.created_at) || new Date();
      freshPurchase.status = IMAGE_CREDIT_PURCHASE_STATUSES.CAPTURED;
      freshPurchase.verificationSource = freshPurchase.verificationSource || source;
      freshPurchase.failureCode = null;
      freshPurchase.failureReason = null;
      await freshPurchase.save();

      // Grant credits idempotently in existing ImageCreditService + ImageCreditTransaction ledger
      const grantRes = await imageCreditService.grantPurchasedCredits({
        userId: freshPurchase.userId,
        amount: freshPurchase.credits,
        idempotencyKey: `purchase:${rzpPayment.id}`,
        reason: `Purchased ${freshPurchase.packageName} image credit package (${freshPurchase.credits} credits)`,
        packageId: freshPurchase.packageId,
        amountPaidPaise: freshPurchase.amountPaise,
        currency: freshPurchase.currency,
        razorpayOrderId: freshPurchase.razorpayOrderId,
        razorpayPaymentId: rzpPayment.id,
        metadata: {
          purchaseId: String(freshPurchase._id),
          packageId: freshPurchase.packageId,
          packageName: freshPurchase.packageName,
          credits: freshPurchase.credits,
          amountPaise: freshPurchase.amountPaise,
          currency: freshPurchase.currency,
          razorpayOrderId: freshPurchase.razorpayOrderId,
          razorpayPaymentId: rzpPayment.id,
          source
        }
      });

      freshPurchase.status = IMAGE_CREDIT_PURCHASE_STATUSES.COMPLETED;
      freshPurchase.creditGranted = true;
      freshPurchase.creditTransactionId = grantRes.transaction?._id || freshPurchase.creditTransactionId;
      freshPurchase.creditsGrantedAt = freshPurchase.creditsGrantedAt || new Date();
      freshPurchase.lastReconciledAt = new Date();
      await freshPurchase.save();

      return {
        completed: true,
        deduplicated: Boolean(grantRes.deduplicated),
        purchase: sanitizePurchaseRecord(freshPurchase),
        balance: grantRes.balance
      };
    });
  }

  /**
   * Verify Razorpay Checkout payment signature + fetch authoritative payment from Razorpay.
   */
  async verifyCheckoutPayment({
    userId,
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature
  }) {
    if (!userId) {
      throw createPurchaseError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const orderId = typeof razorpayOrderId === 'string' ? razorpayOrderId.trim() : '';
    const paymentId = typeof razorpayPaymentId === 'string' ? razorpayPaymentId.trim() : '';
    const signature = typeof razorpaySignature === 'string' ? razorpaySignature.trim() : '';

    if (!orderId || !paymentId || !signature) {
      throw createPurchaseError(
        'razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.',
        'MISSING_VERIFICATION_FIELDS',
        400
      );
    }

    const purchase = await ImageCreditPurchase.findOne({ razorpayOrderId: orderId });
    if (!purchase || String(purchase.userId) !== String(userId)) {
      throw createPurchaseError(
        'Image credit purchase order not found for this account.',
        'PURCHASE_NOT_FOUND',
        404
      );
    }

    const isValidSig = verifyOrderPaymentSignature({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: signature
    });
    if (!isValidSig) {
      throw createPurchaseError(
        'Invalid Razorpay payment signature.',
        'INVALID_PAYMENT_SIGNATURE',
        400
      );
    }

    // Fetch authoritative payment state directly from Razorpay (never trust frontend status/amount)
    const rzpPayment = await razorpayService.fetchPayment(paymentId);
    if (!rzpPayment || !rzpPayment.id) {
      throw createPurchaseError(
        'Could not retrieve authoritative payment record from Razorpay.',
        'RAZORPAY_PAYMENT_NOT_FOUND',
        502
      );
    }

    return this._settlePaymentOnPurchase({
      purchase,
      rzpPayment,
      signatureVerified: true,
      source: 'verify'
    });
  }

  /**
   * Safely reconcile pending (`created`/`pending`) or captured-but-ungranted (`captured`) purchase.
   */
  async reconcilePurchase({ userId = null, purchaseId, isAdmin = false }) {
    if (!mongoose.Types.ObjectId.isValid(String(purchaseId || ''))) {
      throw createPurchaseError('Valid purchaseId is required.', 'INVALID_PURCHASE_ID', 400);
    }

    const filter = isAdmin ? { _id: purchaseId } : { _id: purchaseId, userId };
    const purchase = await ImageCreditPurchase.findOne(filter);
    if (!purchase) {
      throw createPurchaseError('Purchase record not found.', 'PURCHASE_NOT_FOUND', 404);
    }

    if (purchase.creditGranted && purchase.status === IMAGE_CREDIT_PURCHASE_STATUSES.COMPLETED) {
      const balance = await imageCreditService.getBalance(purchase.userId);
      return {
        completed: true,
        deduplicated: true,
        purchase: sanitizePurchaseRecord(purchase),
        balance
      };
    }

    let targetPayment = null;
    if (purchase.razorpayPaymentId) {
      targetPayment = await razorpayService.fetchPayment(purchase.razorpayPaymentId);
    } else {
      const orderPayments = await razorpayService.fetchOrderPayments(purchase.razorpayOrderId);
      const items = Array.isArray(orderPayments?.items) ? orderPayments.items : [];
      targetPayment =
        items.find((p) => p?.status === 'captured') ||
        items.find((p) => p?.status === 'authorized') ||
        items.find((p) => p?.status === 'failed') ||
        null;
    }

    if (!targetPayment) {
      purchase.lastReconciledAt = new Date();
      await purchase.save();
      const balance = await imageCreditService.getBalance(purchase.userId);
      return {
        completed: false,
        pending: true,
        purchase: sanitizePurchaseRecord(purchase),
        balance
      };
    }

    return this._settlePaymentOnPurchase({
      purchase,
      rzpPayment: targetPayment,
      signatureVerified: purchase.signatureVerified,
      source: isAdmin ? 'admin_reconcile' : 'reconcile'
    });
  }

  /**
   * Process one-time image credit package event inside webhook pipeline (shared by /api/webhooks/razorpay and /api/image-credits/webhook).
   */
  async tryHandleWebhookPayload({ payload, eventName }) {
    const rzpPayment = payload?.payload?.payment?.entity || null;
    const rzpOrder = payload?.payload?.order?.entity || null;
    const orderId = rzpPayment?.order_id || rzpOrder?.id || null;

    if (!orderId) {
      return { handled: false };
    }

    const purchase = await ImageCreditPurchase.findOne({ razorpayOrderId: orderId });
    if (!purchase) {
      // Not an image-credit package order
      return { handled: false };
    }

    if (eventName === 'payment.failed') {
      const paymentEntity = rzpPayment || {
        id: purchase.razorpayPaymentId || `failed_${orderId}`,
        order_id: orderId,
        amount: purchase.amountPaise,
        currency: purchase.currency,
        status: 'failed',
        error_code: payload?.payload?.payment?.entity?.error_code || 'PAYMENT_FAILED',
        error_description:
          payload?.payload?.payment?.entity?.error_description ||
          'Payment failed in Razorpay webhook.'
      };
      const outcome = await this._settlePaymentOnPurchase({
        purchase,
        rzpPayment: paymentEntity,
        signatureVerified: purchase.signatureVerified,
        source: 'webhook'
      });
      return { handled: true, outcome };
    }

    if (eventName === 'payment.captured' || eventName === 'order.paid') {
      let paymentEntity = rzpPayment;
      if (!paymentEntity || !paymentEntity.id) {
        const orderPayments = await razorpayService.fetchOrderPayments(orderId);
        const items = Array.isArray(orderPayments?.items) ? orderPayments.items : [];
        paymentEntity = items.find((p) => p?.status === 'captured') || null;
      }
      if (!paymentEntity) {
        return {
          handled: true,
          outcome: {
            completed: false,
            pending: true,
            purchase: sanitizePurchaseRecord(purchase)
          }
        };
      }
      const outcome = await this._settlePaymentOnPurchase({
        purchase,
        rzpPayment: paymentEntity,
        signatureVerified: true,
        source: 'webhook'
      });
      return { handled: true, outcome };
    }

    return {
      handled: true,
      outcome: { ignored: true, reason: `Unsupported package webhook event: ${eventName}` }
    };
  }

  /**
   * Dedicated webhook entrypoint: POST /api/image-credits/webhook
   * Verifies raw body HMAC signature and acquires WebhookEvent lock for idempotency.
   */
  async processWebhookEvent({ rawBody, signature, eventIdHeader = null, logContext = null }) {
    const requestId = logContext?.requestId || crypto.randomUUID();
    const headerEventId =
      typeof eventIdHeader === 'string' && eventIdHeader.trim() ? eventIdHeader.trim() : null;

    if (!verifyWebhookSignature({ rawBody, signature })) {
      logWebhookEvent('warn', 'image_credit_webhook.signature_failed', {
        requestId,
        eventId: headerEventId,
        signatureVerified: false,
        outcome: 'failed',
        errorCode: 'INVALID_WEBHOOK_SIGNATURE'
      });
      throw createPurchaseError('Invalid Razorpay webhook signature.', 'INVALID_WEBHOOK_SIGNATURE', 401);
    }

    let payload;
    try {
      const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
      payload = JSON.parse(bodyStr);
    } catch {
      throw createPurchaseError('Malformed JSON webhook payload.', 'INVALID_WEBHOOK_PAYLOAD', 400);
    }

    const eventName = typeof payload?.event === 'string' ? payload.event.trim() : '';
    if (!eventName) {
      throw createPurchaseError('Missing Razorpay event name.', 'MISSING_WEBHOOK_EVENT', 400);
    }

    const rawDigest = crypto
      .createHash('sha256')
      .update(Buffer.isBuffer(rawBody) ? rawBody : String(rawBody))
      .digest('hex');
    const eventId = headerEventId || `img_wh_${rawDigest}`;
    const rzpPayment = payload?.payload?.payment?.entity || null;
    const paymentId = rzpPayment?.id || null;
    const eventCreatedAt = typeof payload?.created_at === 'number' ? payload.created_at : null;

    const existing = await WebhookEvent.findOne({ gateway: GATEWAYS.RAZORPAY, eventId });
    let eventRecord;
    if (existing) {
      if (['processed', 'ignored'].includes(existing.processingStatus)) {
        return { received: true, duplicate: true, eventId, event: eventName };
      }
      const isStale =
        existing.processingStatus === 'processing' &&
        Date.now() - new Date(existing.updatedAt).getTime() > STALE_WEBHOOK_LOCK_MS;
      if (existing.processingStatus === 'failed' || isStale) {
        eventRecord = await WebhookEvent.findOneAndUpdate(
          { _id: existing._id, processingStatus: existing.processingStatus },
          { $set: { processingStatus: 'processing', lastError: null }, $inc: { attempts: 1 } },
          { returnDocument: 'after' }
        );
        if (!eventRecord) {
          throw createPurchaseError('Concurrent webhook retry in flight.', 'WEBHOOK_IN_PROGRESS', 409);
        }
      } else {
        throw createPurchaseError('Webhook event is currently being processed.', 'WEBHOOK_IN_PROGRESS', 409);
      }
    } else {
      try {
        eventRecord = await WebhookEvent.create({
          gateway: GATEWAYS.RAZORPAY,
          eventId,
          event: eventName,
          razorpayPaymentId: paymentId,
          eventCreatedAt,
          processingStatus: 'processing',
          attempts: 1
        });
      } catch (err) {
        if (err.code === 11000) {
          return { received: true, duplicate: true, eventId, event: eventName };
        }
        throw err;
      }
    }

    try {
      const handledRes = await this.tryHandleWebhookPayload({ payload, eventName });
      if (!handledRes.handled) {
        eventRecord.processingStatus = 'ignored';
        eventRecord.processedAt = new Date();
        await eventRecord.save();
        return { received: true, ignored: true, eventId, event: eventName };
      }

      if (handledRes.outcome?.ignored) {
        eventRecord.processingStatus = 'ignored';
        eventRecord.processedAt = new Date();
        await eventRecord.save();
        return { received: true, ignored: true, eventId, event: eventName, reason: handledRes.outcome.reason };
      }

      eventRecord.processingStatus = 'processed';
      eventRecord.processedAt = new Date();
      await eventRecord.save();

      logWebhookEvent('info', 'image_credit_webhook.processed', {
        requestId,
        event: eventName,
        eventId,
        signatureVerified: true,
        outcome: handledRes.outcome?.deduplicated ? 'duplicate' : 'processed',
        razorpayPaymentId: paymentId
      });

      return {
        received: true,
        event: eventName,
        eventId,
        ...handledRes.outcome
      };
    } catch (err) {
      eventRecord.processingStatus = 'failed';
      eventRecord.lastError = err?.message || 'Image credit webhook failed';
      await eventRecord.save().catch(() => {});
      throw err;
    }
  }

  /**
   * User-scoped paginated purchase history (safe display only).
   */
  async getPurchaseHistory({ userId, page = 1, limit = 20, status = 'all' }) {
    if (!userId) {
      throw createPurchaseError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
    const query = { userId };

    if (
      typeof status === 'string' &&
      status !== 'all' &&
      Object.values(IMAGE_CREDIT_PURCHASE_STATUSES).includes(status.trim().toLowerCase())
    ) {
      query.status = status.trim().toLowerCase();
    }

    const [total, docs] = await Promise.all([
      ImageCreditPurchase.countDocuments(query),
      ImageCreditPurchase.find(query)
        .sort({ createdAt: -1 })
        .skip((safePage - 1) * safeLimit)
        .limit(safeLimit)
        .lean()
    ]);

    return {
      purchases: docs.map(sanitizePurchaseRecord),
      total,
      page: safePage,
      totalPages: Math.max(1, Math.ceil(total / safeLimit))
    };
  }

  /**
   * Admin-only list of all image credit purchases with user summary for operational inspection.
   */
  async adminListPurchases({ page = 1, limit = 25, status = 'all', search = '' }) {
    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 25));
    const query = {};

    if (
      typeof status === 'string' &&
      status !== 'all' &&
      Object.values(IMAGE_CREDIT_PURCHASE_STATUSES).includes(status.trim().toLowerCase())
    ) {
      query.status = status.trim().toLowerCase();
    }

    const cleanSearch = typeof search === 'string' ? search.trim() : '';
    if (cleanSearch) {
      const matchedUsers = await User.find({
        $or: [
          { email: { $regex: cleanSearch, $options: 'i' } },
          { name: { $regex: cleanSearch, $options: 'i' } }
        ]
      })
        .select('_id')
        .lean();
      const matchedIds = matchedUsers.map((u) => u._id);
      query.$or = [
        { razorpayOrderId: { $regex: cleanSearch, $options: 'i' } },
        { razorpayPaymentId: { $regex: cleanSearch, $options: 'i' } },
        { packageId: { $regex: cleanSearch, $options: 'i' } },
        ...(matchedIds.length > 0 ? [{ userId: { $in: matchedIds } }] : [])
      ];
    }

    const [total, docs, txCount] = await Promise.all([
      ImageCreditPurchase.countDocuments(query),
      ImageCreditPurchase.find(query)
        .sort({ createdAt: -1 })
        .skip((safePage - 1) * safeLimit)
        .limit(safeLimit)
        .populate('userId', 'name email role')
        .lean(),
      ImageCreditTransaction.countDocuments({ transactionType: 'purchase' })
    ]);

    return {
      purchases: docs.map((d) => ({
        ...sanitizePurchaseRecord(d),
        user: d.userId && typeof d.userId === 'object'
          ? {
              _id: String(d.userId._id),
              name: d.userId.name,
              email: d.userId.email
            }
          : null
      })),
      total,
      page: safePage,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      completedCreditGrantsCount: txCount
    };
  }
}

export const imageCreditPurchaseService = new ImageCreditPurchaseService();
export default imageCreditPurchaseService;
