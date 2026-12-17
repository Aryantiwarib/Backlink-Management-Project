import { articleService } from '../services/content/articleService.js';
import { generateArticlePdfBuffer } from '../services/content/articlePdfService.js';
import {
  exportArticleDocument,
  normalizeExportFormat
} from '../services/content/articleExportService.js';
import { wordpressPublishingService } from '../services/wordpress/wordpressPublishingService.js';
import { scheduledPublicationService } from '../services/content/scheduledPublicationService.js';
import Website from '../models/Website.js';

function handleArticleError(err, res, next) {
  if (err && typeof err.status === 'number' && err.status >= 400 && err.status <= 504) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'ARTICLE_ERROR',
      message: err.message,
      ...(err.articleId ? { articleId: err.articleId } : {}),
      ...(err.failures ? { failures: err.failures } : {}),
      ...(err.creditsRefunded !== undefined ? { creditsRefunded: err.creditsRefunded } : {}),
      ...(err.balance ? { balance: err.balance } : {}),
      ...(err.remaining !== undefined ? { remaining: err.remaining } : {}),
      ...(err.requested !== undefined ? { requested: err.requested } : {}),
      ...(err.includedRemaining !== undefined ? { includedRemaining: err.includedRemaining } : {}),
      ...(err.purchasedRemaining !== undefined ? { purchasedRemaining: err.purchasedRemaining } : {})
    });
  }
  return next(err);
}

/**
 * GET /api/articles/credits/balance
 */
