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

export const keywordService = {
  async getStatus() {
    const res = await fetch(`${API_BASE}/keywords/status`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to fetch keyword provider status');
  },

  async researchKeywords(websiteId, payload) {
    const res = await fetch(`${API_BASE}/keywords/${websiteId}/research`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Keyword research request failed');
  },

  async getHistory(websiteId, { page = 1, limit = 20 } = {}) {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) });
    const res = await fetch(`${API_BASE}/keywords/${websiteId}/history?${params}`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load keyword research history');
  },

  async getResearchDetails(websiteId, researchId, filters = {}) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        params.set(k, String(v));
      }
    });
    const qs = params.toString();
    const res = await fetch(
      `${API_BASE}/keywords/${websiteId}/research/${researchId}${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        headers: getAuthHeaders(),
        credentials: 'include'
      }
    );
    return parseJsonResponse(res, 'Failed to load keyword research details');
  },

  async deleteResearch(websiteId, researchId) {
    const res = await fetch(`${API_BASE}/keywords/${websiteId}/research/${researchId}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to delete keyword research record');
  },

  async toggleSavedKeywords(websiteId, researchId, { keywords, isSaved = true }) {
    const res = await fetch(`${API_BASE}/keywords/${websiteId}/research/${researchId}/save`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ keywords, isSaved })
    });
    return parseJsonResponse(res, 'Failed to update saved keyword status');
  },

  async getSavedKeywords(websiteId, filters = {}) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        params.set(k, String(v));
      }
    });
    const qs = params.toString();
    const res = await fetch(`${API_BASE}/keywords/${websiteId}/saved${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load saved keywords');
  },

  async removeSavedKeyword(websiteId, keyword, researchId = null) {
    const res = await fetch(`${API_BASE}/keywords/${websiteId}/saved`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ keyword, ...(researchId ? { researchId } : {}) })
    });
    return parseJsonResponse(res, 'Failed to remove saved keyword');
  }
};
