'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const {
  listNotificationsForUser,
  countUnreadForUser,
  markNotificationRead,
  markAllNotificationsRead,
  clearAllNotificationsForUser,
  DEFAULT_LIMIT
} = require('../services/notificationService');

const router = express.Router();

router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const userId = req.session.userId;
    const limit = req.query.limit ? Number(req.query.limit) : DEFAULT_LIMIT;
    const [notifications, unreadCount] = await Promise.all([
      listNotificationsForUser(userId, { limit }),
      countUnreadForUser(userId)
    ]);
    res.json({ notifications, unreadCount });
  } catch (err) {
    res.status(500).json({ error: 'NOTIFICATIONS_LIST_ERROR', message: err.message });
  }
});

router.post('/read-all', async (req, res) => {
  try {
    const result = await markAllNotificationsRead(req.session.userId);
    res.json({ ...result, unreadCount: 0 });
  } catch (err) {
    res.status(500).json({ error: 'NOTIFICATIONS_READ_ALL_ERROR', message: err.message });
  }
});

router.post('/clear-all', async (req, res) => {
  try {
    const result = await clearAllNotificationsForUser(req.session.userId);
    res.json({ ...result, unreadCount: 0, notifications: [] });
  } catch (err) {
    res.status(500).json({ error: 'NOTIFICATIONS_CLEAR_ALL_ERROR', message: err.message });
  }
});

router.post('/:id/read', async (req, res) => {
  try {
    const notification = await markNotificationRead(req.session.userId, req.params.id);
    if (!notification) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Bildirim bulunamadı' });
    }
    const unreadCount = await countUnreadForUser(req.session.userId);
    res.json({ notification, unreadCount });
  } catch (err) {
    res.status(500).json({ error: 'NOTIFICATION_READ_ERROR', message: err.message });
  }
});

module.exports = router;
