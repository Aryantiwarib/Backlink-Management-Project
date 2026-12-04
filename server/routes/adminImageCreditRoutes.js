import express from 'express';
import {
  adminListImageCreditPurchases,
  adminReconcileImageCreditPurchase,
  adminAdjustImageCredits
} from '../controllers/imageCreditController.js';

const router = express.Router();

/**
 * Admin Image Credit Operations Routes (mounted behind ensureAuthenticated + ensureAdmin)
 */
router.get('/purchases', adminListImageCreditPurchases);
router.post('/purchases/:purchaseId/reconcile', adminReconcileImageCreditPurchase);
router.post('/adjust', adminAdjustImageCredits);

export default router;
