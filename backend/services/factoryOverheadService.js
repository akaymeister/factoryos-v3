'use strict';

const { query } = require('../config/db');
const { logActivity } = require('./activityLogService');
const { resolveMoneySettings } = require('./moneyService');
const { monthAllocations } = require('./hrLaborService');
const { incompleteDayCount } = require('./hrLaborStore');
const { FactoryError, getFactoryIdentity } = require('./factoryService');
const rules = require('./factoryOverheadRules');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');

/**
 * Fabrika genel gider havuzu. Kaynak kayıtlardan okunur, hiçbir kaynak kaydı yazılmaz veya değiştirilmez.
 * Ödeme belgesi (cash_out / card_spend) havuza girmez; satınalma gideri yalnız faturayla bir kez girer.
 * Stok malzemesi ve duran varlık faturaları genel gidere girmez, ayrı listede görünür.
 * Projelere dağıtım bu serviste yapılmaz.
 */

function assertMonth(monthKey) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(monthKey || ''))) {
    throw new FactoryError('MONTH_INVALID', 'Dönem yıl ve ay olarak seçilmelidir.', 400);
  }
}

function monthBounds(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  return { start: `${monthKey}-01`, end: `${next}-01` };
}

function schemaPending(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR');
}

async function requireFactory(factoryId) {
  const identity = await getFactoryIdentity();
  if (!identity) throw new FactoryError('FACTORY_NOT_FOUND', 'Fabrika kimliği tanımlı değil', 404);
  const id = factoryId == null || factoryId === '' ? Number(identity.id) : Number(factoryId);
  if (!Number.isInteger(id) || id <= 0) throw new FactoryError('VALIDATION', 'Fabrika seçimi geçersiz.', 400);
  const rows = await query('SELECT id, code, name FROM factories WHERE id = :id LIMIT 1', { id });
  if (!rows.length) throw new FactoryError('FACTORY_NOT_FOUND', 'Fabrika bulunamadı.', 404);
  return { id, code: rows[0].code, name: rows[0].name, isIdentity: id === Number(identity.id) };
}

async function loadDecisions() {
  try {
    const rows = await query('SELECT subject_type, subject_id, overhead_category FROM factory_overhead_classifications');
    const map = new Map();
    for (const row of rows) map.set(`${row.subject_type}:${row.subject_id}`, row.overhead_category);
    return map;
  } catch (err) {
    if (schemaPending(err)) throw new FactoryError('OVERHEAD_SCHEMA_PENDING', 'Genel gider sınıflandırma tablosu hazır değil.', 503);
    throw err;
  }
}

/** Finans günlük harcamasında fabrika kapsamı tek fabrika kimliğine aittir. */
async function dailyExpenseEntries(range, reporting) {
  const rows = await query(
    `SELECT d.id AS document_id, d.document_no, DATE_FORMAT(d.occurred_on, '%Y-%m-%d') AS occurred_on,
            d.amount, d.currency_code, e.amount_reporting_locked, e.reporting_currency_code, e.fx_local_per_reporting,
            e.category_id, c.name AS category_name, e.expense_name, e.payee_name, e.employee_id
     FROM finance_daily_expenses e
     INNER JOIN finance_documents d ON d.id = e.document_id
     LEFT JOIN finance_expense_categories c ON c.id = e.category_id
     WHERE e.scope = 'factory' AND d.doc_type = 'daily_expense' AND d.reversed_by_id IS NULL
       AND d.occurred_on >= :start AND d.occurred_on < :end
     ORDER BY d.occurred_on, d.id`,
    range
  );
  return rows.map((row) => {
    const locked = row.reporting_currency_code === reporting && row.amount_reporting_locked != null;
    const flags = [];
    if (rules.isAmbiguous(row.category_name, row.expense_name)) flags.push('AMBIGUOUS_CATEGORY');
    if (row.employee_id != null) flags.push('EMPLOYEE_PAYEE');
    return {
      sourceKey: `daily_expense:${row.document_id}`,
      sourceKind: 'daily_expense',
      sourceId: Number(row.document_id),
      sourceDocumentNo: row.document_no,
      occurredOn: row.occurred_on,
      amount: String(row.amount),
      currencyCode: row.currency_code,
      amountReporting: locked ? String(row.amount_reporting_locked) : null,
      fxLocalPerReporting: locked && row.fx_local_per_reporting != null ? String(row.fx_local_per_reporting) : null,
      categoryId: row.category_id == null ? null : Number(row.category_id),
      categoryName: row.category_name || null,
      description: row.expense_name || null,
      payeeName: row.payee_name || null,
      employeeId: row.employee_id == null ? null : Number(row.employee_id),
      suggestedCategory: rules.suggestCategory(row.category_name, row.expense_name),
      reviewFlags: flags
    };
  });
}

