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

function triggerBlobDownload(blob, filename) {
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
}

async function downloadBinaryEndpoint(url, defaultFilename, fallbackMessage) {
  const headers = getAuthHeaders();
  delete headers['Content-Type'];

  const res = await fetch(url, {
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
    throw createApiError(data, res.status, data?.message || fallbackMessage);
  }

  const blob = await res.blob();
  triggerBlobDownload(blob, defaultFilename);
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
    return downloadBinaryEndpoint(
      `${API_BASE}/articles/${websiteId}/${articleId}/pdf`,
      filename,
      'Failed to download article PDF'
    );
  },

  async exportArticle(websiteId, articleId, format, filename) {
    const cleanFormat = String(format || 'pdf').trim().toLowerCase();
    const ext = cleanFormat === 'markdown' ? 'md' : cleanFormat;
    return downloadBinaryEndpoint(
      `${API_BASE}/articles/${websiteId}/${articleId}/export?format=${encodeURIComponent(cleanFormat)}`,
      filename || `article.${ext}`,
      `Failed to export article as ${cleanFormat.toUpperCase()}`
    );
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
  },

  async listWebsiteSchedules(websiteId, filters = {}) {
    const params = new URLSearchParams();
    if (typeof filters === 'string' && filters) {
      params.set('status', filters);
    } else if (filters && typeof filters === 'object') {
      if (filters.status && filters.status !== 'all') params.set('status', filters.status);
      if (filters.platform && filters.platform !== 'all') params.set('platform', filters.platform);
      if (filters.startDate) params.set('startDate', filters.startDate);
      if (filters.endDate) params.set('endDate', filters.endDate);
      if (filters.includeCancelled !== undefined) {
        params.set('includeCancelled', String(Boolean(filters.includeCancelled)));
      }
      if (filters.limit) params.set('limit', String(filters.limit));
    }
    const qs = params.toString();
    const res = await fetch(`${API_BASE}/articles/${websiteId}/schedules${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load scheduled publications');
  },

  async getArticleSchedules(websiteId, articleId) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/schedules`, {
      method: 'GET',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    return parseJsonResponse(res, 'Failed to load article schedule details');
  },

  async scheduleArticle(websiteId, articleId, payload) {
    const res = await fetch(`${API_BASE}/articles/${websiteId}/${articleId}/schedule`, {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    return parseJsonResponse(res, 'Failed to schedule article publication');
  },

  async updateSchedule(websiteId, articleId, scheduleId, payload) {
    const res = await fetch(
      `${API_BASE}/articles/${websiteId}/${articleId}/schedules/${scheduleId}`,
      {
        method: 'PATCH',
        headers: getAuthHeaders(),
        credentials: 'include',
        body: JSON.stringify(payload)
      }
    );
    return parseJsonResponse(res, 'Failed to update scheduled publication');
  },

  async cancelSchedule(websiteId, articleId, scheduleId) {
    const res = await fetch(
      `${API_BASE}/articles/${websiteId}/${articleId}/schedules/${scheduleId}/cancel`,
      {
        method: 'POST',
        headers: getAuthHeaders(),
        credentials: 'include'
      }
    );
    return parseJsonResponse(res, 'Failed to cancel scheduled publication');
  },

  async retrySchedule(websiteId, articleId, scheduleId) {
    const res = await fetch(
      `${API_BASE}/articles/${websiteId}/${articleId}/schedules/${scheduleId}/retry`,
      {
        method: 'POST',
        headers: getAuthHeaders(),
        credentials: 'include'
      }
    );
    return parseJsonResponse(res, 'Failed to retry scheduled publication');
  }
};
