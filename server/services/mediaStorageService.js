import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand
} from '@aws-sdk/client-s3';
import MediaAsset, {
  MEDIA_ASSET_PURPOSES,
  MEDIA_ASSET_STATUSES,
  isTemporaryOpenAiUrl
} from '../models/MediaAsset.js';
import {
  STORAGE_PROVIDERS,
  getMediaStorageConfig,
  getMediaStorageStatus,
  isMediaStorageConfigured
} from '../config/mediaStorage.js';

const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB

const MIME_TO_EXT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
});

let s3ClientOverride = null;

/**
 * Allows automated tests to inject an in-memory mock S3Client
 * without hitting external AWS S3 / Cloudflare R2 endpoints.
 */
export function setS3ClientOverride(mockClient) {
  s3ClientOverride = mockClient || null;
}

function createStorageError(message, code, status = 500, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

export function getS3Client() {
  if (s3ClientOverride) {
    return s3ClientOverride;
  }

  if (!isMediaStorageConfigured()) {
    const status = getMediaStorageStatus();
    throw createStorageError(
      `Persistent media storage (${status.provider.toUpperCase()}) is not configured. Missing: ${status.missingEnvVars.join(', ')}`,
      'MEDIA_STORAGE_NOT_CONFIGURED',
      503
    );
  }

  const cfg = getMediaStorageConfig();
  return new S3Client({
    region: cfg.region,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey
    }
  });
}

export function buildStorageKey({
  userId,
  websiteId = null,
  purpose = MEDIA_ASSET_PURPOSES.GENERAL,
  mimeType = 'image/png',
  date = new Date()
}) {
  const ext = MIME_TO_EXT[mimeType] || 'png';
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const safeUser = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeWebsite = websiteId ? String(websiteId).replace(/[^a-zA-Z0-9_-]/g, '') : 'global';
  const safePurpose = Object.values(MEDIA_ASSET_PURPOSES).includes(purpose)
    ? purpose
    : MEDIA_ASSET_PURPOSES.GENERAL;
  const uniqueId = crypto.randomUUID();

  return `linkora/${safeUser}/${safeWebsite}/${year}/${month}/${safePurpose}/${uniqueId}.${ext}`;
}

export function buildPermanentPublicUrl(cfg, storageKey) {
  const cleanKey = String(storageKey).replace(/^\/+/, '');
  if (cfg.publicBaseUrl) {
    return `${cfg.publicBaseUrl}/${cleanKey}`;
  }
  if (cfg.endpoint && cfg.forcePathStyle) {
    const cleanEndpoint = cfg.endpoint.replace(/\/+$/, '');
    return `${cleanEndpoint}/${cfg.bucket}/${cleanKey}`;
  }
  return `https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com/${cleanKey}`;
}