/** Nakit hedefli döviz bozdurma komisyonu; proje maliyeti hesabındaki kaynakla aynı tanım. */
async function fxCommissionEntries(range, reporting) {
  const rows = await query(
    `SELECT d.id AS document_id, d.document_no, DATE_FORMAT(d.occurred_on, '%Y-%m-%d') AS occurred_on,
            fx.commission_amount, fx.target_currency, fx.commission_reporting_locked, fx.reporting_currency_code,
            fx.fx_local_per_reporting
     FROM finance_fx_details fx
     INNER JOIN finance_documents d ON d.id = fx.document_id
     WHERE fx.commission_amount > 0 AND d.reversed_by_id IS NULL
       AND d.occurred_on >= :start AND d.occurred_on < :end
       AND EXISTS (
         SELECT 1 FROM finance_movements m
         INNER JOIN finance_accounts a ON a.id = m.account_id AND a.account_type = 'cash'
         WHERE m.document_id = d.id AND m.direction = 'in'
       )
     ORDER BY d.occurred_on, d.id`,
    range
  );
  return rows.map((row) => {
    const locked = row.reporting_currency_code === reporting && row.commission_reporting_locked != null;
    return {
      sourceKey: `fx_commission:${row.document_id}`,
      sourceKind: 'fx_commission',
      sourceId: Number(row.document_id),
      sourceDocumentNo: row.document_no,
      occurredOn: row.occurred_on,
      amount: String(row.commission_amount),
      currencyCode: row.target_currency,
      amountReporting: locked ? String(row.commission_reporting_locked) : null,
      fxLocalPerReporting: locked && row.fx_local_per_reporting != null ? String(row.fx_local_per_reporting) : null,
      fixedCategory: 'other',
      reviewFlags: []
    };
  });
}

/**
 * Satınalma gideri, satıra bağlı kayıtlı tedarikçi faturasıdır (POL-<satır>). Ödeme bu faturayı kapatır, yeni gider açmaz.
 * Fatura para birimi rapor para birimi değilse kayıtlı kur olmadığından rapor tutarı üretilmez.
 */
async function purchaseBillRows(factoryId, range) {
  return query(
    `SELECT b.id AS bill_id, b.document_no, DATE_FORMAT(b.posting_date, '%Y-%m-%d') AS occurred_on,
            b.amount, b.currency_code, l.id AS line_id, l.line_type, l.item_description, o.order_no
     FROM finance_supplier_bills b
     INNER JOIN purchase_order_lines l ON b.external_doc_no_normalized = CONCAT('POL-', l.id)
     INNER JOIN purchase_orders o ON o.id = l.order_id
     INNER JOIN purchase_requests r ON r.id = o.request_id
     WHERE b.external_doc_type = 'other' AND b.bill_role = 'debt' AND b.status = 'posted'
       AND b.reversed_by_bill_id IS NULL
       AND r.target_type = 'factory' AND r.factory_id = :factoryId
       AND b.posting_date >= :start AND b.posting_date < :end
     ORDER BY b.posting_date, b.id`,
    { factoryId, ...range }
  );
}

