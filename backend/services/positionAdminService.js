'use strict';

const { query, withTransaction } = require('../config/db');
const { logActivity } = require('./activityLogService');
const { slugify } = require('../utils/slugify');

const MIN_REASON_LEN = 10;
const MAX_NAME = 128;
const MAX_DESC = 512;

class PositionAdminError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function ensureUniqueCode(baseCode, excludeId = null) {
  let code = baseCode;
  let n = 1;
  for (;;) {
    const rows = await query(
      `SELECT id FROM positions WHERE code = :code ${excludeId ? 'AND id != :excludeId' : ''} LIMIT 1`,
      excludeId ? { code, excludeId } : { code }
    );
    if (!rows.length) return code;
    code = `${baseCode}_${n}`;
    n += 1;
    if (n > 100) throw new PositionAdminError('VALIDATION', 'Benzersiz pozisyon kodu üretilemedi', 400);
  }
}

async function createPosition(userId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new PositionAdminError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const name = String(body.name ?? '').trim();
  if (!name) throw new PositionAdminError('VALIDATION', 'Pozisyon adı boş olamaz', 400);
  if (name.length > MAX_NAME) throw new PositionAdminError('VALIDATION', 'Pozisyon adı çok uzun', 400);

  const description = String(body.description ?? '').trim();
  if (description.length > MAX_DESC) throw new PositionAdminError('VALIDATION', 'Açıklama çok uzun', 400);

  const code = await ensureUniqueCode(slugify(body.code || name).toUpperCase());

  const result = await withTransaction(async (conn) => {
    const [insert] = await conn.query(
      `INSERT INTO positions (code, name, description, is_active)
       VALUES (?, ?, ?, 1)`,
      [code, name, description || null]
    );
    return insert.insertId;
  });

  await logActivity({
    userId,
    action: 'POSITION_CREATED',
    entityType: 'position',
    entityId: result,
    moduleKey: 'admin',
    summary: `Pozisyon oluşturuldu: ${name}`,
    metadata: { actorUserId: userId, positionId: result, code, name, reason },
    ipAddress
  });

  return { id: result, code, name, description, isActive: true };
}

async function updatePosition(userId, positionId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new PositionAdminError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const rows = await query(`SELECT * FROM positions WHERE id = :positionId LIMIT 1`, { positionId });
  if (!rows.length) throw new PositionAdminError('NOT_FOUND', 'Pozisyon bulunamadı', 404);

  const position = rows[0];
  const name = String(body.name ?? position.name).trim();
  const description = String(body.description ?? position.description ?? '').trim();
  const isActive = body.isActive !== undefined ? Boolean(body.isActive) : Boolean(position.is_active);

  if (!name) throw new PositionAdminError('VALIDATION', 'Pozisyon adı boş olamaz', 400);

  const before = { name: position.name, description: position.description, isActive: Boolean(position.is_active) };
  const after = { name, description: description || null, isActive };

  await query(
    `UPDATE positions SET name = :name, description = :description, is_active = :isActive WHERE id = :positionId`,
    { name, description: description || null, isActive: isActive ? 1 : 0, positionId }
  );

  await logActivity({
    userId,
    action: 'POSITION_UPDATED',
    entityType: 'position',
    entityId: positionId,
    moduleKey: 'admin',
    summary: `Pozisyon güncellendi: ${name}`,
    metadata: { actorUserId: userId, positionId, before, after, reason },
    ipAddress
  });

  return { id: positionId, code: position.code, ...after };
}

async function archivePosition(userId, positionId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new PositionAdminError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const rows = await query(`SELECT * FROM positions WHERE id = :positionId LIMIT 1`, { positionId });
  if (!rows.length) throw new PositionAdminError('NOT_FOUND', 'Pozisyon bulunamadı', 404);
  const position = rows[0];

  await query(`UPDATE positions SET is_active = 0 WHERE id = :positionId`, { positionId });

  await logActivity({
    userId,
    action: 'POSITION_ARCHIVED',
    entityType: 'position',
    entityId: positionId,
    moduleKey: 'admin',
    summary: `Pozisyon arşivlendi: ${position.name}`,
    metadata: { actorUserId: userId, positionId, code: position.code, reason },
    ipAddress
  });

  return { id: positionId, isActive: false };
}

module.exports = {
  PositionAdminError,
  createPosition,
  updatePosition,
  archivePosition
};
