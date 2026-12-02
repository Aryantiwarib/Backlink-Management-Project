import mongoose from 'mongoose';
import {
  PLAN_KEYS,
  SUBSCRIPTION_STATUSES,
  BILLING_CYCLES,
  GATEWAYS,
  SUBSCRIPTION_SOURCES
} from '../config/plans.js';

const subscriptionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required for a subscription'],
      unique: true,
      index: true
    },
    plan: {
      type: String,
      enum: {
        values: Object.values(PLAN_KEYS),
        message: 'Invalid plan: {VALUE}. Must be one of free, starter, growth, agency.'
      },
      default: PLAN_KEYS.FREE,
      required: true,
      lowercase: true,
      trim: true
    },
    status: {
      type: String,
      enum: {
        values: Object.values(SUBSCRIPTION_STATUSES),
        message: 'Invalid subscription status: {VALUE}. Must be one of active, pending, past_due, halted, paused, cancelled, expired.'
      },
      default: SUBSCRIPTION_STATUSES.ACTIVE,
      required: true,
      lowercase: true,
      trim: true,
      index: true
    },
    billingCycle: {
      type: String,
      enum: {
        values: Object.values(BILLING_CYCLES),
        message: 'Invalid billing cycle: {VALUE}. Must be monthly or annual.'
      },
      default: BILLING_CYCLES.MONTHLY,
      required: true,
      lowercase: true,
      trim: true
    },
    currentPeriodStart: {
      type: Date,
      default: Date.now,
      required: true
    },
    currentPeriodEnd: {
      type: Date,
      required: function () {
        return !(
          this.subscriptionSource === SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN &&
          this.complimentary?.durationType === 'permanent'
        );
      },
      index: true
    },
    subscriptionSource: {
      type: String,
      enum: Object.values(SUBSCRIPTION_SOURCES),
      default: SUBSCRIPTION_SOURCES.FREE,
      lowercase: true,
      trim: true,
      index: true
    },
    complimentary: {
      active: { type: Boolean, default: false },
      redemptionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'DiscountTokenRedemption',
        default: null
      },
      tokenId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'DiscountToken',
        default: null
      },
      tokenCode: { type: String, default: null, trim: true },
      discountPercentage: { type: Number, default: null, min: 0, max: 100 },
      durationType: { type: String, enum: ['fixed', 'permanent', null], default: null },
      durationDays: { type: Number, default: null, min: 1 },
      accessStartsAt: { type: Date, default: null },
      accessEndsAt: { type: Date, default: null },
      revokedAt: { type: Date, default: null },
      revokedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      revocationReason: { type: String, default: null, trim: true, maxlength: 500 }
    },
    cancelAtPeriodEnd: {
      type: Boolean,
      default: false
    },
    gateway: {
      type: String,
      enum: {
        values: Object.values(GATEWAYS),
        message: 'Invalid payment gateway: {VALUE}.'
      },
      default: GATEWAYS.NONE,
      lowercase: true,
      trim: true
    },
    gatewayCustomerId: {
      type: String,
      default: null,
      trim: true
    },
    gatewaySubscriptionId: {
      type: String,
      default: null,
      trim: true,
      index: true
    },
    razorpayPlanId: {
      type: String,
      default: null,
      trim: true
    },
    paymentStatus: {
      type: String,
      enum: [
        'none',
        'created',
        'authenticated',
        'authorized',
        'captured',
        'paid',
        'pending',
        'failed',
        'halted',
        'cancelled'
      ],
      default: 'none'
    },
    billingWarning: {
      type: String,
      default: null,
      trim: true
    },
    lastPayment: {
      paymentId: { type: String, default: null, trim: true },
      amountPaise: { type: Number, default: null, min: 0 },
      currency: { type: String, default: 'INR', trim: true },
      status: { type: String, default: null, trim: true },
      paidAt: { type: Date, default: null },
      invoiceId: { type: String, default: null, trim: true }
    },
    cancellation: {
      requestedAt: { type: Date, default: null },
      effectiveAt: { type: Date, default: null },
      cancelAtPeriodEnd: { type: Boolean, default: false },
      reason: { type: String, default: null, trim: true, maxlength: 500 }
    },
    pendingCheckout: {
      plan: { type: String, default: null, lowercase: true, trim: true },
      billingCycle: { type: String, default: null, lowercase: true, trim: true },
      razorpaySubscriptionId: { type: String, default: null, trim: true },
      razorpayPlanId: { type: String, default: null, trim: true },
      expectedAmountPaise: { type: Number, default: null, min: 0 },
      originalAmountPaise: { type: Number, default: null, min: 0 },
      discountAmountPaise: { type: Number, default: null, min: 0 },
      discountPercentage: { type: Number, default: 0, min: 0, max: 100 },
      discountTokenId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscountToken', default: null },
      discountTokenCode: { type: String, default: null, trim: true },
      redemptionId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscountTokenRedemption', default: null },
      isDiscountedFirstPeriod: { type: Boolean, default: false },
      firstCycleStartAt: { type: Date, default: null },
      firstCycleEndAt: { type: Date, default: null },
      currency: { type: String, default: 'INR', trim: true },
      status: {
        type: String,
        enum: ['none', 'created', 'authenticated', 'pending', 'failed', 'cancelled'],
        default: 'none'
      },
      razorpayPaymentId: { type: String, default: null, trim: true },
      createdAt: { type: Date, default: null },
      updatedAt: { type: Date, default: null }
    },
    lastEventAt: {
      type: Date,
      default: null
    },
    cumulativeUsage: {
      websites: {
        type: Number,
        default: null,
        min: 0
      },
      campaigns: {
        type: Number,
        default: null,
        min: 0
      },
      savedProspects: {
        type: Number,
        default: null,
        min: 0
      }
    },
    cumulativeVersion: {
      websites: {
        type: Number,
        default: 0,
        min: 0
      },
      campaigns: {
        type: Number,
        default: 0,
        min: 0
      },
      savedProspects: {
        type: Number,
        default: 0,
        min: 0
      }
    },
    // Account-level Purchased Image Credits (persist across monthly billing cycles)
    purchasedImageCredits: {
      type: Number,
      default: 0,
      min: [0, 'Purchased image credits balance cannot be negative']
    },
    purchasedImageCreditsReserved: {
      type: Number,
      default: 0,
      min: [0, 'Purchased image credits reserved cannot be negative']
    }
  },
  {
    timestamps: true
  }
);

