import express from 'express';
import {
  listWordPressConnections,
  testWordPressConnection,
  createWordPressConnection,
  updateWordPressConnection,
  deleteWordPressConnection
} from '../controllers/wordpressController.js';

const router = express.Router();

router.get('/', listWordPressConnections);
router.post('/test', testWordPressConnection);
router.post('/', createWordPressConnection);
router.post('/:connectionId/test', testWordPressConnection);
router.patch('/:connectionId', updateWordPressConnection);
router.delete('/:connectionId', deleteWordPressConnection);

export default router;
