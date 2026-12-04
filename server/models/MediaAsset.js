import mongoose from 'mongoose';

export const MEDIA_ASSET_PURPOSES = Object.freeze({
  FEATURED_IMAGE: 'featured_image',
  SECTION_IMAGE: 'section_image',
  GENERAL: 'general'
});

export const MEDIA_ASSET_STATUSES = Object.freeze({
  UPLOADING: 'uploading',
  READY: 'ready',
  FAILED: 'failed',
  PENDING_DELETE: 'pending_delete',
  DELETED: 'deleted'
});

const TEMPORARY_OPENAI_URL_PATTERNS = [
  /oaidalleapiprodscus\.blob\.core\.windows\.net/i,
  /oaidalleapi/i
];

export function isTemporaryOpenAiUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  return TEMPORARY_OPENAI_URL_PATTERNS.some((rx) => rx.test(url));
}

const mediaAssetSchema = new mongoose.Schema(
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
    purpose: {
      type: String,
      enum: Object.values(MEDIA_ASSET_PURPOSES),
      default: MEDIA_ASSET_PURPOSES.GENERAL,
      required: true
    },
    referenceType: {
      type: String,
      default: null,
      trim: true
    },
    referenceId: {
      type: String,
      default: null,
      trim: true,
      index: true
    },
    provider: {
      type: String,
      enum: ['s3', 'r2'],
      required: true
    },
    bucket: {
      type: String,
      required: true,
      trim: true
    },
    region: {
      type: String,
      default: 'auto',
      trim: true
    },
    storageKey: {
      type: String,
      required: true,
      trim: true,
      unique: true
    },
    publicUrl: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (value) =>
          typeof value === 'string' &&
          /^https?:\/\/.+/i.test(value) &&
          !isTemporaryOpenAiUrl(value),
        message: 'publicUrl must be a permanent HTTP(S) object storage URL, never a temporary OpenAI URL.'
      }
    },
    eTag: {
      type: String,
      default: null,
      trim: true
    },
    mimeType: {
      type: String,
      enum: ['image/png', 'image/jpeg', 'image/webp'],
      required: true
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 1
    },
    width: {
      type: Number,
      default: null,
      min: 1
    },
    height: {
      type: Number,
      default: null,
      min: 1
    },
    sha256: {
      type: String,
      required: true,
      trim: true
    },
    altText: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300
    },
    caption: {
      type: String,
      default: '',
      trim: true,
      maxlength: 500
    },
    aiMetadata: {
      generator: { type: String, default: 'openai', trim: true },
      model: { type: String, default: null, trim: true },
      prompt: { type: String, default: null, trim: true, maxlength: 4000 },
      revisedPrompt: { type: String, default: null, trim: true, maxlength: 4000 },
      size: { type: String, default: null, trim: true },
      quality: { type: String, default: null, trim: true },
      usage: { type: mongoose.Schema.Types.Mixed, default: null },
      estimatedCostUsd: { type: Number, default: null, min: 0 }
    },
    creditTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ImageCreditTransaction',
      default: null
    },
    reservationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ImageCreditTransaction',
      default: null,
      index: true
    },
    status: {
      type: String,
      enum: Object.values(MEDIA_ASSET_STATUSES),
      default: MEDIA_ASSET_STATUSES.READY,
      required: true,
      index: true
    },
    deleteError: {
      type: String,
      default: null,
      trim: true
    },
    deletedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

mediaAssetSchema.index({ userId: 1, websiteId: 1, createdAt: -1 });
mediaAssetSchema.index({ userId: 1, status: 1 });

mediaAssetSchema.methods.toSafeObject = function () {
  return {
    id: this._id.toString(),
    userId: this.userId.toString(),
    websiteId: this.websiteId ? this.websiteId.toString() : null,
    purpose: this.purpose,
    referenceType: this.referenceType,
    referenceId: this.referenceId,
    provider: this.provider,
    bucket: this.bucket,
    storageKey: this.storageKey,
    publicUrl: this.publicUrl,
    mimeType: this.mimeType,
    sizeBytes: this.sizeBytes,
    width: this.width,
    height: this.height,
    sha256: this.sha256,
    altText: this.altText,
    caption: this.caption,
    aiMetadata: this.aiMetadata || {},
    creditTransactionId: this.creditTransactionId ? this.creditTransactionId.toString() : null,
    status: this.status,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt
  };
};

const MediaAsset = mongoose.model('MediaAsset', mediaAssetSchema);

export default MediaAsset;
