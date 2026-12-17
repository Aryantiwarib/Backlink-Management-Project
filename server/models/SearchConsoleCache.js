import mongoose from 'mongoose';

const searchConsoleCacheSchema = new mongoose.Schema(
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
    propertyUrl: {
      type: String,
      required: true,
      trim: true
    },
    cacheKey: {
      type: String,
      required: true,
      trim: true
    },
    range: {
      type: String,
      default: '28d'
    },
    startDate: {
      type: String,
      required: true
    },
    endDate: {
      type: String,
      required: true
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      required: true
    },
    fetchedAt: {
      type: Date,
      default: Date.now
    },
    expiresAt: {
      type: Date,
      required: true
    }
  },
  {
    timestamps: true
  }
);

searchConsoleCacheSchema.index({ userId: 1, websiteId: 1, cacheKey: 1 }, { unique: true });
searchConsoleCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const SearchConsoleCache =
  mongoose.models.SearchConsoleCache ||
  mongoose.model('SearchConsoleCache', searchConsoleCacheSchema);

export default SearchConsoleCache;
