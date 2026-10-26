'use strict';

const { query, withTransaction } = require('../config/db');
const { StockError } = require('./stockCommon');

function mapCategory(row) {
  if (!row) return null;
  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    categoryName: row.category_name,
    parentId: row.parent_id,
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function assertWarehouseExists(warehouseId) {
  const rows = await query(
    `SELECT id FROM stock_warehouses WHERE id = :warehouseId AND deleted_at IS NULL`,
    { warehouseId }
  );
  if (!rows.length) throw new StockError('NOT_FOUND', 'Depo bulunamadı', 404);
}

async function assertUniqueWarehouseSubcategory(warehouseId, categoryName, exceptId = null) {
  const rows = await query(
    `SELECT id FROM stock_categories
     WHERE warehouse_id = :warehouseId
       AND LOWER(category_name) = LOWER(:categoryName)
       AND is_active = 1
       AND deleted_at IS NULL
       AND (:exceptId IS NULL OR id <> :exceptId)
     LIMIT 1`,
    { warehouseId, categoryName, exceptId }
  );
  if (rows.length) {
    throw new StockError('DUPLICATE', 'Bu depoda aynı alt kategori zaten var', 409);
  }
}

async function listWarehouseSubcategories(warehouseId) {
  await assertWarehouseExists(warehouseId);
  const rows = await query(
    `SELECT * FROM stock_categories
     WHERE warehouse_id = :warehouseId AND deleted_at IS NULL
     ORDER BY is_active DESC, sort_order ASC, id ASC`,
    { warehouseId }
  );
  return rows.map(mapCategory);
}

async function createWarehouseSubcategory(warehouseId, body) {
  await assertWarehouseExists(warehouseId);
  const categoryName = String(body?.categoryName ?? body?.category_name ?? '').trim();
  if (!categoryName) throw new StockError('VALIDATION', 'Alt kategori adı zorunludur', 400);
  await assertUniqueWarehouseSubcategory(warehouseId, categoryName);
  return withTransaction(async (conn) => {
    const [maxRows] = await conn.query(
      `SELECT COALESCE(MAX(sort_order), 0) AS maxSort
       FROM stock_categories
       WHERE warehouse_id = ? AND deleted_at IS NULL`,
      [warehouseId]
    );
    const sortOrder = Number(maxRows[0]?.maxSort || 0) + 1;
    const [result] = await conn.query(
      `INSERT INTO stock_categories (warehouse_id, category_name, parent_id, is_active, sort_order) VALUES (?, ?, NULL, ?, ?)`,
      [warehouseId, categoryName, body?.isActive === false ? 0 : 1, sortOrder]
    );
    const [rows] = await conn.query(`SELECT * FROM stock_categories WHERE id = ?`, [result.insertId]);
    return mapCategory(rows[0]);
  });
}

async function updateWarehouseSubcategory(warehouseId, id, body) {
  await assertWarehouseExists(warehouseId);
  const existingRows = await query(
    `SELECT * FROM stock_categories
     WHERE id = :id AND warehouse_id = :warehouseId AND deleted_at IS NULL`,
    { id, warehouseId }
  );
  if (!existingRows.length) throw new StockError('NOT_FOUND', 'Kategori bulunamadı', 404);
  const existing = mapCategory(existingRows[0]);
  const categoryName = String(body?.categoryName ?? body?.category_name ?? existing.categoryName).trim();
  if (!categoryName) throw new StockError('VALIDATION', 'Alt kategori adı zorunludur', 400);
  await assertUniqueWarehouseSubcategory(warehouseId, categoryName, id);
  await query(
    `UPDATE stock_categories SET
      category_name = :categoryName,
      parent_id = NULL,
      is_active = :isActive
     WHERE id = :id AND warehouse_id = :warehouseId AND deleted_at IS NULL`,
    {
      id,
      warehouseId,
      categoryName,
      isActive: body?.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.isActive ? 1 : 0
    }
  );
  const rows = await query(`SELECT * FROM stock_categories WHERE id = :id`, { id });
  return mapCategory(rows[0]);
}

async function disableWarehouseSubcategory(warehouseId, id) {
  return updateWarehouseSubcategory(warehouseId, id, { isActive: false });
}

async function reorderWarehouseSubcategories(warehouseId, ids) {
  await assertWarehouseExists(warehouseId);
  const orderedIds = [];
  const seen = new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }
  if (!orderedIds.length) {
    throw new StockError('VALIDATION', 'Sıralama listesi boş', 400);
  }

  const params = { warehouseId };
  const placeholders = orderedIds.map((id, index) => {
    params[`id${index}`] = id;
    return `:id${index}`;
  }).join(', ');
  const rows = await query(
    `SELECT id FROM stock_categories
     WHERE warehouse_id = :warehouseId AND deleted_at IS NULL AND id IN (${placeholders})`,
    params
  );
  if (rows.length !== orderedIds.length) {
    throw new StockError('VALIDATION', 'Alt depo listesi bu depoya ait değil', 400);
  }

  await withTransaction(async (conn) => {
    for (let index = 0; index < orderedIds.length; index += 1) {
      await conn.query(
        `UPDATE stock_categories
         SET sort_order = ?
         WHERE id = ? AND warehouse_id = ? AND deleted_at IS NULL`,
        [index + 1, orderedIds[index], warehouseId]
      );
    }
  });

  return listWarehouseSubcategories(warehouseId);
}

module.exports = {
  listWarehouseSubcategories,
  createWarehouseSubcategory,
  updateWarehouseSubcategory,
  disableWarehouseSubcategory,
  reorderWarehouseSubcategories
};
