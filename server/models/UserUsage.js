import mongoose from 'mongoose';

const userUsageSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required for usage tracking'],
      index: true
    },
    periodStart: {
      type: Date,
      required: [true, 'Usage period start date is required'],
      index: true
    },
    periodEnd: {
      type: Date,
      required: [true, 'Usage period end date is required'],
      index: true
    },
    // Consumable Monthly Metrics
    seoAnalyses: {
      type: Number,
      default: 0,
      min: [0, 'Usage counter cannot be negative']
    },
    backlinkRows: {
      type: Number,
      default: 0,
      min: [0, 'Usage counter cannot be negative']
    },
    competitorAnalyses: {
      type: Number,
      default: 0,
      min: [0, 'Usage counter cannot be negative']
    },
    aiEmailGenerations: {
      type: Number,
      default: 0,
      min: [0, 'Usage counter cannot be negative']
    },
    bulkEmailRecipients: {
      type: Number,
      default: 0,
      min: [0, 'Usage counter cannot be negative']
    },
    // Monthly Included Image Credits (scoped to current billing window; resets each period)
    includedImageCreditsTotal: {
      type: Number,
      default: 0,
      min: [0, 'Included image credits total cannot be negative']
    },
    includedImageCreditsPlanBaseline: {
      type: Number,
      default: 0,
      min: [0, 'Included image credits plan baseline cannot be negative']
    },
    includedImageCreditsUsed: {
      type: Number,
      default: 0,
      min: [0, 'Included image credits used cannot be negative']
    },
    includedImageCreditsReserved: {
      type: Number,
      default: 0,
      min: [0, 'Included image credits reserved cannot be negative']
    },
    // Idempotency keys for atomic single-document quota refund/release deduplication
    appliedReleaseKeys: {
      type: [String],
      default: []
    }
  },
  {
    timestamps: true
  }
);

// Compound unique index guaranteeing exactly one usage document per user per billing window
userUsageSchema.index({ userId: 1, periodStart: 1, periodEnd: 1 }, { unique: true });

// Query index for ordering by current/historical periods
userUsageSchema.index({ userId: 1, periodStart: -1 });

const UserUsage = mongoose.model('UserUsage', userUsageSchema);

export default UserUsage;
