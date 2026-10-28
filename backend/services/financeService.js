'use strict';

const crypto = require('crypto');
const { getPool, query } = require('../config/db');
const { AmountError, parseExact, toDb, isPositive, isNegative } = require('../utils/exactMoney');
const { resolveHrReportingRate } = require('./hrFxService');
const { resolveMoneySettings } = require('./moneyService');
const { lockAmounts, ProjectFxError } = require('./projectFx');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');

/**
 * İlk finans paketi.
 * Belge (finance_documents) ile hesap bacakları (finance_movements) ayrıdır.
 * Bakiye, kesinleşmiş bacakların giriş eksi çıkış toplamıdır.
 *
 * Tarihler:
 * - document_date: belgenin üzerindeki tarih
 * - occurred_on: paranın gerçekleştiği tarih
 * - posting_date: finansal kayıt tarihi; kilit yalnız buna uygulanır
 * - created_at: sisteme eklenme zamanı
 *
 * Idempotency anahtarı sistem genelindedir. Aynı anahtar ve aynı özet ilk belgeyi döndürür.
 * Aynı anahtar ve farklı özet 409 döner. Anahtar, başarısız ve geri alınan işlemden sonra yeniden kullanılabilir.
 * Yetki kontrolü bu servisten önce rota katmanında yapılır; tekrar istekte atlanmaz.
 *
 * Kartın tek yükleme bankası ilk sürüm kapsam sınırıdır, kalıcı kural değildir.
 */

const SCHEMA_SETUP_MESSAGE = 'Finans kurulumunun ikinci adımı eksik. Komut: npm run db:migrate. Bu istek migration başlatmaz.';
let financeSchemaReady = false;

function schemaSetupError() {
  return new FinanceError('FINANCE_SCHEMA_PENDING', SCHEMA_SETUP_MESSAGE, 503);
}

function asSchemaError(err) {
  if (err instanceof FinanceError && err.code === 'FINANCE_SCHEMA_PENDING') return err;
  if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) return schemaSetupError();
  return null;
}

async function assertFinanceSchema() {
  if (financeSchemaReady) return;
  let rows;
  try {
    rows = await query(
      `SELECT
         (SELECT COUNT(*) FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_parties') AS parties,
         (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'finance_idempotency'
             AND COLUMN_NAME = 'result_kind') AS idempotency_kind,
         (SELECT COUNT(*) FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_day_closes') AS day_closes,
         (SELECT COUNT(*) FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_expense_categories') AS expense_categories,
         (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'finance_daily_expenses'
             AND COLUMN_NAME = 'amount_reporting_locked') AS daily_reporting,
         (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'finance_fx_details'
             AND COLUMN_NAME = 'commission_reporting_locked') AS fx_commission_reporting,
         (SELECT COUNT(*) FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'finance_employee_advances') AS employee_advances,
         (SELECT COUNT(*) FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'finance_employee_advance_settlements') AS advance_settlements`
    );
  } catch (err) {
    const mapped = asSchemaError(err);
    if (mapped) throw mapped;
    throw err;
  }
  if (!Number(rows[0].parties) || !Number(rows[0].idempotency_kind) || !Number(rows[0].day_closes)
      || !Number(rows[0].expense_categories) || !Number(rows[0].daily_reporting)
      || !Number(rows[0].fx_commission_reporting)
      || !Number(rows[0].employee_advances)
      || !Number(rows[0].advance_settlements)) {
    throw schemaSetupError();
  }
  financeSchemaReady = true;
}

const DOC_TYPES = [
  'opening',
  'cash_in',
  'cash_out',
  'transfer',
  'card_load',
  'card_spend',
  'card_refund',
  'reversal',
  'fx_exchange',
  'daily_expense',
  'employee_advance'
];

class FinanceError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

class FinanceReplay extends Error {
  constructor(documentId, extra = {}) {
    super('IDEMPOTENT_REPLAY');
    this.documentId = documentId || null;
    this.resultKind = extra.resultKind || null;
    this.resultId = extra.resultId || null;
    this.replay = true;
  }
}

function asDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new FinanceError('DATE_INVALID', 'Tarih geçersiz.');
    }
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const text = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new FinanceError('DATE_INVALID', 'Tarih YYYY-MM-DD olmalıdır.');
  }
  return text;
}

function requireDates(body) {
  const documentDate = asDate(body.documentDate);
  const occurredOn = asDate(body.occurredOn);
  const postingDate = asDate(body.postingDate);
  if (!documentDate || !occurredOn || !postingDate) {
    throw new FinanceError(
      'DATE_REQUIRED',
      'Belge tarihi, gerçekleşme tarihi ve kayıt tarihi ayrı ayrı zorunludur.'
    );
  }
  return { documentDate, occurredOn, postingDate };
}

function requireAmount(value) {
  let minor;
  try {
    minor = parseExact(value);
  } catch (err) {
    if (err instanceof AmountError) throw new FinanceError(err.code, err.message, err.status);
    throw err;
  }
  if (!isPositive(minor)) {
    throw new FinanceError('AMOUNT_NOT_POSITIVE', 'Tutar sıfırdan büyük olmalıdır.');
  }
  return minor;
}

function cleanText(value, max) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) {
    throw new FinanceError('TEXT_TOO_LONG', `Metin en fazla ${max} karakter olabilir.`);
  }
  return text;
}

function requireKey(key) {
  const text = String(key || '').trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(text)) {
    throw new FinanceError(
      'IDEMPOTENCY_REQUIRED',
      'Finansal yazma için 8-128 karakterlik Idempotency anahtarı zorunludur.'
    );
  }
  return text;
}

function canonicalHash(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

async function financeTransaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      /* rollback */
    }
    throw err;
  } finally {
    try {
      await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    } catch {
      /* restore */
    }
    conn.release();
  }
}

async function inTx(work) {
  try {
    return await financeTransaction(work);
  } catch (err) {
    if (err instanceof FinanceReplay) {
      if (!err.documentId) throw err;
      return { replay: true, document: await getDocument(err.documentId), balances: [] };
    }
    throw err;
  }
}

async function lockPolicy(conn) {
  const [rows] = await conn.query(
    'SELECT locked_through_date FROM finance_lock WHERE id = 1 FOR UPDATE'
  );
  if (!rows.length) throw new FinanceError('LOCK_MISSING', 'Kayıt kilidi satırı yok.', 500);
  return asDate(rows[0].locked_through_date);
}

function assertPostingOpen(lockedThrough, postingDate) {
  if (lockedThrough && postingDate <= lockedThrough) {
    throw new FinanceError(
      'POSTING_LOCKED',
      `Kayıt tarihi ${postingDate}, kilit günü ${lockedThrough} veya daha eski. Belge tarihi ile kayıt tarihi ayrıdır.`,
      409
    );
  }
}

