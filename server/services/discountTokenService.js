import crypto from 'crypto';
import mongoose from 'mongoose';
import DiscountToken, {
  PAID_PLAN_KEYS,
  TOKEN_AUDIENCES,
  TOKEN_DURATION_TYPES,
  TOKEN_STATUSES
} from '../models/DiscountToken.js';
import DiscountTokenRedemption, { REDEMPTION_STATUSES } from '../models/DiscountTokenRedemption.js';
import DiscountTokenAuditLog, { TOKEN_AUDIT_ACTIONS } from '../models/DiscountTokenAuditLog.js';
import Subscription from '../models/Subscription.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import User from '../models/User.js';
import {
  PLAN_KEYS,
  BILLING_CYCLES,
  SUBSCRIPTION_STATUSES,
  GATEWAYS,
  SUBSCRIPTION_SOURCES,
  getPlan,
  getPlanPricePaise
} from '../config/plans.js';
import { subscriptionService } from './subscriptionService.js';
import { buildSafeSearchRegex, sanitizeStringFilter } from '../utils/querySanitizer.js';

const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const userRedemptionLocks = new Map();

function createTokenError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

async function withUserRedemptionLock(userId, fn) {
  const key = String(userId);
  const previous = userRedemptionLocks.get(key) || Promise.resolve();
  let releaseLock;
  const current = new Promise((resolve) => {
    releaseLock = resolve;
  });
  const chained = previous.then(() => current);
  userRedemptionLocks.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    releaseLock();
    if (userRedemptionLocks.get(key) === chained) {
      userRedemptionLocks.delete(key);
    }
  }
}

export function calculateDiscountPricing({
  plan,
  billingCycle = BILLING_CYCLES.MONTHLY,
  discountPercentage
}) {
  const normalizedPlan = typeof plan === 'string' ? plan.trim().toLowerCase() : '';
  const rawCycle =
    typeof billingCycle === 'string' && billingCycle.trim()
      ? billingCycle.trim().toLowerCase()
      : BILLING_CYCLES.MONTHLY;

  if (!Object.values(BILLING_CYCLES).includes(rawCycle)) {
    throw createTokenError(
      'Billing cycle must be either monthly or annual.',
      'INVALID_BILLING_CYCLE',
      400
    );
  }

  const pricing = getPlanPricePaise(normalizedPlan, rawCycle);
  if (!pricing || !Number.isInteger(pricing.amountPaise) || pricing.amountPaise <= 0) {
    throw createTokenError(
      'Unable to resolve plan pricing for the selected plan and billing cycle.',
      'INVALID_PLAN_PRICING',
      400
    );
  }

  const pct = Number(discountPercentage);
  if (!Number.isInteger(pct) || pct < 1 || pct > 100) {
    throw createTokenError('Invalid discount percentage.', 'INVALID_DISCOUNT_PERCENTAGE', 400);
  }

  const originalAmountPaise = pricing.amountPaise;
  const discountAmountPaise =
    pct === 100 ? originalAmountPaise : Math.round((originalAmountPaise * pct) / 100);
  const payableAmountPaise = originalAmountPaise - discountAmountPaise;

  if (pct < 100 && payableAmountPaise <= 0) {
    throw createTokenError(
      'Discounted payable amount must be greater than zero for Razorpay checkout.',
      'INVALID_PAYABLE_AMOUNT',
      400
    );
  }

  return {
    plan: normalizedPlan,
    billingCycle: rawCycle,
    discountPercentage: pct,
    originalAmountPaise,
    originalPriceInr: Number((originalAmountPaise / 100).toFixed(2)),
    discountAmountPaise,
    discountAmountInr: Number((discountAmountPaise / 100).toFixed(2)),
    payableAmountPaise,
    payableAmountInr: Number((payableAmountPaise / 100).toFixed(2)),
    recurringAmountPaise: originalAmountPaise,
    recurringAmountInr: Number((originalAmountPaise / 100).toFixed(2)),
    currency: pricing.currency || 'INR',
    isFullDiscount: pct === 100,
    requiresPayment: pct < 100
  };
}

