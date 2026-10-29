'use strict';

/**
 * Proje bazlı müşteri alacağı.
 * Sözleşme bedeli ve project_receipts burada artırılmaz.
 * Tahsilat finance_documents cash_in ve finance_movements üzerinden yazılır.
 * Genel para girişi, transfer ve kart yüklemesi alacağı azaltmaz.
 */

const { query } = require('../config/db');
const fin = require('./financeService');
const { postedFinals, closedByLine, loadContractBases } = require('./contractBase');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');
const { assertProjectsOpen } = require('./projectEntryGuard');
const { resolveHrReportingRate } = require('./hrFxService');
const { lockAmounts, ProjectFxError } = require('./projectFx');
const { resolveMoneySettings } = require('./moneyService');

const { FinanceError, FinanceReplay, internals } = fin;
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
  lockPolicy,
  toDb,
  parseExact
} = internals;

const SCHEMA_MESSAGE = 'Müşteri alacağı kurulum adımı eksik. Komut: npm run db:migrate. Bu istek migration başlatmaz.';
let schemaReady = false;

function add(left, right) {
  return left + right;
}

async function assertReceivableSchema() {
  if (schemaReady) return;
  const rows = await query(
    `SELECT
       (SELECT COUNT(*) FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_customer_receivables') AS receivables,
       (SELECT COUNT(*) FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_collection_events') AS events`
  );
  if (!Number(rows[0].receivables) || !Number(rows[0].events)) {
    throw new FinanceError('FINANCE_SCHEMA_PENDING', SCHEMA_MESSAGE, 503);
  }
  schemaReady = true;
}

async function tx(work) {
  try {
    return await financeTransaction(work);
  } catch (err) {
    if (err instanceof FinanceReplay) return replayOf(err);
    throw err;
  }
}

async function replayOf(err) {
  const event = err.resultId ? await getEvent(err.resultId) : null;
  const document = err.documentId ? await fin.getDocument(err.documentId) : null;
  return { replay: true, event, document, balances: [] };
}

function allocationLines(raw) {
  const lines = Array.isArray(raw) ? raw : [];
  if (!lines.length) throw new FinanceError('ALLOCATION_REQUIRED', 'Tahsilat en az bir alacağa bağlanmalıdır.');
  const seen = new Set();
  return lines.map((line) => {
    const receivableId = Number(line.receivableId);
    if (!Number.isInteger(receivableId) || receivableId < 1) {
      throw new FinanceError('RECEIVABLE_REQUIRED', 'Alacak listeden seçilmelidir.');
    }
    if (seen.has(receivableId)) {
      throw new FinanceError('ALLOCATION_DUP', 'Aynı tahsilatta bir alacak bir kez bağlanır.');
    }
    seen.add(receivableId);
    return { receivableId, amount: requireAmount(line.amount) };
  });
}

async function lockReceivables(conn, ids) {
  const unique = [...new Set(ids.map(Number))].sort((a, b) => a - b);
  const [rows] = await conn.query(
    `SELECT r.*, p.project_code, p.project_name, p.customer_party_id, p.customer_name,
            party.party_code, party.name AS party_name, party.is_customer, party.is_active
     FROM finance_customer_receivables r
     INNER JOIN projects p ON p.id = r.project_id
     INNER JOIN finance_parties party ON party.id = r.party_id
     WHERE r.id IN (${unique.map(() => '?').join(',')})
     ORDER BY r.id
     FOR UPDATE`,
    unique
  );
  if (rows.length !== unique.length) {
    throw new FinanceError('RECEIVABLE_NOT_FOUND', 'Alacak belgesi bulunamadı.', 404);
  }
  return rows;
}

async function netCollected(conn, receivableId) {
  const [rows] = await conn.query(
    `SELECT a.amount
     FROM finance_collection_allocations a
     INNER JOIN finance_collection_events e ON e.id = a.event_id
     WHERE a.receivable_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type IN ('collection', 'historical_link')
     FOR UPDATE`,
    [receivableId]
  );
  return rows.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
}

async function loadProject(conn, projectId) {
  const [rows] = await conn.query(
    `SELECT p.*, party.party_code, party.name AS party_name, party.is_customer, party.is_active AS party_active
     FROM projects p
     LEFT JOIN finance_parties party ON party.id = p.customer_party_id
     WHERE p.id = ?
     FOR UPDATE`,
    [projectId]
  );
  if (!rows.length) throw new FinanceError('PROJECT_NOT_FOUND', 'Proje bulunamadı.', 404);
  return rows[0];
}

function assertLinkedCustomer(project) {
  if (!project.customer_party_id) {
    throw new FinanceError(
      'CUSTOMER_UNLINKED',
      'Projenin ortak müşterisi yok. Serbest müşteri adıyla alacak kesinleşmez. Önce gerekçeli müşteri eşleştirmesi yapılmalıdır.',
      409
    );
  }
  if (!project.is_customer) {
    throw new FinanceError('PARTY_NOT_CUSTOMER', 'Seçilen firmada müşteri rolü yok. Alacak açılmadı.', 409);
  }
}

async function assertContractLine(conn, projectId, lineId, currencyCode) {
  if (lineId == null || lineId === '') {
    throw new FinanceError('SOURCE_LINE', 'Kesin alacak bir sözleşme kalemine bağlanır.', 409);
  }
  const id = Number(lineId);
  if (!Number.isInteger(id) || id < 1) {
    throw new FinanceError('SOURCE_LINE', 'Kaynak sözleşme kalemi listeden seçilmelidir.');
  }
  const [rows] = await conn.query(
    `SELECT l.id, l.currency_code, c.project_id
     FROM project_contract_lines l
     INNER JOIN project_contracts c ON c.id = l.contract_id
     WHERE l.id = ?
     FOR UPDATE`,
    [id]
  );
  if (!rows.length || Number(rows[0].project_id) !== Number(projectId)) {
    throw new FinanceError('SOURCE_LINE', 'Kaynak kalem bu projeye ait değil. Sözleşme tutarı alacağa kopyalanmadı.', 409);
  }
  if (currencyCode && rows[0].currency_code !== currencyCode) {
    throw new FinanceError('CURRENCY_MISMATCH', 'Kesin alacak, sözleşme kaleminin para biriminde olmalıdır.', 409);
  }
  return id;
}

