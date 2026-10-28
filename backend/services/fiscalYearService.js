'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../config/db');
const { resolveMoneySettings } = require('./moneyService');
const { getProjectById, ProjectError } = require('./projectService');
const { projectLabor } = require('./projectLaborService');
const { expenseByMonth } = require('./projectExpenseService');
const { collectedByMonth, revenueByMonth, loadContractBases, asNumber } = require('./contractBase');
const { financeSummary, inParams, consumptionRows, adjustmentRows } = require('./projectFinanceService');
const { money, sumMoney } = require('./projectFx');
const { FactoryError } = require('./factoryService');
const distribution = require('./factoryOverheadDistributionService');
const { reconciliation } = require('./hrLaborService');
const detail = require('./factoryDetailService');

/**
 * Mali yıl = takvim yılı (1 Ocak – 31 Aralık). Açık yılın kaydı yoktur; yalnız kapanış fiscal_years'a yazılır.
 * Yıllık tutarlar mevcut proje hesaplarının aylara bölünmüş halidir; yeni maliyet hesabı yapılmaz.
 * Yıl sonucu = yıl içi tahsilat − yıl içi harcama. Başlangıçtan bugüne kâr sözleşme tabanı üzerinden kalır.
 * Stok düzeltme farkı oluşturulduğu aya yazılır. Fabrika işçiliği genel gider havuzunda olduğundan ayrıca eklenmez.
 */

const TOLERANCE = 0.005;
const FULL_FLAGS = {
  canViewContracts: true,
  canViewPayments: true,
  canViewSupply: true,
  canViewPurchaseCost: true,
  canViewStockCost: true,
  canViewLabor: true,
  canViewExpenses: true
};

