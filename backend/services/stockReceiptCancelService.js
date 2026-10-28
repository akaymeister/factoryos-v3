'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../config/db');
const { StockError, nextSequence } = require('./stockCommon');
const { adjustBalance } = require('./stockBalanceService');
const { claimStockOutRequest, parseIdempotencyKey } = require('./stockOutService');
const { recomputeOrderReceiptStatus } = require('./stockReceiptAcceptService');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');

const QTY_EPS = 0.000001;
const r6 = (value) => Math.round(Number(value) * 1e6) / 1e6;

function requireReason(value) {
  const reason = String(value ?? '').trim();
  if (reason.length < 5) throw new StockError('VALIDATION', 'Gerekçe en az 5 karakter olmalıdır', 400);
  return reason.slice(0, 500);
}

function isMissingSchema(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR');
}

async function rowsOrEmpty(runner, sql, params) {
  try {
    const result = await runner.query(sql, params);
    return Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  } catch (err) {
    if (isMissingSchema(err)) return [];
    throw err;
  }
}

/** Satıra bağlı açık tedarikçi borcu (POL-{id}) veya serbest bırakılmamış fatura eşleşmesi. */
async function financeLinks(runner, lineIds, receiptItemIds = []) {
  if (!lineIds.length) return { bills: [], matches: [] };
  const bills = await rowsOrEmpty(runner,
    `SELECT id, external_doc_no_normalized AS docNo, status
     FROM finance_supplier_bills
     WHERE external_doc_type = 'other'
       AND external_doc_no_normalized IN (?)
       AND status IN ('draft', 'posted')
       AND reversed_by_bill_id IS NULL`,
    [lineIds.map((id) => `POL-${id}`)]);
  const matches = receiptItemIds.length
    ? await rowsOrEmpty(runner,
      `SELECT id, goods_receipt_item_id AS itemId FROM finance_bill_matches
       WHERE goods_receipt_item_id IN (?) AND released_at IS NULL`,
      [receiptItemIds])
    : [];
  return { bills, matches };
}

