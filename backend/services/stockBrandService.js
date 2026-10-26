'use strict';

const { query, withTransaction } = require('../config/db');
const { StockError, isDuplicateError } = require('./stockCommon');
const { toUpperProductName } = require('./stockProductHelpers');

function mapBrand(row) {
  if (!row) return null;
  return {
    id: row.id,
    brandName: row.brand_name,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function listBrands({ search = null, activeOnly = true } = {}) {
  let sql = `SELECT * FROM stock_brands WHERE deleted_at IS NULL`;
  const params = {};
  if (activeOnly) sql += ' AND is_active = 1';
  if (search) {
    sql += ' AND brand_name LIKE :search';
    params.search = `%${String(search).trim()}%`;
  }
  sql += ' ORDER BY brand_name';
  const rows = await query(sql, params);
  return rows.map(mapBrand);
}

async function createBrand(body) {
  const brandName = toUpperProductName(body?.brandName ?? body?.brand_name ?? '');
  if (!brandName) throw new StockError('VALIDATION', 'Marka adı zorunludur', 400);
  const dup = await query(
    `SELECT id FROM stock_brands WHERE UPPER(brand_name) = :name AND deleted_at IS NULL LIMIT 1`,
    { name: brandName }
  );
  if (dup.length) throw new StockError('DUPLICATE', 'Bu marka adı zaten kayıtlı', 409);
  try {
    return await withTransaction(async (conn) => {
      const [result] = await conn.query(`INSERT INTO stock_brands (brand_name) VALUES (?)`, [brandName]);
      const [rows] = await conn.query(`SELECT * FROM stock_brands WHERE id = ?`, [result.insertId]);
      return mapBrand(rows[0]);
    });
  } catch (err) {
    if (isDuplicateError(err)) throw new StockError('DUPLICATE', 'Bu marka adı zaten kayıtlı', 409);
    throw err;
  }
}

async function updateBrand(id, body) {
  const brandName = toUpperProductName(body?.brandName ?? body?.brand_name ?? '');
  if (!brandName) throw new StockError('VALIDATION', 'Marka adı zorunludur', 400);
  await query(`UPDATE stock_brands SET brand_name = :brandName WHERE id = :id AND deleted_at IS NULL`, {
    id,
    brandName
  });
  const rows = await query(`SELECT * FROM stock_brands WHERE id = :id`, { id });
  if (!rows.length) throw new StockError('NOT_FOUND', 'Marka bulunamadı', 404);
  return mapBrand(rows[0]);
}

async function deleteBrand(id) {
  const rows = await query(`SELECT * FROM stock_brands WHERE id = :id AND deleted_at IS NULL`, { id });
  if (!rows.length) throw new StockError('NOT_FOUND', 'Marka bulunamadı', 404);

  const used = await query(
    `SELECT id FROM stock_products WHERE brand_id = :id AND deleted_at IS NULL LIMIT 1`,
    { id }
  );
  if (used.length) {
    throw new StockError('IN_USE', 'Bu marka ürünlerde kullanılıyor; silinemez', 409);
  }

  await query(
    `UPDATE stock_brands SET deleted_at = CURRENT_TIMESTAMP, is_active = 0 WHERE id = :id`,
    { id }
  );
  return { id: Number(id), deleted: true };
}

module.exports = { listBrands, createBrand, updateBrand, deleteBrand };
