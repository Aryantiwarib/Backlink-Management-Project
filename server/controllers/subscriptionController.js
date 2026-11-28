import { usageService } from '../services/usageService.js';
import { PLANS } from '../config/plans.js';

/**
 * GET /api/subscription
 * Retrieve authenticated user's active subscription, billing window, feature access, and usage metrics.
 */
export async function getSubscriptionDetails(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required.'
      });
    }

    const summary = await usageService.getUsageSummary(userId);

    return res.status(200).json({
      success: true,
      data: summary
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/subscription/plans
 * Publicly accessible list of all subscription tiers and configurations.
 */
export async function getAvailablePlans(req, res, next) {
  try {
    return res.status(200).json({
      success: true,
      plans: Object.values(PLANS)
    });
  } catch (err) {
    next(err);
  }
}