export async function getArticleImageCreditsBalance(req, res, next) {
  try {
    const balance = await articleService.getImageCreditsBalance(req.user._id);
    return res.status(200).json({
      success: true,
      balance
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/generate
 */
export async function generateArticle(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;
    const idempotencyKey = req.body?.idempotencyKey || req.headers['idempotency-key'] || null;

    const result = await articleService.generateArticle({
      userId,
      websiteId,
      payload: req.body || {},
      idempotencyKey
    });

    return res.status(result.deduplicated ? 200 : 201).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId
 */
export async function listArticles(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;

    const result = await articleService.listArticles({
      userId,
      websiteId,
      filters: req.query
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId/:articleId
 */
export async function getArticleDetails(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const article = await articleService.getArticleById({
      userId,
      websiteId,
      articleId
    });

    return res.status(200).json({
      success: true,
      article
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * PATCH /api/articles/:websiteId/:articleId
 */
export async function updateArticle(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const article = await articleService.updateArticle({
      userId,
      websiteId,
      articleId,
      updates: req.body || {}
    });

    return res.status(200).json({
      success: true,
      article
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * DELETE /api/articles/:websiteId/:articleId
 */
export async function deleteArticle(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const result = await articleService.deleteArticle({
      userId,
      websiteId,
      articleId
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/generate-images
 */
export async function generateArticleImages(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;
    const idempotencyKey = req.body?.idempotencyKey || req.headers['idempotency-key'] || null;

    const result = await articleService.generateArticleImages({
      userId,
      websiteId,
      articleId,
      includeFeatured: Boolean(req.body?.includeFeatured),
      featuredPrompt: req.body?.featuredPrompt || '',
      featuredAltText: req.body?.featuredAltText || '',
      sectionRequests: Array.isArray(req.body?.sectionRequests) ? req.body.sectionRequests : [],
      idempotencyKey
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/generate-metadata
 */
export async function generateArticleMetadata(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const result = await articleService.regenerateMetadata({
      userId,
      websiteId,
      articleId
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/validate
 */
export async function validateArticle(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const result = await articleService.validateArticle({
      userId,
      websiteId,
      articleId,
      draftSnapshot: req.body?.draftSnapshot || null
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/preview
 */
export async function previewArticle(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const result = await articleService.previewArticle({
      userId,
      websiteId,
      articleId
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId/:articleId/pdf
 * Exports saved article content and attached images as a white-background multi-page PDF.
 * Consumes 0 image credits and never modifies article data.
 */
export async function downloadArticlePdf(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const [article, website] = await Promise.all([
      articleService.getArticleById({ userId, websiteId, articleId }),
      Website.findOne({ _id: websiteId, userId }).select('domain name').lean()
    ]);

    const pdfBuffer = await generateArticlePdfBuffer({
      article,
      websiteDomain: website?.domain || '',
      userId
    });

    const safeSlug =
      String(article.slug || article.metadata?.slug || article.title || 'article')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 80) || 'article';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.pdf"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    return res.status(200).send(pdfBuffer);
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId/:articleId/export?format=html|markdown|docx|pdf
 * Exports saved article content in the requested format.
 * Consumes 0 AI image credits and never modifies stored article data.
 */
export async function exportArticle(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;
    const format = normalizeExportFormat(req.query?.format);

    const [article, website] = await Promise.all([
      articleService.getArticleById({ userId, websiteId, articleId }),
      Website.findOne({ _id: websiteId, userId }).select('domain name').lean()
    ]);

    const exported = await exportArticleDocument({
      article,
      format,
      websiteDomain: website?.domain || '',
      websiteName: website?.name || '',
      userId
    });

    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.setHeader('Content-Length', String(exported.buffer.length));
    return res.status(200).send(exported.buffer);
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId/:articleId/wordpress-history
 */
export async function getWordPressPublishHistory(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;

    const result = await wordpressPublishingService.listPublishHistory({
      userId,
      websiteId,
      articleId
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/publish/wordpress
 */
export async function publishArticleToWordPress(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, articleId } = req.params;
    const {
      connectionId,
      title,
      slug,
      seoTitle,
      metaDescription,
      wpStatus = 'draft',
      includeFeaturedImage,
      mode = 'auto',
      publishAsNewPost = false,
      idempotencyKey = null
    } = req.body || {};

    const result = await wordpressPublishingService.publishArticle({
      userId,
      websiteId,
      articleId,
      connectionId,
      publishOptions: {
        title,
        slug,
        seoTitle,
        metaDescription,
        wpStatus,
        includeFeaturedImage,
        mode,
        publishAsNewPost,
        idempotencyKey: idempotencyKey || req.headers['idempotency-key'] || null
      }
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId/schedules
 * List scheduled publications for a website
 */
export async function listWebsiteSchedules(req, res, next) {
  try {
    const result = await scheduledPublicationService.listSchedules({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      status: req.query?.status || null,
      platform: req.query?.platform || null,
      startDate: req.query?.startDate || null,
      endDate: req.query?.endDate || null,
      includeCancelled: req.query?.includeCancelled ?? null,
      limit: req.query?.limit || 200
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId/:articleId/schedules
 * Retrieve active schedule and schedule attempt history for a specific article
 */
export async function getArticleSchedules(req, res, next) {
  try {
    const result = await scheduledPublicationService.listSchedules({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      articleId: req.params.articleId,
      status: req.query?.status || null
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/schedule
 * Schedule an article for future automatic publication
 */
export async function scheduleArticlePublication(req, res, next) {
  try {
    const body = req.body || {};
    const result = await scheduledPublicationService.createSchedule({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      articleId: req.params.articleId,
      platform: body.platform,
      connectionId: body.connectionId,
      scheduledFor: body.scheduledFor || null,
      localDateTime: body.localDateTime || null,
      timezone: body.timezone || 'UTC',
      targetPublishStatus: body.targetPublishStatus || 'publish',
      publishOptions: body.publishOptions || {}
    });
    return res.status(201).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * PATCH /api/articles/:websiteId/:articleId/schedules/:scheduleId
 * Reschedule or edit a pending/failed scheduled publication
 */
export async function updateArticleSchedule(req, res, next) {
  try {
    const body = req.body || {};
    const result = await scheduledPublicationService.updateSchedule({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      articleId: req.params.articleId,
      scheduleId: req.params.scheduleId,
      updates: {
        platform: body.platform,
        connectionId: body.connectionId,
        scheduledFor: body.scheduledFor,
        localDateTime: body.localDateTime,
        timezone: body.timezone,
        targetPublishStatus: body.targetPublishStatus,
        publishOptions: body.publishOptions
      }
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/schedules/:scheduleId/cancel
 * Cancel a pending or failed scheduled publication
 */
export async function cancelArticleSchedule(req, res, next) {
  try {
    const result = await scheduledPublicationService.cancelSchedule({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      articleId: req.params.articleId,
      scheduleId: req.params.scheduleId
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/schedules/:scheduleId/retry
 * Manually retry a failed or due scheduled publication
 */
export async function retryArticleSchedule(req, res, next) {
  try {
    const result = await scheduledPublicationService.retrySchedule({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      articleId: req.params.articleId,
      scheduleId: req.params.scheduleId
    });
    return res.status(result.success ? 200 : 422).json({
      ...result
    });
  } catch (err) {
    return handleArticleError(err, res, next);
  }
}
