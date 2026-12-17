import mongoose from 'mongoose';

export const SCHEDULED_PUBLICATION_STATUSES = Object.freeze({
  SCHEDULED: 'scheduled',
  PUBLISHING: 'publishing',
  PUBLISHED: 'published',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

export const SCHEDULED_PUBLICATION_PLATFORMS = Object.freeze({
  WORDPRESS: 'wordpress',
  CUSTOM_API: 'custom_api'
});

const scheduleAttemptSchema = new mongoose.Schema(
  {
    attemptNumber: { type: Number, required: true, min: 1 },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    resultStatus: {
      type: String,
      enum: ['in_progress', 'succeeded', 'failed'],
      default: 'in_progress'
    },
    platform: {
      type: String,
      enum: Object.values(SCHEDULED_PUBLICATION_PLATFORMS),
      required: true
    },
    operationType: { type: String, enum: ['create', 'update', null], default: null },
    destinationId: { type: String, default: null, trim: true },
    publishedUrl: { type: String, default: null, trim: true },
    errorCode: { type: String, default: null, trim: true },
    errorMessage: { type: String, default: null, trim: true, maxlength: 400 },
    failureType: { type: String, enum: ['temporary', 'permanent', null], default: null },
    retryScheduledFor: { type: Date, default: null }
  },
  { _id: true }
);

const scheduledPublicationSchema = new mongoose.Schema(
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
      required: true,
      index: true
    },
    articleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Article',
      required: true
    },
    platform: {
      type: String,
      enum: Object.values(SCHEDULED_PUBLICATION_PLATFORMS),
      required: true
    },
    connectionId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true
    },
    destinationName: {
      type: String,
      default: '',
      trim: true,
      maxlength: 160
    },
    destinationUrl: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500
    },
    // Always persisted in UTC
    scheduledFor: {
      type: Date,
      required: true,
      index: true
    },
    // IANA timezone selected by user for local display (e.g. 'Asia/Kolkata', 'America/New_York')
    timezone: {
      type: String,
      default: 'UTC',
      trim: true,
      maxlength: 100
    },
    targetPublishStatus: {
      type: String,
      enum: ['publish', 'draft'],
      default: 'publish'
    },
    publishOptions: {
      title: { type: String, default: undefined, trim: true, maxlength: 240 },
      slug: { type: String, default: undefined, trim: true, maxlength: 240 },
      seoTitle: { type: String, default: undefined, trim: true, maxlength: 200 },
      metaDescription: { type: String, default: undefined, trim: true, maxlength: 400 },
      excerpt: { type: String, default: undefined, trim: true, maxlength: 600 },
      focusKeyword: { type: String, default: undefined, trim: true, maxlength: 200 },
      includeFeaturedImage: { type: Boolean, default: undefined },
      mode: { type: String, enum: ['auto', 'create', 'update'], default: 'auto' },
      publishAsNewPost: { type: Boolean, default: false }
    },
    status: {
      type: String,
      enum: Object.values(SCHEDULED_PUBLICATION_STATUSES),
      default: SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
      required: true,
      index: true
    },
    attemptCount: { type: Number, default: 0, min: 0 },
    retryCount: { type: Number, default: 0, min: 0 },
    maxRetries: { type: Number, default: 3, min: 0, max: 10 },
    nextRetryAt: { type: Date, default: null, index: true },
    failureType: {
      type: String,
      enum: ['temporary', 'permanent', null],
      default: null
    },
    lastErrorCode: { type: String, default: null, trim: true },
    lastErrorMessage: { type: String, default: null, trim: true, maxlength: 400 },
    lastAttemptAt: { type: Date, default: null },
    publishedAt: { type: Date, default: null },
    publishedPostId: { type: String, default: null, trim: true },
    publishedUrl: { type: String, default: null, trim: true },
    lockedBy: { type: String, default: null, trim: true },
    lockedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    attempts: { type: [scheduleAttemptSchema], default: () => [] }
  },
  {
    timestamps: true
  }
);

// Prevent multiple simultaneous active schedules for the same article
scheduledPublicationSchema.index(
  { articleId: 1 },
  {
    name: 'uniq_active_schedule_per_article',
    unique: true,
    partialFilterExpression: {
      status: {
        $in: [
          SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
          SCHEDULED_PUBLICATION_STATUSES.PUBLISHING
        ]
      }
    }
  }
);

// Optimized poll & calendar query indexes
scheduledPublicationSchema.index({ status: 1, scheduledFor: 1, nextRetryAt: 1 });
scheduledPublicationSchema.index({ userId: 1, websiteId: 1, scheduledFor: 1, status: 1 });
scheduledPublicationSchema.index({ userId: 1, websiteId: 1, articleId: 1, createdAt: -1 });

scheduledPublicationSchema.methods.toSafeObject = function toSafeObject() {
  const populatedArticle =
    this.articleId && typeof this.articleId === 'object' && this.articleId.title !== undefined
      ? this.articleId
      : null;

  return {
    id: this._id.toString(),
    _id: this._id.toString(),
    userId: this.userId?.toString?.() || String(this.userId || ''),
    websiteId: this.websiteId?.toString?.() || String(this.websiteId || ''),
    articleId: populatedArticle
      ? populatedArticle._id.toString()
      : this.articleId?.toString?.() || String(this.articleId || ''),
    articleTitle: populatedArticle?.title || this.publishOptions?.title || 'Untitled Article',
    articleSlug: populatedArticle?.slug || this.publishOptions?.slug || '',
    articleType: populatedArticle?.articleType || null,
    articleStatus: populatedArticle?.status || null,
    primaryKeyword: populatedArticle?.primaryKeyword || '',
    platform: this.platform,
    connectionId: this.connectionId?.toString?.() || String(this.connectionId || ''),
    destinationName: this.destinationName || '',
    destinationUrl: this.destinationUrl || null,
    scheduledFor: this.scheduledFor,
    timezone: this.timezone || 'UTC',
    targetPublishStatus: this.targetPublishStatus || 'publish',
    publishOptions: this.publishOptions || {},
    status: this.status,
    attemptCount: this.attemptCount || 0,
    retryCount: this.retryCount || 0,
    maxRetries: this.maxRetries ?? 3,
    nextRetryAt: this.nextRetryAt || null,
    failureType: this.failureType || null,
    lastErrorCode: this.lastErrorCode || null,
    lastErrorMessage: this.lastErrorMessage || null,
    lastAttemptAt: this.lastAttemptAt || null,
    publishedAt: this.publishedAt || null,
    publishedPostId: this.publishedPostId || null,
    publishedUrl: this.publishedUrl || null,
    cancelledAt: this.cancelledAt || null,
    attempts: (this.attempts || []).slice(-10),
    createdAt: this.createdAt,
    updatedAt: this.updatedAt
  };
};

const ScheduledPublication = mongoose.model('ScheduledPublication', scheduledPublicationSchema);

export default ScheduledPublication;
