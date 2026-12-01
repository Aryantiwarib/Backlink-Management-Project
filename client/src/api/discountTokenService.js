import { API_BASE, getAuthHeaders } from '../config/api';

async function tokenFetch(endpoint, options = {}) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers: getAuthHeaders(options.headers)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data.message || `Discount token request failed with status ${response.status}`
    );
    error.status = response.status;
    error.code = data.code || data.error;
    error.data = data;
    throw error;
  }

  return data;
}

export const discountTokenService = {
  // User endpoints
  async validateToken({ token, plan, billingCycle } = {}) {
    const res = await tokenFetch('/discount-tokens/validate', {
      method: 'POST',
      body: JSON.stringify({
        token,
        ...(plan ? { plan } : {}),
        ...(billingCycle ? { billingCycle } : {})
      })
    });
    return res.data || res;
  },

  async redeemToken({ token, plan }) {
    const res = await tokenFetch('/discount-tokens/redeem', {
      method: 'POST',
      body: JSON.stringify({ token, plan })
    });
    return res.data || res;
  },

  async getMyRedemptions() {
    const res = await tokenFetch('/discount-tokens/my-redemptions');
    return Array.isArray(res.redemptions) ? res.redemptions : [];
  },

  // Admin endpoints
  async listTokens(params = {}) {
    const searchParams = new URLSearchParams();
    for (const [key, val] of Object.entries(params)) {
      if (val !== undefined && val !== null && val !== '') {
        searchParams.set(key, String(val));
      }
    }
    const qs = searchParams.toString();
    const res = await tokenFetch(`/admin/discount-tokens${qs ? `?${qs}` : ''}`);
    return {
      tokens: Array.isArray(res.tokens) ? res.tokens : [],
      pagination: res.pagination || { page: 1, limit: 20, total: 0, totalPages: 1 }
    };
  },

  async searchTargetUsers(query = '') {
    const qs = query ? `?q=${encodeURIComponent(query)}` : '';
    const res = await tokenFetch(`/admin/discount-tokens/users${qs}`);
    return Array.isArray(res.users) ? res.users : [];
  },

  async createToken(payload) {
    const res = await tokenFetch('/admin/discount-tokens', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    return res.data || res;
  },

  async getTokenDetails(id) {
    const res = await tokenFetch(`/admin/discount-tokens/${encodeURIComponent(id)}`);
    return res.data || res;
  },

  async updateTokenStatus(id, status) {
    const res = await tokenFetch(`/admin/discount-tokens/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status })
    });
    return res.data || res;
  },

  async revokeComplimentaryAccess(id, { redemptionId, userId, reason } = {}) {
    const res = await tokenFetch(`/admin/discount-tokens/${encodeURIComponent(id)}/revoke-access`, {
      method: 'POST',
      body: JSON.stringify({ redemptionId, userId, reason })
    });
    return res.data || res;
  }
};

export default discountTokenService;
