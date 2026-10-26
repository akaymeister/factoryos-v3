'use strict';

const bcrypt = require('bcrypt');
const { query, withTransaction } = require('../config/db');
const { logActivity } = require('./activityLogService');
const { getUserById } = require('./adminCatalogService');

class UserAdminError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function roleExists(roleId) {
  const rows = await query('SELECT id, slug FROM roles WHERE id = :roleId LIMIT 1', { roleId });
  return rows[0] || null;
}

async function countActiveSuperAdmins(excludeUserId = null) {
  let sql = `
    SELECT COUNT(*) AS c
    FROM users u
    INNER JOIN roles r ON r.id = u.role_id
    WHERE r.slug = 'super_admin' AND u.is_active = 1
  `;
  const params = {};
  if (excludeUserId) {
    sql += ' AND u.id != :excludeUserId';
    params.excludeUserId = excludeUserId;
  }
  const rows = await query(sql, params);
  return Number(rows[0]?.c || 0);
}

async function createUser(input, actorUserId, meta = {}) {
  const username = String(input.username || '').trim();
  const displayName = String(input.displayName || '').trim();
  const email = input.email != null && String(input.email).trim() !== '' ? String(input.email).trim() : null;
  const roleId = Number(input.roleId);
  const password = String(input.password || '');
  const mustChangePassword = Boolean(input.mustChangePassword);
  const linkedEmployeeId = input.linkedEmployeeId != null ? Number(input.linkedEmployeeId) : null;

  if (!username) throw new UserAdminError('VALIDATION', 'Kullanıcı adı gerekli');
  if (!displayName) throw new UserAdminError('VALIDATION', 'Görünen ad gerekli');
  if (!Number.isInteger(roleId) || roleId < 1) throw new UserAdminError('VALIDATION', 'Geçerli rol gerekli');
  if (!password) throw new UserAdminError('VALIDATION', 'Şifre gerekli');

  const role = await roleExists(roleId);
  if (!role) throw new UserAdminError('VALIDATION', 'Rol bulunamadı');

  const existing = await query('SELECT id FROM users WHERE username = :username LIMIT 1', { username });
  if (existing.length) throw new UserAdminError('USERNAME_EXISTS', 'Kullanıcı adı zaten kullanılıyor', 409);

  const passwordHash = await bcrypt.hash(password, 12);

  const userId = await withTransaction(async (conn) => {
    const [result] = await conn.query(
      `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active, must_change_password)
       VALUES (?, ?, ?, ?, ?, 'tr', 1, ?)`,
      [username, email, passwordHash, displayName, roleId, mustChangePassword ? 1 : 0]
    );
    const newId = result.insertId;

    if (linkedEmployeeId && Number.isInteger(linkedEmployeeId) && linkedEmployeeId > 0) {
      const [empRows] = await conn.query(
        'SELECT id, user_id FROM hr_employees WHERE id = ? AND employment_status = \'active\' LIMIT 1',
        [linkedEmployeeId]
      );
      if (!empRows.length) {
        throw new UserAdminError('VALIDATION', 'Personel bulunamadı');
      }
      if (empRows[0].user_id && Number(empRows[0].user_id) !== Number(newId)) {
        throw new UserAdminError('VALIDATION', 'Personel başka kullanıcıya bağlı');
      }
      await conn.query('UPDATE hr_employees SET user_id = ? WHERE id = ?', [newId, linkedEmployeeId]);
    }

    return newId;
  });

  await logActivity({
    userId: actorUserId,
    action: 'USER_CREATED',
    entityType: 'user',
    entityId: String(userId),
    moduleKey: 'admin',
    summary: `Kullanıcı oluşturuldu: ${username}`,
    metadata: { username, roleId, roleSlug: role.slug, mustChangePassword },
    ipAddress: meta.ipAddress
  });

  return getUserById(userId);
}

