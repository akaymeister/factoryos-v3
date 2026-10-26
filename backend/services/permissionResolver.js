'use strict';

const { query } = require('../config/db');

/**
 * Permission çözümleme sırası (Gate 0 spec):
 * 1. super_admin → tam yetki
 * 2. role_permissions
 * 3. position_permissions (employees.position_id)
 * 4. user_permissions
 */
async function getUserContext(userId) {
  const rows = await query(
    `SELECT u.id, u.username, u.full_name, u.preferred_locale, u.is_active,
            u.must_change_password,
            r.id AS role_id, r.slug AS role_slug, r.name AS role_name,
            e.position_id
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN employees e ON e.user_id = u.id AND e.is_active = 1
     WHERE u.id = :userId
     LIMIT 1`,
    { userId }
  );
  return rows[0] || null;
}

async function listUserPermissionKeys(userId) {
  const ctx = await getUserContext(userId);
  if (!ctx || !ctx.is_active) return { keys: [], isSuperAdmin: false };

  if (ctx.role_slug === 'super_admin') {
    const all = await query('SELECT perm_key FROM permissions ORDER BY perm_key');
    return { keys: all.map((r) => r.perm_key), isSuperAdmin: true };
  }

  const keys = new Set();

  const rolePerms = await query(
    `SELECT p.perm_key
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = :roleId`,
    { roleId: ctx.role_id }
  );
  rolePerms.forEach((r) => keys.add(r.perm_key));

  if (ctx.position_id) {
    const posPerms = await query(
      `SELECT p.perm_key
       FROM position_permissions pp
       INNER JOIN permissions p ON p.id = pp.permission_id
       WHERE pp.position_id = :positionId`,
      { positionId: ctx.position_id }
    );
    posPerms.forEach((r) => keys.add(r.perm_key));
  }

  const userPerms = await query(
    `SELECT p.perm_key
     FROM user_permissions up
     INNER JOIN permissions p ON p.id = up.permission_id
     WHERE up.user_id = :userId`,
    { userId }
  );
  userPerms.forEach((r) => keys.add(r.perm_key));

  return { keys: [...keys].sort(), isSuperAdmin: false };
}

async function userHasPermission(userId, permKey) {
  const { keys, isSuperAdmin } = await listUserPermissionKeys(userId);
  if (isSuperAdmin) return true;
  return keys.includes(permKey);
}

async function userHasAnyPermission(userId, permKeys = []) {
  if (!permKeys.length) return true;
  const { keys, isSuperAdmin } = await listUserPermissionKeys(userId);
  if (isSuperAdmin) return true;
  return permKeys.some((k) => keys.includes(k));
}

async function userHasAllPermissions(userId, permKeys = []) {
  if (!permKeys.length) return true;
  const { keys, isSuperAdmin } = await listUserPermissionKeys(userId);
  if (isSuperAdmin) return true;
  return permKeys.every((k) => keys.includes(k));
}

async function evaluateRequired(userId, required = [], mode = 'any') {
  if (!required.length) return true;
  if (mode === 'all') return userHasAllPermissions(userId, required);
  return userHasAnyPermission(userId, required);
}

module.exports = {
  getUserContext,
  listUserPermissionKeys,
  userHasPermission,
  userHasAnyPermission,
  userHasAllPermissions,
  evaluateRequired
};
