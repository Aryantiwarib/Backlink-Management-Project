import { customApiService } from '../services/customApi/customApiService.js';

function handleCustomApiError(err, res, next) {
  if (err?.status) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'CUSTOM_API_ERROR',
      message: err.message,
      ...(err.httpStatus !== undefined ? { httpStatus: err.httpStatus } : {})
    });
  }
  if (err?.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: err.message
    });
  }
  return next(err);
}

/**
 * GET /api/integrations/custom-api
 */
export async function listCustomApiConnections(req, res, next) {
  try {
    const connections = await customApiService.listConnections({
      userId: req.user._id,
      websiteId: req.query?.websiteId || null
    });
    return res.status(200).json({
      success: true,
      connections
    });
  } catch (err) {
    return handleCustomApiError(err, res, next);
  }
}

/**
 * POST /api/integrations/custom-api
 */
export async function createCustomApiConnection(req, res, next) {
  try {
    const result = await customApiService.createConnection({
      userId: req.user._id,
      input: req.body || {}
    });
    return res.status(201).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleCustomApiError(err, res, next);
  }
}

/**
 * PATCH /api/integrations/custom-api/:connectionId
 */
export async function updateCustomApiConnection(req, res, next) {
  try {
    const result = await customApiService.updateConnection({
      userId: req.user._id,
      connectionId: req.params.connectionId,
      updates: req.body || {}
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleCustomApiError(err, res, next);
  }
}

/**
 * POST /api/integrations/custom-api/test
 * POST /api/integrations/custom-api/:connectionId/test
 */
export async function testCustomApiConnection(req, res, next) {
  try {
    const result = await customApiService.testConnection({
      userId: req.user._id,
      connectionId: req.params?.connectionId || req.body?.connectionId || null,
      input: req.body || {}
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleCustomApiError(err, res, next);
  }
}

/**
 * DELETE /api/integrations/custom-api/:connectionId
 */
export async function deleteCustomApiConnection(req, res, next) {
  try {
    const result = await customApiService.deleteConnection({
      userId: req.user._id,
      connectionId: req.params.connectionId
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleCustomApiError(err, res, next);
  }
}

/**
 * GET /api/articles/:websiteId/:articleId/custom-api-history
 */
export async function getCustomApiPublishHistory(req, res, next) {
  try {
    const result = await customApiService.listPublishHistory({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      articleId: req.params.articleId
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleCustomApiError(err, res, next);
  }
}

/**
 * POST /api/articles/:websiteId/:articleId/publish/custom-api
 * PUT|PATCH /api/articles/:websiteId/:articleId/publish/custom-api
 */
export async function publishArticleToCustomApi(req, res, next) {
  try {
    const body = req.body || {};
    const defaultMode = req.method === 'PUT' || req.method === 'PATCH' ? 'update' : 'auto';
    const result = await customApiService.publishArticle({
      userId: req.user._id,
      websiteId: req.params.websiteId,
      articleId: req.params.articleId,
      connectionId: body.connectionId,
      publishOptions: {
        title: body.title,
        contentHtml: body.contentHtml,
        slug: body.slug,
        excerpt: body.excerpt,
        seoTitle: body.seoTitle,
        metaDescription: body.metaDescription,
        focusKeyword: body.focusKeyword,
        featuredImageUrl: body.featuredImageUrl,
        publishStatus: body.publishStatus || 'published',
        mode: body.mode || defaultMode,
        publishAsNewPost: Boolean(body.publishAsNewPost),
        idempotencyKey: body.idempotencyKey || req.headers['idempotency-key'] || null
      }
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleCustomApiError(err, res, next);
  }
}
