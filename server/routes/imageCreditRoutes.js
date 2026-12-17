import express from 'express';
import {
  listPackages,
  getImageCreditBalance,
  createImageCreditCheckout,
  verifyImageCreditPurchase,
  reconcileImageCreditPurchase,
  getImageCreditPurchaseHistory
} from '../controllers/imageCreditController.js';
import { paymentActionLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();

router.get('/packages', listPackages);
router.get('/balance', getImageCreditBalance);
router.post('/checkout', paymentActionLimiter, createImageCreditCheckout);
router.post('/verify', paymentActionLimiter, verifyImageCreditPurchase);
router.post('/reconcile', paymentActionLimiter, reconcileImageCreditPurchase);
router.get('/purchase-history', getImageCreditPurchaseHistory);

export default router;