async function assertSingleFinal(conn, lineId, exceptId) {
  const [rows] = await conn.query(
    `SELECT id FROM finance_customer_receivables
     WHERE source_contract_line_id = ?
       AND id <> ?
       AND status = 'posted'
       AND receivable_role = 'debt'
       AND reversed_by_receivable_id IS NULL
     LIMIT 1
     FOR UPDATE`,
    [lineId, exceptId || 0]
  );
  if (rows.length) {
    throw new FinanceError(
      'RECEIVABLE_EXISTS',
      'Bu sözleşme kaleminin kesinleşmiş alacağı var. İkinci belge kesinleşmedi.',
      409
    );
  }
}

function mapReceivable(row, collected) {
  const amount = parseExact(row.amount);
  const rawOpen = row.status === 'posted' && row.receivable_role === 'debt' ? amount - collected : 0n;
  const open = rawOpen > 0n ? rawOpen : 0n;
  return {
    id: Number(row.id),
    documentNo: row.document_no,
    projectId: Number(row.project_id),
    projectCode: row.project_code,
    projectName: row.project_name,
    partyId: Number(row.party_id),
    partyCode: row.party_code_snapshot || row.party_code,
    partyName: row.party_name_snapshot || row.party_name,
    historicalCustomerName: row.customer_name || null,
    currencyCode: row.currency_code,
    amount: toDb(amount),
    collected: toDb(collected),
    open: toDb(open),
    overpayment: toDb(rawOpen < 0n ? -rawOpen : 0n),
    documentDate: asDate(row.document_date),
    postingDate: asDate(row.posting_date),
    dueDate: row.due_date ? asDate(row.due_date) : null,
    description: row.description || '',
    status: row.status,
    receivableRole: row.receivable_role,
    sourceContractLineId: row.source_contract_line_id ? Number(row.source_contract_line_id) : null
  };
}

async function getReceivableConn(conn, id) {
  const [rows] = await conn.query(
    `SELECT r.*, p.project_code, p.project_name, p.customer_name, party.party_code, party.name AS party_name
     FROM finance_customer_receivables r
     INNER JOIN projects p ON p.id = r.project_id
     INNER JOIN finance_parties party ON party.id = r.party_id
     WHERE r.id = ?`,
    [id]
  );
  if (!rows.length) return null;
  const collected = await netCollected(conn, rows[0].id);
  return mapReceivable(rows[0], collected);
}

async function createReceivable(userId, body) {
  await assertReceivableSchema();
  const projectId = Number(body.projectId);
  const amount = requireAmount(body.amount);
  const currencyCode = cleanText(body.currencyCode, 3);
  const documentDate = asDate(body.documentDate);
  const postingDate = asDate(body.postingDate);
  if (!documentDate || !postingDate) {
    throw new FinanceError('DATE_REQUIRED', 'Belge tarihi ve kayıt tarihi zorunludur.');
  }
  if (!currencyCode) throw new FinanceError('CURRENCY_REQUIRED', 'Para birimi zorunludur.');
  const description = cleanText(body.description, 500);
  const dueDate = body.dueDate ? asDate(body.dueDate) : null;
  if (body.dueDate && !dueDate) throw new FinanceError('DUE_DATE', 'Vade tarihi geçersiz.');
  await assertProjectsOpen([projectId], (message) => new FinanceError('PROJECT_ARCHIVED', message, 409));
  return tx(async (conn) => {
    const project = await loadProject(conn, projectId);
    assertLinkedCustomer(project);
    if (!project.party_active) {
      throw new FinanceError(
        'PARTY_INACTIVE',
        'Pasif müşteriye yeni alacak açılamaz. Geçmiş alacağın tahsilatı devam edebilir.',
        409
      );
    }
    if (body.partyId != null && body.partyId !== '' && Number(body.partyId) !== Number(project.customer_party_id)) {
      throw new FinanceError('PARTY_MISMATCH', 'Alacak projenin ortak müşterisinden başka firmaya yazılamaz.', 409);
    }
    const [currency] = await conn.query(
      'SELECT code FROM currencies WHERE code = ? AND is_active = 1',
      [currencyCode.toUpperCase()]
    );
    if (!currency.length) throw new FinanceError('CURRENCY_NOT_FOUND', 'Para birimi bulunamadı.', 404);
    const lineId = await assertContractLine(conn, projectId, body.sourceContractLineId, currency[0].code);
    const documentNo = await nextNumber(conn, 'customer_receivable', 'ALR', 6);
    const [inserted] = await conn.query(
      `INSERT INTO finance_customer_receivables
        (document_no, project_id, party_id, source_contract_line_id, party_code_snapshot, party_name_snapshot,
         document_date, posting_date, due_date, currency_code, amount, description, status, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'draft',?)`,
      [
        documentNo,
        projectId,
        project.customer_party_id,
        lineId,
        project.party_code,
        project.party_name,
        documentDate,
        postingDate,
        dueDate,
        currency[0].code,
        toDb(amount),
        description,
        userId || null
      ]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.receivable.draft',
      entityType: 'finance_customer_receivable',
      entityId: Number(inserted.insertId),
      summary: `${documentNo} taslak ${toDb(amount)} ${currency[0].code}`
    });
    return getReceivableConn(conn, inserted.insertId);
  });
}

