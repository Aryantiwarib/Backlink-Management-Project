import mongoose from 'mongoose';

export const IMAGE_CREDIT_PURCHASE_STATUSES = Object.freeze({
  CREATED: 'created',
  PENDING: 'pending',
  CAPTURED: 'captured',
  COMPLETED: 'completed',
  FAILED: 'failed'
});

const imageCreditPurchaseSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    packageId: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    packageName: {
      type: String,
      required: true,
      trim: true
    },
    credits: {
      type: Number,
      required: true,
      min: 1
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1
    },
    amountInr: {
      type: Number,
      required: true,
      min: 1
    },
    currency: {
      type: String,
      default: 'INR',
      required: true,
      uppercase: true,
      trim: true
    },
    gateway: {
      type: String,
      default: 'razorpay',
      lowercase: true,
      trim: true
    },
    receipt: {
      type: String,
      required: true,
      trim: true
    },
    razorpayOrderId: {
      type: String,
      required: true,
      trim: true
    },
    razorpayPaymentId: {
      type: String,
      default: null,
      trim: true
    },
    signatureVerified: {
      type: Boolean,
      default: false
    },
    status: {
      type: String,
      enum: Object.values(IMAGE_CREDIT_PURCHASE_STATUSES),
      default: IMAGE_CREDIT_PURCHASE_STATUSES.CREATED,
      required: true,
      index: true
    },
    creditGranted: {
      type: Boolean,
      default: false,
      index: true
    },
    creditTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ImageCreditTransaction',
      default: null
    },
    failureCode: {
      type: String,
      default: null,
      trim: true
    },
    failureReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500
    },
    paidAt: {
      type: Date,
      default: null
    },
    creditsGrantedAt: {
      type: Date,
      default: null
    },
    lastReconciledAt: {
      type: Date,
      default: null
    },
    verificationSource: {
      type: String,
      enum: ['verify', 'webhook', 'reconcile', 'admin_reconcile', null],
      default: null
    }
  },
  {
    timestamps: true
  }
);

imageCreditPurchaseSchema.index({ userId: 1, createdAt: -1 });
imageCreditPurchaseSchema.index({ razorpayOrderId: 1 }, { unique: true });
imageCreditPurchaseSchema.index(
  { razorpayPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { razorpayPaymentId: { $type: 'string' } }
  }
);
imageCreditPurchaseSchema.index({ status: 1, creditGranted: 1, createdAt: -1 });

const ImageCreditPurchase = mongoose.model('ImageCreditPurchase', imageCreditPurchaseSchema);

export default ImageCreditPurchase;
