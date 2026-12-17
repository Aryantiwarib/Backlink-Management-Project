import express from 'express';
import {
  getStatus,
  getGoogleAuthUrl,
  handleGoogleCallback,
  disconnectAccount,
  listProperties,
  selectProperty,
  disconnectProperty,
  getSearchAnalytics
} from '../controllers/searchConsoleController.js';
import { ensureAuthenticated } from '../middleware/authMiddleware.js';
import { createEndpointRateLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();

const gscAnalyticsLimiter = createEndpointRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 90,
  code: 'GSC_RATE_LIMIT_EXCEEDED',
  message: 'Too many Search Console requests. Please wait a moment before refreshing.'
});

// Public OAuth callback (state-bound and single-use verified inside controller)
router.get('/connect/google/callback', handleGoogleCallback);

// Protected Search Console endpoints
router.get('/status', ensureAuthenticated, getStatus);
router.get('/connect/google', ensureAuthenticated, getGoogleAuthUrl);
router.post('/disconnect', ensureAuthenticated, disconnectAccount);

router.get('/:websiteId/properties', ensureAuthenticated, gscAnalyticsLimiter, listProperties);
router.put('/:websiteId/property', ensureAuthenticated, selectProperty);
router.delete('/:websiteId/property', ensureAuthenticated, disconnectProperty);
router.get('/:websiteId/analytics', ensureAuthenticated, gscAnalyticsLimiter, getSearchAnalytics);

export default router;
