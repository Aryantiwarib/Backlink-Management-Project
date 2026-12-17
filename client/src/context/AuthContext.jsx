import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { authService } from '../api/authService';
import { setAuthToken, setCsrfToken } from '../config/api';
import { queryClient } from '../config/queryClient';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Check current session on mount and after actions
  const checkAuth = useCallback(async () => {
    try {
      setLoading(true);
      const res = await authService.getMe();
      if (res && res.data) {
        setUser(res.data);
      } else {
        setUser(null);
      }
    } catch (err) {
      // 401 means not authenticated; perfectly normal when not logged in
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let oauthCode = null;
    if (typeof window !== 'undefined' && window.location.search) {
      const searchParams = new URLSearchParams(window.location.search);
      oauthCode = searchParams.get('code');

      if (searchParams.has('oauth') || oauthCode) {
        const cleanUrl = window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);
      }
    }

    if (oauthCode) {
      (async () => {
        setError(null);
        try {
          setLoading(true);
          // Fetch/sync session CSRF token before executing authenticated POST exchange
          await authService.getCsrfToken().catch(() => null);
          const res = await authService.exchangeGoogleCode(oauthCode);
          if (res && res.data && (res.data._id || res.data.id || res.data.email)) {
            if (res.data.token) {
              setAuthToken(res.data.token);
            }
            setUser(res.data);
          } else {
            setAuthToken(null);
            setUser(null);
            setError('Google authentication could not be completed. Please try signing in again.');
          }
        } catch (err) {
          setAuthToken(null);
          setUser(null);
          setError(
            err?.data?.message ||
              err?.message ||
              'Google sign-in session could not be verified. Please try again.'
          );
        } finally {
          setLoading(false);
        }
      })();
    } else {
      checkAuth();
    }
  }, [checkAuth]);

  // Login handler
  const login = async (email, password) => {
    setError(null);
    try {
      const res = await authService.login({ email, password });
      if (res && res.data) {
        if (res.data.token) {
          setAuthToken(res.data.token);
        }
        setUser(res.data);
        return { success: true, user: res.data };
      }
      return { success: false, message: 'Invalid response from server' };
    } catch (err) {
      const message = err.data?.message || err.message || 'Login failed. Please check your credentials.';
      setError(message);
      return { success: false, message };
    }
  };

  // Signup handler
  const signup = async (userData) => {
    setError(null);
    try {
      const res = await authService.signup(userData);
      if (res && res.data) {
        if (res.data.token) {
          setAuthToken(res.data.token);
        }
        setUser(res.data);
        return { success: true, user: res.data };
      }
      return { success: false, message: 'Account creation failed' };
    } catch (err) {
      const message = err.data?.message || err.message || 'Signup failed. Please try again.';
      setError(message);
      return { success: false, message };
    }
  };

  // Logout handler
  const logout = async () => {
    try {
      await authService.logout();
    } catch (err) {
      console.warn('Logout API error:', err);
    } finally {
      setAuthToken(null);
      setCsrfToken(null);
      setUser(null);
      queryClient.clear(); // Purge all cached user queries and data immediately
    }
  };

  // Set local password handler for authenticated Google-only accounts
  const setPassword = async (payload) => {
    setError(null);
    try {
      const res = await authService.setPassword(payload);
      if (res && res.data) {
        if (res.data.token) {
          setAuthToken(res.data.token);
        }
        setUser(res.data);
        return { success: true, user: res.data, message: res.message };
      }
      return { success: false, message: 'Failed to update password' };
    } catch (err) {
      const message = err.data?.message || err.message || 'Failed to set password.';
      setError(message);
      return { success: false, message };
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated: !!user,
        error,
        setError,
        login,
        signup,
        logout,
        setPassword,
        checkAuth
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
