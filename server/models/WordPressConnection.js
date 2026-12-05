import mongoose from 'mongoose';
import { decryptWordPressSecret } from '../utils/crypto.js';

export const WORDPRESS_CONNECTION_STATUSES = Object.freeze({
  PENDING: 'pending',
  CONNECTED: 'connected',
  FAILED: 'failed',
  DISCONNECTED: 'disconnected'
});

const siteMetadataSchema = new mongoose.Schema(
  {
    siteName: { type: String, default: '', trim: true },
    siteUrl: { type: String, default: '', trim: true },
    restApiAvailable: { type: Boolean, default: false },
    authenticatedUser: {
      id: { type: Number, default: null },
      name: { type: String, default: '' },
      username: { type: String, default: '' },
      roles: { type: [String], default: () => [] }
    },
    publishingCapabilities: {
      canPublishPosts: { type: Boolean, default: false },
      canEditPosts: { type: Boolean, default: false },
      canUploadFiles: { type: Boolean, default: false },
      postTypesAvailable: { type: [String], default: () => [] }
    }
  },
  { _id: false }
);

const wordPressConnectionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required for WordPress connection'],
      index: true
    },
    websiteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Website',
      default: null,
      index: true
    },
    connectionName: {
      type: String,
      trim: true,
      default: '',
      maxlength: [100, 'Connection name cannot exceed 100 characters']
    },
    websiteUrl: {
      type: String,
      required: [true, 'WordPress website URL is required'],
      trim: true
    },
    wordpressUsername: {
      type: String,
      required: [true, 'WordPress username is required'],
      trim: true,
      maxlength: [120, 'WordPress username cannot exceed 120 characters']
    },
    encryptedApplicationPassword: {
      type: String,
      required: [true, 'Encrypted WordPress Application Password is required'],
      select: false
    },
    connectionStatus: {
      type: String,
      enum: Object.values(WORDPRESS_CONNECTION_STATUSES),
      default: WORDPRESS_CONNECTION_STATUSES.PENDING,
      index: true
    },
    lastTestedAt: {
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
    },
    siteMetadata: {
      type: siteMetadataSchema,
      default: () => ({})
    }
  },
  {
    timestamps: true
  }
);

// Prevent duplicate connections for the same normalized WordPress URL per user
wordPressConnectionSchema.index({ userId: 1, websiteUrl: 1 }, { unique: true });
wordPressConnectionSchema.index({ userId: 1, connectionStatus: 1 });

// Strip encrypted credentials from any generic JSON/object serialization
function stripSecretTransform(doc, ret) {
  delete ret.encryptedApplicationPassword;
  return ret;
}

wordPressConnectionSchema.set('toJSON', { transform: stripSecretTransform });
wordPressConnectionSchema.set('toObject', { transform: stripSecretTransform });

// Server-side-only helper to decrypt the stored Application Password
wordPressConnectionSchema.methods.getDecryptedApplicationPassword = function () {
  return decryptWordPressSecret(this.encryptedApplicationPassword);
};

// Public DTO exposed to API clients (never exposes credentials)
wordPressConnectionSchema.methods.toSafeObject = function () {
  return {
    id: this._id.toString(),
    _id: this._id.toString(),
    userId: this.userId.toString(),
    websiteId: this.websiteId ? this.websiteId.toString() : null,
    connectionName: this.connectionName || '',
    websiteUrl: this.websiteUrl,
    wordpressUsername: this.wordpressUsername,
    hasApplicationPassword: Boolean(this.encryptedApplicationPassword),
    connectionStatus: this.connectionStatus,
    lastTestedAt: this.lastTestedAt || null,
    lastErrorCode: this.lastErrorCode || null,
    lastErrorMessage: this.lastErrorMessage || null,
    siteMetadata: this.siteMetadata || null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt
  };
};

const WordPressConnection = mongoose.model('WordPressConnection', wordPressConnectionSchema);
export default WordPressConnection;
