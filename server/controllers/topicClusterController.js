import { topicClusterService } from '../services/keywords/topicClusterService.js';

function handleClusterError(err, res, next) {
  if (err && typeof err.status === 'number' && err.status >= 400 && err.status <= 504) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'TOPIC_CLUSTER_ERROR',
      message: err.message,
      ...(err.existingCluster ? { existingCluster: err.existingCluster } : {})
    });
  }
  return next(err);
}

/**
 * GET /api/clusters/:websiteId
 */
export async function listTopicClusters(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;
    const clusters = await topicClusterService.listClusters({ userId, websiteId });
    return res.status(200).json({
      success: true,
      total: clusters.length,
      clusters
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}

/**
 * POST /api/clusters/:websiteId
 */
export async function createTopicCluster(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;
    const {
      name,
      primaryKeyword,
      secondaryKeywords = [],
      pillarTopic = {},
      supportingTopics = [],
      confirmDuplicate = false
    } = req.body || {};

    const cluster = await topicClusterService.createCluster({
      userId,
      websiteId,
      name,
      primaryKeyword,
      secondaryKeywords,
      pillarTopic,
      supportingTopics,
      confirmDuplicate: Boolean(confirmDuplicate)
    });

    return res.status(201).json({
      success: true,
      cluster
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}

/**
 * GET /api/clusters/:websiteId/:clusterId
 */
export async function getTopicClusterDetails(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, clusterId } = req.params;
    const cluster = await topicClusterService.getClusterById({
      userId,
      websiteId,
      clusterId
    });
    return res.status(200).json({
      success: true,
      cluster
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}

/**
 * PATCH /api/clusters/:websiteId/:clusterId
 */
export async function updateTopicCluster(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, clusterId } = req.params;
    const { confirmDuplicate = false, ...updates } = req.body || {};

    const cluster = await topicClusterService.updateCluster({
      userId,
      websiteId,
      clusterId,
      updates,
      confirmDuplicate: Boolean(confirmDuplicate)
    });

    return res.status(200).json({
      success: true,
      cluster
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}

/**
 * DELETE /api/clusters/:websiteId/:clusterId
 */
export async function deleteTopicCluster(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, clusterId } = req.params;
    const result = await topicClusterService.deleteCluster({
      userId,
      websiteId,
      clusterId
    });
    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}

/**
 * POST /api/clusters/:websiteId/:clusterId/keywords
 */
export async function addClusterKeywords(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, clusterId } = req.params;
    const { keywords, keyword } = req.body || {};

    const result = await topicClusterService.addKeywordsToCluster({
      userId,
      websiteId,
      clusterId,
      keywords: keywords || (keyword ? [keyword] : [])
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}

/**
 * DELETE /api/clusters/:websiteId/:clusterId/keywords
 */
export async function removeClusterKeyword(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, clusterId } = req.params;
    const keyword = req.body?.keyword || req.query?.keyword;

    const result = await topicClusterService.removeKeywordFromCluster({
      userId,
      websiteId,
      clusterId,
      keyword
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}

/**
 * POST /api/clusters/:websiteId/ai-group
 */
export async function aiGroupKeywords(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;
    const {
      keywords = [],
      researchId = null,
      save = false,
      confirmDuplicate = false,
      targetClusterCount = null
    } = req.body || {};

    const result = await topicClusterService.aiGroupKeywords({
      userId,
      websiteId,
      keywords,
      researchId,
      save: Boolean(save),
      confirmDuplicate: Boolean(confirmDuplicate),
      targetClusterCount
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleClusterError(err, res, next);
  }
}
