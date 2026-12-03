import mongoose from 'mongoose';

const clusterKeywordSchema = new mongoose.Schema(
  {
    keyword: {
      type: String,
      required: true,
      trim: true
    },
    normalizedKeyword: {
      type: String,
      required: true,
      trim: true,
      lowercase: true
    },
    searchVolume: {
      type: Number,
      default: null
    },
    keywordDifficulty: {
      type: Number,
      default: null
    },
    cpc: {
      type: Number,
      default: null
    },
    competition: {
      type: Number,
      default: null
    },
    competitionLevel: {
      type: String,
      default: null
    },
    searchIntent: {
      type: String,
      default: null
    },
    sourceResearchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'KeywordResearch',
      default: null
    }
  },
  { _id: false }
);

const pillarTopicSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      trim: true,
      default: ''
    },
    targetKeyword: {
      type: String,
      trim: true,
      default: ''
    },
    angle: {
      type: String,
      trim: true,
      default: ''
    }
  },
  { _id: false }
);

const supportingTopicSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true
    },
    targetKeyword: {
      type: String,
      trim: true,
      default: ''
    },
    searchIntent: {
      type: String,
      trim: true,
      default: null
    },
    keywords: {
      type: [String],
      default: []
    },
    status: {
      type: String,
      enum: ['planned', 'brief_ready', 'drafted', 'published'],
      default: 'planned'
    },
    notes: {
      type: String,
      trim: true,
      default: ''
    }
  },
  { _id: true }
);

const topicClusterSchema = new mongoose.Schema(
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
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140
    },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true
    },
    primaryKeyword: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200
    },
    normalizedPrimaryKeyword: {
      type: String,
      required: true,
      trim: true,
      lowercase: true
    },
    primaryKeywordMetrics: {
      type: clusterKeywordSchema,
      default: null
    },
    secondaryKeywords: {
      type: [clusterKeywordSchema],
      default: []
    },
    pillarTopic: {
      type: pillarTopicSchema,
      default: () => ({ title: '', targetKeyword: '', angle: '' })
    },
    supportingTopics: {
      type: [supportingTopicSchema],
      default: []
    },
    generationSource: {
      type: String,
      enum: ['manual', 'ai'],
      default: 'manual'
    },
    aiMetadata: {
      model: { type: String, default: null },
      intentSummary: { type: String, default: null }
    }
  },
  {
    timestamps: true
  }
);

topicClusterSchema.index({ userId: 1, websiteId: 1, createdAt: -1 });
topicClusterSchema.index({ userId: 1, websiteId: 1, normalizedName: 1 });
topicClusterSchema.index({ userId: 1, websiteId: 1, normalizedPrimaryKeyword: 1 });

const TopicCluster = mongoose.model('TopicCluster', topicClusterSchema);

export default TopicCluster;
