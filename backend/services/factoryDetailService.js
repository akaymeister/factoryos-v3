'use strict';

const { query } = require('../config/db');
const { resolveMoneySettings } = require('./moneyService');
const { FactoryError, requireFactoryIdentity } = require('./factoryService');
const { monthPool } = require('./factoryOverheadService');
const { factoryLabor } = require('./hrLaborService');
const { legacyMonthAllocation } = require('./projectExpenseService');
const distribution = require('./factoryOverheadDistributionService');
const { micro, out } = require('./factoryOverheadRules');

/**
 * Fabrika Detay ekranı okuma servisi. Hiçbir kayıt yazmaz.
 * Fabrika stoku yalnız sahibi proje olmayan (project_id NULL) FIFO katmanlarıdır. Bir projeye ait stok,
 * adı "fabrika" içerse de (eski FABRİKA STOK projesi) fabrika stoku sayılmaz; ayrı listede proje stoku olarak görünür.
 * Eski canlı paylaştırma ile kesin dağıtım aynı ayda birlikte gösterilmez: kilitli ayda yalnız kesin dağıtım vardır.
 */

function assertMonth(monthKey) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(monthKey || ''))) {
    throw new FactoryError('MONTH_INVALID', 'Dönem yıl ve ay olarak seçilmelidir.', 400);
  }
}

function assertYear(year) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new FactoryError('YEAR_INVALID', 'Yıl geçersiz.', 400);
  return y;
}

function monthBounds(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  return { start: `${monthKey}-01`, end: `${next}-01` };
}

const str = (value) => (value == null ? null : String(value));

async function stockSummary({ canViewCost = false } = {}) {
  const factory = await requireFactoryIdentity();
  const { reportingCurrencyCode } = await resolveMoneySettings();
  const cost = (value) => (canViewCost ? str(value) : null);
  const [own, projectHeld, issues, returns] = await Promise.all([
    query(
      `SELECT l.product_id, sp.product_code, sp.display_name, l.warehouse_id, w.name AS warehouse_name, l.unit_code,
              SUM(l.quantity_remaining) AS quantity,
              ROUND(SUM(l.quantity_remaining * COALESCE(l.unit_cost_base, 0)), 6) AS value_reporting,
              SUM(CASE WHEN l.pending_cost = 1 OR l.unit_cost_base IS NULL THEN 1 ELSE 0 END) AS uncosted_layers
       FROM stock_cost_layers l
       INNER JOIN stock_movements sm ON sm.id = l.source_movement_id
       INNER JOIN stock_products sp ON sp.id = l.product_id
       INNER JOIN stock_warehouses w ON w.id = l.warehouse_id
       WHERE l.quantity_remaining > 0 AND sm.project_id IS NULL
       GROUP BY l.product_id, sp.product_code, sp.display_name, l.warehouse_id, w.name, l.unit_code
       ORDER BY sp.product_code, w.name`
    ),
    query(
      `SELECT sm.project_id, p.project_code, p.project_name,
              SUM(l.quantity_remaining) AS quantity,
              ROUND(SUM(l.quantity_remaining * COALESCE(l.unit_cost_base, 0)), 6) AS value_reporting
       FROM stock_cost_layers l
       INNER JOIN stock_movements sm ON sm.id = l.source_movement_id
       INNER JOIN projects p ON p.id = sm.project_id
       WHERE l.quantity_remaining > 0
       GROUP BY sm.project_id, p.project_code, p.project_name
       ORDER BY p.project_code`
    ),
    query(
      `SELECT sm.id, sm.movement_no, DATE_FORMAT(sm.movement_date, '%Y-%m-%d') AS movement_date, sm.quantity, sm.unit_code,
              sm.cost_reporting, sp.product_code, sp.display_name, cp.project_code, cp.project_name
       FROM stock_movements sm
       INNER JOIN stock_products sp ON sp.id = sm.product_id
       LEFT JOIN projects cp ON cp.id = sm.consumer_project_id
       WHERE sm.movement_type = 'PROJECT_ISSUE_OUT' AND sm.project_id IS NULL
       ORDER BY sm.movement_date DESC, sm.id DESC LIMIT 100`
    ),
    query(
      `SELECT sm.id, sm.movement_no, DATE_FORMAT(sm.movement_date, '%Y-%m-%d') AS movement_date, sm.quantity, sm.unit_code,
              sm.cost_reporting, sp.product_code, sp.display_name, cp.project_code, cp.project_name
       FROM stock_movements sm
       INNER JOIN stock_products sp ON sp.id = sm.product_id
       LEFT JOIN projects cp ON cp.id = sm.consumer_project_id
       WHERE sm.movement_type = 'PROJECT_RETURN_IN' AND sm.project_id IS NULL
       ORDER BY sm.movement_date DESC, sm.id DESC LIMIT 100`
    )
  ]);
  const total = own.reduce((sum, row) => sum + micro(String(row.value_reporting)), 0n);
  const movement = (row) => ({
    movementId: Number(row.id),
    movementNo: row.movement_no,
    movementDate: row.movement_date,
    productCode: row.product_code,
    productName: row.display_name,
    quantity: str(row.quantity),
    unitCode: row.unit_code,
    projectCode: row.project_code || null,
    projectName: row.project_name || null,
    costReporting: cost(row.cost_reporting)
  });
  return {
    factory: { id: factory.id, code: factory.code, name: factory.name },
    reportingCurrency: reportingCurrencyCode,
    canViewCost,
    valueReporting: canViewCost ? out(total) : null,
    uncostedLayers: own.reduce((sum, row) => sum + Number(row.uncosted_layers || 0), 0),
    items: own.map((row) => ({
      productId: Number(row.product_id),
      productCode: row.product_code,
      productName: row.display_name,
      warehouseId: Number(row.warehouse_id),
      warehouseName: row.warehouse_name,
      unitCode: row.unit_code,
      quantity: str(row.quantity),
      valueReporting: cost(row.value_reporting)
    })),
    projectHeld: projectHeld.map((row) => ({
      projectId: Number(row.project_id),
      projectCode: row.project_code,
      projectName: row.project_name,
      quantity: str(row.quantity),
      valueReporting: cost(row.value_reporting)
    })),
    issues: issues.map(movement),
    returns: returns.map(movement)
  };
}

