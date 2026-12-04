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
   * Optionally defers first regular cycle via `startAt` (unix seconds) and charges an
   * upfront positive amount via `addons` (used for 1%–99% discounted first period).
   */
  async createSubscription({
    razorpayPlanId,
    billingCycle,
    startAt = null,
    addons = null,
    notes = {}
  }) {
    const client = getRazorpayClient();
    const totalCount = billingCycle === BILLING_CYCLES.ANNUAL ? 20 : 120;

    const payload = {
      plan_id: razorpayPlanId,
      total_count: totalCount,
      customer_notify: 1,
      notes
    };

    if (Number.isInteger(startAt) && startAt > 0) {
      payload.start_at = startAt;
    }

    if (Array.isArray(addons) && addons.length > 0) {
      payload.addons = addons;
    }

    return client.subscriptions.create(payload);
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
   * Create a one-time Razorpay Order for add-on package checkouts.
   */
  async createOrder({ amountPaise, currency = 'INR', receipt, notes = {} }) {
    const client = getRazorpayClient();
    return client.orders.create({
      amount: amountPaise,
      currency,
      receipt,
      notes
    });
  },

  /**
   * Fetch authoritative Razorpay Order state.
   */
  async fetchOrder(razorpayOrderId) {
    const client = getRazorpayClient();
    return client.orders.fetch(razorpayOrderId);
  },

  /**
   * Fetch all payment attempts associated with a Razorpay Order.
   */
  async fetchOrderPayments(razorpayOrderId) {
    const client = getRazorpayClient();
    return client.orders.fetchPayments(razorpayOrderId);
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
