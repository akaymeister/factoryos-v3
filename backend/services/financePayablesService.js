'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { query } = require('../config/db');
const { AmountError, parseExact, toDb, SCALE } = require('../utils/exactMoney');
const fin = require('./financeService');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');
const companies = require('./companyService');
const approvals = require('./approvalService');

/**
 * Tedarikçi borcu, nakit bakiyesinden ayrı tutulur.
 * Kesinleşmiş borç bakiyesi, taslakları içermez.
 * Ödeme durumu talep üzerindeki bir işaret değil, net tahsislerin toplamıdır.
 * Haricî belge tekilliği cari + tür + normalize numara kapsamındadır; yıl ayrı alan değildir.
 */

const { FinanceError, FinanceReplay, internals } = fin;
const FLOW_KEY = 'finance.payment';
const ENTITY_TYPE = 'finance_payment_request';
const EXTERNAL_TYPES = new Set(['invoice', 'delivery_note', 'contract', 'other']);
const STORAGE_ROOT = path.join(__dirname, '../../storage/finance-bill-files');
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};

const {
  financeTransaction,
  claimIdempotency,
  completeIdempotency,
  lockAccounts,
  nextNumber,
  writeAudit,
  postDocumentWithin,
  requireAmount,
  requireDates,
  cleanText,
  canonicalHash,
  requireKey,
  asDate,
  assertActive,
  assertPostingOpen,
  lockPolicy
} = internals;

function add(left, right) {
  return left + right;
}

function min(left, right) {
  return left < right ? left : right;
}

async function payableTx(work) {
  try {
    return await financeTransaction(work);
  } catch (err) {
    if (err instanceof FinanceReplay) return replayOf(err);
    if (err && err.code && err.status && err.name === 'ApprovalError') {
      throw new FinanceError(err.code, err.message, err.status);
    }
    throw err;
  }
}

async function replayOf(err) {
  const event = err.resultId ? await getEvent(err.resultId) : null;
  const document = err.documentId ? await fin.getDocument(err.documentId) : null;
  return { replay: true, event, document, balances: [] };
}

function normalizeExternal(type, number) {
  const docType = cleanText(type, 32);
  const raw = cleanText(number, 64);
  if (!docType && !raw) return { externalDocType: null, externalDocNo: null, normalized: null };
  if (!docType || !raw || !EXTERNAL_TYPES.has(docType)) {
    throw new FinanceError(
      'EXTERNAL_DOCUMENT',
      'Haricî belge için tür ve numara birlikte verilir. Tür: invoice, delivery_note, contract, other.'
    );
  }
  return {
    externalDocType: docType,
    externalDocNo: raw,
    normalized: raw.replace(/\s+/g, ' ').toUpperCase()
  };
}

function addDays(iso, days) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Number(days));
  return date.toISOString().slice(0, 10);
}

function parseLines(lines) {
  if (!Array.isArray(lines) || !lines.length) {
    throw new FinanceError('LINES_REQUIRED', 'En az bir satır zorunludur.');
  }
  return lines.map((line, index) => {
    const description = cleanText(line.description, 255);
    if (!description) throw new FinanceError('LINE_DESCRIPTION', `${index + 1}. satırın açıklaması zorunludur.`);
    const amount = requireAmount(line.amount);
    let quantity = null;
    if (line.quantity != null && String(line.quantity).trim() !== '') {
      quantity = requireAmount(line.quantity);
    }
    return { lineNo: index + 1, description, amount, quantity };
  });
}

function sumLines(lines) {
  return lines.reduce((total, line) => add(total, line.amount), 0n);
}

function allocationLines(value) {
  if (!Array.isArray(value) || !value.length) {
    throw new FinanceError('ALLOCATION_REQUIRED', 'En az bir borç tahsisi zorunludur.');
  }
  const seen = new Set();
  return value.map((line) => {
    const billId = Number(line.billId);
    if (!Number.isInteger(billId) || billId <= 0) {
      throw new FinanceError('BILL_REQUIRED', 'Tahsis bir borç belgesine bağlanır.');
    }
    if (seen.has(billId)) throw new FinanceError('ALLOCATION_DUPLICATE', 'Aynı borç aynı ödemede bir kez dağıtılır.');
    seen.add(billId);
    return { billId, amount: requireAmount(line.amount) };
  });
}

async function partyRow(conn, id, lock) {
  const sql = `SELECT * FROM finance_parties WHERE id = ?${lock ? ' FOR UPDATE' : ''}`;
  const [rows] = await conn.query(sql, [id]);
  if (!rows.length) throw new FinanceError('PARTY_NOT_FOUND', 'Cari bulunamadı.', 404);
  return rows[0];
}

function assertSupplier(party) {
  if (!party.is_supplier) {
    throw new FinanceError('PARTY_NOT_SUPPLIER', 'Borç ve ödeme yalnız tedarikçi rolü olan cariye yazılır.', 409);
  }
}

function assertNewDebtAllowed(party) {
  assertSupplier(party);
  if (!party.is_active) {
    throw new FinanceError(
      'PARTY_INACTIVE',
      'Pasif cariye yeni borç açılamaz. Mevcut borcun ödemesi ve düzeltmesi devam edebilir.',
      409
    );
  }
}

async function lockBills(conn, ids) {
  const unique = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
    .sort((a, b) => a - b);
  if (!unique.length) throw new FinanceError('BILL_REQUIRED', 'Borç belgesi zorunludur.');
  const [rows] = await conn.query(
    `SELECT * FROM finance_supplier_bills WHERE id IN (${unique.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`,
    unique
  );
  if (rows.length !== unique.length) throw new FinanceError('BILL_NOT_FOUND', 'Borç belgesi bulunamadı.', 404);
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  return unique.map((id) => byId.get(id));
}

async function lockRequest(conn, id) {
  const [rows] = await conn.query(
    'SELECT * FROM finance_payment_requests WHERE id = ? FOR UPDATE',
    [id]
  );
  if (!rows.length) throw new FinanceError('REQUEST_NOT_FOUND', 'Ödeme talebi bulunamadı.', 404);
  return rows[0];
}

async function netPaid(conn, billId) {
  const [rows] = await conn.query(
    `SELECT a.amount
     FROM finance_ap_allocations a
     INNER JOIN finance_ap_events e ON e.id = a.event_id
     WHERE a.bill_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type IN ('settlement', 'historical_link')
     FOR UPDATE`,
    [billId]
  );
  return rows.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
}

async function paidOnRequest(conn, requestId) {
  const [rows] = await conn.query(
    `SELECT a.amount
     FROM finance_ap_allocations a
     INNER JOIN finance_ap_events e ON e.id = a.event_id
     WHERE e.payment_request_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type = 'settlement'
     FOR UPDATE`,
    [requestId]
  );
  return rows.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
}

async function paidOnRequestBill(conn, requestId, billId) {
  const [rows] = await conn.query(
    `SELECT a.amount
     FROM finance_ap_allocations a
     INNER JOIN finance_ap_events e ON e.id = a.event_id
     WHERE e.payment_request_id = ? AND a.bill_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type = 'settlement'
     FOR UPDATE`,
    [requestId, billId]
  );
  return rows.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
}

async function requestHoldOnBill(conn, billId, excludeRequestId) {
  const [lines] = await conn.query(
    `SELECT l.id, l.request_id, l.amount, r.status, r.approved_amount
     FROM finance_payment_request_lines l
     INNER JOIN finance_payment_requests r ON r.id = l.request_id
     WHERE l.bill_id = ? AND r.status IN ('draft', 'pending_approval', 'approved')
     ORDER BY l.id
     FOR UPDATE`,
    [billId]
  );
  const buckets = new Map();
  let reserved = 0n;
  for (const line of lines) {
    if (excludeRequestId && Number(line.request_id) === Number(excludeRequestId)) continue;
    const paidLine = await paidOnRequestBill(conn, line.request_id, billId);
    let hold = parseExact(line.amount) - paidLine;
    if (hold < 0n) hold = 0n;
    if (line.status === 'approved') {
      if (!buckets.has(line.request_id)) {
        const left = parseExact(line.approved_amount) - await paidOnRequest(conn, line.request_id);
        buckets.set(line.request_id, left > 0n ? left : 0n);
      }
      const left = buckets.get(line.request_id);
      const take = min(hold, left);
      buckets.set(line.request_id, left - take);
      hold = take;
    }
    reserved += hold;
  }
  return reserved;
}

async function billAvailability(conn, bill, excludeRequestId) {
  const paid = await netPaid(conn, bill.id);
  const reserved = await requestHoldOnBill(conn, bill.id, excludeRequestId);
  const open = parseExact(bill.amount) - paid;
  return { paid, reserved, open, available: open - reserved };
}

function requestContent(partyId, currency, amount, plannedDate, lines) {
  return {
    partyId: Number(partyId),
    currency,
    amount: toDb(amount),
    plannedDate,
    lines: lines
      .map((line) => ({ billId: Number(line.billId), amount: toDb(line.amount) }))
      .sort((a, b) => a.billId - b.billId)
  };
}

function mapParty(row) {
  return {
    id: Number(row.id),
    code: row.party_code,
    name: row.name,
    isCustomer: Boolean(row.is_customer),
    isSupplier: Boolean(row.is_supplier),
    isActive: Boolean(row.is_active),
    countryCode: row.country_code || null,
    taxIdType: row.tax_id_type || null,
    taxId: row.tax_id || null,
    contactName: row.contact_name || null,
    phone: row.phone || null,
    email: row.email || null,
    defaultTermDays: row.default_term_days != null ? Number(row.default_term_days) : null,
    description: row.description || null,
    createdBy: row.created_by ? Number(row.created_by) : null,
    createdAt: row.created_at
  };
}

async function createParty(userId, body) {
  return companies.createCompany(userId, body);
}

async function updateParty(userId, partyId, body) {
  return companies.updateCompany(userId, partyId, body);
}

async function deleteParty(userId, partyId) {
  return payableTx(async (conn) => {
    const party = await partyRow(conn, partyId, true);
    const [used] = await conn.query(
      `SELECT
         (SELECT COUNT(*) FROM finance_supplier_bills WHERE party_id = ?) AS bills,
         (SELECT COUNT(*) FROM finance_payment_requests WHERE party_id = ?) AS requests,
         (SELECT COUNT(*) FROM finance_party_supplier_links WHERE party_id = ?) AS links,
         (SELECT COUNT(*) FROM projects WHERE customer_party_id = ?) AS projects`,
      [partyId, partyId, partyId, partyId]
    );
    if (Number(used[0].bills) || Number(used[0].requests) || Number(used[0].links) || Number(used[0].projects)) {
      throw new FinanceError(
        'PARTY_HAS_ACTIVITY',
        'Bağlı proje, borç veya satın alma kaydı varken firma silinemez. Pasif yapılabilir; geçmiş raporlarda kalır.',
        409
      );
    }
    await conn.query('DELETE FROM finance_party_events WHERE party_id = ?', [partyId]);
    await conn.query('DELETE FROM finance_parties WHERE id = ?', [partyId]);
    await writeAudit(conn, {
      userId,
      action: 'finance.party.delete',
      entityType: 'finance_party',
      entityId: partyId,
      summary: `${party.party_code} silindi`
    });
    return { deleted: true, id: Number(partyId) };
  });
}

