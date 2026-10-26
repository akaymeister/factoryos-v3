'use strict';

const { query } = require('../config/db');
const { logActivity } = require('./activityLogService');

class FactoryError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const SELECT_FACTORY = `SELECT id, code, name, is_active, created_at, updated_at FROM factories`;

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Kurulumdaki fabrika kimliği. Kayıt yalnız factory_0001 migration'ı ile oluşur; bu servis kayıt açmaz.
 * Satınalma, stok, personel ve muhasebe aynı kimliği buradan okur.
 */
async function getFactoryIdentity() {
  const rows = await query(`${SELECT_FACTORY} ORDER BY id LIMIT 1`);
  return mapRow(rows[0]);
}

async function requireFactoryIdentity() {
  const factory = await getFactoryIdentity();
  if (!factory) throw new FactoryError('FACTORY_NOT_FOUND', 'Fabrika kimliği tanımlı değil', 404);
  return factory;
}

function assertName(value) {
  const name = String(value ?? '').trim();
  if (name.length < 2 || name.length > 256) {
    throw new FactoryError('VALIDATION', 'Fabrika adı 2–256 karakter olmalı', 400);
  }
  return name;
}

async function updateFactoryName(userId, body, ipAddress = null) {
  const name = assertName(body?.name);
  const existing = await requireFactoryIdentity();
  if (existing.name === name) return existing;

  await query(
    `UPDATE factories SET name = :name, updated_by = :userId WHERE id = :id`,
    { name, userId, id: existing.id }
  );

  await logActivity({
    userId,
    action: 'FACTORY_UPDATED',
    entityType: 'factory',
    entityId: existing.id,
    moduleKey: 'factory',
    summary: `Fabrika adı güncellendi: ${name}`,
    metadata: { actorUserId: userId, factoryId: existing.id, before: { name: existing.name }, after: { name } },
    ipAddress
  });

  return requireFactoryIdentity();
}

module.exports = {
  FactoryError,
  getFactoryIdentity,
  requireFactoryIdentity,
  updateFactoryName
};
