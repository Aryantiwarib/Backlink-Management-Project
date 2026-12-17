import mongoose from 'mongoose';
import { encryptToken, decryptToken, isEncryptedTokenFormat } from '../utils/crypto.js';

export const GSC_CONNECTION_STATUSES = Object.freeze({
  CONNECTED: 'connected',
  EXPIRED: 'expired',
  REVOKED: 'revoked',
  DISCONNECTED: 'disconnected'
});

const selectedPropertySchema = new mongoose.Schema(
  {
    siteUrl: { type: String, default: null, trim: true },
    propertyType: { type: String, enum: ['domain', 'url_prefix', null], default: null },
    permissionLevel: { type: String, default: null, trim: true }
  },
  { _id: false }
);

const searchConsoleConnectionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true
    },
    websiteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      default: null,
      index: true
    },
    googleAccountId: {
      type: String,
      default: null,
      trim: true
    },
    googleAccountEmail: {
      type: String,
      default: null,
      lowercase: true,
      trim: true
    },
    accessToken: {
      type: String,
      default: null,
      select: false
    },
    refreshToken: {
      type: String,
      default: null,
      select: false
    },
    tokenExpiry: {
      type: Date,
      default: null
    },
    scope: {
      type: [String],
      default: () => []
    },
    selectedProperty: {
      type: selectedPropertySchema,
      default: null
    },
    status: {
      type: String,
      enum: Object.values(GSC_CONNECTION_STATUSES),
      default: GSC_CONNECTION_STATUSES.CONNECTED,
      index: true
    },
    lastSyncAt: {
      type: Date,
      default: null
    },
    lastErrorCode: {
      type: String,
      default: null,
      trim: true
    },
    lastErrorMessage: {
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

searchConsoleConnectionSchema.pre('save', function () {
  if (this.isModified('accessToken') && this.accessToken) {
    if (!isEncryptedTokenFormat(this.accessToken)) {
      this.accessToken = encryptToken(this.accessToken);
    }
  }
  if (this.isModified('refreshToken') && this.refreshToken) {
    if (!isEncryptedTokenFormat(this.refreshToken)) {
      this.refreshToken = encryptToken(this.refreshToken);
    }
  }
});

searchConsoleConnectionSchema.methods.getDecryptedTokens = function () {
  return {
    accessToken: decryptToken(this.accessToken),
    refreshToken: decryptToken(this.refreshToken)
  };
};

searchConsoleConnectionSchema.methods.toSafeObject = function () {
  return {
    id: this._id.toString(),
    userId: this.userId?.toString?.() || String(this.userId || ''),
    websiteId: this.websiteId ? this.websiteId.toString() : null,
    googleAccountId: this.googleAccountId || null,
    googleAccountEmail: this.googleAccountEmail || null,
    status: this.status,
    hasRefreshToken: Boolean(this.refreshToken),
    tokenExpiry: this.tokenExpiry || null,
    selectedProperty: this.selectedProperty?.siteUrl
      ? {
          siteUrl: this.selectedProperty.siteUrl,
          propertyType: this.selectedProperty.propertyType || null,
          permissionLevel: this.selectedProperty.permissionLevel || null
        }
      : null,
    lastSyncAt: this.lastSyncAt || null,
    lastErrorCode: this.lastErrorCode || null,
    lastErrorMessage: this.lastErrorMessage || null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt
  };
};

const SearchConsoleConnection =
  mongoose.models.SearchConsoleConnection ||
  mongoose.model('SearchConsoleConnection', searchConsoleConnectionSchema);

export default SearchConsoleConnection;