async function listParties(filters = {}) {
  const rows = await query(
    `SELECT * FROM finance_parties
     WHERE (:activeOnly = 0 OR is_active = 1)
       AND (:supplierOnly = 0 OR is_supplier = 1)
     ORDER BY name`,
    { activeOnly: filters.activeOnly ? 1 : 0, supplierOnly: filters.supplierOnly ? 1 : 0 }
  );
  return rows.map(mapParty);
}

async function getParty(id) {
  const rows = await query('SELECT * FROM finance_parties WHERE id = :id', { id });
  if (!rows.length) return null;
  const events = await query(
    `SELECT id, action, summary, created_at, changed_by FROM finance_party_events
     WHERE party_id = :id ORDER BY id DESC LIMIT 50`,
    { id }
  );
  const links = await query(
    `SELECT l.id, l.purchase_supplier_id, l.reason, l.created_at, s.supplier_code, s.supplier_name
     FROM finance_party_supplier_links l
     INNER JOIN purchase_suppliers s ON s.id = l.purchase_supplier_id
     WHERE l.party_id = :id`,
    { id }
  );
  return {
    ...mapParty(rows[0]),
    events: events.map((event) => ({
      id: Number(event.id),
      action: event.action,
      summary: event.summary,
      createdAt: event.created_at
    })),
    supplierLinks: links.map((link) => ({
      id: Number(link.id),
      purchaseSupplierId: Number(link.purchase_supplier_id),
      supplierCode: link.supplier_code,
      supplierName: link.supplier_name,
      reason: link.reason,
      createdAt: link.created_at
    }))
  };
}

async function linkSupplier(userId, body) {
  return companies.linkLegacySupplier(userId, body);
}

async function listUnlinkedSuppliers() {
  return query(
    `SELECT s.id, s.supplier_code, s.supplier_name
     FROM purchase_suppliers s
     LEFT JOIN finance_party_supplier_links l ON l.purchase_supplier_id = s.id
     WHERE l.id IS NULL
     ORDER BY s.supplier_name`
  );
}

async function replaceBillLines(conn, billId, lines) {
  await conn.query('DELETE FROM finance_supplier_bill_lines WHERE bill_id = ?', [billId]);
  for (const line of lines) {
    await conn.query(
      `INSERT INTO finance_supplier_bill_lines (bill_id, line_no, description, quantity, amount)
       VALUES (?,?,?,?,?)`,
      [billId, line.lineNo, line.description, line.quantity == null ? null : toDb(line.quantity), toDb(line.amount)]
    );
  }
}

async function createBill(userId, body) {
  const partyId = Number(body.partyId);
  const lines = parseLines(body.lines);
  const amount = sumLines(lines);
  const dates = {
    documentDate: asDate(body.documentDate),
    postingDate: asDate(body.postingDate)
  };
  if (!dates.documentDate || !dates.postingDate) {
    throw new FinanceError('DATE_REQUIRED', 'Belge tarihi ve finansal kayıt tarihi zorunludur.');
  }
  const external = normalizeExternal(body.externalDocType, body.externalDocNo);
  return payableTx(async (conn) => {
    const party = await partyRow(conn, partyId, true);
    assertNewDebtAllowed(party);
    const [currency] = await conn.query('SELECT code FROM currencies WHERE code = ? AND is_active = 1', [body.currencyCode]);
    if (!currency.length) throw new FinanceError('CURRENCY_NOT_FOUND', 'Para birimi bulunamadı.', 404);
    let dueDate = asDate(body.dueDate);
    if (!dueDate && party.default_term_days != null) dueDate = addDays(dates.documentDate, party.default_term_days);
    if (!dueDate) throw new FinanceError('DUE_DATE_REQUIRED', 'Vade tarihi veya carinin varsayılan vadesi zorunludur.');
    const documentNo = await nextNumber(conn, 'supplier_bill', 'APB', 6);
    const [inserted] = await conn.query(
      `INSERT INTO finance_supplier_bills
        (document_no, party_id, party_code_snapshot, party_name_snapshot, external_doc_type, external_doc_no, external_doc_no_normalized,
         document_date, posting_date, due_date, currency_code, amount, description, status, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?)`,
      [
        documentNo,
        partyId,
        party.party_code,
        party.name,
        external.externalDocType,
        external.externalDocNo,
        external.normalized,
        dates.documentDate,
        dates.postingDate,
        dueDate,
        body.currencyCode,
        toDb(amount),
        cleanText(body.description, 500),
        userId || null
      ]
    );
    const id = Number(inserted.insertId);
    await replaceBillLines(conn, id, lines);
    await writeAudit(conn, {
      userId,
      action: 'finance.bill.draft',
      entityType: 'finance_supplier_bill',
      entityId: id,
      summary: `${documentNo} taslak ${toDb(amount)} ${body.currencyCode}`
    });
    return getBillConn(conn, id);
  });
}

async function postBill(userId, billId) {
  return payableTx(async (conn) => {
    const [bills] = await conn.query('SELECT * FROM finance_supplier_bills WHERE id = ? FOR UPDATE', [billId]);
    const bill = bills[0];
    if (!bill) throw new FinanceError('BILL_NOT_FOUND', 'Borç belgesi bulunamadı.', 404);
    if (bill.status !== 'draft') throw new FinanceError('BILL_NOT_DRAFT', 'Yalnız taslak kesinleşir.', 409);
    const party = await partyRow(conn, bill.party_id, true);
    assertNewDebtAllowed(party);
    const lockedThrough = await lockPolicy(conn);
    assertPostingOpen(lockedThrough, asDate(bill.posting_date));
    await assertFiscalOpen([asDate(bill.posting_date)], { conn, entity: 'supplier_bill_post', entityRef: bill.id });
    const [lines] = await conn.query('SELECT amount FROM finance_supplier_bill_lines WHERE bill_id = ?', [billId]);
    const total = lines.reduce((sum, line) => add(sum, parseExact(line.amount)), 0n);
    if (total !== parseExact(bill.amount)) {
      throw new FinanceError('BILL_TOTAL', 'Satır toplamı belge tutarına eşit olmalıdır.', 409);
    }
    try {
      await conn.query(
        `UPDATE finance_supplier_bills
         SET status = 'posted', posted_by = ?, posted_at = UTC_TIMESTAMP()
         WHERE id = ? AND status = 'draft'`,
        [userId || null, billId]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        throw new FinanceError(
          'DUPLICATE_EXTERNAL_DOCUMENT',
          'Bu cari, belge türü ve numarası için kesinleşmiş bir borç belgesi zaten var. Yıl ayrı tekillik alanı değildir.',
          409
        );
      }
      throw err;
    }
    await writeAudit(conn, {
      userId,
      action: 'finance.bill.post',
      entityType: 'finance_supplier_bill',
      entityId: Number(billId),
      summary: `${bill.document_no} kesinleşti ${bill.amount} ${bill.currency_code}`
    });
    return getBillConn(conn, billId);
  });
}

async function reverseBill(userId, billId, body) {
  const reason = cleanText(body.reason, 500);
  const postingDate = asDate(body.postingDate);
  if (!reason) throw new FinanceError('REVERSAL_REASON_REQUIRED', 'Ters kayıt gerekçesi zorunludur.');
  if (!postingDate) throw new FinanceError('DATE_REQUIRED', 'Finansal kayıt tarihi zorunludur.');
  return payableTx(async (conn) => {
    const bill = (await lockBills(conn, [billId]))[0];
    if (bill.status !== 'posted' || bill.bill_role !== 'debt') {
      throw new FinanceError('BILL_NOT_POSTED', 'Yalnız kesinleşmiş borç belgesi terslenir.', 409);
    }
    const paid = await netPaid(conn, bill.id);
    if (paid > 0n) {
      throw new FinanceError(
        'PAYMENTS_ATTACHED',
        'Ödeme tahsisi varken borç belgesi terslenemez. Önce tahsisleri veya ödemeyi çözün.',
        409
      );
    }
    const [matches] = await conn.query(
      'SELECT id FROM finance_bill_matches WHERE bill_id = ? AND released_at IS NULL LIMIT 1',
      [bill.id]
    );
    if (matches.length) {
      throw new FinanceError(
        'MATCHES_ATTACHED',
        'Teslimat eşleştirmesi varken borç belgesi terslenemez. Önce eşleştirmeyi kaldırın.',
        409
      );
    }
    const lockedThrough = await lockPolicy(conn);
    assertPostingOpen(lockedThrough, postingDate);
    await assertFiscalOpen([postingDate, asDate(bill.posting_date)], { conn, entity: 'supplier_bill_reversal', entityRef: bill.id });
    const documentNo = await nextNumber(conn, 'supplier_bill', 'APB', 6);
    const [inserted] = await conn.query(
      `INSERT INTO finance_supplier_bills
        (document_no, party_id, party_code_snapshot, party_name_snapshot, document_date, posting_date, due_date, currency_code, amount, description,
         status, bill_role, reversal_of_bill_id, posted_by, posted_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,'posted','reversal',?,?,UTC_TIMESTAMP(),?)`,
      [
        documentNo,
        bill.party_id,
        bill.party_code_snapshot || null,
        bill.party_name_snapshot || null,
        asDate(bill.document_date),
        postingDate,
        asDate(bill.due_date),
        bill.currency_code,
        bill.amount,
        reason,
        bill.id,
        userId || null,
        userId || null
      ]
    );
    const reversalId = Number(inserted.insertId);
    await conn.query(
      `UPDATE finance_supplier_bills SET status = 'reversed', reversed_by_bill_id = ? WHERE id = ?`,
      [reversalId, bill.id]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.bill.reverse',
      entityType: 'finance_supplier_bill',
      entityId: Number(bill.id),
      summary: `${bill.document_no} terslendi → ${documentNo}`
    });
    return getBillConn(conn, bill.id);
  });
}

async function getBillConn(conn, id) {
  const [bills] = await conn.query(
    `SELECT b.*, p.party_code, p.name AS party_name
     FROM finance_supplier_bills b
     INNER JOIN finance_parties p ON p.id = b.party_id
     WHERE b.id = ?`,
    [id]
  );
  if (!bills.length) return null;
  return mapBill(conn, bills[0]);
}