async function postReceivable(userId, receivableId) {
  await assertReceivableSchema();
  return tx(async (conn) => {
    const [rows] = await conn.query(
      'SELECT * FROM finance_customer_receivables WHERE id = ? FOR UPDATE',
      [receivableId]
    );
    const row = rows[0];
    if (!row) throw new FinanceError('RECEIVABLE_NOT_FOUND', 'Alacak belgesi bulunamadı.', 404);
    if (row.status !== 'draft') throw new FinanceError('RECEIVABLE_NOT_DRAFT', 'Yalnız taslak kesinleşir.', 409);
    const project = await loadProject(conn, row.project_id);
    assertLinkedCustomer(project);
    if (Number(project.customer_party_id) !== Number(row.party_id)) {
      throw new FinanceError(
        'CUSTOMER_UNLINKED',
        'Proje müşterisi alacak taslağındaki firmadan farklı. Belge kesinleşmedi ve eski kayıtlar taşınmadı.',
        409
      );
    }
    if (!project.party_active) {
      throw new FinanceError('PARTY_INACTIVE', 'Pasif müşteriye yeni alacak kesinleşmez.', 409);
    }
    await assertContractLine(conn, row.project_id, row.source_contract_line_id, row.currency_code);
    await assertSingleFinal(conn, row.source_contract_line_id, row.id);
    const lockedThrough = await lockPolicy(conn);
    assertPostingOpen(lockedThrough, asDate(row.posting_date));
    await assertFiscalOpen([asDate(row.posting_date)], { conn, entity: 'customer_receivable_post', entityRef: row.id });
    const before = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    await conn.query(
      `UPDATE finance_customer_receivables
       SET status = 'posted', posted_by = ?, posted_at = UTC_TIMESTAMP()
       WHERE id = ? AND status = 'draft'`,
      [userId || null, row.id]
    );
    const after = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    if (Number(before[0][0].c) !== Number(after[0][0].c)) {
      throw new FinanceError('INTERNAL', 'Alacak kesinleştirme kasa hareketi oluşturmamalıdır.', 500);
    }
    await writeAudit(conn, {
      userId,
      action: 'finance.receivable.post',
      entityType: 'finance_customer_receivable',
      entityId: Number(row.id),
      summary: `${row.document_no} kesinleşti ${row.amount} ${row.currency_code}`
    });
    return getReceivableConn(conn, row.id);
  });
}

async function voidReceivable(userId, receivableId, body) {
  await assertReceivableSchema();
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('VOID_REASON', 'Taslak iptali gerekçe ister.');
  return tx(async (conn) => {
    const [rows] = await conn.query(
      'SELECT * FROM finance_customer_receivables WHERE id = ? FOR UPDATE',
      [receivableId]
    );
    const row = rows[0];
    if (!row) throw new FinanceError('RECEIVABLE_NOT_FOUND', 'Alacak belgesi bulunamadı.', 404);
    if (row.status !== 'draft') {
      throw new FinanceError('RECEIVABLE_NOT_DRAFT', 'Kesinleşmiş alacak silinmez. Düzeltme ters kayıtla yapılır.', 409);
    }
    await conn.query(
      `UPDATE finance_customer_receivables SET status = 'void', description = ? WHERE id = ?`,
      [reason, row.id]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.receivable.void',
      entityType: 'finance_customer_receivable',
      entityId: Number(row.id),
      summary: `${row.document_no} taslak iptal`
    });
    return getReceivableConn(conn, row.id);
  });
}

async function reverseReceivable(userId, receivableId, body) {
  await assertReceivableSchema();
  const reason = cleanText(body.reason, 500);
  const postingDate = asDate(body.postingDate);
  if (!reason) throw new FinanceError('REVERSAL_REASON_REQUIRED', 'Ters kayıt gerekçesi zorunludur.');
  if (!postingDate) throw new FinanceError('DATE_REQUIRED', 'Kayıt tarihi zorunludur.');
  return tx(async (conn) => {
    const receivable = (await lockReceivables(conn, [receivableId]))[0];
    if (receivable.status !== 'posted' || receivable.receivable_role !== 'debt') {
      throw new FinanceError('RECEIVABLE_NOT_POSTED', 'Yalnız kesinleşmiş alacak terslenir.', 409);
    }
    const collected = await netCollected(conn, receivable.id);
    if (collected > 0n) {
      throw new FinanceError(
        'COLLECTIONS_ATTACHED',
        'Tahsilat tahsisi varken alacak terslenemez. Önce tahsisi düzeltin veya tahsilatı tersleyin.',
        409
      );
    }
    const lockedThrough = await lockPolicy(conn);
    assertPostingOpen(lockedThrough, postingDate);
    await assertFiscalOpen([postingDate, asDate(receivable.posting_date)], { conn, entity: 'customer_receivable_reversal', entityRef: receivable.id });
    const documentNo = await nextNumber(conn, 'customer_receivable', 'ALR', 6);
    const [inserted] = await conn.query(
      `INSERT INTO finance_customer_receivables
        (document_no, project_id, party_id, party_code_snapshot, party_name_snapshot,
         document_date, posting_date, due_date, currency_code, amount, description,
         status, receivable_role, reversal_of_receivable_id, posted_by, posted_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,'posted','reversal',?,?,UTC_TIMESTAMP(),?)`,
      [
        documentNo,
        receivable.project_id,
        receivable.party_id,
        receivable.party_code_snapshot,
        receivable.party_name_snapshot,
        asDate(receivable.document_date),
        postingDate,
        receivable.due_date ? asDate(receivable.due_date) : null,
        receivable.currency_code,
        receivable.amount,
        reason,
        receivable.id,
        userId || null,
        userId || null
      ]
    );
    await conn.query(
      `UPDATE finance_customer_receivables
       SET status = 'reversed', reversed_by_receivable_id = ?
       WHERE id = ?`,
      [inserted.insertId, receivable.id]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.receivable.reverse',
      entityType: 'finance_customer_receivable',
      entityId: Number(receivable.id),
      summary: `${receivable.document_no} terslendi → ${documentNo}`
    });
    return getReceivableConn(conn, receivable.id);
  });
}

