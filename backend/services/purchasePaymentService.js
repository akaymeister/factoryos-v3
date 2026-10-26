'use strict';

const { query } = require('../config/db');
const { AmountError, parseExact, toDb, SCALE } = require('../utils/exactMoney');
const payables = require('./financePayablesService');
const { targetFields } = require('./purchasingTargetService');

const LINE_SQL = `
  SELECT l.id, l.line_no, l.line_status, l.received_qty, l.quantity, l.unit_code,
         l.unit_price_transaction, l.transaction_currency, l.fx_rate_to_local,
         o.id AS order_id, o.order_no, o.status AS order_status,
         prj.project_name, prj.project_code,
         req.target_type, req.factory_id, fac.code AS factory_code, fac.name AS factory_name,
         l.line_type, l.item_description,
         p.display_name, br.brand_name,
         COALESCE(fp.name, s.supplier_name) AS supplier_name,
         fp.id AS party_id,
         bill.id AS bill_id, bill.amount AS bill_amount,
         COALESCE(paid.amount, 0) AS paid_amount,
         acc.name AS account_name
  FROM purchase_order_lines l
  INNER JOIN purchase_orders o ON o.id = l.order_id
  INNER JOIN purchase_requests req ON req.id = o.request_id
  LEFT JOIN projects prj ON prj.id = req.project_id
  LEFT JOIN factories fac ON fac.id = req.factory_id
  LEFT JOIN stock_products p ON p.id = l.product_id
  LEFT JOIN stock_brands br ON br.id = p.brand_id
  LEFT JOIN purchase_suppliers s ON s.id = COALESCE(l.supplier_id, o.supplier_id)
  LEFT JOIN finance_party_supplier_links psl ON psl.purchase_supplier_id = s.id
  LEFT JOIN finance_parties fp ON fp.id = psl.party_id
`;

function lineAmount(quantity, unitPrice) {
  try {
    const qty = parseExact(quantity);
    const unit = parseExact(unitPrice);
    if (qty <= 0n || unit <= 0n) return null;
    const amount = (qty * unit + (SCALE / 2n)) / SCALE;
    return amount > 0n ? toDb(amount) : null;
  } catch (err) {
    if (err instanceof AmountError) return null;
    throw err;
  }
}

function mapLine(row) {
  const ordered = Number(row.quantity || 0);
  const amount = lineAmount(ordered, row.unit_price_transaction);
  const settled = row.bill_id != null;
  let paidMinor = 0n;
  try {
    paidMinor = row.paid_amount == null ? 0n : parseExact(row.paid_amount);
  } catch (err) {
    if (!(err instanceof AmountError)) throw err;
  }
  const decision = !settled ? 'open' : (paidMinor > 0n ? 'paid' : 'debt');
  const received = Number(row.received_qty || 0);
  return {
    orderLineId: Number(row.id),
    lineNo: Number(row.line_no),
    orderId: Number(row.order_id),
    orderNo: row.order_no,
    projectName: row.project_name || null,
    projectCode: row.project_code || null,
    ...targetFields(row),
    lineType: row.line_type || 'stock',
    product: row.display_name || row.item_description || null,
    brandName: row.brand_name || null,
    supplierName: row.supplier_name || null,
    partyId: row.party_id ? Number(row.party_id) : null,
    orderedQty: ordered,
    receivedQty: received,
    unitCode: row.unit_code || null,
    unitPrice: row.unit_price_transaction == null ? null : String(row.unit_price_transaction),
    amount,
    currencyCode: row.transaction_currency || null,
    fxRateToLocal: row.fx_rate_to_local == null ? null : String(row.fx_rate_to_local),
    decision,
    accountName: row.account_name || null,
    canSettle: decision === 'open' && amount != null && row.party_id != null && row.line_status === 'active'
  };
}

async function paymentAccounts() {
  return query(
    `SELECT id, account_code, name, account_type, currency_code, classification
     FROM finance_accounts
     WHERE is_active = 1 AND account_type IN ('cash', 'bank', 'prepaid_card')
     ORDER BY account_type, name`
  );
}

const OPEN_WHERE = `o.status IN ('finance_notified', 'completed') AND l.line_status = 'active'`;

const BILL_JOIN = `
  LEFT JOIN finance_supplier_bills bill
    ON bill.external_doc_type = 'other'
   AND bill.external_doc_no_normalized = CONCAT('POL-', l.id)
   AND bill.bill_role = 'debt'
   AND bill.status = 'posted'
   AND bill.reversed_by_bill_id IS NULL
  LEFT JOIN (
    SELECT a.bill_id, SUM(a.amount) AS amount, MAX(e.payment_document_id) AS payment_document_id
    FROM finance_ap_allocations a
    INNER JOIN finance_ap_events e ON e.id = a.event_id
    WHERE a.reversed_by_allocation_id IS NULL
      AND a.reverses_allocation_id IS NULL
      AND e.event_type IN ('settlement', 'historical_link')
    GROUP BY a.bill_id
  ) paid ON paid.bill_id = bill.id
  LEFT JOIN finance_documents fd ON fd.id = paid.payment_document_id
  LEFT JOIN finance_accounts acc ON acc.id = fd.from_account_id
`;

async function listPaymentLines({ orderId = null, openOnly = true } = {}) {
  const params = {};
  let where = `WHERE ${OPEN_WHERE}`;
  if (orderId) {
    where += ' AND o.id = :orderId';
    params.orderId = orderId;
    openOnly = false;
  }
  const orderBy = 'ORDER BY o.id DESC, l.line_no';
  try {
    const rows = await query(`${LINE_SQL} ${BILL_JOIN} ${where} ${orderBy}`, params);
    const lines = rows.map(mapLine).filter((line) => !openOnly || line.decision === 'open');
    const accounts = await paymentAccounts();
    const money = await query(
      `SELECT setting_value FROM system_settings WHERE setting_key = 'local_currency_code' LIMIT 1`
    );
    return {
      schemaPending: false,
      localCurrencyCode: money[0]?.setting_value || null,
      lines,
      accounts: accounts.map((row) => ({
        id: Number(row.id),
        code: row.account_code,
        name: row.name,
        accountType: row.account_type,
        currencyCode: row.currency_code,
        classification: row.classification || null
      }))
    };
  } catch (err) {
    if (!(err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR'))) throw err;
    const rows = await query(
      `${LINE_SQL}
       LEFT JOIN (SELECT NULL AS id, NULL AS amount, NULL AS name) bill ON 1 = 0
       LEFT JOIN (SELECT NULL AS amount) paid ON 1 = 0
       LEFT JOIN (SELECT NULL AS name) acc ON 1 = 0
       ${where} ${orderBy}`,
      params
    );
    return {
      schemaPending: true,
      lines: rows.map(mapLine).filter((line) => !openOnly || line.decision === 'open'),
      accounts: []
    };
  }
}

async function settleLine(userId, body) {
  return payables.settlePurchaseLine(userId, body);
}

module.exports = { listPaymentLines, settleLine };
