import express from 'express';
import {
  getSubscriptionDetails,
  getAvailablePlans,
  createSubscriptionCheckout,
  releaseSubscriptionCheckout,
  verifySubscriptionCheckout,
  reconcileSubscription,
  cancelUserSubscription,
  getUserBillingHistory
} from '../controllers/subscriptionController.js';

const router = express.Router();

/**
 * GET /api/subscription
 * Get authenticated user's subscription and usage breakdown
 */
router.get('/', getSubscriptionDetails);

/**
 * GET /api/subscription/plans
 * Get all available plan definitions
 */
router.get('/plans', getAvailablePlans);

/**
 * POST /api/subscription/checkout
 * Create recurring Razorpay subscription for verified internal plan & cycle
 */
router.post('/checkout', createSubscriptionCheckout);

/**
 * POST /api/subscription/checkout/release
 * Release an unpaid checkout and any reserved partial discount token slot
 */
router.post('/checkout/release', releaseSubscriptionCheckout);

/**
 * POST /api/subscription/verify
 * Verify Razorpay checkout signature and reconcile subscription state
 */
router.post('/verify', verifySubscriptionCheckout);

/**
 * POST /api/subscription/reconcile
 * Reconcile pending or active Razorpay subscription directly with Razorpay
 */
router.post('/reconcile', reconcileSubscription);

/**
 * POST /api/subscription/cancel
 * Cancel authenticated user's own active Razorpay recurring subscription
 */
router.post('/cancel', cancelUserSubscription);

/**
 * GET /api/subscription/billing-history
 * Retrieve authenticated user's payment ledger
 */
router.get('/billing-history', getUserBillingHistory);

export default router;