async function mapBill(conn, bill) {
  const [lines] = await conn.query(
    'SELECT * FROM finance_supplier_bill_lines WHERE bill_id = ? ORDER BY line_no',
    [bill.id]
  );
  const paid = bill.status === 'posted' && bill.bill_role === 'debt' ? await netPaid(conn, bill.id) : 0n;
  const [matches] = await conn.query(
    `SELECT id, quantity, amount FROM finance_bill_matches WHERE bill_id = ? AND released_at IS NULL`,
    [bill.id]
  );
  const matched = matches.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
  const open = bill.status === 'posted' && bill.bill_role === 'debt' ? parseExact(bill.amount) - paid : 0n;
  const [requests] = await conn.query(
    `SELECT r.id, r.request_no, r.status, l.amount
     FROM finance_payment_request_lines l
     INNER JOIN finance_payment_requests r ON r.id = l.request_id
     WHERE l.bill_id = ?`,
    [bill.id]
  );
  const [payments] = await conn.query(
    `SELECT e.id, e.event_no, e.event_type, e.payment_document_id, a.amount, d.document_no
     FROM finance_ap_allocations a
     INNER JOIN finance_ap_events e ON e.id = a.event_id
     LEFT JOIN finance_documents d ON d.id = e.payment_document_id
     WHERE a.bill_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type IN ('settlement', 'historical_link')`,
    [bill.id]
  );
  return {
    id: Number(bill.id),
    documentNo: bill.document_no,
    partyId: Number(bill.party_id),
    partyCode: bill.party_code_snapshot || bill.party_code,
    partyName: bill.party_name_snapshot || bill.party_name,
    externalDocType: bill.external_doc_type,
    externalDocNo: bill.external_doc_no,
    documentDate: asDate(bill.document_date),
    postingDate: asDate(bill.posting_date),
    dueDate: asDate(bill.due_date),
    currencyCode: bill.currency_code,
    amount: toDb(parseExact(bill.amount)),
    paid: toDb(paid),
    open: toDb(open),
    matchedAmount: toDb(matched),
    unmatchedAmount: toDb(parseExact(bill.amount) - matched),
    description: bill.description,
    status: bill.status,
    billRole: bill.bill_role,
    lines: lines.map((line) => ({
      id: Number(line.id),
      lineNo: Number(line.line_no),
      description: line.description,
      quantity: line.quantity == null ? null : toDb(parseExact(line.quantity)),
      amount: toDb(parseExact(line.amount))
    })),
    requests: requests.map((row) => ({
      id: Number(row.id),
      requestNo: row.request_no,
      status: row.status,
      amount: toDb(parseExact(row.amount))
    })),
    payments: payments.map((row) => ({
      eventId: Number(row.id),
      eventNo: row.event_no,
      eventType: row.event_type,
      documentId: row.payment_document_id ? Number(row.payment_document_id) : null,
      documentNo: row.document_no || null,
      amount: toDb(parseExact(row.amount))
    }))
  };
}

async function getBill(id) {
  const rows = await query(
    `SELECT b.*, p.party_code, p.name AS party_name
     FROM finance_supplier_bills b INNER JOIN finance_parties p ON p.id = b.party_id
     WHERE b.id = :id`,
    { id }
  );
  if (!rows.length) return null;
  return financeTransaction(async (conn) => mapBill(conn, rows[0]));
}

async function listBills(filters = {}) {
  const rows = await query(
    `SELECT b.*, p.party_code, p.name AS party_name
     FROM finance_supplier_bills b
     INNER JOIN finance_parties p ON p.id = b.party_id
     WHERE (:partyId IS NULL OR b.party_id = :partyId)
       AND (:status IS NULL OR b.status = :status)
     ORDER BY b.id DESC
     LIMIT 300`,
    { partyId: filters.partyId || null, status: filters.status || null }
  );
  const result = [];
  for (const row of rows) {
    result.push(await financeTransaction(async (conn) => mapBill(conn, row)));
  }
  return result;
}

async function matchDeliveries(userId, body) {
  const billId = Number(body.billId);
  if (!Array.isArray(body.lines) || !body.lines.length) {
    throw new FinanceError('MATCH_REQUIRED', 'Eşleştirme satırı zorunludur.');
  }
  const lines = body.lines.map((line) => ({
    goodsReceiptItemId: Number(line.goodsReceiptItemId),
    billLineId: line.billLineId ? Number(line.billLineId) : null,
    quantity: requireAmount(line.quantity),
    amount: requireAmount(line.amount)
  }));
  return payableTx(async (conn) => {
    const bill = (await lockBills(conn, [billId]))[0];
    if (bill.status !== 'posted' || bill.bill_role !== 'debt') {
      throw new FinanceError('BILL_NOT_POSTED', 'Eşleştirme kesinleşmiş borç belgesine yazılır.', 409);
    }
    const itemIds = lines.map((line) => line.goodsReceiptItemId).sort((a, b) => a - b);
    const [items] = await conn.query(
      `SELECT i.*, r.status AS receipt_status, r.purchase_order_id, o.supplier_id
       FROM goods_receipt_items i
       INNER JOIN goods_receipts r ON r.id = i.goods_receipt_id
       INNER JOIN purchase_orders o ON o.id = r.purchase_order_id
       WHERE i.id IN (${itemIds.map(() => '?').join(',')})
       ORDER BY i.id
       FOR UPDATE`,
      itemIds
    );
    if (items.length !== new Set(itemIds).size) {
      throw new FinanceError('RECEIPT_NOT_FOUND', 'Teslimat satırı bulunamadı.', 404);
    }
    const byItem = new Map(items.map((item) => [Number(item.id), item]));
    for (const line of lines) {
      const item = byItem.get(line.goodsReceiptItemId);
      if (!item || item.receipt_status === 'cancelled') {
        throw new FinanceError('RECEIPT_NOT_OPEN', 'İptal edilmiş teslimat eşleştirilemez.', 409);
      }
      const [linked] = await conn.query(
        `SELECT party_id FROM finance_party_supplier_links WHERE purchase_supplier_id = ?`,
        [item.supplier_id]
      );
      if (!linked.length || Number(linked[0].party_id) !== Number(bill.party_id)) {
        throw new FinanceError(
          'SUPPLIER_MISMATCH',
          'Teslimatın tedarikçisi borç belgesinin carisi ile eşleşmiyor. İsim benzerliği yeterli değildir.',
          409
        );
      }
      if (line.billLineId) {
        const [billLines] = await conn.query(
          'SELECT quantity FROM finance_supplier_bill_lines WHERE id = ? AND bill_id = ?',
          [line.billLineId, bill.id]
        );
        if (!billLines.length) throw new FinanceError('BILL_LINE', 'Borç satırı bu belgeye ait değil.', 404);
        if (billLines[0].quantity == null) {
          throw new FinanceError(
            'MATCH_NO_QUANTITY',
            'Miktarı olmayan borç satırına teslimat bağlanamaz. Sahte stok ürünü oluşturulmaz.',
            409
          );
        }
      }
      const [used] = await conn.query(
        `SELECT quantity FROM finance_bill_matches
         WHERE goods_receipt_item_id = ? AND released_at IS NULL
         FOR UPDATE`,
        [item.id]
      );
      const taken = used.reduce((total, row) => add(total, parseExact(row.quantity)), 0n);
      if (taken + line.quantity > parseExact(item.received_qty)) {
        throw new FinanceError(
          'MATCH_QTY_EXCEEDED',
          'Eşleşen miktar teslimat miktarını aşamaz. Fazla eşleştirme yazılmadı.',
          409
        );
      }
      await conn.query(
        `INSERT INTO finance_bill_matches
          (bill_id, bill_line_id, goods_receipt_item_id, purchase_order_id, quantity, amount, created_by)
         VALUES (?,?,?,?,?,?,?)`,
        [
          bill.id,
          line.billLineId,
          item.id,
          item.purchase_order_id,
          toDb(line.quantity),
          toDb(line.amount),
          userId || null
        ]
      );
    }
    await writeAudit(conn, {
      userId,
      action: 'finance.bill.match',
      entityType: 'finance_supplier_bill',
      entityId: bill.id,
      summary: `${bill.document_no} teslimat eşleştirmesi ${lines.length} satır`
    });
    return getBillConn(conn, bill.id);
  });
}

async function releaseMatch(userId, matchId, body) {
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('RELEASE_REASON', 'Eşleştirme kaldırma gerekçesi zorunludur.');
  return payableTx(async (conn) => {
    const [rows] = await conn.query(
      'SELECT * FROM finance_bill_matches WHERE id = ? FOR UPDATE',
      [matchId]
    );
    if (!rows.length || rows[0].released_at) {
      throw new FinanceError('MATCH_NOT_FOUND', 'Etkin eşleştirme bulunamadı.', 404);
    }
    await conn.query(
      'UPDATE finance_bill_matches SET released_at = UTC_TIMESTAMP(), release_reason = ? WHERE id = ?',
      [reason, matchId]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.bill.unmatch',
      entityType: 'finance_supplier_bill',
      entityId: Number(rows[0].bill_id),
      summary: `Eşleştirme ${matchId} kaldırıldı`
    });
    return { released: true, id: Number(matchId) };
  });
}

async function saveBillFile(userId, billId, { fileName, mimeType, buffer }) {
  const ext = ALLOWED_TYPES[mimeType];
  if (!ext) throw new FinanceError('FILE_TYPE', 'Belge PDF veya görsel olmalıdır.');
  if (!buffer || !buffer.length) throw new FinanceError('FILE_EMPTY', 'Belge boş.');
  if (buffer.length > MAX_BYTES) throw new FinanceError('FILE_TOO_LARGE', 'Belge en fazla 10 MB olabilir.', 413);
  const rows = await query('SELECT id, status FROM finance_supplier_bills WHERE id = :id', { id: billId });
  if (!rows.length) throw new FinanceError('BILL_NOT_FOUND', 'Borç belgesi bulunamadı.', 404);
  if (rows[0].status === 'reversed') {
    throw new FinanceError('BILL_REVERSED', 'Terslenmiş belgeye ek bağlanamaz.', 409);
  }
  const stored = `${billId}/${crypto.randomUUID()}.${ext}`;
  const full = path.join(STORAGE_ROOT, stored);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buffer);
  const safeName = String(fileName || `belge.${ext}`).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 180);
  const result = await query(
    `INSERT INTO finance_bill_attachments (bill_id, file_name, mime_type, file_size, storage_ref, created_by)
     VALUES (:billId, :fileName, :mimeType, :fileSize, :storageRef, :userId)`,
    { billId, fileName: safeName, mimeType, fileSize: buffer.length, storageRef: stored, userId }
  );
  return { id: Number(result.insertId), fileName: safeName };
}

async function readBillFile(fileId) {
  const rows = await query('SELECT * FROM finance_bill_attachments WHERE id = :id', { id: fileId });
  if (!rows.length) throw new FinanceError('FILE_NOT_FOUND', 'Belge eki bulunamadı.', 404);
  const full = path.join(STORAGE_ROOT, rows[0].storage_ref);
  if (!full.startsWith(STORAGE_ROOT) || !fs.existsSync(full)) {
    throw new FinanceError('FILE_NOT_FOUND', 'Belge dosyası yok.', 404);
  }
  return {
    fileName: rows[0].file_name,
    mimeType: rows[0].mime_type || 'application/octet-stream',
    buffer: fs.readFileSync(full)
  };
}

async function requestLinesOf(conn, requestId) {
  const [lines] = await conn.query(
    'SELECT * FROM finance_payment_request_lines WHERE request_id = ? ORDER BY id FOR UPDATE',
    [requestId]
  );
  return lines;
}

