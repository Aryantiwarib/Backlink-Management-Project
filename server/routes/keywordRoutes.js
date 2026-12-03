import express from 'express';
import {
  getKeywordStatus,
  runKeywordResearch,
  getKeywordHistory,
  getKeywordResearchDetails,
  deleteKeywordResearch,
  toggleSavedKeywords,
  getSavedKeywords,
  removeSavedKeyword
} from '../controllers/keywordController.js';

const router = express.Router();

router.get('/status', getKeywordStatus);
router.post('/:websiteId/research', runKeywordResearch);
router.get('/:websiteId/history', getKeywordHistory);
router.get('/:websiteId/research/:researchId', getKeywordResearchDetails);
router.delete('/:websiteId/research/:researchId', deleteKeywordResearch);
router.post('/:websiteId/research/:researchId/save', toggleSavedKeywords);
router.get('/:websiteId/saved', getSavedKeywords);
router.delete('/:websiteId/saved', removeSavedKeyword);

export default router;
