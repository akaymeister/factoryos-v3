'use strict';

const { query } = require('../config/db');
const { listProjects } = require('./projectService');
const { resolveMoneySettings } = require('./moneyService');
const { projectLabor } = require('./projectLaborService');
const { expenseSummary } = require('./projectExpenseService');
const { money, sumMoney } = require('./projectFx');
const { loadContractBases, asNumber } = require('./contractBase');

function inParams(ids) {
  return {
    sql: ids.map((_, i) => `:p${i}`).join(','),
    params: Object.fromEntries(ids.map((id, i) => [`p${i}`, id]))
  };
}

async function contractRows(ids) {
  const lines = await loadContractBases({ projectIds: ids });
  const map = new Map();
  for (const line of lines) {
    const row = map.get(line.projectId) || { contract: 0n, collected: 0n, remaining: 0n, over: 0n };
    row.contract += line.baseReporting;
    row.collected += line.collectedReporting;
    row.remaining += line.remainingReporting;
    row.over += line.overReporting;
    map.set(line.projectId, row);
  }
  return map;
}

async function purchaseRows(inList) {
  return query(
    `SELECT prl.project_id,
            SUM(pol.line_total_reporting) AS purchase_reporting,
            SUM(CASE WHEN pol.line_total_reporting IS NULL THEN 1 ELSE 0 END) AS unpriced_lines
     FROM purchase_order_lines pol
     INNER JOIN purchase_orders po ON po.id = pol.order_id
     INNER JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     WHERE prl.project_id IN (${inList.sql})
       AND po.status <> 'cancelled'
       AND pol.line_status = 'active'
     GROUP BY prl.project_id`,
    inList.params
  );
}

async function consumptionRows(inList, { byMonth = false } = {}) {
  return query(
    `SELECT consumer_project_id AS project_id,${byMonth ? " DATE_FORMAT(movement_date, '%Y-%m') AS month_key," : ''}
            SUM(CASE
              WHEN cost_complete_reporting = 1 AND COALESCE(cost_stale, 0) = 0
                THEN IF(movement_type = 'PROJECT_RETURN_IN', -cost_reporting, cost_reporting)
              ELSE NULL
            END) AS consumption_reporting,
            SUM(IF(movement_type = 'PROJECT_RETURN_IN', -1, 1) * COALESCE(cost_reporting_known, cost_reporting)) AS consumption_known,
            SUM(CASE
              WHEN cost_complete_reporting = 1 AND COALESCE(cost_stale, 0) = 0 THEN 0
              ELSE 1
            END) AS uncosted
     FROM stock_movements
     WHERE consumer_project_id IN (${inList.sql})
       AND movement_type IN ('PROJECT_ISSUE_OUT', 'PROJECT_RETURN_IN')
     GROUP BY consumer_project_id${byMonth ? ', month_key' : ''}`,
    inList.params
  );
}

// Tarihsel FIFO düzeltmesinin maliyet farkı; çıkış hareketinin kayıtlı maliyeti değişmediği için ayrı toplanır.
async function adjustmentRows(inList, { byMonth = false } = {}) {
  try {
    return await query(
      `SELECT consumer_project_id AS project_id,${byMonth ? " DATE_FORMAT(created_at, '%Y-%m') AS month_key," : ''} SUM(delta_reporting) AS adjustment_reporting
       FROM stock_cost_adjustments
       WHERE consumer_project_id IN (${inList.sql})
       GROUP BY consumer_project_id${byMonth ? ', month_key' : ''}`,
      inList.params
    );
  } catch (err) {
    if (err && err.code === 'ER_NO_SUCH_TABLE') return [];
    throw err;
  }
}

async function laborByProject(inList) {
  const rows = await query(
    `SELECT DISTINCT project_id FROM hr_attendance WHERE project_id IN (${inList.sql})`,
    inList.params
  );
  const map = new Map();
  for (const row of rows) {
    const labor = await projectLabor(row.project_id);
    map.set(Number(row.project_id), {
      total: sumMoney([labor.confirmedReporting, labor.estimatedReporting]),
      estimated: Number(labor.estimatedReporting || 0) > 0,
      blockedMonths: labor.blocked.length
    });
  }
  return map;
}