async function assertRequestLines(conn, party, currency, lines, excludeRequestId) {
  assertSupplier(party);
  const bills = await lockBills(conn, lines.map((line) => line.billId));
  const byId = new Map(bills.map((bill) => [Number(bill.id), bill]));
  for (const line of lines) {
    const bill = byId.get(line.billId);
    if (bill.status !== 'posted' || bill.bill_role !== 'debt') {
      throw new FinanceError('BILL_NOT_OPEN', 'Talep yalnız kesinleşmiş borç belgesine bağlanır.', 409);
    }
    if (Number(bill.party_id) !== Number(party.id) || bill.currency_code !== currency) {
      throw new FinanceError(
        'REQUEST_SCOPE',
        'Tek talep yalnız aynı carinin aynı para birimindeki borçlarını kapsar.',
        409
      );
    }
    const room = await billAvailability(conn, bill, excludeRequestId);
    if (line.amount > room.available) {
      throw new FinanceError(
        'REQUEST_EXCEEDS_BILL',
        `Talep, ${bill.document_no} belgesinin açık ve ayrılmamış tutarını aşıyor. Mükerrer talep yazılmadı.`,
        409
      );
    }
  }
}

async function createPaymentRequest(userId, body) {
  const partyId = Number(body.partyId);
  const currency = cleanText(body.currencyCode, 3);
  const lines = allocationLines(body.lines);
  const amount = lines.reduce((total, line) => add(total, line.amount), 0n);
  const plannedDate = asDate(body.plannedDate);
  const reason = cleanText(body.reason, 500);
  if (!plannedDate) throw new FinanceError('DATE_REQUIRED', 'Planlanan ödeme tarihi zorunludur.');
  if (!reason) throw new FinanceError('REQUEST_REASON', 'Talep gerekçesi zorunludur.');
  const hash = canonicalHash(requestContent(partyId, currency, amount, plannedDate, lines));
  return payableTx(async (conn) => {
    const party = await partyRow(conn, partyId, true);
    const [currencyRow] = await conn.query('SELECT code FROM currencies WHERE code = ?', [currency]);
    if (!currencyRow.length) throw new FinanceError('CURRENCY_NOT_FOUND', 'Para birimi bulunamadı.', 404);
    await assertRequestLines(conn, party, currency, lines, null);
    const requestNo = await nextNumber(conn, 'payment_request', 'APR', 6);
    const [inserted] = await conn.query(
      `INSERT INTO finance_payment_requests
        (request_no, party_id, party_code_snapshot, party_name_snapshot, currency_code, requested_amount, planned_date, description, reason,
         status, content_hash, requested_by)
       VALUES (?,?,?,?,?,?,?,?,?,'draft',?,?)`,
      [
        requestNo,
        partyId,
        party.party_code,
        party.name,
        currency,
        toDb(amount),
        plannedDate,
        cleanText(body.description, 500),
        reason,
        hash,
        userId || null
      ]
    );
    const id = Number(inserted.insertId);
    for (const line of lines) {
      await conn.query(
        'INSERT INTO finance_payment_request_lines (request_id, bill_id, amount) VALUES (?,?,?)',
        [id, line.billId, toDb(line.amount)]
      );
    }
    await writeAudit(conn, {
      userId,
      action: 'finance.payment_request.create',
      entityType: 'finance_payment_request',
      entityId: id,
      summary: `${requestNo} talep ${toDb(amount)} ${currency}`
    });
    return mapRequest(conn, id);
  });
}

async function updatePaymentRequest(userId, requestId, body) {
  const lines = allocationLines(body.lines);
  const amount = lines.reduce((total, line) => add(total, line.amount), 0n);
  const plannedDate = asDate(body.plannedDate);
  const reason = cleanText(body.reason, 500);
  if (!plannedDate || !reason) throw new FinanceError('REQUEST_FIELDS', 'Tarih ve gerekçe zorunludur.');
  const notices = [];
  const mapped = await payableTx(async (conn) => {
    const request = await lockRequest(conn, requestId);
    const paid = await paidOnRequest(conn, request.id);
    if (paid > 0n) {
      throw new FinanceError('REQUEST_HAS_PAYMENTS', 'Ödemesi başlamış talebin dağılımı değiştirilemez.', 409);
    }
    if (['rejected', 'cancelled'].includes(request.status)) {
      throw new FinanceError('REQUEST_CLOSED', 'Kapanmış talep değiştirilemez.', 409);
    }
    const party = await partyRow(conn, request.party_id, true);
    await assertRequestLines(conn, party, request.currency_code, lines, request.id);
    const hash = canonicalHash(requestContent(request.party_id, request.currency_code, amount, plannedDate, lines));
    if (request.approval_request_id && request.status === 'pending_approval') {
      await approvals.cancelRequest(request.approval_request_id, { conn, notices });
    }
    if (process.env.FINANCE_TEST_FAULT === 'revise-after-cancel') {
      throw new FinanceError('TEST_FAULT', 'Revizyon, onay iptalinden sonra durduruldu.', 500);
    }
    await conn.query('DELETE FROM finance_payment_request_lines WHERE request_id = ?', [request.id]);
    for (const line of lines) {
      await conn.query(
        'INSERT INTO finance_payment_request_lines (request_id, bill_id, amount) VALUES (?,?,?)',
        [request.id, line.billId, toDb(line.amount)]
      );
    }
    await conn.query(
      `UPDATE finance_payment_requests
       SET requested_amount = ?, planned_date = ?, description = ?, reason = ?, content_hash = ?,
           status = 'draft', approved_amount = NULL, approved_hash = NULL, approval_request_id = NULL,
           decided_by = NULL, decided_at = NULL
       WHERE id = ?`,
      [toDb(amount), plannedDate, cleanText(body.description, 500), reason, hash, request.id]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.payment_request.revise',
      entityType: 'finance_payment_request',
      entityId: Number(request.id),
      summary: `${request.request_no} değişti; önceki onay geçersiz`
    });
    return mapRequest(conn, request.id);
  });
  await approvals.deliverNotices(notices);
  return mapped;
}

function approvalFailure(err) {
  const code = err.code === 'FLOW_NO_STEPS' || err.code === 'FLOW_NOT_FOUND' || err.code === 'NO_APPROVER'
    ? 'APPROVAL_NOT_CONFIGURED'
    : (err.code || 'APPROVAL_FAILED');
  return new FinanceError(
    code,
    err.code === 'FLOW_NO_STEPS' || err.code === 'FLOW_NOT_FOUND'
      ? 'Ödeme onay akışı kurulmamış. Admin › Onay akışları ekranından finance.payment adımı tanımlanmadan talep gönderilemez.'
      : (err.message || 'Onay başlatılamadı.'),
    err.status || 409
  );
}

async function submitPaymentRequest(userId, requestId) {
  const notices = [];
  const id = await payableTx(async (conn) => {
    const row = await lockRequest(conn, requestId);
    if (row.status !== 'draft') throw new FinanceError('REQUEST_NOT_DRAFT', 'Yalnız taslak onaya gönderilir.', 409);
    const lines = await requestLinesOf(conn, row.id);
    const party = await partyRow(conn, row.party_id, true);
    await assertRequestLines(conn, party, row.currency_code, lines.map((line) => ({
      billId: Number(line.bill_id),
      amount: parseExact(line.amount)
    })), row.id);
    await conn.query(
      `UPDATE finance_payment_requests SET status = 'pending_approval' WHERE id = ? AND status = 'draft'`,
      [row.id]
    );
    let approval;
    try {
      approval = await approvals.startRequest({
        flowKey: FLOW_KEY,
        entityType: ENTITY_TYPE,
        entityId: Number(row.id),
        submittedBy: userId,
        titleVars: { no: row.request_no, amount: String(row.requested_amount), currency: row.currency_code }
      }, { conn, notices });
    } catch (err) {
      throw approvalFailure(err);
    }
    await conn.query(
      'UPDATE finance_payment_requests SET approval_request_id = ? WHERE id = ? AND status = \'pending_approval\'',
      [approval.id, row.id]
    );
    return Number(row.id);
  });
  await approvals.deliverNotices(notices);
  return getPaymentRequest(id);
}

function clientApprovalTarget(body) {
  if (!body || body.step == null || body.approvalRequestId == null || !body.contentHash) return null;
  const step = Number(body.step);
  const approvalRequestId = Number(body.approvalRequestId);
  if (!Number.isInteger(step) || step < 1 || !Number.isInteger(approvalRequestId) || approvalRequestId < 1) {
    return null;
  }
  return { step, approvalRequestId, contentHash: String(body.contentHash) };
}

function approvalTargetMatches(target, row, approval) {
  return target.approvalRequestId === Number(row.approval_request_id)
    && target.step === Number(approval.current_step)
    && target.contentHash === String(row.content_hash);
}

async function approvePaymentRequest(userId, requestId, body = {}) {
  const notices = [];
  const result = await payableTx(async (conn) => {
    const row = await lockRequest(conn, requestId);
    if (row.status === 'approved' && row.approved_hash && row.approved_hash === row.content_hash) {
      return { id: Number(row.id), replay: true };
    }
    if (row.status !== 'pending_approval') {
      throw new FinanceError('REQUEST_NOT_PENDING', 'Talep onay beklemiyor.', 409);
    }
    const target = clientApprovalTarget(body);
    if (!target) {
      throw new FinanceError('APPROVAL_TARGET_REQUIRED', 'Onay isteği onay kaydı, adım ve içerik sürümü olmadan işlenmez.', 409);
    }
    if (!row.approval_request_id) throw new FinanceError('APPROVAL_MISSING', 'Açık onay kaydı yok.', 409);
    const [locked] = await conn.query(
      'SELECT id, status, current_step, step_count FROM approval_requests WHERE id = ? FOR UPDATE',
      [row.approval_request_id]
    );
    if (!locked.length || locked[0].status !== 'pending') {
      throw new FinanceError('APPROVAL_MISSING', 'Açık onay kaydı yok.', 409);
    }
    if (!approvalTargetMatches(target, row, locked[0])) {
      return { id: Number(row.id), replay: true };
    }
    const [task] = await conn.query(
      `SELECT id FROM approval_tasks
       WHERE request_id = ? AND step_order = ? AND user_id = ? AND status = 'pending'
       LIMIT 1 FOR UPDATE`,
      [row.approval_request_id, locked[0].current_step, userId]
    );
    if (!task.length) {
      throw new FinanceError('NOT_APPROVER', 'Bu talebin şu anki adımında onay görevi size atanmamış.', 403);
    }
    const flow = await approvals.getFlow(FLOW_KEY);
    if (!flow.allowSelfApprove && Number(row.requested_by) === Number(userId)) {
      throw new FinanceError('SELF_APPROVAL', 'Kullanıcı kendi ödeme talebini onaylayamaz.', 403);
    }
    const external = { conn, notices, expectedStep: Number(locked[0].current_step) };
    const isFinal = Number(locked[0].current_step) >= Number(locked[0].step_count);
    if (!isFinal) {
      const forwarded = await approvals.forwardRequest(row.approval_request_id, userId, external);
      if (forwarded.replay) return { id: Number(row.id), replay: true };
      await writeAudit(conn, {
        userId,
        action: 'finance.payment_request.forward',
        entityType: 'finance_payment_request',
        entityId: Number(row.id),
        summary: `${row.request_no} adım ${locked[0].current_step} iletildi; onay tutarı kesinleşmedi`
      });
      return { id: Number(row.id), replay: false, forwarded: true };
    }
    const requested = parseExact(row.requested_amount);
    const approved = body.approvedAmount != null ? requireAmount(body.approvedAmount) : requested;
    if (approved > requested) {
      throw new FinanceError('APPROVED_EXCEEDS', 'Onaylanan tutar talep tutarını aşamaz.', 409);
    }
    const decided = await approvals.recordFinalDecision(row.approval_request_id, userId, {
      completed: true,
      vars: { no: row.request_no }
    }, external);
    if (decided.replay) return { id: Number(row.id), replay: true };
    if (process.env.FINANCE_TEST_FAULT === 'approve-after-decision') {
      throw new FinanceError('TEST_FAULT', 'Nihai onay kaydından sonra finans güncellemesi durduruldu.', 500);
    }
    const [updated] = await conn.query(
      `UPDATE finance_payment_requests
       SET status = 'approved', approved_amount = ?, approved_hash = content_hash,
           decided_by = ?, decided_at = UTC_TIMESTAMP()
       WHERE id = ? AND status = 'pending_approval' AND content_hash = ?`,
      [toDb(approved), userId, row.id, row.content_hash]
    );
    if (!updated.affectedRows) {
      throw new FinanceError('APPROVAL_STALE', 'Talep onay sırasında değişti. Önceki onay geçerli değildir.', 409);
    }
    return { id: Number(row.id), replay: false };
  });
  await approvals.deliverNotices(notices);
  const request = await getPaymentRequest(result.id);
  return Object.assign(request, { replay: Boolean(result.replay), forwarded: Boolean(result.forwarded) });
}

