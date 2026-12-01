import mongoose from 'mongoose';

export const TOKEN_AUDIT_ACTIONS = Object.freeze({
  TOKEN_CREATED: 'token_created',
  TOKEN_ENABLED: 'token_enabled',
  TOKEN_DISABLED: 'token_disabled',
  TOKEN_RESERVED: 'token_reserved',
  TOKEN_RESERVATION_RELEASED: 'token_reservation_released',
  TOKEN_REDEEMED: 'token_redeemed',
  TOKEN_REDEMPTION_ROLLED_BACK: 'token_redemption_rolled_back',
  ENTITLEMENT_REVOKED: 'entitlement_revoked',
  ENTITLEMENT_EXPIRED: 'entitlement_expired'
});

const discountTokenAuditLogSchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: Object.values(TOKEN_AUDIT_ACTIONS),
      required: true,
      index: true
    },
    tokenId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DiscountToken',
      required: true,
      index: true
    },
    tokenCode: {
      type: String,
      required: true,
      uppercase: true,
      trim: true
    },
    redemptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DiscountTokenRedemption',
      default: null
    },
    actorUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    actorRole: {
      type: String,
      enum: ['admin', 'user', 'system'],
      default: 'system'
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    plan: {
      type: String,
      default: null,
      lowercase: true,
      trim: true
    },
    reason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
  },
  {
    timestamps: true
  }
);

discountTokenAuditLogSchema.index({ tokenId: 1, createdAt: -1 });
discountTokenAuditLogSchema.index({ targetUserId: 1, createdAt: -1 });

const DiscountTokenAuditLog = mongoose.model(
  'DiscountTokenAuditLog',
  discountTokenAuditLogSchema
);

export default DiscountTokenAuditLog;
