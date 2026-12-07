import mongoose from 'mongoose';

const customApiPublishLogSchema = new mongoose.Schema(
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
      ref: 'CustomApiConnection',
      required: true,
      index: true
    },
    destinationArticleId: {
      type: String,
      default: null,
      trim: true
    },
    destinationUrl: {
      type: String,
      default: null,
      trim: true
    },
    publishStatus: {
      type: String,
      enum: ['draft', 'published'],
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
    httpStatusCode: {
      type: Number,
      default: null
    },
    idempotencyKey: {
      type: String,
      default: null,
      trim: true
    },
    mappedFieldsSent: {
      type: [String],
      default: () => []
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

customApiPublishLogSchema.index({ userId: 1, articleId: 1, createdAt: -1 });
customApiPublishLogSchema.index(
  { userId: 1, articleId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } }
  }
);

const CustomApiPublishLog = mongoose.model('CustomApiPublishLog', customApiPublishLogSchema);
export default CustomApiPublishLog;