async function rejectPaymentRequest(userId, requestId, body) {
  const note = cleanText(body.reason, 500);
  if (!note) throw new FinanceError('REJECT_REASON', 'Ret gerekçesi zorunludur.');
  const notices = [];
  const result = await payableTx(async (conn) => {
    const row = await lockRequest(conn, requestId);
    if (row.status === 'rejected') return { id: Number(row.id), replay: true };
    if (row.status !== 'pending_approval') {
      throw new FinanceError('REQUEST_NOT_PENDING', 'Talep onay beklemiyor.', 409);
    }
    const target = clientApprovalTarget(body);
    if (!target) {
      throw new FinanceError('APPROVAL_TARGET_REQUIRED', 'Onay isteği onay kaydı, adım ve içerik sürümü olmadan işlenmez.', 409);
    }
    if (!row.approval_request_id) throw new FinanceError('APPROVAL_MISSING', 'Açık onay kaydı yok.', 409);
    const [locked] = await conn.query(
      'SELECT id, status, current_step FROM approval_requests WHERE id = ? FOR UPDATE',
      [row.approval_request_id]
    );
    if (!locked.length || locked[0].status !== 'pending') {
      throw new FinanceError('APPROVAL_MISSING', 'Açık onay kaydı yok.', 409);
    }
    if (!approvalTargetMatches(target, row, locked[0])) {
      return { id: Number(row.id), replay: true };
    }
    const returned = await approvals.returnRequest(row.approval_request_id, userId, note, {
      conn, notices, expectedStep: target.step
    });
    if (returned.replay && returned.request && returned.request.status === 'pending') {
      return { id: Number(row.id), replay: true };
    }
    const [updated] = await conn.query(
      `UPDATE finance_payment_requests
       SET status = 'rejected', approved_amount = NULL, approved_hash = NULL, decided_by = ?, decided_at = UTC_TIMESTAMP()
       WHERE id = ? AND status = 'pending_approval' AND content_hash = ?`,
      [userId, row.id, row.content_hash]
    );
    if (!updated.affectedRows) {
      throw new FinanceError('APPROVAL_STALE', 'Talep ret sırasında değişti. Önceki işlem geçerli değildir.', 409);
    }
    return { id: Number(row.id), replay: false };
  });
  await approvals.deliverNotices(notices);
  const request = await getPaymentRequest(result.id);
  return Object.assign(request, { replay: Boolean(result.replay) });
}

async function cancelPaymentRequest(userId, requestId, body) {
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('CANCEL_REASON', 'İptal gerekçesi zorunludur.');
  const notices = [];
  const mapped = await payableTx(async (conn) => {
    const request = await lockRequest(conn, requestId);
    const paid = await paidOnRequest(conn, request.id);
    if (paid > 0n) throw new FinanceError('REQUEST_HAS_PAYMENTS', 'Ödemesi olan talep iptal edilemez.', 409);
    if (!['draft', 'pending_approval', 'approved'].includes(request.status)) {
      throw new FinanceError('REQUEST_CLOSED', 'Talep zaten kapalı.', 409);
    }
    if (request.approval_request_id && request.status === 'pending_approval') {
      await approvals.cancelRequest(request.approval_request_id, { conn, notices });
    }
    await conn.query(
      `UPDATE finance_payment_requests
       SET status = 'cancelled', approved_amount = NULL, approved_hash = NULL
       WHERE id = ?`,
      [request.id]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.payment_request.cancel',
      entityType: 'finance_payment_request',
      entityId: Number(request.id),
      summary: `${request.request_no} iptal: ${reason}`
    });
    return mapRequest(conn, request.id);
  });
  await approvals.deliverNotices(notices);
  return mapped;
}

function paymentState(requested, approved, paid) {
  if (!approved || approved === 0n) return paid > 0n ? 'partial' : 'unpaid';
  if (paid === 0n) return 'unpaid';
  if (paid < approved) return 'partial';
  return 'paid';
}

async function mapRequest(conn, id) {
  const [rows] = await conn.query(
    `SELECT r.*, p.party_code, p.name AS party_name, u.full_name AS requested_by_name
     FROM finance_payment_requests r
     INNER JOIN finance_parties p ON p.id = r.party_id
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.id = ?`,
    [id]
  );
  if (!rows.length) return null;
  const request = rows[0];
  const lines = await requestLinesOf(conn, id);
  const paid = await paidOnRequest(conn, id);
  const approved = request.approved_amount != null ? parseExact(request.approved_amount) : 0n;
  const mappedLines = [];
  for (const line of lines) {
    const linePaid = await paidOnRequestBill(conn, id, line.bill_id);
    const [bill] = await conn.query('SELECT document_no FROM finance_supplier_bills WHERE id = ?', [line.bill_id]);
    mappedLines.push({
      billId: Number(line.bill_id),
      documentNo: bill[0] ? bill[0].document_no : null,
      amount: toDb(parseExact(line.amount)),
      paid: toDb(linePaid)
    });
  }
  const [events] = await conn.query(
    `SELECT e.id, e.event_no, e.event_type, e.amount, e.payment_document_id, d.document_no
     FROM finance_ap_events e
     LEFT JOIN finance_documents d ON d.id = e.payment_document_id
     WHERE e.payment_request_id = ? AND e.event_type = 'settlement'
     ORDER BY e.id`,
    [id]
  );
  let approvalStep = null;
  let approvalStepCount = null;
  let approvalStatus = null;
  if (request.approval_request_id) {
    const [approval] = await conn.query(
      'SELECT current_step, step_count, status FROM approval_requests WHERE id = ?',
      [request.approval_request_id]
    );
    if (approval.length) {
      approvalStep = Number(approval[0].current_step);
      approvalStepCount = Number(approval[0].step_count);
      approvalStatus = approval[0].status;
    }
  }
  return {
    id: Number(request.id),
    requestNo: request.request_no,
    partyId: Number(request.party_id),
    partyCode: request.party_code_snapshot || request.party_code,
    partyName: request.party_name_snapshot || request.party_name,
    currencyCode: request.currency_code,
    requestedAmount: toDb(parseExact(request.requested_amount)),
    approvedAmount: request.approved_amount != null ? toDb(approved) : null,
    paidAmount: toDb(paid),
    remainingApproved: request.approved_amount != null ? toDb(approved - paid) : null,
    paymentStatus: paymentState(parseExact(request.requested_amount), approved, paid),
    plannedDate: asDate(request.planned_date),
    description: request.description,
    reason: request.reason,
    status: request.status,
    approvalRequestId: request.approval_request_id ? Number(request.approval_request_id) : null,
    approvalStep,
    approvalStepCount,
    approvalStatus,
    approvalFinal: approvalStep != null && approvalStepCount != null && approvalStep >= approvalStepCount,
    contentHash: request.content_hash || null,
    approvalValid: request.status === 'approved' && request.approved_hash === request.content_hash,
    requestedBy: request.requested_by ? Number(request.requested_by) : null,
    requestedByName: request.requested_by_name || null,
    lines: mappedLines,
    payments: events.map((event) => ({
      eventId: Number(event.id),
      eventNo: event.event_no,
      eventType: event.event_type,
      amount: toDb(parseExact(event.amount)),
      documentId: event.payment_document_id ? Number(event.payment_document_id) : null,
      documentNo: event.document_no || null
    }))
  };
}

async function getPaymentRequest(id) {
  return financeTransaction(async (conn) => mapRequest(conn, id));
}

async function listPaymentRequests(filters = {}) {
  const rows = await query(
    `SELECT id FROM finance_payment_requests
     WHERE (:status IS NULL OR status = :status)
     ORDER BY id DESC LIMIT 200`,
    { status: filters.status || null }
  );
  const result = [];
  for (const row of rows) result.push(await getPaymentRequest(row.id));
  return result;
}

async function readQueue(sql) {
  try {
    return await query(sql);
  } catch (err) {
    if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) return [];
    throw err;
  }
}

async function listIncomingPayments() {
  const payroll = await readQueue(
    `SELECT p.month_key, o.reporting_currency_code AS currency_code,
            SUM(o.amount_reporting) AS amount,
            COUNT(DISTINCT o.employee_id) AS employee_count
     FROM hr_payroll_periods p
     LEFT JOIN hr_payroll_obligations o
       ON o.month_key = p.month_key AND o.component = 'total'
     WHERE p.status = 'awaiting_payment'
     GROUP BY p.month_key, o.reporting_currency_code
     ORDER BY p.month_key DESC
     LIMIT 200`
  );
  const accounting = (await listPaymentRequests()).filter((row) =>
    row && ['draft', 'pending_approval', 'approved'].includes(row.status)
  );
  return {
    purchasing: [],
    payroll: payroll.map((row) => ({
      source: 'hr',
      id: row.month_key,
      documentNo: row.month_key,
      subject: row.employee_count != null ? Number(row.employee_count) : 0,
      currencyCode: row.currency_code || null,
      amount: row.amount == null ? null : String(row.amount),
      status: 'awaiting_payment',
      sentForApproval: true
    })),
    accounting
  };
}

async function assertApprovedPayable(conn, request) {
  if (request.status !== 'approved' || request.approved_hash !== request.content_hash || request.approved_amount == null) {
    throw new FinanceError(
      'PAYMENT_NOT_APPROVED',
      'Ödeme yalnız güncel onayı duran talebe yazılır. Onaysız, reddedilmiş, iptal veya değişmiş talep ödenemez.',
      409
    );
  }
}

async function insertAllocations(conn, eventId, allocations) {
  const ids = [];
  for (const line of allocations) {
    const [inserted] = await conn.query(
      'INSERT INTO finance_ap_allocations (event_id, bill_id, amount) VALUES (?,?,?)',
      [eventId, line.billId, toDb(line.amount)]
    );
    ids.push(Number(inserted.insertId));
  }
  return ids;
}

