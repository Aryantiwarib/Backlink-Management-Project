import mongoose from 'mongoose';

export const ARTICLE_TYPES = Object.freeze({
  STANDARD: 'standard',
  VISUAL: 'visual'
});

export const ARTICLE_STATUSES = Object.freeze({
  DRAFT: 'draft',
  GENERATING: 'generating',
  GENERATED: 'generated',
  READY_FOR_REVIEW: 'ready_for_review',
  PUBLISHED: 'published'
});

export const CONTENT_SOURCES = Object.freeze([
  'scratch',
  'researched_keyword',
  'saved_keyword',
  'topic_cluster',
  'pillar_topic',
  'supporting_topic'
]);

export const WRITING_TONES = Object.freeze([
  'professional',
  'informative',
  'conversational',
  'technical',
  'friendly'
]);

const subsectionSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 240 },
    content: { type: String, default: '', trim: true }
  },
  { _id: true }
);

const sectionSchema = new mongoose.Schema(
  {
    heading: { type: String, required: true, trim: true, maxlength: 240 },
    content: { type: String, default: '' },
    subsections: { type: [subsectionSchema], default: [] },
    order: { type: Number, required: true, min: 0, default: 0 },
    mediaAssetId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MediaAsset',
      default: null
    },
    imageUrl: {
      type: String,
      default: null,
      trim: true
    },
    imageAltText: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300
    }
  },
  { _id: true }
);

const faqSchema = new mongoose.Schema(
  {
    question: { type: String, required: true, trim: true, maxlength: 300 },
    answer: { type: String, default: '', trim: true }
  },
  { _id: true }
);

const featuredImageSchema = new mongoose.Schema(
  {
    mediaAssetId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MediaAsset',
      default: null
    },
    imageUrl: {
      type: String,
      default: null,
      trim: true
    },
    altText: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300
    }
  },
  { _id: false }
);

const metadataSchema = new mongoose.Schema(
  {
    seoTitle: { type: String, default: '', trim: true, maxlength: 200 },
    metaDescription: { type: String, default: '', trim: true, maxlength: 400 },
    slug: { type: String, default: '', trim: true, lowercase: true, maxlength: 240 },
    primaryKeyword: { type: String, default: '', trim: true, maxlength: 200 },
    secondaryKeywords: { type: [String], default: [] },
    suggestedHeadings: { type: [String], default: [] },
    ogTitle: { type: String, default: '', trim: true, maxlength: 200 },
    ogDescription: { type: String, default: '', trim: true, maxlength: 400 },
    featuredImageAltText: { type: String, default: '', trim: true, maxlength: 300 }
  },
  { _id: false }
);

const articleSchema = new mongoose.Schema(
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
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 240
    },
    slug: {
      type: String,
      default: '',
      trim: true,
      lowercase: true,
      maxlength: 240
    },
    articleType: {
      type: String,
      enum: Object.values(ARTICLE_TYPES),
      default: ARTICLE_TYPES.STANDARD,
      required: true,
      index: true
    },
    status: {
      type: String,
      enum: Object.values(ARTICLE_STATUSES),
      default: ARTICLE_STATUSES.DRAFT,
      required: true,
      index: true
    },
    contentSource: {
      type: String,
      enum: CONTENT_SOURCES,
      default: 'scratch'
    },
    sourceKeywordResearchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'KeywordResearch',
      default: null
    },
    sourceTopicClusterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TopicCluster',
      default: null
    },
    sourceSupportingTopicId: {
      type: String,
      default: null
    },
    primaryKeyword: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200
    },
    secondaryKeywords: {
      type: [String],
      default: []
    },
    searchIntent: {
      type: String,
      default: null,
      trim: true
    },
    targetAudience: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300
    },
    tone: {
      type: String,
      enum: WRITING_TONES,
      default: 'informative'
    },
    language: {
      type: String,
      default: 'en',
      trim: true,
      lowercase: true
    },
    targetWordCount: {
      type: Number,
      default: 1500,
      min: 200,
      max: 10000
    },
    additionalInstructions: {
      type: String,
      default: '',
      trim: true,
      maxlength: 2000
    },
    wordCount: {
      type: Number,
      default: 0,
      min: 0
    },
    introduction: {
      type: String,
      default: ''
    },
    sections: {
      type: [sectionSchema],
      default: []
    },
    conclusion: {
      type: String,
      default: ''
    },
    faqs: {
      type: [faqSchema],
      default: []
    },
    featuredImage: {
      type: featuredImageSchema,
      default: null
    },
    metadata: {
      type: metadataSchema,
      default: () => ({})
    },
    qualityReport: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    generationStatus: {
      type: String,
      enum: ['idle', 'generating', 'completed', 'failed'],
      default: 'idle'
    },
    generationError: {
      code: { type: String, default: null },
      message: { type: String, default: null },
      at: { type: Date, default: null }
    },
    generationIdempotencyKey: {
      type: String,
      default: null,
      trim: true
    },
    aiMetadata: {
      model: { type: String, default: null },
      lastGeneratedAt: { type: Date, default: null },
      lastMetadataGeneratedAt: { type: Date, default: null }
    },
    wordpressPublishing: {
      connectionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'WordPressConnection',
        default: null
      },
      postId: { type: Number, default: null },
      publishedUrl: { type: String, default: null, trim: true },
      wpStatus: { type: String, enum: ['draft', 'publish', null], default: null },
      websiteUrl: { type: String, default: null, trim: true },
      featuredMediaId: { type: Number, default: null },
      lastPublishedAt: { type: Date, default: null },
      lastUpdatedAt: { type: Date, default: null }
    },
    customApiPublishing: {
      connectionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'CustomApiConnection',
        default: null
      },
      destinationArticleId: { type: String, default: null, trim: true },
      destinationUrl: { type: String, default: null, trim: true },
      publishStatus: { type: String, enum: ['draft', 'published', null], default: null },
      endpointUrl: { type: String, default: null, trim: true },
      lastPublishedAt: { type: Date, default: null },
      lastUpdatedAt: { type: Date, default: null }
    },
    scheduledPublishing: {
      scheduleId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'ScheduledPublication',
        default: null
      },
      platform: { type: String, enum: ['wordpress', 'custom_api', null], default: null },
      connectionId: { type: mongoose.Schema.Types.ObjectId, default: null },
      destinationName: { type: String, default: null, trim: true },
      status: {
        type: String,
        enum: ['scheduled', 'publishing', 'published', 'failed', 'cancelled', null],
        default: null
      },
      scheduledFor: { type: Date, default: null },
      timezone: { type: String, default: null, trim: true },
      targetPublishStatus: { type: String, enum: ['publish', 'draft', null], default: null },
      retryCount: { type: Number, default: 0 },
      maxRetries: { type: Number, default: 3 },
      nextRetryAt: { type: Date, default: null },
      failureType: { type: String, enum: ['temporary', 'permanent', null], default: null },
      lastErrorCode: { type: String, default: null, trim: true },
      lastErrorMessage: { type: String, default: null, trim: true },
      publishedAt: { type: Date, default: null },
      publishedUrl: { type: String, default: null, trim: true }
    }
  },
  {
    timestamps: true
  }
);

articleSchema.index({ userId: 1, websiteId: 1, updatedAt: -1 });
articleSchema.index({ userId: 1, websiteId: 1, status: 1, articleType: 1 });
articleSchema.index({ userId: 1, websiteId: 1, slug: 1 });
articleSchema.index(
  { userId: 1, websiteId: 1, generationIdempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { generationIdempotencyKey: { $type: 'string' } }
  }
);

const Article = mongoose.model('Article', articleSchema);

export default Article;
