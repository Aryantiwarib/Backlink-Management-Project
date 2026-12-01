import mongoose from 'mongoose';
import { PLAN_KEYS, BILLING_CYCLES, GATEWAYS } from '../config/plans.js';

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
    gateway: {
      type: String,
      enum: Object.values(GATEWAYS),
      default: GATEWAYS.RAZORPAY,
      lowercase: true,
      trim: true
    },
    razorpaySubscriptionId: {
      type: String,
      required: true,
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
        'cancelled'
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
      enum: ['checkout_create', 'checkout_verify', 'webhook', 'reconcile'],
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