async function createApEvent(conn, spec) {
  const eventNo = await nextNumber(conn, 'ap_event', 'APE', 6);
  const [inserted] = await conn.query(
    `INSERT INTO finance_ap_events
      (event_no, event_type, party_id, currency_code, amount, payment_document_id, payment_request_id,
       source_event_id, reason, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [
      eventNo,
      spec.eventType,
      spec.partyId,
      spec.currency,
      toDb(spec.amount),
      spec.paymentDocumentId || null,
      spec.paymentRequestId || null,
      spec.sourceEventId || null,
      spec.reason || null,
      spec.userId || null
    ]
  );
  const id = Number(inserted.insertId);
  await insertAllocations(conn, id, spec.allocations || []);
  await writeAudit(conn, {
    userId: spec.userId,
    action: `finance.ap.${spec.eventType}`,
    entityType: 'finance_ap_event',
    entityId: id,
    summary: `${eventNo} ${spec.eventType} ${toDb(spec.amount)} ${spec.currency}`
  });
  return { id, eventNo, eventType: spec.eventType };
}

async function purchaseLineFx(conn, bill) {
  const match = String(bill?.external_doc_no_normalized || '').match(/^POL-(\d+)$/);
  if (!bill || !match || bill.external_doc_type !== 'other') return null;
  const [rows] = await conn.query(
    'SELECT fx_rate_to_local, transaction_currency FROM purchase_order_lines WHERE id = ?',
    [Number(match[1])]
  );
  const row = rows[0];
  if (!row || String(row.transaction_currency || '').toUpperCase() !== String(bill.currency_code || '').toUpperCase()) {
    return null;
  }
  try {
    return fxForMoney(row.fx_rate_to_local);
  } catch (err) {
    if (err instanceof FinanceError) return null;
    throw err;
  }
}

async function recordPayment(userId, body) {
  const key = requireKey(body.idempotencyKey);
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const requestId = Number(body.requestId);
  const accountId = Number(body.accountId);
  const reason = cleanText(body.reason, 500);
  const allocations = allocationLines(body.allocations);
  if (!reason) throw new FinanceError('PAYMENT_REASON_REQUIRED', 'Ödeme gerekçesi zorunludur.');
  const allocated = allocations.reduce((total, line) => add(total, line.amount), 0n);
  if (body.failBeforeAllocation != null && process.env.FINANCE_TEST_HOOKS !== '1') {
    throw new FinanceError('FORBIDDEN', 'Test kancası kapalı.', 403);
  }
  const hash = canonicalHash({
    kind: 'supplier_payment',
    requestId,
    accountId,
    amount: toDb(amount),
    allocations: allocations.map((line) => ({ billId: line.billId, amount: toDb(line.amount) })),
    ...dates,
    reason
  });
  return payableTx(async (conn) => {
    await claimIdempotency(conn, key, hash, userId);
    await lockPolicy(conn);
    await lockAccounts(conn, [accountId]);
    const request = await lockRequest(conn, requestId);
    await assertApprovedPayable(conn, request);
    const [accounts] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [accountId]);
    const account = accounts[0];
    assertActive(account);
    if (!['cash', 'bank', 'prepaid_card'].includes(account.account_type)) {
      throw new FinanceError('ACCOUNT_TYPE', 'Ödeme kasa, banka veya yüklemeli karttan yapılır.', 422);
    }
    const bills = await lockBills(conn, allocations.map((line) => line.billId));
    const byBill = new Map(bills.map((bill) => [Number(bill.id), bill]));
    const requestLines = await requestLinesOf(conn, request.id);
    const lineByBill = new Map(requestLines.map((line) => [Number(line.bill_id), line]));
    const paidRequest = await paidOnRequest(conn, request.id);
    const approvedLeft = parseExact(request.approved_amount) - paidRequest;
    let payAmount = amount;
    let debtAmount = amount;
    const accountCurrency = String(account.currency_code || '').toUpperCase();
    const requestCurrency = String(request.currency_code || '').toUpperCase();
    for (const line of allocations) {
      const bill = byBill.get(line.billId);
      const requestLine = lineByBill.get(line.billId);
      if (!requestLine) throw new FinanceError('ALLOCATION_OUTSIDE_REQUEST', 'Tahsis talebin borçlarına ait olmalıdır.', 409);
      if (Number(bill.party_id) !== Number(request.party_id) || bill.currency_code !== request.currency_code) {
        throw new FinanceError('PAYMENT_SCOPE', 'Ödeme talebin cari ve para biriminden çıkamaz.', 409);
      }
      if (bill.status !== 'posted' || bill.bill_role !== 'debt') {
        throw new FinanceError('BILL_NOT_OPEN', 'Kapanmış borç ödenemez.', 409);
      }
      const open = parseExact(bill.amount) - await netPaid(conn, bill.id);
      const lineLeft = parseExact(requestLine.amount) - await paidOnRequestBill(conn, request.id, bill.id);
      if (line.amount > open || line.amount > lineLeft) {
        throw new FinanceError(
          'ALLOCATION_EXCEEDS',
          'Tahsis borç kalanını veya talebin bu borç için kalanını aşıyor. Fazla kapatma yazılmadı.',
          409
        );
      }
    }
    if (accountCurrency !== requestCurrency) {
      const [localRows] = await conn.query(
        `SELECT setting_value FROM system_settings WHERE setting_key = 'local_currency_code' LIMIT 1`
      );
      const localCurrency = String(localRows[0]?.setting_value || '').trim().toUpperCase();
      if (account.account_type !== 'bank' || !localCurrency || accountCurrency !== localCurrency || requestCurrency === localCurrency) {
        throw new FinanceError('CURRENCY_MISMATCH', 'Ödeme hesabının para birimi taleple aynı olmalıdır.', 409);
      }
      let localDue = 0n;
      for (const line of allocations) {
        const fx = await purchaseLineFx(conn, byBill.get(line.billId));
        if (!fx) {
          throw new FinanceError('FX_REQUIRED', 'Yerel banka ödemesi yalnız satınalma fişindeki kuru olan borçta yapılır.', 409);
        }
        localDue = add(localDue, multiplyMoney(toDb(line.amount), fx));
      }
      if (amount !== localDue) {
        throw new FinanceError('ALLOCATION_MISMATCH', 'Banka tutarı, borçların fiş kuruyla yerel karşılığına eşit olmalıdır.', 409);
      }
      payAmount = localDue;
      debtAmount = allocated;
    } else if (allocated !== amount) {
      throw new FinanceError('ALLOCATION_MISMATCH', 'Tahsis toplamı ödeme tutarına eşit olmalıdır.', 409);
    }
    if (debtAmount > approvedLeft) {
      throw new FinanceError('APPROVED_REMAINING', 'Ödeme, onaylı kalan tutarı aşamaz. Fazla ödeme yazılmadı.', 409);
    }
    const docType = account.account_type === 'prepaid_card' ? 'card_spend' : 'cash_out';
    const posted = await postDocumentWithin(conn, userId, {
      docType,
      amount: payAmount,
      dates,
      reason,
      accountIds: [accountId],
      currency: account.currency_code,
      fromAccountId: accountId,
      legs: [{ accountId, direction: 'out', amount: payAmount, currency: account.currency_code }]
    });
    if (body.failBeforeAllocation) {
      throw new FinanceError('TEST_STEP_FAILED', 'Test kancası: tahsisten önce işlem geri alındı.', 500);
    }
    const event = await createApEvent(conn, {
      eventType: 'settlement',
      partyId: request.party_id,
      currency: request.currency_code,
      amount: debtAmount,
      paymentDocumentId: posted.document.id,
      paymentRequestId: request.id,
      reason,
      userId,
      allocations
    });
    await completeIdempotency(conn, key, {
      documentId: posted.document.id,
      resultKind: 'ap_event',
      resultId: event.id
    });
    return {
      replay: false,
      event: await getEventConn(conn, event.id),
      document: posted.document,
      balances: posted.balances
    };
  });
}

async function documentRemainder(conn, documentId) {
  const [docs] = await conn.query('SELECT * FROM finance_documents WHERE id = ? FOR UPDATE', [documentId]);
  const document = docs[0];
  if (!document) throw new FinanceError('SOURCE_NOT_FOUND', 'Ödeme belgesi bulunamadı.', 404);
  if (!['cash_out', 'card_spend'].includes(document.doc_type) || document.reversed_by_id) {
    throw new FinanceError(
      'HISTORICAL_SOURCE',
      'Geçmiş eşleştirme yalnız terslenmemiş kasa/banka çıkışı veya kart harcamasına bağlanır.',
      409
    );
  }
  const [refunds] = await conn.query(
    `SELECT amount FROM finance_documents
     WHERE doc_type = 'card_refund' AND source_document_id = ? AND reversed_by_id IS NULL
     FOR UPDATE`,
    [documentId]
  );
  const refunded = refunds.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
  const [used] = await conn.query(
    `SELECT a.amount, b.party_id
     FROM finance_ap_allocations a
     INNER JOIN finance_ap_events e ON e.id = a.event_id
     INNER JOIN finance_supplier_bills b ON b.id = a.bill_id
     WHERE e.payment_document_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type IN ('settlement', 'historical_link')
     FOR UPDATE`,
    [documentId]
  );
  const allocated = used.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
  return {
    document,
    refunded,
    allocated,
    parties: [...new Set(used.map((row) => Number(row.party_id)))],
    remaining: parseExact(document.amount) - refunded - allocated
  };
}

async function linkHistorical(userId, body) {
  const key = requireKey(body.idempotencyKey);
  const documentId = Number(body.documentId);
  const partyId = Number(body.partyId);
  const reason = cleanText(body.reason, 500);
  const allocations = allocationLines(body.allocations);
  if (!reason) throw new FinanceError('LINK_REASON', 'Geçmiş ödeme eşleştirmesi gerekçe ister.');
  if (body.requestId) {
    throw new FinanceError(
      'HISTORICAL_NOT_APPROVAL',
      'Geçmiş eşleştirme onaylı ödeme talebinin yerine geçmez.',
      409
    );
  }
  const amount = allocations.reduce((total, line) => add(total, line.amount), 0n);
  const hash = canonicalHash({
    kind: 'historical_link',
    documentId,
    partyId,
    amount: toDb(amount),
    allocations: allocations.map((line) => ({ billId: line.billId, amount: toDb(line.amount) })),
    reason
  });
  return payableTx(async (conn) => {
    await claimIdempotency(conn, key, hash, userId);
    const party = await partyRow(conn, partyId, true);
    assertSupplier(party);
    const [preview] = await conn.query('SELECT account_id FROM finance_movements WHERE document_id = ?', [documentId]);
    if (preview.length) await lockAccounts(conn, preview.map((row) => Number(row.account_id)));
    const source = await documentRemainder(conn, documentId);
    const bills = await lockBills(conn, allocations.map((line) => line.billId));
    if (source.parties.some((id) => id !== partyId)) {
      throw new FinanceError('DOCUMENT_PARTY_CONFLICT', 'Belge başka bir cariye tahsis edilmiş.', 409);
    }
    if (amount > source.remaining) {
      throw new FinanceError('HISTORICAL_EXCEEDS', 'Eşleştirme belgenin kalan tutarını aşamaz.', 409);
    }
    for (const line of allocations) {
      const bill = bills.find((item) => Number(item.id) === line.billId);
      if (Number(bill.party_id) !== partyId || bill.currency_code !== source.document.currency_code) {
        throw new FinanceError('PAYMENT_SCOPE', 'Eşleştirme aynı cari ve para biriminde olmalıdır.', 409);
      }
      if (bill.status !== 'posted' || bill.bill_role !== 'debt') {
        throw new FinanceError('BILL_NOT_OPEN', 'Kapanmış borç eşleştirilemez.', 409);
      }
      const open = parseExact(bill.amount) - await netPaid(conn, bill.id);
      if (line.amount > open) {
        throw new FinanceError('ALLOCATION_EXCEEDS', 'Eşleştirme borç kalanını aşıyor.', 409);
      }
    }
    const beforeMoves = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    const event = await createApEvent(conn, {
      eventType: 'historical_link',
      partyId,
      currency: source.document.currency_code,
      amount,
      paymentDocumentId: documentId,
      reason,
      userId,
      allocations
    });
    const afterMoves = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    if (Number(beforeMoves[0][0].c) !== Number(afterMoves[0][0].c)) {
      throw new FinanceError('INTERNAL', 'Geçmiş eşleştirme nakit hareketi oluşturmamalıdır.', 500);
    }
    await completeIdempotency(conn, key, { resultKind: 'ap_event', resultId: event.id });
    return { replay: false, event: await getEventConn(conn, event.id), document: null, balances: [] };
  });
}

async function correctAllocation(userId, body) {
  const key = requireKey(body.idempotencyKey);
  const eventId = Number(body.eventId);
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('CORRECTION_REASON', 'Tahsis düzeltmesi gerekçe ister.');
  const hash = canonicalHash({ kind: 'allocation_correction', eventId, reason });
  return payableTx(async (conn) => {
    await claimIdempotency(conn, key, hash, userId);
    const [events] = await conn.query('SELECT * FROM finance_ap_events WHERE id = ? FOR UPDATE', [eventId]);
    const source = events[0];
    if (!source || !['settlement', 'historical_link'].includes(source.event_type)) {
      throw new FinanceError('EVENT_NOT_FOUND', 'Düzeltilecek tahsis bulunamadı.', 404);
    }
    if (source.payment_document_id) {
      const [moves] = await conn.query(
        'SELECT account_id FROM finance_movements WHERE document_id = ?',
        [source.payment_document_id]
      );
      if (moves.length) await lockAccounts(conn, moves.map((row) => Number(row.account_id)));
    }
    const [allocs] = await conn.query(
      `SELECT * FROM finance_ap_allocations
       WHERE event_id = ? AND reversed_by_allocation_id IS NULL
       ORDER BY id FOR UPDATE`,
      [eventId]
    );
    if (!allocs.length) throw new FinanceError('ALLOCATION_ALREADY_REVERSED', 'Tahsis zaten çözülmüş.', 409);
    await lockBills(conn, allocs.map((row) => Number(row.bill_id)));
    const before = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    const reversal = await reverseAllocationRows(conn, source, allocs, userId, reason, null);
    const after = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    if (Number(before[0][0].c) !== Number(after[0][0].c)) {
      throw new FinanceError('INTERNAL', 'Tahsis düzeltmesi nakit hareketi oluşturmamalıdır.', 500);
    }
    await completeIdempotency(conn, key, { resultKind: 'ap_event', resultId: reversal.id });
    return { replay: false, event: await getEventConn(conn, reversal.id), document: null, balances: [] };
  });
}

async function reverseAllocationRows(conn, sourceEvent, allocs, userId, reason, reversalDocumentId) {
  const amount = allocs.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
  const eventNo = await nextNumber(conn, 'ap_event', 'APE', 6);
  const [inserted] = await conn.query(
    `INSERT INTO finance_ap_events
      (event_no, event_type, party_id, currency_code, amount, payment_document_id, payment_request_id,
       source_event_id, reason, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [
      eventNo,
      'allocation_reversal',
      sourceEvent.party_id,
      sourceEvent.currency_code,
      toDb(amount),
      reversalDocumentId,
      sourceEvent.payment_request_id,
      sourceEvent.id,
      reason,
      userId || null
    ]
  );
  const eventId = Number(inserted.insertId);
  for (const alloc of allocs) {
    const [created] = await conn.query(
      `INSERT INTO finance_ap_allocations (event_id, bill_id, amount, reverses_allocation_id)
       VALUES (?,?,?,?)`,
      [eventId, alloc.bill_id, alloc.amount, alloc.id]
    );
    const [updated] = await conn.query(
      `UPDATE finance_ap_allocations SET reversed_by_allocation_id = ?
       WHERE id = ? AND reversed_by_allocation_id IS NULL`,
      [created.insertId, alloc.id]
    );
    if (!updated.affectedRows) throw new FinanceError('ALLOCATION_ALREADY_REVERSED', 'Tahsis eşzamanlı çözülmüş.', 409);
  }
  await writeAudit(conn, {
    userId,
    action: 'finance.ap.allocation_reversal',
    entityType: 'finance_ap_event',
    entityId: eventId,
    summary: `${eventNo} tahsis tersi ${sourceEvent.event_no}`
  });
  return { id: eventId, eventNo };
}

async function onPaymentReversed(conn, sourceDocumentId, reversalDocumentId, userId) {
  const [events] = await conn.query(
    `SELECT * FROM finance_ap_events
     WHERE payment_document_id = ? AND event_type IN ('settlement', 'historical_link')
     ORDER BY id
     FOR UPDATE`,
    [sourceDocumentId]
  );
  for (const event of events) {
    const [allocs] = await conn.query(
      `SELECT * FROM finance_ap_allocations
       WHERE event_id = ? AND reversed_by_allocation_id IS NULL
       ORDER BY id FOR UPDATE`,
      [event.id]
    );
    if (!allocs.length) continue;
    await lockBills(conn, allocs.map((row) => Number(row.bill_id)));
    await reverseAllocationRows(
      conn,
      event,
      allocs,
      userId,
      'Ödeme belgesinin tam ters kaydı',
      reversalDocumentId
    );
  }
}

async function assertCardSpendRefundAllowed(conn, sourceDocumentId) {
  const [rows] = await conn.query(
    `SELECT a.id
     FROM finance_ap_allocations a
     INNER JOIN finance_ap_events e ON e.id = a.event_id
     WHERE e.payment_document_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type IN ('settlement', 'historical_link')
     LIMIT 1`,
    [sourceDocumentId]
  );
  if (rows.length) {
    throw new FinanceError(
      'PAYABLE_LINKED',
      'Bu kart harcaması tedarikçi borcuna tahsis edilmiş. Kart iadesi cari bakiyeyi sessizce değiştirmez. Önce tahsisi düzeltin veya ödemeyi tam tersleyin.',
      409
    );
  }
}

async function getEventConn(conn, id) {
  const [events] = await conn.query(
    `SELECT e.*, d.document_no
     FROM finance_ap_events e
     LEFT JOIN finance_documents d ON d.id = e.payment_document_id
     WHERE e.id = ?`,
    [id]
  );
  if (!events.length) return null;
  const [allocs] = await conn.query(
    `SELECT a.*, b.document_no FROM finance_ap_allocations a
     INNER JOIN finance_supplier_bills b ON b.id = a.bill_id
     WHERE a.event_id = ?`,
    [id]
  );
  const event = events[0];
  return {
    id: Number(event.id),
    eventNo: event.event_no,
    eventType: event.event_type,
    partyId: Number(event.party_id),
    currencyCode: event.currency_code,
    amount: toDb(parseExact(event.amount)),
    paymentDocumentId: event.payment_document_id ? Number(event.payment_document_id) : null,
    documentNo: event.document_no || null,
    paymentRequestId: event.payment_request_id ? Number(event.payment_request_id) : null,
    sourceEventId: event.source_event_id ? Number(event.source_event_id) : null,
    reason: event.reason,
    allocations: allocs.map((row) => ({
      id: Number(row.id),
      billId: Number(row.bill_id),
      documentNo: row.document_no,
      amount: toDb(parseExact(row.amount)),
      reversed: Boolean(row.reversed_by_allocation_id)
    }))
  };
}

async function getEvent(id) {
  return financeTransaction(async (conn) => getEventConn(conn, id));
}

async function statement(partyId, currency) {
  const bills = await listBills({ partyId });
  const scoped = bills.filter((bill) => bill.currencyCode === currency && bill.billRole === 'debt');
  let posted = 0n;
  let paid = 0n;
  for (const bill of scoped) {
    if (bill.status === 'posted') {
      posted += parseExact(bill.amount);
      paid += parseExact(bill.paid);
    }
  }
  return {
    partyId: Number(partyId),
    currencyCode: currency,
    posted: toDb(posted),
    paid: toDb(paid),
    open: toDb(posted - paid),
    bills: scoped,
    label: 'Tedarikçi ekstresi'
  };
}

async function openItems(asOf) {
  const day = asDate(asOf);
  if (!day) throw new FinanceError('DATE_REQUIRED', 'Görünüm tarihi zorunludur.');
  const bills = await listBills({ status: 'posted' });
  return bills
    .filter((bill) => bill.billRole === 'debt' && parseExact(bill.open) > 0n)
    .map((bill) => ({
      ...bill,
      overdue: bill.dueDate < day
    }));
}

function plainDecimal(value) {
  const text = String(value ?? '').trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text;
  return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

function fxForMoney(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new FinanceError('FX_REQUIRED', 'Yerel karşılık için fişte kur yazılmalıdır.', 409);
  }
  const [whole, frac = ''] = text.split('.');
  if (frac.length <= 6) return frac.length ? `${whole}.${frac}` : whole;
  if (/^0+$/.test(frac.slice(6))) return `${whole}.${frac.slice(0, 6)}`;
  const minor = BigInt(whole) * SCALE + BigInt(frac.slice(0, 6));
  const rounded = frac[6] >= '5' ? minor + 1n : minor;
  if (rounded <= 0n) {
    throw new FinanceError('FX_REQUIRED', 'Yerel karşılık için fişte kur yazılmalıdır.', 409);
  }
  return toDb(rounded);
}

function multiplyMoney(quantity, unitPrice) {
  let qty;
  let unit;
  try {
    qty = parseExact(quantity);
    unit = parseExact(unitPrice);
  } catch (err) {
    if (err instanceof AmountError) throw new FinanceError(err.code, err.message, err.status);
    throw err;
  }
  if (qty <= 0n || unit <= 0n) {
    throw new FinanceError('AMOUNT_NOT_POSITIVE', 'Sipariş miktarı ve birim fiyat sıfırdan büyük olmalıdır.', 409);
  }
  const product = qty * unit;
  const amount = (product + (SCALE / 2n)) / SCALE;
  if (amount <= 0n) {
    throw new FinanceError('AMOUNT_NOT_POSITIVE', 'Satır tutarı sıfırdan büyük olmalıdır.', 409);
  }
  return amount;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

async function settlePurchaseLine(userId, body) {
  const lineId = Number(body.orderLineId);
  const decision = body.decision === 'paid' || body.decision === 'debt' ? body.decision : null;
  if (!Number.isInteger(lineId) || lineId < 1) {
    throw new FinanceError('LINE_REQUIRED', 'Satınalma satırı zorunludur.', 400);
  }
  if (!decision) {
    throw new FinanceError('DECISION_REQUIRED', 'Ödeme durumu ödeme yapıldı veya nakit borç olmalıdır.', 400);
  }
  const accountId = decision === 'paid' ? Number(body.accountId) : null;
  if (decision === 'paid' && (!Number.isInteger(accountId) || accountId < 1)) {
    throw new FinanceError('ACCOUNT_REQUIRED', 'Ödeme yapılan satırda kasa veya kart seçilir.', 400);
  }

  try {
    return await payableTx(async (conn) => {
      const [lines] = await conn.query(
        `SELECT l.id, l.line_no, l.line_status, l.quantity, l.received_qty, l.unit_price_transaction,
                l.transaction_currency, l.fx_rate_to_local, l.product_id, l.item_description,
                COALESCE(l.supplier_id, o.supplier_id) AS supplier_id,
                o.status AS order_status, o.order_no
         FROM purchase_order_lines l
         INNER JOIN purchase_orders o ON o.id = l.order_id
         WHERE l.id = ?
         FOR UPDATE`,
        [lineId]
      );
      const line = lines[0];
      if (!line) throw new FinanceError('LINE_NOT_FOUND', 'Satınalma satırı bulunamadı.', 404);
      if (!['finance_notified', 'completed'].includes(line.order_status)) {
        throw new FinanceError('ORDER_NOT_COMPLETE', 'Ödeme, tamamlanan fişin satırına yazılır.', 409);
      }
      if (line.line_status !== 'active') {
        throw new FinanceError('LINE_NOT_ACTIVE', 'İptal edilmiş satıra ödeme yazılmaz.', 409);
      }
      if (!line.supplier_id) throw new FinanceError('SUPPLIER_REQUIRED', 'Satırda tedarikçi seçili olmalıdır.', 409);
      if (!line.transaction_currency) throw new FinanceError('CURRENCY_REQUIRED', 'Satırda para birimi olmalıdır.', 409);

      const [products] = await conn.query(
        `SELECT p.display_name, b.brand_name
         FROM stock_products p
         LEFT JOIN stock_brands b ON b.id = p.brand_id
         WHERE p.id = ?`,
        [line.product_id]
      );
      const product = products[0] || {};
      const [parties] = await conn.query(
        `SELECT fp.*
         FROM purchase_suppliers s
         INNER JOIN finance_party_supplier_links psl ON psl.purchase_supplier_id = s.id
         INNER JOIN finance_parties fp ON fp.id = psl.party_id
         WHERE s.id = ?
         FOR UPDATE`,
        [line.supplier_id]
      );
      const party = parties[0];
      if (!party) {
        throw new FinanceError(
          'SUPPLIER_UNLINKED',
          'Tedarikçi finans carisine bağlı değil. Ödeme ve borç yazılmadı.',
          409
        );
      }
      assertNewDebtAllowed(party);

      const externalNo = `POL-${lineId}`;
      const [existing] = await conn.query(
        `SELECT id FROM finance_supplier_bills
         WHERE party_id = ? AND external_doc_type = 'other' AND external_doc_no_normalized = ?
           AND status IN ('draft', 'posted')
         LIMIT 1
         FOR UPDATE`,
        [party.id, externalNo]
      );
      if (existing.length) {
        throw new FinanceError('LINE_SETTLED', 'Bu satırın ödemesi veya borcu zaten yazılmış.', 409);
      }

      const amount = multiplyMoney(line.quantity, line.unit_price_transaction);
      const day = todayIso();
      const lockedThrough = await lockPolicy(conn);
      assertPostingOpen(lockedThrough, day);
      await assertFiscalOpen([day], { conn, entity: 'supplier_bill_from_line', entityRef: line.id });
      let dueDate = party.default_term_days != null ? addDays(day, party.default_term_days) : day;
      const description = [line.order_no, product.display_name || line.item_description, product.brand_name]
        .filter(Boolean).join(' · ').slice(0, 500);

      let account = null;
      let payAmount = amount;
      let payCurrency = line.transaction_currency;
      let payRate = null;
      if (decision === 'paid') {
        const [accounts] = await conn.query('SELECT * FROM finance_accounts WHERE id = ? FOR UPDATE', [accountId]);
        account = accounts[0];
        if (!account) throw new FinanceError('ACCOUNT_NOT_FOUND', 'Hesap bulunamadı.', 404);
        assertActive(account);
        if (!['cash', 'bank', 'prepaid_card'].includes(account.account_type)) {
          throw new FinanceError('ACCOUNT_TYPE', 'Ödeme kasa, banka veya yüklemeli karttan yapılır.', 422);
        }
        const accountCurrency = String(account.currency_code || '').toUpperCase();
        const lineCurrency = String(line.transaction_currency || '').toUpperCase();
        if (accountCurrency !== lineCurrency) {
          const [localRows] = await conn.query(
            `SELECT setting_value FROM system_settings WHERE setting_key = 'local_currency_code' LIMIT 1`
          );
          const localCurrency = String(localRows[0]?.setting_value || '').trim().toUpperCase();
          const localSettlement = accountCurrency === localCurrency
            && lineCurrency !== localCurrency
            && (account.account_type === 'bank'
              || (account.account_type === 'cash' && account.classification === 'official'));
          if (!localSettlement) {
            throw new FinanceError(
              'CURRENCY_MISMATCH',
              'Hesabın para birimi satırın para birimi ile aynı olmalıdır. Kur uydurulmadı.',
              409
            );
          }
          const fxText = fxForMoney(line.fx_rate_to_local);
          let fxMinor;
          try {
            fxMinor = parseExact(fxText);
          } catch (err) {
            if (err instanceof AmountError) {
              throw new FinanceError('FX_REQUIRED', 'Yerel karşılık için fişte kur yazılmalıdır.', 409);
            }
            throw err;
          }
          if (fxMinor <= 0n) {
            throw new FinanceError('FX_REQUIRED', 'Yerel karşılık için fişte kur yazılmalıdır.', 409);
          }
          payAmount = multiplyMoney(toDb(amount), fxText);
          payCurrency = accountCurrency;
          payRate = plainDecimal(toDb(fxMinor));
        }
      }

      const documentNo = await nextNumber(conn, 'supplier_bill', 'APB', 6);
      const [inserted] = await conn.query(
        `INSERT INTO finance_supplier_bills
          (document_no, party_id, party_code_snapshot, party_name_snapshot, external_doc_type, external_doc_no, external_doc_no_normalized,
           document_date, posting_date, due_date, currency_code, amount, description, status, created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?)`,
        [
          documentNo,
          party.id,
          party.party_code,
          party.name,
          'other',
          externalNo,
          externalNo,
          day,
          day,
          dueDate,
          line.transaction_currency,
          toDb(amount),
          description,
          userId || null
        ]
      );
      const billId = Number(inserted.insertId);
      await conn.query(
        `INSERT INTO finance_supplier_bill_lines (bill_id, line_no, description, quantity, amount)
         VALUES (?,?,?,?,?)`,
        [billId, 1, description.slice(0, 255), toDb(parseExact(line.quantity)), toDb(amount)]
      );
      try {
        await conn.query(
          `UPDATE finance_supplier_bills
           SET status = 'posted', posted_by = ?, posted_at = UTC_TIMESTAMP()
           WHERE id = ? AND status = 'draft'`,
          [userId || null, billId]
        );
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
          throw new FinanceError('LINE_SETTLED', 'Bu satırın ödemesi veya borcu zaten yazılmış.', 409);
        }
        throw err;
      }
      await writeAudit(conn, {
        userId,
        action: 'finance.bill.post',
        entityType: 'finance_supplier_bill',
        entityId: billId,
        summary: `${documentNo} satınalma ${line.order_no} ${toDb(amount)} ${line.transaction_currency}`
      });

      let payment = null;
      if (decision === 'paid') {
        const docType = account.account_type === 'prepaid_card' ? 'card_spend' : 'cash_out';
        const reason = payRate
          ? `Satınalma ${line.order_no} satır ${line.line_no} · ${line.unit_price_transaction} ${line.transaction_currency} × ${payRate}`
          : `Satınalma ${line.order_no} satır ${line.line_no}`;
        const posted = await postDocumentWithin(conn, userId, {
          docType,
          amount: payAmount,
          dates: { documentDate: day, occurredOn: day, postingDate: day },
          reason,
          accountIds: [accountId],
          currency: payCurrency,
          fromAccountId: accountId,
          legs: [{ accountId, direction: 'out', amount: payAmount, currency: payCurrency }]
        });
        await createApEvent(conn, {
          eventType: 'settlement',
          partyId: party.id,
          currency: line.transaction_currency,
          amount,
          paymentDocumentId: posted.document.id,
          reason,
          userId,
          allocations: [{ billId, amount }]
        });
        payment = {
          documentNo: posted.document.documentNo,
          accountName: account.name
        };
      }

      return {
        orderLineId: lineId,
        decision,
        billNo: documentNo,
        amount: toDb(amount),
        currencyCode: line.transaction_currency,
        accountName: payment ? payment.accountName : null,
        paymentNo: payment ? payment.paymentNo || payment.documentNo : null
      };
    });
  } catch (err) {
    if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) {
      throw new FinanceError('FINANCE_SCHEMA_PENDING', 'Borç kayıtları henüz hazır değil.', 503);
    }
    throw err;
  }
}

