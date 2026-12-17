import crypto from 'crypto';
import mongoose from 'mongoose';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import Article, { ARTICLE_STATUSES } from '../../models/Article.js';
import Website from '../../models/Website.js';
import MediaAsset from '../../models/MediaAsset.js';
import WordPressConnection, {
  WORDPRESS_CONNECTION_STATUSES
} from '../../models/WordPressConnection.js';
import WordPressPublishLog from '../../models/WordPressPublishLog.js';
import { getS3Client } from '../mediaStorageService.js';
import { safeFetchPublicUrl } from '../../utils/ssrfProtection.js';
import {
  assertSafeWordPressDestination,
  buildBasicAuthHeader,
  classifyNetworkOrSslError,
  safeWordPressRequest
} from './wordpressConnectionService.js';

const MAX_WP_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB
const IN_FLIGHT_STALE_MS = 2 * 60 * 1000; // 2 minutes

const ALLOWED_IMAGE_MIME_TYPES = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
});

/**
 * Extensible registry of WordPress SEO plugins and their registered REST API post meta keys.
 */
export const WORDPRESS_SEO_PLUGIN_ADAPTERS = Object.freeze([
  {
    id: 'rank_math',
    label: 'Rank Math SEO',
    namespaceHint: 'rankmath/v1',
    metaKeys: {
      seoTitle: 'rank_math_title',
      metaDescription: 'rank_math_description',
      primaryKeyword: 'rank_math_focus_keyword'
    }
  },
  {
    id: 'yoast',
    label: 'Yoast SEO',
    namespaceHint: 'yoast/v1',
    metaKeys: {
      seoTitle: '_yoast_wpseo_title',
      metaDescription: '_yoast_wpseo_metadesc'
    }
  },
  {
    id: 'aioseo',
    label: 'All in One SEO',
    namespaceHint: 'aioseo/v1',
    metaKeys: {
      seoTitle: '_aioseo_title',
      metaDescription: '_aioseo_description'
    }
  }
]);

let testImageLoaderOverride = null;

/**
 * Test-only hook allowing deterministic mocked R2/remote image loading without network/S3.
 */
export function setWordPressPublishTestOverrides({ imageLoader = null } = {}) {
  testImageLoaderOverride = imageLoader || null;
}

