import { API_BASE, getAuthHeaders } from '../config/api';

async function gscFetch(endpoint, options = {}) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers: getAuthHeaders(options.headers)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(data.message || `Search Console request failed (${response.status})`);
    error.status = response.status;
    error.code = data.code;
    error.data = data;
    throw error;
  }

  return data;
}

export const searchConsoleService = {
  async getStatus(websiteId = null) {
    const qs = websiteId ? `?websiteId=${encodeURIComponent(websiteId)}` : '';
    return gscFetch(`/gsc/status${qs}`);
  },

  async getConnectUrl({ websiteId = null, returnTo = '/analytics?tab=search-console' } = {}) {
    const params = new URLSearchParams();
    if (websiteId) params.set('websiteId', websiteId);
    if (returnTo) params.set('returnTo', returnTo);
    return gscFetch(`/gsc/connect/google?${params.toString()}`);
  },

  async disconnectAccount() {
    return gscFetch('/gsc/disconnect', {
      method: 'POST'
    });
  },

  async listProperties(websiteId) {
    return gscFetch(`/gsc/${encodeURIComponent(websiteId)}/properties`);
  },

  async selectProperty(websiteId, siteUrl) {
    return gscFetch(`/gsc/${encodeURIComponent(websiteId)}/property`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteUrl })
    });
  },

  async disconnectProperty(websiteId) {
    return gscFetch(`/gsc/${encodeURIComponent(websiteId)}/property`, {
      method: 'DELETE'
    });
  },

  async getAnalytics(websiteId, { range = '28d', startDate = '', endDate = '', refresh = false, rowLimit = 25 } = {}) {
    const params = new URLSearchParams();
    params.set('range', range);
    if (range === 'custom') {
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
    }
    if (refresh) params.set('refresh', 'true');
    if (rowLimit) params.set('rowLimit', String(rowLimit));

    return gscFetch(`/gsc/${encodeURIComponent(websiteId)}/analytics?${params.toString()}`);
  }
};

export default searchConsoleService;