async function lockAccounts(conn, ids) {
  const unique = [...new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
    .sort((a, b) => a - b);
  if (!unique.length) throw new FinanceError('ACCOUNT_REQUIRED', 'Hesap zorunludur.');
  const [rows] = await conn.query(
    `SELECT * FROM finance_accounts WHERE id IN (${unique.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`,
    unique
  );
  if (rows.length !== unique.length) {
    throw new FinanceError('ACCOUNT_NOT_FOUND', 'Hesap bulunamadı.', 404);
  }
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  return unique.map((id) => byId.get(id));
}

async function lockedBalance(conn, accountId) {
  const [rows] = await conn.query(
    'SELECT direction, amount FROM finance_movements WHERE account_id = ? ORDER BY id FOR UPDATE',
    [accountId]
  );
  let total = 0n;
  for (const row of rows) {
    const amount = parseExact(row.amount);
    total += row.direction === 'in' ? amount : -amount;
  }
  return total;
}

async function nextNumber(conn, counterKey, prefix, width) {
  const [rows] = await conn.query(
    'SELECT next_value FROM finance_counters WHERE counter_key = ? FOR UPDATE',
    [counterKey]
  );
  if (!rows.length) throw new FinanceError('COUNTER_MISSING', 'Sayaç kaydı yok.', 500);
  const value = BigInt(rows[0].next_value);
  await conn.query(
    'UPDATE finance_counters SET next_value = next_value + 1 WHERE counter_key = ?',
    [counterKey]
  );
  return `${prefix}-${value.toString().padStart(width, '0')}`;
}

// Anahtar belgeyle aynı transaction'dadır.
// Commit olmazsa anahtar da kalmaz; aynı anahtarla yeniden denenebilir.
// Commit olursa document_id doludur. Aynı içerik bu belgeyi döndürür, yeni hareket yazılmaz.
// Farklı içerik çakışır. Sonuçlanmamış anahtar yalnız açık transaction sürerken görünür.
async function claimIdempotency(conn, key, hash, userId) {
  try {
    await conn.query(
      'INSERT INTO finance_idempotency (idempotency_key, request_hash, user_id) VALUES (?,?,?)',
      [key, hash, userId]
    );
  } catch (err) {
    const mapped = asSchemaError(err);
    if (mapped) throw mapped;
    if (err.code !== 'ER_DUP_ENTRY') throw err;
    let rows;
    try {
      [rows] = await conn.query(
        'SELECT request_hash, document_id, result_kind, result_id FROM finance_idempotency WHERE idempotency_key = ? FOR UPDATE',
        [key]
      );
    } catch (readErr) {
      const mappedRead = asSchemaError(readErr);
      if (mappedRead) throw mappedRead;
      throw readErr;
    }
    const row = rows[0];
    if (!row || row.request_hash !== hash) {
      throw new FinanceError(
        'IDEMPOTENCY_CONFLICT',
        'Aynı anahtar farklı işlem içeriği ile kullanıldı.',
        409
      );
    }
    if (!row.document_id && !row.result_id) {
      throw new FinanceError(
        'IDEMPOTENCY_CONFLICT',
        'Aynı anahtar sonuçlanmamış bir işlemde tutuluyor.',
        409
      );
    }
    throw new FinanceReplay(row.document_id ? Number(row.document_id) : null, {
      resultKind: row.result_kind,
      resultId: row.result_id ? Number(row.result_id) : null
    });
  }
}

async function completeIdempotency(conn, key, { documentId = null, resultKind = null, resultId = null } = {}) {
  await conn.query(
    'UPDATE finance_idempotency SET document_id = ?, result_kind = ?, result_id = ? WHERE idempotency_key = ?',
    [documentId, resultKind, resultId, key]
  );
}

async function insertLegs(conn, documentId, legs, failAfterLeg) {
  let index = 0;
  for (const leg of legs) {
    await conn.query(
      `INSERT INTO finance_movements (document_id, account_id, direction, amount, currency_code)
       VALUES (?,?,?,?,?)`,
      [documentId, leg.accountId, leg.direction, toDb(leg.amount), leg.currency]
    );
    index += 1;
    if (failAfterLeg != null && index === Number(failAfterLeg)) {
      throw new FinanceError('TEST_LEG_FAILED', 'Test kancası: bacak hatasından sonra işlem geri alındı.', 500);
    }
  }
}

async function assertBalances(conn, accountIds) {
  const ordered = [...new Set(accountIds.map(Number))].sort((a, b) => a - b);
  const balances = [];
  for (const accountId of ordered) {
    const balance = await lockedBalance(conn, accountId);
    if (isNegative(balance)) {
      const [rows] = await conn.query('SELECT account_code FROM finance_accounts WHERE id = ?', [accountId]);
      throw new FinanceError(
        'INSUFFICIENT_BALANCE',
        `Yetersiz bakiye. Hesap ${rows[0] ? rows[0].account_code : accountId} negatife düşer. Kısmi kayıt yazılmadı.`,
        409
      );
    }
    balances.push({ id: accountId, balance: toDb(balance) });
  }
  return balances;
}

async function writeAudit(conn, { userId, action, entityType, entityId, summary, metadata }) {
  await conn.query(
    `INSERT INTO activity_logs
      (user_id, action, entity_type, entity_id, module_key, summary, metadata)
     VALUES (?,?,?,?,?,?,?)`,
    [
      userId || null,
      action,
      entityType || 'finance_document',
      entityId != null ? String(entityId) : null,
      'finance',
      summary,
      metadata ? JSON.stringify(metadata) : null
    ]
  );
}

function mapAccount(row, balance, hasMovements) {
  return {
    id: Number(row.id),
    code: row.account_code,
    name: row.name,
    accountType: row.account_type,
    currencyCode: row.currency_code,
    classification: row.classification || null,
    isActive: Boolean(row.is_active),
    responsibleUserId: row.responsible_user_id ? Number(row.responsible_user_id) : null,
    responsibleName: row.responsible_name || null,
    fundingBankAccountId: row.funding_bank_account_id ? Number(row.funding_bank_account_id) : null,
    fundingBankName: row.funding_bank_name || null,
    cardLastFour: row.card_last_four || null,
    description: row.description || null,
    createdBy: row.created_by ? Number(row.created_by) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    balance: balance == null ? '0.000000' : toDb(parseExact(balance)),
    hasMovements: Boolean(hasMovements)
  };
}

async function listAccounts(filters = {}) {
  const params = [];
  let sql = `
    SELECT a.*, u.full_name AS responsible_name, b.name AS funding_bank_name,
           COALESCE(bal.balance, 0) AS balance,
           EXISTS(SELECT 1 FROM finance_movements m WHERE m.account_id = a.id) AS has_movements
    FROM finance_accounts a
    LEFT JOIN users u ON u.id = a.responsible_user_id
    LEFT JOIN finance_accounts b ON b.id = a.funding_bank_account_id
    LEFT JOIN (
      SELECT account_id,
             SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END) AS balance
      FROM finance_movements
      GROUP BY account_id
    ) bal ON bal.account_id = a.id
    WHERE 1=1`;
  if (filters.accountType) {
    sql += ' AND a.account_type = ?';
    params.push(filters.accountType);
  }
  if (filters.activeOnly) sql += ' AND a.is_active = 1';
  sql += ' ORDER BY a.account_type, a.account_code';
  const rows = await query(sql, params);
  return rows.map((row) => mapAccount(row, row.balance, row.has_movements));
}

async function getSummary() {
  const accounts = await listAccounts();
  const groups = new Map();
  for (const account of accounts) {
    if (!groups.has(account.currencyCode)) {
      groups.set(account.currencyCode, {
        currencyCode: account.currencyCode,
        cash: 0n,
        bank: 0n,
        cards: 0n,
        accounts: []
      });
    }
    const group = groups.get(account.currencyCode);
    const balance = parseExact(account.balance);
    if (account.accountType === 'cash') group.cash += balance;
    else if (account.accountType === 'bank') group.bank += balance;
    else group.cards += balance;
    group.accounts.push(account);
  }
  return [...groups.values()].map((group) => ({
    currencyCode: group.currencyCode,
    cash: toDb(group.cash),
    bank: toDb(group.bank),
    cards: toDb(group.cards),
    total: toDb(group.cash + group.bank + group.cards),
    accounts: group.accounts
  }));
}

async function loadDocumentConn(conn, id) {
  const [docs] = await conn.query('SELECT * FROM finance_documents WHERE id = ?', [id]);
  if (!docs.length) return null;
  const [legs] = await conn.query(
    `SELECT m.*, a.account_code, a.name AS account_name
     FROM finance_movements m
     INNER JOIN finance_accounts a ON a.id = m.account_id
     WHERE m.document_id = ?
     ORDER BY m.id`,
    [id]
  );
  return { doc: docs[0], legs };
}

function mapDocument(doc, legs) {
  return {
    id: Number(doc.id),
    documentNo: doc.document_no,
    docType: doc.doc_type,
    amount: toDb(parseExact(doc.amount)),
    currencyCode: doc.currency_code,
    documentDate: asDate(doc.document_date),
    occurredOn: asDate(doc.occurred_on),
    postingDate: asDate(doc.posting_date),
    createdAt: doc.created_at,
    fromAccountId: doc.from_account_id ? Number(doc.from_account_id) : null,
    toAccountId: doc.to_account_id ? Number(doc.to_account_id) : null,
    sourceDocumentId: doc.source_document_id ? Number(doc.source_document_id) : null,
    reversedById: doc.reversed_by_id ? Number(doc.reversed_by_id) : null,
    reason: doc.reason || null,
    reconciliationNote: doc.reconciliation_note || null,
    createdBy: doc.created_by ? Number(doc.created_by) : null,
    legs: (legs || []).map((leg) => ({
      id: Number(leg.id),
      accountId: Number(leg.account_id),
      accountCode: leg.account_code,
      accountName: leg.account_name,
      direction: leg.direction,
      amount: toDb(parseExact(leg.amount)),
      currencyCode: leg.currency_code
    }))
  };
}

async function getDocument(id) {
  const rows = await query('SELECT * FROM finance_documents WHERE id = :id', { id });
  if (!rows.length) return null;
  const legs = await query(
    `SELECT m.*, a.account_code, a.name AS account_name
     FROM finance_movements m
     INNER JOIN finance_accounts a ON a.id = m.account_id
     WHERE m.document_id = :id
     ORDER BY m.id`,
    { id }
  );
  return mapDocument(rows[0], legs);
}

function mapMovement(row) {
  return {
    id: Number(row.id),
    accountId: row.account_id ? Number(row.account_id) : null,
    accountCode: row.account_code || null,
    accountName: row.account_name || null,
    documentId: Number(row.document_id),
    documentNo: row.document_no,
    docType: row.doc_type,
    direction: row.direction,
    amount: toDb(parseExact(row.amount)),
    currencyCode: row.currency_code,
    documentDate: asDate(row.document_date),
    occurredOn: asDate(row.occurred_on),
    postingDate: asDate(row.posting_date),
    createdAt: row.created_at,
    reason: row.reason || null,
    sourceDocumentId: row.source_document_id ? Number(row.source_document_id) : null,
    reversedById: row.reversed_by_id ? Number(row.reversed_by_id) : null
  };
}

async function listMovements(accountId, limit = 200) {
  const rows = await query(
    `SELECT m.id, m.account_id, a.account_code, a.name AS account_name, m.direction, m.amount, m.currency_code,
            d.id AS document_id, d.document_no, d.doc_type, d.document_date, d.occurred_on,
            d.posting_date, d.created_at, d.reason, d.source_document_id, d.reversed_by_id
     FROM finance_movements m
     INNER JOIN finance_documents d ON d.id = m.document_id
     INNER JOIN finance_accounts a ON a.id = m.account_id
     WHERE m.account_id = :accountId
     ORDER BY d.posting_date DESC, d.id DESC, m.id DESC
     LIMIT :limit`,
    { accountId: Number(accountId), limit: Math.min(Number(limit) || 200, 500) }
  );
  return rows.map(mapMovement);
}

async function listMovementPage({ accountId = null, page = 1 } = {}) {
  const pageSize = 20;
  const requested = Math.max(1, Number(page) || 1);
  const filter = {};
  const clause = accountId ? 'm.account_id = :accountId' : '1=1';
  if (accountId) filter.accountId = Number(accountId);
  const countRows = await query(
    `SELECT COUNT(*) AS total FROM finance_movements m WHERE ${clause}`,
    filter
  );
  const total = Number(countRows[0]?.total || 0);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(requested, pages);
  const rows = await query(
    `SELECT m.id, m.account_id, a.account_code, a.name AS account_name, m.direction, m.amount, m.currency_code,
            d.id AS document_id, d.document_no, d.doc_type, d.document_date, d.occurred_on,
            d.posting_date, d.created_at, d.reason, d.source_document_id, d.reversed_by_id
     FROM finance_movements m
     INNER JOIN finance_documents d ON d.id = m.document_id
     INNER JOIN finance_accounts a ON a.id = m.account_id
     WHERE ${clause}
     ORDER BY d.posting_date DESC, d.id DESC, m.id DESC
     LIMIT :limit OFFSET :offset`,
    { ...filter, limit: pageSize, offset: (current - 1) * pageSize }
  );
  return { movements: rows.map(mapMovement), total, page: current, pageSize };
}

async function listDocuments(filters = {}) {
  const params = {};
  let sql = 'SELECT * FROM finance_documents WHERE 1=1';
  if (filters.docType) {
    sql += ' AND doc_type = :docType';
    params.docType = filters.docType;
  }
  if (filters.accountId) {
    sql += ' AND (from_account_id = :accountId OR to_account_id = :accountId)';
    params.accountId = Number(filters.accountId);
  }
  if (filters.onDate) {
    const day = asDate(filters.onDate);
    if (!day) throw new FinanceError('DATE_INVALID', 'Tarih geçersiz.');
    sql += ' AND document_date = :onDate';
    params.onDate = day;
  }
  sql += ' ORDER BY id DESC LIMIT 200';
  const rows = await query(sql, params);
  return rows.map((row) => mapDocument(row, []));
}

async function assertCurrency(conn, code) {
  const [rows] = await conn.query(
    'SELECT code FROM currencies WHERE code = ? AND is_active = 1',
    [code]
  );
  if (!rows.length) throw new FinanceError('CURRENCY_UNKNOWN', 'Para birimi yok veya pasif.', 400);
}

async function assertUser(conn, userId) {
  if (!userId) return null;
  const [rows] = await conn.query('SELECT id FROM users WHERE id = ? AND is_active = 1', [userId]);
  if (!rows.length) throw new FinanceError('USER_NOT_FOUND', 'Sorumlu kullanıcı bulunamadı.', 400);
  return Number(userId);
}

function assertLastFour(value) {
  if (value == null || String(value).trim() === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}$/.test(text)) {
    throw new FinanceError(
      'CARD_NUMBER_REJECTED',
      'Kart için yalnız son dört hane saklanır. Tam kart numarası, PIN veya CVV kabul edilmez.'
    );
  }
  return text;
}

