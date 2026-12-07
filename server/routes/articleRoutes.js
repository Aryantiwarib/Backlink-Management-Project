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
  getWordPressPublishHistory,
  publishArticleToWordPress
} from '../controllers/articleController.js';

const router = express.Router();

router.get('/credits/balance', getArticleImageCreditsBalance);
router.post('/:websiteId/generate', generateArticle);
router.get('/:websiteId', listArticles);
router.get('/:websiteId/:articleId/pdf', downloadArticlePdf);
router.get('/:websiteId/:articleId', getArticleDetails);
router.patch('/:websiteId/:articleId', updateArticle);
router.delete('/:websiteId/:articleId', deleteArticle);
router.post('/:websiteId/:articleId/generate-images', generateArticleImages);
router.post('/:websiteId/:articleId/generate-metadata', generateArticleMetadata);
router.post('/:websiteId/:articleId/validate', validateArticle);
router.post('/:websiteId/:articleId/preview', previewArticle);
router.get('/:websiteId/:articleId/wordpress-history', getWordPressPublishHistory);
router.post('/:websiteId/:articleId/publish/wordpress', publishArticleToWordPress);

export default router;