subscriptionSchema.index({ 'pendingCheckout.razorpaySubscriptionId': 1 }, { sparse: true });

// Pre-validation default for currentPeriodEnd if not explicitly provided
subscriptionSchema.pre('validate', function () {
  if (!this.currentPeriodStart) {
    this.currentPeriodStart = new Date();
  }

  const isPermanentComplimentary =
    this.subscriptionSource === SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN &&
    this.complimentary?.durationType === 'permanent';

  if (isPermanentComplimentary) {
    this.currentPeriodEnd = null;
    return;
  }

  if (!this.currentPeriodEnd) {
    const end = new Date(this.currentPeriodStart);
    if (this.billingCycle === BILLING_CYCLES.ANNUAL) {
      end.setUTCFullYear(end.getUTCFullYear() + 1);
    } else {
      end.setUTCDate(end.getUTCDate() + 30);
    }
    this.currentPeriodEnd = end;
  }
});

// Check if subscription is actively valid
subscriptionSchema.methods.isActive = function () {
  return this.status === SUBSCRIPTION_STATUSES.ACTIVE && (!this.currentPeriodEnd || new Date(this.currentPeriodEnd) > new Date());
};

// Check if subscription is an active paid plan
subscriptionSchema.methods.isPaid = function () {
  return this.plan !== PLAN_KEYS.FREE && this.isActive();
};

const Subscription = mongoose.model('Subscription', subscriptionSchema);

export default Subscription;
