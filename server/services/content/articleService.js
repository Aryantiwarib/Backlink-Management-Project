import mongoose from 'mongoose';
import Website from '../../models/Website.js';
import KeywordResearch from '../../models/KeywordResearch.js';
import TopicCluster from '../../models/TopicCluster.js';
import MediaAsset, { MEDIA_ASSET_PURPOSES, MEDIA_ASSET_STATUSES, isTemporaryOpenAiUrl } from '../../models/MediaAsset.js';
import Article, {
  ARTICLE_STATUSES,
  ARTICLE_TYPES,
  CONTENT_SOURCES,
  WRITING_TONES
} from '../../models/Article.js';
import {
  generateAndStoreImages,
  generateArticleMetadataWithAI,
  generateStructuredArticleWithAI
} from '../openaiService.js';
import { imageCreditService } from '../imageCreditService.js';
import { computeArticleWordCount, validateArticleQuality } from './articleQualityService.js';
import { buildFeaturedImagePrompt, buildSectionImagePrompt } from './articleImagePromptService.js';
import { buildSafeSearchRegex, sanitizeStringFilter } from '../../utils/querySanitizer.js';

function createArticleError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

export function slugifyText(input) {
  return String(input || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 200);
}

function normalizeStringArray(list) {
  const raw = Array.isArray(list)
    ? list
    : typeof list === 'string'
    ? list.split(',')
    : [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = typeof item === 'string' ? item.trim() : '';
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(clean);
    }
  }
  return out;
}

async function verifyOwnedWebsite(websiteId, userId) {
  if (!websiteId || !mongoose.Types.ObjectId.isValid(String(websiteId))) {
    throw createArticleError('Valid websiteId is required.', 'INVALID_WEBSITE_ID', 400);
  }
  const website = await Website.findOne({
    _id: websiteId,
    userId,
    isDeleting: { $ne: true }
  });
  if (!website) {
    throw createArticleError(
      'Website not found or does not belong to the authenticated user.',
      'WEBSITE_NOT_FOUND',
      404
    );
  }
  return website;
}

function sanitizeMetadata(meta = {}, fallback = {}) {
  const seoTitle = String(meta.seoTitle ?? fallback.seoTitle ?? '').trim().slice(0, 200);
  const metaDescription = String(meta.metaDescription ?? fallback.metaDescription ?? '').trim().slice(0, 400);
  const rawSlug = String(meta.slug ?? fallback.slug ?? seoTitle ?? '').trim();
  const cleanSlug = slugifyText(rawSlug);
  const primaryKeyword = String(meta.primaryKeyword ?? fallback.primaryKeyword ?? '').trim().slice(0, 200);
  const secondaryKeywords = normalizeStringArray(
    meta.secondaryKeywords !== undefined ? meta.secondaryKeywords : fallback.secondaryKeywords
  );
  const suggestedHeadings = normalizeStringArray(
    meta.suggestedHeadings !== undefined ? meta.suggestedHeadings : fallback.suggestedHeadings
  );

  return {
    seoTitle,
    metaDescription,
    slug: cleanSlug,
    primaryKeyword,
    secondaryKeywords,
    suggestedHeadings,
    ogTitle: String(meta.ogTitle ?? (fallback.ogTitle || seoTitle)).trim().slice(0, 200),
    ogDescription: String(meta.ogDescription ?? (fallback.ogDescription || metaDescription)).trim().slice(0, 400),
    featuredImageAltText: String(meta.featuredImageAltText ?? fallback.featuredImageAltText ?? '').trim().slice(0, 300)
  };
}

