'use strict';

const { query, withTransaction } = require('../config/db');
const { StockError, nextSequence, parseQty } = require('./stockCommon');
const { createCostLayer, consumeFifoLayers } = require('./stockCostEngine');

async function getBalance(conn, productId, warehouseId, unitCode, { forUpdate = false } = {}) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const runner = conn?.query ? conn : { query: (...args) => query(...args) };
  const [rows] = await runner.query(
    `SELECT id, quantity FROM product_stock_balances
     WHERE product_id = ? AND warehouse_id = ? AND unit_code = ?${lock}`,
    [productId, warehouseId, unitCode]
  );
  return rows[0] || null;
}

async function adjustBalance(conn, productId, warehouseId, unitCode, delta) {
  const row = await getBalance(conn, productId, warehouseId, unitCode, { forUpdate: true });
  const current = row ? Number(row.quantity) : 0;
  const next = current + delta;
  if (next < -0.000001) {
    throw new StockError('INSUFFICIENT_STOCK', 'Negatif stok engellendi', 409);
  }
  if (row) {
    await conn.query(
      `UPDATE product_stock_balances SET quantity = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [next, row.id]
    );
  } else {
    await conn.query(
      `INSERT INTO product_stock_balances (product_id, warehouse_id, unit_code, quantity)
       VALUES (?, ?, ?, ?)`,
      [productId, warehouseId, unitCode, next]
    );
  }
  return next;
}

async function recordInbound(conn, {
  userId,
  productId,
  warehouseId,
  quantity,
  unitCode,
  movementType,
  projectId = null,
  sourceType = null,
  sourceId = null,
  notes = null,
  unitCostTransaction = null,
  transactionCurrency = null,
  unitCostLocal = null,
  unitCostBase = null,
  fxRateToLocal = null,
  fxRateToBase = null,
  pendingCost = false
}) {
  const movementNo = await nextSequence(conn, 'stock_movements', 'movement_no', 'MOV', 6);
  const [mov] = await conn.query(
    `INSERT INTO stock_movements (
      movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
      project_id, source_type, source_id, movement_date, notes, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), ?, ?)`,
    [
      movementNo,
      movementType,
      productId,
      warehouseId,
      quantity,
      unitCode,
      projectId,
      sourceType,
      sourceId,
      notes,
      userId
    ]
  );

  await adjustBalance(conn, productId, warehouseId, unitCode, quantity);

  await createCostLayer(conn, {
    productId,
    warehouseId,
    sourceMovementId: mov.insertId,
    quantity,
    unitCode,
    unitCostTransaction,
    transactionCurrency,
    unitCostLocal,
    unitCostBase,
    fxRateToLocal,
    fxRateToBase,
    pendingCost
  });

  return { movementId: mov.insertId, movementNo };
}

async function recordOutbound(conn, {
  userId,
  productId,
  warehouseId,
  quantity,
  unitCode,
  movementType,
  projectId,
  consumerProjectId = null,
  notes = null,
  sourceType = null,
  sourceId = null,
  allowUnassigned = false
}) {
  if (!projectId && movementType === 'PROJECT_ISSUE_OUT' && !allowUnassigned) {
    throw new StockError('VALIDATION', 'Proje seçimi zorunludur', 400);
  }

  const row = await getBalance(conn, productId, warehouseId, unitCode, { forUpdate: true });
  const available = row ? Number(row.quantity) : 0;
  if (available < quantity) {
    throw new StockError('INSUFFICIENT_STOCK', 'Yetersiz stok', 409);
  }

  const consumed = await consumeFifoLayers(conn, {
    productId,
    warehouseId,
    quantity,
    unitCode,
    sourceProjectId: projectId ?? null
  });
  // Fabrika stoğu projeye maliyetiyle geçer; yerel veya raporlama maliyeti eksik katman proje tüketimine açılmaz.
  if (movementType === 'PROJECT_ISSUE_OUT' && projectId == null && (!consumed.localComplete || !consumed.reportingComplete)) {
    throw new StockError(
      'FACTORY_STOCK_COST_MISSING',
      'Fabrika stoğunun maliyeti eksik. Maliyet tamamlanmadan projeye çıkış yapılamaz.',
      409
    );
  }

  const movementNo = await nextSequence(conn, 'stock_movements', 'movement_no', 'MOV', 6);
  const [mov] = await conn.query(
    `INSERT INTO stock_movements (
      movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
      project_id, consumer_project_id, source_type, source_id, movement_date, notes,
      cost_local, cost_reporting, cost_local_known, cost_reporting_known,
      uncosted_qty_local, uncosted_qty_reporting, cost_complete_local, cost_complete_reporting,
      cost_stale, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      movementNo,
      movementType,
      productId,
      warehouseId,
      quantity,
      unitCode,
      projectId,
      consumerProjectId,
      sourceType,
      sourceId,
      notes,
      consumed.totalCostLocal,
      consumed.totalCostBase,
      consumed.localKnown,
      consumed.reportingKnown,
      consumed.uncostedQtyLocal,
      consumed.uncostedQtyReporting,
      consumed.localComplete ? 1 : 0,
      consumed.reportingComplete ? 1 : 0,
      userId
    ]
  );
  for (const row of consumed.consumptions) {
    await conn.query(
      `INSERT INTO stock_cost_consumptions (
        movement_id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot
      ) VALUES (?, ?, ?, ?, ?)`,
      [mov.insertId, row.layerId, row.quantity, row.unitCostLocal, row.unitCostReporting]
    );
  }

  await adjustBalance(conn, productId, warehouseId, unitCode, -quantity);

  return { movementId: mov.insertId, movementNo };
}

module.exports = {
  getBalance,
  adjustBalance,
  recordInbound,
  recordOutbound
};
