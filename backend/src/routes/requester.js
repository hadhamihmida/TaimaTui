import express from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import { state } from '../db/store.js';

const router = express.Router();

router.use(authenticate, requireRole('REQUESTER'));

router.get('/dashboard', (req, res) => {
  const byStatus = {};
  const byProject = {};

  for (const request of state.vendorRequests) {
    byStatus[request.status] = (byStatus[request.status] || 0) + 1;
    byProject[request.projectId] = (byProject[request.projectId] || 0) + 1;
  }

  return res.json({ byStatus, byProject, requester: req.user });
});

router.get('/requests', (req, res) => {
  const requests = state.vendorRequests.filter((entry) => {
    if (!req.user.projectScope.includes(entry.projectId)) {
      return false;
    }

    if (req.query.status && entry.status !== req.query.status) {
      return false;
    }

    if (req.query.projectId && entry.projectId !== req.query.projectId) {
      return false;
    }

    return true;
  });

  return res.json({ requests });
});

export default router;
