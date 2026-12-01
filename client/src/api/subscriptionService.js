import { API_BASE, getAuthHeaders } from '../config/api';

async function subscriptionFetch(endpoint, options = {}) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers: getAuthHeaders(options.headers)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data.message || `Subscription API request failed with status ${response.status}`
    );
    error.status = response.status;
    error.code = data.code || data.error;
    error.data = data;
    throw error;
  }

  return data;
}

export const subscriptionService = {
  /**
   * Retrieve authenticated user's current subscription, billing period, feature flags, and usage metrics.
   * GET /api/subscription
   */
  async getSubscription() {
    const res = await subscriptionFetch('/subscription');
    return res.data || res;
  },

  /**
   * Retrieve all available plan tiers from backend configuration.
   * GET /api/subscription/plans
   */
  async getPlans() {
    const res = await subscriptionFetch('/subscription/plans');
    return Array.isArray(res.plans) ? res.plans : [];
  },

  /**
   * Create recurring Razorpay subscription on backend.
   * Sends internal planId, billingCycle, and optional partial-discount token code;
   * server derives pricing, discount amounts, and Razorpay Plan ID.
   * POST /api/subscription/checkout
   */
  async createCheckout({ planId, billingCycle, token = null }) {
    const res = await subscriptionFetch('/subscription/checkout', {
      method: 'POST',
      body: JSON.stringify({
        plan: planId,
        billingCycle,
        ...(token ? { token } : {})
      })
    });
    return res.data || res;
  },

  /**
   * Release an unpaid pending checkout and any reserved partial discount token slot.
   * POST /api/subscription/checkout/release
   */
  async releaseCheckout(reason = 'checkout_dismissed_or_failed') {
    const res = await subscriptionFetch('/subscription/checkout/release', {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
    return res.data || res;
  },

  /**
   * Verify Razorpay checkout signature on backend and reconcile authoritative subscription state.
   * POST /api/subscription/verify
   */
  async verifyPayment({ razorpay_payment_id, razorpay_subscription_id, razorpay_signature }) {
    const res = await subscriptionFetch('/subscription/verify', {
      method: 'POST',
      body: JSON.stringify({
        razorpay_payment_id,
        razorpay_subscription_id,
        razorpay_signature
      })
    });
    return res.data || res;
  },

  /**
   * Reconcile pending or active Razorpay subscription state directly with Razorpay.
   * POST /api/subscription/reconcile
   */
  async reconcileSubscription() {
    const res = await subscriptionFetch('/subscription/reconcile', {
      method: 'POST'
    });
    return res.data || res;
  },

  /**
   * Cancel authenticated user's active recurring Razorpay subscription.
   * POST /api/subscription/cancel
   */
  async cancelSubscription({ cancelAtPeriodEnd = true, reason = '' } = {}) {
    const res = await subscriptionFetch('/subscription/cancel', {
      method: 'POST',
      body: JSON.stringify({ cancelAtPeriodEnd, reason })
    });
    return res.data || res;
  },

  /**
   * Retrieve authenticated user's Razorpay billing and payment transaction ledger.
   * GET /api/subscription/billing-history
   */
  async getBillingHistory(limit = 50) {
    const res = await subscriptionFetch(`/subscription/billing-history?limit=${limit}`);
    return Array.isArray(res.transactions) ? res.transactions : [];
  }
};

export default subscriptionService;
