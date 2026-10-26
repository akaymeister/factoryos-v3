'use strict';

const express = require('express');
const { login, getSessionPayload, changePassword, updateUserLocale } = require('../services/authService');
const { logActivity } = require('../services/activityLogService');
const { requireAuth } = require('../middleware/requireAuth');

const router = express.Router();

router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Kullanıcı adı ve şifre gerekli' });
  }

  const result = await login(username, password, { ipAddress: req.ip });
  if (!result.ok) {
    return res.status(401).json({ error: result.code });
  }

  req.session.userId = result.user.id;
  req.session.roleSlug = result.user.roleSlug;
  return res.json(result);
});

router.post('/logout', requireAuth, async (req, res) => {
  const userId = req.session.userId;
  await logActivity({
    userId,
    action: 'AUTH_LOGOUT',
    moduleKey: 'core',
    summary: 'Oturum kapatıldı',
    ipAddress: req.ip
  });
  req.session.destroy(() => {
    res.clearCookie('fos.sid');
    res.json({ ok: true });
  });
});

router.get('/me', requireAuth, async (req, res) => {
  const payload = await getSessionPayload(req.session.userId);
  if (!payload) {
    return res.status(401).json({ error: 'UNAUTHORIZED' });
  }
  res.json(payload);
});

router.patch('/locale', requireAuth, async (req, res) => {
  const { locale } = req.body || {};
  if (!locale) {
    return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'locale required' });
  }

  const result = await updateUserLocale(req.session.userId, locale);
  if (!result.ok) {
    const status = result.code === 'VALIDATION_ERROR' ? 400 : 401;
    return res.status(status).json({ error: result.code });
  }

  res.json({ ok: true, preferredLocale: result.preferredLocale });
});

router.post('/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'VALIDATION', message: 'Mevcut ve yeni şifre gerekli' });
  }

  const result = await changePassword(
    req.session.userId,
    currentPassword,
    newPassword,
    { ipAddress: req.ip }
  );

  if (!result.ok) {
    const status = result.code === 'CURRENT_PASSWORD_INVALID' ? 401 : 400;
    return res.status(status).json({ error: result.code });
  }

  res.json({ ok: true });
});

module.exports = router;
