import mongoose from 'mongoose';

export const CREDIT_TRANSACTION_TYPES = Object.freeze({
  GRANT: 'grant',
  PURCHASE: 'purchase',
  RESERVATION: 'reservation',
  DEDUCTION: 'deduction',
  REFUND: 'refund',
  ADJUSTMENT: 'adjustment',
  RELEASE: 'release'
});

export const CREDIT_POOLS = Object.freeze({
  INCLUDED: 'included',
  PURCHASED: 'purchased',
  MIXED: 'mixed'
});

export const CREDIT_TRANSACTION_STATUSES = Object.freeze({
  RESERVED: 'reserved',
  CONFIRMING: 'confirming',
  RELEASING: 'releasing',
  CONFIRMED: 'confirmed',
  PARTIALLY_CONFIRMED: 'partially_confirmed',
  RELEASED: 'released',
  COMPLETED: 'completed'
});

const imageCreditTransactionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    websiteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      default: null,
      index: true
    },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subscription',
      default: null
    },
    usageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'UserUsage',
      default: null
    },
    parentTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ImageCreditTransaction',
      default: null,
      index: true
    },
    transactionType: {
      type: String,
      enum: Object.values(CREDIT_TRANSACTION_TYPES),
      required: true,
      index: true
    },
    creditPool: {
      type: String,
      enum: Object.values(CREDIT_POOLS),
      required: true
    },
    status: {
      type: String,
      enum: Object.values(CREDIT_TRANSACTION_STATUSES),
      default: CREDIT_TRANSACTION_STATUSES.COMPLETED,
      required: true,
      index: true
    },
    // Requested / applied magnitude and net deltas per credit pool
    amount: {
      type: Number,
      required: true,
      min: 0
    },
    includedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    purchasedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    confirmedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    confirmedIncludedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    confirmedPurchasedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    releasedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    releasedIncludedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    releasedPurchasedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    includedDelta: {
      type: Number,
      default: 0
    },
    purchasedDelta: {
      type: Number,
      default: 0
    },
    includedRemainingAfter: {
      type: Number,
      default: null,
      min: 0
    },
    purchasedRemainingAfter: {
      type: Number,
      default: null,
      min: 0
    },
    totalRemainingAfter: {
      type: Number,
      default: null,
      min: 0
    },
    idempotencyKey: {
      type: String,
      default: null,
      trim: true
    },
    includedSettled: {
      type: Boolean,
      default: true
    },
    purchasedSettled: {
      type: Boolean,
      default: true
    },
    expiresAt: {
      type: Date,
      default: null,
      index: true
    },
    settledAt: {
      type: Date,
      default: null
    },
    reason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500
    },
    actorUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    // Audit fields for one-time purchased credit pack transactions
    packageId: {
      type: String,
      default: null,
      trim: true
    },
    amountPaidPaise: {
      type: Number,
      default: null,
      min: 0
    },
    currency: {
      type: String,
      default: null,
      trim: true
    },
    razorpayOrderId: {
      type: String,
      default: null,
      trim: true,
      index: true
    },
    razorpayPaymentId: {
      type: String,
      default: null,
      trim: true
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

imageCreditTransactionSchema.index({ userId: 1, createdAt: -1 });
imageCreditTransactionSchema.index({ userId: 1, status: 1, transactionType: 1 });
imageCreditTransactionSchema.index({ status: 1, expiresAt: 1 });
imageCreditTransactionSchema.index(
  { userId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } }
  }
);
imageCreditTransactionSchema.index(
  { razorpayPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      razorpayPaymentId: { $type: 'string' },
      transactionType: 'purchase'
    }
  }
);

const ImageCreditTransaction = mongoose.model(
  'ImageCreditTransaction',
  imageCreditTransactionSchema
);

export default ImageCreditTransaction;