function purchaseEntry(row, reporting) {
  return {
    sourceKey: `purchase_bill:${row.bill_id}`,
    sourceKind: 'purchase_bill',
    sourceId: Number(row.bill_id),
    sourceDocumentNo: row.document_no,
    orderNo: row.order_no,
    purchaseLineId: Number(row.line_id),
    occurredOn: row.occurred_on,
    amount: String(row.amount),
    currencyCode: row.currency_code,
    amountReporting: row.currency_code === reporting ? String(row.amount) : null,
    fxLocalPerReporting: null,
    description: row.item_description || null,
    suggestedCategory: rules.suggestCategory(row.item_description),
    reviewFlags: rules.isAmbiguous(row.item_description) ? ['AMBIGUOUS_CATEGORY'] : []
  };
}

/** B/C/D işçilik: kilitli ve dağıtımı yazılmış ayda saklanan satır, aksi halde kilit bekleyen tahmin. */
async function laborEntries(factoryId, monthKey) {
  const data = await monthAllocations(monthKey);
  const names = new Map(data.payrollLines.map((line) => [Number(line.employeeId), line.fullName || '']));
  const groups = new Map();
  for (const row of data.rows) {
    if (row.targetType !== 'factory' || row.factoryId !== factoryId) continue;
    const owner = row.payrollLineId ? String(row.payrollLineId) : `e${row.employeeId}`;
    const key = `labor:${owner}:${row.laborClass}`;
    const current = groups.get(key) || {
      sourceKey: key,
      sourceKind: 'labor',
      sourceId: row.payrollLineId || null,
      sourceDocumentNo: `PAYROLL-${monthKey}`,
      occurredOn: monthBounds(monthKey).start,
      employeeId: row.employeeId,
      fullName: names.get(row.employeeId) || '',
      laborClass: row.laborClass,
      fixedCategory: rules.LABOR_CATEGORIES[row.laborClass] || 'other',
      normalHours: 0,
      overtimeHours: 0,
      micro: 0n,
      stored: true,
      reviewFlags: []
    };
    current.normalHours += row.normalHours;
    current.overtimeHours += row.overtimeHours;
    current.micro += rules.micro(row.normalShare) + rules.micro(row.overtimeShare);
    current.stored = current.stored && row.stored;
    groups.set(key, current);
  }
  const entries = [...groups.values()].map(({ micro, stored, ...entry }) => ({
    ...entry,
    normalHours: Math.round(entry.normalHours * 100) / 100,
    overtimeHours: Math.round(entry.overtimeHours * 100) / 100,
    amount: rules.out(micro),
    currencyCode: data.reportingCurrency,
    amountReporting: rules.out(micro),
    fxLocalPerReporting: null,
    laborPending: !stored
  }));
  return {
    entries,
    labor: {
      payrollStatus: data.status,
      source: data.source,
      allocationGeneration: data.allocationGeneration,
      incompleteDays: await incompleteDayCount(monthKey)
    }
  };
}

function decide(entry, decisions) {
  if (entry.sourceKind === 'daily_expense') {
    return rules.resolveEntry(entry, {
      documentDecision: decisions.get(`daily_expense:${entry.sourceId}`) || null,
      categoryDecision: entry.categoryId != null ? decisions.get(`expense_category:${entry.categoryId}`) || null : null
    });
  }
  if (entry.sourceKind === 'purchase_bill') {
    return rules.resolveEntry(entry, { documentDecision: decisions.get(`purchase_line:${entry.purchaseLineId}`) || null });
  }
  return rules.resolveEntry(entry);
}

