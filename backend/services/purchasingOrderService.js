'use strict';

const { query, getPool } = require('../config/db');
const { parseExact, toDb, SCALE } = require('../utils/exactMoney');
const { getDocumentPrefixes } = require('./documentPrefixesService');
const {
  PurchasingError,
  parsePositiveQty,
  requireReason,
  nextDocumentNo,
  redactPurchasingCostFields,
  redactLines,
  computeLinePrices,
  getCurrencyCodes,
  assertAllowedPricingCurrency,
  userCanViewPurchasingCost
} = require('./purchasingCommon');
const { logPurchaseAudit } = require('./purchasingAuditService');
const { notifyOrderCompleted } = require('./purchasingNotificationService');
const { syncPurchaseCostsToStock, costDatesForPurchaseLines } = require('./stockCostEngine');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');
const { targetFields, targetFilterSql } = require('./purchasingTargetService');

const ORDER_TARGET_SELECT = `p.project_name AS project_name, p.project_code,
            r.target_type, r.factory_id, f.code AS factory_code, f.name AS factory_name`;
const ORDER_TARGET_JOIN = `LEFT JOIN projects p ON p.id = r.project_id
     LEFT JOIN factories f ON f.id = r.factory_id`;

function mapOrderRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    orderNo: row.order_no,
    requestId: row.request_id,
    requestNo: row.request_no || null,
    status: row.status,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name || null,
    companyCode: row.company_code || null,
    legacySupplierCode: row.legacy_supplier_code || null,
    paymentSourceType: row.payment_source_type,
    transactionCurrency: row.transaction_currency,
    fxRateToLocal: row.fx_rate_to_local != null ? Number(row.fx_rate_to_local) : null,
    fxRateToReporting: row.fx_rate_to_reporting != null ? Number(row.fx_rate_to_reporting) : null,
    receiptStatus: row.receipt_status,
    processedBy: row.processed_by,
    completedAt: row.completed_at,
    financeNotifiedAt: row.finance_notified_at,
    notes: row.notes,
    projectName: row.project_name || null,
    projectCode: row.project_code || null,
    ...targetFields(row),
    requestedByName: row.requested_by_name || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapOrderLineRow(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    lineNo: row.line_no,
    lineType: row.line_type || 'stock',
    itemDescription: row.item_description || null,
    productId: row.product_id,
    productCode: row.product_code || null,
    displayName: row.display_name || row.item_description || null,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name || null,
    subcategoryId: row.subcategory_id || null,
    subcategoryName: row.subcategory_name || null,
    supplierId: row.supplier_id || null,
    supplierName: row.supplier_name || null,
    unitCode: row.unit_code,
    quantity: Number(row.quantity),
    receivedQty: row.received_qty != null ? Number(row.received_qty) : 0,
    unitPriceTransaction: row.unit_price_transaction != null ? Number(row.unit_price_transaction) : null,
    transactionCurrency: row.transaction_currency,
    fxRateToLocal: row.fx_rate_to_local != null ? Number(row.fx_rate_to_local) : null,
    fxRateToReporting: row.fx_rate_to_reporting != null ? Number(row.fx_rate_to_reporting) : null,
    unitPriceLocal: row.unit_price_local != null ? Number(row.unit_price_local) : null,
    unitPriceReporting: row.unit_price_reporting != null ? Number(row.unit_price_reporting) : null,
    lineTotalLocal: row.line_total_local != null ? Number(row.line_total_local) : null,
    lineTotalReporting: row.line_total_reporting != null ? Number(row.line_total_reporting) : null,
    lineStatus: row.line_status,
    cancelReason: row.cancel_reason || null,
    brandName: row.brand_name || null,
    stockOnHand: row.stock_qty != null ? Number(row.stock_qty) : 0
  };
}

async function loadOrderLines(orderId) {
  const rows = await query(
    `SELECT l.*, w.name AS warehouse_name, p.product_code, p.display_name, br.brand_name,
            sc.category_name AS subcategory_name, COALESCE(fp.name, s.supplier_name) AS supplier_name,
            prl.subcategory_id, COALESCE(psb.quantity, 0) AS stock_qty
     FROM purchase_order_lines l
     LEFT JOIN stock_warehouses w ON w.id = l.warehouse_id
     LEFT JOIN stock_products p ON p.id = l.product_id
     LEFT JOIN stock_brands br ON br.id = p.brand_id
     LEFT JOIN purchase_suppliers s ON s.id = l.supplier_id
     LEFT JOIN finance_party_supplier_links psl ON psl.purchase_supplier_id = s.id
     LEFT JOIN finance_parties fp ON fp.id = psl.party_id
     LEFT JOIN purchase_request_lines prl ON prl.id = l.request_line_id
     LEFT JOIN stock_categories sc ON sc.id = prl.subcategory_id
     LEFT JOIN product_stock_balances psb
       ON psb.product_id = l.product_id AND psb.warehouse_id = l.warehouse_id AND psb.unit_code = l.unit_code
     WHERE l.order_id = :orderId
     ORDER BY l.line_no`,
    { orderId }
  );
  return rows.map(mapOrderLineRow);
}

