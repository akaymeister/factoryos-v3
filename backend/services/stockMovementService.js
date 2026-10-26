'use strict';

const { query } = require('../config/db');
const { getUserWarehouseScopeIds, warehouseScopeSql } = require('./stockCommon');

function mapMovement(row) {
  if (!row) return null;
  return {
    id: row.id,
    movementNo: row.movement_no,
    movementType: row.movement_type,
    productId: row.product_id,
    productCode: row.product_code,
    productName: row.product_name,
    warehouseId: row.warehouse_id,
    warehouseCode: row.warehouse_code,
    warehouseName: row.warehouse_name,
    quantity: Number(row.quantity),
    unitCode: row.unit_code,
    projectId: row.project_id,
    projectCode: row.project_code,
    sourceType: row.source_type,
    sourceId: row.source_id,
    movementDate: row.movement_date ? String(row.movement_date).slice(0, 10) : null,
    notes: row.notes,
    createdBy: row.created_by,
    createdAt: row.created_at
  };
}

async function listMovements(userId, { limit = 100 } = {}) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  let sql = `
    SELECT sm.*, p.product_code, p.display_name AS product_name,
           w.warehouse_code, w.name AS warehouse_name,
           pr.project_code
    FROM stock_movements sm
    INNER JOIN stock_products p ON p.id = sm.product_id
    INNER JOIN stock_warehouses w ON w.id = sm.warehouse_id
    LEFT JOIN projects pr ON pr.id = sm.project_id
    WHERE 1=1
  `;
  const params = { limit: Math.min(Number(limit) || 100, 500) };
  const scope = warehouseScopeSql('sm', scopeIds);
  sql += scope.sql;
  Object.assign(params, scope.params);
  sql += ' ORDER BY sm.created_at DESC, sm.id DESC LIMIT :limit';
  const rows = await query(sql, params);
  return rows.map(mapMovement);
}

module.exports = { listMovements };