function normalizeSectionsPayload(rawSections = []) {
  if (!Array.isArray(rawSections)) return [];
  const clean = [];
  for (let i = 0; i < rawSections.length; i += 1) {
    const s = rawSections[i];
    if (!s || typeof s !== 'object') continue;
    const heading = typeof s.heading === 'string' ? s.heading.trim() : '';
    if (!heading) {
      throw createArticleError(`Section at index ${i} must have a non-empty heading.`, 'INVALID_SECTION', 400);
    }
    if (s.imageUrl && isTemporaryOpenAiUrl(s.imageUrl)) {
      throw createArticleError(
        'Temporary OpenAI URLs cannot be saved as permanent section image URLs.',
        'TEMPORARY_IMAGE_URL_FORBIDDEN',
        400
      );
    }
    const subsections = Array.isArray(s.subsections)
      ? s.subsections
          .filter((sub) => sub && typeof sub.title === 'string' && sub.title.trim())
          .map((sub) => ({
            ...(sub._id && mongoose.Types.ObjectId.isValid(String(sub._id)) ? { _id: sub._id } : {}),
            title: sub.title.trim().slice(0, 240),
            content: typeof sub.content === 'string' ? sub.content.trim() : ''
          }))
      : [];

    clean.push({
      ...(s._id && mongoose.Types.ObjectId.isValid(String(s._id)) ? { _id: s._id } : {}),
      heading: heading.slice(0, 240),
      content: typeof s.content === 'string' ? s.content : '',
      subsections,
      order: i,
      mediaAssetId:
        s.mediaAssetId && mongoose.Types.ObjectId.isValid(String(s.mediaAssetId))
          ? s.mediaAssetId
          : null,
      imageUrl: typeof s.imageUrl === 'string' && s.imageUrl.trim() ? s.imageUrl.trim() : null,
      imageAltText: typeof s.imageAltText === 'string' ? s.imageAltText.trim().slice(0, 300) : ''
    });
  }
  return clean;
}

function normalizeFaqsPayload(rawFaqs = []) {
  if (!Array.isArray(rawFaqs)) return [];
  return rawFaqs
    .filter((f) => f && typeof f.question === 'string' && f.question.trim())
    .map((f) => ({
      ...(f._id && mongoose.Types.ObjectId.isValid(String(f._id)) ? { _id: f._id } : {}),
      question: f.question.trim().slice(0, 300),
      answer: typeof f.answer === 'string' ? f.answer.trim() : ''
    }));
}