async function getOrderById(id, canViewCost = false) {
  const rows = await query(
    `SELECT o.*, r.request_no, ${ORDER_TARGET_SELECT},
            COALESCE(fp.name, s.supplier_name) AS supplier_name,
            fp.party_code AS company_code, s.supplier_code AS legacy_supplier_code,
            u.full_name AS requested_by_name
     FROM purchase_orders o
     INNER JOIN purchase_requests r ON r.id = o.request_id
     ${ORDER_TARGET_JOIN}
     LEFT JOIN purchase_suppliers s ON s.id = o.supplier_id
     LEFT JOIN finance_party_supplier_links psl ON psl.purchase_supplier_id = s.id
     LEFT JOIN finance_parties fp ON fp.id = psl.party_id
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE o.id = :id`,
    { id }
  );
  if (!rows.length) throw new PurchasingError('NOT_FOUND', 'Satınalma fişi bulunamadı', 404);
  const order = mapOrderRow(rows[0]);
  const currencies = await getCurrencyCodes();
  order.localCurrencyCode = currencies.localCurrencyCode;
  order.reportingCurrencyCode = currencies.reportingCurrencyCode;
  order.allowedPricingCurrencies = currencies.allowedPricingCurrencies;
  order.lines = redactLines(await loadOrderLines(id), canViewCost);
  return redactPurchasingCostFields(order, canViewCost);
}

function bucketWhere(bucket) {
  switch (bucket) {
    case 'new':
      return ` AND o.status = 'po_issued'`;
    case 'in_progress':
      return ` AND o.status = 'in_processing'`;
    case 'fx_pending':
      return ` AND o.status = 'in_processing' AND (o.transaction_currency IS NULL OR o.fx_rate_to_local IS NULL)`;
    case 'finance_pending':
      return ` AND o.status = 'finance_notified'`;
    case 'completed':
      return ` AND o.status IN ('finance_notified','completed')`;
    case 'done':
      return ` AND o.status IN ('finance_notified','completed')`;
    default:
      return '';
  }
}

async function listOrders(queryParams = {}, canViewCost = false) {
  const bucket = String(queryParams.bucket || queryParams.listType || 'all').toLowerCase();
  const limit = Math.min(Math.max(parseInt(queryParams.limit, 10) || 50, 1), 50);
  const offset = Math.max(parseInt(queryParams.offset, 10) || 0, 0);
  const extra = bucketWhere(bucket) + targetFilterSql(queryParams.target);
  const params = { limit, offset };

  const totalRows = await query(
    `SELECT COUNT(*) AS total FROM purchase_orders o
     INNER JOIN purchase_requests r ON r.id = o.request_id
     WHERE 1=1 ${extra}`,
    params
  );
  const rows = await query(
    `SELECT o.*, r.request_no, ${ORDER_TARGET_SELECT},
            COALESCE(fp.name, s.supplier_name) AS supplier_name,
            fp.party_code AS company_code, s.supplier_code AS legacy_supplier_code,
            u.full_name AS requested_by_name
     FROM purchase_orders o
     INNER JOIN purchase_requests r ON r.id = o.request_id
     ${ORDER_TARGET_JOIN}
     LEFT JOIN purchase_suppliers s ON s.id = o.supplier_id
     LEFT JOIN finance_party_supplier_links psl ON psl.purchase_supplier_id = s.id
     LEFT JOIN finance_parties fp ON fp.id = psl.party_id
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE 1=1 ${extra}
     ORDER BY o.updated_at DESC
     LIMIT :limit OFFSET :offset`,
    params
  );

  const items = rows.map((row) => redactPurchasingCostFields(mapOrderRow(row), canViewCost));
  return { items, total: Number(totalRows[0]?.total || 0), limit, offset, bucket };
}

