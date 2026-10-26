'use strict';

const { query } = require('../config/db');

const PROPOSAL_REASON_PREFIX = 'Zam talebi #';
const SALARY_FIELDS = [
  'wage_plan',
  'official_local_amount',
  'unofficial_local_amount',
  'unofficial_reporting_amount',
  'salary_amount'
];

function isoDay(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

function todayIso() {
  return isoDay(new Date());
}

function monthEnd(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${monthKey}-${String(last).padStart(2, '0')}`;
}

async function historyByEmployee(ids) {
  const list = [...new Set((ids || []).map(Number).filter(Boolean))];
  const map = new Map(list.map((id) => [id, []]));
  if (!list.length) return map;
  const rows = await query(
    `SELECT * FROM hr_compensation_history
     WHERE employee_id IN (${list.map(() => '?').join(',')})
     ORDER BY employee_id, DATE_FORMAT(effective_from, '%Y-%m'), created_at, id`,
    list
  );
  for (const row of rows) map.get(Number(row.employee_id)).push({ ...row, effective_from: isoDay(row.effective_from) });
  return map;
}

/**
 * Maaş aylıktır: satırlar ay sırasına, aynı ay içinde yazılma sırasına dizilidir.
 * Böylece ay içinde en son kaydedilen karar (ör. sonradan onaylanan zam) geçerli olur.
 */
function latestOnOrBefore(rows, day) {
  let found = null;
  for (const row of rows) {
    if (row.effective_from <= day) found = row;
  }
  return found;
}

/**
 * Personel satırlarını ay için geçerli maaş alanlarıyla döndürür.
 * Ayın son gününe kadar geçerli geçmiş satırı bugünkü geçerli satırla aynıysa kart değerleri aynen kullanılır.
 */
async function applyMonthSalary(employees, monthKey) {
  const byEmp = await historyByEmployee(employees.map((e) => e.id));
  const end = monthEnd(monthKey);
  const today = todayIso();
  return employees.map((emp) => {
    const rows = byEmp.get(Number(emp.id)) || [];
    const target = latestOnOrBefore(rows, end);
    const current = latestOnOrBefore(rows, today);
    if (!target || (current && target.id === current.id)) return emp;
    const next = { ...emp };
    for (const field of SALARY_FIELDS) next[field] = target[field];
    next.salary_from_history = target.effective_from;
    return next;
  });
}

/** Geçerlilik günü gelmiş onaylı zamları personel kartına yazar. */
async function syncDueCompensation() {
  const today = todayIso();
  const employees = await query(`SELECT id, ${SALARY_FIELDS.join(', ')} FROM hr_employees`);
  const byEmp = await historyByEmployee(employees.map((e) => e.id));
  let updated = 0;
  for (const emp of employees) {
    const current = latestOnOrBefore(byEmp.get(Number(emp.id)) || [], today);
    if (!current || !String(current.reason || '').startsWith(PROPOSAL_REASON_PREFIX)) continue;
    const differs = SALARY_FIELDS.some((field) => {
      const a = emp[field];
      const b = current[field];
      if (a == null || b == null) return a !== b;
      return field === 'wage_plan' ? a !== b : Number(a) !== Number(b);
    });
    if (!differs) continue;
    await query(
      `UPDATE hr_employees SET wage_plan = ?, official_local_amount = ?, unofficial_local_amount = ?,
         unofficial_reporting_amount = ?, salary_amount = ?, salary_currency = ?, fx_local_to_reporting = ?
       WHERE id = ?`,
      [
        current.wage_plan, current.official_local_amount, current.unofficial_local_amount,
        current.unofficial_reporting_amount, current.salary_amount, current.salary_currency,
        current.fx_local_to_reporting, emp.id
      ]
    );
    updated += 1;
  }
  return updated;
}

module.exports = {
  PROPOSAL_REASON_PREFIX,
  monthEnd,
  todayIso,
  historyByEmployee,
  latestOnOrBefore,
  applyMonthSalary,
  syncDueCompensation
};
