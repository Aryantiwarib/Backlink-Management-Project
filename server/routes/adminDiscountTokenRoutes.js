import express from 'express';
import {
  createDiscountToken,
  listDiscountTokens,
  searchTargetUsers,
  getDiscountTokenDetails,
  updateDiscountTokenStatus,
  revokeComplimentaryEntitlement
} from '../controllers/discountTokenController.js';

const router = express.Router();

/**
 * Admin Discount Token Management Routes (mounted behind ensureAuthenticated + ensureAdmin)
 */
router.post('/', createDiscountToken);
router.get('/', listDiscountTokens);
router.get('/users', searchTargetUsers);
router.get('/:id', getDiscountTokenDetails);
router.patch('/:id/status', updateDiscountTokenStatus);
router.post('/:id/revoke-access', revokeComplimentaryEntitlement);

export default router;
