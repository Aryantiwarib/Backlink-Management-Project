import { usageService } from '../services/usageService.js';
import { billingService } from '../services/billingService.js';
import { PLANS } from '../config/plans.js';
import { getRazorpayConfigStatus } from '../config/razorpay.js';

function handleControllerBillingError(err, res, next) {
  if (err && err.status && err.status < 500) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'BILLING_ERROR',
      message: err.message
    });
  }
  if (err && err.status === 503) {
    return res.status(503).json({
      success: false,
      code: err.code || 'SERVICE_UNAVAILABLE',
      message: err.message
    });
  }
  return next(err);
}

/**
 * GET /api/subscription
 * Retrieve authenticated user's active subscription, billing window, feature access, and usage metrics.
 */
export async function getSubscriptionDetails(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const summary = await usageService.getUsageSummary(userId);

    return res.status(200).json({
      success: true,
      data: {
        ...summary,
        paymentGateway: getRazorpayConfigStatus()
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/subscription/plans
 * Publicly accessible list of all subscription tiers and configurations.
 */
export async function getAvailablePlans(req, res, next) {
  try {
    return res.status(200).json({
      success: true,
      plans: Object.values(PLANS),
      paymentGateway: getRazorpayConfigStatus()
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/subscription/checkout
 * Create a recurring Razorpay subscription for an authenticated user.
 * Accepts ONLY internal plan ID and billingCycle.
 */
export async function createSubscriptionCheckout(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const { plan, planId, billingCycle, token, tokenCode } = req.body || {};
    const checkout = await billingService.createCheckout({
      userId,
      plan: plan ?? planId,
      billingCycle,
      token: token ?? tokenCode ?? null
    });

    return res.status(checkout.reused ? 200 : 201).json({
      success: true,
      data: checkout
    });
  } catch (err) {
    return handleControllerBillingError(err, res, next);
  }
}

/**
 * POST /api/subscription/checkout/release
 * Release an unpaid checkout and any reserved partial discount token slot on dismissal/failure.
 */
export async function releaseSubscriptionCheckout(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const { reason } = req.body || {};
    const result = await billingService.releaseAbandonedCheckout(userId, {
      reason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : 'checkout_dismissed_or_failed'
    });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (err) {
    return handleControllerBillingError(err, res, next);
  }
}

/**
 * POST /api/subscription/verify
 * Verify Razorpay checkout signature and reconcile authoritative subscription state.
 */
export async function verifySubscriptionCheckout(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const {
      razorpay_payment_id,
      razorpay_subscription_id,
      razorpay_signature
    } = req.body || {};

    const result = await billingService.verifyCheckoutPayment({
      userId,
      razorpayPaymentId: razorpay_payment_id,
      razorpaySubscriptionId: razorpay_subscription_id,
      razorpaySignature: razorpay_signature
    });

    const summary = await usageService.getUsageSummary(userId);

    return res.status(200).json({
      success: true,
      data: {
        ...result,
        subscriptionSummary: {
          ...summary,
          paymentGateway: getRazorpayConfigStatus()
        }
      }
    });
  } catch (err) {
    return handleControllerBillingError(err, res, next);
  }
}

/**
 * POST /api/subscription/reconcile
 * Reconcile pending or active Razorpay subscription state directly with Razorpay.
 */
export async function reconcileSubscription(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const reconcileResult = await billingService.reconcileUserSubscription(userId);
    const summary = await usageService.getUsageSummary(userId);

    return res.status(200).json({
      success: true,
      data: {
        ...reconcileResult,
        subscriptionSummary: {
          ...summary,
          paymentGateway: getRazorpayConfigStatus()
        }
      }
    });
  } catch (err) {
    return handleControllerBillingError(err, res, next);
  }
}

/**
 * POST /api/subscription/cancel
 * Cancel authenticated user's own active Razorpay recurring subscription.
 */
export async function cancelUserSubscription(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const { cancelAtPeriodEnd = true, reason } = req.body || {};
    const result = await billingService.cancelSubscription({
      userId,
      cancelAtPeriodEnd: cancelAtPeriodEnd !== false,
      reason
    });

    const summary = await usageService.getUsageSummary(userId);

    return res.status(200).json({
      success: true,
      data: {
        ...result,
        subscriptionSummary: {
          ...summary,
          paymentGateway: getRazorpayConfigStatus()
        }
      }
    });
  } catch (err) {
    return handleControllerBillingError(err, res, next);
  }
}

/**
 * GET /api/subscription/billing-history
 * Retrieve authenticated user's Razorpay payment & billing history.
 */
export async function getUserBillingHistory(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const history = await billingService.getBillingHistory(userId, {
      limit: req.query?.limit
    });

    return res.status(200).json({
      success: true,
      transactions: history
    });
  } catch (err) {
    return handleControllerBillingError(err, res, next);
  }
}
