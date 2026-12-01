import express from 'express';
import {
  validateDiscountToken,
  redeemDiscountToken,
  getMyTokenRedemptions
} from '../controllers/discountTokenController.js';
import { discountTokenLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();

/**
 * Authenticated User Discount Token Routes
 */
router.post('/validate', discountTokenLimiter, validateDiscountToken);
router.post('/redeem', discountTokenLimiter, redeemDiscountToken);
router.get('/my-redemptions', getMyTokenRedemptions);

export default router;
