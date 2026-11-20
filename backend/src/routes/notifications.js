import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  getUserNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
} from '../services/notificationService.js';

const router = express.Router();

router.use(authenticate);

// -----------------------------------------------------------
// GET /api/v1/notifications
// -----------------------------------------------------------
router.get('/', async (req, res) => {
  const unreadOnly = req.query.unreadOnly === 'true';
  const limit = parseInt(req.query.limit, 10) || 20;

  const result = await getUserNotifications(req.user.id, { unreadOnly, limit });
  return res.json(result);
});

// -----------------------------------------------------------
// POST /api/v1/notifications/:id/read
// -----------------------------------------------------------
router.post('/:id/read', async (req, res) => {
  const { id } = req.params;
  await markNotificationAsRead(id, req.user.id);
  return res.json({ success: true });
});

// -----------------------------------------------------------
// POST /api/v1/notifications/read-all
// -----------------------------------------------------------
router.post('/read-all', async (req, res) => {
  await markAllNotificationsAsRead(req.user.id);
  return res.json({ success: true });
});

export default router;
