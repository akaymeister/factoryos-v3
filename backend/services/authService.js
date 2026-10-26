'use strict';

const bcrypt = require('bcrypt');
const { query } = require('../config/db');
const { listUserPermissionKeys, getUserContext } = require('./permissionResolver');
const { logActivity } = require('./activityLogService');

async function findByUsername(username) {
  const rows = await query(
    `SELECT u.*, r.slug AS role_slug
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.username = :username
     LIMIT 1`,
    { username }
  );
  return rows[0] || null;
}

async function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

async function login(username, password, meta = {}) {
  const user = await findByUsername(username);
  if (!user) {
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  if (!user.is_active) {
    return { ok: false, code: 'USER_INACTIVE' };
  }

  await query(
    'UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = :id',
    { id: user.id }
  );

  await logActivity({
    userId: user.id,
    action: 'AUTH_LOGIN',
    moduleKey: 'core',
    summary: `Oturum açıldı: ${user.username}`,
    ipAddress: meta.ipAddress
  });

  const perms = await listUserPermissionKeys(user.id);
  return {
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.full_name,
      preferredLocale: user.preferred_locale,
      roleSlug: user.role_slug,
      isSuperAdmin: perms.isSuperAdmin,
      mustChangePassword: Boolean(user.must_change_password)
    },
    permissions: perms.keys
  };
}

async function getSessionPayload(userId) {
  const ctx = await getUserContext(userId);
  if (!ctx || !ctx.is_active) return null;
  const perms = await listUserPermissionKeys(userId);
  return {
    user: {
      id: ctx.id,
      username: ctx.username,
      displayName: ctx.full_name,
      preferredLocale: ctx.preferred_locale,
      roleSlug: ctx.role_slug,
      isSuperAdmin: perms.isSuperAdmin,
      mustChangePassword: Boolean(ctx.must_change_password)
    },
    permissions: perms.keys
  };
}

const SUPPORTED_LOCALES = ['tr', 'en', 'ru', 'uz'];

async function updateUserLocale(userId, locale) {
  if (!locale || !SUPPORTED_LOCALES.includes(locale)) {
    return { ok: false, code: 'VALIDATION_ERROR' };
  }

  const rows = await query(
    'SELECT id, is_active FROM users WHERE id = :userId LIMIT 1',
    { userId }
  );
  if (!rows.length || !rows[0].is_active) {
    return { ok: false, code: 'UNAUTHORIZED' };
  }

  await query(
    'UPDATE users SET preferred_locale = :locale WHERE id = :userId',
    { locale, userId }
  );

  return { ok: true, preferredLocale: locale };
}

async function changePassword(userId, currentPassword, newPassword, meta = {}) {
  const rows = await query(
    'SELECT id, username, password_hash, is_active FROM users WHERE id = :userId LIMIT 1',
    { userId }
  );
  if (!rows.length || !rows[0].is_active) {
    return { ok: false, code: 'UNAUTHORIZED' };
  }

  const user = rows[0];
  if (!currentPassword || !newPassword) {
    return { ok: false, code: 'VALIDATION' };
  }

  const valid = await verifyPassword(currentPassword, user.password_hash);
  if (!valid) {
    return { ok: false, code: 'CURRENT_PASSWORD_INVALID' };
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await query(
    'UPDATE users SET password_hash = :passwordHash, must_change_password = 0 WHERE id = :userId',
    { passwordHash, userId }
  );

  await logActivity({
    userId,
    action: 'USER_PASSWORD_CHANGED',
    entityType: 'user',
    entityId: String(userId),
    moduleKey: 'core',
    summary: `Şifre değiştirildi: ${user.username}`,
    ipAddress: meta.ipAddress
  });

  return { ok: true };
}

module.exports = {
  login,
  getSessionPayload,
  findByUsername,
  changePassword,
  updateUserLocale,
  SUPPORTED_LOCALES
};
