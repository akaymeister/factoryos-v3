'use strict';

const { query } = require('../config/db');

async function logActivity({
  userId = null,
  action,
  entityType = null,
  entityId = null,
  moduleKey = null,
  summary = null,
  metadata = null,
  ipAddress = null
}) {
  await query(
    `INSERT INTO activity_logs
      (user_id, action, entity_type, entity_id, module_key, summary, metadata, ip_address)
     VALUES
      (:userId, :action, :entityType, :entityId, :moduleKey, :summary, :metadata, :ipAddress)`,
    {
      userId,
      action,
      entityType,
      entityId,
      moduleKey,
      summary,
      metadata: metadata ? JSON.stringify(metadata) : null,
      ipAddress
    }
  );
}

function mapLogRow(row) {
  let metadata = row.metadata;
  if (typeof metadata === 'string') {
    try {
      metadata = JSON.parse(metadata);
    } catch {
      metadata = null;
    }
  }
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username || null,
    fullName: row.full_name || null,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    moduleKey: row.module_key,
    summary: row.summary,
    metadata,
    ipAddress: row.ip_address,
    createdAt: row.created_at
  };
}

async function listRecent(limit = 50) {
  const rows = await query(
    `SELECT al.*, u.username, u.full_name
     FROM activity_logs al
     LEFT JOIN users u ON u.id = al.user_id
     ORDER BY al.created_at DESC
     LIMIT :limit`,
    { limit }
  );
  return rows.map(mapLogRow);
}

function auditWhere(filters = {}) {
  let sql = ' WHERE 1=1';
  const params = {};
  if (filters.userId) {
    sql += ' AND al.user_id = :userId';
    params.userId = Number(filters.userId);
  }
  if (filters.action) {
    sql += ' AND al.action = :action';
    params.action = String(filters.action).trim();
  }
  if (filters.moduleKey) {
    sql += ' AND al.module_key = :moduleKey';
    params.moduleKey = String(filters.moduleKey).trim();
  }
  if (filters.entityType) {
    sql += ' AND al.entity_type = :entityType';
    params.entityType = String(filters.entityType).trim();
  }
  if (filters.dateFrom) {
    sql += ' AND al.created_at >= :dateFrom';
    params.dateFrom = String(filters.dateFrom).trim();
  }
  if (filters.dateTo) {
    sql += ' AND al.created_at <= :dateTo';
    params.dateTo = String(filters.dateTo).trim();
  }
  if (filters.search) {
    sql += ' AND (al.summary LIKE :search OR al.action LIKE :search OR u.username LIKE :search)';
    params.search = `%${String(filters.search).trim()}%`;
  }
  if (filters.result) {
    const result = String(filters.result).trim().toUpperCase();
    if (result === 'BLOCKED') {
      sql += ` AND (al.action LIKE '%BLOCKED%' OR al.action LIKE '%FAIL%')`;
    } else if (result === 'SUCCESS') {
      sql += ` AND al.action NOT LIKE '%BLOCKED%' AND al.action NOT LIKE '%FAIL%'`;
    }
  }
  return { sql, params };
}

async function listFiltered(filters = {}) {
  const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200);
  const offset = Math.max(Number(filters.offset) || 0, 0);
  const where = auditWhere(filters);
  const from = `
    FROM activity_logs al
    LEFT JOIN users u ON u.id = al.user_id
    ${where.sql}
  `;
  const counted = await query(`SELECT COUNT(*) AS total ${from}`, where.params);
  const total = Number(counted[0]?.total || 0);
  const rows = await query(
    `SELECT al.*, u.username, u.full_name ${from} ORDER BY al.created_at DESC LIMIT :limit OFFSET :offset`,
    { ...where.params, limit, offset }
  );
  return { logs: rows.map(mapLogRow), total, limit, offset };
}

module.exports = { logActivity, listRecent, listFiltered, mapLogRow };
