/**
 * Centralized API & Backend Configuration
 *
 * Resolves endpoints from Vite environment variables (.env):
 * - VITE_BACKEND_URL (dev default: 'http://localhost:5002', prod same-origin: '')
 * - VITE_API_URL     (dev default: 'http://localhost:5002/api', prod same-origin: '/api')
 */

function trimTrailingSlashes(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\/+$/, '');
}

function isLocalHost(hostname) {
  const clean = String(hostname || '').trim().toLowerCase();
  return clean === 'localhost' || clean === '127.0.0.1' || clean === '[::1]';
}

function normalizeOrigin(urlOrOrigin) {
  try {
    return new URL(urlOrOrigin).origin;
  } catch {
    return '';
  }
}

/**
 * Resolve API endpoints cleanly for both local Vite dev and Vercel same-origin proxy production.
 * In production, cross-origin or direct Render URLs are ignored so requests always stay same-origin (/api).
 */
export function resolveApiConfig({
  env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {},
  hostname = typeof window !== 'undefined' ? window.location.hostname : '',
  origin = typeof window !== 'undefined' ? window.location.origin : ''
} = {}) {
  const local = isLocalHost(hostname);
  const isProd = Boolean(env?.PROD) || env?.MODE === 'production' || (Boolean(hostname) && !local);

  const rawBackend = trimTrailingSlashes(env?.VITE_BACKEND_URL);
  const rawApi = trimTrailingSlashes(env?.VITE_API_URL);

  if (isProd) {
    let apiBase = '/api';

    if (rawApi.startsWith('/')) {
      apiBase = rawApi || '/api';
    } else if (rawApi && origin) {
      const apiOrigin = normalizeOrigin(rawApi);
      if (apiOrigin && apiOrigin === origin) {
        const parsed = new URL(rawApi);
        const path = trimTrailingSlashes(parsed.pathname);
        apiBase = path || '/api';
      }
    }

    return {
      BACKEND_URL: '',
      API_BASE: apiBase,
      GOOGLE_AUTH_URL: `${apiBase}/auth/google`
    };
  }

  const backendUrl = rawBackend || (local ? 'http://localhost:5002' : '');
  const apiBase = rawApi || (backendUrl ? `${backendUrl}/api` : '/api');

  return {
    BACKEND_URL: backendUrl,
    API_BASE: apiBase,
    GOOGLE_AUTH_URL: `${apiBase}/auth/google`
  };
}

const resolvedConfig = resolveApiConfig();

export const BACKEND_URL = resolvedConfig.BACKEND_URL;
export const API_BASE = resolvedConfig.API_BASE;
export const GOOGLE_AUTH_URL = resolvedConfig.GOOGLE_AUTH_URL;

/**
 * Retrieves the stored JWT/Bearer auth token from localStorage.
 */
export function getAuthToken() {
  if (typeof window !== 'undefined') {
    return localStorage.getItem('linkora_auth_token');
  }
  return null;
}

/**
 * Saves or clears the auth token in localStorage.
 */
export function setAuthToken(token) {
  if (typeof window !== 'undefined') {
    if (token) {
      localStorage.setItem('linkora_auth_token', token);
    } else {
      localStorage.removeItem('linkora_auth_token');
    }
  }
}

/**
 * Returns common request headers including Authorization: Bearer <token>
 * if a token is present, along with Content-Type: application/json.
 */
const CSRF_STORAGE_KEY = 'linkora_csrf_token';
const CSRF_COOKIE_NAME = 'linkora_csrf';
let csrfTokenMemory = null;

function readCookie(name) {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const prefix = `${name}=`;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

export function setCsrfToken(token) {
  csrfTokenMemory = token || null;
  if (typeof sessionStorage !== 'undefined') {
    try {
      if (token) {
        sessionStorage.setItem(CSRF_STORAGE_KEY, token);
      } else {
        sessionStorage.removeItem(CSRF_STORAGE_KEY);
      }
    } catch {
      // Ignore storage access failures in restricted environments
    }
  }
}

export function getCsrfToken() {
  if (csrfTokenMemory) return csrfTokenMemory;
  if (typeof sessionStorage !== 'undefined') {
    try {
      const stored = sessionStorage.getItem(CSRF_STORAGE_KEY);
      if (stored) {
        csrfTokenMemory = stored;
        return stored;
      }
    } catch {
      // Ignore storage access failures
    }
  }
  return readCookie(CSRF_COOKIE_NAME);
}

export function getAuthHeaders(customHeaders = {}) {
  const token = getAuthToken();
  const csrfToken = getCsrfToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    ...customHeaders
  };
}

export default {
  BACKEND_URL,
  API_BASE,
  GOOGLE_AUTH_URL,
  resolveApiConfig,
  getAuthToken,
  setAuthToken,
  getAuthHeaders
};
