'use strict';

const { query } = require('../config/db');
const { getProjectById, ProjectError } = require('./projectService');
const { resolveMoneySettings } = require('./moneyService');
const { money, sumMoney } = require('./projectFx');
const { lockedDistributions, distributionSources } = require('./factoryOverheadDistributionStore');

function inParams(ids, prefix = 'p') {
  return {
    sql: ids.map((_, i) => `:${prefix}${i}`).join(','),
    params: Object.fromEntries(ids.map((id, i) => [`${prefix}${i}`, id]))
  };
}

async function directRows(projectIds, reportingCurrency) {
  if (!projectIds.length) return [];
  const list = inParams(projectIds);
  return query(
    `SELECT e.project_id,
            SUM(CASE WHEN e.reporting_currency_code = :reporting THEN e.amount_reporting_locked ELSE 0 END) AS total_reporting,
            SUM(CASE WHEN e.amount_reporting_locked IS NULL OR e.reporting_currency_code <> :reporting THEN 1 ELSE 0 END) AS incomplete_count
     FROM finance_daily_expenses e
     INNER JOIN finance_documents d ON d.id = e.document_id
     WHERE e.scope = 'project'
       AND e.project_id IN (${list.sql})
       AND d.reversed_by_id IS NULL
     GROUP BY e.project_id`,
    { ...list.params, reporting: reportingCurrency }
  );
}

async function allocationData(reportingCurrency) {
  const [factory, work, weights] = await Promise.all([
    query(
      `SELECT pooled.month_key,
              SUM(pooled.amount_reporting) AS total_reporting,
              SUM(pooled.incomplete) AS incomplete_count
       FROM (
         SELECT DATE_FORMAT(d.occurred_on, '%Y-%m') AS month_key,
                CASE WHEN e.reporting_currency_code = :reporting THEN e.amount_reporting_locked ELSE 0 END AS amount_reporting,
                CASE WHEN e.amount_reporting_locked IS NULL OR e.reporting_currency_code <> :reporting THEN 1 ELSE 0 END AS incomplete
         FROM finance_daily_expenses e
         INNER JOIN finance_documents d ON d.id = e.document_id
         WHERE e.scope = 'factory' AND d.reversed_by_id IS NULL
         UNION ALL
         SELECT DATE_FORMAT(d.occurred_on, '%Y-%m') AS month_key,
                CASE WHEN fx.reporting_currency_code = :reporting THEN fx.commission_reporting_locked ELSE 0 END AS amount_reporting,
                CASE WHEN fx.commission_reporting_locked IS NULL OR fx.reporting_currency_code <> :reporting THEN 1 ELSE 0 END AS incomplete
         FROM finance_fx_details fx
         INNER JOIN finance_documents d ON d.id = fx.document_id
         INNER JOIN finance_movements m ON m.document_id = d.id AND m.direction = 'in'
         INNER JOIN finance_accounts a ON a.id = m.account_id AND a.account_type = 'cash'
         WHERE fx.commission_amount > 0 AND d.reversed_by_id IS NULL
       ) pooled
       GROUP BY pooled.month_key
       ORDER BY month_key`,
      { reporting: reportingCurrency }
    ),
    query(
      `SELECT DISTINCT activity.month_key, activity.project_id
       FROM (
         SELECT DATE_FORMAT(a.work_date, '%Y-%m') AS month_key, a.project_id
         FROM hr_attendance a WHERE a.project_id IS NOT NULL
         UNION
         SELECT DATE_FORMAT(s.movement_date, '%Y-%m') AS month_key, s.consumer_project_id AS project_id
         FROM stock_movements s
         WHERE s.movement_type = 'PROJECT_ISSUE_OUT' AND s.consumer_project_id IS NOT NULL
         UNION
         SELECT DATE_FORMAT(d.occurred_on, '%Y-%m') AS month_key, e.project_id
         FROM finance_daily_expenses e
         INNER JOIN finance_documents d ON d.id = e.document_id
         WHERE e.scope = 'project' AND e.project_id IS NOT NULL AND d.reversed_by_id IS NULL
       ) activity
       INNER JOIN projects p ON p.id = activity.project_id
       WHERE p.status <> 'draft'
         AND (p.archived_at IS NULL AND p.status <> 'archived'
           OR activity.month_key <= DATE_FORMAT(p.archived_at, '%Y-%m'))`
    ),
    query(
      `SELECT p.id AS project_id, COALESCE(SUM(l.amount_reporting_locked), 0) AS weight_reporting
       FROM projects p
       LEFT JOIN project_contracts c ON c.project_id = p.id
       LEFT JOIN project_contract_lines l ON l.contract_id = c.id
       WHERE p.status <> 'draft'
       GROUP BY p.id`
    )
  ]);
  const distributions = await lockedDistributions(reportingCurrency);
  return { factory, work, weights, distributions };
}