async function createCollectionEvent(conn, spec) {
  const eventNo = await nextNumber(conn, 'collection_event', 'COL', 6);
  const [inserted] = await conn.query(
    `INSERT INTO finance_collection_events
      (event_no, event_type, party_id, currency_code, amount, payment_document_id, source_event_id, reason, created_by)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [
      eventNo,
      spec.eventType,
      spec.partyId,
      spec.currency,
      toDb(spec.amount),
      spec.paymentDocumentId || null,
      spec.sourceEventId || null,
      spec.reason || null,
      spec.userId || null
    ]
  );
  const eventId = Number(inserted.insertId);
  for (const line of spec.allocations || []) {
    await conn.query(
      `INSERT INTO finance_collection_allocations
        (event_id, receivable_id, project_id, amount, reverses_allocation_id)
       VALUES (?,?,?,?,?)`,
      [eventId, line.receivableId, line.projectId, toDb(line.amount), line.reversesAllocationId || null]
    );
  }
  await writeAudit(conn, {
    userId: spec.userId,
    action: `finance.collection.${spec.eventType}`,
    entityType: 'finance_collection_event',
    entityId: eventId,
    summary: `${eventNo} ${spec.eventType} ${toDb(spec.amount)} ${spec.currency}`
  });
  return { id: eventId, eventNo };
}

function assertSameScope(receivables, allocations) {
  const byId = new Map(receivables.map((row) => [Number(row.id), row]));
  const first = byId.get(allocations[0].receivableId);
  for (const line of allocations) {
    const row = byId.get(line.receivableId);
    if (row.status !== 'posted' || row.receivable_role !== 'debt') {
      throw new FinanceError('RECEIVABLE_NOT_OPEN', 'Kapanmış veya taslak alacağa tahsilat yazılmaz.', 409);
    }
    if (Number(row.party_id) !== Number(first.party_id) || row.currency_code !== first.currency_code) {
      throw new FinanceError(
        'COLLECTION_SCOPE',
        'Bir tahsilat yalnız aynı müşteri ve para birimindeki alacaklara dağıtılır.',
        409
      );
    }
    if (!row.is_customer) {
      throw new FinanceError('PARTY_NOT_CUSTOMER', 'Alacak müşteri rolü olmayan firmaya kapatılamaz.', 409);
    }
  }
  return first;
}

async function lineReceiptCollected(conn, lineId, currency) {
  await conn.query(
    'SELECT id FROM project_receipt_allocations WHERE contract_line_id = ? FOR UPDATE',
    [lineId]
  );
  const [rows] = await conn.query(
    `SELECT COALESCE(SUM(closed_amount), 0) AS amount
     FROM project_receipt_allocations
     WHERE contract_line_id = ? AND closed_currency_code = ?`,
    [lineId, currency]
  );
  return parseExact(rows[0].amount);
}

async function assertOpen(conn, receivables, allocations) {
  for (const line of allocations) {
    const row = receivables.find((item) => Number(item.id) === line.receivableId);
    const collected = row.source_contract_line_id
      ? await lineReceiptCollected(conn, row.source_contract_line_id, row.currency_code)
      : await netCollected(conn, row.id);
    const raw = parseExact(row.amount) - collected;
    const open = raw > 0n ? raw : 0n;
    if (line.amount > open) {
      throw new FinanceError(
        'ALLOCATION_EXCEEDS',
        'Tahsilat alacak kalanını aşıyor. Fazla tutar kapatılmadı ve avans yazılmadı.',
        409
      );
    }
  }
}

async function writeCollectionReceipts(conn, spec) {
  const fx = await resolveHrReportingRate();
  if (!fx || fx.error || fx.rate == null) {
    throw new FinanceError('FX_REQUIRED', (fx && fx.message) || 'Güncel kur yok. Kur olmadan tahsilat yazılmaz.', 409);
  }
  const moneySettings = await resolveMoneySettings();
  const receipts = require('./projectReceiptService');
  for (const allocation of spec.allocations) {
    const receivable = spec.receivables.find((row) => Number(row.id) === allocation.receivableId);
    if (!receivable || !receivable.source_contract_line_id) {
      throw new FinanceError('SOURCE_LINE', 'Kesin alacak bir sözleşme kalemine bağlanır. Tahsilat yazılmadı.', 409);
    }
    const [lines] = await conn.query(
      `SELECT l.*, c.id AS contract_id, c.project_id
       FROM project_contract_lines l
       INNER JOIN project_contracts c ON c.id = l.contract_id
       WHERE l.id = ?`,
      [receivable.source_contract_line_id]
    );
    const line = lines[0];
    if (!line || Number(line.project_id) !== Number(receivable.project_id)) {
      throw new FinanceError('SOURCE_LINE', 'Sözleşme kalemi bu projeye ait değil. Tahsilat yazılmadı.', 409);
    }
    const pair = line.fx_pair_base ? {
      base: line.fx_pair_base,
      quote: line.fx_pair_quote,
      rate: Number(line.fx_pair_rate)
    } : null;
    let spot;
    try {
      spot = lockAmounts({
        amount: toDb(allocation.amount),
        currency: spec.account.currency_code,
        localCurrency: moneySettings.localCurrencyCode,
        reportingCurrency: moneySettings.reportingCurrencyCode,
        fxLocalPerReporting: fx.rate,
        pair
      });
    } catch (err) {
      if (err instanceof ProjectFxError) throw new FinanceError(err.code, err.message, 400);
      throw err;
    }
    let receiptId;
    try {
      receiptId = await receipts.insertCollectionReceipt(conn, {
        projectId: line.project_id,
        contractId: line.contract_id,
        lineId: line.id,
        receivedOn: spec.occurredOn,
        paymentMethod: spec.account.account_type === 'bank' ? 'bank' : 'cash',
        note: spec.reason,
        spot,
        linePair: pair,
        userId: spec.userId,
        moneySettings
      });
    } catch (err) {
      if (err && err.status) throw new FinanceError(err.code, err.message, err.status);
      throw err;
    }
    await conn.query(
      `INSERT INTO activity_logs
        (user_id, action, entity_type, entity_id, module_key, summary, metadata)
       VALUES (?, 'PROJECT_COLLECTION_POST', 'project_receipt', ?, 'finance', ?, ?)`,
      [
        spec.userId || null,
        receiptId,
        `${receivable.project_code || ''} tahsilatı`,
        JSON.stringify({ financeDocumentId: spec.documentId })
      ]
    );
  }
}

async function collect(userId, body) {
  await assertReceivableSchema();
  const key = requireKey(body.idempotencyKey);
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const accountId = Number(body.accountId);
  const reason = cleanText(body.reason, 500);
  const allocations = allocationLines(body.allocations);
  if (!reason) throw new FinanceError('COLLECTION_REASON', 'Tahsilat açıklaması zorunludur.');
  const allocated = allocations.reduce((total, line) => add(total, line.amount), 0n);
  if (allocated !== amount) {
    throw new FinanceError(
      'ALLOCATION_MISMATCH',
      'Tahsis toplamı tahsilat tutarına eşit olmalıdır. Artan tutar avans olarak yazılmaz.',
      409
    );
  }
  const hash = canonicalHash({
    kind: 'customer_collection',
    accountId,
    amount: toDb(amount),
    allocations: allocations.map((line) => ({ receivableId: line.receivableId, amount: toDb(line.amount) })),
    ...dates,
    reason
  });
  return tx(async (conn) => {
    await claimIdempotency(conn, key, hash, userId);
    await lockPolicy(conn);
    await lockAccounts(conn, [accountId]);
    const [accounts] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [accountId]);
    const account = accounts[0];
    if (!account) throw new FinanceError('ACCOUNT_NOT_FOUND', 'Hesap bulunamadı.', 404);
    assertActive(account);
    if (account.account_type === 'prepaid_card') {
      throw new FinanceError(
        'ACCOUNT_TYPE',
        'Bakiye yüklenen banka kartı müşteri tahsilat hesabı değildir. Kart yalnız bankasından yüklenir.',
        422
      );
    }
    if (!['cash', 'bank'].includes(account.account_type)) {
      throw new FinanceError('ACCOUNT_TYPE', 'Tahsilat yalnız kasa veya banka hesabına girer.', 422);
    }
    const receivables = await lockReceivables(conn, allocations.map((line) => line.receivableId));
    const first = assertSameScope(receivables, allocations);
    if (account.currency_code !== first.currency_code) {
      throw new FinanceError('CURRENCY_MISMATCH', 'Tahsilat hesabının para birimi alacakla aynı olmalıdır.', 409);
    }
    if (body.partyId != null && body.partyId !== '' && Number(body.partyId) !== Number(first.party_id)) {
      throw new FinanceError('PARTY_MISMATCH', 'Tahsilat bu müşteriye ait değil.', 409);
    }
    if (body.projectId != null && body.projectId !== '') {
      const foreign = receivables.some((row) => Number(row.project_id) !== Number(body.projectId));
      if (foreign) {
        throw new FinanceError('PROJECT_MISMATCH', 'Seçilen alacak bu projeye ait değil.', 409);
      }
    }
    await assertOpen(conn, receivables, allocations);
    const posted = await postDocumentWithin(conn, userId, {
      docType: 'cash_in',
      amount,
      dates,
      reason,
      accountIds: [accountId],
      currency: account.currency_code,
      toAccountId: accountId,
      legs: [{ accountId, direction: 'in', amount, currency: account.currency_code }]
    });
    await writeCollectionReceipts(conn, {
      documentId: posted.document.id,
      userId,
      occurredOn: dates.occurredOn,
      account,
      reason,
      receivables,
      allocations
    });
    const event = await createCollectionEvent(conn, {
      eventType: 'collection',
      partyId: first.party_id,
      currency: first.currency_code,
      amount,
      paymentDocumentId: posted.document.id,
      reason,
      userId,
      allocations: allocations.map((line) => ({
        receivableId: line.receivableId,
        projectId: Number(receivables.find((row) => Number(row.id) === line.receivableId).project_id),
        amount: line.amount
      }))
    });
    await completeIdempotency(conn, key, {
      documentId: posted.document.id,
      resultKind: 'collection_event',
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
  if (!document || document.doc_type !== 'cash_in' || document.reversed_by_id) {
    throw new FinanceError(
      'HISTORICAL_SOURCE',
      'Geçmiş bağlama yalnız terslenmemiş kasa veya banka girişine yapılır. Transfer, kart yükleme ve genel giriş kendiliğinden tahsilat sayılmaz.',
      409
    );
  }
  const [used] = await conn.query(
    `SELECT a.amount, e.party_id
     FROM finance_collection_allocations a
     INNER JOIN finance_collection_events e ON e.id = a.event_id
     WHERE e.payment_document_id = ? AND a.reversed_by_allocation_id IS NULL
       AND e.event_type IN ('collection', 'historical_link')
     FOR UPDATE`,
    [documentId]
  );
  const allocated = used.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
  return {
    document,
    parties: [...new Set(used.map((row) => Number(row.party_id)))],
    remaining: parseExact(document.amount) - allocated
  };
}

async function linkHistorical(userId, body) {
  await assertReceivableSchema();
  const key = requireKey(body.idempotencyKey);
  const documentId = Number(body.documentId);
  const reason = cleanText(body.reason, 500);
  const allocations = allocationLines(body.allocations);
  if (!reason) throw new FinanceError('LINK_REASON', 'Mevcut para girişini alacağa bağlamak gerekçe ister.');
  const amount = allocations.reduce((total, line) => add(total, line.amount), 0n);
  const hash = canonicalHash({
    kind: 'collection_historical_link',
    documentId,
    amount: toDb(amount),
    allocations: allocations.map((line) => ({ receivableId: line.receivableId, amount: toDb(line.amount) })),
    reason
  });
  return tx(async (conn) => {
    await claimIdempotency(conn, key, hash, userId);
    const [preview] = await conn.query('SELECT account_id FROM finance_movements WHERE document_id = ?', [documentId]);
    if (preview.length) await lockAccounts(conn, preview.map((row) => Number(row.account_id)));
    const source = await documentRemainder(conn, documentId);
    const receivables = await lockReceivables(conn, allocations.map((line) => line.receivableId));
    const first = assertSameScope(receivables, allocations);
    if (source.parties.some((id) => id !== Number(first.party_id))) {
      throw new FinanceError('DOCUMENT_PARTY_CONFLICT', 'Bu para girişi başka bir müşteriye bağlanmış.', 409);
    }
    if (first.currency_code !== source.document.currency_code) {
      throw new FinanceError('CURRENCY_MISMATCH', 'Para girişi ile alacağın para birimi aynı olmalıdır.', 409);
    }
    if (amount > source.remaining) {
      throw new FinanceError(
        'HISTORICAL_EXCEEDS',
        'Bağlama, para girişinin kalan tutarını aşıyor. İkinci para girişi yazılmadı.',
        409
      );
    }
    await assertOpen(conn, receivables, allocations);
    const [existingReceipt] = await conn.query(
      `SELECT entity_id FROM activity_logs
       WHERE action = 'PROJECT_COLLECTION_POST'
         AND CAST(JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.financeDocumentId')) AS UNSIGNED) = ?
       LIMIT 1`,
      [documentId]
    );
    if (!existingReceipt.length) {
      const [accounts] = await conn.query(
        'SELECT * FROM finance_accounts WHERE id = ?',
        [source.document.to_account_id]
      );
      const account = accounts[0];
      if (!account || !['cash', 'bank'].includes(account.account_type)) {
        throw new FinanceError('ACCOUNT_TYPE', 'Tahsilat yalnız kasa veya banka hesabına bağlanır.', 422);
      }
      await writeCollectionReceipts(conn, {
        documentId,
        userId,
        occurredOn: asDate(source.document.occurred_on) || asDate(source.document.document_date),
        account,
        reason,
        receivables,
        allocations
      });
    }
    const before = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    const event = await createCollectionEvent(conn, {
      eventType: 'historical_link',
      partyId: first.party_id,
      currency: first.currency_code,
      amount,
      paymentDocumentId: documentId,
      reason,
      userId,
      allocations: allocations.map((line) => ({
        receivableId: line.receivableId,
        projectId: Number(receivables.find((row) => Number(row.id) === line.receivableId).project_id),
        amount: line.amount
      }))
    });
    const after = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    if (Number(before[0][0].c) !== Number(after[0][0].c)) {
      throw new FinanceError('INTERNAL', 'Mevcut para girişini bağlamak yeni hareket oluşturmamalıdır.', 500);
    }
    await completeIdempotency(conn, key, {
      documentId,
      resultKind: 'collection_event',
      resultId: event.id
    });
    return { replay: false, event: await getEventConn(conn, event.id), document: null, balances: [] };
  });
}

async function reverseAllocationRows(conn, sourceEvent, allocs, userId, reason, reversalDocumentId) {
  const amount = allocs.reduce((total, row) => add(total, parseExact(row.amount)), 0n);
  const event = await createCollectionEvent(conn, {
    eventType: 'allocation_reversal',
    partyId: sourceEvent.party_id,
    currency: sourceEvent.currency_code,
    amount,
    paymentDocumentId: reversalDocumentId,
    sourceEventId: sourceEvent.id,
    reason,
    userId,
    allocations: allocs.map((row) => ({
      receivableId: Number(row.receivable_id),
      projectId: Number(row.project_id),
      amount: parseExact(row.amount),
      reversesAllocationId: Number(row.id)
    }))
  });
  const [created] = await conn.query(
    `SELECT id, reverses_allocation_id
     FROM finance_collection_allocations
     WHERE event_id = ?
     ORDER BY id`,
    [event.id]
  );
  for (const row of created) {
    const [updated] = await conn.query(
      `UPDATE finance_collection_allocations
       SET reversed_by_allocation_id = ?
       WHERE id = ? AND reversed_by_allocation_id IS NULL`,
      [row.id, row.reverses_allocation_id]
    );
    if (!updated.affectedRows) {
      throw new FinanceError('ALLOCATION_ALREADY_REVERSED', 'Tahsis eşzamanlı çözülmüş.', 409);
    }
  }
  return event;
}

async function correctAllocation(userId, body) {
  await assertReceivableSchema();
  const key = requireKey(body.idempotencyKey);
  const eventId = Number(body.eventId);
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('CORRECTION_REASON', 'Tahsis düzeltmesi gerekçe ister.');
  const hash = canonicalHash({ kind: 'collection_allocation_correction', eventId, reason });
  return tx(async (conn) => {
    await claimIdempotency(conn, key, hash, userId);
    const [events] = await conn.query(
      'SELECT * FROM finance_collection_events WHERE id = ? FOR UPDATE',
      [eventId]
    );
    const source = events[0];
    if (!source || !['collection', 'historical_link'].includes(source.event_type)) {
      throw new FinanceError('EVENT_NOT_FOUND', 'Düzeltilecek tahsilat tahsisi bulunamadı.', 404);
    }
    if (source.payment_document_id) {
      const [moves] = await conn.query(
        'SELECT account_id FROM finance_movements WHERE document_id = ?',
        [source.payment_document_id]
      );
      if (moves.length) await lockAccounts(conn, moves.map((row) => Number(row.account_id)));
    }
    const [allocs] = await conn.query(
      `SELECT * FROM finance_collection_allocations
       WHERE event_id = ? AND reversed_by_allocation_id IS NULL
       ORDER BY id FOR UPDATE`,
      [eventId]
    );
    if (!allocs.length) throw new FinanceError('ALLOCATION_ALREADY_REVERSED', 'Tahsis zaten çözülmüş.', 409);
    await lockReceivables(conn, allocs.map((row) => Number(row.receivable_id)));
    const before = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    const reversal = await reverseAllocationRows(conn, source, allocs, userId, reason, null);
    const after = await conn.query('SELECT COUNT(*) AS c FROM finance_movements');
    if (Number(before[0][0].c) !== Number(after[0][0].c)) {
      throw new FinanceError('INTERNAL', 'Tahsis düzeltmesi nakit hareketini terslememelidir.', 500);
    }
    await completeIdempotency(conn, key, { resultKind: 'collection_event', resultId: reversal.id });
    return { replay: false, event: await getEventConn(conn, reversal.id), document: null, balances: [] };
  });
}

async function onCollectionReversed(conn, sourceDocumentId, reversalDocumentId, userId) {
  try {
    await assertReceivableSchema();
  } catch (err) {
    if (err instanceof FinanceError && err.code === 'FINANCE_SCHEMA_PENDING') return;
    throw err;
  }
  const [events] = await conn.query(
    `SELECT * FROM finance_collection_events
     WHERE payment_document_id = ? AND event_type IN ('collection', 'historical_link')
     ORDER BY id
     FOR UPDATE`,
    [sourceDocumentId]
  );
  for (const event of events) {
    const [allocs] = await conn.query(
      `SELECT * FROM finance_collection_allocations
       WHERE event_id = ? AND reversed_by_allocation_id IS NULL
       ORDER BY id FOR UPDATE`,
      [event.id]
    );
    if (!allocs.length) continue;
    await lockReceivables(conn, allocs.map((row) => Number(row.receivable_id)));
    await reverseAllocationRows(conn, event, allocs, userId, 'Tahsilat belgesinin tam ters kaydı', reversalDocumentId);
  }
}

async function getEventConn(conn, id) {
  const [events] = await conn.query(
    `SELECT e.*, p.party_code, p.name AS party_name, d.document_no, d.doc_type,
            a.account_code, a.name AS account_name
     FROM finance_collection_events e
     INNER JOIN finance_parties p ON p.id = e.party_id
     LEFT JOIN finance_documents d ON d.id = e.payment_document_id
     LEFT JOIN finance_accounts a ON a.id = d.to_account_id
     WHERE e.id = ?`,
    [id]
  );
  if (!events.length) return null;
  const [allocs] = await conn.query(
    `SELECT a.*, r.document_no AS receivable_no, pr.project_code, pr.project_name
     FROM finance_collection_allocations a
     INNER JOIN finance_customer_receivables r ON r.id = a.receivable_id
     INNER JOIN projects pr ON pr.id = a.project_id
     WHERE a.event_id = ?
     ORDER BY a.id`,
    [id]
  );
  const event = events[0];
  return {
    id: Number(event.id),
    eventNo: event.event_no,
    eventType: event.event_type,
    partyId: Number(event.party_id),
    partyCode: event.party_code,
    partyName: event.party_name,
    currencyCode: event.currency_code,
    amount: toDb(parseExact(event.amount)),
    paymentDocumentId: event.payment_document_id ? Number(event.payment_document_id) : null,
    documentNo: event.document_no || null,
    documentType: event.doc_type || null,
    accountCode: event.account_code || null,
    accountName: event.account_name || null,
    reason: event.reason || '',
    allocations: allocs.map((row) => ({
      id: Number(row.id),
      receivableId: Number(row.receivable_id),
      receivableNo: row.receivable_no,
      projectId: Number(row.project_id),
      projectCode: row.project_code,
      projectName: row.project_name,
      amount: toDb(parseExact(row.amount)),
      reversed: Boolean(row.reversed_by_allocation_id)
    }))
  };
}

async function getEvent(id) {
  return financeTransaction((conn) => getEventConn(conn, id));
}

async function listReceivables(filters = {}) {
  await assertReceivableSchema();
  const rows = await query(
    `SELECT r.*, p.project_code, p.project_name, p.customer_name, party.party_code, party.name AS party_name
     FROM finance_customer_receivables r
     INNER JOIN projects p ON p.id = r.project_id
     INNER JOIN finance_parties party ON party.id = r.party_id
     WHERE (:projectId IS NULL OR r.project_id = :projectId)
       AND (:status IS NULL OR r.status = :status)
     ORDER BY r.id DESC
     LIMIT 200`,
    { projectId: filters.projectId || null, status: filters.status || null }
  );
  const lineIds = rows.map((row) => Number(row.source_contract_line_id)).filter((id) => id > 0);
  const [finals, closed] = await Promise.all([postedFinals(lineIds), closedByLine(lineIds)]);
  const financeCollected = new Map();
  if (rows.length) {
    const params = {};
    const names = rows.map((row, index) => {
      params[`id${index}`] = Number(row.id);
      return `:id${index}`;
    });
    const paid = await query(
      `SELECT a.receivable_id, SUM(a.amount) AS collected
       FROM finance_collection_allocations a
       INNER JOIN finance_collection_events e ON e.id = a.event_id
       WHERE a.receivable_id IN (${names.join(',')})
         AND a.reversed_by_allocation_id IS NULL
         AND e.event_type IN ('collection', 'historical_link')
       GROUP BY a.receivable_id`,
      params
    );
    for (const row of paid) financeCollected.set(Number(row.receivable_id), parseExact(row.collected));
  }
  return rows.map((row) => {
    const lineId = Number(row.source_contract_line_id);
    const final = finals.get(lineId);
    const receipt = closed.get(lineId);
    const collected = final && Number(final.id) === Number(row.id)
      ? parseExact(receipt ? receipt.closed_amount : 0)
      : (financeCollected.get(Number(row.id)) || 0n);
    return mapReceivable(row, collected);
  });
}

async function listCollections() {
  await assertReceivableSchema();
  const rows = await query(
    `SELECT id FROM finance_collection_events ORDER BY id DESC LIMIT 100`
  );
  const events = [];
  for (const row of rows) events.push(await getEvent(row.id));
  return events;
}

async function projectSummary(projectId) {
  await assertReceivableSchema();
  const id = Number(projectId);
  const projects = await query(
    `SELECT p.id, p.project_code, p.project_name, p.customer_name, p.customer_party_id,
            party.party_code, party.name AS party_name
     FROM projects p
     LEFT JOIN finance_parties party ON party.id = p.customer_party_id
     WHERE p.id = :id`,
    { id }
  );
  if (!projects.length) throw new FinanceError('PROJECT_NOT_FOUND', 'Proje bulunamadı.', 404);
  const project = projects[0];
  const receivables = project.customer_party_id
    ? await listReceivables({ projectId: id })
    : [];
  const bases = await loadContractBases({ projectIds: [id] });
  const byCurrency = new Map();
  for (const line of bases) {
    if (line.confirmed == null) continue;
    const bucket = byCurrency.get(line.currency) || { currencyCode: line.currency, receivable: 0n, collected: 0n, open: 0n };
    bucket.receivable += line.confirmed;
    bucket.collected += line.collected;
    bucket.open += line.remaining;
    byCurrency.set(line.currency, bucket);
  }
  return {
    projectId: Number(project.id),
    projectCode: project.project_code,
    projectName: project.project_name,
    customerLinked: Boolean(project.customer_party_id),
    customer: project.customer_party_id ? {
      id: Number(project.customer_party_id),
      code: project.party_code,
      name: project.party_name,
      historicalName: project.customer_name || null
    } : null,
    historicalCustomerName: project.customer_name || null,
    byCurrency: [...byCurrency.values()].map((bucket) => ({
      currencyCode: bucket.currencyCode,
      receivable: toDb(bucket.receivable),
      collected: toDb(bucket.collected),
      open: toDb(bucket.open)
    })),
    receivables
  };
}

async function formOptions() {
  await assertReceivableSchema();
  const projects = await query(
    `SELECT p.id, p.project_code, p.project_name, p.customer_party_id, p.customer_name,
            party.party_code, party.name AS party_name, party.is_active AS party_active
     FROM projects p
     LEFT JOIN finance_parties party ON party.id = p.customer_party_id
     WHERE p.status <> 'archived'
     ORDER BY p.project_code
     LIMIT 300`
  );
  const accounts = await query(
    `SELECT id, account_code, name, account_type, currency_code
     FROM finance_accounts
     WHERE is_active = 1 AND account_type IN ('cash', 'bank')
     ORDER BY account_code`
  );
  const currencies = await query(
    `SELECT code FROM currencies WHERE is_active = 1 ORDER BY code`
  );
  const contractLines = await query(
    `SELECT l.id, l.line_name, l.currency_code, l.amount, c.contract_no, c.project_id
     FROM project_contract_lines l
     INNER JOIN project_contracts c ON c.id = l.contract_id
     INNER JOIN projects p ON p.id = c.project_id
     WHERE p.status <> 'archived'
     ORDER BY c.contract_no, l.id
     LIMIT 500`
  );
  const open = (await listReceivables({ status: 'posted' })).filter((row) => (
    row.receivableRole === 'debt' && parseExact(row.open) > 0n
  ));
  const cashIns = await query(
    `SELECT d.id, d.document_no, d.amount, d.currency_code, a.account_code, a.name AS account_name
     FROM finance_documents d
     INNER JOIN finance_accounts a ON a.id = d.to_account_id
     WHERE d.doc_type = 'cash_in' AND d.reversed_by_id IS NULL
     ORDER BY d.id DESC
     LIMIT 100`
  );
  const linkableCashIns = [];
  for (const row of cashIns) {
    const used = await query(
      `SELECT COALESCE(SUM(a.amount), 0) AS used
       FROM finance_collection_allocations a
       INNER JOIN finance_collection_events e ON e.id = a.event_id
       WHERE e.payment_document_id = :id AND a.reversed_by_allocation_id IS NULL
         AND e.event_type IN ('collection', 'historical_link')`,
      { id: row.id }
    );
    const remaining = parseExact(row.amount) - parseExact(used[0].used);
    if (remaining <= 0n) continue;
    linkableCashIns.push({
      id: Number(row.id),
      documentNo: row.document_no,
      currencyCode: row.currency_code,
      accountCode: row.account_code,
      accountName: row.account_name,
      remaining: toDb(remaining)
    });
  }
  return {
    projects: projects.map((row) => ({
      id: Number(row.id),
      code: row.project_code,
      name: row.project_name,
      customerLinked: Boolean(row.customer_party_id),
      customerActive: Boolean(row.customer_party_id) && Boolean(row.party_active),
      customerCode: row.party_code || null,
      customerName: row.party_name || null,
      historicalCustomerName: row.customer_name || null
    })),
    accounts: accounts.map((row) => ({
      id: Number(row.id),
      code: row.account_code,
      name: row.name,
      accountType: row.account_type,
      currencyCode: row.currency_code
    })),
    currencies: currencies.map((row) => row.code),
    contractLines: contractLines.map((row) => ({
      id: Number(row.id),
      projectId: Number(row.project_id),
      contractNo: row.contract_no,
      name: row.line_name,
      currencyCode: row.currency_code,
      amount: toDb(parseExact(row.amount))
    })),
    openReceivables: open,
    linkableCashIns
  };
}

module.exports = {
  assertReceivableSchema,
  createReceivable,
  postReceivable,
  voidReceivable,
  reverseReceivable,
  collect,
  linkHistorical,
  correctAllocation,
  onCollectionReversed,
  listReceivables,
  listCollections,
  projectSummary,
  formOptions
};
