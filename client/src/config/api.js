/**
 * Centralized API & Backend Configuration
 *
 * Resolves endpoints from Vite environment variables (.env):
 * - VITE_BACKEND_URL (default: 'http://localhost:5002')
 * - VITE_API_URL     (default: 'http://localhost:5002/api' in dev, or '/api')
 */

export const BACKEND_URL =
  import.meta.env.VITE_BACKEND_URL ||
  (typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ? 'http://localhost:5002'
    : '');

export const API_BASE =
  import.meta.env.VITE_API_URL ||
  (BACKEND_URL ? `${BACKEND_URL}/api` : '/api');

export const GOOGLE_AUTH_URL = `${API_BASE}/auth/google`;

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
  getAuthToken,
  setAuthToken,
  getAuthHeaders
};
