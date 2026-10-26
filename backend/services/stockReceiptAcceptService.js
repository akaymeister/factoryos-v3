'use strict';

const { getPool } = require('../config/db');
const { StockError } = require('./stockCommon');
const { recordInbound } = require('./stockBalanceService');
const { getDocumentPrefixes } = require('./documentPrefixesService');
const { nextDocumentNo, computeLinePrices, getCurrencyCodes } = require('./purchasingCommon');

function parseReceiptQty(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new StockError('VALIDATION', 'Geçersiz miktar', 400);
  return n;
}

async function recomputeOrderReceiptStatus(conn, orderId) {
  const [lines] = await conn.query(
    `SELECT quantity, received_qty, line_status FROM purchase_order_lines WHERE order_id = ?`,
    [orderId]
  );
  const active = lines.filter((l) => l.line_status === 'active');
  if (!active.length) {
    await conn.query(`UPDATE purchase_orders SET receipt_status = 'cancelled' WHERE id = ?`, [orderId]);
    return;
  }
  let allReceived = true;
  let anyReceived = false;
  for (const line of active) {
    const recv = Number(line.received_qty || 0);
    const qty = Number(line.quantity || 0);
    if (recv > 0) anyReceived = true;
    if (recv + 0.000001 < qty) allReceived = false;
  }
  const status = allReceived ? 'received' : (anyReceived ? 'partial_received' : 'waiting_receipt');
  await conn.query(`UPDATE purchase_orders SET receipt_status = ? WHERE id = ?`, [status, orderId]);
  if (allReceived) {
    await conn.query(`UPDATE purchase_orders SET status = 'completed' WHERE id = ? AND status = 'finance_notified'`, [orderId]);
  }
}

async function acceptPurchaseReceipt(userId, orderId, body = {}) {
  const currencies = await getCurrencyCodes();
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [orderRows] = await conn.query(
      `SELECT o.*, r.project_id, r.target_type, r.factory_id
       FROM purchase_orders o
       INNER JOIN purchase_requests r ON r.id = o.request_id
       WHERE o.id = ? FOR UPDATE`,
      [orderId]
    );
    if (!orderRows.length) throw new StockError('NOT_FOUND', 'Sipariş bulunamadı', 404);
    const order = orderRows[0];
    if (!['finance_notified', 'completed', 'in_processing'].includes(order.status)) {
      throw new StockError('VALIDATION', 'Mal kabul için fiş işlenmiş olmalıdır', 400);
    }
    if (order.receipt_status === 'received') {
      throw new StockError('VALIDATION', 'Sipariş zaten tamamen kabul edilmiş', 400);
    }

    const [lineRows] = await conn.query(
      `SELECT pol.*, prl.project_id AS line_project_id, prl.factory_id AS line_factory_id
       FROM purchase_order_lines pol
       LEFT JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
       WHERE pol.order_id = ? AND pol.line_status = 'active'
       ORDER BY pol.line_no`,
      [orderId]
    );
    const inputLines = Array.isArray(body.lines) ? body.lines : [];
    const lineMap = new Map(inputLines.map((l) => [Number(l.lineId || l.id), l]));

    const prefixes = await getDocumentPrefixes();
    const receiptNo = await nextDocumentNo('goods_receipts', 'receipt_no', prefixes.stockPrefix || 'GR');

    const [grIns] = await conn.query(
      `INSERT INTO goods_receipts (receipt_no, purchase_order_id, status, notes, received_by)
       VALUES (?, ?, 'posted', ?, ?)`,
      [receiptNo, orderId, body.notes || null, userId]
    );
    const receiptId = grIns.insertId;

    let postedAny = false;
    for (const line of lineRows) {
      const input = lineMap.get(line.id);
      if (!input) continue;
      const receivedQty = parseReceiptQty(input.receivedQty);
      if (receivedQty <= 0) continue;
      const ordered = Number(line.quantity);
      const prevReceived = Number(line.received_qty || 0);
      const nextReceived = prevReceived + receivedQty;
      if (nextReceived > ordered + 0.000001) {
        throw new StockError('VALIDATION', 'Gelen miktar sipariş miktarını aşamaz', 400);
      }

      const priced = computeLinePrices({
        quantity: line.quantity,
        unit_price_transaction: line.unit_price_transaction,
        transaction_currency: line.transaction_currency,
        fx_rate_to_local: line.fx_rate_to_local,
        fx_rate_to_reporting: line.fx_rate_to_reporting
      }, currencies);
      const unitCostLocal = priced.unit_price_local != null
        ? priced.unit_price_local
        : (line.unit_price_local != null ? Number(line.unit_price_local) : null);
      const unitCostBase = priced.unit_price_reporting != null
        ? priced.unit_price_reporting
        : (line.unit_price_reporting != null ? Number(line.unit_price_reporting) : null);
      const fxReporting = priced.fx_rate_to_reporting;

      const isFactoryLine = line.line_project_id == null && line.line_factory_id != null;
      if (line.line_project_id == null && !isFactoryLine) {
        throw new StockError(
          'PROJECT_LINE_MISSING',
          'Mal kabul satırının talep satırı veya proje kimliği yok. Üst talebin projesine düşülmez.',
          409
        );
      }
      const lineType = line.line_type || 'stock';
      if (lineType !== 'stock' && !isFactoryLine) {
        throw new StockError('VALIDATION', 'Stok dışı satır yalnız fabrika siparişinde kabul edilir', 409);
      }

      // Hizmet ve duran varlık satırı teslim alındı olarak işaretlenir; stok miktarı ve maliyet katmanı oluşmaz.
      let movementId = null;
      if (lineType === 'stock') {
        ({ movementId } = await recordInbound(conn, {
          userId,
          productId: line.product_id,
          warehouseId: line.warehouse_id,
          quantity: receivedQty,
          unitCode: line.unit_code,
          movementType: 'RECEIPT_IN',
          projectId: isFactoryLine ? null : Number(line.line_project_id),
          sourceType: 'goods_receipt',
          sourceId: receiptId,
          notes: input.lineNote || input.note || null,
          unitCostTransaction: line.unit_price_transaction,
          transactionCurrency: line.transaction_currency,
          unitCostLocal,
          unitCostBase,
          fxRateToLocal: line.fx_rate_to_local,
          fxRateToBase: fxReporting,
          pendingCost: unitCostLocal == null
        }));
      }

      await conn.query(
        `UPDATE purchase_order_lines SET received_qty = ? WHERE id = ?`,
        [nextReceived, line.id]
      );

      const varianceQty = nextReceived - ordered;
      await conn.query(
        `INSERT INTO goods_receipt_items (goods_receipt_id, purchase_order_line_id, received_qty, variance_qty, line_note, stock_movement_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [receiptId, line.id, receivedQty, varianceQty, input.lineNote || input.note || null, movementId]
      );
      postedAny = true;
    }

    if (!postedAny) throw new StockError('VALIDATION', 'En az bir satırda kabul miktarı girilmelidir', 400);

    await recomputeOrderReceiptStatus(conn, orderId);
    await conn.commit();

    return { receiptId, receiptNo, orderId };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { acceptPurchaseReceipt, recomputeOrderReceiptStatus };
