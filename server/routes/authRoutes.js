import express from 'express';
import {
  signup,
  login,
  logout,
  logoutAll,
  getMe,
  getStatus,
  getCsrfToken,
  setPassword,
  initiateGoogleAuth,
  handleGoogleCallback,
  exchangeGoogleCode
} from '../controllers/authController.js';
import { ensureAuthenticated } from '../middleware/authMiddleware.js';
import { authLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();

// Local Email/Password Routes (Rate Limited)
router.post('/signup', authLimiter, signup);
router.post('/login', authLimiter, login);
router.post('/logout', logout);
router.post('/logout-all', ensureAuthenticated, logoutAll);
router.post('/set-password', authLimiter, ensureAuthenticated, setPassword);

// Session, CSRF & Profile Inspection
router.get('/csrf-token', getCsrfToken);
router.get('/me', ensureAuthenticated, getMe);
router.get('/status', getStatus);

// Google OAuth 2.0 Routes
router.get('/google', initiateGoogleAuth);
router.get('/google/callback', handleGoogleCallback);
router.post('/google/exchange', authLimiter, ensureAuthenticated, exchangeGoogleCode);

export default router;
