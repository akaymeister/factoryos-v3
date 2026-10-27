'use strict';

const { query } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { preview } = require('./hrPayrollService');
const { allocateEmployee, sumMicro, FACTORY_CLASSES } = require('./hrLaborAllocation');
const { attendanceGroups, incompleteDayCount, monthRange } = require('./hrLaborStore');

function assertMonth(monthKey) {
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || ''))) {
    throw new HrError(400, 'PAYROLL_MONTH_INVALID', 'Dönem yıl ve ay olarak seçilmelidir.');
  }
}

function storedRow(row) {
  return {
    employeeId: Number(row.employee_id),
    payrollLineId: Number(row.payroll_line_id),
    targetType: row.target_type,
    projectId: row.project_id == null ? null : Number(row.project_id),
    factoryId: row.factory_id == null ? null : Number(row.factory_id),
    laborClass: row.labor_class || null,
    reason: row.reason || null,
    normalHours: Number(row.normal_hours),
    overtimeHours: Number(row.overtime_hours),
    normalShare: Number(row.normal_reporting_share),
    overtimeShare: Number(row.overtime_reporting_share),
    stored: true
  };
}

function computedRows(line, groups) {
  return allocateEmployee(line, groups).map((row) => ({
    employeeId: Number(line.employeeId),
    payrollLineId: line.payrollLineId ? Number(line.payrollLineId) : null,
    targetType: row.type,
    projectId: row.projectId,
    factoryId: row.factoryId,
    laborClass: row.laborClass,
    reason: row.reason,
    normalHours: row.normalHours,
    overtimeHours: row.overtimeHours,
    normalShare: row.normalShare,
    overtimeShare: row.overtimeShare,
    stored: false
  }));
}

/**
 * Kilitli ve dağıtımı yazılmış ayda saklanan satırlar okunur (yalnız güncel bordro satırları).
 * Açık ayda tahmin, dağıtımı olmayan eski kilitli ayda anlık hesap döner; hiçbiri yazılmaz.
 */
async function monthAllocations(monthKey) {
  assertMonth(monthKey);
  const payroll = await preview(monthKey);
  const locked = payroll.status !== 'open';
  const periods = await query(
    'SELECT labor_allocation_generation AS g FROM hr_payroll_periods WHERE month_key = :monthKey',
    { monthKey }
  );
  const marker = periods.length && periods[0].g != null ? Number(periods[0].g) : null;
  const rows = [];
  const covered = new Set();
  if (locked && marker != null) {
    const ids = payroll.lines
      .filter((line) => Number(line.generation) === marker && line.payrollLineId)
      .map((line) => Number(line.payrollLineId));
    ids.forEach((id) => covered.add(id));
    if (ids.length) {
      const stored = await query(
        `SELECT * FROM hr_labor_allocations
         WHERE month_key = :monthKey AND payroll_line_id IN (${ids.map((_, i) => `:id${i}`).join(',')})`,
        Object.assign({ monthKey }, ...ids.map((id, i) => ({ [`id${i}`]: id })))
      );
      for (const row of stored) rows.push(storedRow(row));
    }
  }
  const pending = payroll.lines.filter((line) => !covered.has(Number(line.payrollLineId)));
  if (pending.length) {
    const groups = await attendanceGroups(monthKey);
    for (const line of pending) {
      rows.push(...computedRows(line, groups.get(Number(line.employeeId)) || []));
    }
  }
  let source = 'estimate';
  if (locked) source = pending.length ? (covered.size ? 'mixed' : 'computed') : 'stored';
  return {
    monthKey,
    status: payroll.status,
    reportingCurrency: payroll.reportingCurrency,
    allocationGeneration: marker,
    source,
    payrollLines: payroll.lines,
    rows
  };
}

function amountOf(row) {
  return sumMicro([row.normalShare, row.overtimeShare]);
}

function addTo(map, key, seed, row) {
  const current = map.get(key) || { ...seed, normalHours: 0, overtimeHours: 0, parts: [] };
  current.normalHours += row.normalHours;
  current.overtimeHours += row.overtimeHours;
  current.parts.push(row.normalShare, row.overtimeShare);
  map.set(key, current);
}

function finish(entry) {
  const { parts, ...rest } = entry;
  return {
    ...rest,
    normalHours: Math.round(rest.normalHours * 100) / 100,
    overtimeHours: Math.round(rest.overtimeHours * 100) / 100,
    amount: sumMicro(parts)
  };
}