export function generateSecureTokenCode(prefix = 'LNK') {
  const bytes = crypto.randomBytes(12);
  let raw = '';
  for (let i = 0; i < 12; i += 1) {
    raw += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  }
  return `${prefix}-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

async function syncTokenLifecycleStatus(tokenDoc, now = new Date()) {
  if (!tokenDoc) return tokenDoc;
  if (
    tokenDoc.status === TOKEN_STATUSES.ACTIVE &&
    tokenDoc.expiresAt &&
    new Date(tokenDoc.expiresAt) <= now
  ) {
    await DiscountToken.updateOne(
      { _id: tokenDoc._id, status: TOKEN_STATUSES.ACTIVE },
      { $set: { status: TOKEN_STATUSES.EXPIRED } }
    );
    tokenDoc.status = TOKEN_STATUSES.EXPIRED;
  } else if (
    tokenDoc.status === TOKEN_STATUSES.ACTIVE &&
    tokenDoc.maxRedemptions !== null &&
    tokenDoc.redeemedCount >= tokenDoc.maxRedemptions
  ) {
    await DiscountToken.updateOne(
      { _id: tokenDoc._id, status: TOKEN_STATUSES.ACTIVE },
      { $set: { status: TOKEN_STATUSES.EXHAUSTED } }
    );
    tokenDoc.status = TOKEN_STATUSES.EXHAUSTED;
  }
  return tokenDoc;
}

async function checkUserEligibilityForComplimentary(userId) {
  const subscription = await subscriptionService.getOrCreateUserSubscription(userId);
  const now = new Date();

  // Lazily expire overdue fixed complimentary access before evaluating eligibility
  await subscriptionService.expireComplimentaryIfDue(subscription, now);

  const hasPendingGatewayPayment = ['authenticated', 'pending'].includes(
    subscription.pendingCheckout?.status
  );
  if (hasPendingGatewayPayment) {
    throw createTokenError(
      'You currently have a Razorpay subscription payment awaiting confirmation. Please wait until confirmation finishes before redeeming a token.',
      'PAYMENT_PENDING_CONFIRMATION',
      409
    );
  }

  const hasActiveRazorpayPaid =
    (subscription.gateway === GATEWAYS.RAZORPAY ||
      subscription.subscriptionSource === SUBSCRIPTION_SOURCES.RAZORPAY) &&
    subscription.plan !== PLAN_KEYS.FREE &&
    subscription.status === SUBSCRIPTION_STATUSES.ACTIVE &&
    Boolean(subscription.currentPeriodEnd && new Date(subscription.currentPeriodEnd) > now);

  if (hasActiveRazorpayPaid) {
    throw createTokenError(
      'You already have an active Razorpay paid subscription. Existing paid subscriptions cannot be overwritten or altered by a discount token.',
      'EXISTING_PAID_SUBSCRIPTION',
      409
    );
  }

  const hasActiveComplimentary =
    subscription.subscriptionSource === SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN &&
    subscription.complimentary?.active === true &&
    subscription.status === SUBSCRIPTION_STATUSES.ACTIVE &&
    !subscription.complimentary?.revokedAt &&
    (subscription.complimentary?.durationType === 'permanent' ||
      (subscription.complimentary?.accessEndsAt &&
        new Date(subscription.complimentary.accessEndsAt) > now));

  if (hasActiveComplimentary) {
    throw createTokenError(
      'You already have an active complimentary subscription. Only one active complimentary entitlement is permitted at a time.',
      'EXISTING_COMPLIMENTARY_SUBSCRIPTION',
      409
    );
  }

  return subscription;
}

export class DiscountTokenService {
  /**
   * Admin: Create a new discount token with cryptographically secure random code
   * (or validated custom code), explicit audience, duration, and redemption limits.
   */
  async createToken({ adminUserId, payload = {} }) {
    if (!adminUserId) {
      throw createTokenError('Admin authentication required.', 'UNAUTHORIZED', 401);
    }

    const name = typeof payload.name === 'string' ? payload.name.trim().slice(0, 120) : '';

    // Token code (custom or auto-generated CSPRNG)
    let tokenCode;
    if (typeof payload.token === 'string' && payload.token.trim().length > 0) {
      tokenCode = payload.token.trim().toUpperCase();
      if (!/^[A-Z0-9_-]{4,48}$/.test(tokenCode)) {
        throw createTokenError(
          'Token code must be 4-48 characters using A-Z, 0-9, underscore, or hyphen.',
          'INVALID_TOKEN_FORMAT',
          400
        );
      }
    } else {
      tokenCode = generateSecureTokenCode();
    }

    // Discount percentage: strictly 1..100, default 100
    const discountRaw =
      payload.discountPercentage === undefined || payload.discountPercentage === null || payload.discountPercentage === ''
        ? 100
        : Number(payload.discountPercentage);
    if (!Number.isFinite(discountRaw) || !Number.isInteger(discountRaw) || discountRaw < 1 || discountRaw > 100) {
      throw createTokenError(
        'Discount percentage must be a whole number between 1 and 100.',
        'INVALID_DISCOUNT_PERCENTAGE',
        400
      );
    }

    // Applicable plans
    const rawPlans = Array.isArray(payload.applicablePlans) ? payload.applicablePlans : [];
    const normalizedPlans = [...new Set(rawPlans.map((p) => String(p).trim().toLowerCase()))];
    if (
      normalizedPlans.length === 0 ||
      normalizedPlans.some((p) => !PAID_PLAN_KEYS.includes(p))
    ) {
      throw createTokenError(
        'applicablePlans must contain one or more valid paid plans: starter, growth, agency.',
        'INVALID_APPLICABLE_PLANS',
        400
      );
    }

    // Audience & specific user resolution
    const audience =
      typeof payload.audience === 'string'
        ? payload.audience.trim().toLowerCase()
        : TOKEN_AUDIENCES.ALL_USERS;
    if (!Object.values(TOKEN_AUDIENCES).includes(audience)) {
      throw createTokenError(
        'Audience must be all_users or specific_users.',
        'INVALID_AUDIENCE',
        400
      );
    }

    let allowedUserIds = [];
    if (audience === TOKEN_AUDIENCES.SPECIFIC_USERS) {
      const candidateIds = Array.isArray(payload.allowedUserIds) ? payload.allowedUserIds : [];
      const candidateEmails = Array.isArray(payload.allowedUserEmails)
        ? payload.allowedUserEmails
        : [];

      const validObjectIds = [];
      for (const id of candidateIds) {
        if (!mongoose.Types.ObjectId.isValid(String(id))) {
          throw createTokenError(`Invalid user ID: ${id}`, 'INVALID_ALLOWED_USERS', 400);
        }
        validObjectIds.push(new mongoose.Types.ObjectId(String(id)));
      }

      const normalizedEmails = candidateEmails
        .map((e) => String(e).trim().toLowerCase())
        .filter(Boolean);

      const resolvedIdsSet = new Set();

      if (validObjectIds.length > 0) {
        const usersById = await User.find({ _id: { $in: validObjectIds } }, '_id').lean();
        if (usersById.length !== new Set(validObjectIds.map(String)).size) {
          throw createTokenError(
            'One or more specified user IDs do not exist.',
            'INVALID_ALLOWED_USERS',
            400
          );
        }
        usersById.forEach((u) => resolvedIdsSet.add(String(u._id)));
      }

      if (normalizedEmails.length > 0) {
        const usersByEmail = await User.find({ email: { $in: normalizedEmails } }, '_id email').lean();
        const foundEmails = new Set(usersByEmail.map((u) => u.email.toLowerCase()));
        const missingEmails = normalizedEmails.filter((e) => !foundEmails.has(e));
        if (missingEmails.length > 0) {
          throw createTokenError(
            `No account found for email(s): ${missingEmails.join(', ')}`,
            'INVALID_ALLOWED_USERS',
            400
          );
        }
        usersByEmail.forEach((u) => resolvedIdsSet.add(String(u._id)));
      }

      if (resolvedIdsSet.size === 0) {
        throw createTokenError(
          'At least one valid user must be selected when audience is specific_users.',
          'INVALID_ALLOWED_USERS',
          400
        );
      }

      allowedUserIds = Array.from(resolvedIdsSet).map((id) => new mongoose.Types.ObjectId(id));
    }

    // Duration
    const durationType =
      typeof payload.durationType === 'string'
        ? payload.durationType.trim().toLowerCase()
        : TOKEN_DURATION_TYPES.FIXED;
    if (!Object.values(TOKEN_DURATION_TYPES).includes(durationType)) {
      throw createTokenError(
        'durationType must be fixed or permanent.',
        'INVALID_DURATION_TYPE',
        400
      );
    }

    let durationDays = null;
    if (durationType === TOKEN_DURATION_TYPES.FIXED) {
      const parsedDays = Number(payload.durationDays);
      if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
        throw createTokenError(
          'durationDays must be a whole number between 1 and 3650 for fixed-duration tokens.',
          'INVALID_DURATION',
          400
        );
      }
      durationDays = parsedDays;
    }

    // Max redemptions: null for unlimited, or positive integer >= 1
    let maxRedemptions = 1;
    if (payload.maxRedemptions === null || payload.maxRedemptions === '' || payload.maxRedemptions === 'unlimited') {
      maxRedemptions = null;
    } else if (payload.maxRedemptions !== undefined) {
      const parsedMax = Number(payload.maxRedemptions);
      if (!Number.isInteger(parsedMax) || parsedMax < 1) {
        throw createTokenError(
          'maxRedemptions must be null (unlimited) or a positive integer >= 1.',
          'INVALID_MAX_REDEMPTIONS',
          400
        );
      }
      maxRedemptions = parsedMax;
    }

    // Optional expiration date
    let expiresAt = null;
    if (payload.expiresAt !== undefined && payload.expiresAt !== null && payload.expiresAt !== '') {
      const parsedDate = new Date(payload.expiresAt);
      if (Number.isNaN(parsedDate.getTime())) {
        throw createTokenError('Invalid expiration date format.', 'INVALID_EXPIRATION_DATE', 400);
      }
      if (parsedDate <= new Date()) {
        throw createTokenError(
          'Token expiration date must be in the future.',
          'INVALID_EXPIRATION_DATE',
          400
        );
      }
      expiresAt = parsedDate;
    }

    const initialStatus =
      payload.status === TOKEN_STATUSES.DISABLED ? TOKEN_STATUSES.DISABLED : TOKEN_STATUSES.ACTIVE;
    const allowMultiplePerUser = Boolean(payload.allowMultiplePerUser);

    let createdToken;
    try {
      createdToken = await DiscountToken.create({
        name,
        token: tokenCode,
        discountPercentage: discountRaw,
        applicablePlans: normalizedPlans,
        audience,
        allowedUserIds,
        durationType,
        durationDays,
        maxRedemptions,
        allowMultiplePerUser,
        redeemedCount: 0,
        expiresAt,
        status: initialStatus,
        createdBy: adminUserId,
        disabledAt: initialStatus === TOKEN_STATUSES.DISABLED ? new Date() : null,
        disabledBy: initialStatus === TOKEN_STATUSES.DISABLED ? adminUserId : null
      });
    } catch (err) {
      if (err.code === 11000) {
        throw createTokenError(
          `Discount token "${tokenCode}" already exists.`,
          'DUPLICATE_TOKEN',
          409
        );
      }
      throw err;
    }

    await DiscountTokenAuditLog.create({
      action: TOKEN_AUDIT_ACTIONS.TOKEN_CREATED,
      tokenId: createdToken._id,
      tokenCode: createdToken.token,
      actorUserId: adminUserId,
      actorRole: 'admin',
      metadata: {
        discountPercentage: createdToken.discountPercentage,
        applicablePlans: createdToken.applicablePlans,
        audience: createdToken.audience,
        durationType: createdToken.durationType,
        durationDays: createdToken.durationDays,
        maxRedemptions: createdToken.maxRedemptions,
        status: createdToken.status
      }
    });

    return createdToken;
  }

  /**
   * Admin: List tokens with filtering and pagination.
   */
  async listTokens({
    page = 1,
    limit = 20,
    status,
    plan,
    audience,
    durationType,
    search
  } = {}) {
    const now = new Date();
    // Auto-sync any active tokens past expiresAt cleanly
    await DiscountToken.updateMany(
      { status: TOKEN_STATUSES.ACTIVE, expiresAt: { $ne: null, $lte: now } },
      { $set: { status: TOKEN_STATUSES.EXPIRED } }
    );

    const filter = {};
    const cleanStatus = sanitizeStringFilter(status);
    if (cleanStatus && Object.values(TOKEN_STATUSES).includes(cleanStatus)) {
      filter.status = cleanStatus;
    }
    const cleanPlan = sanitizeStringFilter(plan);
    if (cleanPlan && PAID_PLAN_KEYS.includes(cleanPlan.toLowerCase())) {
      filter.applicablePlans = cleanPlan.toLowerCase();
    }
    const cleanAudience = sanitizeStringFilter(audience);
    if (cleanAudience && Object.values(TOKEN_AUDIENCES).includes(cleanAudience)) {
      filter.audience = cleanAudience;
    }
    const cleanDurationType = sanitizeStringFilter(durationType);
    if (cleanDurationType && Object.values(TOKEN_DURATION_TYPES).includes(cleanDurationType)) {
      filter.durationType = cleanDurationType;
    }
    const searchRegex = buildSafeSearchRegex(search);
    if (searchRegex) {
      filter.$or = [
        { token: searchRegex },
        { name: searchRegex }
      ];
    }

    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(Math.max(1, Number(limit) || 20), 100);
    const skip = (safePage - 1) * safeLimit;

    const [tokens, total] = await Promise.all([
      DiscountToken.find(filter)
        .populate('createdBy', 'name email')
        .populate('allowedUserIds', 'name email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      DiscountToken.countDocuments(filter)
    ]);

    return {
      tokens,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.max(1, Math.ceil(total / safeLimit))
      }
    };
  }

  /**
   * Admin: Search existing platform users (id, name, email, role) for specific_users audience selection.
   */
  async searchUsersForTargeting(query = '') {
    const filter = {};
    const regex = buildSafeSearchRegex(query);
    if (regex) {
      filter.$or = [{ email: regex }, { name: regex }];
    }
    const users = await User.find(filter, '_id name email role')
      .sort({ createdAt: -1 })
      .limit(25)
      .lean();
    return users.map((u) => ({
      id: String(u._id),
      name: u.name,
      email: u.email,
      role: u.role || 'user'
    }));
  }

  /**
   * Admin: Fetch full token details, redemption records, and audit trail.
   */
  async getTokenDetails(tokenId) {
    if (!mongoose.Types.ObjectId.isValid(String(tokenId))) {
      throw createTokenError('Invalid discount token ID.', 'INVALID_TOKEN_ID', 400);
    }

    const tokenDoc = await DiscountToken.findById(tokenId)
      .populate('createdBy', 'name email')
      .populate('allowedUserIds', 'name email');
    if (!tokenDoc) {
      throw createTokenError('Discount token not found.', 'TOKEN_NOT_FOUND', 404);
    }

    await syncTokenLifecycleStatus(tokenDoc);

    const [redemptions, auditLogs] = await Promise.all([
      DiscountTokenRedemption.find({ tokenId: tokenDoc._id })
        .populate('userId', 'name email role')
        .populate('revokedBy', 'name email')
        .sort({ redeemedAt: -1 })
        .lean(),
      DiscountTokenAuditLog.find({ tokenId: tokenDoc._id })
        .populate('actorUserId', 'name email')
        .populate('targetUserId', 'name email')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean()
    ]);

    return {
      token: tokenDoc,
      redemptions,
      auditLogs
    };
  }

  /**
   * Admin: Enable or disable a discount token without altering already-issued subscriptions.
   */
  async updateTokenStatus({ adminUserId, tokenId, status }) {
    if (!mongoose.Types.ObjectId.isValid(String(tokenId))) {
      throw createTokenError('Invalid discount token ID.', 'INVALID_TOKEN_ID', 400);
    }
    if (![TOKEN_STATUSES.ACTIVE, TOKEN_STATUSES.DISABLED].includes(status)) {
      throw createTokenError('Status must be active or disabled.', 'INVALID_STATUS', 400);
    }

    const tokenDoc = await DiscountToken.findById(tokenId);
    if (!tokenDoc) {
      throw createTokenError('Discount token not found.', 'TOKEN_NOT_FOUND', 404);
    }

    const now = new Date();
    await syncTokenLifecycleStatus(tokenDoc, now);

    if (status === TOKEN_STATUSES.ACTIVE) {
      if (
        tokenDoc.status === TOKEN_STATUSES.EXPIRED ||
        (tokenDoc.expiresAt && new Date(tokenDoc.expiresAt) <= now)
      ) {
        throw createTokenError(
          'Cannot enable an expired discount token.',
          'TOKEN_EXPIRED',
          400
        );
      }
      if (
        tokenDoc.status === TOKEN_STATUSES.EXHAUSTED ||
        (tokenDoc.maxRedemptions !== null && tokenDoc.redeemedCount >= tokenDoc.maxRedemptions)
      ) {
        throw createTokenError(
          'Cannot enable an exhausted discount token that has reached its redemption limit.',
          'TOKEN_EXHAUSTED',
          400
        );
      }
    }

    if (tokenDoc.status === status) {
      return tokenDoc;
    }

    tokenDoc.status = status;
    if (status === TOKEN_STATUSES.DISABLED) {
      tokenDoc.disabledAt = now;
      tokenDoc.disabledBy = adminUserId;
    } else {
      tokenDoc.disabledAt = null;
      tokenDoc.disabledBy = null;
    }
    await tokenDoc.save();

    await DiscountTokenAuditLog.create({
      action:
        status === TOKEN_STATUSES.DISABLED
          ? TOKEN_AUDIT_ACTIONS.TOKEN_DISABLED
          : TOKEN_AUDIT_ACTIONS.TOKEN_ENABLED,
      tokenId: tokenDoc._id,
      tokenCode: tokenDoc.token,
      actorUserId: adminUserId,
      actorRole: 'admin'
    });

    return tokenDoc;
  }

  /**
   * Admin: Revoke an active complimentary entitlement for a user, recalculating their effective
   * subscription safely back to Free without touching any valid Razorpay subscription or deleting data.
   */
  async revokeComplimentaryAccess({ adminUserId, tokenId, redemptionId, userId, reason = '' }) {
    if (!mongoose.Types.ObjectId.isValid(String(tokenId))) {
      throw createTokenError('Invalid discount token ID.', 'INVALID_TOKEN_ID', 400);
    }

    const query = { tokenId, status: REDEMPTION_STATUSES.ACTIVE };
    if (redemptionId) {
      if (!mongoose.Types.ObjectId.isValid(String(redemptionId))) {
        throw createTokenError('Invalid redemption ID.', 'INVALID_REDEMPTION_ID', 400);
      }
      query._id = redemptionId;
    } else if (userId) {
      if (!mongoose.Types.ObjectId.isValid(String(userId))) {
        throw createTokenError('Invalid user ID.', 'INVALID_USER_ID', 400);
      }
      query.userId = userId;
    } else {
      throw createTokenError(
        'Either redemptionId or userId is required to revoke complimentary access.',
        'MISSING_REVOCATION_TARGET',
        400
      );
    }

    const redemption = await DiscountTokenRedemption.findOne(query).sort({ redeemedAt: -1 });
    if (!redemption) {
      throw createTokenError(
        'No active complimentary entitlement found matching this token and user.',
        'ACTIVE_REDEMPTION_NOT_FOUND',
        404
      );
    }

    const targetUserId = redemption.userId;
    const cleanedReason =
      typeof reason === 'string' && reason.trim()
        ? reason.trim().slice(0, 500)
        : 'Revoked by administrator';

    return withUserRedemptionLock(targetUserId, async () => {
      const now = new Date();
      const updatedRedemption = await DiscountTokenRedemption.findOneAndUpdate(
        { _id: redemption._id, status: REDEMPTION_STATUSES.ACTIVE },
        {
          $set: {
            status: REDEMPTION_STATUSES.REVOKED,
            revokedAt: now,
            revokedBy: adminUserId,
            revocationReason: cleanedReason
          }
        },
        { returnDocument: 'after' }
      );

      if (!updatedRedemption) {
        throw createTokenError(
          'Complimentary entitlement is no longer active.',
          'REDEMPTION_NOT_ACTIVE',
          409
        );
      }

      const subscription = await Subscription.findOne({ userId: targetUserId });
      let preservedPaidSubscription = false;

      if (subscription) {
        const isCurrentlyUsingThisComplimentary =
          subscription.subscriptionSource === SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN &&
          String(subscription.complimentary?.redemptionId) === String(updatedRedemption._id);

        if (isCurrentlyUsingThisComplimentary) {
          await Subscription.updateOne(
            {
              _id: subscription._id,
              subscriptionSource: SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN,
              'complimentary.redemptionId': updatedRedemption._id
            },
            {
              $set: {
                plan: PLAN_KEYS.FREE,
                status: SUBSCRIPTION_STATUSES.ACTIVE,
                billingCycle: BILLING_CYCLES.MONTHLY,
                subscriptionSource: SUBSCRIPTION_SOURCES.FREE,
                gateway: GATEWAYS.NONE,
                cancelAtPeriodEnd: false,
                currentPeriodStart: now,
                currentPeriodEnd: new Date(now.getTime() + 30 * 86400_000),
                'complimentary.active': false,
                'complimentary.revokedAt': now,
                'complimentary.revokedBy': adminUserId,
                'complimentary.revocationReason': cleanedReason
              }
            }
          );
        } else if (
          subscription.gateway === GATEWAYS.RAZORPAY &&
          subscription.status === SUBSCRIPTION_STATUSES.ACTIVE &&
          subscription.plan !== PLAN_KEYS.FREE
        ) {
          preservedPaidSubscription = true;
        }
      }

      await DiscountTokenAuditLog.create({
        action: TOKEN_AUDIT_ACTIONS.ENTITLEMENT_REVOKED,
        tokenId: updatedRedemption.tokenId,
        tokenCode: updatedRedemption.tokenCode,
        redemptionId: updatedRedemption._id,
        actorUserId: adminUserId,
        actorRole: 'admin',
        targetUserId,
        plan: updatedRedemption.plan,
        reason: cleanedReason,
        metadata: { preservedPaidSubscription }
      });

      return {
        redemption: updatedRedemption,
        preservedPaidSubscription
      };
    });
  }

  /**
   * User: Validate a discount token (both 100% complimentary and 1%–99% partial)
   * purely server-side without modifying redemption counters.
   */
  async validateToken({ userId, tokenCode, plan, billingCycle = BILLING_CYCLES.MONTHLY }) {
    if (!userId) {
      throw createTokenError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const normalizedToken = typeof tokenCode === 'string' ? tokenCode.trim().toUpperCase() : '';
    if (!normalizedToken) {
      throw createTokenError('Discount token code is required.', 'TOKEN_REQUIRED', 400);
    }

    const normalizedPlan = typeof plan === 'string' && plan.trim() ? plan.trim().toLowerCase() : null;
    if (normalizedPlan && !PAID_PLAN_KEYS.includes(normalizedPlan)) {
      throw createTokenError(
        'Selected plan must be one of: starter, growth, agency.',
        'INVALID_PLAN',
        400
      );
    }

    const tokenDoc = await DiscountToken.findOne({ token: normalizedToken });
    if (!tokenDoc) {
      throw createTokenError('Invalid discount token code.', 'TOKEN_NOT_FOUND', 404);
    }

    const now = new Date();
    await syncTokenLifecycleStatus(tokenDoc, now);

    if (tokenDoc.status === TOKEN_STATUSES.DISABLED) {
      throw createTokenError('This discount token has been disabled.', 'TOKEN_DISABLED', 400);
    }
    if (tokenDoc.status === TOKEN_STATUSES.EXPIRED) {
      throw createTokenError('This discount token has expired.', 'TOKEN_EXPIRED', 400);
    }
    if (tokenDoc.status === TOKEN_STATUSES.EXHAUSTED) {
      throw createTokenError(
        'This discount token has reached its maximum redemption limit.',
        'TOKEN_EXHAUSTED',
        400
      );
    }

    if (tokenDoc.audience === TOKEN_AUDIENCES.SPECIFIC_USERS) {
      const allowed = tokenDoc.allowedUserIds.some((id) => String(id) === String(userId));
      if (!allowed) {
        throw createTokenError(
          'You are not authorized to redeem this private discount token.',
          'TOKEN_NOT_AUTHORIZED_FOR_USER',
          403
        );
      }
    }

    if (normalizedPlan && !tokenDoc.applicablePlans.includes(normalizedPlan)) {
      throw createTokenError(
        `This token is not valid for the ${normalizedPlan} plan.`,
        'PLAN_NOT_SUPPORTED_BY_TOKEN',
        400
      );
    }

    const subscription = await checkUserEligibilityForComplimentary(userId);

    if (!tokenDoc.allowMultiplePerUser) {
      const ownCreatedPendingRedemptionId =
        subscription?.pendingCheckout?.status === 'created' &&
        subscription?.pendingCheckout?.redemptionId
          ? String(subscription.pendingCheckout.redemptionId)
          : null;

      const priorQuery = {
        tokenId: tokenDoc._id,
        userId,
        status: {
          $in: [
            REDEMPTION_STATUSES.PENDING_PAYMENT,
            REDEMPTION_STATUSES.ACTIVE,
            REDEMPTION_STATUSES.EXPIRED,
            REDEMPTION_STATUSES.REVOKED
          ]
        }
      };
      if (ownCreatedPendingRedemptionId) {
        priorQuery._id = { $ne: ownCreatedPendingRedemptionId };
      }

      const priorRedemption = await DiscountTokenRedemption.exists(priorQuery);
      if (priorRedemption) {
        throw createTokenError(
          'You have already redeemed this discount token.',
          'TOKEN_ALREADY_REDEEMED',
          409
        );
      }
    }

    const previewPlanKey = normalizedPlan || tokenDoc.applicablePlans[0];
    const previewPlanConfig = getPlan(previewPlanKey);
    const pricing = calculateDiscountPricing({
      plan: previewPlanKey,
      billingCycle: billingCycle || BILLING_CYCLES.MONTHLY,
      discountPercentage: tokenDoc.discountPercentage
    });

    const accessStartsAt = pricing.isFullDiscount ? now : null;
    const accessEndsAt =
      pricing.isFullDiscount && tokenDoc.durationType !== TOKEN_DURATION_TYPES.PERMANENT
        ? new Date(now.getTime() + tokenDoc.durationDays * 86400_000)
        : null;

    return {
      valid: true,
      tokenId: String(tokenDoc._id),
      token: tokenDoc.token,
      label: tokenDoc.name || null,
      discountPercentage: pricing.discountPercentage,
      isFullDiscount: pricing.isFullDiscount,
      requiresPayment: pricing.requiresPayment,
      discountScope: pricing.isFullDiscount ? 'complimentary_access' : 'first_billing_period',
      applicablePlans: tokenDoc.applicablePlans,
      selectedPlan: previewPlanKey,
      selectedPlanName: previewPlanConfig?.name || previewPlanKey,
      billingCycle: pricing.billingCycle,
      audience: tokenDoc.audience,
      durationType: tokenDoc.durationType,
      durationDays: tokenDoc.durationDays,
      accessStartsAt,
      accessEndsAt,
      originalAmountPaise: pricing.originalAmountPaise,
      originalPriceInr: pricing.originalPriceInr,
      discountAmountPaise: pricing.discountAmountPaise,
      discountAmountInr: pricing.discountAmountInr,
      payableAmountPaise: pricing.payableAmountPaise,
      payableAmountInr: pricing.payableAmountInr,
      recurringAmountPaise: pricing.recurringAmountPaise,
      recurringAmountInr: pricing.recurringAmountInr,
      currency: pricing.currency,
      maxRedemptions: tokenDoc.maxRedemptions,
      redeemedCount: tokenDoc.redeemedCount
    };
  }

  /**
   * Reserve a 1%–99% partial discount token slot for Razorpay checkout (`pending_payment`).
   * Never grants access directly and releases cleanly if checkout creation or payment fails.
   */
  async reserveTokenForRazorpayCheckout({
    userId,
    tokenCode,
    plan,
    billingCycle = BILLING_CYCLES.MONTHLY
  }) {
    if (!userId) {
      throw createTokenError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const targetPlan = typeof plan === 'string' ? plan.trim().toLowerCase() : '';
    if (!PAID_PLAN_KEYS.includes(targetPlan)) {
      throw createTokenError(
        'A valid paid plan (starter, growth, or agency) is required.',
        'INVALID_PLAN',
        400
      );
    }

    return withUserRedemptionLock(userId, async () => {
      const validation = await this.validateToken({
        userId,
        tokenCode,
        plan: targetPlan,
        billingCycle
      });

      if (validation.discountPercentage === 100 || !validation.requiresPayment) {
        throw createTokenError(
          'This 100% complimentary token activates your plan directly without Razorpay payment.',
          'FULL_DISCOUNT_NO_PAYMENT_REQUIRED',
          400
        );
      }

      if (!Number.isInteger(validation.payableAmountPaise) || validation.payableAmountPaise <= 0) {
        throw createTokenError(
          'Discounted payable amount must be positive for Razorpay checkout.',
          'INVALID_PAYABLE_AMOUNT',
          400
        );
      }

      const now = new Date();
      const reservedToken = await DiscountToken.findOneAndUpdate(
        {
          _id: validation.tokenId,
          status: TOKEN_STATUSES.ACTIVE,
          discountPercentage: { $lt: 100, $gte: 1 },
          applicablePlans: targetPlan,
          $and: [
            { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
            {
              $or: [
                { maxRedemptions: null },
                { $expr: { $lt: ['$redeemedCount', '$maxRedemptions'] } }
              ]
            }
          ]
        },
        [
          {
            $set: {
              redeemedCount: { $add: ['$redeemedCount', 1] },
              status: {
                $cond: [
                  {
                    $and: [
                      { $ne: ['$maxRedemptions', null] },
                      { $gte: [{ $add: ['$redeemedCount', 1] }, '$maxRedemptions'] }
                    ]
                  },
                  TOKEN_STATUSES.EXHAUSTED,
                  TOKEN_STATUSES.ACTIVE
                ]
              }
            }
          }
        ],
        { returnDocument: 'after', updatePipeline: true }
      );

      if (!reservedToken) {
        throw createTokenError(
          'Discount token is no longer available or reached its redemption limit.',
          'TOKEN_EXHAUSTED',
          409
        );
      }

      let createdRedemption = null;
      try {
        try {
          createdRedemption = await DiscountTokenRedemption.create({
            tokenId: reservedToken._id,
            tokenCode: reservedToken.token,
            userId,
            plan: targetPlan,
            discountPercentage: reservedToken.discountPercentage,
            billingCycle: validation.billingCycle,
            originalAmountPaise: validation.originalAmountPaise,
            discountAmountPaise: validation.discountAmountPaise,
            payableAmountPaise: validation.payableAmountPaise,
            durationType: reservedToken.durationType,
            durationDays: reservedToken.durationDays,
            singleUsePerUser: !reservedToken.allowMultiplePerUser,
            redeemedAt: now,
            accessStartsAt: null,
            accessEndsAt: null,
            status: REDEMPTION_STATUSES.PENDING_PAYMENT
          });
        } catch (err) {
          if (err.code === 11000) {
            throw createTokenError(
              'You already have an active or pending redemption for this discount token.',
              'TOKEN_ALREADY_REDEEMED',
              409
            );
          }
          throw err;
        }

        await DiscountTokenAuditLog.create({
          action: TOKEN_AUDIT_ACTIONS.TOKEN_RESERVED,
          tokenId: reservedToken._id,
          tokenCode: reservedToken.token,
          redemptionId: createdRedemption._id,
          actorUserId: userId,
          actorRole: 'user',
          targetUserId: userId,
          plan: targetPlan,
          metadata: {
            billingCycle: validation.billingCycle,
            discountPercentage: validation.discountPercentage,
            originalAmountPaise: validation.originalAmountPaise,
            discountAmountPaise: validation.discountAmountPaise,
            payableAmountPaise: validation.payableAmountPaise
          }
        });

        return {
          tokenId: String(reservedToken._id),
          tokenCode: reservedToken.token,
          discountPercentage: validation.discountPercentage,
          billingCycle: validation.billingCycle,
          originalAmountPaise: validation.originalAmountPaise,
          originalPriceInr: validation.originalPriceInr,
          discountAmountPaise: validation.discountAmountPaise,
          discountAmountInr: validation.discountAmountInr,
          payableAmountPaise: validation.payableAmountPaise,
          payableAmountInr: validation.payableAmountInr,
          recurringAmountPaise: validation.recurringAmountPaise,
          recurringAmountInr: validation.recurringAmountInr,
          currency: validation.currency,
          redemptionId: String(createdRedemption._id),
          redemption: createdRedemption
        };
      } catch (err) {
        await DiscountToken.findOneAndUpdate(
          { _id: reservedToken._id, redeemedCount: { $gt: 0 } },
          [
            {
              $set: {
                redeemedCount: { $subtract: ['$redeemedCount', 1] },
                status: {
                  $cond: [
                    { $eq: ['$status', TOKEN_STATUSES.EXHAUSTED] },
                    TOKEN_STATUSES.ACTIVE,
                    '$status'
                  ]
                }
              }
            }
          ],
          { updatePipeline: true }
        ).catch(() => {});

        if (createdRedemption) {
          await DiscountTokenRedemption.updateOne(
            { _id: createdRedemption._id },
            {
              $set: {
                status: REDEMPTION_STATUSES.RELEASED,
                releasedAt: new Date(),
                releaseReason: err.message
              }
            }
          ).catch(() => {});
        }

        throw err;
      }
    });
  }

  /**
   * Link created Razorpay subscription ID onto an active pending_payment reservation.
   */
  async attachRazorpaySubscriptionToReservation({ redemptionId, razorpaySubscriptionId }) {
    if (!redemptionId || !razorpaySubscriptionId) return null;
    return DiscountTokenRedemption.findOneAndUpdate(
      { _id: redemptionId, status: REDEMPTION_STATUSES.PENDING_PAYMENT },
      { $set: { razorpaySubscriptionId } },
      { returnDocument: 'after' }
    );
  }

  /**
   * Idempotently finalize a pending_payment partial-discount token reservation once Razorpay
   * payment is verified & captured. Safe against concurrent verify + webhook retries.
   */
  async finalizeTokenRedemptionPayment({
    redemptionId,
    subscriptionId = null,
    paymentTransactionId = null,
    razorpaySubscriptionId = null,
    periodStart = new Date(),
    periodEnd = null
  }) {
    if (!redemptionId) return null;

    const updated = await DiscountTokenRedemption.findOneAndUpdate(
      { _id: redemptionId, status: REDEMPTION_STATUSES.PENDING_PAYMENT },
      {
        $set: {
          status: REDEMPTION_STATUSES.ACTIVE,
          subscriptionId,
          paymentTransactionId,
          ...(razorpaySubscriptionId ? { razorpaySubscriptionId } : {}),
          redeemedAt: periodStart || new Date(),
          accessStartsAt: periodStart || new Date(),
          accessEndsAt: periodEnd || null
        }
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return DiscountTokenRedemption.findById(redemptionId);
    }

    await DiscountTokenAuditLog.create({
      action: TOKEN_AUDIT_ACTIONS.TOKEN_REDEEMED,
      tokenId: updated.tokenId,
      tokenCode: updated.tokenCode,
      redemptionId: updated._id,
      actorUserId: updated.userId,
      actorRole: 'system',
      targetUserId: updated.userId,
      plan: updated.plan,
      metadata: {
        billingCycle: updated.billingCycle,
        discountPercentage: updated.discountPercentage,
        originalAmountPaise: updated.originalAmountPaise,
        discountAmountPaise: updated.discountAmountPaise,
        payableAmountPaise: updated.payableAmountPaise,
        razorpaySubscriptionId: updated.razorpaySubscriptionId,
        discountScope: 'first_billing_period'
      }
    }).catch(() => {});

    return updated;
  }

  /**
   * Idempotently release a pending_payment token reservation and restore 1 slot on DiscountToken.
   */
  async releasePendingTokenReservation({
    redemptionId,
    reason = 'checkout_abandoned_or_failed',
    actorRole = 'user',
    actorUserId = null
  }) {
    if (!redemptionId) return { released: false };

    const released = await DiscountTokenRedemption.findOneAndUpdate(
      { _id: redemptionId, status: REDEMPTION_STATUSES.PENDING_PAYMENT },
      {
        $set: {
          status: REDEMPTION_STATUSES.RELEASED,
          releasedAt: new Date(),
          releaseReason: reason
        }
      },
      { returnDocument: 'after' }
    );

    if (!released) {
      return { released: false };
    }

    await DiscountToken.findOneAndUpdate(
      { _id: released.tokenId, redeemedCount: { $gt: 0 } },
      [
        {
          $set: {
            redeemedCount: { $subtract: ['$redeemedCount', 1] },
            status: {
              $cond: [
                { $eq: ['$status', TOKEN_STATUSES.EXHAUSTED] },
                TOKEN_STATUSES.ACTIVE,
                '$status'
              ]
            }
          }
        }
      ],
      { updatePipeline: true }
    );

    await DiscountTokenAuditLog.create({
      action: TOKEN_AUDIT_ACTIONS.TOKEN_RESERVATION_RELEASED,
      tokenId: released.tokenId,
      tokenCode: released.tokenCode,
      redemptionId: released._id,
      actorUserId: actorUserId || released.userId,
      actorRole,
      targetUserId: released.userId,
      plan: released.plan,
      reason
    }).catch(() => {});

    return { released: true, redemption: released };
  }

  /**
   * User: Atomically redeem a valid 100% discount token and activate the complimentary subscription
   * without Razorpay checkout. Rolls back slot consumption cleanly if activation fails.
   */
  async redeemToken({ userId, tokenCode, plan }) {
    if (!userId) {
      throw createTokenError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const targetPlan = typeof plan === 'string' ? plan.trim().toLowerCase() : '';
    if (!PAID_PLAN_KEYS.includes(targetPlan)) {
      throw createTokenError(
        'A valid paid plan (starter, growth, or agency) is required to redeem a token.',
        'INVALID_PLAN',
        400
      );
    }

    return withUserRedemptionLock(userId, async () => {
      // 1) Validate token + plan + audience + prior redemption + user eligibility inside user lock
      const validation = await this.validateToken({
        userId,
        tokenCode,
        plan: targetPlan
      });

      if (validation.discountPercentage !== 100) {
        throw createTokenError(
          `This token provides a ${validation.discountPercentage}% discount and must be redeemed through Razorpay Checkout (₹${validation.payableAmountInr} payable).`,
          'PARTIAL_DISCOUNT_REQUIRES_CHECKOUT',
          400
        );
      }

      const now = new Date();
      const tokenId = validation.tokenId;

      // 2) Atomically consume 1 redemption slot on DiscountToken via conditional pipeline update
      const reservedToken = await DiscountToken.findOneAndUpdate(
        {
          _id: tokenId,
          status: TOKEN_STATUSES.ACTIVE,
          discountPercentage: 100,
          applicablePlans: targetPlan,
          $and: [
            { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
            {
              $or: [
                { maxRedemptions: null },
                { $expr: { $lt: ['$redeemedCount', '$maxRedemptions'] } }
              ]
            }
          ]
        },
        [
          {
            $set: {
              redeemedCount: { $add: ['$redeemedCount', 1] },
              status: {
                $cond: [
                  {
                    $and: [
                      { $ne: ['$maxRedemptions', null] },
                      { $gte: [{ $add: ['$redeemedCount', 1] }, '$maxRedemptions'] }
                    ]
                  },
                  TOKEN_STATUSES.EXHAUSTED,
                  TOKEN_STATUSES.ACTIVE
                ]
              }
            }
          }
        ],
        { returnDocument: 'after', updatePipeline: true }
      );

      if (!reservedToken) {
        throw createTokenError(
          'Discount token is no longer available or reached its redemption limit.',
          'TOKEN_EXHAUSTED',
          409
        );
      }

      let createdRedemption = null;

      try {
        const accessStartsAt = now;
        const accessEndsAt =
          reservedToken.durationType === TOKEN_DURATION_TYPES.PERMANENT
            ? null
            : new Date(now.getTime() + reservedToken.durationDays * 86400_000);

        const pricing = getPlanPricePaise(targetPlan, BILLING_CYCLES.MONTHLY);
        const originalAmountInr = pricing?.amountInr ?? 0;

        // 3) Record redemption (partial unique index prevents cross-process same-user duplicates when singleUsePerUser=true)
        try {
          createdRedemption = await DiscountTokenRedemption.create({
            tokenId: reservedToken._id,
            tokenCode: reservedToken.token,
            userId,
            plan: targetPlan,
            discountPercentage: reservedToken.discountPercentage,
            durationType: reservedToken.durationType,
            durationDays: reservedToken.durationDays,
            singleUsePerUser: !reservedToken.allowMultiplePerUser,
            redeemedAt: now,
            accessStartsAt,
            accessEndsAt,
            status: REDEMPTION_STATUSES.ACTIVE
          });
        } catch (err) {
          if (err.code === 11000) {
            throw createTokenError(
              'You have already redeemed this discount token.',
              'TOKEN_ALREADY_REDEEMED',
              409
            );
          }
          throw err;
        }

        // 4) Guarded atomic Subscription activation — NEVER overwrites an active Razorpay subscription
        const subscriptionDoc = await subscriptionService.getOrCreateUserSubscription(userId);
        if (
          subscriptionDoc.pendingCheckout?.status === 'created' &&
          subscriptionDoc.pendingCheckout?.redemptionId
        ) {
          await this.releasePendingTokenReservation({
            redemptionId: subscriptionDoc.pendingCheckout.redemptionId,
            reason: 'superseded_by_complimentary_token',
            actorRole: 'user',
            actorUserId: userId
          });
        }

        const updatedSub = await Subscription.findOneAndUpdate(
          {
            _id: subscriptionDoc._id,
            $or: [
              { plan: PLAN_KEYS.FREE },
              { gateway: { $ne: GATEWAYS.RAZORPAY } },
              { status: { $ne: SUBSCRIPTION_STATUSES.ACTIVE } },
              { currentPeriodEnd: { $lte: now } }
            ]
          },
          {
            $set: {
              plan: targetPlan,
              status: SUBSCRIPTION_STATUSES.ACTIVE,
              billingCycle: BILLING_CYCLES.MONTHLY,
              currentPeriodStart: accessStartsAt,
              currentPeriodEnd: accessEndsAt,
              cancelAtPeriodEnd: false,
              gateway: GATEWAYS.COMPLIMENTARY_TOKEN,
              subscriptionSource: SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN,
              gatewaySubscriptionId: null,
              razorpayPlanId: null,
              paymentStatus: 'none',
              billingWarning: null,
              pendingCheckout: {
                plan: null,
                billingCycle: null,
                razorpaySubscriptionId: null,
                razorpayPlanId: null,
                expectedAmountPaise: null,
                originalAmountPaise: null,
                discountAmountPaise: 0,
                discountPercentage: 0,
                discountTokenId: null,
                discountTokenCode: null,
                redemptionId: null,
                isDiscountedFirstPeriod: false,
                firstCycleStartAt: null,
                firstCycleEndAt: null,
                currency: 'INR',
                status: 'none',
                razorpayPaymentId: null,
                createdAt: null,
                updatedAt: null
              },
              complimentary: {
                active: true,
                redemptionId: createdRedemption._id,
                tokenId: reservedToken._id,
                tokenCode: reservedToken.token,
                discountPercentage: 100,
                durationType: reservedToken.durationType,
                durationDays: reservedToken.durationDays,
                accessStartsAt,
                accessEndsAt,
                revokedAt: null,
                revokedBy: null,
                revocationReason: null
              }
            }
          },
          { returnDocument: 'after' }
        );

        if (!updatedSub) {
          throw createTokenError(
            'Cannot activate complimentary access over an active Razorpay paid subscription.',
            'EXISTING_PAID_SUBSCRIPTION',
            409
          );
        }

        // 5) Create clean ₹0 complimentary billing/audit ledger entry (NO fake Razorpay IDs!)
        const tx = await PaymentTransaction.create({
          userId,
          subscriptionId: updatedSub._id,
          internalPlan: targetPlan,
          billingCycle: BILLING_CYCLES.MONTHLY,
          subscriptionSource: SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN,
          paymentMethod: 'complimentary',
          gateway: GATEWAYS.COMPLIMENTARY_TOKEN,
          razorpaySubscriptionId: null,
          razorpayPlanId: null,
          razorpayPaymentId: null,
          razorpayInvoiceId: null,
          amountPaise: 0,
          amountInr: 0,
          originalAmountInr,
          discountAmountPaise: pricing?.amountPaise ?? 0,
          discountAmountInr: originalAmountInr,
          discountPercentage: 100,
          discountTokenId: reservedToken._id,
          discountTokenCode: reservedToken.token,
          redemptionId: createdRedemption._id,
          durationType: reservedToken.durationType,
          durationDays: reservedToken.durationDays,
          currency: 'INR',
          status: 'complimentary_activated',
          verified: true,
          checkoutSignatureVerified: false,
          verificationSource: 'complimentary_token',
          eventTimestamp: now,
          paidAt: accessStartsAt
        });

        createdRedemption.subscriptionId = updatedSub._id;
        createdRedemption.paymentTransactionId = tx._id;
        await createdRedemption.save();

        await DiscountTokenAuditLog.create({
          action: TOKEN_AUDIT_ACTIONS.TOKEN_REDEEMED,
          tokenId: reservedToken._id,
          tokenCode: reservedToken.token,
          redemptionId: createdRedemption._id,
          actorUserId: userId,
          actorRole: 'user',
          targetUserId: userId,
          plan: targetPlan,
          metadata: {
            discountPercentage: 100,
            durationType: reservedToken.durationType,
            durationDays: reservedToken.durationDays,
            accessStartsAt,
            accessEndsAt,
            payableAmountInr: 0
          }
        });

        return {
          redeemed: true,
          plan: targetPlan,
          planName: getPlan(targetPlan).name,
          subscriptionSource: SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN,
          discountPercentage: 100,
          payableAmountInr: 0,
          originalAmountInr,
          durationType: reservedToken.durationType,
          durationDays: reservedToken.durationDays,
          accessStartsAt,
          accessEndsAt,
          redemption: createdRedemption
        };
      } catch (err) {
        // Compensating rollback so failed activation NEVER permanently consumes a redemption slot
        await DiscountToken.findOneAndUpdate(
          { _id: reservedToken._id, redeemedCount: { $gt: 0 } },
        [
          {
            $set: {
              redeemedCount: { $subtract: ['$redeemedCount', 1] },
              status: {
                $cond: [
                  { $eq: ['$status', TOKEN_STATUSES.EXHAUSTED] },
                  TOKEN_STATUSES.ACTIVE,
                  '$status'
                ]
              }
            }
          }
        ],
        { updatePipeline: true }
      ).catch(() => {});

        if (createdRedemption) {
          await DiscountTokenRedemption.updateOne(
            { _id: createdRedemption._id },
            { $set: { status: REDEMPTION_STATUSES.ROLLED_BACK } }
          ).catch(() => {});
        }

        await DiscountTokenAuditLog.create({
          action: TOKEN_AUDIT_ACTIONS.TOKEN_REDEMPTION_ROLLED_BACK,
          tokenId: reservedToken._id,
          tokenCode: reservedToken.token,
          redemptionId: createdRedemption?._id || null,
          actorUserId: userId,
          actorRole: 'user',
          targetUserId: userId,
          plan: targetPlan,
          reason: err.message
        }).catch(() => {});

        throw err;
      }
    });
  }

  /**
   * User: Retrieve authenticated user's own complimentary redemption history cleanly.
   */
  async getUserRedemptions(userId) {
    if (!userId) {
      throw createTokenError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    // Lazily ensure overdue fixed subscription reflects accurate expired status
    const sub = await subscriptionService.getOrCreateUserSubscription(userId);
    await subscriptionService.expireComplimentaryIfDue(sub);

    const records = await DiscountTokenRedemption.find({
      userId,
      status: {
        $nin: [
          REDEMPTION_STATUSES.ROLLED_BACK,
          REDEMPTION_STATUSES.RELEASED,
          REDEMPTION_STATUSES.PENDING_PAYMENT
        ]
      }
    })
      .sort({ redeemedAt: -1 })
      .limit(50)
      .lean();

    return records.map((r) => ({
      id: String(r._id),
      tokenCode: r.tokenCode,
      plan: r.plan,
      planName: getPlan(r.plan)?.name || r.plan,
      discountPercentage: r.discountPercentage,
      billingCycle: r.billingCycle || null,
      originalAmountPaise: r.originalAmountPaise ?? null,
      discountAmountPaise: r.discountAmountPaise ?? null,
      payableAmountPaise: r.payableAmountPaise ?? null,
      durationType: r.durationType,
      durationDays: r.durationDays,
      redeemedAt: r.redeemedAt,
      accessStartsAt: r.accessStartsAt,
      accessEndsAt: r.accessEndsAt,
      status: r.status,
      revokedAt: r.revokedAt || null,
      revocationReason: r.revocationReason || null,
      expiredAt: r.expiredAt || null
    }));
  }
}

export const discountTokenService = new DiscountTokenService();
export default discountTokenService;
