import mongoose from 'mongoose';

const emailSendBatchSchema = new mongoose.Schema(
  {
    batchId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    idempotencyKey: {
      type: String,
      default: undefined
    },
    source: {
      type: String,
      enum: ['bulk', 'queue'],
      required: true
    },
    status: {
      type: String,
      enum: ['in_progress', 'completed', 'partial_failure'],
      default: 'in_progress',
      index: true
    },
    reservedCount: {
      type: Number,
      default: 0
    },
    retainedCount: {
      type: Number,
      default: 0
    },
    releasedCount: {
      type: Number,
      default: 0
    },
    resultSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    errorMessage: {
      type: String,
      default: ''
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000)
    }
  },
  {
    timestamps: true
  }
);

// Prevent duplicate bulk send requests with the same user-provided idempotencyKey
emailSendBatchSchema.index(
  { userId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } }
  }
);

// Clean up old idempotency records automatically after expiry
emailSendBatchSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const EmailSendBatch =
  mongoose.models.EmailSendBatch ||
  mongoose.model('EmailSendBatch', emailSendBatchSchema);

export default EmailSendBatch;