async function nameMaps(rows) {
  const projectIds = [...new Set(rows.filter((r) => r.projectId != null).map((r) => r.projectId))];
  const factoryIds = [...new Set(rows.filter((r) => r.factoryId != null).map((r) => r.factoryId))];
  const projects = new Map();
  const factories = new Map();
  if (projectIds.length) {
    const list = await query(
      `SELECT id, project_code, project_name FROM projects WHERE id IN (${projectIds.map(Number).join(',')})`
    );
    for (const p of list) projects.set(Number(p.id), { code: p.project_code, name: p.project_name });
  }
  if (factoryIds.length) {
    const list = await query(`SELECT id, code, name FROM factories WHERE id IN (${factoryIds.map(Number).join(',')})`);
    for (const f of list) factories.set(Number(f.id), { code: f.code, name: f.name });
  }
  return { projects, factories };
}

async function unpaidLeaveDays(monthKey) {
  const { start, end } = monthRange(monthKey);
  const rows = await query(
    `SELECT COUNT(*) AS n FROM hr_attendance
     WHERE work_date >= :start AND work_date < :end AND labor_class = 'E'`,
    { start, end }
  );
  return Number(rows[0].n || 0);
}

async function reconciliation(monthKey) {
  const data = await monthAllocations(monthKey);
  const names = await nameMaps(data.rows);
  const projects = new Map();
  const factories = new Map();
  const unassigned = new Map();
  for (const row of data.rows) {
    if (row.targetType === 'project') {
      const meta = names.projects.get(row.projectId) || {};
      addTo(projects, row.projectId, { projectId: row.projectId, code: meta.code || null, name: meta.name || null }, row);
    } else if (row.targetType === 'factory') {
      const meta = names.factories.get(row.factoryId) || {};
      addTo(
        factories,
        `${row.factoryId}:${row.laborClass}`,
        { factoryId: row.factoryId, code: meta.code || null, name: meta.name || null, laborClass: row.laborClass },
        row
      );
    } else {
      addTo(unassigned, row.reason || 'unknown', { reason: row.reason || 'unknown' }, row);
    }
  }
  const employees = data.payrollLines.map((line) => {
    const mine = data.rows.filter((row) => row.employeeId === Number(line.employeeId));
    const payroll = sumMicro([line.totalReporting]);
    const allocated = sumMicro(mine.flatMap((row) => [row.normalShare, row.overtimeShare]));
    return {
      employeeId: Number(line.employeeId),
      fullName: line.fullName || '',
      payrollLineId: line.payrollLineId || null,
      payrollReporting: payroll,
      allocatedReporting: allocated,
      difference: sumMicro([payroll, -allocated])
    };
  });
  const payrollReporting = sumMicro(data.payrollLines.map((line) => line.totalReporting));
  const allocatedReporting = sumMicro(data.rows.map(amountOf));
  const difference = sumMicro([payrollReporting, -allocatedReporting]);
  const incomplete = await incompleteDayCount(monthKey);
  return {
    monthKey,
    status: data.status,
    source: data.source,
    allocationGeneration: data.allocationGeneration,
    reportingCurrency: data.reportingCurrency,
    payrollReporting,
    allocatedReporting,
    difference,
    balanced: difference === 0,
    incompleteDays: incomplete,
    canClose: incomplete === 0,
    unpaidLeaveDays: await unpaidLeaveDays(monthKey),
    projects: [...projects.values()].map(finish),
    factories: [...factories.values()].map(finish),
    unassigned: [...unassigned.values()].map(finish),
    employees: employees.filter((row) => row.difference !== 0 || row.allocatedReporting !== 0 || row.payrollReporting !== 0)
  };
}

async function factoryLabor(factoryId, monthKey) {
  const id = Number(factoryId);
  if (!Number.isInteger(id) || id <= 0) throw new HrError(400, 'FACTORY_INVALID', 'Fabrika seçimi geçersiz.');
  const factories = await query('SELECT id, code, name FROM factories WHERE id = :id LIMIT 1', { id });
  if (!factories.length) throw new HrError(404, 'NOT_FOUND', 'Fabrika bulunamadı.');
  const data = await monthAllocations(monthKey);
  const mine = data.rows.filter((row) => row.targetType === 'factory' && row.factoryId === id);
  const classes = new Map();
  const employees = new Map();
  for (const row of mine) {
    addTo(classes, row.laborClass, { laborClass: row.laborClass }, row);
    addTo(employees, row.employeeId, { employeeId: row.employeeId }, row);
  }
  const people = data.payrollLines.reduce((map, line) => map.set(Number(line.employeeId), line.fullName || ''), new Map());
  return {
    monthKey,
    status: data.status,
    source: data.source,
    reportingCurrency: data.reportingCurrency,
    factory: { id, code: factories[0].code, name: factories[0].name },
    byClass: [...FACTORY_CLASSES].map((cls) => finish(classes.get(cls) || { laborClass: cls, normalHours: 0, overtimeHours: 0, parts: [] })),
    employees: [...employees.values()].map((entry) => ({ ...finish(entry), fullName: people.get(entry.employeeId) || '' })),
    totalReporting: sumMicro(mine.map(amountOf))
  };
}

module.exports = { monthAllocations, reconciliation, factoryLabor };