async function createPurchaseOrderFromRequest(userId, requestId) {
  const existing = await query(`SELECT id FROM purchase_orders WHERE request_id = :requestId`, { requestId });
  if (existing.length) throw new PurchasingError('VALIDATION', 'Fiş zaten oluşmuş', 400);

  const prefixes = await getDocumentPrefixes();
  const orderNo = await nextDocumentNo('purchase_orders', 'order_no', prefixes.purchasePrefix || 'PO');

  const lines = await query(
    `SELECT * FROM purchase_request_lines
     WHERE request_id = :requestId AND line_status IN ('active','qty_revised')
     ORDER BY line_no`,
    { requestId }
  );
  if (!lines.length) throw new PurchasingError('VALIDATION', 'Aktif talep satırı yok', 400);

  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [ins] = await conn.query(
      `INSERT INTO purchase_orders (order_no, request_id, status, receipt_status)
       VALUES (?, ?, 'po_issued', 'waiting_receipt')`,
      [orderNo, requestId]
    );
    const orderId = ins.insertId;
    for (const line of lines) {
      const qty = line.approved_qty != null ? line.approved_qty : line.requested_qty;
      await conn.query(
        `INSERT INTO purchase_order_lines
         (order_id, request_line_id, line_no, line_type, product_id, item_description, warehouse_id, unit_code, quantity, line_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
        [orderId, line.id, line.line_no, line.line_type || 'stock', line.product_id, line.item_description || null, line.warehouse_id, line.unit_code, qty]
      );
    }
    await conn.commit();
    await logPurchaseAudit({
      entityType: 'order',
      entityId: orderId,
      action: 'po_issued',
      actorUserId: userId,
      metadata: { requestId }
    });
    return getOrderById(orderId, true);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

function orderMoney(quantity, unitPrice) {
  const qty = parseExact(quantity);
  const unit = parseExact(unitPrice);
  if (qty <= 0n || unit <= 0n) return null;
  const amount = (qty * unit + (SCALE / 2n)) / SCALE;
  return amount > 0n ? { amount: toDb(amount), quantity: toDb(qty) } : null;
}

async function openBillsForLine(lineId) {
  return query(
    `SELECT bill.id, DATE_FORMAT(bill.posting_date, '%Y-%m-%d') AS posting_date, COALESCE(paid.amount, 0) AS paid_amount
     FROM finance_supplier_bills bill
     LEFT JOIN (
       SELECT a.bill_id, SUM(a.amount) AS amount
       FROM finance_ap_allocations a
       INNER JOIN finance_ap_events e ON e.id = a.event_id
       WHERE a.reversed_by_allocation_id IS NULL
         AND a.reverses_allocation_id IS NULL
         AND e.event_type IN ('settlement', 'historical_link')
       GROUP BY a.bill_id
     ) paid ON paid.bill_id = bill.id
     WHERE bill.external_doc_type = 'other'
       AND bill.external_doc_no_normalized = :docNo
       AND bill.bill_role = 'debt'
       AND bill.status = 'posted'
       AND bill.reversed_by_bill_id IS NULL`,
    { docNo: `POL-${lineId}` }
  );
}

function billIsPaid(row) {
  try {
    return parseExact(row.paid_amount) > 0n;
  } catch {
    return Number(row.paid_amount) > 0;
  }
}

async function updateOrder(userId, id, body = {}) {
  const existing = await getOrderById(id, true);
  if (existing.status === 'cancelled') {
    throw new PurchasingError('VALIDATION', 'İptal edilmiş fiş düzenlenemez', 400);
  }
  const correcting = ['completed', 'finance_notified'].includes(existing.status);
  const correctionReason = correcting
    ? requireReason(body.correctionReason, 'Düzeltme açıklaması')
    : null;
  if (existing.status === 'po_issued') {
    throw new PurchasingError('VALIDATION', 'Önce siparişi işleme alın', 400);
  }
  if (correcting && Array.isArray(body.lines)) {
    for (const line of body.lines) {
      if (!line.id) continue;
      const current = (existing.lines || []).find((row) => Number(row.id) === Number(line.id));
      const bills = await openBillsForLine(line.id);
      if (!bills.some(billIsPaid)) continue;
      const supplierChanged = line.supplierId != null && current && Number(line.supplierId) !== Number(current.supplierId || existing.supplierId);
      const priceChanged = line.unitPriceTransaction != null && current && Number(line.unitPriceTransaction) !== Number(current.unitPriceTransaction);
      const currencyChanged = line.transactionCurrency && current && line.transactionCurrency !== current.transactionCurrency;
      const fxChanged = line.fxRateToLocal != null && current && Number(line.fxRateToLocal) !== Number(current.fxRateToLocal);
      if (fxChanged && bills.length) {
        throw new PurchasingError('VALIDATION', 'Borcu yazılmış satırın kuru değiştirilemez. Kur, borç günündeki fiş kurudur.', 409);
      }
      if (supplierChanged || priceChanged || currencyChanged) {
        throw new PurchasingError('VALIDATION', 'Ödemesi yazılmış satırın fiyatı değiştirilemez. Önce ödemeyi geri alın.', 409);
      }
    }
  }

  const currencies = await getCurrencyCodes();
  const allowed = currencies.allowedPricingCurrencies;
  if (body.transactionCurrency != null) {
    body.transactionCurrency = assertAllowedPricingCurrency(body.transactionCurrency, allowed);
  }
  if (Array.isArray(body.lines)) {
    for (const line of body.lines) {
      if (line.transactionCurrency != null) {
        line.transactionCurrency = assertAllowedPricingCurrency(line.transactionCurrency, allowed);
      }
    }
    const repriced = body.lines.filter((line) => {
      const current = line.id && (existing.lines || []).find((row) => Number(row.id) === Number(line.id));
      if (!current) return false;
      return Number(line.unitPriceTransaction ?? null) !== Number(current.unitPriceTransaction ?? null)
        || (line.transactionCurrency || body.transactionCurrency || null) !== (current.transactionCurrency || null)
        || (line.fxRateToLocal != null && Number(line.fxRateToLocal) !== Number(current.fxRateToLocal));
    });
    if (repriced.length) {
      const billDates = [];
      for (const line of repriced) billDates.push(...(await openBillsForLine(line.id)).map((bill) => bill.posting_date));
      const stockDates = await costDatesForPurchaseLines(repriced.map((line) => line.id));
      await assertFiscalOpen([...stockDates, ...billDates], {
        entity: 'purchase_order_price',
        entityRef: id
      });
    }
  }

  await query(
    `UPDATE purchase_orders SET
      payment_source_type = :paymentSourceType,
      transaction_currency = :transactionCurrency,
      fx_rate_to_local = :fxRateToLocal,
      fx_rate_to_reporting = :fxRateToReporting,
      notes = :notes,
      supplier_id = :supplierId,
      processed_by = :userId
     WHERE id = :id`,
    {
      id,
      supplierId: body.supplierId != null ? Number(body.supplierId) : existing.supplierId,
      paymentSourceType: body.paymentSourceType ?? existing.paymentSourceType,
      transactionCurrency: body.transactionCurrency ?? existing.transactionCurrency,
      fxRateToLocal: body.fxRateToLocal != null ? Number(body.fxRateToLocal) : existing.fxRateToLocal,
      fxRateToReporting: body.fxRateToReporting != null ? Number(body.fxRateToReporting) : existing.fxRateToReporting,
      notes: body.notes ?? existing.notes,
      userId
    }
  );

  if (Array.isArray(body.lines)) {
    for (const line of body.lines) {
      if (!line.id) continue;
      const txCurrency = line.transactionCurrency || body.transactionCurrency;
      const fxLocal = line.fxRateToLocal != null ? Number(line.fxRateToLocal) : (body.fxRateToLocal != null ? Number(body.fxRateToLocal) : null);
      const computed = computeLinePrices({
        quantity: line.quantity,
        unit_price_transaction: line.unitPriceTransaction,
        transaction_currency: txCurrency,
        fx_rate_to_local: fxLocal,
        fx_rate_to_reporting: line.fxRateToReporting ?? body.fxRateToReporting
      }, currencies);
      await query(
        `UPDATE purchase_order_lines SET
          supplier_id = :supplierId,
          unit_price_transaction = :unitPriceTransaction,
          transaction_currency = :transactionCurrency,
          fx_rate_to_local = :fxRateToLocal,
          fx_rate_to_reporting = :fxRateToReporting,
          unit_price_local = :unitPriceLocal,
          unit_price_reporting = :unitPriceReporting,
          line_total_local = :lineTotalLocal,
          line_total_reporting = :lineTotalReporting
         WHERE id = :lineId AND order_id = :orderId`,
        {
          lineId: line.id,
          orderId: id,
          supplierId: line.supplierId != null ? Number(line.supplierId) : null,
          unitPriceTransaction: line.unitPriceTransaction != null ? Number(line.unitPriceTransaction) : null,
          transactionCurrency: txCurrency,
          fxRateToLocal: computed.fx_rate_to_local,
          fxRateToReporting: computed.fx_rate_to_reporting,
          unitPriceLocal: computed.unit_price_local,
          unitPriceReporting: computed.unit_price_reporting,
          lineTotalLocal: computed.line_total_local,
          lineTotalReporting: computed.line_total_reporting
        }
      );
      if (correcting && line.unitPriceTransaction != null && txCurrency) {
        const money = orderMoney(line.quantity, line.unitPriceTransaction);
        if (money) {
          const bills = await openBillsForLine(line.id);
          for (const bill of bills) {
            if (billIsPaid(bill)) continue;
            await query(
              `UPDATE finance_supplier_bills SET amount = :amount, currency_code = :currency WHERE id = :id`,
              { id: bill.id, amount: money.amount, currency: txCurrency }
            );
            await query(
              `UPDATE finance_supplier_bill_lines SET quantity = :quantity, amount = :amount WHERE bill_id = :billId AND line_no = 1`,
              { billId: bill.id, quantity: money.quantity, amount: money.amount }
            );
          }
        }
      }
    }
    const firstSupplier = body.lines.find((l) => l.supplierId)?.supplierId;
    if (firstSupplier) {
      await query(`UPDATE purchase_orders SET supplier_id = :supplierId WHERE id = :id AND supplier_id IS NULL`, {
        id,
        supplierId: Number(firstSupplier)
      });
    }
  }

  await syncPurchaseCostsToStock(id);
  await logPurchaseAudit({
    entityType: 'order',
    entityId: id,
    action: correcting ? 'pricing_corrected' : 'pricing_saved',
    actorUserId: userId,
    reason: correctionReason
  });
  return getOrderById(id, true);
}

async function startOrderProcessing(userId, id) {
  const order = await getOrderById(id, true);
  if (order.status !== 'po_issued') {
    throw new PurchasingError('VALIDATION', 'Sipariş zaten işleme alınmış', 400);
  }
  await query(
    `UPDATE purchase_orders SET status = 'in_processing', processed_by = :userId WHERE id = :id`,
    { id, userId }
  );
  await logPurchaseAudit({ entityType: 'order', entityId: id, action: 'start_processing', actorUserId: userId });
  return getOrderById(id, true);
}

async function cancelOrderLine(userId, orderId, lineId, body = {}) {
  const reason = requireReason(body.reason, 'İptal gerekçesi');
  const order = await getOrderById(orderId, true);
  if (['completed', 'cancelled', 'finance_notified'].includes(order.status)) {
    throw new PurchasingError('VALIDATION', 'Tamamlanmış fişte satır iptal edilemez', 400);
  }
  const line = (order.lines || []).find((l) => l.id === lineId);
  if (!line) throw new PurchasingError('NOT_FOUND', 'Satır bulunamadı', 404);
  if (line.lineStatus !== 'active') throw new PurchasingError('VALIDATION', 'Satır zaten iptal', 400);
  if (Number(line.receivedQty || 0) > 0) {
    throw new PurchasingError('VALIDATION', 'Mal kabulü yapılmış satır iptal edilemez', 400);
  }
  await query(
    `UPDATE purchase_order_lines SET line_status = 'cancelled_with_reason', cancel_reason = :reason WHERE id = :lineId AND order_id = :orderId`,
    { lineId, orderId, reason }
  );
  await logPurchaseAudit({
    entityType: 'order_line',
    entityId: lineId,
    action: 'line_cancel',
    actorUserId: userId,
    reason
  });
  return getOrderById(orderId, true);
}

async function splitOrderLine(userId, orderId, lineId, body = {}) {
  const order = await getOrderById(orderId, true);
  if (order.status !== 'in_processing') {
    throw new PurchasingError('VALIDATION', 'Siparişi bölmek için fişi işleme alın', 400);
  }
  const splitQty = Number(body.quantity);
  if (!Number.isFinite(splitQty) || splitQty <= 0) {
    throw new PurchasingError('VALIDATION', 'Bölünecek miktar sıfırdan büyük olmalıdır', 400);
  }

  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT * FROM purchase_order_lines WHERE id = ? AND order_id = ? FOR UPDATE`,
      [lineId, orderId]
    );
    if (!rows.length) throw new PurchasingError('NOT_FOUND', 'Satır bulunamadı', 404);
    const line = rows[0];
    if (line.line_status !== 'active') {
      throw new PurchasingError('VALIDATION', 'İptal edilmiş satır bölünemez', 400);
    }
    const ordered = Number(line.quantity);
    const received = Number(line.received_qty || 0);
    const openQty = ordered - received;
    const takesAllOpen = splitQty >= openQty - 0.0000001;
    if (openQty <= 0.0000001 || splitQty > openQty + 0.0000001 || (received <= 0 && takesAllOpen)) {
      throw new PurchasingError('VALIDATION', 'Bölünecek miktar kalan miktardan küçük olmalıdır', 400);
    }
    const newQty = ordered - splitQty;
    const currencies = await getCurrencyCodes();
    const computed = computeLinePrices({
      quantity: newQty,
      unit_price_transaction: line.unit_price_transaction,
      transaction_currency: line.transaction_currency,
      fx_rate_to_local: line.fx_rate_to_local,
      fx_rate_to_reporting: line.fx_rate_to_reporting
    }, currencies);
    await conn.query(
      `UPDATE purchase_order_lines
       SET quantity = ?, line_total_local = ?, line_total_reporting = ?
       WHERE id = ?`,
      [newQty, computed.line_total_local, computed.line_total_reporting, lineId]
    );
    const [maxRows] = await conn.query(
      `SELECT COALESCE(MAX(line_no), 0) AS max_no FROM purchase_order_lines WHERE order_id = ?`,
      [orderId]
    );
    const lineNo = Number(maxRows[0].max_no) + 1;
    await conn.query(
      `INSERT INTO purchase_order_lines
        (order_id, request_line_id, line_no, line_type, product_id, item_description, warehouse_id, supplier_id, unit_code,
         quantity, received_qty, transaction_currency, fx_rate_to_local, fx_rate_to_reporting, line_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?, ?, 'active')`,
      [
        orderId,
        line.request_line_id,
        lineNo,
        line.line_type || 'stock',
        line.product_id,
        line.item_description || null,
        line.warehouse_id,
        line.unit_code,
        splitQty,
        line.transaction_currency,
        line.fx_rate_to_local,
        line.fx_rate_to_reporting
      ]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  await logPurchaseAudit({
    entityType: 'order_line',
    entityId: lineId,
    action: 'line_split',
    actorUserId: userId,
    metadata: { orderId, splitQty }
  });
  return getOrderById(orderId, true);
}

function validateOrderForComplete(order) {
  const activeLines = (order.lines || []).filter((l) => l.lineStatus === 'active');
  if (!activeLines.length) throw new PurchasingError('VALIDATION', 'Aktif satır yok', 400);
  for (const line of activeLines) {
    const supplierId = line.supplierId || order.supplierId;
    if (!supplierId) throw new PurchasingError('VALIDATION', 'Tüm satırlarda tedarikçi seçilmelidir', 400);
    if (line.unitPriceTransaction == null || Number(line.unitPriceTransaction) <= 0) {
      throw new PurchasingError('VALIDATION', 'Tüm satırlarda birim fiyat girilmelidir', 400);
    }
    if (!line.transactionCurrency) throw new PurchasingError('VALIDATION', 'Tüm satırlarda para birimi seçilmelidir', 400);
    assertAllowedPricingCurrency(line.transactionCurrency, order.allowedPricingCurrencies);
    if (line.fxRateToLocal == null || Number(line.fxRateToLocal) <= 0) {
      throw new PurchasingError('VALIDATION', 'Tüm satırlarda geçerli kur girilmelidir', 400);
    }
  }
}

async function completeOrder(userId, id) {
  const order = await getOrderById(id, true);
  if (['completed', 'cancelled', 'finance_notified'].includes(order.status)) {
    throw new PurchasingError('VALIDATION', 'Fiş zaten tamamlanmış', 400);
  }
  if (order.status === 'po_issued') {
    throw new PurchasingError('VALIDATION', 'Önce siparişi işleme alın ve fiyatları kaydedin', 400);
  }
  validateOrderForComplete(order);

  await query(
    `UPDATE purchase_orders SET status = 'finance_notified', finance_notified_at = NOW(), completed_at = NOW(), processed_by = :userId WHERE id = :id`,
    { id, userId }
  );
  await syncPurchaseCostsToStock(id);
  await logPurchaseAudit({ entityType: 'order', entityId: id, action: 'finance_notified', actorUserId: userId });
  const updated = await getOrderById(id, true);
  await notifyOrderCompleted(updated);
  return updated;
}

module.exports = {
  listOrders,
  getOrderById,
  createPurchaseOrderFromRequest,
  updateOrder,
  startOrderProcessing,
  cancelOrderLine,
  splitOrderLine,
  completeOrder
};