async function auditOrder(conn, { entityType, entityId, action, userId, reason, metadata }) {
  await conn.query(
    `INSERT INTO purchase_audit_events (entity_type, entity_id, action, actor_user_id, reason, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [entityType, entityId, action, userId, reason, JSON.stringify(metadata)]
  );
}

/**
 * Mal kabul fişini iptal eder. Fiş ve satırları silinmez; durum cancelled olur.
 * Stok satırı için orijinal RECEIPT_IN hareketine bağlı RECEIPT_REVERSAL_OUT yazılır ve katman kapatılır.
 * Katmandan tüketim yapılmışsa veya satıra tedarikçi borcu / fatura eşleşmesi bağlıysa iptal yapılmaz.
 * Fatura, borç veya gider kaydı oluşturmaz.
 */
async function cancelGoodsReceipt(userId, receiptId, body, idempotencyKey) {
  const key = parseIdempotencyKey(idempotencyKey);
  if (!key) throw new StockError('VALIDATION', 'Mal kabul iptali için işlem anahtarı zorunludur', 400);
  const id = Number(receiptId);
  if (!Number.isInteger(id) || id <= 0) throw new StockError('VALIDATION', 'Mal kabul fişi seçilmelidir', 400);
  const reason = requireReason(body?.reason);
  const hash = crypto.createHash('sha256').update(JSON.stringify({ kind: 'goods_receipt_cancel', receiptId: id, reason })).digest('hex');

  return withTransaction(async (conn) => {
    const replay = await claimStockOutRequest(conn, userId, key, hash);
    if (replay) return { replayed: true, payload: replay };

    const [receiptRows] = await conn.query('SELECT * FROM goods_receipts WHERE id = ? FOR UPDATE', [id]);
    const receipt = receiptRows[0];
    if (!receipt) throw new StockError('NOT_FOUND', 'Mal kabul fişi bulunamadı', 404);
    if (receipt.status === 'cancelled') {
      throw new StockError('RECEIPT_ALREADY_CANCELLED', 'Mal kabul fişi zaten iptal edilmiş', 409);
    }
    await assertFiscalOpen([receipt.received_at], { conn, entity: 'goods_receipt_cancel', entityRef: id });
    const [orderRows] = await conn.query('SELECT id, order_no, status FROM purchase_orders WHERE id = ? FOR UPDATE', [receipt.purchase_order_id]);
    const order = orderRows[0];
    const [items] = await conn.query(
      `SELECT gri.id, gri.purchase_order_line_id AS lineId, gri.received_qty, gri.stock_movement_id
       FROM goods_receipt_items gri WHERE gri.goods_receipt_id = ? ORDER BY gri.id FOR UPDATE`,
      [id]
    );
    if (!items.length) throw new StockError('VALIDATION', 'Mal kabul fişinde satır yok', 409);
    const lineIds = [...new Set(items.map((item) => Number(item.lineId)))];
    const [lines] = await conn.query(
      'SELECT id, received_qty, line_status FROM purchase_order_lines WHERE id IN (?) FOR UPDATE',
      [lineIds]
    );
    const lineById = new Map(lines.map((line) => [Number(line.id), line]));

    const links = await financeLinks(conn, lineIds, items.map((item) => Number(item.id)));
    if (links.bills.length || links.matches.length) {
      throw new StockError(
        'RECEIPT_FINANCE_LINKED',
        'Satıra bağlı tedarikçi borcu veya fatura eşleşmesi var. Finans kaydı düzeltilmeden mal kabul iptal edilmez.',
        409
      );
    }

    const stockItems = [];
    for (const item of items) {
      const line = lineById.get(Number(item.lineId));
      if (!line || Number(line.received_qty) + QTY_EPS < Number(item.received_qty)) {
        throw new StockError('RECEIPT_LINE_MISMATCH', 'Sipariş satırının kabul miktarı fişle uyuşmuyor', 409);
      }
      if (item.stock_movement_id == null) continue;
      const [movRows] = await conn.query('SELECT * FROM stock_movements WHERE id = ?', [item.stock_movement_id]);
      const mov = movRows[0];
      if (!mov || mov.movement_type !== 'RECEIPT_IN' || Math.abs(Number(mov.quantity) - Number(item.received_qty)) > QTY_EPS) {
        throw new StockError('RECEIPT_LINE_MISMATCH', 'Mal kabul hareketi fiş satırıyla uyuşmuyor', 409);
      }
      await conn.query(
        'SELECT id FROM product_stock_balances WHERE product_id = ? AND warehouse_id = ? AND unit_code = ? FOR UPDATE',
        [mov.product_id, mov.warehouse_id, mov.unit_code]
      );
      const [layerRows] = await conn.query('SELECT * FROM stock_cost_layers WHERE source_movement_id = ? FOR UPDATE', [mov.id]);
      if (layerRows.length !== 1) throw new StockError('RECEIPT_LINE_MISMATCH', 'Mal kabul hareketinin FIFO katmanı bulunamadı', 409);
      const layer = layerRows[0];
      const [used] = await conn.query('SELECT COUNT(*) AS n FROM stock_cost_consumptions WHERE layer_id = ?', [layer.id]);
      if (Number(used[0].n) > 0 || Math.abs(Number(layer.quantity_remaining) - Number(layer.quantity_original)) > QTY_EPS) {
        throw new StockError(
          'RECEIPT_STOCK_CONSUMED',
          'Bu mal kabulden gelen stok kullanılmış. Önce tüketim iade edilmeden mal kabul iptal edilmez.',
          409
        );
      }
      stockItems.push({ item, mov, layer });
    }

    const reversals = [];
    for (const { item, mov, layer } of stockItems) {
      const qty = Number(item.received_qty);
      const unitLocal = layer.unit_cost_local == null ? null : Number(layer.unit_cost_local);
      const unitReporting = layer.unit_cost_base == null ? null : Number(layer.unit_cost_base);
      const costLocal = unitLocal == null ? null : r6(qty * unitLocal);
      const costReporting = unitReporting == null ? null : r6(qty * unitReporting);
      const movementNo = await nextSequence(conn, 'stock_movements', 'movement_no', 'MOV', 6);
      const [ins] = await conn.query(
        `INSERT INTO stock_movements (
          movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
          project_id, consumer_project_id, return_of_movement_id, source_type, source_id, movement_date, notes,
          cost_local, cost_reporting, cost_local_known, cost_reporting_known,
          uncosted_qty_local, uncosted_qty_reporting, cost_complete_local, cost_complete_reporting,
          cost_stale, created_by
        ) VALUES (?, 'RECEIPT_REVERSAL_OUT', ?, ?, ?, ?, ?, NULL, ?, 'goods_receipt', ?, CURDATE(), ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [movementNo, mov.product_id, mov.warehouse_id, qty, mov.unit_code, mov.project_id, mov.id, id, reason,
          costLocal, costReporting, costLocal, costReporting,
          unitLocal == null ? qty : 0, unitReporting == null ? qty : 0,
          unitLocal == null ? 0 : 1, unitReporting == null ? 0 : 1, userId]
      );
      const [upd] = await conn.query(
        `UPDATE stock_cost_layers SET quantity_remaining = 0
         WHERE id = ? AND ABS(quantity_remaining - quantity_original) <= 0.000001`,
        [layer.id]
      );
      if (upd.affectedRows !== 1) throw new StockError('RECEIPT_STOCK_CONSUMED', 'Mal kabul katmanı değişti', 409);
      await conn.query(
        `INSERT INTO stock_cost_consumptions (movement_id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot)
         VALUES (?, ?, ?, ?, ?)`,
        [ins.insertId, layer.id, qty, unitLocal, unitReporting]
      );
      await adjustBalance(conn, mov.product_id, mov.warehouse_id, mov.unit_code, -qty);
      reversals.push({ movementId: ins.insertId, movementNo, reversesMovementId: Number(mov.id), quantity: qty });
    }

    for (const item of items) {
      await conn.query(
        'UPDATE purchase_order_lines SET received_qty = received_qty - ? WHERE id = ?',
        [item.received_qty, item.lineId]
      );
    }
    await conn.query(
      `UPDATE goods_receipts SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [reason, userId, id]
    );
    await recomputeOrderReceiptStatus(conn, order.id);
    const [orderAfter] = await conn.query('SELECT status, receipt_status FROM purchase_orders WHERE id = ?', [order.id]);
    if (orderAfter[0].status === 'completed' && orderAfter[0].receipt_status !== 'received') {
      await conn.query(`UPDATE purchase_orders SET status = 'finance_notified' WHERE id = ?`, [order.id]);
    }
    await auditOrder(conn, {
      entityType: 'order',
      entityId: order.id,
      action: 'receipt_cancel',
      userId,
      reason,
      metadata: {
        receiptId: id,
        receiptNo: receipt.receipt_no,
        items: items.map((item) => ({ lineId: Number(item.lineId), receivedQty: Number(item.received_qty) })),
        reversals
      }
    });
    const [finalOrder] = await conn.query('SELECT status, receipt_status FROM purchase_orders WHERE id = ?', [order.id]);
    const payload = {
      receiptId: id,
      receiptNo: receipt.receipt_no,
      orderId: Number(order.id),
      orderNo: order.order_no,
      orderStatus: finalOrder[0].status,
      receiptStatus: finalOrder[0].receipt_status,
      reversals
    };
    await conn.query(
      'UPDATE stock_out_requests SET http_status = 201, response_json = ? WHERE user_id = ? AND idempotency_key = ?',
      [JSON.stringify(payload), userId, key]
    );
    return { replayed: false, payload };
  });
}

/**
 * Teslim edilmeyen sipariş miktarını gerekçeyle kapatır. Teslim alınan miktar değişmez.
 * Kısmi teslimde satır teslim alınan miktara indirilir; kapanan miktar aynı fiyatlarla
 * cancelled_with_reason durumunda ayrı satır olarak saklanır. Hiç teslim yoksa satır gerekçeyle kapanır.
 * Satıra tedarikçi borcu bağlıysa kapatılmaz (borç sipariş miktarıyla oluşmuştur).
 */
async function closeOrderLineRemainder(userId, orderId, lineId, body) {
  const reason = requireReason(body?.reason);
  return withTransaction(async (conn) => {
    const [orderRows] = await conn.query('SELECT id, order_no, status FROM purchase_orders WHERE id = ? FOR UPDATE', [orderId]);
    const order = orderRows[0];
    if (!order) throw new StockError('NOT_FOUND', 'Sipariş bulunamadı', 404);
    if (!['in_processing', 'finance_notified', 'completed'].includes(order.status)) {
      throw new StockError('VALIDATION', 'Bu sipariş durumunda kalan miktar kapatılamaz', 409);
    }
    const [lineRows] = await conn.query('SELECT * FROM purchase_order_lines WHERE id = ? AND order_id = ? FOR UPDATE', [lineId, orderId]);
    const line = lineRows[0];
    if (!line) throw new StockError('NOT_FOUND', 'Satır bulunamadı', 404);
    if (line.line_status !== 'active') throw new StockError('LINE_NOT_ACTIVE', 'Satır aktif değil', 409);
    const ordered = Number(line.quantity);
    const received = Number(line.received_qty || 0);
    const remaining = r6(ordered - received);
    if (remaining <= QTY_EPS) throw new StockError('NOTHING_TO_CLOSE', 'Satırda teslim bekleyen miktar yok', 409);

    const links = await financeLinks(conn, [Number(line.id)]);
    if (links.bills.length) {
      throw new StockError(
        'LINE_FINANCE_LINKED',
        'Satıra bağlı tedarikçi borcu var. Borç düzeltilmeden kalan miktar kapatılmaz.',
        409
      );
    }

    const total = (unit, qty) => (unit == null ? null : r6(Number(unit) * qty));
    let closedLineId = Number(line.id);
    if (received <= QTY_EPS) {
      await conn.query(
        `UPDATE purchase_order_lines SET line_status = 'cancelled_with_reason', cancel_reason = ? WHERE id = ?`,
        [reason, line.id]
      );
    } else {
      await conn.query(
        'UPDATE purchase_order_lines SET quantity = ?, line_total_local = ?, line_total_reporting = ? WHERE id = ?',
        [received, total(line.unit_price_local, received), total(line.unit_price_reporting, received), line.id]
      );
      const [maxRows] = await conn.query('SELECT COALESCE(MAX(line_no), 0) AS n FROM purchase_order_lines WHERE order_id = ?', [orderId]);
      const [ins] = await conn.query(
        `INSERT INTO purchase_order_lines (
          order_id, request_line_id, line_no, line_type, product_id, item_description, warehouse_id, supplier_id, unit_code,
          quantity, received_qty, unit_price_transaction, transaction_currency, fx_rate_to_local, fx_rate_to_reporting,
          unit_price_local, unit_price_reporting, line_total_local, line_total_reporting, line_status, cancel_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'cancelled_with_reason', ?)`,
        [orderId, line.request_line_id, Number(maxRows[0].n) + 1, line.line_type, line.product_id, line.item_description,
          line.warehouse_id, line.supplier_id, line.unit_code, remaining, line.unit_price_transaction, line.transaction_currency,
          line.fx_rate_to_local, line.fx_rate_to_reporting, line.unit_price_local, line.unit_price_reporting,
          total(line.unit_price_local, remaining), total(line.unit_price_reporting, remaining), reason]
      );
      closedLineId = ins.insertId;
    }
    await recomputeOrderReceiptStatus(conn, orderId);
    await auditOrder(conn, {
      entityType: 'order_line',
      entityId: Number(line.id),
      action: 'line_remainder_close',
      userId,
      reason,
      metadata: { orderId: Number(orderId), orderedQty: ordered, receivedQty: received, closedQty: remaining, closedLineId }
    });
    const [after] = await conn.query('SELECT status, receipt_status FROM purchase_orders WHERE id = ?', [orderId]);
    return {
      orderId: Number(orderId),
      orderNo: order.order_no,
      lineId: Number(line.id),
      receivedQty: received,
      closedQty: remaining,
      closedLineId,
      orderStatus: after[0].status,
      receiptStatus: after[0].receipt_status
    };
  });
}

/** Mal kabul detayındaki fiş listesi ve iptal/kapatma uygunluğu (yalnız okur). */
async function receiptActionsForOrder(orderId) {
  const receipts = await query(
    `SELECT gr.*, u.full_name AS received_by_name, cu.full_name AS cancelled_by_name
     FROM goods_receipts gr
     LEFT JOIN users u ON u.id = gr.received_by
     LEFT JOIN users cu ON cu.id = gr.cancelled_by
     WHERE gr.purchase_order_id = :orderId
     ORDER BY gr.id`,
    { orderId }
  ).catch((err) => {
    if (isMissingSchema(err)) return [];
    throw err;
  });
  const orderLines = await query('SELECT id FROM purchase_order_lines WHERE order_id = :orderId', { orderId });
  const runner = { query: (sql, params) => query(sql, params) };
  const lineLinks = await financeLinks(runner, orderLines.map((l) => Number(l.id)));
  const billLines = new Set(lineLinks.bills.map((b) => Number(String(b.docNo).replace('POL-', ''))));
  if (!receipts.length) return { receipts: [], blockedLines: billLines };
  const items = await query(
    `SELECT gri.id, gri.goods_receipt_id, gri.purchase_order_line_id AS lineId, gri.received_qty, gri.stock_movement_id,
            pol.line_type, pol.unit_code, COALESCE(sp.display_name, pol.item_description) AS product_name,
            scl.quantity_original, scl.quantity_remaining,
            (SELECT COUNT(*) FROM stock_cost_consumptions c WHERE c.layer_id = scl.id) AS consumed
     FROM goods_receipt_items gri
     INNER JOIN purchase_order_lines pol ON pol.id = gri.purchase_order_line_id
     LEFT JOIN stock_products sp ON sp.id = pol.product_id
     LEFT JOIN stock_cost_layers scl ON scl.source_movement_id = gri.stock_movement_id
     WHERE gri.goods_receipt_id IN (:ids)
     ORDER BY gri.id`,
    { ids: receipts.map((r) => r.id) }
  );
  const lineIds = [...new Set(items.map((i) => Number(i.lineId)))];
  const links = await financeLinks(runner, lineIds, items.map((i) => Number(i.id)));
  const matchedItems = new Set(links.matches.map((m) => Number(m.itemId)));
  return {
    blockedLines: billLines,
    receipts: receipts.map((receipt) => {
      const own = items.filter((i) => Number(i.goods_receipt_id) === Number(receipt.id));
      const consumed = own.some((i) => i.stock_movement_id != null
        && (Number(i.consumed) > 0 || Math.abs(Number(i.quantity_original) - Number(i.quantity_remaining)) > QTY_EPS));
      const financeLinked = own.some((i) => billLines.has(Number(i.lineId)) || matchedItems.has(Number(i.id)));
      let blockedReason = null;
      if (receipt.status === 'cancelled') blockedReason = 'cancelled';
      else if (financeLinked) blockedReason = 'finance_linked';
      else if (consumed) blockedReason = 'stock_consumed';
      return {
        id: Number(receipt.id),
        receiptNo: receipt.receipt_no,
        status: receipt.status,
        receivedAt: receipt.received_at,
        receivedByName: receipt.received_by_name || null,
        cancelReason: receipt.cancel_reason || null,
        cancelledAt: receipt.cancelled_at || null,
        cancelledByName: receipt.cancelled_by_name || null,
        canCancel: blockedReason == null,
        blockedReason,
        items: own.map((i) => ({
          lineId: Number(i.lineId),
          lineType: i.line_type,
          productName: i.product_name,
          receivedQty: Number(i.received_qty),
          unitCode: i.unit_code
        }))
      };
    })
  };
}

module.exports = { cancelGoodsReceipt, closeOrderLineRemainder, receiptActionsForOrder, financeLinks };
