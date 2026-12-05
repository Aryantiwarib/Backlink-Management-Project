import { API_BASE, getAuthHeaders } from '../config/api';

async function parseJsonResponse(res, fallbackMessage) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || fallbackMessage);
    err.code = data.code || 'WORDPRESS_ERROR';
    err.status = res.status;
    throw err;
  }
  return data;
}

export const wordpressService = {
  async listConnections(websiteId = null) {
    const query = websiteId ? `?websiteId=${encodeURIComponent(websiteId)}` : '';
    const res = await fetch(`${API_BASE}/integrations/wordpress${query}`, {
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load WordPress connections');
  },

  async testConnection(payload) {
    const res = await fetch(`${API_BASE}/integrations/wordpress/test`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'WordPress connection test failed');
  },

  async testSavedConnection(connectionId) {
    const res = await fetch(`${API_BASE}/integrations/wordpress/${connectionId}/test`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'WordPress connection verification failed');
  },

  async createConnection(payload) {
    const res = await fetch(`${API_BASE}/integrations/wordpress`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to connect WordPress website');
  },

  async updateConnection(connectionId, payload) {
    const res = await fetch(`${API_BASE}/integrations/wordpress/${connectionId}`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to update WordPress connection');
  },

  async deleteConnection(connectionId) {
    const res = await fetch(`${API_BASE}/integrations/wordpress/${connectionId}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to disconnect WordPress website');
  }
};
