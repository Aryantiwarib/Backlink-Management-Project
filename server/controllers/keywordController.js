import { keywordResearchService } from '../services/keywords/keywordResearchService.js';

function handleKeywordError(err, res, next) {
  if (err && typeof err.status === 'number' && err.status >= 400 && err.status <= 504) {
    return res.status(err.status).json({
      success: false,
      code: err.code || 'KEYWORD_RESEARCH_ERROR',
      message: err.message,
      ...(err.missingEnvVars ? { missingEnvVars: err.missingEnvVars } : {}),
      ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
      ...(err.upstreamStatusCode ? { upstreamStatusCode: err.upstreamStatusCode } : {})
    });
  }
  return next(err);
}

/**
 * GET /api/keywords/status
 */
export function getKeywordStatus(req, res, next) {
  try {
    const data = keywordResearchService.getOptionsAndStatus();
    return res.status(200).json({
      success: true,
      ...data
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/keywords/:websiteId/research
 */
export async function runKeywordResearch(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const {
      seedKeywords,
      country = 'US',
      language = 'en',
      limit = 50,
      forceRefresh = false
    } = req.body || {};

    const result = await keywordResearchService.researchKeywords({
      userId,
      websiteId,
      seedKeywords,
      country,
      language,
      limit,
      forceRefresh: Boolean(forceRefresh)
    });

    return res.status(200).json({
      success: true,
      cached: result.cached,
      cacheSource: result.cacheSource,
      research: result.research
    });
  } catch (err) {
    return handleKeywordError(err, res, next);
  }
}

/**
 * GET /api/keywords/:websiteId/history
 */
export async function getKeywordHistory(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;
    const { page, limit } = req.query;

    const result = await keywordResearchService.getHistory({
      userId,
      websiteId,
      page,
      limit
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleKeywordError(err, res, next);
  }
}

/**
 * GET /api/keywords/:websiteId/research/:researchId
 */
export async function getKeywordResearchDetails(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, researchId } = req.params;

    const research = await keywordResearchService.getResearchById({
      userId,
      websiteId,
      researchId,
      filters: req.query
    });

    return res.status(200).json({
      success: true,
      research
    });
  } catch (err) {
    return handleKeywordError(err, res, next);
  }
}

/**
 * DELETE /api/keywords/:websiteId/research/:researchId
 */
export async function deleteKeywordResearch(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, researchId } = req.params;

    const result = await keywordResearchService.deleteResearch({
      userId,
      websiteId,
      researchId
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleKeywordError(err, res, next);
  }
}

/**
 * POST /api/keywords/:websiteId/research/:researchId/save
 */
export async function toggleSavedKeywords(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, researchId } = req.params;
    const { keywords, keyword, isSaved = true } = req.body || {};

    const result = await keywordResearchService.setKeywordSavedState({
      userId,
      websiteId,
      researchId,
      keywords: keywords || (keyword ? [keyword] : []),
      isSaved: Boolean(isSaved)
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleKeywordError(err, res, next);
  }
}

/**
 * GET /api/keywords/:websiteId/saved
 */
export async function getSavedKeywords(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;

    const keywords = await keywordResearchService.getSavedKeywords({
      userId,
      websiteId,
      filters: req.query
    });

    return res.status(200).json({
      success: true,
      total: keywords.length,
      keywords
    });
  } catch (err) {
    return handleKeywordError(err, res, next);
  }
}

/**
 * DELETE /api/keywords/:websiteId/saved
 */
export async function removeSavedKeyword(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId } = req.params;
    const keyword = req.body?.keyword || req.query?.keyword;
    const researchId = req.body?.researchId || req.query?.researchId || null;

    const result = await keywordResearchService.removeSavedKeywordEverywhere({
      userId,
      websiteId,
      keyword,
      researchId
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    return handleKeywordError(err, res, next);
  }
}