function assertYear(input) {
  const year = Number(input);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new FactoryError('YEAR_INVALID', 'Yıl geçersiz.', 400);
  return year;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function yearBounds(year) {
  return { start: `${year}-01-01`, end: `${year}-12-31`, next: `${year + 1}-01-01` };
}

function period(year) {
  return { startDate: `${year}-01-01`, endDate: `${year}-12-31` };
}

function schemaPending(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR');
}

async function closedRows() {
  try {
    return await query(
      `SELECT fiscal_year, fingerprint, note, closed_by, DATE_FORMAT(closed_at, '%Y-%m-%d %H:%i:%s') AS closed_at,
              (SELECT COUNT(*) FROM fiscal_year_corrections c WHERE c.fiscal_year = f.fiscal_year) AS correction_count
       FROM fiscal_years f ORDER BY fiscal_year`
    );
  } catch (err) {
    if (schemaPending(err)) return null;
    throw err;
  }
}

function statusOf(row) {
  if (!row) return { status: 'open', closedAt: null, closedBy: null, note: null, correctionCount: 0 };
  return {
    status: 'closed',
    closedAt: row.closed_at,
    closedBy: row.closed_by == null ? null : Number(row.closed_by),
    note: row.note || null,
    correctionCount: Number(row.correction_count || 0)
  };
}

async function activityYears() {
  const rows = await query(
    `SELECT DISTINCT y FROM (
       SELECT YEAR(work_date) AS y FROM hr_attendance
       UNION SELECT YEAR(movement_date) FROM stock_movements
       UNION SELECT YEAR(occurred_on) FROM finance_documents
       UNION SELECT YEAR(received_on) FROM project_receipts
     ) years WHERE y IS NOT NULL`
  );
  return rows.map((row) => Number(row.y));
}

async function listYears({ today = todayIso() } = {}) {
  const closed = await closedRows();
  const current = Number(today.slice(0, 4));
  const years = new Set([current, ...(await activityYears()).filter((y) => y >= 2000 && y <= current)]);
  for (const row of closed || []) years.add(Number(row.fiscal_year));
  const byYear = new Map((closed || []).map((row) => [Number(row.fiscal_year), row]));
  return {
    schemaReady: closed != null,
    currentYear: current,
    years: [...years].sort((a, b) => b - a).map((year) => ({
      year,
      ...period(year),
      ended: today > yearBounds(year).end,
      ...statusOf(byYear.get(year))
    }))
  };
}

function emptyMonth() {
  return {
    revenue: 0,
    collected: 0,
    consumption: 0,
    uncosted: 0,
    adjustment: 0,
    labor: 0,
    laborEstimated: false,
    direct: 0,
    allocated: 0,
    expenseIncomplete: 0
  };
}

/**
 * Proje → ay → bileşen. Kaynaklar financeSummary ile aynıdır.
 * unrecognized: proje → kesin alacağı olmayan (dönemi bilinmeyen) sözleşme kalemi sayısı.
 */
async function monthlyComponents(projectIds) {
  const ids = projectIds.map(Number);
  const result = new Map(ids.map((id) => [id, new Map()]));
  if (!ids.length) return { months: result, unrecognized: new Map() };
  const slot = (projectId, month) => {
    const months = result.get(Number(projectId));
    if (!months || !month) return null;
    if (!months.has(month)) months.set(month, emptyMonth());
    return months.get(month);
  };
  const inList = inParams(ids);
  const [revenue, collected, consumption, adjustments, expenses, laborProjects] = await Promise.all([
    revenueByMonth(ids),
    collectedByMonth(ids),
    consumptionRows(inList, { byMonth: true }),
    adjustmentRows(inList, { byMonth: true }),
    expenseByMonth(ids),
    query(`SELECT DISTINCT project_id FROM hr_attendance WHERE project_id IN (${inList.sql})`, inList.params)
  ]);
  for (const row of revenue.rows) {
    const item = slot(row.projectId, row.month);
    if (item) item.revenue = money(item.revenue + row.revenueReporting);
  }
  for (const row of collected) {
    const item = slot(row.projectId, row.month);
    if (item) item.collected = money(item.collected + row.collectedReporting);
  }
  for (const row of consumption) {
    const item = slot(row.project_id, row.month_key);
    if (!item) continue;
    item.consumption = money(item.consumption + Number(row.consumption_reporting || 0));
    item.uncosted += Number(row.uncosted || 0);
  }
  for (const row of adjustments) {
    const item = slot(row.project_id, row.month_key);
    if (item) item.adjustment = money(item.adjustment + Number(row.adjustment_reporting || 0));
  }
  for (const [projectId, months] of expenses) {
    for (const [month, row] of months) {
      const item = slot(projectId, month);
      if (!item) continue;
      item.direct = money(item.direct + row.directReporting);
      item.allocated = money(item.allocated + row.allocatedReporting);
      item.expenseIncomplete += row.incompleteCount;
    }
  }
  for (const row of laborProjects) {
    const labor = await projectLabor(row.project_id);
    const lines = [
      ...labor.confirmed.map((line) => ({ ...line, estimated: false })),
      ...labor.estimated.filter((line) => line.normalShare != null).map((line) => ({ ...line, estimated: true }))
    ];
    for (const line of lines) {
      const item = slot(row.project_id, line.monthKey);
      if (!item) continue;
      item.labor = money(item.labor + sumMoney([line.normalShare, line.overtimeShare]));
      if (line.estimated) item.laborEstimated = true;
    }
  }
  return { months: result, unrecognized: revenue.unrecognized };
}

/**
 * Aylardan dönem toplamı; filter null ise tüm aylar (başlangıçtan bugüne).
 * Kâr = dönem geliri − dönem maliyeti. Dönemi bilinmeyen gelir kalemi varsa kâr hesaplanmaz.
 */
function aggregate(months, filter = null, unrecognized = 0) {
  const list = [...months.entries()].filter(([month]) => !filter || filter(month)).map(([, row]) => row);
  const uncosted = list.reduce((acc, row) => acc + row.uncosted, 0);
  const incomplete = list.reduce((acc, row) => acc + row.expenseIncomplete, 0);
  const sum = (key) => sumMoney(list.map((row) => row[key]));
  const consumption = uncosted > 0 ? null : money(sum('consumption') + sum('adjustment'));
  const direct = sum('direct');
  const allocated = sum('allocated');
  const general = money(direct + allocated);
  const labor = sum('labor');
  const expense = consumption == null || incomplete > 0 ? null : money(consumption + labor + general);
  const revenue = sum('revenue');
  return {
    activity: list.length > 0,
    revenueReporting: revenue,
    revenueUnrecognized: unrecognized,
    collectedReporting: sum('collected'),
    consumptionReporting: consumption,
    consumptionUncosted: uncosted,
    consumptionSumReporting: money(sum('consumption') + sum('adjustment')),
    laborReporting: labor,
    laborHasEstimate: list.some((row) => row.laborEstimated),
    directExpenseReporting: direct,
    allocatedExpenseReporting: allocated,
    generalExpenseReporting: general,
    generalExpenseIncomplete: incomplete,
    expenseReporting: expense,
    profitReporting: expense == null || unrecognized > 0 ? null : money(revenue - expense)
  };
}

function visibility(flags) {
  const show = {
    contracts: Boolean(flags.canViewContracts),
    payments: Boolean(flags.canViewPayments),
    consumption: Boolean(flags.canViewSupply && flags.canViewStockCost),
    labor: Boolean(flags.canViewLabor),
    generalExpenses: Boolean(flags.canViewExpenses)
  };
  show.expense = show.consumption && show.labor && show.generalExpenses;
  show.profit = show.expense && show.contracts;
  return show;
}

function gateYear(values, show) {
  return {
    revenueReporting: show.contracts ? values.revenueReporting : null,
    revenueUnrecognized: show.contracts ? values.revenueUnrecognized : null,
    collectedReporting: show.payments ? values.collectedReporting : null,
    consumptionReporting: show.consumption ? values.consumptionReporting : null,
    consumptionUncosted: show.consumption ? values.consumptionUncosted : null,
    laborReporting: show.labor ? values.laborReporting : null,
    laborHasEstimate: show.labor ? values.laborHasEstimate : null,
    directExpenseReporting: show.generalExpenses ? values.directExpenseReporting : null,
    allocatedExpenseReporting: show.generalExpenses ? values.allocatedExpenseReporting : null,
    generalExpenseReporting: show.generalExpenses ? values.generalExpenseReporting : null,
    generalExpenseIncomplete: show.generalExpenses ? values.generalExpenseIncomplete : null,
    expenseReporting: show.expense ? values.expenseReporting : null,
    profitReporting: show.profit ? values.profitReporting : null
  };
}

function gateLifetime(item, show) {
  return {
    contractReporting: show.contracts ? item.contractReporting : null,
    collectedReporting: show.payments ? item.collectedReporting : null,
    consumptionReporting: show.consumption ? item.consumptionReporting : null,
    laborReporting: show.labor ? item.laborReporting : null,
    generalExpenseReporting: show.generalExpenses ? item.generalExpenseReporting : null,
    expenseReporting: show.expense ? item.expenseReporting : null,
    profitReporting: show.profit ? item.profitReporting : null
  };
}

function inYear(year) {
  const prefix = `${year}-`;
  return (month) => month.startsWith(prefix);
}

function differs(a, b) {
  return Math.abs(Number(a || 0) - Number(b || 0)) > TOLERANCE;
}

/** Başlangıçtan bugüne (financeSummary) ile tüm ayların toplamı eşit olmalı; aksi halde yıl bölmesi güvenilmez. */
function reconcileProject(item, all, unrecognized = 0) {
  const pairs = [
    ['collected', item.collectedReporting, all.collectedReporting],
    ['labor', item.laborReporting, all.laborReporting],
    ['directExpense', item.directExpenseReporting, all.directExpenseReporting],
    ['allocatedExpense', item.allocatedExpenseReporting, all.allocatedExpenseReporting]
  ];
  if (item.consumptionReporting != null) pairs.push(['consumption', item.consumptionReporting, all.consumptionSumReporting]);
  if (!unrecognized) pairs.push(['revenue', item.contractReporting, all.revenueReporting]);
  return pairs
    .filter(([, ltd, sum]) => differs(ltd, sum))
    .map(([component, ltd, sum]) => ({ projectId: item.id, projectCode: item.projectCode, component, lifetimeReporting: ltd, monthsReporting: sum }));
}

async function computeYear(year) {
  const ltd = await financeSummary({ status: 'all', flags: FULL_FLAGS });
  const monthly = await monthlyComponents(ltd.projects.map((item) => item.id));
  const filter = inYear(year);
  const projects = ltd.projects.map((item) => {
    const months = monthly.months.get(Number(item.id)) || new Map();
    const unrecognized = monthly.unrecognized.get(Number(item.id)) || 0;
    const all = aggregate(months, null, unrecognized);
    const yearValues = aggregate(months, filter, unrecognized);
    return { item, year: yearValues, mismatches: reconcileProject(item, all, unrecognized) };
  });
  return { reportingCurrency: ltd.reportingCurrency, projects };
}

function yearTotals(rows) {
  const pick = (key) => rows.map((row) => row.year[key]);
  const nullable = (key) => (pick(key).some((value) => value == null) ? null : sumMoney(pick(key)));
  return {
    projectCount: rows.length,
    revenueReporting: sumMoney(pick('revenueReporting')),
    revenueUnrecognized: rows.reduce((acc, row) => acc + row.year.revenueUnrecognized, 0),
    collectedReporting: sumMoney(pick('collectedReporting')),
    consumptionReporting: nullable('consumptionReporting'),
    laborReporting: sumMoney(pick('laborReporting')),
    directExpenseReporting: sumMoney(pick('directExpenseReporting')),
    allocatedExpenseReporting: sumMoney(pick('allocatedExpenseReporting')),
    generalExpenseReporting: sumMoney(pick('generalExpenseReporting')),
    consumptionUncosted: rows.reduce((acc, row) => acc + row.year.consumptionUncosted, 0),
    generalExpenseIncomplete: rows.reduce((acc, row) => acc + row.year.generalExpenseIncomplete, 0),
    laborHasEstimate: rows.some((row) => row.year.laborHasEstimate),
    expenseReporting: nullable('expenseReporting'),
    profitReporting: nullable('profitReporting')
  };
}

const INTERNAL_DOC_TYPES = ['opening', 'transfer', 'card_load', 'fx_exchange', 'reversal'];

/**
 * Şirket nakit akışı: yıl içindeki gerçek giriş/çıkış hareketleri, para birimi bazında (kur tahmini yok).
 * İç virmanlar ve açılış hariç; iptaller kendi yılında ters hareket olarak sayılır.
 */
async function cashFlow(year) {
  const { start, next } = yearBounds(year);
  const rows = await query(
    `SELECT m.currency_code AS currency, m.direction, SUM(m.amount) AS amount
     FROM finance_movements m
     INNER JOIN finance_documents d ON d.id = m.document_id
     LEFT JOIN finance_documents src ON src.id = d.source_document_id
     WHERE d.occurred_on >= :start AND d.occurred_on < :next
       AND (d.doc_type NOT IN (:internal)
         OR (d.doc_type = 'reversal' AND src.doc_type NOT IN (:internal)))
     GROUP BY m.currency_code, m.direction
     ORDER BY m.currency_code`,
    { start, next, internal: INTERNAL_DOC_TYPES }
  );
  const byCurrency = new Map();
  for (const row of rows) {
    const item = byCurrency.get(row.currency) || { currencyCode: row.currency, inAmount: 0, outAmount: 0 };
    if (row.direction === 'in') item.inAmount = money(item.inAmount + Number(row.amount || 0));
    else item.outAmount = money(item.outAmount + Number(row.amount || 0));
    byCurrency.set(row.currency, item);
  }
  return [...byCurrency.values()].map((item) => ({ ...item, netAmount: money(item.inAmount - item.outAmount) }));
}

async function yearStatus(year) {
  const closed = await closedRows();
  return { schemaReady: closed != null, ...statusOf((closed || []).find((row) => Number(row.fiscal_year) === year)) };
}

async function report(yearInput, { flags = {}, factoryFlags = {}, canCashFlow = false, today = todayIso() } = {}) {
  const year = assertYear(yearInput);
  const show = visibility(flags);
  const computed = await computeYear(year);
  const active = computed.projects.filter((row) => row.year.activity);
  const totals = yearTotals(active);
  const factory = await detail.yearSummary(year, { ...factoryFlags, canStock: false, canStockCost: false, today: today > `${year}-12-31` ? `${year}-12-31` : today });
  return {
    year,
    ...period(year),
    ended: today > yearBounds(year).end,
    ...(await yearStatus(year)),
    reportingCurrency: computed.reportingCurrency,
    visible: show,
    totals: { projectCount: totals.projectCount, ...gateYear(totals, show) },
    projects: active.map((row) => ({
      id: row.item.id,
      projectCode: row.item.projectCode,
      projectName: row.item.projectName,
      status: row.item.status,
      year: gateYear(row.year, show),
      lifetime: gateLifetime(row.item, show)
    })),
    cashFlow: canCashFlow ? await cashFlow(year) : null,
    factory: { months: factory.months, totals: factory.totals }
  };
}

async function projectYear(projectId, yearInput, flags = {}) {
  const year = assertYear(yearInput);
  const id = Number(projectId);
  const project = await getProjectById(id);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  const show = visibility(flags);
  const monthly = await monthlyComponents([id]);
  const months = monthly.months.get(id) || new Map();
  const unrecognized = monthly.unrecognized.get(id) || 0;
  const all = aggregate(months, null, unrecognized);
  const yearValues = aggregate(months, inYear(year), unrecognized);
  const contract = sumMoney((await loadContractBases({ projectIds: [id] })).map((line) => asNumber(line.baseReporting)));
  const lifetime = {
    contractReporting: contract,
    collectedReporting: all.collectedReporting,
    consumptionReporting: all.consumptionReporting,
    laborReporting: all.laborReporting,
    generalExpenseReporting: all.generalExpenseReporting,
    expenseReporting: all.expenseReporting,
    profitReporting: all.expenseReporting == null ? null : money(contract - all.expenseReporting)
  };
  const years = [...new Set([...months.keys()].map((month) => Number(month.slice(0, 4))))].sort((a, b) => b - a);
  return {
    projectId: id,
    year,
    ...period(year),
    ...(await yearStatus(year)),
    reportingCurrency: (await resolveMoneySettings()).reportingCurrencyCode,
    activityYears: years,
    visible: show,
    yearValues: gateYear(yearValues, show),
    lifetime: gateLifetime(lifetime, show)
  };
}

function monthKeys(year) {
  return Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
}

async function payrollChecks(year) {
  const { start, next } = yearBounds(year);
  const months = (await query(
    `SELECT DISTINCT DATE_FORMAT(work_date, '%Y-%m') AS month_key FROM hr_attendance
     WHERE work_date >= :start AND work_date < :next ORDER BY month_key`,
    { start, next }
  )).map((row) => row.month_key);
  if (!months.length) return { notLocked: [], unbalanced: [] };
  const periods = new Map((await query(
    `SELECT month_key, status FROM hr_payroll_periods WHERE month_key IN (${months.map(() => '?').join(',')})`,
    months
  )).map((row) => [row.month_key, row.status]));
  const notLocked = months.filter((month) => !periods.has(month) || periods.get(month) === 'open');
  const unbalanced = [];
  for (const month of months.filter((m) => !notLocked.includes(m))) {
    const rec = await reconciliation(month);
    if (!rec.balanced || Number(rec.incompleteDays || 0) > 0) {
      unbalanced.push({ monthKey: month, differenceReporting: rec.difference, incompleteDays: Number(rec.incompleteDays || 0) });
    }
  }
  return { notLocked, unbalanced };
}

async function overheadChecks(year, today) {
  const pending = [];
  const missing = [];
  const changed = [];
  const distributed = [];
  for (const monthKey of monthKeys(year)) {
    let preview;
    try {
      preview = await distribution.buildPreview(undefined, monthKey, { today });
    } catch (err) {
      if (err instanceof FactoryError && err.code === 'DISTRIBUTION_SCHEMA_PENDING') return { schemaPending: true, pending, missing, changed, distributed };
      throw err;
    }
    if (preview.pool.pendingCount > 0) pending.push({ monthKey, count: preview.pool.pendingCount, byStatus: preview.pool.byStatus });
    const hasPool = preview.pool.readyCount > 0 || preview.pool.pendingCount > 0;
    if (preview.state === 'locked_source_changed') changed.push({ monthKey, distributionId: preview.distribution.id });
    if (!preview.distribution && hasPool) missing.push({ monthKey, blockers: preview.blockers.map((b) => b.code) });
    if (preview.distribution) {
      const lines = sumMoney(preview.distribution.lines.map((line) => Number(line.amountReporting)));
      distributed.push({ monthKey, poolReporting: preview.distribution.poolReporting, linesReporting: lines });
    }
  }
  return { schemaPending: false, pending, missing, changed, distributed };
}

async function countRow(sql, params) {
  const rows = await query(sql, params);
  return Number(rows[0]?.n || 0);
}

function fingerprintOf(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function buildClosing(year, today) {
  const { start, next, end } = yearBounds(year);
  const status = await yearStatus(year);
  const checks = [];
  const add = (code, ok, extra = {}) => checks.push({ code, ok, ...extra });
  add('SCHEMA_READY', status.schemaReady);
  add('YEAR_ENDED', today > end, { endDate: end });
  add('NOT_CLOSED', status.status !== 'closed');

  const payroll = await payrollChecks(year);
  add('PAYROLL_LOCKED', !payroll.notLocked.length, { months: payroll.notLocked });
  add('LABOR_RECONCILED', !payroll.unbalanced.length, { months: payroll.unbalanced });

  const overhead = await overheadChecks(year, today);
  add('OVERHEAD_CLASSIFIED', !overhead.schemaPending && !overhead.pending.length, { months: overhead.pending });
  add('DISTRIBUTIONS_COMPLETE', !overhead.schemaPending && !overhead.missing.length, { months: overhead.missing });
  add('DISTRIBUTIONS_CURRENT', !overhead.changed.length, { months: overhead.changed });

  const reporting = (await resolveMoneySettings()).reportingCurrencyCode;
  const fxMissing = await countRow(
    `SELECT COUNT(*) AS n FROM finance_daily_expenses e
     INNER JOIN finance_documents d ON d.id = e.document_id
     WHERE e.scope = 'project' AND d.reversed_by_id IS NULL
       AND d.occurred_on >= :start AND d.occurred_on < :next
       AND (e.amount_reporting_locked IS NULL OR e.reporting_currency_code <> :reporting)`,
    { start, next, reporting }
  );
  add('EXPENSE_FX_LOCKED', fxMissing === 0, { count: fxMissing });
  const uncosted = await countRow(
    `SELECT COUNT(*) AS n FROM stock_movements
     WHERE movement_type IN ('PROJECT_ISSUE_OUT', 'PROJECT_RETURN_IN')
       AND movement_date >= :start AND movement_date < :next
       AND (cost_complete_reporting <> 1 OR COALESCE(cost_stale, 0) = 1)`,
    { start, next }
  );
  add('STOCK_COST_COMPLETE', uncosted === 0, { count: uncosted });

  const computed = await computeYear(year);
  const mismatches = computed.projects.flatMap((row) => row.mismatches);
  const distributionGaps = overhead.distributed.filter((row) => differs(row.poolReporting, row.linesReporting));
  add('RECONCILED', !mismatches.length && !distributionGaps.length, { projects: mismatches, distributions: distributionGaps });

  const active = computed.projects.filter((row) => row.year.activity);
  const totals = yearTotals(active);
  const projects = active.map((row) => ({ id: row.item.id, projectCode: row.item.projectCode, year: row.year }));
  add('REVENUE_RECOGNIZED', totals.revenueUnrecognized === 0, { blocking: false, count: totals.revenueUnrecognized });
  const blockers = checks.filter((check) => !check.ok && check.blocking !== false).map((check) => check.code);
  const fingerprint = fingerprintOf({ year, checks, totals, projects });
  return { year, ...yearBounds(year), status, reportingCurrency: computed.reportingCurrency, checks, blockers, totals, projects, fingerprint };
}

const AMOUNT_KEYS = ['months', 'projects', 'distributions'];

/** Yetkisiz kullanıcıya tutar dönmez; kontrol durumları ve kodlar kalır. */
async function closingPreview(yearInput, { flags = {}, today = todayIso() } = {}) {
  const year = assertYear(yearInput);
  const preview = await buildClosing(year, today);
  const show = visibility(flags);
  const amounts = show.expense && show.payments;
  return {
    year: preview.year,
    startDate: preview.start,
    endDate: preview.end,
    ...preview.status,
    reportingCurrency: preview.reportingCurrency,
    checks: preview.checks.map((check) => {
      if (amounts) return check;
      const copy = { ...check };
      for (const key of AMOUNT_KEYS) {
        if (Array.isArray(copy[key])) copy[key] = copy[key].map((row) => ({ monthKey: row.monthKey, projectCode: row.projectCode, component: row.component }));
      }
      return copy;
    }),
    blockers: preview.blockers,
    canClose: preview.blockers.length === 0,
    totals: { projectCount: preview.totals.projectCount, ...gateYear(preview.totals, show) },
    fingerprint: preview.fingerprint
  };
}

async function close(userId, yearInput, body = {}, { today = todayIso(), ipAddress = null } = {}) {
  const year = assertYear(yearInput);
  const note = body.note == null ? null : String(body.note).trim().slice(0, 500) || null;
  const preview = await buildClosing(year, today);
  if (preview.blockers.length) {
    const err = new FactoryError('FISCAL_CLOSE_BLOCKED', 'Mali yıl kapanışı engellendi. Kontrolleri tamamlayın.', 409);
    err.blockers = preview.blockers;
    err.fingerprint = preview.fingerprint;
    throw err;
  }
  if (!body.expectedFingerprint || body.expectedFingerprint !== preview.fingerprint) {
    const err = new FactoryError('FISCAL_PREVIEW_CHANGED', 'Önizleme değişti. Kapanış önizlemesini yenileyin.', 409);
    err.fingerprint = preview.fingerprint;
    throw err;
  }
  const summary = { checks: preview.checks, totals: preview.totals, projects: preview.projects };
  try {
    return await withTransaction(async (conn) => {
      const [existing] = await conn.query('SELECT id FROM fiscal_years WHERE fiscal_year = ? FOR UPDATE', [year]);
      if (existing.length) throw new FactoryError('FISCAL_YEAR_ALREADY_CLOSED', 'Bu mali yıl zaten kapalı.', 409);
      const [result] = await conn.query(
        `INSERT INTO fiscal_years (fiscal_year, start_date, end_date, status, reporting_currency_code, fingerprint, summary_json, note, closed_by)
         VALUES (?, ?, ?, 'closed', ?, ?, ?, ?, ?)`,
        [year, preview.start, preview.end, preview.reportingCurrency, preview.fingerprint, JSON.stringify(summary), note, userId || null]
      );
      await conn.query(
        `INSERT INTO activity_logs (user_id, action, entity_type, entity_id, module_key, summary, metadata, ip_address)
         VALUES (?, 'FISCAL_YEAR_CLOSED', 'fiscal_year', ?, 'factory', ?, ?, ?)`,
        [userId || null, result.insertId, `${year} mali yılı kapandı`, JSON.stringify({ year, fingerprint: preview.fingerprint, note }), ipAddress]
      );
      return { year, status: 'closed', id: Number(result.insertId), fingerprint: preview.fingerprint };
    });
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') throw new FactoryError('FISCAL_YEAR_ALREADY_CLOSED', 'Bu mali yıl zaten kapalı.', 409);
    throw err;
  }
}

async function corrections(yearInput) {
  const year = assertYear(yearInput);
  try {
    const rows = await query(
      `SELECT c.id, c.entity, c.entity_ref, c.affected_dates, c.reason, c.user_id, u.full_name, c.request_path,
              DATE_FORMAT(c.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM fiscal_year_corrections c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE c.fiscal_year = ?
       ORDER BY c.id DESC`,
      [year]
    );
    return {
      year,
      items: rows.map((row) => ({
        id: Number(row.id),
        entity: row.entity,
        entityRef: row.entity_ref,
        affectedDates: typeof row.affected_dates === 'string' ? JSON.parse(row.affected_dates) : row.affected_dates,
        reason: row.reason,
        userId: row.user_id == null ? null : Number(row.user_id),
        userName: row.full_name || null,
        requestPath: row.request_path,
        createdAt: row.created_at
      }))
    };
  } catch (err) {
    if (schemaPending(err)) return { year, items: [] };
    throw err;
  }
}

module.exports = {
  listYears,
  report,
  projectYear,
  closingPreview,
  close,
  corrections,
  monthlyComponents,
  aggregate,
  FiscalYearError: FactoryError
};
