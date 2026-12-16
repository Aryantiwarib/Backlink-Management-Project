// Authentication API Service
import { API_BASE, getAuthHeaders, setCsrfToken } from '../config/api';

async function authFetch(endpoint, options = {}) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    credentials: 'include', // Ensure session cookies are sent and received
    headers: getAuthHeaders(options.headers)
  });

  const data = await response.json().catch(() => ({}));

  if (data && data.csrfToken) {
    setCsrfToken(data.csrfToken);
  }

  if (!response.ok) {
    const error = new Error(data.message || `Request failed with status ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

export const authService = {
  // Sign up new user
  async signup(userData) {
    return authFetch('/auth/signup', {
      method: 'POST',
      body: JSON.stringify(userData)
    });
  },

  // Log in user
  async login(credentials) {
    return authFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials)
    });
  },

  // Log out user
  async logout() {
    return authFetch('/auth/logout', {
      method: 'POST'
    });
  },

  // Get current logged-in user
  async getMe() {
    return authFetch('/auth/me');
  },

  // Check authentication status
  async checkStatus() {
    return authFetch('/auth/status');
  },

  // Fetch session-bound CSRF token
  async getCsrfToken() {
    return authFetch('/auth/csrf-token');
  },

  // Set or update local password for currently authenticated account
  async setPassword(payload) {
    return authFetch('/auth/set-password', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },

  // Exchange one-time Google OAuth callback code for authenticated Bearer token
  async exchangeGoogleCode(code) {
    return authFetch('/auth/google/exchange', {
      method: 'POST',
      body: JSON.stringify({ code })
    });
  }
};
