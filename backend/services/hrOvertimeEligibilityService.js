'use strict';

const { query } = require('../config/db');

const FROM_START = '0000-00';
const CLOSED_STATUSES = new Set(['locked', 'awaiting_payment']);

function monthOf(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function monthAfter(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Değişiklik yapıldığı ay; o ay kapalıysa (kilitli / ödeme bekliyor) ilk açık ay. */
async function effectiveMonthForChange(runner = { query: (sql, params) => query(sql, params) }, today = new Date()) {
  const rows = await runner.query('SELECT month_key, status FROM hr_payroll_periods');
  const list = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0] : rows;
  const closed = new Set(list.filter((row) => CLOSED_STATUSES.has(row.status)).map((row) => row.month_key));
  let month = monthOf(today);
  while (closed.has(month)) month = monthAfter(month);
  return month;
}

/** employeeIds için ay bazında mesai alır mı; kayıt yoksa true. */
async function overtimePaidForMonth(employeeIds, monthKey) {
  const ids = [...new Set((employeeIds || []).map(Number).filter(Boolean))];
  const result = new Map(ids.map((id) => [id, true]));
  if (!ids.length) return result;
  const rows = await query(
    `SELECT h.employee_id, h.overtime_paid
     FROM hr_employee_overtime_history h
     INNER JOIN (
       SELECT employee_id, MAX(effective_month) AS effective_month
       FROM hr_employee_overtime_history
       WHERE effective_month <= ? AND employee_id IN (${ids.map(() => '?').join(',')})
       GROUP BY employee_id
     ) last ON last.employee_id = h.employee_id AND last.effective_month = h.effective_month`,
    [monthKey, ...ids]
  );
  for (const row of rows) result.set(Number(row.employee_id), Boolean(row.overtime_paid));
  return result;
}

async function recordOvertimeChange(conn, { employeeId, overtimePaid, actorId, effectiveMonth }) {
  await conn.query(
    `INSERT INTO hr_employee_overtime_history (employee_id, overtime_paid, effective_month, created_by)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE overtime_paid = VALUES(overtime_paid), created_by = VALUES(created_by)`,
    [employeeId, overtimePaid ? 1 : 0, effectiveMonth, actorId || null]
  );
}

async function overtimeHistory(employeeId) {
  const rows = await query(
    `SELECT effective_month, overtime_paid, created_at
     FROM hr_employee_overtime_history WHERE employee_id = :employeeId ORDER BY effective_month`,
    { employeeId }
  );
  return rows.map((row) => ({
    effectiveMonth: row.effective_month === FROM_START ? null : row.effective_month,
    overtimePaid: Boolean(row.overtime_paid)
  }));
}

module.exports = {
  FROM_START,
  monthOf,
  monthAfter,
  effectiveMonthForChange,
  overtimePaidForMonth,
  recordOvertimeChange,
  overtimeHistory
};