function assertType(type) {
  if (type === 'credit_card') {
    throw new FinanceError('CREDIT_CARD_UNSUPPORTED', 'Kredi kartı hesabı bu pakette açılamaz.', 422);
  }
  if (!['cash', 'bank', 'prepaid_card'].includes(type)) {
    throw new FinanceError('ACCOUNT_TYPE', 'Hesap türü kasa, banka veya yüklemeli banka kartı olmalıdır.');
  }
  return type;
}

async function createAccount(userId, body) {
  const accountType = assertType(body.accountType);
  const name = cleanText(body.name, 160);
  if (!name) throw new FinanceError('NAME_REQUIRED', 'Hesap adı zorunludur.');
  const currencyCode = String(body.currencyCode || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currencyCode)) {
    throw new FinanceError('CURRENCY_UNKNOWN', 'Para birimi zorunludur.');
  }
  const classification = body.classification ? String(body.classification) : null;
  if (classification && !['official', 'informal'].includes(classification)) {
    throw new FinanceError('CLASSIFICATION_INVALID', 'Sınıf resmî veya gayri resmî olabilir.');
  }
  const lastFour = accountType === 'prepaid_card' ? assertLastFour(body.cardLastFour) : null;
  const description = cleanText(body.description, 500);

  return financeTransaction(async (conn) => {
    await assertCurrency(conn, currencyCode);
    const responsibleUserId = await assertUser(conn, body.responsibleUserId ? Number(body.responsibleUserId) : null);
    let fundingBankAccountId = null;
    if (accountType === 'prepaid_card' && body.fundingBankAccountId) {
      const lockedBanks = await lockAccounts(conn, [Number(body.fundingBankAccountId)]);
      const bank = lockedBanks[0];
      if (bank.account_type !== 'bank') {
        throw new FinanceError('FUNDING_BANK_INVALID', 'Yükleme hesabı bir banka hesabı olmalıdır.');
      }
      if (bank.currency_code !== currencyCode) {
        throw new FinanceError('CURRENCY_MISMATCH', 'Kart ile yükleme bankasının para birimi aynı olmalıdır.');
      }
      fundingBankAccountId = Number(bank.id);
    } else if (body.fundingBankAccountId) {
      throw new FinanceError('FUNDING_BANK_INVALID', 'Yükleme bankası yalnız kart hesabına yazılır.');
    }

    const prefix = accountType === 'cash' ? 'CSH' : accountType === 'bank' ? 'BNK' : 'CRD';
    const code = await nextNumber(conn, accountType, prefix, 4);
    const [result] = await conn.query(
      `INSERT INTO finance_accounts
        (account_code, name, account_type, currency_code, classification, is_active,
         responsible_user_id, funding_bank_account_id, card_last_four, description, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        code,
        name,
        accountType,
        currencyCode,
        classification,
        body.isActive === false ? 0 : 1,
        responsibleUserId,
        fundingBankAccountId,
        lastFour,
        description,
        userId || null
      ]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.account.create',
      entityType: 'finance_account',
      entityId: result.insertId,
      summary: `${code} ${name}`,
      metadata: { accountType, currencyCode }
    });
    const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [result.insertId]);
    return mapAccount(rows[0], '0.000000', 0);
  });
}

async function updateAccount(userId, accountId, body) {
  return financeTransaction(async (conn) => {
    const lockIds = [Number(accountId)];
    if (body.fundingBankAccountId) lockIds.push(Number(body.fundingBankAccountId));
    const lockedRows = await lockAccounts(conn, lockIds);
    const account = lockedRows.find((row) => Number(row.id) === Number(accountId));
    const [movement] = await conn.query(
      'SELECT id FROM finance_movements WHERE account_id = ? LIMIT 1',
      [account.id]
    );
    const hasMovements = movement.length > 0;
    if (body.accountType && body.accountType !== account.account_type) {
      if (hasMovements) {
        throw new FinanceError('IMMUTABLE_FIELD', 'Hareketi bulunan hesabın türü değiştirilemez.', 409);
      }
      assertType(body.accountType);
    }
    if (body.currencyCode && String(body.currencyCode).toUpperCase() !== account.currency_code) {
      if (hasMovements) {
        throw new FinanceError('IMMUTABLE_FIELD', 'Hareketi bulunan hesabın para birimi değiştirilemez.', 409);
      }
    }
    if (
      body.fundingBankAccountId != null
      && Number(body.fundingBankAccountId) !== Number(account.funding_bank_account_id)
      && hasMovements
    ) {
      throw new FinanceError('IMMUTABLE_FIELD', 'Hareketi bulunan kartın yükleme bankası değiştirilemez.', 409);
    }

    const name = body.name != null ? cleanText(body.name, 160) : account.name;
    if (!name) throw new FinanceError('NAME_REQUIRED', 'Hesap adı zorunludur.');
    const classification = body.classification === undefined
      ? account.classification
      : (body.classification ? String(body.classification) : null);
    if (classification && !['official', 'informal'].includes(classification)) {
      throw new FinanceError('CLASSIFICATION_INVALID', 'Sınıf resmî veya gayri resmî olabilir.');
    }
    const isActive = body.isActive === undefined ? account.is_active : (body.isActive ? 1 : 0);
    const responsibleUserId = body.responsibleUserId === undefined
      ? account.responsible_user_id
      : await assertUser(conn, body.responsibleUserId ? Number(body.responsibleUserId) : null);
    const description = body.description === undefined ? account.description : cleanText(body.description, 500);
    let lastFour = account.card_last_four;
    if (body.cardLastFour !== undefined) lastFour = assertLastFour(body.cardLastFour);
    let funding = account.funding_bank_account_id;
    if (body.fundingBankAccountId != null && account.account_type === 'prepaid_card' && !hasMovements) {
      const bank = lockedRows.find((row) => Number(row.id) === Number(body.fundingBankAccountId));
      if (!bank || bank.account_type !== 'bank' || bank.currency_code !== account.currency_code) {
        throw new FinanceError('FUNDING_BANK_INVALID', 'Yükleme bankası aynı para biriminde bir banka hesabı olmalıdır.');
      }
      funding = Number(bank.id);
    }

    await conn.query(
      `UPDATE finance_accounts
       SET name = ?, classification = ?, is_active = ?, responsible_user_id = ?,
           funding_bank_account_id = ?, card_last_four = ?, description = ?
       WHERE id = ?`,
      [name, classification, isActive, responsibleUserId, funding, lastFour, description, account.id]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.account.update',
      entityType: 'finance_account',
      entityId: account.id,
      summary: account.account_code,
      metadata: { isActive: Boolean(isActive) }
    });
    const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [account.id]);
    const balance = await lockedBalance(conn, account.id);
    return mapAccount(rows[0], toDb(balance), hasMovements);
  });
}

function assertActive(account) {
  if (!account.is_active) {
    throw new FinanceError('ACCOUNT_INACTIVE', 'Pasif hesap yeni normal işleme kapalıdır. Geçmiş bakiyesi durur.', 409);
  }
}

function sameCurrency(left, right) {
  if (left.currency_code !== right.currency_code) {
    throw new FinanceError('CURRENCY_MISMATCH', 'Hesapların para birimi aynı olmalıdır.', 409);
  }
}

async function assertDayOpen(conn, occurredOn) {
  const [rows] = await conn.query(
    'SELECT id FROM finance_day_closes WHERE business_date = ? LIMIT 1',
    [occurredOn]
  );
  if (rows.length) {
    throw new FinanceError(
      'DAY_CLOSED',
      'Bu gün kapatılmış. Kapanan güne yazılmaz. Ertesi güne yeni kayıt veya ters kayıt yazılır.',
      409
    );
  }
}

async function postDocumentWithin(conn, userId, spec) {
  const dates = spec.dates;
  await assertDayOpen(conn, dates.occurredOn);
  const lockedThrough = await lockPolicy(conn);
  assertPostingOpen(lockedThrough, dates.postingDate);
  await assertFiscalOpen([dates.occurredOn, dates.postingDate], { conn, entity: 'finance_document', entityRef: spec.docType });
  await lockAccounts(conn, spec.accountIds);
  if (spec.prepare) await spec.prepare(conn);
  if (!spec.currency || !spec.amount || !spec.legs?.length) {
    throw new FinanceError('INTERNAL', 'İşlem hazırlanamadı.', 500);
  }
  const lockedIds = new Set(spec.accountIds.map(Number));
  for (const leg of spec.legs) {
    if (!lockedIds.has(Number(leg.accountId))) {
      throw new FinanceError('INTERNAL', 'Kilitlenmeyen hesap hareketi engellendi.', 500);
    }
  }
  const documentNo = await nextNumber(conn, 'document', 'FIN', 6);
  let inserted;
  try {
    [inserted] = await conn.query(
      `INSERT INTO finance_documents
        (document_no, doc_type, amount, currency_code, document_date, occurred_on, posting_date,
         from_account_id, to_account_id, source_document_id, reason, reconciliation_note, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        documentNo,
        spec.docType,
        toDb(spec.amount),
        spec.currency,
        dates.documentDate,
        dates.occurredOn,
        dates.postingDate,
        spec.fromAccountId || null,
        spec.toAccountId || null,
        spec.sourceDocumentId || null,
        spec.reason || null,
        spec.reconciliationNote || null,
        userId || null
      ]
    );
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY' && String(err.message).includes('uq_finance_active_opening')) {
      throw new FinanceError(
        'OPENING_EXISTS',
        'Hesabın etkin açılışı var. Düzeltme, açılışı silmeden iptal iade ve ardından yeni açılış ile yapılır.',
        409
      );
    }
    if (err.code === 'ER_DUP_ENTRY' && String(err.message).includes('uq_finance_active_reversal')) {
      throw new FinanceError('ALREADY_REVERSED', 'Bu belgenin iptal iadesi zaten var.', 409);
    }
    throw err;
  }
  const documentId = Number(inserted.insertId);
  await insertLegs(conn, documentId, spec.legs, spec.failAfterLeg);
  if (spec.afterInsert) await spec.afterInsert(conn, documentId);
  const balances = await assertBalances(conn, spec.accountIds);
  await writeAudit(conn, {
    userId,
    action: 'finance.document.post',
    entityId: documentId,
    summary: `${documentNo} ${spec.docType} ${toDb(spec.amount)} ${spec.currency}`,
    metadata: {
      docType: spec.docType,
      sourceDocumentId: spec.sourceDocumentId || null,
      reason: spec.reason || null
    }
  });
  const loaded = await loadDocumentConn(conn, documentId);
  const named = [];
  for (const item of balances) {
    const [rows] = await conn.query(
      'SELECT id, account_code, name, currency_code FROM finance_accounts WHERE id = ?',
      [item.id]
    );
    named.push({
      id: item.id,
      code: rows[0].account_code,
      name: rows[0].name,
      balance: item.balance,
      currency: rows[0].currency_code
    });
  }
  return { document: mapDocument(loaded.doc, loaded.legs), balances: named };
}

