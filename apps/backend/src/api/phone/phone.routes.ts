import { Router } from 'express';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import {
  activateTask, cancelCode, createCode, endFromComputer, endFromPhone, getCode, getSession, getTaskDevice, listWorkers, previewCode,
  recordActivity, refreshSession, startSession, takeTaskBack, verifyCode,
} from './phone.controller.js';

/** GH-1392. A phone session reaches a route only if phone-session.service.ts (backend-core) lists it. */
const router = Router();

// Before a phone session exists: the code, password check or phone cookie is the credential.
router.post('/codes/preview', previewCode);
router.post('/codes/verify', verifyCode);
router.post('/sessions/start', startSession);
router.post('/sessions/refresh', refreshSession);

// From a signed-in computer. authenticateToken refuses phone sessions here.
router.get('/workers', authenticateToken, listWorkers);
router.post('/codes', authenticateToken, createCode);
router.get('/codes/:id', authenticateToken, getCode);
router.post('/codes/:id/cancel', authenticateToken, cancelCode);
router.post('/sessions/:id/end', authenticateToken, endFromComputer);
router.post('/tasks/take-back', authenticateToken, takeTaskBack);
router.get('/tasks/:taskType/:taskId', authenticateToken, getTaskDevice);

// From a phone session.
router.get('/session', authenticateToken, getSession);
router.post('/session/activity', authenticateToken, recordActivity);
router.post('/session/end', authenticateToken, endFromPhone);
router.post('/tasks/activate', authenticateToken, activateTask);

export default router;
