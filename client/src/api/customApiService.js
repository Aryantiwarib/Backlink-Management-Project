import { API_BASE, getAuthHeaders } from '../config/api';

async function parseJsonResponse(res, fallbackMessage) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || fallbackMessage);
    err.code = data.code || 'CUSTOM_API_ERROR';
    err.status = res.status;
    err.httpStatus = data.httpStatus ?? null;
    throw err;
  }
  return data;
}

export const customApiService = {
  async listConnections(websiteId = null) {
    const query = websiteId ? `?websiteId=${encodeURIComponent(websiteId)}` : '';
    const res = await fetch(`${API_BASE}/integrations/custom-api${query}`, {
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load Custom API connections');
  },

  async testConnection(payload) {
    const res = await fetch(`${API_BASE}/integrations/custom-api/test`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Custom API connection test failed');
  },

  async testSavedConnection(connectionId) {
    const res = await fetch(`${API_BASE}/integrations/custom-api/${connectionId}/test`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Custom API verification failed');
  },

  async createConnection(payload) {
    const res = await fetch(`${API_BASE}/integrations/custom-api`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to create Custom API connection');
  },

  async updateConnection(connectionId, payload) {
    const res = await fetch(`${API_BASE}/integrations/custom-api/${connectionId}`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to update Custom API connection');
  },

  async deleteConnection(connectionId) {
    const res = await fetch(`${API_BASE}/integrations/custom-api/${connectionId}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to disconnect Custom API endpoint');
  }
};
