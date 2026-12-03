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
    throw createApiError(data, res.status, data?.message || fallbackMessage);
  }
  return data;
}

export const topicClusterService = {
  async listClusters(websiteId) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load topic clusters');
  },

  async createCluster(websiteId, payload) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to create topic cluster');
  },

  async getClusterDetails(websiteId, clusterId) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}/${clusterId}`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load topic cluster details');
  },

  async updateCluster(websiteId, clusterId, payload) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}/${clusterId}`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to update topic cluster');
  },

  async deleteCluster(websiteId, clusterId) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}/${clusterId}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to delete topic cluster');
  },

  async addKeywords(websiteId, clusterId, keywords) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}/${clusterId}/keywords`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ keywords })
    });
    return parseJsonResponse(res, 'Failed to assign keywords to cluster');
  },

  async removeKeyword(websiteId, clusterId, keyword) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}/${clusterId}/keywords`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ keyword })
    });
    return parseJsonResponse(res, 'Failed to remove keyword from cluster');
  },

  async aiGroupKeywords(websiteId, payload) {
    const res = await fetch(`${API_BASE}/clusters/${websiteId}/ai-group`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'AI keyword grouping failed');
  }
};