async function updateUserStatus(userId, input, actorUserId, meta = {}) {
  const targetId = Number(userId);
  if (!Number.isInteger(targetId) || targetId < 1) {
    throw new UserAdminError('VALIDATION', 'Geçersiz kullanıcı id');
  }

  if (Number(actorUserId) === targetId && input.isActive === false) {
    throw new UserAdminError('CANNOT_DISABLE_SELF', 'Kendi kullanıcınızı pasifleştiremezsiniz', 403);
  }

  const rows = await query(
    `SELECT u.id, u.username, u.is_active, r.slug AS role_slug
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id = :targetId
     LIMIT 1`,
    { targetId }
  );
  if (!rows.length) throw new UserAdminError('NOT_FOUND', 'Kullanıcı bulunamadı', 404);

  const target = rows[0];
  const isActive = Boolean(input.isActive);
  const reason = input.reason != null && String(input.reason).trim() !== '' ? String(input.reason).trim() : null;
  const MIN_REASON_LENGTH = 10;

  if (!isActive && (!reason || reason.length < MIN_REASON_LENGTH)) {
    throw new UserAdminError(
      'REASON_REQUIRED',
      `Pasifleştirme için gerekçe en az ${MIN_REASON_LENGTH} karakter olmalı`,
      400
    );
  }

  if (!isActive && target.role_slug === 'super_admin') {
    const others = await countActiveSuperAdmins(targetId);
    if (others === 0) {
      throw new UserAdminError(
        'LAST_SUPER_ADMIN',
        'Son aktif süper yönetici pasifleştirilemez',
        403
      );
    }
  }

  if (isActive) {
    await query(
      `UPDATE users
       SET is_active = 1,
           archived_at = NULL,
           archived_by = NULL,
           archive_reason = NULL
       WHERE id = :targetId`,
      { targetId }
    );
  } else {
    await query(
      `UPDATE users
       SET is_active = 0,
           archived_at = UTC_TIMESTAMP(),
           archived_by = :actorUserId,
           archive_reason = :reason
       WHERE id = :targetId`,
      { targetId, actorUserId, reason }
    );
  }

  await logActivity({
    userId: actorUserId,
    action: 'USER_STATUS_CHANGED',
    entityType: 'user',
    entityId: String(targetId),
    moduleKey: 'admin',
    summary: `Kullanıcı durumu: ${target.username} → ${isActive ? 'aktif' : 'pasif'}`,
    metadata: { isActive, reason },
    ipAddress: meta.ipAddress
  });

  return getUserById(targetId);
}

async function resetUserPassword(userId, input, actorUserId, meta = {}) {
  const targetId = Number(userId);
  if (!Number.isInteger(targetId) || targetId < 1) {
    throw new UserAdminError('VALIDATION', 'Geçersiz kullanıcı id');
  }

  if (Number(actorUserId) === targetId) {
    throw new UserAdminError(
      'CANNOT_RESET_OWN_PASSWORD',
      'Kendi şifrenizi buradan sıfırlayamazsınız; şifre değiştirme ekranını kullanın',
      403
    );
  }

  const newPassword = String(input.newPassword || '');
  const mustChangePassword = Boolean(input.mustChangePassword);
  if (!newPassword) {
    throw new UserAdminError('VALIDATION', 'Yeni şifre gerekli');
  }

  const rows = await query(
    `SELECT u.id, u.username, r.slug AS role_slug
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id = :targetId
     LIMIT 1`,
    { targetId }
  );
  if (!rows.length) throw new UserAdminError('NOT_FOUND', 'Kullanıcı bulunamadı', 404);

  const target = rows[0];
  const passwordHash = await bcrypt.hash(newPassword, 12);

  await query(
    `UPDATE users
     SET password_hash = :passwordHash, must_change_password = :mustChangePassword
     WHERE id = :targetId`,
    { passwordHash, mustChangePassword: mustChangePassword ? 1 : 0, targetId }
  );

  await logActivity({
    userId: actorUserId,
    action: 'USER_PASSWORD_RESET',
    entityType: 'user',
    entityId: String(targetId),
    moduleKey: 'admin',
    summary: `Şifre sıfırlandı: ${target.username}`,
    metadata: { mustChangePassword },
    ipAddress: meta.ipAddress
  });

  return getUserById(targetId);
}

