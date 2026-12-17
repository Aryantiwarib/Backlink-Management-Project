import crypto from 'crypto';

function createHttpError(status, code, message, details = null) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (details) err.details = details;
  return err;
}

function getPathValue(obj, dotPath) {
  if (!obj || typeof obj !== 'object') return undefined;
  const parts = dotPath.split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function pickFirstDefined(body, candidatePaths) {
  for (const pathExpr of candidatePaths) {
    const val = pathExpr.includes('.') ? getPathValue(body, pathExpr) : body?.[pathExpr];
    if (val !== undefined && val !== null) {
      return val;
    }
  }
  return undefined;
}

export function slugifyText(input) {
  const normalized = String(input || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return normalized || `article-${Date.now()}`;
}

export function normalizeStatus(rawStatus, defaultStatus = 'published') {
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
    return defaultStatus;
  }
  const clean = String(rawStatus).trim().toLowerCase();
  if (clean === 'draft' || clean === 'staged_draft') {
    return 'draft';
  }
  if (clean === 'published' || clean === 'publish' || clean === 'live') {
    return 'published';
  }
  throw createHttpError(
    400,
    'INVALID_STATUS',
    `Unsupported status "${rawStatus}". Allowed values: "draft" or "published".`
  );
}

export function buildPublicUrl(publicBaseUrl, slug, id) {
  const base = String(publicBaseUrl || '').replace(/\/+$/, '');
  const segment = encodeURIComponent(slug || id);
  return `${base}/blog/${segment}`;
}

export function extractArticleFields(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'INVALID_PAYLOAD', 'Request body must be a JSON object.');
  }

  const rawTitle = pickFirstDefined(body, ['title', 'post_title', 'headline', 'name']);
  const rawContent = pickFirstDefined(body, [
    'content',
    'contentHtml',
    'content_html',
    'body.html',
    'body',
    'html'
  ]);
  const rawSlug = pickFirstDefined(body, ['slug', 'seo.slug', 'urlSlug']);
  const rawExcerpt = pickFirstDefined(body, ['excerpt', 'summary', 'description']);
  const rawSeoTitle = pickFirstDefined(body, ['seoTitle', 'seo_title', 'seo.metaTitle', 'metaTitle']);
  const rawMetaDesc = pickFirstDefined(body, [
    'metaDescription',
    'meta_description',
    'seo.metaDescription'
  ]);
  const rawFocusKeyword = pickFirstDefined(body, [
    'focusKeyword',
    'focus_keyword',
    'seo.keyword',
    'keyword'
  ]);
  const rawFeaturedImage = pickFirstDefined(body, [
    'featuredImageUrl',
    'featured_image_url',
    'heroImageUrl',
    'featuredImage.url',
    'imageUrl'
  ]);
  const rawStatus = pickFirstDefined(body, ['status', 'publicationState', 'state']);

  return {
    title: rawTitle !== undefined ? String(rawTitle).trim() : undefined,
    content: rawContent !== undefined ? String(rawContent) : undefined,
    slug: rawSlug !== undefined ? slugifyText(rawSlug) : undefined,
    excerpt: rawExcerpt !== undefined ? String(rawExcerpt).trim() : undefined,
    seoTitle: rawSeoTitle !== undefined ? String(rawSeoTitle).trim() : undefined,
    metaDescription: rawMetaDesc !== undefined ? String(rawMetaDesc).trim() : undefined,
    focusKeyword: rawFocusKeyword !== undefined ? String(rawFocusKeyword).trim() : undefined,
    featuredImageUrl:
      rawFeaturedImage !== undefined ? String(rawFeaturedImage).trim() || null : undefined,
    rawStatus
  };
}

export function validateCreateFields(extracted) {
  const errors = [];
  if (!extracted.title) {
    errors.push('title is required');
  }
  if (!extracted.content || !extracted.content.trim()) {
    errors.push('content is required');
  }
  if (errors.length > 0) {
    throw createHttpError(400, 'VALIDATION_ERROR', `Validation failed: ${errors.join(', ')}.`, errors);
  }
}

export function buildArticleRecord({ id, timestamp, extracted, publicBaseUrl }) {
  const status = normalizeStatus(extracted.rawStatus, 'published');
  const slug = extracted.slug || slugifyText(extracted.title);
  const url = buildPublicUrl(publicBaseUrl, slug, id);

  return {
    id,
    title: extracted.title,
    content: extracted.content,
    slug,
    excerpt: extracted.excerpt || '',
    seoTitle: extracted.seoTitle || extracted.title,
    metaDescription: extracted.metaDescription || '',
    focusKeyword: extracted.focusKeyword || '',
    featuredImageUrl: extracted.featuredImageUrl ?? null,
    status,
    url,
    createdAt: timestamp,
    updatedAt: timestamp,
    publishedAt: status === 'published' ? timestamp : null
  };
}

export function applyArticleUpdate({ existing, timestamp, extracted, isPut, publicBaseUrl }) {
  if (isPut) {
    validateCreateFields(extracted);
  }

  const nextStatus =
    extracted.rawStatus !== undefined
      ? normalizeStatus(extracted.rawStatus, existing.status)
      : existing.status;

  const nextTitle = extracted.title !== undefined ? extracted.title : existing.title;
  if (!nextTitle) {
    throw createHttpError(400, 'VALIDATION_ERROR', 'title cannot be empty.');
  }
  const nextContent = extracted.content !== undefined ? extracted.content : existing.content;
  if (!nextContent || !nextContent.trim()) {
    throw createHttpError(400, 'VALIDATION_ERROR', 'content cannot be empty.');
  }

  const nextSlug = extracted.slug !== undefined ? extracted.slug : existing.slug;
  const url = buildPublicUrl(publicBaseUrl, nextSlug, existing.id);

  return {
    ...existing,
    title: nextTitle,
    content: nextContent,
    slug: nextSlug,
    excerpt: extracted.excerpt !== undefined ? extracted.excerpt : existing.excerpt,
    seoTitle: extracted.seoTitle !== undefined ? extracted.seoTitle : existing.seoTitle,
    metaDescription:
      extracted.metaDescription !== undefined ? extracted.metaDescription : existing.metaDescription,
    focusKeyword:
      extracted.focusKeyword !== undefined ? extracted.focusKeyword : existing.focusKeyword,
    featuredImageUrl:
      extracted.featuredImageUrl !== undefined
        ? extracted.featuredImageUrl
        : existing.featuredImageUrl,
    status: nextStatus,
    url,
    updatedAt: timestamp,
    publishedAt:
      existing.publishedAt || (nextStatus === 'published' ? timestamp : null)
  };
}

export function hashRequestPayload(body) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(body || {}))
    .digest('hex');
}