/** İşçilik tutarları bordro verisidir; yalnız hr.payroll.view yetkisiyle döner (aksi halde labor null). */
async function personnel(monthKey, { canViewPayroll = false } = {}) {
  assertMonth(monthKey);
  const factory = await requireFactoryIdentity();
  const range = monthBounds(monthKey);
  const [employees, attendance, payroll, labor] = await Promise.all([
    query(
      `SELECT id, employee_no, full_name, employment_status
       FROM hr_employees
       WHERE home_unit_type = 'factory' AND home_factory_id = :factoryId
       ORDER BY full_name, id`,
      { factoryId: factory.id }
    ),
    query(
      `SELECT a.employee_id, e.employee_no, e.full_name, a.labor_class, COUNT(*) AS days
       FROM hr_attendance a
       INNER JOIN hr_employees e ON e.id = a.employee_id
       WHERE a.factory_id = :factoryId AND a.work_date >= :start AND a.work_date < :end
       GROUP BY a.employee_id, e.employee_no, e.full_name, a.labor_class
       ORDER BY e.full_name, a.labor_class`,
      { factoryId: factory.id, ...range }
    ),
    query('SELECT status FROM hr_payroll_periods WHERE month_key = :monthKey LIMIT 1', { monthKey }),
    canViewPayroll ? factoryLabor(factory.id, monthKey) : null
  ]);
  return {
    factory: { id: factory.id, code: factory.code, name: factory.name },
    monthKey,
    payrollStatus: payroll[0]?.status || 'open',
    employees: employees.map((row) => ({
      employeeId: Number(row.id),
      employeeNo: row.employee_no,
      fullName: row.full_name,
      employmentStatus: row.employment_status
    })),
    attendance: attendance.map((row) => ({
      employeeId: Number(row.employee_id),
      employeeNo: row.employee_no,
      fullName: row.full_name,
      laborClass: row.labor_class || null,
      days: Number(row.days)
    })),
    labor
  };
}

function monthKeysOf(year, today) {
  const current = today.slice(0, 7);
  const keys = [];
  for (let m = 1; m <= 12; m += 1) {
    const key = `${year}-${String(m).padStart(2, '0')}`;
    if (key <= current) keys.push(key);
  }
  return keys;
}

/**
 * Aylık ve yıllık fabrika maliyet özeti. Her bölüm yalnız ilgili sekme yetkisiyle döner (yetkisizse null).
 * Kilitli ayda dağıtım tutarı kesin dağıtımdır ve eski canlı paylaştırma o ay için gösterilmez.
 */
async function yearSummary(yearInput, { canOverhead = false, canDistributions = false, canStock = false, canStockCost = false, today = new Date().toISOString().slice(0, 10) } = {}) {
  const year = assertYear(yearInput);
  const factory = await requireFactoryIdentity();
  const { reportingCurrencyCode } = await resolveMoneySettings();
  const keys = monthKeysOf(year, today);
  const history = canDistributions ? await distribution.history(factory.id) : [];
  const locked = new Map(history.filter((row) => row.status === 'locked').map((row) => [row.monthKey, row]));
  const months = [];
  for (const monthKey of keys) {
    const pool = canOverhead ? await monthPool(factory.id, monthKey) : null;
    const lockedRow = locked.get(monthKey);
    let legacy = null;
    if (canDistributions && !lockedRow) {
      const month = await legacyMonthAllocation(monthKey, reportingCurrencyCode);
      legacy = Number(month?.totalReporting || 0).toFixed(6);
    }
    months.push({
      monthKey,
      overhead: pool ? {
        readyReporting: pool.totals.readyReporting,
        pendingReporting: pool.totals.pendingReporting,
        totalReporting: pool.totals.totalReporting,
        excludedReporting: pool.totals.excludedReporting,
        pendingCount: pool.entries.filter((entry) => entry.status !== 'ready' && entry.status !== 'excluded').length,
        byCategory: pool.totals.byCategory,
        bySource: pool.totals.bySource
      } : null,
      distribution: canDistributions ? {
        basis: lockedRow ? 'distribution' : 'legacy',
        distributionId: lockedRow ? lockedRow.id : null,
        distributedReporting: lockedRow ? lockedRow.poolReporting : null,
        legacyAllocatedReporting: legacy
      } : null
    });
  }
  const total = (pick) => out(months.map(pick).filter((value) => value != null).reduce((acc, value) => acc + micro(value), 0n));
  const stock = canStock ? await stockSummary({ canViewCost: canStockCost }) : null;
  return {
    factory: { id: factory.id, code: factory.code, name: factory.name },
    year,
    reportingCurrency: reportingCurrencyCode,
    months,
    totals: {
      overheadReadyReporting: canOverhead ? total((m) => m.overhead?.readyReporting) : null,
      overheadPendingReporting: canOverhead ? total((m) => m.overhead?.pendingReporting) : null,
      distributedReporting: canDistributions ? total((m) => m.distribution?.distributedReporting) : null,
      legacyAllocatedReporting: canDistributions ? total((m) => m.distribution?.legacyAllocatedReporting) : null,
      stockValueReporting: stock ? stock.valueReporting : null
    }
  };
}

module.exports = { stockSummary, personnel, yearSummary };
