import mongoose from 'mongoose';

const webhookEventSchema = new mongoose.Schema(
  {
    gateway: {
      type: String,
      default: 'razorpay',
      lowercase: true,
      trim: true
    },
    eventId: {
      type: String,
      required: true,
      trim: true
    },
    event: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    razorpaySubscriptionId: {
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
    eventCreatedAt: {
      type: Number,
      default: null
    },
    processingStatus: {
      type: String,
      enum: ['processing', 'processed', 'ignored', 'failed'],
      default: 'processing',
      index: true
    },
    attempts: {
      type: Number,
      default: 1,
      min: 1
    },
    lastError: {
      type: String,
      default: null,
      trim: true
    },
    processedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

webhookEventSchema.index({ gateway: 1, eventId: 1 }, { unique: true });

const WebhookEvent = mongoose.model('WebhookEvent', webhookEventSchema);

export default WebhookEvent;