async function updateUser(userId, input, actorUserId, meta = {}) {
  const targetId = Number(userId);
  if (!Number.isInteger(targetId) || targetId < 1) {
    throw new UserAdminError('VALIDATION', 'Geçersiz kullanıcı id');
  }

  const displayName = String(input.displayName || '').trim();
  const email =
    input.email != null && String(input.email).trim() !== '' ? String(input.email).trim() : null;
  const roleId = Number(input.roleId);
  const hasLinkedEmployeeId = Object.prototype.hasOwnProperty.call(input, 'linkedEmployeeId');
  let linkedEmployeeId = null;
  if (hasLinkedEmployeeId) {
    if (input.linkedEmployeeId == null || input.linkedEmployeeId === '') {
      linkedEmployeeId = null;
    } else {
      linkedEmployeeId = Number(input.linkedEmployeeId);
      if (!Number.isInteger(linkedEmployeeId) || linkedEmployeeId < 1) {
        throw new UserAdminError('VALIDATION', 'Geçersiz personel id');
      }
    }
  }

  if (!displayName) throw new UserAdminError('VALIDATION', 'Görünen ad gerekli');
  if (!Number.isInteger(roleId) || roleId < 1) {
    throw new UserAdminError('VALIDATION', 'Geçerli rol gerekli');
  }

  const rows = await query(
    `SELECT u.id, u.username, u.email, u.full_name, u.role_id, u.is_active, r.slug AS role_slug
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id = :targetId
     LIMIT 1`,
    { targetId }
  );
  if (!rows.length) throw new UserAdminError('NOT_FOUND', 'Kullanıcı bulunamadı', 404);

  const target = rows[0];
  const newRole = await roleExists(roleId);
  if (!newRole) throw new UserAdminError('VALIDATION', 'Rol bulunamadı');

  if (
    target.role_slug === 'super_admin' &&
    target.is_active &&
    newRole.slug !== 'super_admin'
  ) {
    const others = await countActiveSuperAdmins(targetId);
    if (others === 0) {
      throw new UserAdminError(
        'LAST_SUPER_ADMIN',
        'Son aktif süper yönetici değiştirilemez',
        403
      );
    }
  }

  const empRows = await query(
    'SELECT id FROM hr_employees WHERE user_id = :targetId LIMIT 1',
    { targetId }
  );
  const currentEmployeeId = empRows[0]?.id ?? null;

  const changedFields = [];
  if (target.full_name !== displayName) changedFields.push('displayName');
  if ((target.email || null) !== email) changedFields.push('email');
  if (Number(target.role_id) !== roleId) changedFields.push('roleId');

  await withTransaction(async (conn) => {
    await conn.query(
      'UPDATE users SET full_name = ?, email = ?, role_id = ? WHERE id = ?',
      [displayName, email, roleId, targetId]
    );

    if (hasLinkedEmployeeId) {
      if (linkedEmployeeId === null) {
        if (currentEmployeeId != null) {
          await conn.query('UPDATE hr_employees SET user_id = NULL WHERE user_id = ?', [targetId]);
          changedFields.push('linkedEmployeeId');
        }
      } else if (Number(currentEmployeeId) !== linkedEmployeeId) {
        const [linkRows] = await conn.query(
          'SELECT id, user_id FROM hr_employees WHERE id = ? AND employment_status = \'active\' LIMIT 1',
          [linkedEmployeeId]
        );
        if (!linkRows.length) {
          throw new UserAdminError('VALIDATION', 'Personel bulunamadı');
        }
        if (linkRows[0].user_id && Number(linkRows[0].user_id) !== targetId) {
          throw new UserAdminError('VALIDATION', 'Personel başka kullanıcıya bağlı');
        }
        await conn.query('UPDATE hr_employees SET user_id = NULL WHERE user_id = ?', [targetId]);
        await conn.query('UPDATE hr_employees SET user_id = ? WHERE id = ?', [targetId, linkedEmployeeId]);
        changedFields.push('linkedEmployeeId');
      }
    }
  });

  const uniqueChanged = [...new Set(changedFields)];

  await logActivity({
    userId: actorUserId,
    action: 'USER_UPDATED',
    entityType: 'user',
    entityId: String(targetId),
    moduleKey: 'admin',
    summary: `Kullanıcı güncellendi: ${target.username}`,
    metadata: { userId: targetId, changedFields: uniqueChanged },
    ipAddress: meta.ipAddress
  });

  return getUserById(targetId);
}

module.exports = {
  createUser,
  updateUserStatus,
  resetUserPassword,
  updateUser,
  UserAdminError
};