async function payablesMeta() {
  const countries = await query('SELECT code, name FROM countries WHERE is_active = 1 ORDER BY name');
  const currencies = await query('SELECT code, name FROM currencies WHERE is_active = 1 ORDER BY code');
  const flow = await query(
    `SELECT f.id, COUNT(s.id) AS steps
     FROM approval_flows f
     LEFT JOIN approval_flow_steps s ON s.flow_id = f.id
     WHERE f.flow_key = 'finance.payment'
     GROUP BY f.id`
  );
  return {
    countries,
    currencies,
    externalTypes: [...EXTERNAL_TYPES],
    externalIdentityRule: 'Cari, haricî belge türü ve normalize edilmiş numara. Yıl ayrı tekillik alanı değildir.',
    approvalConfigured: Boolean(flow.length && Number(flow[0].steps) > 0),
    paymentMeaning: 'Gerçekleşmiş ödeme sistem kaydıdır. Bankaya talimat göndermez.'
  };
}

module.exports = {
  createParty,
  updateParty,
  deleteParty,
  listParties,
  getParty,
  linkSupplier,
  listUnlinkedSuppliers,
  createBill,
  postBill,
  reverseBill,
  getBill,
  listBills,
  matchDeliveries,
  releaseMatch,
  saveBillFile,
  readBillFile,
  createPaymentRequest,
  updatePaymentRequest,
  submitPaymentRequest,
  approvePaymentRequest,
  rejectPaymentRequest,
  cancelPaymentRequest,
  getPaymentRequest,
  listPaymentRequests,
  listIncomingPayments,
  settlePurchaseLine,
  recordPayment,
  linkHistorical,
  correctAllocation,
  onPaymentReversed,
  assertCardSpendRefundAllowed,
  getEvent,
  statement,
  openItems,
  payablesMeta
};