export class ArticleService {
  /**
   * Optional env-driven monthly article quota check (returns null / unlimited unless configured in env).
   * Preserves existing subscription prices and plan quotas without inventing unapproved limits.
   */
  getOptionalMonthlyArticleLimit(planId) {
    const key = String(planId || '').toUpperCase().trim();
    const raw = process.env[`ARTICLE_MONTHLY_LIMIT_${key}`];
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const parsed = Number.parseInt(String(raw).trim(), 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  }

  async _resolveSourceContext({
    userId,
    websiteId,
    contentSource = 'scratch',
    sourceKeywordResearchId = null,
    sourceTopicClusterId = null,
    sourceSupportingTopicId = null
  }) {
    if (!CONTENT_SOURCES.includes(contentSource)) {
      throw createArticleError(`Unsupported contentSource "${contentSource}".`, 'INVALID_CONTENT_SOURCE', 400);
    }

    let researchDoc = null;
    let clusterDoc = null;
    let clusterContext = null;

    if (sourceKeywordResearchId) {
      if (!mongoose.Types.ObjectId.isValid(String(sourceKeywordResearchId))) {
        throw createArticleError('Invalid sourceKeywordResearchId.', 'INVALID_SOURCE_ID', 400);
      }
      researchDoc = await KeywordResearch.findOne({
        _id: sourceKeywordResearchId,
        userId,
        websiteId
      }).lean();
      if (!researchDoc) {
        throw createArticleError('Referenced keyword research not found.', 'SOURCE_RESEARCH_NOT_FOUND', 404);
      }
    }

    if (sourceTopicClusterId) {
      if (!mongoose.Types.ObjectId.isValid(String(sourceTopicClusterId))) {
        throw createArticleError('Invalid sourceTopicClusterId.', 'INVALID_SOURCE_ID', 400);
      }
      clusterDoc = await TopicCluster.findOne({
        _id: sourceTopicClusterId,
        userId,
        websiteId
      }).lean();
      if (!clusterDoc) {
        throw createArticleError('Referenced topic cluster not found.', 'SOURCE_CLUSTER_NOT_FOUND', 404);
      }
      clusterContext = {
        clusterName: clusterDoc.name,
        primaryKeyword: clusterDoc.primaryKeyword,
        secondaryKeywords: (clusterDoc.secondaryKeywords || []).map((k) => k.keyword),
        pillarTopic: clusterDoc.pillarTopic || null,
        supportingTopic: sourceSupportingTopicId
          ? (clusterDoc.supportingTopics || []).find(
              (t) => String(t._id) === String(sourceSupportingTopicId)
            ) || null
          : null
      };
    }

    return { researchDoc, clusterDoc, clusterContext };
  }

  /**
   * Generate structured article text (Standard or Visual) without consuming image credits.
   * Supports idempotencyKey to prevent duplicate article creation on retries.
   */
  async generateArticle({
    userId,
    websiteId,
    payload = {},
    idempotencyKey = null,
    mockTextGenerator = null
  }) {
    if (!userId) {
      throw createArticleError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const website = await verifyOwnedWebsite(websiteId, userId);

    const articleType = payload.articleType || ARTICLE_TYPES.STANDARD;
    if (!Object.values(ARTICLE_TYPES).includes(articleType)) {
      throw createArticleError('articleType must be "standard" or "visual".', 'INVALID_ARTICLE_TYPE', 400);
    }

    const tone = String(payload.tone || 'informative').trim().toLowerCase();
    if (!WRITING_TONES.includes(tone)) {
      throw createArticleError(
        `Writing tone must be one of: ${WRITING_TONES.join(', ')}.`,
        'INVALID_TONE',
        400
      );
    }

    const rawTitle = typeof payload.title === 'string' ? payload.title.trim() : '';
    const rawPrimary = typeof payload.primaryKeyword === 'string' ? payload.primaryKeyword.trim() : '';
    if (!rawTitle || rawTitle.length > 240) {
      throw createArticleError('Article title or topic (1-240 chars) is required.', 'INVALID_TITLE', 400);
    }
    if (!rawPrimary || rawPrimary.length > 200) {
      throw createArticleError('Primary keyword (1-200 chars) is required.', 'INVALID_PRIMARY_KEYWORD', 400);
    }

    const targetWordCount = Number.parseInt(String(payload.targetWordCount ?? 1500), 10);
    if (!Number.isInteger(targetWordCount) || targetWordCount < 200 || targetWordCount > 10000) {
      throw createArticleError(
        'targetWordCount must be an integer between 200 and 10000.',
        'INVALID_TARGET_WORD_COUNT',
        400
      );
    }

    const cleanIdempotencyKey =
      typeof idempotencyKey === 'string' && idempotencyKey.trim() ? idempotencyKey.trim() : null;

    // Duplicate generation protection before calling OpenAI
    let existingFailedDoc = null;
    if (cleanIdempotencyKey) {
      const existing = await Article.findOne({
        userId,
        websiteId,
        generationIdempotencyKey: cleanIdempotencyKey
      });
      if (existing) {
        if (existing.generationStatus === 'failed' && payload.retryFailed !== false) {
          existingFailedDoc = existing;
        } else {
          return {
            deduplicated: true,
            inProgress: existing.generationStatus === 'generating',
            article: existing.toObject()
          };
        }
      }
    }

    const contentSource = payload.contentSource || 'scratch';
    const { clusterContext } = await this._resolveSourceContext({
      userId,
      websiteId,
      contentSource,
      sourceKeywordResearchId: payload.sourceKeywordResearchId || null,
      sourceTopicClusterId: payload.sourceTopicClusterId || null,
      sourceSupportingTopicId: payload.sourceSupportingTopicId || null
    });

    const secondaryKeywords = normalizeStringArray(payload.secondaryKeywords);
    const language = typeof payload.language === 'string' && payload.language.trim() ? payload.language.trim().toLowerCase() : 'en';
    const targetAudience = typeof payload.targetAudience === 'string' ? payload.targetAudience.trim().slice(0, 300) : '';
    const searchIntent = typeof payload.searchIntent === 'string' && payload.searchIntent.trim() ? payload.searchIntent.trim().toLowerCase() : null;
    const additionalInstructions = typeof payload.additionalInstructions === 'string' ? payload.additionalInstructions.trim().slice(0, 2000) : '';

    let articleDoc = existingFailedDoc;
    if (articleDoc) {
      articleDoc.status = ARTICLE_STATUSES.GENERATING;
      articleDoc.generationStatus = 'generating';
      articleDoc.generationError = { code: null, message: null, at: null };
      articleDoc.title = rawTitle;
      articleDoc.articleType = articleType;
      articleDoc.primaryKeyword = rawPrimary;
      articleDoc.secondaryKeywords = secondaryKeywords;
      articleDoc.tone = tone;
      articleDoc.language = language;
      articleDoc.targetWordCount = targetWordCount;
      articleDoc.additionalInstructions = additionalInstructions;
      await articleDoc.save();
    } else {
      try {
        articleDoc = await Article.create({
          userId,
          websiteId,
          title: rawTitle,
          slug: slugifyText(rawTitle),
          articleType,
          status: ARTICLE_STATUSES.GENERATING,
          contentSource,
          sourceKeywordResearchId: payload.sourceKeywordResearchId || null,
          sourceTopicClusterId: payload.sourceTopicClusterId || null,
          sourceSupportingTopicId: payload.sourceSupportingTopicId
            ? String(payload.sourceSupportingTopicId)
            : null,
          primaryKeyword: rawPrimary,
          secondaryKeywords,
          searchIntent,
          targetAudience,
          tone,
          language,
          targetWordCount,
          additionalInstructions,
          generationStatus: 'generating',
          generationIdempotencyKey: cleanIdempotencyKey,
          metadata: sanitizeMetadata(
            {},
            {
              seoTitle: rawTitle,
              slug: rawTitle,
              primaryKeyword: rawPrimary,
              secondaryKeywords
            }
          )
        });
      } catch (err) {
        if (err?.code === 11000 && cleanIdempotencyKey) {
          const raced = await Article.findOne({
            userId,
            websiteId,
            generationIdempotencyKey: cleanIdempotencyKey
          });
          if (raced) {
            return {
              deduplicated: true,
              inProgress: raced.generationStatus === 'generating',
              article: raced.toObject()
            };
          }
        }
        throw err;
      }
    }

    try {
      const generated = await generateStructuredArticleWithAI({
        websiteDomain: website.domain,
        websiteName: website.name || '',
        params: {
          title: rawTitle,
          primaryKeyword: rawPrimary,
          secondaryKeywords,
          searchIntent,
          targetAudience,
          tone,
          language,
          targetWordCount,
          additionalInstructions,
          clusterContext
        },
        mockHandler: mockTextGenerator
      });

      const genData = generated.article;
      const normalizedSections = normalizeSectionsPayload(genData.sections);
      const normalizedFaqs = normalizeFaqsPayload(genData.faqs);
      const cleanMetadata = sanitizeMetadata(genData.metadata, {
        seoTitle: genData.title,
        slug: genData.title,
        primaryKeyword: rawPrimary,
        secondaryKeywords,
        suggestedHeadings: normalizedSections.map((s) => s.heading)
      });

      articleDoc.title = genData.title;
      articleDoc.slug = cleanMetadata.slug || slugifyText(genData.title);
      articleDoc.introduction = genData.introduction;
      articleDoc.sections = normalizedSections;
      articleDoc.conclusion = genData.conclusion;
      articleDoc.faqs = normalizedFaqs;
      articleDoc.metadata = cleanMetadata;
      articleDoc.wordCount = computeArticleWordCount(articleDoc);
      articleDoc.status = ARTICLE_STATUSES.GENERATED;
      articleDoc.generationStatus = 'completed';
      articleDoc.generationError = { code: null, message: null, at: null };
      articleDoc.aiMetadata = {
        model: generated.model,
        lastGeneratedAt: new Date(),
        lastMetadataGeneratedAt: new Date()
      };

      articleDoc.qualityReport = await validateArticleQuality({
        article: articleDoc,
        userId,
        websiteId
      });

      await articleDoc.save();
      return {
        deduplicated: false,
        inProgress: false,
        article: articleDoc.toObject()
      };
    } catch (genErr) {
      articleDoc.status = ARTICLE_STATUSES.DRAFT;
      articleDoc.generationStatus = 'failed';
      articleDoc.generationError = {
        code: genErr.code || 'AI_ARTICLE_GENERATION_FAILED',
        message: genErr.message || 'Article generation failed.',
        at: new Date()
      };
      await articleDoc.save().catch(() => {});

      genErr.articleId = articleDoc._id;
      throw genErr;
    }
  }

  async listArticles({ userId, websiteId, filters = {} }) {
    await verifyOwnedWebsite(websiteId, userId);

    const query = { userId, websiteId };
    const cleanType = sanitizeStringFilter(filters.articleType, Object.values(ARTICLE_TYPES));
    if (cleanType) {
      query.articleType = cleanType;
    }
    const cleanStatus = sanitizeStringFilter(filters.status, Object.values(ARTICLE_STATUSES));
    if (cleanStatus) {
      query.status = cleanStatus;
    }
    const rx = buildSafeSearchRegex(filters.search);
    if (rx) {
      query.$or = [{ title: rx }, { primaryKeyword: rx }];
    }

    const page = Math.max(1, Number.parseInt(String(filters.page ?? 1), 10) || 1);
    const limit = Math.max(1, Math.min(50, Number.parseInt(String(filters.limit ?? 20), 10) || 20));
    const skip = (page - 1) * limit;

    const [articles, total] = await Promise.all([
      Article.find(query)
        .select(
          'title slug articleType status primaryKeyword wordCount generationStatus generationError featuredImage metadata.seoTitle qualityReport.overallScore wordpressPublishing customApiPublishing scheduledPublishing createdAt updatedAt'
        )
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Article.countDocuments(query)
    ]);

    return {
      articles,
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit))
    };
  }

