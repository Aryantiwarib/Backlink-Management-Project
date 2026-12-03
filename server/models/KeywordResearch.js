import mongoose from 'mongoose';

export const KEYWORD_INTENTS = Object.freeze([
  'informational',
  'navigational',
  'commercial',
  'transactional'
]);

const monthlySearchSchema = new mongoose.Schema(
  {
    year: { type: Number, required: true },
    month: { type: Number, required: true },
    searchVolume: { type: Number, default: null }
  },
  { _id: false }
);

const serpInfoSchema = new mongoose.Schema(
  {
    seResultsCount: { type: Number, default: null },
    serpItemTypes: { type: [String], default: [] },
    hasFeaturedSnippet: { type: Boolean, default: null },
    lastUpdatedTime: { type: String, default: null }
  },
  { _id: false }
);

const keywordItemSchema = new mongoose.Schema(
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
    secondaryIntents: {
      type: [String],
      default: []
    },
    relatedKeywords: {
      type: [String],
      default: []
    },
    serpInfo: {
      type: serpInfoSchema,
      default: null
    },
    monthlySearches: {
      type: [monthlySearchSchema],
      default: []
    },
    relevanceScore: {
      type: Number,
      default: null
    },
    isSeedMatch: {
      type: Boolean,
      default: false
    },
    isSaved: {
      type: Boolean,
      default: false
    },
    savedAt: {
      type: Date,
      default: null
    }
  },
  { _id: true }
);

const keywordResearchSchema = new mongoose.Schema(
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
    seedKeywords: {
      type: [String],
      required: true,
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length > 0 && arr.length <= 10,
        message: 'Between 1 and 10 seed keywords are required.'
      }
    },
    country: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      default: 'US'
    },
    locationCode: {
      type: Number,
      required: true,
      default: 2840
    },
    language: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      default: 'en'
    },
    provider: {
      type: String,
      required: true,
      trim: true,
      default: 'dataforseo'
    },
    cacheKey: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    keywordResults: {
      type: [keywordItemSchema],
      default: []
    },
    totalResultsCount: {
      type: Number,
      default: 0
    },
    apiCost: {
      type: Number,
      default: null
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

keywordResearchSchema.index({ userId: 1, websiteId: 1, createdAt: -1 });
keywordResearchSchema.index({ userId: 1, websiteId: 1, cacheKey: 1, createdAt: -1 });
keywordResearchSchema.index({ userId: 1, websiteId: 1, 'keywordResults.isSaved': 1 });
keywordResearchSchema.index({ userId: 1, websiteId: 1, 'keywordResults.normalizedKeyword': 1 });

const KeywordResearch = mongoose.model('KeywordResearch', keywordResearchSchema);

export default KeywordResearch;