/** Kilitli dağıtımı olan ayda eski canlı paylaştırma yerine kayıtlı dağıtım satırları kullanılır. */
function allocatedByProject({ factory, work, weights, distributions = [] }) {
  const replaced = new Set(distributions.filter((item) => item.replacesLegacy).map((item) => item.month));
  const weightMap = new Map(weights.map((row) => [Number(row.project_id), Number(row.weight_reporting || 0)]));
  const projectsByMonth = new Map();
  for (const row of work) {
    if (!projectsByMonth.has(row.month_key)) projectsByMonth.set(row.month_key, []);
    projectsByMonth.get(row.month_key).push(Number(row.project_id));
  }
  const byProject = new Map();
  const incompleteByProject = new Map();
  const months = [];
  for (const row of factory) {
    if (replaced.has(row.month_key)) continue;
    const candidates = (projectsByMonth.get(row.month_key) || [])
      .map((projectId) => ({ projectId, weight: weightMap.get(projectId) || 0 }))
      .filter((item) => item.weight > 0)
      .sort((a, b) => a.projectId - b.projectId);
    const denominator = sumMoney(candidates.map((item) => item.weight));
    const total = money(Number(row.total_reporting || 0));
    const incomplete = Number(row.incomplete_count || 0);
    const allocations = [];
    let assigned = 0;
    candidates.forEach((item, index) => {
      const amount = index === candidates.length - 1
        ? money(total - assigned)
        : money(total * item.weight / denominator);
      assigned = money(assigned + amount);
      allocations.push({ projectId: item.projectId, amount });
      byProject.set(item.projectId, money((byProject.get(item.projectId) || 0) + amount));
      if (incomplete > 0) {
        incompleteByProject.set(item.projectId, (incompleteByProject.get(item.projectId) || 0) + incomplete);
      }
    });
    months.push({
      month: row.month_key,
      basis: 'legacy',
      totalReporting: total,
      incompleteCount: incomplete,
      denominatorReporting: denominator,
      allocations
    });
  }
  for (const item of distributions) {
    const allocations = item.lines.map((line) => ({ projectId: line.projectId, amount: Number(line.amountReporting) }));
    for (const line of allocations) {
      byProject.set(line.projectId, money((byProject.get(line.projectId) || 0) + line.amount));
    }
    months.push({
      month: item.month,
      basis: 'distribution',
      distributionId: item.distributionId,
      totalReporting: Number(item.poolReporting),
      incompleteCount: 0,
      allocations
    });
  }
  months.sort((a, b) => (a.month === b.month ? (a.distributionId || 0) - (b.distributionId || 0) : a.month.localeCompare(b.month)));
  return { byProject, incompleteByProject, months };
}

/** Önizleme için: dağıtım kaydı yok sayılarak eski yöntemin o aya yazdığı proje payları. */
async function legacyMonthAllocation(monthKey, reportingCurrency) {
  const data = await allocationData(reportingCurrency);
  const month = allocatedByProject({ ...data, distributions: [] }).months.find((item) => item.month === monthKey);
  return month || null;
}

async function expenseSummary(projectIds) {
  const moneySettings = await resolveMoneySettings();
  const reporting = moneySettings.reportingCurrencyCode;
  const [direct, allocation] = await Promise.all([
    directRows(projectIds, reporting),
    allocationData(reporting).then(allocatedByProject)
  ]);
  const directMap = new Map(direct.map((row) => [Number(row.project_id), row]));
  return new Map(projectIds.map((projectId) => {
    const row = directMap.get(Number(projectId));
    const directReporting = money(Number(row?.total_reporting || 0));
    const allocatedReporting = money(Number(allocation.byProject.get(Number(projectId)) || 0));
    return [Number(projectId), {
      directReporting,
      allocatedReporting,
      totalReporting: money(directReporting + allocatedReporting),
      incompleteCount: Number(row?.incomplete_count || 0)
        + Number(allocation.incompleteByProject.get(Number(projectId)) || 0)
    }];
  }));
}

