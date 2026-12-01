import Razorpay from 'razorpay';
import { getRazorpayCredentials } from '../config/razorpay.js';
import { BILLING_CYCLES } from '../config/plans.js';

let clientOverride = null;

/**
 * Allows automated tests to inject a deterministic mock Razorpay client
 * without hitting external Razorpay APIs. Never call in production paths.
 */
export function setRazorpayClientOverride(mockClient) {
  clientOverride = mockClient || null;
}

export function getRazorpayClient() {
  if (clientOverride) {
    return clientOverride;
  }

  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    const err = new Error('Razorpay payment gateway credentials are not configured on the server.');
    err.status = 503;
    err.code = 'RAZORPAY_NOT_CONFIGURED';
    throw err;
  }

  return new Razorpay({
    key_id: keyId,
    key_secret: keySecret
  });
}

export const razorpayService = {
  /**
   * Create a recurring Razorpay subscription for a pre-configured Razorpay plan ID.
   */
  async createSubscription({ razorpayPlanId, billingCycle, notes = {} }) {
    const client = getRazorpayClient();
    const totalCount = billingCycle === BILLING_CYCLES.ANNUAL ? 20 : 120;

    return client.subscriptions.create({
      plan_id: razorpayPlanId,
      total_count: totalCount,
      customer_notify: 1,
      notes
    });
  },

  /**
   * Fetch authoritative subscription state directly from Razorpay.
   */
  async fetchSubscription(razorpaySubscriptionId) {
    const client = getRazorpayClient();
    return client.subscriptions.fetch(razorpaySubscriptionId);
  },

  /**
   * Fetch authoritative payment details directly from Razorpay.
   */
  async fetchPayment(razorpayPaymentId) {
    const client = getRazorpayClient();
    return client.payments.fetch(razorpayPaymentId);
  },

  /**
   * Cancel a recurring subscription on Razorpay.
   * Note: Razorpay Node SDK cancel() accepts boolean cancelAtCycleEnd as 2nd argument.
   */
  async cancelSubscription(razorpaySubscriptionId, cancelAtCycleEnd = true) {
    const client = getRazorpayClient();
    return client.subscriptions.cancel(razorpaySubscriptionId, Boolean(cancelAtCycleEnd));
  }
};

export default razorpayService;