function createPublishError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineHtml(text) {
  let escaped = escapeHtml(text);
  escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  escaped = escaped.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  escaped = escaped.replace(/`([^`]+)`/g, '<code>$1</code>');
  return escaped;
}

function markdownBlockToHtml(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const htmlParts = [];
  let listType = null;
  let listItems = [];

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    const tag = listType === 'ol' ? 'ol' : 'ul';
    htmlParts.push(`<${tag}>${listItems.map((i) => `<li>${formatInlineHtml(i)}</li>`).join('')}</${tag}>`);
    listType = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = Math.min(4, Math.max(3, headingMatch[1].length + 1));
      htmlParts.push(`<h${level}>${formatInlineHtml(headingMatch[2])}</h${level}>`);
      continue;
    }

    if (line.startsWith('>')) {
      flushList();
      htmlParts.push(`<blockquote><p>${formatInlineHtml(line.replace(/^>\s*/, ''))}</p></blockquote>`);
      continue;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(bulletMatch[1]);
      continue;
    }

    const numMatch = line.match(/^\d+\.\s+(.+)$/);
    if (numMatch) {
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(numMatch[1]);
      continue;
    }

    flushList();
    htmlParts.push(`<p>${formatInlineHtml(line)}</p>`);
  }

  flushList();
  return htmlParts.join('\n');
}

/**
 * Formats a LINKORA Article into semantic WordPress post HTML with aspect-ratio-safe images.
 */
export function formatArticleToWordPressHtml(article, sectionMediaMap = new Map()) {
  const blocks = [];

  if (article.introduction) {
    blocks.push(markdownBlockToHtml(article.introduction));
  }

  const orderedSections = [...(article.sections || [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0)
  );

  orderedSections.forEach((sec, idx) => {
    if (sec.heading) {
      blocks.push(`<h2>${escapeHtml(sec.heading)}</h2>`);
    }

    const secKey = `section-${sec._id || idx}`;
    const uploaded = sectionMediaMap.get(secKey);
    const imgSrc = uploaded?.sourceUrl || null;
    if (imgSrc) {
      const alt = escapeHtml(sec.imageAltText || sec.heading || '');
      blocks.push(
        `<figure class="wp-block-image"><img src="${escapeHtml(
          imgSrc
        )}" alt="${alt}" style="max-width:100%;height:auto;" />${
          alt ? `<figcaption>${alt}</figcaption>` : ''
        }</figure>`
      );
    }

    if (sec.content) {
      blocks.push(markdownBlockToHtml(sec.content));
    }

    for (const sub of sec.subsections || []) {
      if (sub.title) {
        blocks.push(`<h3>${escapeHtml(sub.title)}</h3>`);
      }
      if (sub.content) {
        blocks.push(markdownBlockToHtml(sub.content));
      }
    }
  });

  if (article.conclusion) {
    blocks.push(`<h2>Conclusion</h2>`);
    blocks.push(markdownBlockToHtml(article.conclusion));
  }

  if (Array.isArray(article.faqs) && article.faqs.length > 0) {
    blocks.push(`<h2>Frequently Asked Questions</h2>`);
    for (const faq of article.faqs) {
      if (faq.question) {
        blocks.push(`<h3>${escapeHtml(faq.question)}</h3>`);
      }
      if (faq.answer) {
        blocks.push(markdownBlockToHtml(faq.answer));
      }
    }
  }

  return blocks.filter(Boolean).join('\n\n');
}

function detectImageMimeType(buffer, hintedMime = null) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  // PNG: 89 50 4E 47
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF8
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return 'image/gif';
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  if (hintedMime && ALLOWED_IMAGE_MIME_TYPES[hintedMime.toLowerCase()]) {
    return hintedMime.toLowerCase();
  }
  return null;
}

async function bodyToBuffer(body) {
  if (!body) return null;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body.transformToByteArray === 'function') {
    const bytes = await body.transformToByteArray();
    return Buffer.from(bytes);
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  return null;
}

/**
 * Loads an article's image bytes strictly from owned MediaAsset / R2 storage
 * or validated HTTPS URL, validating file type & size without consuming AI credits.
 */
export async function loadOwnedImagePayload({
  userId,
  mediaAssetId = null,
  imageUrl = null,
  imageLoader = null,
  dnsResolver = null,
  httpFetcher = null
}) {
  const loader = imageLoader || testImageLoaderOverride;
  if (typeof loader === 'function') {
    const mocked = await loader({ userId, mediaAssetId, imageUrl });
    if (!mocked) {
      throw createPublishError('Image data could not be loaded for WordPress upload.', 'WP_MEDIA_UPLOAD_FAILED', 502);
    }
    const buf = Buffer.isBuffer(mocked) ? mocked : mocked.buffer;
    const mimeType = detectImageMimeType(buf, mocked.mimeType || 'image/png');
    if (!mimeType || !Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_WP_MEDIA_BYTES) {
      throw createPublishError('Invalid or oversized image file for WordPress upload.', 'WP_MEDIA_INVALID', 400);
    }
    return { buffer: buf, mimeType };
  }

  if (mediaAssetId) {
    const asset = await MediaAsset.findOne({ _id: mediaAssetId, userId }).lean();
    if (!asset) {
      throw createPublishError(
        'Selected media asset does not exist in your LINKORA account.',
        'WP_MEDIA_NOT_FOUND',
        404
      );
    }
    if (asset.bucket && asset.storageKey) {
      const s3 = getS3Client();
      const obj = await s3.send(
        new GetObjectCommand({
          Bucket: asset.bucket,
          Key: asset.storageKey
        })
      );
      const buffer = await bodyToBuffer(obj?.Body);
      if (!buffer || buffer.length === 0) {
        throw createPublishError('Stored R2 image object is empty.', 'WP_MEDIA_UPLOAD_FAILED', 502);
      }
      if (buffer.length > MAX_WP_MEDIA_BYTES) {
        throw createPublishError(
          `Image exceeds WordPress upload size limit (${MAX_WP_MEDIA_BYTES} bytes).`,
          'WP_MEDIA_TOO_LARGE',
          400
        );
      }
      const mimeType = detectImageMimeType(buffer, asset.mimeType);
      if (!mimeType) {
        throw createPublishError(
          'Unsupported image file format. Only PNG, JPEG, WEBP, and GIF are accepted.',
          'WP_MEDIA_INVALID_TYPE',
          400
        );
      }
      return { buffer, mimeType };
    }
  }

  if (typeof imageUrl === 'string' && imageUrl.trim()) {
    try {
      const res = await safeFetchPublicUrl(imageUrl.trim(), {
        timeoutMs: 15000,
        maxRedirects: 3,
        maxBytes: MAX_WP_MEDIA_BYTES,
        allowedProtocols: ['https:'],
        dnsResolver,
        httpFetcher
      });
      if (!res || res.status < 200 || res.status >= 300) {
        throw createPublishError(
          `Unable to fetch stored image (HTTP ${res?.status || 'error'}).`,
          'WP_MEDIA_UPLOAD_FAILED',
          502
        );
      }
      const buffer = res.body;
      if (!buffer || buffer.length === 0 || buffer.length > MAX_WP_MEDIA_BYTES) {
        throw createPublishError('Image is empty or exceeds maximum 25 MB upload limit.', 'WP_MEDIA_INVALID', 400);
      }
      const headerMimeRaw = res.headers?.get
        ? res.headers.get('content-type')
        : res.headers?.['content-type'] || res.headers?.['Content-Type'];
      const headerMime = typeof headerMimeRaw === 'string' ? headerMimeRaw.split(';')[0].trim() : '';
      const mimeType = detectImageMimeType(buffer, headerMime);
      if (!mimeType) {
        throw createPublishError('Unsupported image format for WordPress upload.', 'WP_MEDIA_INVALID_TYPE', 400);
      }
      return { buffer, mimeType };
    } catch (err) {
      if (err?.code === 'SSRF_RESPONSE_TOO_LARGE') {
        throw createPublishError('Image is empty or exceeds maximum 25 MB upload limit.', 'WP_MEDIA_INVALID', 400);
      }
      if (err?.code) throw err;
      throw createPublishError(`Failed downloading stored image: ${err.message}`, 'WP_MEDIA_UPLOAD_FAILED', 502);
    }
  }

  throw createPublishError('Selected image has no readable source URL or asset ID.', 'WP_MEDIA_INVALID', 400);
}

async function uploadMediaToWordPress({
  baseUrl,
  authHeader,
  buffer,
  mimeType,
  filenameSlug,
  altText = '',
  httpFetcher = null,
  dnsResolver = null
}) {
  const ext = ALLOWED_IMAGE_MIME_TYPES[mimeType] || 'png';
  const safeBase =
    String(filenameSlug || 'linkora-article-image')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'linkora-image';
  const filename = `${safeBase}-${crypto.randomUUID().slice(0, 8)}.${ext}`;

  const uploadRes = await safeWordPressRequest(`${baseUrl}/wp-json/wp/v2/media`, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': mimeType,
      'Content-Disposition': `attachment; filename="${filename}"`
    },
    body: buffer,
    httpFetcher,
    dnsResolver
  });

  if (uploadRes.status === 401 || uploadRes.json?.code === 'rest_not_logged_in') {
    throw createPublishError(
      'WordPress rejected credentials during Media Library upload. Reconnect or refresh your Application Password.',
      'WP_INVALID_CREDENTIALS',
      422
    );
  }

  if (uploadRes.status === 403 || uploadRes.json?.code === 'rest_cannot_create') {
    throw createPublishError(
      'Authenticated WordPress user lacks Media Library upload permission (upload_files).',
      'WP_MEDIA_PERMISSION_DENIED',
      422
    );
  }

  if (!uploadRes.ok || !uploadRes.json?.id) {
    throw createPublishError(
      `WordPress Media Library upload failed (HTTP ${uploadRes.status || 'unknown'}).`,
      'WP_MEDIA_UPLOAD_FAILED',
      502
    );
  }

  const mediaId = Number(uploadRes.json.id);
  const sourceUrl = String(uploadRes.json.source_url || '');

  // Best-effort alt text metadata update if provided
  if (altText && String(altText).trim()) {
    await safeWordPressRequest(`${baseUrl}/wp-json/wp/v2/media/${mediaId}`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ alt_text: String(altText).trim().slice(0, 300) }),
      httpFetcher,
      dnsResolver
    }).catch(() => null);
  }

  return { mediaId, sourceUrl };
}

/**
 * Inspects registered WP REST post schema to determine which SEO plugin fields
 * are genuinely registered & writable (never silently claiming support).
 */
export async function inspectWordPressSeoPluginSupport({
  baseUrl,
  authHeader,
  httpFetcher = null,
  dnsResolver = null
}) {
  let schemaMetaProps = {};
  let rootNamespaces = [];

  try {
    const [optionsRes, rootRes] = await Promise.all([
      safeWordPressRequest(`${baseUrl}/wp-json/wp/v2/posts`, {
        method: 'OPTIONS',
        headers: { Authorization: authHeader },
        httpFetcher,
        dnsResolver
      }).catch(() => null),
      safeWordPressRequest(`${baseUrl}/wp-json/`, {
        method: 'GET',
        httpFetcher,
        dnsResolver
      }).catch(() => null)
    ]);

    if (optionsRes?.ok && optionsRes.json?.schema?.properties?.meta?.properties) {
      schemaMetaProps = optionsRes.json.schema.properties.meta.properties;
    } else if (optionsRes?.ok && optionsRes.json?.properties?.meta?.properties) {
      schemaMetaProps = optionsRes.json.properties.meta.properties;
    }

    if (rootRes?.ok && Array.isArray(rootRes.json?.namespaces)) {
      rootNamespaces = rootRes.json.namespaces;
    }
  } catch {
    // Graceful fallback: assume only core WP fields are available
  }

  for (const adapter of WORDPRESS_SEO_PLUGIN_ADAPTERS) {
    const supportedFields = {};
    for (const [logicalKey, wpMetaKey] of Object.entries(adapter.metaKeys)) {
      if (Object.prototype.hasOwnProperty.call(schemaMetaProps, wpMetaKey)) {
        supportedFields[logicalKey] = wpMetaKey;
      }
    }
    if (Object.keys(supportedFields).length > 0) {
      return {
        detectedPlugin: adapter.id,
        pluginLabel: adapter.label,
        supportedFields,
        hasRegisteredRestMeta: true
      };
    }
  }

  const detectedReadOnlyHint = WORDPRESS_SEO_PLUGIN_ADAPTERS.find((a) =>
    rootNamespaces.includes(a.namespaceHint)
  );

  return {
    detectedPlugin: detectedReadOnlyHint ? `${detectedReadOnlyHint.id}_unregistered_meta` : 'none',
    pluginLabel: detectedReadOnlyHint ? `${detectedReadOnlyHint.label} (REST write meta disabled)` : 'None',
    supportedFields: {},
    hasRegisteredRestMeta: false
  };
}

function buildSeoPayloadAndReport({
  seoSupport,
  slug,
  seoTitle,
  metaDescription,
  primaryKeyword
}) {
  const transferred = [];
  const unavailable = [];
  const metaPayload = {};

  if (slug) transferred.push('slug');
  if (metaDescription) transferred.push('excerpt (from metaDescription)');

  const fields = seoSupport?.supportedFields || {};

  if (seoTitle) {
    if (fields.seoTitle) {
      metaPayload[fields.seoTitle] = seoTitle;
      transferred.push(`seoTitle (${seoSupport.pluginLabel}: ${fields.seoTitle})`);
    } else {
      unavailable.push(
        `seoTitle (no writable SEO plugin REST meta field detected; ${
          seoSupport.detectedPlugin === 'none'
            ? 'no supported SEO plugin detected'
            : seoSupport.pluginLabel
        })`
      );
    }
  }

  if (metaDescription) {
    if (fields.metaDescription) {
      metaPayload[fields.metaDescription] = metaDescription;
      transferred.push(`metaDescription (${seoSupport.pluginLabel}: ${fields.metaDescription})`);
    } else {
      unavailable.push(
        'metaDescription (saved into WordPress excerpt only; SEO plugin meta description field is not registered in REST API)'
      );
    }
  }

  if (primaryKeyword && fields.primaryKeyword) {
    metaPayload[fields.primaryKeyword] = primaryKeyword;
    transferred.push(`primaryKeyword (${seoSupport.pluginLabel}: ${fields.primaryKeyword})`);
  }

  return {
    metaPayload,
    seoMetadataReport: {
      detectedPlugin: seoSupport?.detectedPlugin || 'none',
      transferred,
      unavailable
    }
  };
}

function sanitizePostSlug(rawSlug, fallbackTitle) {
  return (
    String(rawSlug || fallbackTitle || 'article')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]+/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 200) || 'article'
  );
}

class WordPressPublishingService {
  async listPublishHistory({ userId, websiteId, articleId }) {
    if (
      !mongoose.Types.ObjectId.isValid(String(websiteId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(articleId || ''))
    ) {
      throw createPublishError('Valid websiteId and articleId are required.', 'INVALID_ID', 400);
    }

    const article = await Article.findOne({ _id: articleId, userId, websiteId })
      .select('_id title slug wordpressPublishing')
      .lean();
    if (!article) {
      throw createPublishError('Article not found or access denied.', 'ARTICLE_NOT_FOUND', 404);
    }

    const history = await WordPressPublishLog.find({ userId, articleId })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    return {
      wordpressPublishing: article.wordpressPublishing || null,
      history
    };
  }

  /**
   * Publishes or updates an existing LINKORA Article on a user's verified WordPress site.
   * Consumes 0 LINKORA image credits and never returns credentials.
   */
  async publishArticle({
    userId,
    websiteId,
    articleId,
    connectionId,
    publishOptions = {},
    httpFetcher = null,
    dnsResolver = null,
    imageLoader = null
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(websiteId || ''))) {
      throw createPublishError('Valid websiteId is required.', 'INVALID_WEBSITE_ID', 400);
    }
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createPublishError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }
    if (!mongoose.Types.ObjectId.isValid(String(connectionId || ''))) {
      throw createPublishError('Valid WordPress connectionId is required.', 'WP_INVALID_CONNECTION_ID', 400);
    }

    // 1. Verify ownership of Website, Article, and WordPressConnection cleanly
    const [website, article, connection] = await Promise.all([
      Website.findOne({ _id: websiteId, userId }).lean(),
      Article.findOne({ _id: articleId, userId, websiteId }),
      WordPressConnection.findOne({ _id: connectionId, userId }).select(
        '+encryptedApplicationPassword'
      )
    ]);

    if (!website) {
      throw createPublishError('Website not found or access denied.', 'WEBSITE_NOT_FOUND', 404);
    }
    if (!article) {
      throw createPublishError('Article not found or access denied.', 'ARTICLE_NOT_FOUND', 404);
    }
    if (!connection) {
      throw createPublishError(
        'Connected WordPress website not found or access denied.',
        'WP_CONNECTION_NOT_FOUND',
        404
      );
    }

    if (connection.connectionStatus === WORDPRESS_CONNECTION_STATUSES.DISCONNECTED) {
      throw createPublishError(
        'This WordPress website is disconnected. Reconnect it in WordPress Integrations before publishing.',
        'WP_CONNECTION_DISCONNECTED',
        400
      );
    }

    const secret = connection.getDecryptedApplicationPassword();
    if (!secret) {
      throw createPublishError(
        'Stored WordPress credentials could not be decrypted. Update your Application Password in WordPress Integrations.',
        'WP_CREDENTIAL_DECRYPT_FAILED',
        500
      );
    }

    // Validate destination URL once more via Batch 1 SSRF & HTTPS check (never trusting raw client URLs)
    const { normalizedUrl: baseUrl } = await assertSafeWordPressDestination(connection.websiteUrl, {
      dnsResolver
    });
    const authHeader = buildBasicAuthHeader(connection.wordpressUsername, secret);

    const wpStatus = publishOptions.wpStatus === 'publish' ? 'publish' : 'draft';
    const publishTitle = String(publishOptions.title || article.title || '').trim();
    if (!publishTitle) {
      throw createPublishError('Article title is required before publishing to WordPress.', 'WP_TITLE_REQUIRED', 400);
    }
    const publishSlug = sanitizePostSlug(
      publishOptions.slug || article.slug || article.metadata?.slug,
      publishTitle
    );
    const seoTitle = String(
      publishOptions.seoTitle !== undefined
        ? publishOptions.seoTitle
        : article.metadata?.seoTitle || publishTitle
    ).trim();
    const metaDescription = String(
      publishOptions.metaDescription !== undefined
        ? publishOptions.metaDescription
        : article.metadata?.metaDescription || ''
    ).trim();

    const includeFeaturedImage =
      publishOptions.includeFeaturedImage !== undefined
        ? Boolean(publishOptions.includeFeaturedImage)
        : Boolean(article.featuredImage?.imageUrl || article.featuredImage?.mediaAssetId);

    const publishAsNewPost = Boolean(publishOptions.publishAsNewPost);
    const requestedMode = publishOptions.mode || 'auto'; // 'auto' | 'create' | 'update'

    // Prevent accidental duplicate WordPress posts if already linked to this connection
    const existingPostId = article.wordpressPublishing?.postId || null;
    const sameConnection =
      article.wordpressPublishing?.connectionId &&
      String(article.wordpressPublishing.connectionId) === String(connection._id);

    let operationType = 'create';
    let targetWpPostId = null;

    if (!publishAsNewPost && requestedMode !== 'create' && existingPostId && sameConnection) {
      operationType = 'update';
      targetWpPostId = Number(existingPostId);
    } else if (requestedMode === 'update') {
      if (!existingPostId) {
        throw createPublishError(
          'No previously published WordPress post exists for this article.',
          'WP_NO_EXISTING_POST',
          400
        );
      }
      operationType = 'update';
      targetWpPostId = Number(existingPostId);
    }

    const idempotencyKey = publishOptions.idempotencyKey
      ? String(publishOptions.idempotencyKey).trim().slice(0, 120)
      : null;

    // Idempotency deduplication & concurrent click protection
    if (idempotencyKey) {
      const existingLog = await WordPressPublishLog.findOne({
        userId,
        articleId: article._id,
        idempotencyKey
      }).lean();

      if (existingLog) {
        if (existingLog.resultStatus === 'succeeded') {
          return {
            deduplicated: true,
            article: article.toObject(),
            log: existingLog,
            publishResult: {
              postId: existingLog.wordpressPostId,
              publishedUrl: existingLog.publishedUrl,
              wpStatus: existingLog.wpStatus,
              operationType: existingLog.operationType,
              featuredMediaId: existingLog.featuredMediaId,
              seoMetadataReport: existingLog.seoMetadataReport
            }
          };
        }
        if (existingLog.resultStatus === 'in_progress') {
          throw createPublishError(
            'A WordPress publish request with this key is already in progress.',
            'WP_PUBLISH_IN_PROGRESS',
            409
          );
        }
      }
    }

    // Also guard concurrent rapid clicks even if different idempotency keys are generated mid-flight
    const activeInFlight = await WordPressPublishLog.findOne({
      userId,
      articleId: article._id,
      resultStatus: 'in_progress',
      createdAt: { $gte: new Date(Date.now() - IN_FLIGHT_STALE_MS) }
    }).lean();
    if (activeInFlight) {
      throw createPublishError(
        'Publishing to WordPress is already in progress for this article. Please wait for it to finish.',
        'WP_PUBLISH_IN_PROGRESS',
        409
      );
    }

    let publishLog = await WordPressPublishLog.create({
      userId,
      websiteId: website._id,
      articleId: article._id,
      connectionId: connection._id,
      wordpressPostId: targetWpPostId,
      wpStatus,
      operationType,
      resultStatus: 'in_progress',
      idempotencyKey
    });

    try {
      // 2. Upload Featured Image to WordPress Media Library FIRST (fail before creating broken posts)
      let featuredMediaId = null;
      if (
        includeFeaturedImage &&
        (article.featuredImage?.mediaAssetId || article.featuredImage?.imageUrl)
      ) {
        const imgData = await loadOwnedImagePayload({
          userId,
          mediaAssetId: article.featuredImage.mediaAssetId,
          imageUrl: article.featuredImage.imageUrl,
          imageLoader
        });
        const uploadedFeatured = await uploadMediaToWordPress({
          baseUrl,
          authHeader,
          buffer: imgData.buffer,
          mimeType: imgData.mimeType,
          filenameSlug: `${publishSlug}-featured`,
          altText: article.featuredImage.altText || article.metadata?.featuredImageAltText || publishTitle,
          httpFetcher,
          dnsResolver
        });
        featuredMediaId = uploadedFeatured.mediaId;
      }

      // 3. Upload attached section images (for Visual articles) into WordPress Media Library cleanly
      const sectionMediaMap = new Map();
      const orderedSections = [...(article.sections || [])].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0)
      );
      for (let i = 0; i < orderedSections.length; i += 1) {
        const sec = orderedSections[i];
        if (sec.mediaAssetId || sec.imageUrl) {
          const secKey = `section-${sec._id || i}`;
          const secImg = await loadOwnedImagePayload({
            userId,
            mediaAssetId: sec.mediaAssetId,
            imageUrl: sec.imageUrl,
            imageLoader
          });
          const uploadedSec = await uploadMediaToWordPress({
            baseUrl,
            authHeader,
            buffer: secImg.buffer,
            mimeType: secImg.mimeType,
            filenameSlug: `${publishSlug}-section-${i + 1}`,
            altText: sec.imageAltText || sec.heading || publishTitle,
            httpFetcher,
            dnsResolver
          });
          sectionMediaMap.set(secKey, uploadedSec);
        }
      }

      // 4. Inspect registered SEO plugin support & build post body
      const seoSupport = await inspectWordPressSeoPluginSupport({
        baseUrl,
        authHeader,
        httpFetcher,
        dnsResolver
      });

      const { metaPayload, seoMetadataReport } = buildSeoPayloadAndReport({
        seoSupport,
        slug: publishSlug,
        seoTitle,
        metaDescription,
        primaryKeyword: article.primaryKeyword
      });

      const contentHtml = formatArticleToWordPressHtml(article, sectionMediaMap);
      const wpPostBody = {
        title: publishTitle,
        content: contentHtml,
        slug: publishSlug,
        status: wpStatus,
        ...(metaDescription ? { excerpt: metaDescription } : {}),
        ...(featuredMediaId ? { featured_media: featuredMediaId } : {}),
        ...(Object.keys(metaPayload).length > 0 ? { meta: metaPayload } : {})
      };

      const targetEndpoint =
        operationType === 'update'
          ? `${baseUrl}/wp-json/wp/v2/posts/${targetWpPostId}`
          : `${baseUrl}/wp-json/wp/v2/posts`;

      const postRes = await safeWordPressRequest(targetEndpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(wpPostBody),
        httpFetcher,
        dnsResolver
      });

      if (postRes.status === 401 || postRes.json?.code === 'rest_not_logged_in') {
        connection.connectionStatus = WORDPRESS_CONNECTION_STATUSES.FAILED;
        connection.lastTestedAt = new Date();
        connection.lastErrorCode = 'WP_INVALID_CREDENTIALS';
        connection.lastErrorMessage = 'WordPress credentials were rejected during publishing.';
        await connection.save().catch(() => {});

        throw createPublishError(
          'WordPress rejected your Application Password (expired or invalid). Update credentials in WordPress Integrations.',
          'WP_INVALID_CREDENTIALS',
          422
        );
      }

      if (postRes.status === 403 || postRes.json?.code === 'rest_cannot_create' || postRes.json?.code === 'rest_cannot_edit') {
        throw createPublishError(
          'Authenticated WordPress user lacks permission to create or edit posts on this site.',
          'WP_INSUFFICIENT_PERMISSIONS',
          422
        );
      }

      if (
        operationType === 'update' &&
        (postRes.status === 404 || postRes.json?.code === 'rest_post_invalid_id')
      ) {
        throw createPublishError(
          `Existing WordPress post (#${targetWpPostId}) could not be found or was deleted on WordPress. Enable "Publish as New Post" to create a new post.`,
          'WP_EXISTING_POST_NOT_FOUND',
          422
        );
      }

      if (!postRes.ok || !postRes.json?.id) {
        throw createPublishError(
          `WordPress REST API rejected the post (HTTP ${postRes.status || 'unknown'}).`,
          'WP_PUBLISH_FAILED',
          502
        );
      }

      const wpPost = postRes.json;
      const wpPostId = Number(wpPost.id);
      const publishedUrl = String(wpPost.link || `${baseUrl}/?p=${wpPostId}`);

      // Verify returned WP meta echo when SEO plugin meta was sent: downgrade claim if silently stripped
      if (Object.keys(metaPayload).length > 0 && wpPost.meta && typeof wpPost.meta === 'object') {
        const returnedMetaKeys = Object.keys(wpPost.meta);
        for (const [logicalKey, wpMetaKey] of Object.entries(seoSupport.supportedFields || {})) {
          if (metaPayload[wpMetaKey] !== undefined && !returnedMetaKeys.includes(wpMetaKey)) {
            seoMetadataReport.transferred = seoMetadataReport.transferred.filter(
              (entry) => !entry.startsWith(`${logicalKey} `)
            );
            seoMetadataReport.unavailable.push(
              `${logicalKey} (WordPress accepted post but did not echo meta key ${wpMetaKey})`
            );
          }
        }
      }

      const now = new Date();
      article.wordpressPublishing = {
        connectionId: connection._id,
        postId: wpPostId,
        publishedUrl,
        wpStatus: wpPost.status === 'publish' ? 'publish' : wpStatus,
        websiteUrl: connection.websiteUrl,
        featuredMediaId: featuredMediaId || Number(wpPost.featured_media) || null,
        lastPublishedAt: article.wordpressPublishing?.lastPublishedAt || now,
        lastUpdatedAt: now
      };
      if (wpStatus === 'publish') {
        article.status = ARTICLE_STATUSES.PUBLISHED;
      }
      await article.save();

      if (connection.connectionStatus !== WORDPRESS_CONNECTION_STATUSES.CONNECTED) {
        connection.connectionStatus = WORDPRESS_CONNECTION_STATUSES.CONNECTED;
        connection.lastTestedAt = now;
        connection.lastErrorCode = null;
        connection.lastErrorMessage = null;
        await connection.save().catch(() => {});
      }

      publishLog.wordpressPostId = wpPostId;
      publishLog.publishedUrl = publishedUrl;
      publishLog.featuredMediaId = article.wordpressPublishing.featuredMediaId;
      publishLog.seoMetadataReport = seoMetadataReport;
      publishLog.resultStatus = 'succeeded';
      await publishLog.save();

      return {
        deduplicated: false,
        article: article.toObject(),
        log: publishLog.toObject(),
        publishResult: {
          postId: wpPostId,
          publishedUrl,
          wpStatus: article.wordpressPublishing.wpStatus,
          operationType,
          featuredMediaId: article.wordpressPublishing.featuredMediaId,
          seoMetadataReport,
          sectionImagesUploaded: sectionMediaMap.size
        }
      };
    } catch (err) {
      const mapped = err?.code ? err : classifyNetworkOrSslError(err);
      publishLog.resultStatus = 'failed';
      publishLog.sanitizedErrorCode = mapped.code || 'WP_PUBLISH_FAILED';
      publishLog.sanitizedErrorMessage = String(mapped.message || 'WordPress publishing failed.').slice(0, 400);
      await publishLog.save().catch(() => {});
      throw mapped;
    }
  }
}

export const wordpressPublishingService = new WordPressPublishingService();
