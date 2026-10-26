'use strict';

const { query, withTransaction } = require('../config/db');
const { StockError, nextSequence, parseQty } = require('./stockCommon');
const { assertWarehouseAccess } = require('./stockWarehouseService');
const { getProductById } = require('./stockProductService');
const { recordInbound } = require('./stockBalanceService');

function mapRequest(row) {
  if (!row) return null;
  return {
    id: row.id,
    requestNo: row.request_no,
    productId: row.product_id,
    productCode: row.product_code,
    productName: row.product_name,
    warehouseId: row.warehouse_id,
    warehouseCode: row.warehouse_code,
    quantity: Number(row.quantity),
    unitCode: row.unit_code,
    reason: row.reason,
    status: row.status,
    requestedBy: row.requested_by,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function listManualRequests(userId) {
  const rows = await query(
    `SELECT msr.*, p.product_code, p.name AS product_name, w.warehouse_code
     FROM manual_stock_requests msr
     INNER JOIN stock_products p ON p.id = msr.product_id
     INNER JOIN stock_warehouses w ON w.id = msr.warehouse_id
     ORDER BY msr.created_at DESC
     LIMIT 200`
  );
  return rows.map(mapRequest);
}

async function createManualRequest(userId, body) {
  const productId = body?.productId ?? body?.product_id;
  const warehouseId = body?.warehouseId ?? body?.warehouse_id;
  const quantity = parseQty(body?.quantity);
  const reason = String(body?.reason ?? '').trim();
  if (!productId || !warehouseId) throw new StockError('VALIDATION', 'Ürün ve depo zorunludur', 400);
  if (reason.length < 10) throw new StockError('VALIDATION', 'Gerekçe en az 10 karakter', 400);

  const product = await getProductById(productId);
  if (!product) throw new StockError('NOT_FOUND', 'Ürün bulunamadı', 404);
  await assertWarehouseAccess(userId, warehouseId);

  return withTransaction(async (conn) => {
    const requestNo = await nextSequence(conn, 'manual_stock_requests', 'request_no', 'MSR', 4);
    const [result] = await conn.query(
      `INSERT INTO manual_stock_requests (
        request_no, product_id, warehouse_id, quantity, unit_code, reason, status, requested_by
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [requestNo, productId, warehouseId, quantity, product.unitCode, reason, userId]
    );
    const [rows] = await conn.query(
      `SELECT msr.*, p.product_code, p.name AS product_name, w.warehouse_code
       FROM manual_stock_requests msr
       INNER JOIN stock_products p ON p.id = msr.product_id
       INNER JOIN stock_warehouses w ON w.id = msr.warehouse_id
       WHERE msr.id = ?`,
      [result.insertId]
    );
    return mapRequest(rows[0]);
  });
}

async function approveManualRequest(userId, id) {
  const rows = await query(`SELECT * FROM manual_stock_requests WHERE id = :id`, { id });
  const req = rows[0];
  if (!req) throw new StockError('NOT_FOUND', 'Talep bulunamadı', 404);
  if (req.status !== 'pending') {
    throw new StockError('VALIDATION', 'Yalnızca bekleyen talep onaylanabilir', 400);
  }
  await assertWarehouseAccess(userId, req.warehouse_id);
  await query(
    `UPDATE manual_stock_requests SET status = 'approved', approved_by = :userId, approved_at = CURRENT_TIMESTAMP
     WHERE id = :id`,
    { userId, id }
  );
  const updated = await query(
    `SELECT msr.*, p.product_code, p.name AS product_name, w.warehouse_code
     FROM manual_stock_requests msr
     INNER JOIN stock_products p ON p.id = msr.product_id
     INNER JOIN stock_warehouses w ON w.id = msr.warehouse_id
     WHERE msr.id = :id`,
    { id }
  );
  return mapRequest(updated[0]);
}

async function postManualRequest(userId, id) {
  const rows = await query(`SELECT * FROM manual_stock_requests WHERE id = :id`, { id });
  const req = rows[0];
  if (!req) throw new StockError('NOT_FOUND', 'Talep bulunamadı', 404);
  if (req.status !== 'approved') {
    throw new StockError('VALIDATION', 'Yalnızca onaylı talep post edilebilir', 400);
  }
  await assertWarehouseAccess(userId, req.warehouse_id);

  await withTransaction(async (conn) => {
    await recordInbound(conn, {
      userId,
      productId: req.product_id,
      warehouseId: req.warehouse_id,
      quantity: Number(req.quantity),
      unitCode: req.unit_code,
      movementType: 'MANUAL_APPROVED',
      sourceType: 'manual_stock_request',
      sourceId: req.id,
      notes: req.reason,
      pendingCost: true
    });
    await conn.query(`UPDATE manual_stock_requests SET status = 'posted' WHERE id = ?`, [id]);
  });

  const updated = await query(
    `SELECT msr.*, p.product_code, p.name AS product_name, w.warehouse_code
     FROM manual_stock_requests msr
     INNER JOIN stock_products p ON p.id = msr.product_id
     INNER JOIN stock_warehouses w ON w.id = msr.warehouse_id
     WHERE msr.id = :id`,
    { id }
  );
  return mapRequest(updated[0]);
}

module.exports = {
  listManualRequests,
  createManualRequest,
  approveManualRequest,
  postManualRequest
};