async function monthPool(factoryId, monthKey) {
  assertMonth(monthKey);
  const factory = await requireFactory(factoryId);
  const range = monthBounds(monthKey);
  const settings = await resolveMoneySettings();
  const reporting = settings.reportingCurrencyCode;
  const decisions = await loadDecisions();

  const [expenses, commissions, bills, labor] = await Promise.all([
    factory.isIdentity ? dailyExpenseEntries(range, reporting) : [],
    factory.isIdentity ? fxCommissionEntries(range, reporting) : [],
    purchaseBillRows(factory.id, range),
    laborEntries(factory.id, monthKey)
  ]);
  const services = bills.filter((row) => row.line_type === 'service').map((row) => purchaseEntry(row, reporting));
  const excludedPurchases = bills.filter((row) => row.line_type !== 'service').map((row) => ({
    sourceKey: `purchase_bill:${row.bill_id}`,
    sourceDocumentNo: row.document_no,
    orderNo: row.order_no,
    purchaseLineId: Number(row.line_id),
    lineType: row.line_type,
    occurredOn: row.occurred_on,
    amount: String(row.amount),
    currencyCode: row.currency_code,
    reason: row.line_type === 'fixed_asset' ? 'FIXED_ASSET' : 'STOCK_MATERIAL'
  }));
  rules.markPossibleDuplicates(expenses, services);

  const entries = [...expenses, ...commissions, ...services, ...labor.entries]
    .map((entry) => decide(entry, decisions))
    .sort((a, b) => (a.occurredOn === b.occurredOn ? a.sourceKey.localeCompare(b.sourceKey) : a.occurredOn.localeCompare(b.occurredOn)));
  rules.assertUniqueSources(entries);

  return {
    factory: { id: factory.id, code: factory.code, name: factory.name },
    monthKey,
    reportingCurrency: reporting,
    labor: labor.labor,
    totals: rules.summarize(entries),
    reviewCount: entries.filter((entry) => entry.status === 'review_required').length,
    entries,
    excludedPurchases
  };
}

/** Sınıflandırma bekleyen konular: fabrika kapsamlı harcama türleri ve fabrika hizmet satırları. */
async function classificationSubjects() {
  const decisions = await loadDecisions();
  const categories = await query(
    `SELECT c.id, c.name, COUNT(*) AS expense_count
     FROM finance_daily_expenses e
     INNER JOIN finance_documents d ON d.id = e.document_id
     INNER JOIN finance_expense_categories c ON c.id = e.category_id
     WHERE e.scope = 'factory' AND d.reversed_by_id IS NULL
     GROUP BY c.id, c.name
     ORDER BY c.name`
  );
  const lines = await query(
    `SELECT l.id, l.item_description, o.order_no
     FROM purchase_order_lines l
     INNER JOIN purchase_orders o ON o.id = l.order_id
     INNER JOIN purchase_requests r ON r.id = o.request_id
     WHERE r.target_type = 'factory' AND l.line_type = 'service'
     ORDER BY l.id`
  );
  return {
    categories: { overhead: rules.CATEGORIES, decisions: rules.DECISIONS, labor: Object.values(rules.LABOR_CATEGORIES) },
    subjects: [
      ...categories.map((row) => ({
        subjectType: 'expense_category',
        subjectId: Number(row.id),
        name: row.name,
        expenseCount: Number(row.expense_count),
        decision: decisions.get(`expense_category:${row.id}`) || null,
        suggestedCategory: rules.suggestCategory(row.name),
        reviewRequired: rules.isAmbiguous(row.name)
      })),
      ...lines.map((row) => ({
        subjectType: 'purchase_line',
        subjectId: Number(row.id),
        name: row.item_description,
        orderNo: row.order_no,
        decision: decisions.get(`purchase_line:${row.id}`) || null,
        suggestedCategory: rules.suggestCategory(row.item_description),
        reviewRequired: rules.isAmbiguous(row.item_description)
      }))
    ]
  };
}

async function assertSubject(subjectType, subjectId) {
  const sql = {
    expense_category: 'SELECT id FROM finance_expense_categories WHERE id = :id',
    daily_expense: `SELECT e.document_id AS id FROM finance_daily_expenses e WHERE e.document_id = :id AND e.scope = 'factory'`,
    purchase_line: `SELECT l.id FROM purchase_order_lines l
                    INNER JOIN purchase_orders o ON o.id = l.order_id
                    INNER JOIN purchase_requests r ON r.id = o.request_id
                    WHERE l.id = :id AND l.line_type = 'service' AND r.target_type = 'factory'`
  }[subjectType];
  const rows = await query(sql, { id: subjectId });
  if (!rows.length) throw new FactoryError('SUBJECT_NOT_FOUND', 'Sınıflandırılacak fabrika gideri bulunamadı.', 404);
}

