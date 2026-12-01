import { discountTokenService } from '../services/discountTokenService.js';
import { usageService } from '../services/usageService.js';
import { getRazorpayConfigStatus } from '../config/razorpay.js';

function handleTokenControllerError(err, res, next) {
  if (err && err.status && err.status < 500) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'DISCOUNT_TOKEN_ERROR',
      message: err.message
    });
  }
  return next(err);
}

// ======================= ADMIN CONTROLLERS =======================

export async function createDiscountToken(req, res, next) {
  try {
    const adminUserId = req.user?._id || req.user?.id;
    const tokenDoc = await discountTokenService.createToken({
      adminUserId,
      payload: req.body || {}
    });

    return res.status(201).json({
      success: true,
      data: tokenDoc
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

export async function listDiscountTokens(req, res, next) {
  try {
    const { page, limit, status, plan, audience, durationType, search } = req.query || {};
    const result = await discountTokenService.listTokens({
      page,
      limit,
      status,
      plan,
      audience,
      durationType,
      search
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

export async function searchTargetUsers(req, res, next) {
  try {
    const users = await discountTokenService.searchUsersForTargeting(req.query?.q || '');
    return res.status(200).json({
      success: true,
      users
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

export async function getDiscountTokenDetails(req, res, next) {
  try {
    const details = await discountTokenService.getTokenDetails(req.params.id);
    return res.status(200).json({
      success: true,
      data: details
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

export async function updateDiscountTokenStatus(req, res, next) {
  try {
    const adminUserId = req.user?._id || req.user?.id;
    const updated = await discountTokenService.updateTokenStatus({
      adminUserId,
      tokenId: req.params.id,
      status: req.body?.status
    });

    return res.status(200).json({
      success: true,
      data: updated
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

export async function revokeComplimentaryEntitlement(req, res, next) {
  try {
    const adminUserId = req.user?._id || req.user?.id;
    const { redemptionId, userId, reason } = req.body || {};

    const result = await discountTokenService.revokeComplimentaryAccess({
      adminUserId,
      tokenId: req.params.id,
      redemptionId,
      userId,
      reason
    });

    return res.status(200).json({
      success: true,
      data: result,
      message: 'Complimentary access revoked successfully.'
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

// ======================= USER CONTROLLERS =======================

export async function validateDiscountToken(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    const { token, tokenCode, plan, planId, billingCycle } = req.body || {};

    const preview = await discountTokenService.validateToken({
      userId,
      tokenCode: token ?? tokenCode,
      plan: plan ?? planId,
      billingCycle
    });

    return res.status(200).json({
      success: true,
      data: preview
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

export async function redeemDiscountToken(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    const { token, tokenCode, plan, planId } = req.body || {};

    const result = await discountTokenService.redeemToken({
      userId,
      tokenCode: token ?? tokenCode,
      plan: plan ?? planId
    });

    const summary = await usageService.getUsageSummary(userId);

    return res.status(200).json({
      success: true,
      data: {
        ...result,
        subscriptionSummary: {
          ...summary,
          paymentGateway: getRazorpayConfigStatus()
        }
      }
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}

export async function getMyTokenRedemptions(req, res, next) {
  try {
    const userId = req.user?._id || req.user?.id;
    const redemptions = await discountTokenService.getUserRedemptions(userId);

    return res.status(200).json({
      success: true,
      redemptions
    });
  } catch (err) {
    return handleTokenControllerError(err, res, next);
  }
}