function byId(rows) {
  return new Map(rows.map((r) => [Number(r.project_id), r]));
}

/**
 * Projelerin rapor para birimi özetini döndürür.
 * Bedel, kesin alacak varsa o tutarın imza kuruyla ölçeklenmiş halidir; yoksa imza bedelidir.
 * Alınan ödeme kalemin sözleşme kuruyla kilitlidir. Kalan = taban - alınan, eksi yazılmaz.
 * Harcama = stoktan projeye çıkış maliyeti + işçilik + doğrudan ve dağıtılmış genel gider. Satınalma bilgi amaçlıdır,
 * aynı malzeme stoğa girip projeye çıktığında iki kez sayılmasın diye harcamaya eklenmez.
 * Yetkisi olmayan kısım null döner (kart ve sütun çizilmez).
 */
async function financeSummary({ status, search, flags }) {
  const settings = await resolveMoneySettings();
  const projects = await listProjects({ status: status || 'active', search: search || null });
  const ids = projects.map((p) => Number(p.id));
  const show = {
    contracts: Boolean(flags.canViewContracts),
    payments: Boolean(flags.canViewPayments),
    purchase: Boolean(flags.canViewSupply && flags.canViewPurchaseCost),
    consumption: Boolean(flags.canViewSupply && flags.canViewStockCost),
    labor: Boolean(flags.canViewLabor),
    generalExpenses: Boolean(flags.canViewExpenses)
  };
  show.remaining = show.contracts && show.payments;
  show.expense = show.consumption && show.labor && show.generalExpenses;
  show.profit = show.expense && show.contracts;

  const inList = inParams(ids);
  const empty = new Map();
  const [contracts, purchases, consumptions, labor, generalExpenses, adjustments] = ids.length
    ? await Promise.all([
      contractRows(ids),
      show.purchase ? purchaseRows(inList).then(byId) : empty,
      show.consumption ? consumptionRows(inList).then(byId) : empty,
      show.labor ? laborByProject(inList) : empty,
      show.generalExpenses ? expenseSummary(ids) : empty,
      show.consumption ? adjustmentRows(inList).then(byId) : empty
    ])
    : [empty, empty, empty, empty, empty, empty];

  const percentOf = (part, whole) => (whole > 0 ? money((part / whole) * 100) : null);
  const items = projects.map((p) => {
    const id = Number(p.id);
    const c = contracts.get(id);
    const contract = c ? asNumber(c.contract) : 0;
    const collected = c ? asNumber(c.collected) : 0;
    const consumptionRow = consumptions.get(id);
    const adjustmentRow = adjustments.get(id);
    const adjustment = adjustmentRow ? Number(adjustmentRow.adjustment_reporting || 0) : 0;
    const uncosted = Number(consumptionRow?.uncosted || 0);
    const costIncomplete = uncosted > 0;
    const consumptionKnown = consumptionRow && consumptionRow.consumption_known != null
      ? money(Number(consumptionRow.consumption_known) + adjustment)
      : null;
    const consumption = costIncomplete
      ? null
      : money(Number(consumptionRow?.consumption_reporting || 0) + adjustment);
    const laborRow = labor.get(id);
    const laborTotal = money(laborRow ? laborRow.total : 0);
    const generalExpenseRow = generalExpenses.get(id);
    const generalExpenseIncomplete = Number(generalExpenseRow?.incompleteCount || 0) > 0;
    const expenseIncomplete = costIncomplete || generalExpenseIncomplete;
    const generalExpenseTotal = money(Number(generalExpenseRow?.totalReporting || 0));
    const expense = expenseIncomplete ? null : money((consumption || 0) + laborTotal + generalExpenseTotal);
    const profit = expenseIncomplete ? null : money(contract - expense);
    return {
      id,
      projectCode: p.projectCode,
      projectName: p.projectName,
      customerName: p.customerName,
      customerPartyId: p.customerPartyId || null,
      customerCode: p.customerCode || null,
      customerCurrentName: p.customerCurrentName || null,
      status: p.status,
      archived: Boolean(p.archivedAt) || p.status === 'archived',
      contractReporting: show.contracts ? contract : null,
      collectedReporting: show.payments ? collected : null,
      remainingReporting: show.remaining ? (c ? asNumber(c.remaining) : 0) : null,
      overpaymentReporting: show.remaining ? (c ? asNumber(c.over) : 0) : null,
      collectedPercent: show.remaining ? percentOf(collected, contract) : null,
      purchaseReporting: show.purchase ? money(Number(purchases.get(id)?.purchase_reporting || 0)) : null,
      purchaseUnpricedLines: show.purchase ? Number(purchases.get(id)?.unpriced_lines || 0) : null,
      consumptionReporting: show.consumption ? consumption : null,
      consumptionKnownReporting: show.consumption ? consumptionKnown : null,
      consumptionAdjustmentReporting: show.consumption && adjustmentRow ? money(adjustment) : null,
      consumptionUncosted: show.consumption ? uncosted : null,
      costIncomplete: show.consumption ? costIncomplete : null,
      laborReporting: show.labor ? laborTotal : null,
      laborHasEstimate: show.labor ? Boolean(laborRow?.estimated) : null,
      laborBlockedMonths: show.labor ? (laborRow?.blockedMonths || 0) : null,
      directExpenseReporting: show.generalExpenses ? money(Number(generalExpenseRow?.directReporting || 0)) : null,
      allocatedExpenseReporting: show.generalExpenses ? money(Number(generalExpenseRow?.allocatedReporting || 0)) : null,
      generalExpenseReporting: show.generalExpenses ? generalExpenseTotal : null,
      generalExpenseIncomplete: show.generalExpenses ? generalExpenseIncomplete : null,
      expenseReporting: show.expense ? expense : null,
      profitReporting: show.profit ? profit : null,
      marginPercent: show.profit && !expenseIncomplete ? percentOf(profit, contract) : null
    };
  });

  const total = (key) => sumMoney(items.map((i) => i[key] || 0));
  const contractTotal = show.contracts ? total('contractReporting') : null;
  const collectedTotal = show.payments ? total('collectedReporting') : null;
  const costBlocked = show.expense && items.some((item) => item.costIncomplete || item.generalExpenseIncomplete);
  const expenseTotal = !show.expense || costBlocked ? null : total('expenseReporting');
  return {
    reportingCurrency: settings.reportingCurrencyCode,
    visible: show,
    totals: {
      projectCount: items.length,
      contractReporting: contractTotal,
      collectedReporting: collectedTotal,
      remainingReporting: show.remaining ? total('remainingReporting') : null,
      overpaymentReporting: show.remaining ? total('overpaymentReporting') : null,
      collectedPercent: show.remaining ? percentOf(collectedTotal, contractTotal) : null,
      purchaseReporting: show.purchase ? total('purchaseReporting') : null,
      consumptionReporting: show.consumption && !items.some((item) => item.costIncomplete) ? total('consumptionReporting') : null,
      consumptionKnownReporting: show.consumption ? total('consumptionKnownReporting') : null,
      laborReporting: show.labor ? total('laborReporting') : null,
      directExpenseReporting: show.generalExpenses ? total('directExpenseReporting') : null,
      allocatedExpenseReporting: show.generalExpenses ? total('allocatedExpenseReporting') : null,
      generalExpenseReporting: show.generalExpenses ? total('generalExpenseReporting') : null,
      expenseReporting: expenseTotal,
      profitReporting: show.profit && !costBlocked ? money(contractTotal - expenseTotal) : null,
      marginPercent: show.profit && !costBlocked ? percentOf(contractTotal - expenseTotal, contractTotal) : null
    },
    projects: items
  };
}

module.exports = { financeSummary, inParams, consumptionRows, adjustmentRows };
