import express from 'express';
import {
  listCustomApiConnections,
  createCustomApiConnection,
  updateCustomApiConnection,
  testCustomApiConnection,
  deleteCustomApiConnection
} from '../controllers/customApiController.js';

const router = express.Router();

router.get('/', listCustomApiConnections);
router.post('/test', testCustomApiConnection);
router.post('/', createCustomApiConnection);
router.post('/:connectionId/test', testCustomApiConnection);
router.patch('/:connectionId', updateCustomApiConnection);
router.delete('/:connectionId', deleteCustomApiConnection);

export default router;