async function postCore(userId, spec) {
  const key = requireKey(spec.idempotencyKey);
  if (!spec.canonical) throw new FinanceError('INTERNAL', 'İşlem özeti eksik.', 500);
  if (spec.failAfterLeg != null && process.env.FINANCE_TEST_HOOKS !== '1') {
    throw new FinanceError('FORBIDDEN', 'Test kancası kapalı.', 403);
  }
  const hash = canonicalHash(spec.canonical);

  return inTx(async (conn) => {
    await claimIdempotency(conn, key, hash, userId);
    const posted = await postDocumentWithin(conn, userId, spec);
    await completeIdempotency(conn, key, {
      documentId: posted.document.id,
      resultKind: 'document',
      resultId: posted.document.id
    });
    return { replay: false, document: posted.document, balances: posted.balances };
  });
}

async function postOpening(userId, body) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const note = cleanText(body.reconciliationNote, 500);
  if (!note) {
    throw new FinanceError('OPENING_NOTE_REQUIRED', 'Açılış için mutabakat açıklaması zorunludur.');
  }
  const accountId = Number(body.accountId);
  const reason = cleanText(body.reason, 500);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'opening',
    amount,
    dates,
    accountIds: [accountId],
    reconciliationNote: note,
    reason,
    canonical: {
      docType: 'opening',
      amount: toDb(amount),
      accountId,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reconciliationNote: note,
      reason: reason || ''
    },
    async prepare(conn) {
      const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [accountId]);
      const account = rows[0];
      assertActive(account);
      this.currency = account.currency_code;
      this.toAccountId = accountId;
      this.legs = [{ accountId, direction: 'in', amount, currency: account.currency_code }];
      const [existing] = await conn.query(
        `SELECT id FROM finance_documents
         WHERE doc_type = 'opening' AND to_account_id = ? AND reversed_by_id IS NULL
         FOR UPDATE`,
        [accountId]
      );
      if (existing.length) {
        throw new FinanceError(
          'OPENING_EXISTS',
          'Hesabın etkin açılışı var. Düzeltme, açılışı silmeden iptal iade ve ardından yeni açılış ile yapılır.',
          409
        );
      }
    }
  });
}

