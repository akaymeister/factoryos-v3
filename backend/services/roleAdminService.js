'use strict';

const { query, withTransaction } = require('../config/db');
const { logActivity } = require('./activityLogService');
const { slugify } = require('../utils/slugify');
const { isTestRoleSlug } = require('../utils/testEntityFilter');

const MIN_REASON_LEN = 10;
const MAX_NAME = 128;
const MAX_DESC = 512;

class RoleAdminError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function ensureUniqueSlug(baseSlug, excludeId = null) {
  let slug = baseSlug;
  let n = 1;
  for (;;) {
    const rows = await query(
      `SELECT id FROM roles WHERE slug = :slug ${excludeId ? 'AND id != :excludeId' : ''} LIMIT 1`,
      excludeId ? { slug, excludeId } : { slug }
    );
    if (!rows.length) return slug;
    slug = `${baseSlug}_${n}`;
    n += 1;
    if (n > 100) throw new RoleAdminError('VALIDATION', 'Benzersiz rol kodu üretilemedi', 400);
  }
}

async function createRole(userId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new RoleAdminError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const name = String(body.name ?? '').trim();
  if (!name) throw new RoleAdminError('VALIDATION', 'Rol adı boş olamaz', 400);
  if (name.length > MAX_NAME) throw new RoleAdminError('VALIDATION', 'Rol adı çok uzun', 400);

  const description = String(body.description ?? '').trim();
  if (description.length > MAX_DESC) throw new RoleAdminError('VALIDATION', 'Açıklama çok uzun', 400);

  const slug = await ensureUniqueSlug(slugify(body.slug || name));

  const result = await withTransaction(async (conn) => {
    const [insert] = await conn.query(
      `INSERT INTO roles (slug, name, description, is_system, is_active)
       VALUES (?, ?, ?, 0, 1)`,
      [slug, name, description || null]
    );
    return insert.insertId;
  });

  await logActivity({
    userId,
    action: 'ROLE_CREATED',
    entityType: 'role',
    entityId: result,
    moduleKey: 'admin',
    summary: `Rol oluşturuldu: ${name}`,
    metadata: { actorUserId: userId, roleId: result, slug, name, reason },
    ipAddress
  });

  return { id: result, slug, name, description, isActive: true, isSystem: false };
}

async function updateRole(userId, roleId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new RoleAdminError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const rows = await query(`SELECT * FROM roles WHERE id = :roleId LIMIT 1`, { roleId });
  if (!rows.length) throw new RoleAdminError('NOT_FOUND', 'Rol bulunamadı', 404);
  const role = rows[0];
  if (role.is_system) throw new RoleAdminError('FORBIDDEN', 'Sistem rolü düzenlenemez', 403);

  const name = String(body.name ?? role.name).trim();
  const description = String(body.description ?? role.description ?? '').trim();
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : Boolean(role.is_active);

  if (!name) throw new RoleAdminError('VALIDATION', 'Rol adı boş olamaz', 400);

  const before = { name: role.name, description: role.description, isActive: Boolean(role.is_active) };
  const after = { name, description: description || null, isActive };

  await query(
    `UPDATE roles SET name = :name, description = :description, is_active = :isActive WHERE id = :roleId`,
    { name, description: description || null, isActive: isActive ? 1 : 0, roleId }
  );

  await logActivity({
    userId,
    action: 'ROLE_UPDATED',
    entityType: 'role',
    entityId: roleId,
    moduleKey: 'admin',
    summary: `Rol güncellendi: ${name}`,
    metadata: { actorUserId: userId, roleId, before, after, reason },
    ipAddress
  });

  return { id: roleId, slug: role.slug, ...after, isSystem: Boolean(role.is_system) };
}

async function archiveRole(userId, roleId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new RoleAdminError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const rows = await query(`SELECT * FROM roles WHERE id = :roleId LIMIT 1`, { roleId });
  if (!rows.length) throw new RoleAdminError('NOT_FOUND', 'Rol bulunamadı', 404);
  const role = rows[0];
  if (role.is_system || role.slug === 'super_admin') {
    throw new RoleAdminError('FORBIDDEN', 'Sistem rolü arşivlenemez', 403);
  }

  await query(`UPDATE roles SET is_active = 0 WHERE id = :roleId`, { roleId });

  await logActivity({
    userId,
    action: 'ROLE_ARCHIVED',
    entityType: 'role',
    entityId: roleId,
    moduleKey: 'admin',
    summary: `Rol arşivlendi: ${role.name}`,
    metadata: { actorUserId: userId, roleId, slug: role.slug, reason },
    ipAddress
  });

  return { id: roleId, isActive: false };
}

module.exports = {
  RoleAdminError,
  createRole,
  updateRole,
  archiveRole,
  isTestRoleSlug
};