async function subjectDates(subjectType, subjectId) {
  const sql = {
    expense_category: `SELECT DISTINCT DATE_FORMAT(d.occurred_on, '%Y-%m-%d') AS day
                       FROM finance_daily_expenses e INNER JOIN finance_documents d ON d.id = e.document_id
                       WHERE e.scope = 'factory' AND e.category_id = :id AND d.reversed_by_id IS NULL`,
    daily_expense: `SELECT DATE_FORMAT(d.occurred_on, '%Y-%m-%d') AS day FROM finance_documents d WHERE d.id = :id`,
    purchase_line: `SELECT DISTINCT DATE_FORMAT(b.posting_date, '%Y-%m-%d') AS day
                    FROM finance_supplier_bills b
                    WHERE b.external_doc_type = 'other' AND b.external_doc_no_normalized = CONCAT('POL-', :id)
                      AND b.status = 'posted'`
  }[subjectType];
  const rows = await query(sql, { id: subjectId });
  return rows.map((row) => row.day).filter(Boolean);
}

/** Kullanıcı kararı yalnız sınıflandırma tablosuna yazılır; kaynak kayıt değişmez. category null kararı kaldırır. */
async function setClassification(userId, body = {}, ipAddress = null) {
  const subjectType = String(body.subjectType || '').trim();
  const subjectId = Number(body.subjectId);
  const category = body.category == null || body.category === '' ? null : String(body.category).trim();
  const note = body.note == null ? null : String(body.note).trim().slice(0, 500) || null;
  if (!rules.SUBJECT_TYPES.includes(subjectType)) throw new FactoryError('VALIDATION', 'Geçersiz sınıflandırma konusu.', 400);
  if (!Number.isInteger(subjectId) || subjectId <= 0) throw new FactoryError('VALIDATION', 'Geçersiz kayıt.', 400);
  if (category != null && !rules.DECISIONS.includes(category)) throw new FactoryError('VALIDATION', 'Geçersiz gider kategorisi.', 400);
  await loadDecisions();
  await assertSubject(subjectType, subjectId);
  const before = await query(
    'SELECT overhead_category FROM factory_overhead_classifications WHERE subject_type = :subjectType AND subject_id = :subjectId',
    { subjectType, subjectId }
  );
  if ((before[0]?.overhead_category || null) !== category) {
    await assertFiscalOpen(await subjectDates(subjectType, subjectId), { entity: `overhead_classification_${subjectType}`, entityRef: subjectId });
  }
  if (category == null) {
    await query(
      'DELETE FROM factory_overhead_classifications WHERE subject_type = :subjectType AND subject_id = :subjectId',
      { subjectType, subjectId }
    );
  } else {
    await query(
      `INSERT INTO factory_overhead_classifications (subject_type, subject_id, overhead_category, note, decided_by)
       VALUES (:subjectType, :subjectId, :category, :note, :userId)
       ON DUPLICATE KEY UPDATE overhead_category = VALUES(overhead_category), note = VALUES(note), decided_by = VALUES(decided_by)`,
      { subjectType, subjectId, category, note, userId: userId || null }
    );
  }
  await logActivity({
    userId,
    action: 'FACTORY_OVERHEAD_CLASSIFIED',
    entityType: `factory_overhead_${subjectType}`,
    entityId: subjectId,
    moduleKey: 'factory',
    summary: `Fabrika genel gider sınıfı: ${subjectType} ${subjectId} → ${category || 'kaldırıldı'}`,
    metadata: { subjectType, subjectId, before: before[0]?.overhead_category || null, after: category, note },
    ipAddress
  });
  return { subjectType, subjectId, category, note };
}

module.exports = { monthPool, classificationSubjects, setClassification };