function cashAccountOrReject(account) {
  assertActive(account);
  if (account.account_type === 'prepaid_card') {
    throw new FinanceError(
      'ACCOUNT_TYPE',
      'Kart bakiyesi genel para giriş veya çıkışı ile değiştirilemez. Yükleme, harcama veya iade kullanın.',
      422
    );
  }
  if (!['cash', 'bank'].includes(account.account_type)) {
    throw new FinanceError('ACCOUNT_TYPE', 'Para giriş ve çıkışı yalnız kasa veya banka hesabına yazılır.');
  }
}

async function postCashIn(userId, body) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const accountId = Number(body.accountId);
  const reason = cleanText(body.reason, 500);
  const inflowSource = body.inflowSource == null || body.inflowSource === '' ? '' : String(body.inflowSource);
  if (inflowSource && inflowSource !== 'debt' && inflowSource !== 'investment') {
    throw new FinanceError('INFLOW_SOURCE', 'Para girişi borç veya yatırım bedeli olarak yazılır.', 400);
  }
  const reconciliationNote = inflowSource ? `inflow:${inflowSource}` : null;
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'cash_in',
    amount,
    dates,
    accountIds: [accountId],
    reason,
    reconciliationNote,
    canonical: {
      docType: 'cash_in',
      amount: toDb(amount),
      accountId,
      inflowSource,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason: reason || ''
    },
    async prepare(conn) {
      const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [accountId]);
      cashAccountOrReject(rows[0]);
      this.currency = rows[0].currency_code;
      this.toAccountId = accountId;
      this.legs = [{ accountId, direction: 'in', amount, currency: rows[0].currency_code }];
    }
  });
}

