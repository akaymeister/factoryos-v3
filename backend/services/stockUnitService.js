'use strict';

const { query, withTransaction } = require('../config/db');
const { StockError, isDuplicateError } = require('./stockCommon');

function mapUnit(row) {
  if (!row) return null;
  return {
    id: row.id,
    unitCode: row.unit_code,
    unitName: row.unit_name,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at
  };
}

async function listUnits() {
  const rows = await query(
    `SELECT * FROM stock_units ORDER BY is_active DESC, unit_code`
  );
  return rows.map(mapUnit);
}

async function createUnit(body) {
  const unitCode = String(body?.unitCode ?? body?.unit_code ?? '').trim().toUpperCase();
  const unitName = String(body?.unitName ?? body?.unit_name ?? '').trim();
  if (!unitCode || !unitName) {
    throw new StockError('VALIDATION', 'Birim kodu ve adı zorunludur', 400);
  }

  try {
    return await withTransaction(async (conn) => {
      const [result] = await conn.query(
        `INSERT INTO stock_units (unit_code, unit_name, is_active) VALUES (?, ?, ?)`,
        [unitCode, unitName, body?.isActive === false ? 0 : 1]
      );
      const [rows] = await conn.query(`SELECT * FROM stock_units WHERE id = ?`, [result.insertId]);
      return mapUnit(rows[0]);
    });
  } catch (err) {
    if (isDuplicateError(err)) {
      throw new StockError('DUPLICATE', 'Bu birim kodu zaten var', 409);
    }
    throw err;
  }
}

async function getUnitById(id) {
  const rows = await query(`SELECT * FROM stock_units WHERE id = :id`, { id });
  return mapUnit(rows[0]);
}

async function updateUnit(id, body) {
  const existing = await getUnitById(id);
  if (!existing) throw new StockError('NOT_FOUND', 'Birim bulunamadı', 404);

  const unitCode = String(body?.unitCode ?? body?.unit_code ?? existing.unitCode).trim().toUpperCase();
  const unitName = String(body?.unitName ?? body?.unit_name ?? existing.unitName).trim();
  if (!unitCode || !unitName) {
    throw new StockError('VALIDATION', 'Birim kodu ve adı zorunludur', 400);
  }

  try {
    await query(
      `UPDATE stock_units SET unit_code = :unitCode, unit_name = :unitName, is_active = :isActive WHERE id = :id`,
      {
        id,
        unitCode,
        unitName,
        isActive: body?.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.isActive ? 1 : 0
      }
    );
  } catch (err) {
    if (isDuplicateError(err)) {
      throw new StockError('DUPLICATE', 'Bu birim kodu zaten var', 409);
    }
    throw err;
  }
  return getUnitById(id);
}

module.exports = {
  listUnits,
  createUnit,
  updateUnit
};
