import mongoose from 'mongoose';
import {
  PLAN_KEYS,
  BILLING_CYCLES,
  GATEWAYS,
  SUBSCRIPTION_SOURCES
} from '../config/plans.js';

const paymentTransactionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subscription',
      default: null,
      index: true
    },
    internalPlan: {
      type: String,
      enum: Object.values(PLAN_KEYS),
      required: true,
      lowercase: true,
      trim: true
    },
    billingCycle: {
      type: String,
      enum: Object.values(BILLING_CYCLES),
      required: true,
      lowercase: true,
      trim: true
    },
    subscriptionSource: {
      type: String,
      enum: [SUBSCRIPTION_SOURCES.RAZORPAY, SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN],
      default: SUBSCRIPTION_SOURCES.RAZORPAY,
      lowercase: true,
      trim: true,
      index: true
    },
    paymentMethod: {
      type: String,
      enum: ['razorpay', 'complimentary'],
      default: 'razorpay',
      lowercase: true,
      trim: true
    },
    gateway: {
      type: String,
      enum: Object.values(GATEWAYS),
      default: GATEWAYS.RAZORPAY,
      lowercase: true,
      trim: true
    },
    razorpaySubscriptionId: {
      type: String,
      required: false,
      default: null,
      trim: true,
      index: true
    },
    razorpayPlanId: {
      type: String,
      default: null,
      trim: true
    },
    razorpayPaymentId: {
      type: String,
      default: null,
      trim: true
    },
    razorpayInvoiceId: {
      type: String,
      default: null,
      trim: true
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 0
    },
    amountInr: {
      type: Number,
      required: true,
      min: 0
    },
    originalAmountInr: {
      type: Number,
      default: null,
      min: 0
    },
    discountAmountPaise: {
      type: Number,
      default: 0,
      min: 0
    },
    discountAmountInr: {
      type: Number,
      default: 0,
      min: 0
    },
    discountPercentage: {
      type: Number,
      default: 0,
      min: 0,
      max: 100
    },
    discountTokenId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DiscountToken',
      default: null,
      index: true
    },
    discountTokenCode: {
      type: String,
      default: null,
      trim: true
    },
    redemptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DiscountTokenRedemption',
      default: null
    },
    durationType: {
      type: String,
      enum: ['fixed', 'permanent', null],
      default: null
    },
    durationDays: {
      type: Number,
      default: null,
      min: 1
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true
    },
    status: {
      type: String,
      enum: [
        'created',
        'authorized',
        'captured',
        'paid',
        'pending',
        'failed',
        'refunded',
        'cancelled',
        'complimentary_activated'
      ],
      default: 'created',
      index: true
    },
    verified: {
      type: Boolean,
      default: false
    },
    checkoutSignatureVerified: {
      type: Boolean,
      default: false
    },
    verificationSource: {
      type: String,
      enum: ['checkout_create', 'checkout_verify', 'webhook', 'reconcile', 'complimentary_token'],
      default: 'checkout_create'
    },
    failureReason: {
      type: String,
      default: null,
      trim: true
    },
    failureCode: {
      type: String,
      default: null,
      trim: true
    },
    webhookEventId: {
      type: String,
      default: null,
      trim: true
    },
    eventTimestamp: {
      type: Date,
      default: Date.now
    },
    paidAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

paymentTransactionSchema.index({ userId: 1, createdAt: -1 });
paymentTransactionSchema.index({ razorpaySubscriptionId: 1, status: 1 });
paymentTransactionSchema.index(
  { razorpayPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { razorpayPaymentId: { $type: 'string' } }
  }
);

const PaymentTransaction = mongoose.model('PaymentTransaction', paymentTransactionSchema);

export default PaymentTransaction;
