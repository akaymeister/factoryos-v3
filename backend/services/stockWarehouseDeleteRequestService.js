'use strict';

const { query, withTransaction } = require('../config/db');
const { StockError } = require('./stockCommon');

function mapRequest(row) {
  if (!row) return null;
  return {
    id: row.id,
    targetType: row.target_type,
    warehouseId: row.warehouse_id,
    subcategoryId: row.subcategory_id,
    reason: row.reason,
    status: row.status,
    requestedBy: row.requested_by,
    approvedBy: row.approved_by,
    requestedAt: row.requested_at,
    decidedAt: row.decided_at,
    warehouseCode: row.warehouse_code,
    warehouseName: row.warehouse_name,
    subcategoryName: row.subcategory_name,
    requestedByName: row.requested_by_name
  };
}

function normalizeReason(reason) {
  const value = String(reason || '').trim();
  if (value.length < 5) {
    throw new StockError('VALIDATION', 'Silme talebi için açıklama zorunludur', 400);
  }
  return value;
}

async function assertWarehouse(warehouseId) {
  const rows = await query(
    `SELECT id FROM stock_warehouses WHERE id = :warehouseId AND deleted_at IS NULL AND is_active = 1`,
    { warehouseId }
  );
  if (!rows.length) throw new StockError('NOT_FOUND', 'Depo bulunamadı', 404);
}

async function assertSubwarehouse(warehouseId, subcategoryId) {
  const rows = await query(
    `SELECT id FROM stock_categories
     WHERE id = :subcategoryId
       AND warehouse_id = :warehouseId
       AND deleted_at IS NULL
       AND is_active = 1`,
    { warehouseId, subcategoryId }
  );
  if (!rows.length) throw new StockError('NOT_FOUND', 'Alt depo bulunamadı', 404);
}

async function assertNoPending(targetType, warehouseId, subcategoryId = null) {
  const rows = await query(
    `SELECT id FROM stock_warehouse_delete_requests
     WHERE target_type = :targetType
       AND warehouse_id = :warehouseId
       AND (:subcategoryId IS NULL OR subcategory_id = :subcategoryId)
       AND status = 'pending'
     LIMIT 1`,
    { targetType, warehouseId, subcategoryId }
  );
  if (rows.length) throw new StockError('PENDING_EXISTS', 'Bu kayıt için bekleyen silme talebi var', 409);
}

async function getRequestById(id) {
  const rows = await query(
    `SELECT r.*,
            w.warehouse_code,
            w.name AS warehouse_name,
            c.category_name AS subcategory_name,
            u.full_name AS requested_by_name
     FROM stock_warehouse_delete_requests r
     INNER JOIN stock_warehouses w ON w.id = r.warehouse_id
     LEFT JOIN stock_categories c ON c.id = r.subcategory_id
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.id = :id
     LIMIT 1`,
    { id }
  );
  return mapRequest(rows[0]);
}

async function warehouseHasMovement(conn, warehouseId) {
  const [rows] = await conn.query(
    `SELECT id FROM stock_movements WHERE warehouse_id = ? LIMIT 1`,
    [warehouseId]
  );
  return rows.length > 0;
}

async function createWarehouseDeleteRequest(userId, warehouseId, body = {}) {
  await assertWarehouse(warehouseId);
  await assertNoPending('warehouse', warehouseId);
  const reason = normalizeReason(body.reason);
  const result = await query(
    `INSERT INTO stock_warehouse_delete_requests
      (target_type, warehouse_id, subcategory_id, reason, requested_by)
     VALUES ('warehouse', :warehouseId, NULL, :reason, :userId)`,
    { warehouseId, reason, userId }
  );
  return getRequestById(result.insertId);
}

async function createSubwarehouseDeleteRequest(userId, warehouseId, subcategoryId, body = {}) {
  await assertSubwarehouse(warehouseId, subcategoryId);
  await assertNoPending('subwarehouse', warehouseId, subcategoryId);
  const reason = normalizeReason(body.reason);
  const result = await query(
    `INSERT INTO stock_warehouse_delete_requests
      (target_type, warehouse_id, subcategory_id, reason, requested_by)
     VALUES ('subwarehouse', :warehouseId, :subcategoryId, :reason, :userId)`,
    { warehouseId, subcategoryId, reason, userId }
  );
  return getRequestById(result.insertId);
}

async function listPendingWarehouseDeleteRequests() {
  const rows = await query(
    `SELECT r.*,
            w.warehouse_code,
            w.name AS warehouse_name,
            c.category_name AS subcategory_name,
            u.full_name AS requested_by_name
     FROM stock_warehouse_delete_requests r
     INNER JOIN stock_warehouses w ON w.id = r.warehouse_id
     LEFT JOIN stock_categories c ON c.id = r.subcategory_id
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.status = 'pending'
     ORDER BY r.requested_at DESC, r.id DESC`
  );
  return rows.map(mapRequest);
}

async function approveWarehouseDeleteRequest(adminUserId, requestId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT * FROM stock_warehouse_delete_requests WHERE id = ? AND status = 'pending' LIMIT 1`,
      [requestId]
    );
    const request = rows[0];
    if (!request) throw new StockError('NOT_FOUND', 'Silme talebi bulunamadı', 404);

    if (request.target_type === 'warehouse') {
      const hasMovement = await warehouseHasMovement(conn, request.warehouse_id);
      if (hasMovement) {
        await conn.query(`UPDATE stock_warehouses SET is_active = 0 WHERE id = ?`, [request.warehouse_id]);
        await conn.query(`UPDATE stock_categories SET is_active = 0 WHERE warehouse_id = ?`, [request.warehouse_id]);
      } else {
        await conn.query(
          `UPDATE stock_categories SET is_active = 0, deleted_at = CURRENT_TIMESTAMP WHERE warehouse_id = ?`,
          [request.warehouse_id]
        );
        await conn.query(
          `UPDATE stock_warehouses SET is_active = 0, deleted_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [request.warehouse_id]
        );
      }
    } else {
      await conn.query(
        `UPDATE stock_categories SET is_active = 0 WHERE id = ? AND warehouse_id = ?`,
        [request.subcategory_id, request.warehouse_id]
      );
    }

    await conn.query(
      `UPDATE stock_warehouse_delete_requests
       SET status = 'approved', approved_by = ?, decided_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [adminUserId, requestId]
    );

    const [updated] = await conn.query(
      `SELECT r.*,
              w.warehouse_code,
              w.name AS warehouse_name,
              c.category_name AS subcategory_name,
              u.full_name AS requested_by_name
       FROM stock_warehouse_delete_requests r
       INNER JOIN stock_warehouses w ON w.id = r.warehouse_id
       LEFT JOIN stock_categories c ON c.id = r.subcategory_id
       LEFT JOIN users u ON u.id = r.requested_by
       WHERE r.id = ?`,
      [requestId]
    );
    return mapRequest(updated[0]);
  });
}

module.exports = {
  createWarehouseDeleteRequest,
  createSubwarehouseDeleteRequest,
  listPendingWarehouseDeleteRequests,
  approveWarehouseDeleteRequest
};
