'use strict';

const crypto = require('crypto');
const { withTransaction } = require('../config/db');
const { StockError, nextSequence, parseQty } = require('./stockCommon');
const { assertWarehouseAccess } = require('./stockWarehouseService');
const { adjustBalance } = require('./stockBalanceService');
const { claimStockOutRequest, parseIdempotencyKey } = require('./stockOutService');

const QTY_EPS = 0.000001;

function round6(value) {
  return Math.round(Number(value) * 1e6) / 1e6;
}

function returnFingerprint(movementId, quantity, notes) {
  return crypto.createHash('sha256').update(JSON.stringify({
    kind: 'project_issue_return',
    movementId,
    quantity,
    notes
  })).digest('hex');
}

/**
 * Projeye yapılmış stok çıkışını depoya iade eder.
 * Miktar, çıkışın tükettiği FIFO katmanlarına son tüketilenden başlayarak geri yazılır; maliyet çıkıştaki
 * birim maliyet anlık görüntüsüdür. Satınalma, fatura veya tedarikçi borcu oluşturmaz.
 */
async function createIssueReturn(userId, body, idempotencyKey) {
  const key = parseIdempotencyKey(idempotencyKey);
  if (!key) throw new StockError('VALIDATION', 'İade için işlem anahtarı zorunludur', 400);
  const movementId = Number(body?.movementId ?? body?.movement_id);
  if (!Number.isInteger(movementId) || movementId <= 0) {
    throw new StockError('VALIDATION', 'İade edilecek çıkış hareketi seçilmelidir', 400);
  }
  const quantity = parseQty(body?.quantity);
  const notesRaw = body?.notes;
  const notes = notesRaw == null || String(notesRaw).trim() === '' ? null : String(notesRaw).trim();
  const hash = returnFingerprint(movementId, quantity, notes);

  return withTransaction(async (conn) => {
    const replay = await claimStockOutRequest(conn, userId, key, hash);
    if (replay) return { replayed: true, payload: replay };

    const [issueRows] = await conn.query(
      `SELECT id, movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
              project_id, consumer_project_id, cost_stale
       FROM stock_movements WHERE id = ? FOR UPDATE`,
      [movementId]
    );
    const issue = issueRows[0];
    if (!issue) throw new StockError('NOT_FOUND', 'Çıkış hareketi bulunamadı', 404);
    if (issue.movement_type !== 'PROJECT_ISSUE_OUT' || issue.consumer_project_id == null) {
      throw new StockError('RETURN_NOT_ISSUE', 'Yalnız projeye yapılmış stok çıkışı iade edilebilir', 409);
    }
    await assertWarehouseAccess(userId, issue.warehouse_id);

    await conn.query(
      `SELECT id FROM product_stock_balances
       WHERE product_id = ? AND warehouse_id = ? AND unit_code = ?
       FOR UPDATE`,
      [issue.product_id, issue.warehouse_id, issue.unit_code]
    );
    const [consumptions] = await conn.query(
      `SELECT id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot
       FROM stock_cost_consumptions
       WHERE movement_id = ?
       ORDER BY id DESC
       FOR UPDATE`,
      [movementId]
    );
    const traced = consumptions.reduce((sum, row) => sum + Number(row.quantity), 0);
    if (!consumptions.length || Math.abs(traced - Number(issue.quantity)) > QTY_EPS) {
      throw new StockError(
        'RETURN_SOURCE_UNTRACEABLE',
        'Çıkışın FIFO katman detayı eksik; iade kaynağı belirlenemiyor',
        409
      );
    }

    const [returnedRows] = await conn.query(
      `SELECT consumption_id, COALESCE(SUM(quantity), 0) AS qty
       FROM stock_cost_returns
       WHERE consumption_id IN (?)
       GROUP BY consumption_id`,
      [consumptions.map((row) => row.id)]
    );
    const returnedBy = new Map(returnedRows.map((row) => [Number(row.consumption_id), Number(row.qty)]));
    const alreadyReturned = [...returnedBy.values()].reduce((sum, qty) => sum + qty, 0);
    const openQty = round6(Number(issue.quantity) - alreadyReturned);
    if (quantity > openQty + QTY_EPS) {
      throw new StockError('RETURN_EXCEEDS', 'İade miktarı çıkışın iade edilmemiş miktarını aşamaz', 409);
    }

    let remaining = quantity;
    const lines = [];
    for (const row of consumptions) {
      if (remaining <= QTY_EPS) break;
      const open = round6(Number(row.quantity) - (returnedBy.get(Number(row.id)) || 0));
      if (open <= QTY_EPS) continue;
      const take = round6(Math.min(remaining, open));
      lines.push({
        consumptionId: Number(row.id),
        layerId: Number(row.layer_id),
        quantity: take,
        unitCostLocal: row.unit_cost_local_snapshot == null ? null : Number(row.unit_cost_local_snapshot),
        unitCostReporting: row.unit_cost_reporting_snapshot == null ? null : Number(row.unit_cost_reporting_snapshot)
      });
      remaining = round6(remaining - take);
    }
    if (remaining > QTY_EPS) {
      throw new StockError('RETURN_EXCEEDS', 'İade miktarı çıkışın iade edilmemiş miktarını aşamaz', 409);
    }

    let localKnown = 0;
    let reportingKnown = 0;
    let missingLocal = 0;
    let missingReporting = 0;
    for (const line of lines) {
      const [upd] = await conn.query(
        `UPDATE stock_cost_layers
         SET quantity_remaining = quantity_remaining + ?
         WHERE id = ? AND quantity_remaining + ? <= quantity_original + 0.000001`,
        [line.quantity, line.layerId, line.quantity]
      );
      if (upd.affectedRows !== 1) {
        throw new StockError('RETURN_LAYER_MISMATCH', 'İade katmanın ilk miktarını aşıyor', 409);
      }
      if (line.unitCostLocal == null) missingLocal += line.quantity;
      else localKnown += line.quantity * line.unitCostLocal;
      if (line.unitCostReporting == null) missingReporting += line.quantity;
      else reportingKnown += line.quantity * line.unitCostReporting;
    }
    const localComplete = missingLocal <= QTY_EPS;
    const reportingComplete = missingReporting <= QTY_EPS;
    const costLocal = localComplete ? round6(localKnown) : null;
    const costReporting = reportingComplete ? round6(reportingKnown) : null;

    const movementNo = await nextSequence(conn, 'stock_movements', 'movement_no', 'MOV', 6);
    const [mov] = await conn.query(
      `INSERT INTO stock_movements (
        movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
        project_id, consumer_project_id, return_of_movement_id, source_type, source_id, movement_date, notes,
        cost_local, cost_reporting, cost_local_known, cost_reporting_known,
        uncosted_qty_local, uncosted_qty_reporting, cost_complete_local, cost_complete_reporting,
        cost_stale, created_by
      ) VALUES (?, 'PROJECT_RETURN_IN', ?, ?, ?, ?, ?, ?, ?, 'stock_movement', ?, CURDATE(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        movementNo,
        issue.product_id,
        issue.warehouse_id,
        quantity,
        issue.unit_code,
        issue.project_id,
        issue.consumer_project_id,
        movementId,
        movementId,
        notes,
        costLocal,
        costReporting,
        lines.some((l) => l.unitCostLocal != null) ? round6(localKnown) : null,
        lines.some((l) => l.unitCostReporting != null) ? round6(reportingKnown) : null,
        round6(missingLocal),
        round6(missingReporting),
        localComplete ? 1 : 0,
        reportingComplete ? 1 : 0,
        Number(issue.cost_stale) === 1 ? 1 : 0,
        userId
      ]
    );
    for (const line of lines) {
      await conn.query(
        `INSERT INTO stock_cost_returns (
          return_movement_id, consumption_id, layer_id, quantity,
          unit_cost_local_snapshot, unit_cost_reporting_snapshot
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [mov.insertId, line.consumptionId, line.layerId, line.quantity, line.unitCostLocal, line.unitCostReporting]
      );
    }
    await adjustBalance(conn, issue.product_id, issue.warehouse_id, issue.unit_code, quantity);

    const payload = {
      movement: { movementId: mov.insertId, movementNo },
      returnOf: { movementId, movementNo: issue.movement_no },
      quantity,
      remainingReturnable: round6(openQty - quantity),
      costLocal,
      costReporting,
      layers: lines.map((line) => ({ layerId: line.layerId, quantity: line.quantity }))
    };
    await conn.query(
      `UPDATE stock_out_requests
       SET http_status = 201, response_json = ?
       WHERE user_id = ? AND idempotency_key = ?`,
      [JSON.stringify(payload), userId, key]
    );
    return { replayed: false, payload };
  });
}

module.exports = { createIssueReturn };