async function postCashOut(userId, body) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const accountId = Number(body.accountId);
  const reason = cleanText(body.reason, 500);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'cash_out',
    amount,
    dates,
    accountIds: [accountId],
    reason,
    canonical: {
      docType: 'cash_out',
      amount: toDb(amount),
      accountId,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason: reason || ''
    },
    async prepare(conn) {
      const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [accountId]);
      cashAccountOrReject(rows[0]);
      this.currency = rows[0].currency_code;
      this.fromAccountId = accountId;
      this.legs = [{ accountId, direction: 'out', amount, currency: rows[0].currency_code }];
    }
  });
}

async function postTransfer(userId, body, options = {}) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const fromId = Number(body.fromAccountId);
  const toId = Number(body.toAccountId);
  if (fromId === toId) throw new FinanceError('SAME_ACCOUNT', 'Aynı hesaba transfer yapılamaz.', 409);
  const reason = cleanText(body.reason, 500);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'transfer',
    amount,
    dates,
    accountIds: [fromId, toId],
    reason,
    failAfterLeg: options.failAfterLeg,
    canonical: {
      docType: 'transfer',
      amount: toDb(amount),
      fromAccountId: fromId,
      toAccountId: toId,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason: reason || ''
    },
    async prepare(conn) {
      const [rows] = await conn.query(
        `SELECT * FROM finance_accounts WHERE id IN (?,?)`,
        [fromId, toId]
      );
      const from = rows.find((row) => Number(row.id) === fromId);
      const to = rows.find((row) => Number(row.id) === toId);
      assertActive(from);
      assertActive(to);
      if (!['cash', 'bank'].includes(from.account_type) || !['cash', 'bank'].includes(to.account_type)) {
        throw new FinanceError('ACCOUNT_TYPE', 'Transfer yalnız kasa ve banka hesapları arasındadır.', 422);
      }
      sameCurrency(from, to);
      this.currency = from.currency_code;
      this.fromAccountId = fromId;
      this.toAccountId = toId;
      this.legs = [
        { accountId: fromId, direction: 'out', amount, currency: from.currency_code },
        { accountId: toId, direction: 'in', amount, currency: to.currency_code }
      ];
    }
  });
}

async function postCardLoad(userId, body) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const bankId = Number(body.bankAccountId);
  const cardId = Number(body.cardAccountId);
  const reason = cleanText(body.reason, 500);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'card_load',
    amount,
    dates,
    accountIds: [bankId, cardId],
    reason,
    canonical: {
      docType: 'card_load',
      amount: toDb(amount),
      bankAccountId: bankId,
      cardAccountId: cardId,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason: reason || ''
    },
    async prepare(conn) {
      const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id IN (?,?)', [bankId, cardId]);
      const bank = rows.find((row) => Number(row.id) === bankId);
      const card = rows.find((row) => Number(row.id) === cardId);
      assertActive(bank);
      assertActive(card);
      if (bank.account_type !== 'bank' || card.account_type !== 'prepaid_card') {
        throw new FinanceError('ACCOUNT_TYPE', 'Yükleme yalnız bankadan yüklemeli karta yapılır.', 422);
      }
      sameCurrency(bank, card);
      if (card.funding_bank_account_id != null && Number(card.funding_bank_account_id) !== bankId) {
        throw new FinanceError(
          'CARD_BANK_MISMATCH',
          'Bu kart ilk sürümde tanımlı tek bankadan yüklenir. Başka bankadan yükleme reddedildi. Bu kalıcı kural değil, ilk sürümün kapsam sınırıdır.',
          422
        );
      }
      this.currency = bank.currency_code;
      this.fromAccountId = bankId;
      this.toAccountId = cardId;
      this.legs = [
        { accountId: bankId, direction: 'out', amount, currency: bank.currency_code },
        { accountId: cardId, direction: 'in', amount, currency: card.currency_code }
      ];
    }
  });
}

async function postCardSpend(userId, body) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const cardId = Number(body.cardAccountId);
  const reason = cleanText(body.reason, 500);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'card_spend',
    amount,
    dates,
    accountIds: [cardId],
    reason,
    canonical: {
      docType: 'card_spend',
      amount: toDb(amount),
      cardAccountId: cardId,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason: reason || ''
    },
    async prepare(conn) {
      const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [cardId]);
      const card = rows[0];
      assertActive(card);
      if (card.account_type !== 'prepaid_card') {
        throw new FinanceError('ACCOUNT_TYPE', 'Kart harcaması yalnız yüklemeli kart bakiyesini azaltır.', 422);
      }
      this.currency = card.currency_code;
      this.fromAccountId = cardId;
      this.legs = [{ accountId: cardId, direction: 'out', amount, currency: card.currency_code }];
    }
  });
}

async function postCardRefund(userId, body) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const sourceId = Number(body.sourceDocumentId);
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('REFUND_REASON_REQUIRED', 'İade gerekçesi zorunludur.');
  const preview = await query(
    'SELECT id, doc_type, from_account_id FROM finance_documents WHERE id = :id',
    { id: sourceId }
  );
  if (!preview.length || preview[0].doc_type !== 'card_spend') {
    throw new FinanceError('REFUND_SOURCE', 'İade yalnız terslenmemiş bir kart harcamasına bağlanır.', 409);
  }
  const cardId = Number(preview[0].from_account_id);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'card_refund',
    amount,
    dates,
    sourceDocumentId: sourceId,
    reason,
    accountIds: [cardId],
    canonical: {
      docType: 'card_refund',
      amount: toDb(amount),
      sourceDocumentId: sourceId,
      cardAccountId: cardId,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason
    },
    async prepare(conn) {
      const [docs] = await conn.query(
        'SELECT * FROM finance_documents WHERE id = ? FOR UPDATE',
        [sourceId]
      );
      const source = docs[0];
      if (!source || source.doc_type !== 'card_spend' || source.reversed_by_id) {
        throw new FinanceError('REFUND_SOURCE', 'İade yalnız terslenmemiş bir kart harcamasına bağlanır.', 409);
      }
      if (Number(source.from_account_id) !== cardId) {
        throw new FinanceError('REFUND_SOURCE', 'İade kaynak kart ile eşleşmiyor.', 409);
      }
      const [cards] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [cardId]);
      assertActive(cards[0]);
      if (cards[0].currency_code !== source.currency_code) {
        throw new FinanceError('CURRENCY_MISMATCH', 'İade kartın para birimindedir.', 409);
      }
      const payables = require('./financePayablesService');
      await payables.assertCardSpendRefundAllowed(conn, sourceId);
      const [refunds] = await conn.query(
        `SELECT amount FROM finance_documents
         WHERE doc_type = 'card_refund' AND source_document_id = ? AND reversed_by_id IS NULL
         FOR UPDATE`,
        [sourceId]
      );
      let used = 0n;
      for (const refund of refunds) used += parseExact(refund.amount);
      const remaining = parseExact(source.amount) - used;
      if (amount > remaining) {
        throw new FinanceError(
          'REFUND_EXCEEDS',
          'İadelerin toplamı kaynak harcamayı aşamaz. Fazla iade yazılmadı.',
          409
        );
      }
      this.currency = source.currency_code;
      this.toAccountId = cardId;
      this.legs = [{ accountId: cardId, direction: 'in', amount, currency: source.currency_code }];
    }
  });
}

