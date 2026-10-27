'use strict';

const { query } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { allocateEmployee } = require('./hrLaborAllocation');

function monthRange(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  return { start: `${monthKey}-01`, end: `${next}-01` };
}

const GROUP_SQL = `
  SELECT employee_id, labor_class, project_id, factory_id,
         SUM(total_hours) AS normal_hours, SUM(overtime_hours) AS overtime_hours
  FROM hr_attendance
  WHERE work_date >= ? AND work_date < ?
  GROUP BY employee_id, labor_class, project_id, factory_id`;

function groupRows(rows) {
  const byEmployee = new Map();
  for (const row of rows) {
    const id = Number(row.employee_id);
    if (!byEmployee.has(id)) byEmployee.set(id, []);
    byEmployee.get(id).push({
      laborClass: row.labor_class || null,
      projectId: row.project_id == null ? null : Number(row.project_id),
      factoryId: row.factory_id == null ? null : Number(row.factory_id),
      normalHours: Number(row.normal_hours || 0),
      overtimeHours: Number(row.overtime_hours || 0)
    });
  }
  return byEmployee;
}

async function attendanceGroups(monthKey, conn = null) {
  const { start, end } = monthRange(monthKey);
  const rows = conn
    ? (await conn.query(GROUP_SQL, [start, end]))[0]
    : await query(GROUP_SQL.replace('?', ':start').replace('?', ':end'), { start, end });
  return groupRows(rows);
}

async function incompleteDayCount(monthKey) {
  const { start, end } = monthRange(monthKey);
  const rows = await query(
    `SELECT COUNT(*) AS n FROM hr_attendance
     WHERE work_date >= :start AND work_date < :end AND labor_class = 'F'`,
    { start, end }
  );
  return Number(rows[0].n || 0);
}

async function assertNoIncompleteAttendance(monthKey) {
  const count = await incompleteDayCount(monthKey);
  if (count > 0) {
    throw new HrError(
      409,
      'MONTH_HAS_INCOMPLETE_ATTENDANCE',
      `Ayda ${count} eksik veya onaysız (F) puantaj satırı var. Ay kesin kapatılmadı.`
    );
  }
}

/** Kilit işleminin içinde, bordro satırlarıyla aynı kuşakta çağrılır. */
async function writeAllocations(conn, { monthKey, generation, lines, lineIds, currency }) {
  const groups = await attendanceGroups(monthKey, conn);
  let written = 0;
  for (const line of lines) {
    const payrollLineId = lineIds.get(Number(line.employeeId));
    if (!payrollLineId) continue;
    const rows = allocateEmployee(line, groups.get(Number(line.employeeId)) || []);
    for (const row of rows) {
      await conn.query(
        `INSERT INTO hr_labor_allocations
          (month_key, generation, payroll_line_id, employee_id, target_key, target_type, project_id, factory_id,
           labor_class, normal_hours, overtime_hours, normal_hours_basis, overtime_hours_basis,
           normal_reporting_share, overtime_reporting_share, reporting_currency_code, reason)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          monthKey, generation, payrollLineId, line.employeeId, row.targetKey, row.type, row.projectId, row.factoryId,
          row.laborClass, row.normalHours, row.overtimeHours, row.normalBasis, row.overtimeBasis,
          row.normalShare, row.overtimeShare, currency || null, row.reason
        ]
      );
      written += 1;
    }
  }
  await conn.query(
    'UPDATE hr_payroll_periods SET labor_allocation_generation = ? WHERE month_key = ?',
    [generation, monthKey]
  );
  return written;
}

module.exports = {
  monthRange,
  attendanceGroups,
  incompleteDayCount,
  assertNoIncompleteAttendance,
  writeAllocations
};
