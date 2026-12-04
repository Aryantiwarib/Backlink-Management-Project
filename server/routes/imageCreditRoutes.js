import express from 'express';
import {
  listPackages,
  getImageCreditBalance,
  createImageCreditCheckout,
  verifyImageCreditPurchase,
  reconcileImageCreditPurchase,
  getImageCreditPurchaseHistory
} from '../controllers/imageCreditController.js';

const router = express.Router();

router.get('/packages', listPackages);
router.get('/balance', getImageCreditBalance);
router.post('/checkout', createImageCreditCheckout);
router.post('/verify', verifyImageCreditPurchase);
router.post('/reconcile', reconcileImageCreditPurchase);
router.get('/purchase-history', getImageCreditPurchaseHistory);

export default router;
