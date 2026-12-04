import { API_BASE, getAuthHeaders } from '../config/api';
import { createApiError } from '../utils/quotaErrors';

async function parseJsonResponse(res, fallbackMessage) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    throw createApiError(data, fallbackMessage);
  }
  return data;
}

export const imageCreditService = {
  async getPackages() {
    const res = await fetch(`${API_BASE}/image-credits/packages`, {
      method: 'GET',
      credentials: 'include',
      headers: getAuthHeaders()
    });
    return parseJsonResponse(res, 'Failed to fetch image credit packages.');
  },

  async getBalance() {
    const res = await fetch(`${API_BASE}/image-credits/balance`, {
      method: 'GET',
      credentials: 'include',
      headers: getAuthHeaders()
    });
    return parseJsonResponse(res, 'Failed to fetch image credit balance.');
  },

  async createCheckoutOrder(packageId) {
    const res = await fetch(`${API_BASE}/image-credits/checkout`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ packageId })
    });
    return parseJsonResponse(res, 'Failed to initialize image credit checkout order.');
  },

  async verifyPurchasePayment({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
    const res = await fetch(`${API_BASE}/image-credits/verify`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature
      })
    });
    return parseJsonResponse(res, 'Failed to verify Razorpay payment.');
  },

  async reconcilePurchase(purchaseId) {
    const res = await fetch(`${API_BASE}/image-credits/reconcile`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ purchaseId })
    });
    return parseJsonResponse(res, 'Failed to reconcile payment status.');
  },

  async getPurchaseHistory({ page = 1, limit = 20, status = 'all' } = {}) {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('limit', String(limit));
    if (status && status !== 'all') params.set('status', status);

    const res = await fetch(`${API_BASE}/image-credits/purchase-history?${params.toString()}`, {
      method: 'GET',
      credentials: 'include',
      headers: getAuthHeaders()
    });
    return parseJsonResponse(res, 'Failed to fetch image credit purchase history.');
  },

  // Admin Operations
  async adminListPurchases({ page = 1, limit = 25, status = 'all', search = '' } = {}) {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('limit', String(limit));
    if (status && status !== 'all') params.set('status', status);
    if (search) params.set('search', search);

    const res = await fetch(`${API_BASE}/admin/image-credits/purchases?${params.toString()}`, {
      method: 'GET',
      credentials: 'include',
      headers: getAuthHeaders()
    });
    return parseJsonResponse(res, 'Failed to load admin purchase records.');
  },

  async adminReconcilePurchase(purchaseId) {
    const res = await fetch(
      `${API_BASE}/admin/image-credits/purchases/${encodeURIComponent(purchaseId)}/reconcile`,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders()
        }
      }
    );
    return parseJsonResponse(res, 'Failed to reconcile purchase.');
  },

  async adminAdjustCredits({ userId, creditPool, delta, reason }) {
    const res = await fetch(`${API_BASE}/admin/image-credits/adjust`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders()
      },
      body: JSON.stringify({ userId, creditPool, delta, reason })
    });
    return parseJsonResponse(res, 'Failed to adjust image credits.');
  }
};

export default imageCreditService;
