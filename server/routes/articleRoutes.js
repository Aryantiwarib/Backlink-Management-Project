import express from 'express';
import {
  getArticleImageCreditsBalance,
  generateArticle,
  listArticles,
  getArticleDetails,
  updateArticle,
  deleteArticle,
  generateArticleImages,
  generateArticleMetadata,
  validateArticle,
  previewArticle,
  downloadArticlePdf,
  exportArticle,
  getWordPressPublishHistory,
  publishArticleToWordPress,
  listWebsiteSchedules,
  getArticleSchedules,
  scheduleArticlePublication,
  updateArticleSchedule,
  cancelArticleSchedule,
  retryArticleSchedule
} from '../controllers/articleController.js';
import {
  getCustomApiPublishHistory,
  publishArticleToCustomApi
} from '../controllers/customApiController.js';
import {
  aiGenerationLimiter,
  aiImageLimiter,
  exportLimiter
} from '../middleware/rateLimiter.js';

const router = express.Router();

router.get('/credits/balance', getArticleImageCreditsBalance);
router.post('/:websiteId/generate', aiGenerationLimiter, generateArticle);
router.get('/:websiteId/schedules', listWebsiteSchedules);
router.get('/:websiteId', listArticles);
router.get('/:websiteId/:articleId/schedules', getArticleSchedules);
router.post('/:websiteId/:articleId/schedule', scheduleArticlePublication);
router.patch('/:websiteId/:articleId/schedules/:scheduleId', updateArticleSchedule);
router.post('/:websiteId/:articleId/schedules/:scheduleId/cancel', cancelArticleSchedule);
router.post('/:websiteId/:articleId/schedules/:scheduleId/retry', retryArticleSchedule);
router.get('/:websiteId/:articleId/pdf', exportLimiter, downloadArticlePdf);
router.get('/:websiteId/:articleId/export', exportLimiter, exportArticle);
router.get('/:websiteId/:articleId', getArticleDetails);
router.patch('/:websiteId/:articleId', updateArticle);
router.delete('/:websiteId/:articleId', deleteArticle);
router.post('/:websiteId/:articleId/generate-images', aiImageLimiter, generateArticleImages);
router.post('/:websiteId/:articleId/generate-metadata', aiGenerationLimiter, generateArticleMetadata);
router.post('/:websiteId/:articleId/validate', validateArticle);
router.post('/:websiteId/:articleId/preview', previewArticle);
router.get('/:websiteId/:articleId/wordpress-history', getWordPressPublishHistory);
router.post('/:websiteId/:articleId/publish/wordpress', publishArticleToWordPress);
router.get('/:websiteId/:articleId/custom-api-history', getCustomApiPublishHistory);
router.post('/:websiteId/:articleId/publish/custom-api', publishArticleToCustomApi);
router.put('/:websiteId/:articleId/publish/custom-api', publishArticleToCustomApi);
router.patch('/:websiteId/:articleId/publish/custom-api', publishArticleToCustomApi);

export default router;