async function postReversal(userId, body) {
  const dates = requireDates(body);
  const sourceId = Number(body.sourceDocumentId);
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('REVERSAL_REASON_REQUIRED', 'Açıklama zorunludur.');
  const preview = await query(
    'SELECT account_id FROM finance_movements WHERE document_id = :id',
    { id: sourceId }
  );
  if (!preview.length) throw new FinanceError('SOURCE_NOT_FOUND', 'Kaynak belge bulunamadı.', 404);
  const accountIds = preview.map((row) => Number(row.account_id));
  const sourceRows = await query(
    'SELECT amount, currency_code, doc_type FROM finance_documents WHERE id = :id',
    { id: sourceId }
  );
  if (!sourceRows.length) throw new FinanceError('SOURCE_NOT_FOUND', 'Kaynak belge bulunamadı.', 404);
  const amount = parseExact(sourceRows[0].amount);

  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'reversal',
    dates,
    reason,
    sourceDocumentId: sourceId,
    accountIds,
    amount,
    canonical: {
      docType: 'reversal',
      sourceDocumentId: sourceId,
      amount: toDb(amount),
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason
    },
    async prepare(conn) {
      const [docs] = await conn.query(
        'SELECT * FROM finance_documents WHERE id = ? FOR UPDATE',
        [sourceId]
      );
      const source = docs[0];
      if (!source) throw new FinanceError('SOURCE_NOT_FOUND', 'Kaynak belge bulunamadı.', 404);
      if (source.doc_type === 'reversal') {
        throw new FinanceError(
          'REVERSAL_NOT_ALLOWED',
          'İptal iadenin kendisi iptal edilmez. Kaynak belgeyi yeni bir işlemle düzeltin.',
          422
        );
      }
      if (source.reversed_by_id) {
        throw new FinanceError('ALREADY_REVERSED', 'Bu belgenin iptal iadesi zaten var.', 409);
      }
      await assertFiscalOpen([source.occurred_on, source.posting_date], { conn, entity: 'finance_document_reversal', entityRef: sourceId });
      if (source.doc_type === 'employee_advance') {
        const [settled] = await conn.query(
          'SELECT id FROM finance_employee_advance_settlements WHERE document_id = ? LIMIT 1',
          [sourceId]
        );
        if (settled.length) {
          throw new FinanceError(
            'ADVANCE_SETTLED',
            'Dönem kesintisi olan avans iptal edilmez. Önce o bordro dönemini açın.',
            409
          );
        }
      }
      const [deps] = await conn.query(
        `SELECT id, doc_type FROM finance_documents
         WHERE source_document_id = ? AND reversed_by_id IS NULL AND doc_type <> 'reversal'
         FOR UPDATE`,
        [sourceId]
      );
      if (deps.length) {
        throw new FinanceError(
          'DEPENDENTS_EXIST',
          'Bağlı iade veya düzeltme varken kaynak iptal edilmez. Önce bağlı kayıtları iptal edin. Kısmi iptal üretilmedi.',
          409
        );
      }
      const [legs] = await conn.query(
        'SELECT * FROM finance_movements WHERE document_id = ? ORDER BY id FOR UPDATE',
        [sourceId]
      );
      const sourceAmount = parseExact(source.amount);
      this.amount = sourceAmount;
      this.currency = source.currency_code;
      this.fromAccountId = source.from_account_id ? Number(source.from_account_id) : null;
      this.toAccountId = source.to_account_id ? Number(source.to_account_id) : null;
      const currencies = new Set(legs.map((leg) => leg.currency_code));
      this.legs = legs.map((leg) => ({
        accountId: Number(leg.account_id),
        direction: leg.direction === 'in' ? 'out' : 'in',
        amount: parseExact(leg.amount),
        currency: leg.currency_code
      }));
      if (currencies.size > 1) {
        if (source.doc_type !== 'fx_exchange') {
          throw new FinanceError('REVERSAL_NOT_ALLOWED', 'Farklı para birimli bacak yalnız kur çevirmede iptal edilir.', 409);
        }
        const sourceLeg = legs.find((leg) => leg.currency_code === source.currency_code && leg.direction === 'out');
        if (!sourceLeg || parseExact(sourceLeg.amount) !== sourceAmount) {
          throw new FinanceError('REVERSAL_NOT_ALLOWED', 'Kur çevirmenin kaynak bacağı tutarla uyuşmuyor.', 409);
        }
      } else {
        const legSum = this.legs.reduce((sum, leg) => sum + leg.amount, 0n);
        if (legSum !== sourceAmount && !(this.legs.length > 1 && legSum === sourceAmount * 2n)) {
          throw new FinanceError('REVERSAL_NOT_ALLOWED', 'Kaynak bacaklar belgenin tam tutarı ile uyuşmuyor.', 409);
        }
      }
    },
    async afterInsert(conn, documentId) {
      const [updated] = await conn.query(
        'UPDATE finance_documents SET reversed_by_id = ? WHERE id = ? AND reversed_by_id IS NULL',
        [documentId, sourceId]
      );
      if (!updated.affectedRows) {
        throw new FinanceError('ALREADY_REVERSED', 'Bu belgenin iptal iadesi zaten var.', 409);
      }
      const payables = require('./financePayablesService');
      await payables.onPaymentReversed(conn, sourceId, documentId, userId);
      const receivables = require('./financeReceivablesService');
      await receivables.onCollectionReversed(conn, sourceId, documentId, userId);
      const receipts = require('./projectReceiptService');
      await receipts.reverseCollectionReceipts(conn, sourceId);
    }
  });
}

async function getLock() {
  const rows = await query(
    `SELECT l.locked_through_date, l.updated_at, l.updated_by, u.full_name AS updated_by_name
     FROM finance_lock l
     LEFT JOIN users u ON u.id = l.updated_by
     WHERE l.id = 1`
  );
  const events = await query(
    `SELECT e.id, e.previous_date, e.new_date, e.reason, e.created_at, e.changed_by, u.full_name AS changed_by_name
     FROM finance_lock_events e
     LEFT JOIN users u ON u.id = e.changed_by
     ORDER BY e.id DESC
     LIMIT 50`
  );
  return {
    lockedThroughDate: rows[0] ? asDate(rows[0].locked_through_date) : null,
    updatedAt: rows[0] ? rows[0].updated_at : null,
    updatedByName: rows[0] ? rows[0].updated_by_name : null,
    events: events.map((event) => ({
      id: Number(event.id),
      previousDate: asDate(event.previous_date),
      newDate: asDate(event.new_date),
      reason: event.reason,
      createdAt: event.created_at,
      changedByName: event.changed_by_name || null
    }))
  };
}

