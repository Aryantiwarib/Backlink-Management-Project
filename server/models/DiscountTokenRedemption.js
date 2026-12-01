import mongoose from 'mongoose';
import { PAID_PLAN_KEYS, TOKEN_DURATION_TYPES } from './DiscountToken.js';

export const REDEMPTION_STATUSES = Object.freeze({
  PENDING_PAYMENT: 'pending_payment',
  ACTIVE: 'active',
  EXPIRED: 'expired',
  REVOKED: 'revoked',
  ROLLED_BACK: 'rolled_back',
  RELEASED: 'released'
});

const discountTokenRedemptionSchema = new mongoose.Schema(
  {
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
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    plan: {
      type: String,
      enum: PAID_PLAN_KEYS,
      required: true,
      lowercase: true,
      trim: true
    },
    discountPercentage: {
      type: Number,
      required: true,
      min: 1,
      max: 100
    },
    billingCycle: {
      type: String,
      enum: ['monthly', 'annual', null],
      default: null,
      lowercase: true,
      trim: true
    },
    originalAmountPaise: {
      type: Number,
      default: null,
      min: 0
    },
    discountAmountPaise: {
      type: Number,
      default: null,
      min: 0
    },
    payableAmountPaise: {
      type: Number,
      default: null,
      min: 0
    },
    razorpaySubscriptionId: {
      type: String,
      default: null,
      trim: true,
      index: true
    },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subscription',
      default: null,
      index: true
    },
    paymentTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PaymentTransaction',
      default: null
    },
    durationType: {
      type: String,
      enum: Object.values(TOKEN_DURATION_TYPES),
      required: true
    },
    durationDays: {
      type: Number,
      default: null,
      min: 1
    },
    singleUsePerUser: {
      type: Boolean,
      default: true
    },
    redeemedAt: {
      type: Date,
      default: Date.now,
      required: true
    },
    accessStartsAt: {
      type: Date,
      default: null
    },
    accessEndsAt: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: Object.values(REDEMPTION_STATUSES),
      default: REDEMPTION_STATUSES.ACTIVE,
      required: true,
      index: true
    },
    revokedAt: {
      type: Date,
      default: null
    },
    revokedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    revocationReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500
    },
    expiredAt: {
      type: Date,
      default: null
    },
    releasedAt: {
      type: Date,
      default: null
    },
    releaseReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500
    }
  },
  {
    timestamps: true
  }
);

discountTokenRedemptionSchema.index({ userId: 1, redeemedAt: -1 });
discountTokenRedemptionSchema.index({ tokenId: 1, redeemedAt: -1 });
discountTokenRedemptionSchema.index({ status: 1, accessEndsAt: 1 });
discountTokenRedemptionSchema.index(
  { tokenId: 1, userId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      singleUsePerUser: true,
      status: {
        $in: [
          REDEMPTION_STATUSES.PENDING_PAYMENT,
          REDEMPTION_STATUSES.ACTIVE,
          REDEMPTION_STATUSES.EXPIRED,
          REDEMPTION_STATUSES.REVOKED
        ]
      }
    }
  }
);

const DiscountTokenRedemption = mongoose.model(
  'DiscountTokenRedemption',
  discountTokenRedemptionSchema
);

export default DiscountTokenRedemption;