/** expenseSummary ile aynı kaynak ve kurallar; tutarlar aylara bölünür (doğrudan gider belge tarihi, dağıtım ayı). */
async function expenseByMonth(projectIds) {
  const result = new Map(projectIds.map((projectId) => [Number(projectId), new Map()]));
  if (!projectIds.length) return result;
  const reporting = (await resolveMoneySettings()).reportingCurrencyCode;
  const list = inParams(projectIds);
  const [direct, allocation] = await Promise.all([
    query(
      `SELECT e.project_id, DATE_FORMAT(d.occurred_on, '%Y-%m') AS month_key,
              SUM(CASE WHEN e.reporting_currency_code = :reporting THEN e.amount_reporting_locked ELSE 0 END) AS total_reporting,
              SUM(CASE WHEN e.amount_reporting_locked IS NULL OR e.reporting_currency_code <> :reporting THEN 1 ELSE 0 END) AS incomplete_count
       FROM finance_daily_expenses e
       INNER JOIN finance_documents d ON d.id = e.document_id
       WHERE e.scope = 'project'
         AND e.project_id IN (${list.sql})
         AND d.reversed_by_id IS NULL
       GROUP BY e.project_id, month_key`,
      { ...list.params, reporting }
    ),
    allocationData(reporting).then(allocatedByProject)
  ]);
  const slot = (projectId, month) => {
    const months = result.get(Number(projectId));
    if (!months) return null;
    if (!months.has(month)) months.set(month, { directReporting: 0, allocatedReporting: 0, incompleteCount: 0 });
    return months.get(month);
  };
  for (const row of direct) {
    const item = slot(row.project_id, row.month_key);
    item.directReporting = money(item.directReporting + Number(row.total_reporting || 0));
    item.incompleteCount += Number(row.incomplete_count || 0);
  }
  for (const month of allocation.months) {
    for (const entry of month.allocations) {
      const item = slot(entry.projectId, month.month);
      if (!item) continue;
      item.allocatedReporting = money(item.allocatedReporting + entry.amount);
      if (month.incompleteCount > 0) item.incompleteCount += month.incompleteCount;
    }
  }
  return result;
}

async function factorySourceLines(reportingCurrency) {
  return query(
    `SELECT source_kind, document_id, document_no, occurred_on, month_key,
            amount, currency_code, amount_reporting, category_name, expense_name, payee_name
     FROM (
       SELECT 'expense' AS source_kind,
              d.id AS document_id,
              d.document_no,
              DATE_FORMAT(d.occurred_on, '%Y-%m-%d') AS occurred_on,
              DATE_FORMAT(d.occurred_on, '%Y-%m') AS month_key,
              d.amount AS amount,
              d.currency_code AS currency_code,
              CASE WHEN e.reporting_currency_code = :reporting THEN e.amount_reporting_locked ELSE 0 END AS amount_reporting,
              c.name AS category_name,
              e.expense_name,
              e.payee_name
       FROM finance_daily_expenses e
       INNER JOIN finance_documents d ON d.id = e.document_id
       INNER JOIN finance_expense_categories c ON c.id = e.category_id
       WHERE e.scope = 'factory' AND d.reversed_by_id IS NULL
       UNION ALL
       SELECT 'fx' AS source_kind,
              d.id AS document_id,
              d.document_no,
              DATE_FORMAT(d.occurred_on, '%Y-%m-%d') AS occurred_on,
              DATE_FORMAT(d.occurred_on, '%Y-%m') AS month_key,
              fx.commission_amount AS amount,
              fx.target_currency AS currency_code,
              CASE WHEN fx.reporting_currency_code = :reporting THEN fx.commission_reporting_locked ELSE 0 END AS amount_reporting,
              NULL AS category_name,
              NULL AS expense_name,
              NULL AS payee_name
       FROM finance_fx_details fx
       INNER JOIN finance_documents d ON d.id = fx.document_id
       INNER JOIN finance_movements m ON m.document_id = d.id AND m.direction = 'in'
       INNER JOIN finance_accounts a ON a.id = m.account_id AND a.account_type = 'cash'
       WHERE fx.commission_amount > 0 AND d.reversed_by_id IS NULL
     ) sources
     ORDER BY occurred_on, document_id`,
    { reporting: reportingCurrency }
  );
}

function lineShares(total, lines) {
  const shares = new Map(lines.map((line) => [line.documentId, 0]));
  const positive = lines.filter((line) => line.amountReporting > 0);
  if (!positive.length || !(total > 0)) return shares;
  const pool = sumMoney(positive.map((line) => line.amountReporting));
  if (!(pool > 0)) return shares;
  let assigned = 0;
  positive.forEach((line, index) => {
    const share = index === positive.length - 1
      ? money(total - assigned)
      : money(total * line.amountReporting / pool);
    assigned = money(assigned + share);
    shares.set(line.documentId, share);
  });
  return shares;
}

