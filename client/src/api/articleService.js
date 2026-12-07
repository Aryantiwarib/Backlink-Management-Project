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

export const articleService = {
  async getImageCreditsBalance() {
    const res = await fetch(`${API_BASE}/articles/credits/balance`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to fetch image credit balance');
  },

  async listArticles(websiteId, filters = {}) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && String(v).trim() !== '' && v !== 'all') {
        params.set(k, String(v));
      }
    });
    const qs = params.toString();
    const res = await fetch(`${API_BASE}/articles/${websiteId}${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load articles');
  },

  async getArticle(websiteId, articleId) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load article details');
  },

  async generateArticle(websiteId, payload) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/generate`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Article generation failed');
  },

  async updateArticle(websiteId, articleId, updates) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}`, {
      method: 'PATCH',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(updates)
    });
    return parseJsonResponse(res, 'Failed to save article changes');
  },

  async deleteArticle(websiteId, articleId) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to delete article');
  },

  async generateImages(websiteId, articleId, payload) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/generate-images`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Visual image generation failed');
  },

  async generateMetadata(websiteId, articleId) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/generate-metadata`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to regenerate SEO metadata');
  },

  async validateArticle(websiteId, articleId, draftSnapshot = null) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/validate`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      ...(draftSnapshot ? { body: JSON.stringify({ draftSnapshot }) } : {})
    });
    return parseJsonResponse(res, 'Content quality validation failed');
  },

  async previewArticle(websiteId, articleId) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/preview`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to build article preview');
  },

  async downloadArticlePdf(websiteId, articleId, filename = 'article.pdf') {
    const headers = getAuthHeaders();
    delete headers['Content-Type'];

    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/pdf`, {
      method: 'GET',
      headers,
      credentials: 'include'
    });

    if (!res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      throw createApiError(data, 'Failed to download article PDF');
    }

    const blob = await res.blob();
    const objectUrl = window.URL.createObjectURL(blob);
    try {
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    } finally {
      window.URL.revokeObjectURL(objectUrl);
    }
  },

  async getWordPressPublishHistory(websiteId, articleId) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/wordpress-history`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load WordPress publishing history');
  },

  async publishToWordPress(websiteId, articleId, payload) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/publish/wordpress`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to publish article to WordPress');
  },

  async getCustomApiPublishHistory(websiteId, articleId) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/custom-api-history`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load Custom API publishing history');
  },

  async publishToCustomApi(websiteId, articleId, payload) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/publish/custom-api`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to publish article via Custom API');
  }
};
