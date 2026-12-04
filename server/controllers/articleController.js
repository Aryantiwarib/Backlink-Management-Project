import { articleService } from '../services/content/articleService.js';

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
