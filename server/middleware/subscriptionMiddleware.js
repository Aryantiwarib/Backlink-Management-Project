import { subscriptionService } from '../services/subscriptionService.js';
import { usageService } from '../services/usageService.js';

/**
 * Middleware to resolve and attach user's active subscription and plan to req.
 */
export const ensureSubscription = async (req, res, next) => {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized. Authentication required to resolve subscription.'
      });
    }

    const { plan, subscription } = await subscriptionService.getUserPlan(userId);
    req.subscription = subscription;
    req.plan = plan;

    next();
  } catch (err) {
    next(err);
  }
};

/**
 * Middleware factory to check usage quota before executing an action.
 * Does NOT reserve the quota automatically (controllers execute atomic reserveUsage when ready).
 * Returns structured 403 QUOTA_EXCEEDED response when limit reached.
 *
 * @param {string} metric - Quota metric key
 * @param {number|Function} [amount=1] - Fixed number or function (req) => number
 */
export const checkQuota = (metric, amount = 1) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?._id || req.user?.id;
      if (!userId) {
        return res.status(401).json({
          success: false,
          message: 'Unauthorized. Authentication required to check quota.'
        });
      }

      const requestedAmount = typeof amount === 'function' ? amount(req) : amount;
      const result = await usageService.checkQuota(userId, metric, requestedAmount);

      if (!result.allowed) {
        return res.status(403).json({
          success: false,
          error: result.code || 'QUOTA_EXCEEDED',
          code: result.code || 'QUOTA_EXCEEDED',
          metric: result.metric,
          plan: result.plan,
          limit: result.limit,
          used: result.used,
          requested: result.requested,
          remaining: result.remaining,
          message: result.message
        });
      }

      req.quota = result;
      next();
    } catch (err) {
      next(err);
    }
  };
};

/**
 * Middleware factory to check plan feature permission flags (e.g. exportCsv, exportPdf, advancedAnalytics).
 *
 * @param {string} featureKey - Name of feature flag in plan configuration
 */
export const checkFeature = (featureKey) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?._id || req.user?.id;
      if (!userId) {
        return res.status(401).json({
          success: false,
          message: 'Unauthorized. Authentication required to check features.'
        });
      }

      const { plan } = await subscriptionService.getUserPlan(userId);
      const isFeatureEnabled = Boolean(plan.features && plan.features[featureKey]);

      if (!isFeatureEnabled) {
        return res.status(403).json({
          success: false,
          error: 'FEATURE_NOT_AVAILABLE',
          code: 'FEATURE_NOT_AVAILABLE',
          feature: featureKey,
          plan: plan.id,
          message: `Feature '${featureKey}' is not included in your ${plan.name} plan.`
        });
      }

      next();
    } catch (err) {
      next(err);
    }
  };
};
