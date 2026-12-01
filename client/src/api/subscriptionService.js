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
  }
};

export default subscriptionService;
