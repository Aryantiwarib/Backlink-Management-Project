import mongoose from 'mongoose';

const seoMetadataReportSchema = new mongoose.Schema(
  {
    detectedPlugin: { type: String, default: 'none', trim: true },
    transferred: { type: [String], default: () => [] },
    unavailable: { type: [String], default: () => [] }
  },
  { _id: false }
);

const wordPressPublishLogSchema = new mongoose.Schema(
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
      required: true,
      index: true
    },
    connectionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WordPressConnection',
      required: true,
      index: true
    },
    wordpressPostId: {
      type: Number,
      default: null
    },
    publishedUrl: {
      type: String,
      default: null,
      trim: true
    },
    wpStatus: {
      type: String,
      enum: ['draft', 'publish'],
      required: true
    },
    operationType: {
      type: String,
      enum: ['create', 'update'],
      required: true
    },
    resultStatus: {
      type: String,
      enum: ['in_progress', 'succeeded', 'failed'],
      default: 'in_progress',
      index: true
    },
    idempotencyKey: {
      type: String,
      default: null,
      trim: true
    },
    featuredMediaId: {
      type: Number,
      default: null
    },
    seoMetadataReport: {
      type: seoMetadataReportSchema,
      default: () => ({ detectedPlugin: 'none', transferred: [], unavailable: [] })
    },
    sanitizedErrorCode: {
      type: String,
      default: null,
      trim: true
    },
    sanitizedErrorMessage: {
      type: String,
      default: null,
      trim: true,
      maxlength: 400
    }
  },
  {
    timestamps: true
  }
);

wordPressPublishLogSchema.index({ userId: 1, articleId: 1, createdAt: -1 });
wordPressPublishLogSchema.index(
  { userId: 1, articleId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } }
  }
);

const WordPressPublishLog = mongoose.model('WordPressPublishLog', wordPressPublishLogSchema);
export default WordPressPublishLog;