async function setLock(userId, body) {
  const nextDate = asDate(body.lockedThroughDate);
  const reason = cleanText(body.reason, 500);
  if (!nextDate) throw new FinanceError('LOCK_DATE_REQUIRED', 'Kilit günü zorunludur.');
  if (!reason) throw new FinanceError('LOCK_REASON_REQUIRED', 'Kilit değişikliği gerekçesi zorunludur.');
  return financeTransaction(async (conn) => {
    const current = await lockPolicy(conn);
    if (current && nextDate <= current) {
      throw new FinanceError(
        'LOCK_NOT_FORWARD',
        'Kilit yalnız ileri alınabilir. Kapanmış dönemi geri açma bu pakette yoktur.',
        409
      );
    }
    await conn.query(
      'UPDATE finance_lock SET locked_through_date = ?, updated_by = ? WHERE id = 1',
      [nextDate, userId || null]
    );
    await conn.query(
      `INSERT INTO finance_lock_events (previous_date, new_date, reason, changed_by)
       VALUES (?,?,?,?)`,
      [current, nextDate, reason, userId || null]
    );
    await writeAudit(conn, {
      userId,
      action: 'finance.lock.update',
      entityType: 'finance_lock',
      entityId: 1,
      summary: `${current || '—'} → ${nextDate}`,
      metadata: { previousDate: current, newDate: nextDate, reason }
    });
    return { lockedThroughDate: nextDate, previousDate: current };
  });
}

async function getMeta() {
  const currencies = await query(
    `SELECT code, name FROM currencies WHERE is_active = 1 ORDER BY code`
  );
  const users = await query(
    `SELECT id, full_name FROM users WHERE is_active = 1 ORDER BY full_name LIMIT 500`
  );
  const lock = await getLock();
  let fx = null;
  try {
    fx = await resolveHrReportingRate();
  } catch {
    fx = null;
  }
  return {
    currencies: currencies.map((row) => ({ code: row.code, name: row.name })),
    users: users.map((row) => ({ id: Number(row.id), fullName: row.full_name })),
    lockedThroughDate: lock.lockedThroughDate,
    accountTypes: ['cash', 'bank', 'prepaid_card'],
    docTypes: DOC_TYPES,
    localCurrency: fx && fx.local ? fx.local : null,
    reportingCurrency: fx && fx.reporting ? fx.reporting : null,
    todayRate: fx && !fx.error && fx.rate != null ? Number(fx.rate) : null,
    todayRateError: fx && fx.error ? fx.message : null
  };
}

function collectionId(value, code, message) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new FinanceError(code, message, 400);
  return id;
}

function sameRate(left, right) {
  const a = Math.round(Number(left) * 1e12) / 1e12;
  const b = Math.round(Number(right) * 1e12) / 1e12;
  return Number.isFinite(a) && a > 0 && a === b;
}

function optionalPair(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'object') throw new FinanceError('FX_PAIR_REQUIRED', 'Dönüşüm çifti eksik.', 400);
  return value;
}

async function postCustomerCollection(userId, body) {
  const dates = requireDates(body);
  const amount = requireAmount(body.amount);
  const accountId = collectionId(body.accountId, 'ACCOUNT_REQUIRED', 'Hedef kasa veya banka seçilmeli.');
  const customerId = collectionId(body.customerId, 'CUSTOMER_REQUIRED', 'Müşteri seçilmeli.');
  const projectId = collectionId(body.projectId, 'PROJECT_REQUIRED', 'Proje seçilmeli.');
  const contractId = collectionId(body.contractId, 'CONTRACT_REQUIRED', 'Sözleşme seçilmeli.');
  const lineId = collectionId(body.lineId, 'LINE_REQUIRED', 'Sözleşme kalemi seçilmeli.');
  const fx = await resolveHrReportingRate();
  if (!fx || fx.error || fx.rate == null) {
    throw new FinanceError(
      'FX_REQUIRED',
      (fx && fx.message) || 'Güncel kur yok. Kur olmadan tahsilat yazılmaz.',
      409
    );
  }
  if (body.fxLocalPerReporting != null && body.fxLocalPerReporting !== '' && !sameRate(body.fxLocalPerReporting, fx.rate)) {
    throw new FinanceError('FX_STALE', 'Ekrandaki kur güncel kurdan farklı. Kuru yeniden alın.', 409);
  }
  const reason = cleanText(body.reason, 500);
  const pair = optionalPair(body.pair);
  const linePair = optionalPair(body.linePair);
  const receipts = require('./projectReceiptService');
  const chainService = require('./customerCollectionService');

  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'cash_in',
    amount,
    dates,
    accountIds: [accountId],
    reason,
    canonical: {
      docType: 'customer_collection',
      amount: toDb(amount),
      accountId,
      customerId,
      projectId,
      contractId,
      lineId,
      fxLocalPerReporting: Number(fx.rate),
      pair,
      linePair,
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason: reason || ''
    },
    async prepare(conn) {
      const chain = await chainService.lockCollectionChain(conn, {
        customerId, projectId, contractId, lineId, accountId
      });
      cashAccountOrReject(chain.account);
      const fresh = await resolveHrReportingRate();
      if (!fresh || fresh.error || !sameRate(fresh.rate, fx.rate)) {
        throw new FinanceError('FX_STALE', 'Ekrandaki kur güncel kurdan farklı. Kuru yeniden alın.', 409);
      }
      const moneySettings = await resolveMoneySettings();
      let spot;
      try {
        spot = lockAmounts({
          amount: toDb(amount),
          currency: chain.account.currency_code,
          localCurrency: moneySettings.localCurrencyCode,
          reportingCurrency: moneySettings.reportingCurrencyCode,
          fxLocalPerReporting: fresh.rate,
          pair
        });
      } catch (err) {
        if (err instanceof ProjectFxError) throw new FinanceError(err.code, err.message, 400);
        throw err;
      }
      this.currency = chain.account.currency_code;
      this.toAccountId = accountId;
      this.legs = [{ accountId, direction: 'in', amount, currency: chain.account.currency_code }];
      this.collectionSpec = {
        projectId,
        contractId,
        lineId,
        receivedOn: dates.occurredOn,
        paymentMethod: chain.account.account_type === 'bank' ? 'bank' : 'cash',
        note: reason,
        spot,
        linePair,
        userId,
        moneySettings,
        projectCode: chain.projectCode
      };
    },
    async afterInsert(conn, documentId) {
      const receiptId = await receipts.insertCollectionReceipt(conn, this.collectionSpec);
      const summary = `${this.collectionSpec.projectCode} tahsilatı ${this.collectionSpec.spot.amount} ${this.collectionSpec.spot.currency}`;
      await conn.query(
        `INSERT INTO activity_logs
          (user_id, action, entity_type, entity_id, module_key, summary, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          'PROJECT_COLLECTION_POST',
          'project_receipt',
          receiptId,
          'finance',
          summary,
          JSON.stringify({ financeDocumentId: documentId })
        ]
      );
    }
  });
}

module.exports = {
  DOC_TYPES,
  FinanceError,
  FinanceReplay,
  assertFinanceSchema,
  asSchemaError,
  internals: {
    financeTransaction,
    claimIdempotency,
    completeIdempotency,
    lockPolicy,
    assertPostingOpen,
    lockAccounts,
    nextNumber,
    writeAudit,
    postDocumentWithin,
    postCore,
    financeTransaction,
    requireAmount,
    requireDates,
    cleanText,
    canonicalHash,
    requireKey,
    asDate,
    assertActive,
    toDb,
    parseExact
  },
  listAccounts,
  getSummary,
  getDocument,
  listMovements,
  listMovementPage,
  listDocuments,
  createAccount,
  updateAccount,
  postOpening,
  postCashIn,
  postCustomerCollection,
  postCashOut,
  postTransfer,
  postCardLoad,
  postCardSpend,
  postCardRefund,
  postReversal,
  getLock,
  setLock,
  getMeta
};
