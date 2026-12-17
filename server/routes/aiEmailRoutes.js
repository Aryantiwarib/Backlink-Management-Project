import express from 'express';
import {
  generateEmail,
  modifyEmail,
  saveDraft,
  listDrafts,
  getDraft,
  deleteDraft
} from '../controllers/aiEmailController.js';
import { ensureAuthenticated } from '../middleware/authMiddleware.js';
import { aiGenerationLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();

// All AI Email Generation and Studio routes require authentication
router.use(ensureAuthenticated);

// AI Generation & Modification
router.post('/generate', aiGenerationLimiter, generateEmail);
router.post('/modify', aiGenerationLimiter, modifyEmail);

// Drafts Management CRUD
router.post('/drafts', saveDraft);
router.get('/drafts', listDrafts);
router.get('/drafts/:draftId', getDraft);
router.delete('/drafts/:draftId', deleteDraft);

export default router;
