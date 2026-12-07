import mongoose from 'mongoose';
import { decryptCustomApiSecret } from '../utils/crypto.js';

export const CUSTOM_API_AUTH_TYPES = Object.freeze({
  API_KEY: 'api_key',
  BEARER: 'bearer'
});

export const CUSTOM_API_CONNECTION_STATUSES = Object.freeze({
  PENDING: 'pending',
  CONNECTED: 'connected',
  FAILED: 'failed',
  DISCONNECTED: 'disconnected'
});

export const DEFAULT_FIELD_MAPPINGS = Object.freeze({
  title: { enabled: true, targetKey: 'title' },
  contentHtml: { enabled: true, targetKey: 'content' },
  slug: { enabled: true, targetKey: 'slug' },
  excerpt: { enabled: true, targetKey: 'excerpt' },
  seoTitle: { enabled: true, targetKey: 'seoTitle' },
  metaDescription: { enabled: true, targetKey: 'metaDescription' },
  focusKeyword: { enabled: true, targetKey: 'focusKeyword' },
  featuredImageUrl: { enabled: true, targetKey: 'featuredImageUrl' },
  status: { enabled: true, targetKey: 'status' }
});

const fieldMappingEntrySchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    targetKey: { type: String, trim: true, default: '', maxlength: 100 }
  },
  { _id: false }
);

const headerEntrySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    value: { type: String, default: '', trim: true, maxlength: 500 }
  },
  { _id: false }
);

const customApiConnectionSchema = new mongoose.Schema(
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
    connectionName: {
      type: String,
      required: [true, 'Connection name is required'],
      trim: true,
      maxlength: [100, 'Connection name cannot exceed 100 characters']
    },
    endpointUrl: {
      type: String,
      required: [true, 'API endpoint URL is required'],
      trim: true
    },
    updateEndpointUrl: {
      type: String,
      default: '',
      trim: true
    },
    createMethod: {
      type: String,
      enum: ['POST', 'PUT'],
      default: 'POST'
    },
    updateMethod: {
      type: String,
      enum: ['PUT', 'PATCH', 'POST'],
      default: 'PUT'
    },
    supportsDraftStatus: {
      type: Boolean,
      default: true
    },
    supportsUpdate: {
      type: Boolean,
      default: true
    },
    draftStatusValue: {
      type: String,
      default: 'draft',
      trim: true,
      maxlength: 40
    },
    publishStatusValue: {
      type: String,
      default: 'published',
      trim: true,
      maxlength: 40
    },
    authType: {
      type: String,
      enum: Object.values(CUSTOM_API_AUTH_TYPES),
      default: CUSTOM_API_AUTH_TYPES.BEARER,
      required: true
    },
    authHeaderName: {
      type: String,
      trim: true,
      default: 'Authorization',
      maxlength: 100
    },
    encryptedAuthSecret: {
      type: String,
      required: [true, 'Encrypted API credential is required'],
      select: false
    },
    testConfig: {
      testEndpointUrl: { type: String, default: '', trim: true },
      testMethod: {
        type: String,
        enum: ['GET', 'HEAD', 'OPTIONS', 'POST'],
        default: 'GET'
      },
      customHeaders: {
        type: [headerEntrySchema],
        default: () => []
      }
    },
    fieldMappings: {
      title: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.title }) },
      contentHtml: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.contentHtml }) },
      slug: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.slug }) },
      excerpt: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.excerpt }) },
      seoTitle: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.seoTitle }) },
      metaDescription: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.metaDescription }) },
      focusKeyword: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.focusKeyword }) },
      featuredImageUrl: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.featuredImageUrl }) },
      status: { type: fieldMappingEntrySchema, default: () => ({ ...DEFAULT_FIELD_MAPPINGS.status }) }
    },
    responseMappings: {
      articleIdPath: { type: String, default: 'id', trim: true, maxlength: 100 },
      articleUrlPath: { type: String, default: 'url', trim: true, maxlength: 100 }
    },
    connectionStatus: {
      type: String,
      enum: Object.values(CUSTOM_API_CONNECTION_STATUSES),
      default: CUSTOM_API_CONNECTION_STATUSES.PENDING,
      index: true
    },
    lastTestedAt: {
      type: Date,
      default: null
    },
    lastTestHttpStatus: {
      type: Number,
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

customApiConnectionSchema.index({ userId: 1, connectionStatus: 1 });
customApiConnectionSchema.index({ userId: 1, updatedAt: -1 });

function stripSecretTransform(doc, ret) {
  delete ret.encryptedAuthSecret;
  return ret;
}

customApiConnectionSchema.set('toJSON', { transform: stripSecretTransform });
customApiConnectionSchema.set('toObject', { transform: stripSecretTransform });

customApiConnectionSchema.methods.getDecryptedSecret = function () {
  return decryptCustomApiSecret(this.encryptedAuthSecret);
};

customApiConnectionSchema.methods.toSafeObject = function () {
  return {
    id: this._id.toString(),
    _id: this._id.toString(),
    userId: this.userId.toString(),
    websiteId: this.websiteId ? this.websiteId.toString() : null,
    connectionName: this.connectionName,
    endpointUrl: this.endpointUrl,
    updateEndpointUrl: this.updateEndpointUrl || '',
    createMethod: this.createMethod,
    updateMethod: this.updateMethod,
    supportsDraftStatus: Boolean(this.supportsDraftStatus),
    supportsUpdate: Boolean(this.supportsUpdate),
    draftStatusValue: this.draftStatusValue || 'draft',
    publishStatusValue: this.publishStatusValue || 'published',
    authType: this.authType,
    authHeaderName: this.authHeaderName || 'Authorization',
    hasAuthSecret: Boolean(this.encryptedAuthSecret),
    testConfig: this.testConfig || { testEndpointUrl: '', testMethod: 'GET', customHeaders: [] },
    fieldMappings: this.fieldMappings || DEFAULT_FIELD_MAPPINGS,
    responseMappings: this.responseMappings || { articleIdPath: 'id', articleUrlPath: 'url' },
    connectionStatus: this.connectionStatus,
    lastTestedAt: this.lastTestedAt || null,
    lastTestHttpStatus: this.lastTestHttpStatus ?? null,
    lastErrorCode: this.lastErrorCode || null,
    lastErrorMessage: this.lastErrorMessage || null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt
  };
};

const CustomApiConnection = mongoose.model('CustomApiConnection', customApiConnectionSchema);
export default CustomApiConnection;
