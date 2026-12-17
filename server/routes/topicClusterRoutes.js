import express from 'express';
import {
  listTopicClusters,
  createTopicCluster,
  getTopicClusterDetails,
  updateTopicCluster,
  deleteTopicCluster,
  addClusterKeywords,
  removeClusterKeyword,
  aiGroupKeywords
} from '../controllers/topicClusterController.js';
import { aiGenerationLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();

router.get('/:websiteId', listTopicClusters);
router.post('/:websiteId', createTopicCluster);
router.post('/:websiteId/ai-group', aiGenerationLimiter, aiGroupKeywords);
router.get('/:websiteId/:clusterId', getTopicClusterDetails);
router.patch('/:websiteId/:clusterId', updateTopicCluster);
router.delete('/:websiteId/:clusterId', deleteTopicCluster);
router.post('/:websiteId/:clusterId/keywords', addClusterKeywords);
router.delete('/:websiteId/:clusterId/keywords', removeClusterKeyword);

export default router;