function mapSourceLine(row) {
  return {
    documentId: Number(row.document_id),
    documentNo: row.document_no,
    sourceKind: row.source_kind,
    occurredOn: row.occurred_on,
    month: row.month_key,
    amount: Number(row.amount),
    currencyCode: row.currency_code,
    amountReporting: money(Number(row.amount_reporting || 0)),
    categoryName: row.category_name || '',
    expenseName: row.expense_name || '',
    payeeName: row.payee_name || ''
  };
}

async function projectExpenses(projectId) {
  const id = Number(projectId);
  const project = await getProjectById(id);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  const settings = await resolveMoneySettings();
  const rows = await query(
    `SELECT d.id AS document_id, d.occurred_on, d.amount, d.currency_code,
            e.amount_reporting_locked, e.reporting_currency_code,
            c.name AS category_name, e.expense_name, e.payee_name
     FROM finance_daily_expenses e
     INNER JOIN finance_documents d ON d.id = e.document_id
     INNER JOIN finance_expense_categories c ON c.id = e.category_id
     WHERE e.scope = 'project' AND e.project_id = :projectId AND d.reversed_by_id IS NULL
     ORDER BY d.occurred_on DESC, d.id DESC`,
    { projectId: id }
  );
  const [allocation, sources] = await Promise.all([
    allocationData(settings.reportingCurrencyCode).then(allocatedByProject),
    factorySourceLines(settings.reportingCurrencyCode).then((sourceRows) => sourceRows.map(mapSourceLine))
  ]);
  const sourcesByMonth = new Map();
  for (const line of sources) {
    if (!sourcesByMonth.has(line.month)) sourcesByMonth.set(line.month, []);
    sourcesByMonth.get(line.month).push(line);
  }
  const distributionIds = allocation.months
    .filter((month) => month.basis === 'distribution' && month.allocations.some((entry) => entry.projectId === id))
    .map((month) => month.distributionId);
  const sourcesByDistribution = new Map();
  for (const row of await distributionSources(distributionIds)) {
    const key = Number(row.distribution_id);
    if (!sourcesByDistribution.has(key)) sourcesByDistribution.set(key, []);
    sourcesByDistribution.get(key).push({
      documentId: row.source_key,
      documentNo: row.source_document_no,
      sourceKind: row.source_kind,
      occurredOn: row.occurred_on,
      amount: Number(row.amount),
      currencyCode: row.currency_code,
      amountReporting: money(Number(row.amount_reporting || 0)),
      categoryName: row.category || '',
      expenseName: row.description || '',
      payeeName: ''
    });
  }
  const allocatedMonths = allocation.months
    .map((month) => {
      const item = month.allocations.find((entry) => entry.projectId === id);
      if (!item) return null;
      const isDistribution = month.basis === 'distribution';
      const lines = isDistribution ? sourcesByDistribution.get(month.distributionId) || [] : sourcesByMonth.get(month.month) || [];
      const shares = lineShares(item.amount, lines);
      return {
        ...(isDistribution ? { basis: 'distribution', distributionId: month.distributionId } : {}),
        month: month.month,
        amountReporting: item.amount,
        factoryTotalReporting: month.totalReporting,
        incompleteCount: month.incompleteCount,
        lines: lines.map((line) => ({
          documentId: line.documentId,
          documentNo: line.documentNo,
          sourceKind: line.sourceKind,
          occurredOn: line.occurredOn,
          amount: line.amount,
          currencyCode: line.currencyCode,
          amountReporting: line.amountReporting,
          categoryName: line.categoryName,
          expenseName: line.expenseName,
          payeeName: line.payeeName,
          projectShare: shares.get(line.documentId) || 0
        }))
      };
    })
    .filter(Boolean);
  const summary = await expenseSummary([id]);
  return {
    reportingCurrency: settings.reportingCurrencyCode,
    direct: rows.map((row) => ({
      documentId: Number(row.document_id),
      occurredOn: row.occurred_on,
      amount: Number(row.amount),
      currencyCode: row.currency_code,
      amountReporting: row.amount_reporting_locked == null ? null : Number(row.amount_reporting_locked),
      reportingCurrency: row.reporting_currency_code,
      categoryName: row.category_name,
      expenseName: row.expense_name,
      payeeName: row.payee_name
    })),
    allocatedMonths,
    totals: summary.get(id)
  };
}

module.exports = { expenseSummary, expenseByMonth, projectExpenses, legacyMonthAllocation, allocationData, allocatedByProject };
