'use strict';

const { query, withTransaction } = require('../config/db');
const { StockError, getUserWarehouseScopeIds } = require('./stockCommon');

function mapWarehouse(row) {
  if (!row) return null;
  return {
    id: row.id,
    warehouseCode: row.warehouse_code,
    name: row.name,
    warehouseType: row.warehouse_type,
    location: row.location,
    responsiblePersonId: row.responsible_person_id,
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapSubcategory(row) {
  if (!row) return null;
  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    categoryName: row.category_name,
    isActive: Boolean(row.is_active)
  };
}

async function attachSubcategories(warehouses) {
  if (!warehouses.length) return warehouses;
  const params = {};
  const placeholders = warehouses.map((warehouse, index) => {
    params[`warehouseId${index}`] = warehouse.id;
    return `:warehouseId${index}`;
  }).join(', ');
  const rows = await query(
    `SELECT id, warehouse_id, category_name, is_active
     FROM stock_categories
     WHERE warehouse_id IN (${placeholders})
       AND is_active = 1
       AND deleted_at IS NULL
     ORDER BY sort_order ASC, id ASC`,
    params
  );
  const byWarehouse = new Map();
  for (const row of rows) {
    const key = String(row.warehouse_id);
    if (!byWarehouse.has(key)) byWarehouse.set(key, []);
    byWarehouse.get(key).push(mapSubcategory(row));
  }
  return warehouses.map((warehouse) => ({
    ...warehouse,
    subcategories: byWarehouse.get(String(warehouse.id)) || []
  }));
}

async function listWarehouses(userId) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  let sql = `SELECT * FROM stock_warehouses WHERE deleted_at IS NULL`;
  const params = {};
  if (scopeIds?.length) {
    const placeholders = scopeIds.map((_, i) => `:whScope${i}`).join(', ');
    scopeIds.forEach((id, i) => {
      params[`whScope${i}`] = id;
    });
    sql += ` AND id IN (${placeholders})`;
  }
  sql += ' ORDER BY sort_order ASC, name ASC';
  const rows = await query(sql, params);
  return attachSubcategories(rows.map(mapWarehouse));
}

async function assertWarehouseAccess(userId, warehouseId) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  if (!scopeIds) return;
  if (!scopeIds.includes(Number(warehouseId))) {
    throw new StockError('FORBIDDEN', 'Bu depo için yetkiniz yok', 403);
  }
}

async function getWarehouseById(id) {
  const rows = await query(`SELECT * FROM stock_warehouses WHERE id = :id AND deleted_at IS NULL`, { id });
  return mapWarehouse(rows[0]);
}

async function allocateNextWarehouseCode(conn = null) {
  const sql = `SELECT warehouse_code FROM stock_warehouses
       WHERE deleted_at IS NULL AND warehouse_code REGEXP '^DEP-[0-9]+$'
       ORDER BY CAST(SUBSTRING(warehouse_code, 5) AS UNSIGNED) DESC
       LIMIT 1`;

  let rows;
  if (conn) {
    [rows] = await conn.query(sql);
  } else {
    rows = await query(sql);
  }

  let next = 1;
  const last = rows[0]?.warehouse_code;
  if (last) {
    const match = String(last).match(/^DEP-(\d+)$/);
    if (match) next = parseInt(match[1], 10) + 1;
  }
  return `DEP-${String(next).padStart(3, '0')}`;
}

async function previewNextWarehouseCode() {
  return allocateNextWarehouseCode();
}

async function createWarehouse(body) {
  const name = String(body?.name ?? '').trim();
  if (!name) throw new StockError('VALIDATION', 'Depo adı zorunludur', 400);
  const warehouseType = body?.warehouseType ?? body?.warehouse_type ?? 'physical';
  return withTransaction(async (conn) => {
    const code = await allocateNextWarehouseCode(conn);
    const [maxRows] = await conn.query(
      'SELECT COALESCE(MAX(sort_order), 0) AS maxSort FROM stock_warehouses WHERE deleted_at IS NULL'
    );
    const sortOrder = Number(maxRows[0]?.maxSort || 0) + 1;
    const [result] = await conn.query(
      `INSERT INTO stock_warehouses (warehouse_code, name, warehouse_type, location, responsible_person_id, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        code,
        name,
        warehouseType,
        body?.location ?? null,
        body?.responsiblePersonId ?? body?.responsible_person_id ?? null,
        sortOrder
      ]
    );
    const [rows] = await conn.query(`SELECT * FROM stock_warehouses WHERE id = ?`, [result.insertId]);
    return mapWarehouse(rows[0]);
  });
}

async function updateWarehouse(id, body) {
  const existing = await getWarehouseById(id);
  if (!existing) throw new StockError('NOT_FOUND', 'Depo bulunamadı', 404);
  await query(
    `UPDATE stock_warehouses SET
      name = :name, warehouse_type = :warehouseType, location = :location,
      responsible_person_id = :responsiblePersonId, is_active = :isActive
     WHERE id = :id`,
    {
      id,
      name: body?.name ?? existing.name,
      warehouseType: body?.warehouseType ?? body?.warehouse_type ?? existing.warehouseType,
      location: body?.location ?? existing.location,
      responsiblePersonId: body?.responsiblePersonId ?? body?.responsible_person_id ?? existing.responsiblePersonId,
      isActive: body?.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.isActive ? 1 : 0
    }
  );
  return getWarehouseById(id);
}

async function disableWarehouse(id) {
  const existing = await getWarehouseById(id);
  if (!existing) throw new StockError('NOT_FOUND', 'Depo bulunamadı', 404);
  await query(
    `UPDATE stock_warehouses SET is_active = 0 WHERE id = :id AND deleted_at IS NULL`,
    { id }
  );
  return getWarehouseById(id);
}

async function reorderWarehouses(userId, ids) {
  const warehouses = await listWarehouses(userId);
  const activeIds = new Set(warehouses.filter((row) => row.isActive).map((row) => Number(row.id)));
  const orderedIds = [];
  const seen = new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = Number(raw);
    if (!activeIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    orderedIds.push(id);
  }
  if (!orderedIds.length || orderedIds.length !== activeIds.size) {
    throw new StockError('VALIDATION', 'Depo sıralaması eksik', 400);
  }

  await withTransaction(async (conn) => {
    for (let index = 0; index < orderedIds.length; index += 1) {
      await conn.query(
        'UPDATE stock_warehouses SET sort_order = ? WHERE id = ? AND deleted_at IS NULL AND is_active = 1',
        [index + 1, orderedIds[index]]
      );
    }
  });

  return listWarehouses(userId);
}

async function activateWarehouse(id) {
  const existing = await getWarehouseById(id);
  if (!existing) throw new StockError('NOT_FOUND', 'Depo bulunamadı', 404);
  await query(
    `UPDATE stock_warehouses SET is_active = 1 WHERE id = :id AND deleted_at IS NULL`,
    { id }
  );
  return getWarehouseById(id);
}

module.exports = {
  listWarehouses,
  getWarehouseById,
  assertWarehouseAccess,
  previewNextWarehouseCode,
  createWarehouse,
  reorderWarehouses,
  updateWarehouse,
  disableWarehouse,
  activateWarehouse
};