export const mediaStorageService = {
  getStatus() {
    return getMediaStorageStatus();
  },

  /**
   * Upload a binary image buffer to S3 / Cloudflare R2 and persist metadata in MediaAsset.
   * Never stores temporary OpenAI URLs and cleans up orphan S3 objects if DB write fails.
   */
  async uploadImageBuffer({
    buffer,
    mimeType = 'image/png',
    userId,
    websiteId = null,
    purpose = MEDIA_ASSET_PURPOSES.GENERAL,
    referenceType = null,
    referenceId = null,
    altText = '',
    caption = '',
    width = null,
    height = null,
    aiMetadata = {},
    creditTransactionId = null
  }) {
    if (!userId) {
      throw createStorageError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw createStorageError('Image binary buffer must be non-empty.', 'INVALID_IMAGE_BUFFER', 400);
    }

    if (buffer.length > MAX_IMAGE_BYTES) {
      throw createStorageError(
        `Image size exceeds maximum allowed limit (${MAX_IMAGE_BYTES} bytes).`,
        'IMAGE_TOO_LARGE',
        400
      );
    }

    const normalizedMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
    if (!MIME_TO_EXT[normalizedMime]) {
      throw createStorageError(
        `Unsupported image MIME type: ${mimeType}. Allowed: image/png, image/jpeg, image/webp.`,
        'UNSUPPORTED_IMAGE_MIME',
        400
      );
    }

    const cfg = getMediaStorageConfig();
    if (!s3ClientOverride && !isMediaStorageConfigured()) {
      const status = getMediaStorageStatus();
      throw createStorageError(
        `Persistent media storage is not configured. Missing: ${status.missingEnvVars.join(', ')}`,
        'MEDIA_STORAGE_NOT_CONFIGURED',
        503
      );
    }

    const bucket = cfg.bucket || (s3ClientOverride ? 'linkora-mock-bucket' : null);
    const provider = cfg.provider || STORAGE_PROVIDERS.S3;
    const region = cfg.region || 'auto';
    const storageKey = buildStorageKey({
      userId,
      websiteId,
      purpose,
      mimeType: normalizedMime
    });
    const publicUrl = buildPermanentPublicUrl(
      { ...cfg, bucket, region },
      storageKey
    );

    if (isTemporaryOpenAiUrl(publicUrl)) {
      throw createStorageError(
        'Refusing to persist temporary OpenAI URL as permanent media URL.',
        'INVALID_PERMANENT_URL',
        500
      );
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const client = getS3Client();

    const putCommand = new PutObjectCommand({
      Bucket: bucket,
      Key: storageKey,
      Body: buffer,
      ContentType: normalizedMime,
      CacheControl: 'public, max-age=31536000, immutable',
      Metadata: {
        userid: String(userId),
        purpose: String(purpose),
        sha256
      }
    });

    let putResult;
    let lastUploadErr;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        putResult = await client.send(putCommand);
        lastUploadErr = null;
        break;
      } catch (err) {
        lastUploadErr = err;
        if (attempt === 2) break;
      }
    }

    if (lastUploadErr) {
      throw createStorageError(
        `Failed uploading image to persistent object storage: ${lastUploadErr.message}`,
        'MEDIA_UPLOAD_FAILED',
        502
      );
    }

    const eTag = typeof putResult?.ETag === 'string' ? putResult.ETag.replace(/"/g, '') : null;

    try {
      const asset = await MediaAsset.create({
        userId,
        websiteId: websiteId || null,
        purpose,
        referenceType,
        referenceId,
        provider,
        bucket,
        region,
        storageKey,
        publicUrl,
        eTag,
        mimeType: normalizedMime,
        sizeBytes: buffer.length,
        width: width || null,
        height: height || null,
        sha256,
        altText: typeof altText === 'string' ? altText.slice(0, 300) : '',
        caption: typeof caption === 'string' ? caption.slice(0, 500) : '',
        aiMetadata: {
          generator: aiMetadata.generator || 'openai',
          model: aiMetadata.model || null,
          prompt: aiMetadata.prompt ? String(aiMetadata.prompt).slice(0, 4000) : null,
          revisedPrompt: aiMetadata.revisedPrompt
            ? String(aiMetadata.revisedPrompt).slice(0, 4000)
            : null,
          size: aiMetadata.size || null,
          quality: aiMetadata.quality || null
        },
        creditTransactionId: creditTransactionId || null,
        status: MEDIA_ASSET_STATUSES.READY
      });

      return asset;
    } catch (dbErr) {
      // Compensating delete so failed DB saves never leave orphaned files in R2/S3
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
      } catch (cleanupErr) {
        console.warn('[MediaStorageService] S3 orphan cleanup warning:', cleanupErr.message);
      }
      throw dbErr;
    }
  },

  /**
   * Delete a media asset owned by userId from object storage and mark deleted in MongoDB.
   */
  async deleteMediaAsset({ assetId, userId }) {
    if (!mongoose.Types.ObjectId.isValid(String(assetId || ''))) {
      throw createStorageError('Invalid media asset ID.', 'INVALID_ASSET_ID', 400);
    }

    const asset = await MediaAsset.findOne({ _id: assetId, userId });
    if (!asset) {
      throw createStorageError('Media asset not found or unauthorized.', 'MEDIA_ASSET_NOT_FOUND', 404);
    }

    if (asset.status === MEDIA_ASSET_STATUSES.DELETED) {
      return { deleted: true, deduplicated: true, asset };
    }

    const client = getS3Client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: asset.bucket,
        Key: asset.storageKey
      })
    );

    asset.status = MEDIA_ASSET_STATUSES.DELETED;
    asset.deletedAt = new Date();
    await asset.save();

    return { deleted: true, deduplicated: false, asset };
  }
};

export default mediaStorageService;
