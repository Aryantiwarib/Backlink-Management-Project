import { wordpressConnectionService } from '../services/wordpress/wordpressConnectionService.js';

function handleWordPressError(err, res, next) {
  if (err?.status) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'WORDPRESS_CONNECTION_ERROR',
      message: err.message
    });
  }
  if (err?.code === 11000) {
    return res.status(409).json({
      success: false,
      code: 'WP_DUPLICATE_CONNECTION',
      message: 'A WordPress connection already exists for this website URL.'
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
 * GET /api/integrations/wordpress
 */
export async function listWordPressConnections(req, res, next) {
  try {
    const connections = await wordpressConnectionService.listConnections({
      userId: req.user._id,
      websiteId: req.query?.websiteId || null
    });
    return res.status(200).json({
      success: true,
      connections
    });
  } catch (err) {
    return handleWordPressError(err, res, next);
  }
}

/**
 * POST /api/integrations/wordpress/test
 * Tests draft credentials OR a saved connectionId without exposing decrypted credentials.
 */
export async function testWordPressConnection(req, res, next) {
  try {
    const result = await wordpressConnectionService.testConnection({
      userId: req.user._id,
      connectionId: req.body?.connectionId || req.params?.connectionId || null,
      websiteUrl: req.body?.websiteUrl || '',
      wordpressUsername: req.body?.wordpressUsername || '',
      applicationPassword: req.body?.applicationPassword || ''
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleWordPressError(err, res, next);
  }
}

/**
 * POST /api/integrations/wordpress
 */
export async function createWordPressConnection(req, res, next) {
  try {
    const {
      websiteId = null,
      connectionName = '',
      websiteUrl = '',
      wordpressUsername = '',
      applicationPassword = '',
      runTest = true
    } = req.body || {};

    const result = await wordpressConnectionService.createConnection({
      userId: req.user._id,
      websiteId,
      connectionName,
      websiteUrl,
      wordpressUsername,
      applicationPassword,
      runTest: runTest !== false
    });

    return res.status(201).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleWordPressError(err, res, next);
  }
}

/**
 * PATCH /api/integrations/wordpress/:connectionId
 */
export async function updateWordPressConnection(req, res, next) {
  try {
    const { connectionId } = req.params;
    const { runTest = false, ...updates } = req.body || {};

    const result = await wordpressConnectionService.updateConnection({
      userId: req.user._id,
      connectionId,
      updates,
      runTest: Boolean(runTest)
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleWordPressError(err, res, next);
  }
}

/**
 * DELETE /api/integrations/wordpress/:connectionId
 */
export async function deleteWordPressConnection(req, res, next) {
  try {
    const { connectionId } = req.params;
    const result = await wordpressConnectionService.deleteConnection({
      userId: req.user._id,
      connectionId
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleWordPressError(err, res, next);
  }
}
