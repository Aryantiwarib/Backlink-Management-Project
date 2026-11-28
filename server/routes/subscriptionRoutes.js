import express from 'express';
import {
  getSubscriptionDetails,
  getAvailablePlans
} from '../controllers/subscriptionController.js';

const router = express.Router();

/**
 * GET /api/subscription
 * Get authenticated user's subscription and usage breakdown
 */
router.get('/', getSubscriptionDetails);

/**
 * GET /api/subscription/plans
 * Get all available plan definitions
 */
router.get('/plans', getAvailablePlans);

export default router;