  async getArticleById({ userId, websiteId, articleId }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createArticleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }

    const article = await Article.findOne({ _id: articleId, userId, websiteId }).lean();
    if (!article) {
      throw createArticleError('Article not found.', 'ARTICLE_NOT_FOUND', 404);
    }
    return article;
  }

  async updateArticle({ userId, websiteId, articleId, updates = {} }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createArticleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }

    const article = await Article.findOne({ _id: articleId, userId, websiteId });
    if (!article) {
      throw createArticleError('Article not found.', 'ARTICLE_NOT_FOUND', 404);
    }

    if (updates.status !== undefined) {
      if (updates.status === ARTICLE_STATUSES.PUBLISHED) {
        throw createArticleError(
          'Publishing functionality is not available in Phase 3.',
          'PUBLISHING_NOT_ENABLED',
          400
        );
      }
      if (![ARTICLE_STATUSES.DRAFT, ARTICLE_STATUSES.GENERATED, ARTICLE_STATUSES.READY_FOR_REVIEW].includes(updates.status)) {
        throw createArticleError(`Invalid article status "${updates.status}".`, 'INVALID_ARTICLE_STATUS', 400);
      }
      article.status = updates.status;
    }

    if (updates.articleType !== undefined) {
      if (!Object.values(ARTICLE_TYPES).includes(updates.articleType)) {
        throw createArticleError('articleType must be "standard" or "visual".', 'INVALID_ARTICLE_TYPE', 400);
      }
      article.articleType = updates.articleType;
    }

    if (typeof updates.title === 'string') {
      const cleanTitle = updates.title.trim();
      if (!cleanTitle || cleanTitle.length > 240) {
        throw createArticleError('Title must be between 1 and 240 characters.', 'INVALID_TITLE', 400);
      }
      article.title = cleanTitle;
    }

    if (typeof updates.slug === 'string') {
      article.slug = slugifyText(updates.slug);
    }

    if (typeof updates.primaryKeyword === 'string') {
      const cleanPk = updates.primaryKeyword.trim();
      if (!cleanPk) {
        throw createArticleError('Primary keyword cannot be empty.', 'INVALID_PRIMARY_KEYWORD', 400);
      }
      article.primaryKeyword = cleanPk;
    }

    if (updates.secondaryKeywords !== undefined) {
      article.secondaryKeywords = normalizeStringArray(updates.secondaryKeywords);
    }

    if (typeof updates.introduction === 'string') {
      article.introduction = updates.introduction;
    }

    if (updates.sections !== undefined) {
      const nextSections = normalizeSectionsPayload(updates.sections);
      // Verify any linked MediaAsset belongs to this user and is not deleted
      const assetIds = nextSections.map((s) => s.mediaAssetId).filter(Boolean);
      if (assetIds.length > 0) {
        const ownedAssets = await MediaAsset.find({
          _id: { $in: assetIds },
          userId,
          status: { $in: [MEDIA_ASSET_STATUSES.READY] }
        }).lean();
        const ownedMap = new Map(ownedAssets.map((a) => [String(a._id), a]));
        for (const s of nextSections) {
          if (s.mediaAssetId) {
            const matched = ownedMap.get(String(s.mediaAssetId));
            if (!matched) {
              throw createArticleError(
                'Referenced section media asset not found or unavailable.',
                'MEDIA_ASSET_NOT_FOUND',
                404
              );
            }
            s.imageUrl = matched.publicUrl;
          }
        }
      }
      article.sections = nextSections;
    }

    if (typeof updates.conclusion === 'string') {
      article.conclusion = updates.conclusion;
    }

    if (updates.faqs !== undefined) {
      article.faqs = normalizeFaqsPayload(updates.faqs);
    }

    if (updates.featuredImage !== undefined) {
      if (updates.featuredImage === null) {
        article.featuredImage = null;
      } else if (typeof updates.featuredImage === 'object') {
        if (updates.featuredImage.imageUrl && isTemporaryOpenAiUrl(updates.featuredImage.imageUrl)) {
          throw createArticleError(
            'Temporary OpenAI URLs cannot be saved as permanent featured image URLs.',
            'TEMPORARY_IMAGE_URL_FORBIDDEN',
            400
          );
        }
        let nextFeaturedUrl = updates.featuredImage.imageUrl || null;
        let nextAssetId =
          updates.featuredImage.mediaAssetId &&
          mongoose.Types.ObjectId.isValid(String(updates.featuredImage.mediaAssetId))
            ? updates.featuredImage.mediaAssetId
            : null;
        if (nextAssetId) {
          const asset = await MediaAsset.findOne({
            _id: nextAssetId,
            userId,
            status: MEDIA_ASSET_STATUSES.READY
          }).lean();
          if (!asset) {
            throw createArticleError('Referenced featured media asset not found.', 'MEDIA_ASSET_NOT_FOUND', 404);
          }
          nextFeaturedUrl = asset.publicUrl;
        }
        article.featuredImage = nextAssetId || nextFeaturedUrl
          ? {
              mediaAssetId: nextAssetId,
              imageUrl: nextFeaturedUrl,
              altText: String(updates.featuredImage.altText || '').trim().slice(0, 300)
            }
          : null;
      }
    }

    if (updates.metadata && typeof updates.metadata === 'object') {
      article.metadata = sanitizeMetadata(updates.metadata, article.metadata);
      if (article.metadata.slug && updates.slug === undefined) {
        article.slug = article.metadata.slug;
      }
    }

    article.wordCount = computeArticleWordCount(article);
    await article.save();
    return article.toObject();
  }

  async deleteArticle({ userId, websiteId, articleId }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createArticleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }

    const deleted = await Article.findOneAndDelete({ _id: articleId, userId, websiteId });
    if (!deleted) {
      throw createArticleError('Article not found.', 'ARTICLE_NOT_FOUND', 404);
    }

    return { deleted: true, articleId: deleted._id };
  }

  /**
   * Generate featured and/or selected section images for a Visual Article using
   * Phase 1 imageCreditService + mediaStorageService + openaiService.
   */
  async generateArticleImages({
    userId,
    websiteId,
    articleId,
    includeFeatured = false,
    featuredPrompt = '',
    featuredAltText = '',
    sectionRequests = [],
    idempotencyKey = null,
    mockImageGenerator = null
  }) {
    const website = await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createArticleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }

    const article = await Article.findOne({ _id: articleId, userId, websiteId });
    if (!article) {
      throw createArticleError('Article not found.', 'ARTICLE_NOT_FOUND', 404);
    }

    if (article.articleType !== ARTICLE_TYPES.VISUAL) {
      throw createArticleError(
        'Standard Articles cannot consume image credits or generate images. Switch to a Visual Article first.',
        'STANDARD_ARTICLE_NO_IMAGES',
        400
      );
    }

    const requests = [];
    const requestTargets = [];
    const usedArchetypes = new Set();

    if (includeFeatured) {
      const prompt = String(featuredPrompt || '').trim() || buildFeaturedImagePrompt({ article });
      const altText = String(featuredAltText || article.metadata?.featuredImageAltText || article.title).trim().slice(0, 300);

      requests.push({
        prompt,
        purpose: MEDIA_ASSET_PURPOSES.FEATURED_IMAGE,
        referenceType: 'article',
        referenceId: String(article._id),
        altText,
        caption: article.title
      });
      requestTargets.push({ kind: 'featured', altText });
    }

    const cleanSectionRequests = Array.isArray(sectionRequests) ? sectionRequests : [];
    for (let reqIdx = 0; reqIdx < cleanSectionRequests.length; reqIdx += 1) {
      const reqItem = cleanSectionRequests[reqIdx];
      const sectionId = String(reqItem?.sectionId || '');
      const targetSec = (article.sections || []).find((s) => String(s._id) === sectionId);
      if (!targetSec) {
        throw createArticleError(
          `Selected section "${sectionId}" does not exist in this article.`,
          'SECTION_NOT_FOUND',
          404
        );
      }
      const sectionPos = (article.sections || []).findIndex((s) => String(s._id) === sectionId);
      const prompt =
        String(reqItem?.prompt || '').trim() ||
        buildSectionImagePrompt({
          article,
          section: targetSec,
          sectionIndex: sectionPos >= 0 ? sectionPos : reqIdx,
          usedArchetypes
        });
      const altText = String(reqItem?.altText || targetSec.heading).trim().slice(0, 300);

      requests.push({
        prompt,
        purpose: MEDIA_ASSET_PURPOSES.SECTION_IMAGE,
        referenceType: 'article_section',
        referenceId: `${article._id}:${targetSec._id}`,
        altText,
        caption: targetSec.heading
      });
      requestTargets.push({ kind: 'section', sectionId: String(targetSec._id), altText });
    }

    if (requests.length === 0) {
      throw createArticleError(
        'Select at least one image (featured image and/or section images) before generating.',
        'NO_IMAGES_SELECTED',
        400
      );
    }

    const imageResult = await generateAndStoreImages({
      userId,
      websiteId: website._id,
      requests,
      idempotencyKey: idempotencyKey || null,
      reservationReason: `Visual Article images: ${article.title.slice(0, 80)}`,
      mockImageGenerator
    });

    if (imageResult.inProgress) {
      return {
        inProgress: true,
        deduplicated: true,
        article: article.toObject(),
        imageResult
      };
    }

    // Associate each generated MediaAsset with article featuredImage / sections
    for (const asset of imageResult.assets || []) {
      const isFeaturedAsset =
        asset.purpose === MEDIA_ASSET_PURPOSES.FEATURED_IMAGE &&
        String(asset.referenceId || '') === String(article._id);

      if (isFeaturedAsset) {
        article.featuredImage = {
          mediaAssetId: asset._id,
          imageUrl: asset.publicUrl,
          altText: asset.altText || article.metadata?.featuredImageAltText || article.title
        };
        if (article.featuredImage.altText) {
          article.metadata = {
            ...(article.metadata?.toObject ? article.metadata.toObject() : article.metadata || {}),
            featuredImageAltText: article.featuredImage.altText
          };
        }
      } else if (asset.purpose === MEDIA_ASSET_PURPOSES.SECTION_IMAGE) {
        const refParts = String(asset.referenceId || '').split(':');
        const matchedSectionId = refParts[1] || '';
        const sectionDoc = (article.sections || []).find((s) => String(s._id) === matchedSectionId);
        if (sectionDoc) {
          sectionDoc.mediaAssetId = asset._id;
          sectionDoc.imageUrl = asset.publicUrl;
          sectionDoc.imageAltText = asset.altText || sectionDoc.heading;
        }
      }
    }

    article.qualityReport = await validateArticleQuality({
      article,
      userId,
      websiteId
    });
    await article.save();

    return {
      inProgress: false,
      deduplicated: Boolean(imageResult.deduplicated),
      article: article.toObject(),
      imageResult: {
        assets: imageResult.assets,
        failures: imageResult.failures || [],
        partialSuccess: Boolean(imageResult.partialSuccess),
        creditsCharged: imageResult.creditsCharged,
        creditsRefunded: imageResult.creditsRefunded,
        generationMetrics: imageResult.generationMetrics || null,
        balance: imageResult.balance
      }
    };
  }

  /**
   * Regenerate SEO & Open Graph metadata for an article. Consumes 0 image credits.
   */
  async regenerateMetadata({ userId, websiteId, articleId, mockHandler = null }) {
    const website = await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createArticleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }

    const article = await Article.findOne({ _id: articleId, userId, websiteId });
    if (!article) {
      throw createArticleError('Article not found.', 'ARTICLE_NOT_FOUND', 404);
    }

    const res = await generateArticleMetadataWithAI({
      websiteDomain: website.domain,
      article: article.toObject(),
      mockHandler
    });

    const nextMeta = sanitizeMetadata(res.metadata, {
      seoTitle: article.title,
      slug: article.slug || article.title,
      primaryKeyword: article.primaryKeyword,
      secondaryKeywords: article.secondaryKeywords,
      suggestedHeadings: (article.sections || []).map((s) => s.heading),
      featuredImageAltText: article.featuredImage?.altText || ''
    });

    article.metadata = nextMeta;
    if (nextMeta.slug) {
      article.slug = nextMeta.slug;
    }
    article.aiMetadata = {
      ...(article.aiMetadata || {}),
      model: res.model,
      lastMetadataGeneratedAt: new Date()
    };

    article.qualityReport = await validateArticleQuality({
      article,
      userId,
      websiteId
    });
    await article.save();

    return {
      article: article.toObject(),
      metadata: article.metadata
    };
  }

  async validateArticle({ userId, websiteId, articleId, draftSnapshot = null }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createArticleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }

    const article = await Article.findOne({ _id: articleId, userId, websiteId });
    if (!article) {
      throw createArticleError('Article not found.', 'ARTICLE_NOT_FOUND', 404);
    }

    const baseObj = article.toObject();
    const hasDraftSnapshot = Boolean(draftSnapshot && typeof draftSnapshot === 'object');
    const evaluationTarget = hasDraftSnapshot
      ? {
          ...baseObj,
          ...(draftSnapshot.title !== undefined ? { title: String(draftSnapshot.title || '') } : {}),
          ...(draftSnapshot.slug !== undefined ? { slug: String(draftSnapshot.slug || '') } : {}),
          ...(draftSnapshot.primaryKeyword !== undefined
            ? { primaryKeyword: String(draftSnapshot.primaryKeyword || '') }
            : {}),
          ...(Array.isArray(draftSnapshot.secondaryKeywords)
            ? { secondaryKeywords: draftSnapshot.secondaryKeywords }
            : {}),
          ...(draftSnapshot.introduction !== undefined
            ? { introduction: String(draftSnapshot.introduction || '') }
            : {}),
          ...(Array.isArray(draftSnapshot.sections) ? { sections: draftSnapshot.sections } : {}),
          ...(draftSnapshot.conclusion !== undefined
            ? { conclusion: String(draftSnapshot.conclusion || '') }
            : {}),
          ...(Array.isArray(draftSnapshot.faqs) ? { faqs: draftSnapshot.faqs } : {}),
          ...(draftSnapshot.featuredImage !== undefined
            ? { featuredImage: draftSnapshot.featuredImage }
            : {}),
          ...(draftSnapshot.metadata && typeof draftSnapshot.metadata === 'object'
            ? { metadata: { ...(baseObj.metadata || {}), ...draftSnapshot.metadata } }
            : {})
        }
      : article;

    const qualityReport = await validateArticleQuality({
      article: evaluationTarget,
      userId,
      websiteId
    });

    if (!hasDraftSnapshot) {
      article.qualityReport = qualityReport;
      await article.save();
    }

    return {
      article: hasDraftSnapshot ? null : article.toObject(),
      validatedUnsavedDraft: hasDraftSnapshot,
      qualityReport
    };
  }

  async previewArticle({ userId, websiteId, articleId }) {
    const article = await this.getArticleById({ userId, websiteId, articleId });
    const wordCount = computeArticleWordCount(article);
    const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / 200));

    return {
      preview: {
        _id: article._id,
        title: article.title,
        slug: article.slug || article.metadata?.slug || '',
        articleType: article.articleType,
        status: article.status,
        primaryKeyword: article.primaryKeyword,
        secondaryKeywords: article.secondaryKeywords || [],
        wordCount,
        readingTimeMinutes,
        featuredImage: article.featuredImage || null,
        introduction: article.introduction || '',
        sections: [...(article.sections || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
        conclusion: article.conclusion || '',
        faqs: article.faqs || [],
        metadata: article.metadata || {},
        updatedAt: article.updatedAt
      }
    };
  }

  async getImageCreditsBalance(userId) {
    return imageCreditService.getBalance(userId);
  }
}

export const articleService = new ArticleService();
