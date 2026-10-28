'use strict';

const { query } = require('../config/db');
const { getPool } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');
const { computePayrollAccrual, toReporting6, roundInternal6, employmentCoversFullMonth } = require('./hrWageEngine');
const { resolveHrReportingRate } = require('./hrFxService');
const { nextMonth } = require('./hrAttendanceService');
const { resolveRulesForDate, ruleSnapshot } = require('./hrRuleService');
const { isoDate } = require('./hrAttendanceEngine');
const { parseExact, toDb, AmountError } = require('../utils/exactMoney');
const { overtimePaidForMonth } = require('./hrOvertimeEligibilityService');
const { applyMonthSalary } = require('./hrSalaryMonthService');
const { assertNoIncompleteAttendance, writeAllocations } = require('./hrLaborStore');

async function getPeriod(monthKey) {
  const rows = await query('SELECT * FROM hr_payroll_periods WHERE month_key = :monthKey', { monthKey });
  return rows[0] || null;
}

async function monthRules(monthKey) {
  const resolved = await resolveRulesForDate(`${monthKey}-01`);
  return {
    workingDays: resolved.rules.workingDays,
    monthlyWorkDays: resolved.rules.monthlyWorkDays,
    monthlyWorkHours: resolved.derived.monthlyWorkHours,
    standardDailyHours: resolved.derived.standardDailyHours,
    snapshot: ruleSnapshot(resolved)
  };
}

async function liveLines(monthKey, fx) {
  const settings = await monthRules(monthKey);
  const employees = await applyMonthSalary(await query(
    `SELECT id, full_name, employee_no, wage_plan, official_local_amount, unofficial_local_amount,
            unofficial_reporting_amount, salary_amount, local_currency_code, reporting_currency_code,
            hire_date, termination_date
     FROM hr_employees
     WHERE employment_status <> 'draft'`
  ), monthKey);
  const sums = await query(
    `SELECT employee_id,
            SUM(total_hours) AS normal_hours,
            SUM(overtime_hours) AS overtime_hours,
            SUM(CASE WHEN total_hours > 0 THEN 1 ELSE 0 END) AS wage_days,
            SUM(CASE WHEN work_status = 'worked' AND total_hours > 0 THEN 1 ELSE 0 END) AS actual_work_days,
            SUM(CASE WHEN work_status = 'paid_leave' AND total_hours > 0 THEN 1 ELSE 0 END) AS paid_leave_days
     FROM hr_attendance
     WHERE work_date >= :start AND work_date < :end
     GROUP BY employee_id`,
    { start: `${monthKey}-01`, end: nextMonth(monthKey) }
  );
  const byEmp = new Map(sums.map((r) => [Number(r.employee_id), r]));
  const overtimePaid = await overtimePaidForMonth(employees.map((e) => e.id), monthKey);
  const lines = [];
  for (const emp of employees) {
    const sum = byEmp.get(Number(emp.id)) || {};
    const accrual = computePayrollAccrual({
      overtimePaid: overtimePaid.get(Number(emp.id)) !== false,
      wagePlan: emp.wage_plan,
      officialLocal: emp.official_local_amount != null ? Number(emp.official_local_amount) : null,
      unofficialLocal: emp.unofficial_local_amount != null ? Number(emp.unofficial_local_amount) : null,
      unofficialReporting: emp.unofficial_reporting_amount != null ? Number(emp.unofficial_reporting_amount) : null,
      fixedTotalReporting: emp.wage_plan === 'official-local-unofficial-reporting' && emp.salary_amount != null
        ? Number(emp.salary_amount)
        : null,
      totalNormalHours: Number(sum.normal_hours || 0),
      totalOvertimeHours: Number(sum.overtime_hours || 0),
      wageBaseDays: Number(sum.wage_days || 0),
      actualWorkDays: Number(sum.actual_work_days || 0),
      paidLeaveDays: Number(sum.paid_leave_days || 0),
      employmentCoversFullMonth: employmentCoversFullMonth(
        isoDate(emp.hire_date),
        isoDate(emp.termination_date),
        monthKey
      ),
      monthKey,
      workingDays: settings.workingDays,
      monthlyWorkDays: settings.monthlyWorkDays,
      monthlyWorkHours: settings.monthlyWorkHours,
      standardDailyHours: settings.standardDailyHours,
      localCurrency: fx.local,
      reportingCurrency: fx.reporting,
      fxRate: fx.rate
    });
    if (accrual.error) {
      throw new HrError(409, accrual.error, 'Dönem kuru olmadan bordro hesaplanmadı.');
    }
    lines.push({
      employeeId: Number(emp.id),
      employeeNo: emp.employee_no,
      fullName: emp.full_name,
      normalHours: Number(sum.normal_hours || 0),
      overtimeHours: Number(sum.overtime_hours || 0),
      overtimePaid: accrual.overtimePaid,
      calendarDays: accrual.calendarDays,
      calendarDayDelta: accrual.calendarDayDelta,
      appliedDayDelta: accrual.appliedDayDelta,
      actualWorkDays: accrual.actualWorkDays,
      wageBaseDays: accrual.wageBaseDays,
      paidLeaveDays: accrual.paidLeaveDays,
      calcDays: accrual.calcDays,
      recordedNormalReporting: accrual.recordedNormalReporting,
      dayAdjustmentReporting: accrual.dayAdjustmentReporting,
      adjustmentSkip: accrual.adjustmentSkip,
      normalReporting: accrual.normalReporting,
      overtimeReporting: accrual.overtimeReporting,
      totalReporting: accrual.totalReporting,
      reportingCurrency: fx.reporting,
      accrual
    });
  }
  return { settings, lines };
}

function breakdownOf(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (err) { return null; }
}

function snapshotLine(row) {
  const rate = row.fx_local_to_reporting != null ? Number(row.fx_local_to_reporting) : null;
  const same = rate == null;
  const normalParts = [
    toReporting6(row.official_normal_local, same, rate),
    toReporting6(row.unofficial_normal_local, same, rate),
    row.unofficial_normal_reporting != null ? Number(row.unofficial_normal_reporting) : null
  ].filter((n) => n != null);
  const componentNormal = normalParts.length
    ? roundInternal6(normalParts.reduce((sum, n) => sum + Number(n), 0))
    : null;
  const saved = breakdownOf(row.breakdown_json);
  const hasCalendar = saved && saved.calendarDayDelta != null;
  return {
    payrollLineId: Number(row.id),
    generation: Number(row.generation),
    employeeId: Number(row.employee_id),
    employeeNo: row.employee_no,
    fullName: row.full_name,
    normalHours: Number(row.normal_hours || 0),
    overtimeHours: Number(row.overtime_hours || 0),
    overtimePaid: !saved || saved.overtimePaid !== false,
    calendarDays: hasCalendar ? saved.calendarDays : null,
    calendarDayDelta: hasCalendar ? saved.calendarDayDelta : null,
    appliedDayDelta: hasCalendar ? saved.appliedDayDelta : 0,
    actualWorkDays: hasCalendar ? saved.actualWorkDays : null,
    wageBaseDays: hasCalendar ? saved.wageBaseDays : null,
    paidLeaveDays: hasCalendar ? saved.paidLeaveDays : null,
    calcDays: hasCalendar ? saved.calcDays : null,
    recordedNormalReporting: hasCalendar ? saved.recordedNormalReporting : componentNormal,
    dayAdjustmentReporting: hasCalendar ? saved.dayAdjustmentReporting : 0,
    adjustmentSkip: hasCalendar ? saved.adjustmentSkip : null,
    normalReporting: hasCalendar ? saved.normalReporting : componentNormal,
    overtimeReporting: row.overtime_reporting != null ? Number(row.overtime_reporting) : null,
    totalReporting: row.total_reporting != null ? Number(row.total_reporting) : null,
    reportingCurrency: row.reporting_currency_code
  };
}

async function listPeriods() {
  const rows = await query(
    `SELECT month_key, status, reporting_currency_code
     FROM hr_payroll_periods
     ORDER BY month_key DESC`
  );
  return {
    periods: rows.map((row) => ({
      monthKey: row.month_key,
      status: row.status,
      reportingCurrency: row.reporting_currency_code
    }))
  };
}

async function preview(monthKey) {
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || ''))) {
    throw new HrError(400, 'PAYROLL_MONTH_INVALID', 'Dönem yıl ve ay olarak seçilmelidir.');
  }
  const period = await getPeriod(monthKey);
  if (period && period.status !== 'open') {
    const lines = await query(
      `SELECT l.*, e.full_name, e.employee_no
       FROM hr_payroll_lines l
       INNER JOIN hr_employees e ON e.id = l.employee_id
       INNER JOIN (
         SELECT employee_id, MAX(generation) AS generation
         FROM hr_payroll_lines WHERE month_key = :monthKey GROUP BY employee_id
       ) t ON t.employee_id = l.employee_id AND t.generation = l.generation
       WHERE l.month_key = :monthKey`,
      { monthKey }
    );
    return withAdvances(monthKey, period.reporting_currency_code, {
      monthKey,
      status: period.status,
      fxRate: period.fx_local_to_reporting != null ? Number(period.fx_local_to_reporting) : 1,
      fxSource: period.fx_source,
      localCurrency: period.local_currency_code,
      reportingCurrency: period.reporting_currency_code,
      source: 'snapshot',
      lines: lines.map(snapshotLine)
    });
  }
  const fx = await resolveHrReportingRate();
  if (fx.error) throw new HrError(409, fx.error, fx.message || 'Kur yok. Bordro üretilmedi.');
  const live = await liveLines(monthKey, fx);
  return withAdvances(monthKey, fx.reporting, {
    monthKey,
    status: 'open',
    fxRate: fx.rate,
    fxSource: fx.source,
    localCurrency: fx.local,
    reportingCurrency: fx.reporting,
    source: 'live',
    lines: live.lines
  });
}

async function lockMonth(monthKey, actorId) {
  const existing = await getPeriod(monthKey);
  if (existing && existing.status !== 'open') {
    return preview(monthKey);
  }
  await assertNoIncompleteAttendance(monthKey);
  await assertFiscalOpen([`${monthKey}-01`], { entity: 'hr_payroll_lock', entityRef: monthKey });
  const fx = await resolveHrReportingRate();
  if (fx.error) throw new HrError(409, fx.error, fx.message || 'Kur yok. Ay kilitlenmedi.');
  const live = await liveLines(monthKey, fx);
  const generationRows = await query(
    'SELECT COALESCE(MAX(generation), 0) AS g FROM hr_payroll_lines WHERE month_key = :monthKey',
    { monthKey }
  );
  const generation = Number(generationRows[0].g) + 1;
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `INSERT INTO hr_payroll_periods
        (month_key, status, local_currency_code, reporting_currency_code, fx_local_to_reporting, fx_source,
         monthly_work_days, monthly_work_hours, standard_daily_hours, locked_at, locked_by)
       VALUES (?,?,?,?,?,?,?,?,?, UTC_TIMESTAMP(), ?)
       ON DUPLICATE KEY UPDATE
         status = 'locked',
         local_currency_code = VALUES(local_currency_code),
         reporting_currency_code = VALUES(reporting_currency_code),
         fx_local_to_reporting = VALUES(fx_local_to_reporting),
         fx_source = VALUES(fx_source),
         monthly_work_days = VALUES(monthly_work_days),
         monthly_work_hours = VALUES(monthly_work_hours),
         standard_daily_hours = VALUES(standard_daily_hours),
         locked_at = UTC_TIMESTAMP(),
         locked_by = VALUES(locked_by)`,
      [
        monthKey, 'locked', fx.local, fx.reporting, fx.sameCurrency ? null : fx.rate, fx.source,
        live.settings.monthlyWorkDays,
        live.settings.monthlyWorkHours,
        live.settings.standardDailyHours,
        actorId
      ]
    );
    const lineIds = new Map();
    for (const line of live.lines) {
      const [inserted] = await conn.query(
        `INSERT INTO hr_payroll_lines
          (month_key, employee_id, generation, normal_hours, overtime_hours,
           official_normal_local, unofficial_normal_local, unofficial_normal_reporting,
           overtime_reporting, total_reporting, reporting_currency_code, fx_local_to_reporting, breakdown_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          monthKey, line.employeeId, generation, line.normalHours, line.overtimeHours,
          line.accrual.officialNormalLocal, line.accrual.unofficialNormalLocal, line.accrual.unofficialNormalReporting,
          line.accrual.overtimeReporting, line.totalReporting, fx.reporting,
          fx.sameCurrency ? null : fx.rate,
          JSON.stringify({ ...line.accrual, rules: live.settings.snapshot })
        ]
      );
      lineIds.set(Number(line.employeeId), Number(inserted.insertId));
    }
    await writeAllocations(conn, { monthKey, generation, lines: live.lines, lineIds, currency: fx.reporting });
    await applyAdvanceSettlements(conn, monthKey, fx.reporting, live.lines);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  return preview(monthKey);
}

async function unlockMonth(monthKey) {
  const period = await getPeriod(monthKey);
  if (!period) throw new HrError(404, 'NOT_FOUND', 'Kilitli dönem yok.');
  if (period.status === 'awaiting_payment') {
    throw new HrError(409, 'PAYMENT_PENDING', 'Ödeme bekleyen dönem açılmadı.');
  }
  if (period.status !== 'locked') {
    return { monthKey, status: period.status, snapshotKept: true };
  }
  await assertFiscalOpen([`${monthKey}-01`], { entity: 'hr_payroll_unlock', entityRef: monthKey });
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [locked] = await conn.query(
      'SELECT status FROM hr_payroll_periods WHERE month_key = ? FOR UPDATE',
      [monthKey]
    );
    if (!locked.length || locked[0].status !== 'locked') {
      throw new HrError(409, 'NOT_LOCKED', 'Kilitli dönem açılmadı.');
    }
    await conn.query(
      'DELETE FROM finance_employee_advance_settlements WHERE month_key = ?',
      [monthKey]
    );
    await conn.query(
      `UPDATE hr_payroll_periods SET status = 'open', labor_allocation_generation = NULL
       WHERE month_key = ? AND status = 'locked'`,
      [monthKey]
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  return { monthKey, status: 'open', snapshotKept: true };
}

async function requestPayment(monthKey) {
  const period = await getPeriod(monthKey);
  if (!period || period.status === 'open') {
    throw new HrError(409, 'NOT_LOCKED', 'Ödeme isteği yalnız kilitli dönem için açılır. Kasa hareketi yazılmadı.');
  }
  const lines = await query(
    `SELECT l.employee_id, l.total_reporting, l.breakdown_json, l.reporting_currency_code, l.generation
     FROM hr_payroll_lines l
     INNER JOIN (
       SELECT employee_id, MAX(generation) AS generation
       FROM hr_payroll_lines WHERE month_key = :monthKey GROUP BY employee_id
     ) t ON t.employee_id = l.employee_id AND t.generation = l.generation
     WHERE l.month_key = :monthKey`,
    { monthKey }
  );
  for (const line of lines) {
    const saved = breakdownOf(line.breakdown_json);
    const payable = saved && saved.reportingPayable != null ? Number(saved.reportingPayable) : null;
    if (payable == null || payable <= 0) continue;
    const reference = `HR-PAY-${monthKey}-${line.employee_id}-total`;
    await query(
      `INSERT INTO hr_payroll_obligations
        (month_key, employee_id, component, amount_reporting, reporting_currency_code, reference_key)
       VALUES (:monthKey, :employeeId, 'total', :amount, :currency, :reference)
       ON DUPLICATE KEY UPDATE reference_key = reference_key`,
      {
        monthKey,
        employeeId: line.employee_id,
        amount: payable,
        currency: line.reporting_currency_code,
        reference
      }
    );
  }
  await query(
    `UPDATE hr_payroll_periods SET status = 'awaiting_payment' WHERE month_key = :monthKey`,
    { monthKey }
  );
  return {
    monthKey,
    status: 'awaiting_payment',
    cashPosted: false,
    code: 'FINANCE_MODULE_MISSING',
    message: 'Yükümlülük kaydı açıldı. Kasa hareketi yok. Muhasebe modülü olmadığı için ödeme onaylanmadı.'
  };
}

async function confirmPaid() {
  throw new HrError(
    409,
    'FINANCE_MODULE_MISSING',
    'Muhasebe ödeme onayı ve kasa hareketi yok. Durum değiştirilmedi. Mükerrer kasa hareketi üretilmedi.'
  );
}

async function applyAdvance() {
  throw new HrError(
    409,
    'FINANCE_ADVANCE_SOURCE_MISSING',
    'Avans mahsubu muhasebe kaydına bağlanamadı. Mahsup yazılmadı.'
  );
}

function moneyText(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num.toFixed(6) : null;
}

function asMinor(value) {
  if (value == null || value === '') return 0n;
  return parseExact(value);
}

function idList(ids, prefix) {
  const params = {};
  const names = ids.map((id, index) => {
    const key = `${prefix}${index}`;
    params[key] = id;
    return `:${key}`;
  });
  return { params, sql: names.join(',') };
}

async function advanceSnapshot(employeeIds, currency, monthKey) {
  const snap = new Map();
  const ids = [...new Set(employeeIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length || !currency) return snap;
  const list = idList(ids, 'emp');
  let drafts = [];
  let advances = [];
  let settlements = [];
  try {
    drafts = await query(
      `SELECT employee_id, amount, currency_code
       FROM hr_payroll_advance_deductions
       WHERE month_key = :monthKey AND employee_id IN (${list.sql})`,
      { monthKey, ...list.params }
    );
    advances = await query(
      `SELECT ea.employee_id, ea.document_id, d.amount, d.currency_code
       FROM finance_employee_advances ea
       INNER JOIN finance_documents d ON d.id = ea.document_id
       WHERE d.reversed_by_id IS NULL AND ea.employee_id IN (${list.sql})`,
      list.params
    );
    settlements = await query(
      `SELECT employee_id, document_id, month_key, amount
       FROM finance_employee_advance_settlements
       WHERE employee_id IN (${list.sql})`,
      list.params
    );
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return snap;
    throw err;
  }
  const used = new Map();
  for (const row of settlements) {
    if (row.month_key === monthKey) continue;
    const key = `${row.employee_id}:${row.document_id}`;
    used.set(key, (used.get(key) || 0n) + asMinor(row.amount));
  }
  const openByEmployee = new Map();
  for (const row of advances) {
    if (row.currency_code !== currency) continue;
    const key = `${row.employee_id}:${row.document_id}`;
    const left = asMinor(row.amount) - (used.get(key) || 0n);
    if (left <= 0n) continue;
    openByEmployee.set(Number(row.employee_id), (openByEmployee.get(Number(row.employee_id)) || 0n) + left);
  }
  const deductionByEmployee = new Map();
  for (const row of drafts) {
    if (row.currency_code !== currency) continue;
    deductionByEmployee.set(Number(row.employee_id), asMinor(row.amount));
  }
  for (const id of ids) {
    snap.set(id, {
      openAdvance: toDb(openByEmployee.get(id) || 0n),
      deduction: toDb(deductionByEmployee.get(id) || 0n)
    });
  }
  return snap;
}

function decoratePayrollLine(line, extra) {
  const gross = asMinor(moneyText(line.totalReporting));
  const deduction = asMinor(extra && extra.deduction);
  const net = gross > deduction ? gross - deduction : 0n;
  return {
    ...line,
    openAdvance: extra ? extra.openAdvance : toDb(0n),
    advanceDeduction: extra ? extra.deduction : toDb(0n),
    netPay: toDb(net)
  };
}

async function withAdvances(monthKey, currency, payload) {
  const snap = await advanceSnapshot((payload.lines || []).map((line) => line.employeeId), currency, monthKey);
  return {
    ...payload,
    lines: (payload.lines || []).map((line) => decoratePayrollLine(line, snap.get(Number(line.employeeId))))
  };
}

async function applyAdvanceSettlements(conn, monthKey, currency, lines) {
  const [drafts] = await conn.query(
    'SELECT employee_id, amount, currency_code FROM hr_payroll_advance_deductions WHERE month_key = ? FOR UPDATE',
    [monthKey]
  );
  await conn.query('DELETE FROM finance_employee_advance_settlements WHERE month_key = ?', [monthKey]);
  const byEmployee = new Map(lines.map((line) => [Number(line.employeeId), line]));
  for (const draft of drafts) {
    const want = asMinor(draft.amount);
    if (want <= 0n) continue;
    const employeeId = Number(draft.employee_id);
    const line = byEmployee.get(employeeId);
    if (!line) {
      throw new HrError(409, 'DEDUCTION_EMPLOYEE', 'Kesinti yazılan personel bu bordroda yok. Ay kilitlenmedi.');
    }
    if (draft.currency_code !== currency) {
      throw new HrError(409, 'DEDUCTION_CURRENCY', 'Kesinti bordronun para biriminde olmalıdır. Ay kilitlenmedi.');
    }
    const gross = asMinor(moneyText(line.totalReporting));
    if (want > gross) {
      throw new HrError(409, 'DEDUCTION_EXCEEDS_PAY', 'Kesinti toplam alacaktan büyük. Ay kilitlenmedi.');
    }
    const [advances] = await conn.query(
      `SELECT d.id, d.amount
       FROM finance_documents d
       INNER JOIN finance_employee_advances ea ON ea.document_id = d.id
       WHERE ea.employee_id = ? AND d.currency_code = ? AND d.reversed_by_id IS NULL
       ORDER BY d.occurred_on, d.id
       FOR UPDATE`,
      [employeeId, currency]
    );
    const ids = advances.map((row) => Number(row.id));
    const used = new Map();
    if (ids.length) {
      const [prior] = await conn.query(
        `SELECT document_id, amount
         FROM finance_employee_advance_settlements
         WHERE month_key <> ? AND document_id IN (${ids.map(() => '?').join(',')})
         FOR UPDATE`,
        [monthKey, ...ids]
      );
      for (const row of prior) {
        used.set(Number(row.document_id), (used.get(Number(row.document_id)) || 0n) + asMinor(row.amount));
      }
    }
    let left = want;
    for (const advance of advances) {
      if (left <= 0n) break;
      const open = asMinor(advance.amount) - (used.get(Number(advance.id)) || 0n);
      if (open <= 0n) continue;
      const take = open < left ? open : left;
      await conn.query(
        `INSERT INTO finance_employee_advance_settlements
          (document_id, employee_id, month_key, amount, currency_code)
         VALUES (?,?,?,?,?)`,
        [Number(advance.id), employeeId, monthKey, toDb(take), currency]
      );
      left -= take;
    }
    if (left > 0n) {
      throw new HrError(409, 'DEDUCTION_EXCEEDS_ADVANCE', 'Kesinti açık avanstan büyük. Ay kilitlenmedi.');
    }
  }
}

async function saveAdvanceDeduction(monthKey, body) {
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || ''))) {
    throw new HrError(400, 'PAYROLL_MONTH_INVALID', 'Dönem yıl ve ay olarak seçilmelidir.');
  }
  const employeeId = Number(body.employeeId);
  if (!Number.isInteger(employeeId) || employeeId < 1) {
    throw new HrError(400, 'EMPLOYEE_REQUIRED', 'Personel seçilmelidir.');
  }
  const period = await getPeriod(monthKey);
  if (period && period.status !== 'open') {
    throw new HrError(409, 'MONTH_LOCKED', 'Kilitli dönemde avans kesintisi değişmez.');
  }
  let amount;
  try {
    const raw = body.amount == null || String(body.amount).trim() === '' ? '0' : body.amount;
    amount = parseExact(raw);
  } catch (err) {
    if (err instanceof AmountError) throw new HrError(400, err.code, err.message);
    throw err;
  }
  if (amount < 0n) throw new HrError(400, 'DEDUCTION_INVALID', 'Kesinti eksi olamaz.');
  const view = await preview(monthKey);
  const line = (view.lines || []).find((row) => Number(row.employeeId) === employeeId);
  if (!line) throw new HrError(404, 'NOT_FOUND', 'Personel bu bordroda yok.');
  const currency = view.reportingCurrency;
  if (!currency) throw new HrError(409, 'DEDUCTION_CURRENCY', 'Bordro para birimi yok. Kesinti yazılmadı.');
  const gross = asMinor(moneyText(line.totalReporting));
  if (amount > gross) {
    throw new HrError(409, 'DEDUCTION_EXCEEDS_PAY', 'Kesinti toplam alacaktan büyük. Kesinti yazılmadı.');
  }
  const snap = await advanceSnapshot([employeeId], currency, monthKey);
  const open = asMinor(snap.get(employeeId) && snap.get(employeeId).openAdvance);
  if (amount > open) {
    throw new HrError(409, 'DEDUCTION_EXCEEDS_ADVANCE', 'Kesinti açık avanstan büyük. Kesinti yazılmadı.');
  }
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [periods] = await conn.query(
      'SELECT status FROM hr_payroll_periods WHERE month_key = ? FOR UPDATE',
      [monthKey]
    );
    if (periods.length && periods[0].status !== 'open') {
      throw new HrError(409, 'MONTH_LOCKED', 'Kilitli dönemde avans kesintisi değişmez.');
    }
    if (amount === 0n) {
      await conn.query(
        'DELETE FROM hr_payroll_advance_deductions WHERE month_key = ? AND employee_id = ?',
        [monthKey, employeeId]
      );
    } else {
      await conn.query(
        `INSERT INTO hr_payroll_advance_deductions (month_key, employee_id, amount, currency_code)
         VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE amount = VALUES(amount), currency_code = VALUES(currency_code)`,
        [monthKey, employeeId, toDb(amount), currency]
      );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  return preview(monthKey);
}

async function employeePayFile(employeeId) {
  const id = Number(employeeId);
  if (!Number.isInteger(id) || id < 1) {
    throw new HrError(400, 'EMPLOYEE_REQUIRED', 'Personel seçilmelidir.');
  }
  const people = await query('SELECT id FROM hr_employees WHERE id = :id', { id });
  if (!people.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı.');

  const confirmedRows = await query(
    `SELECT l.month_key, l.total_reporting, l.reporting_currency_code, p.status
     FROM hr_payroll_lines l
     INNER JOIN (
       SELECT month_key, MAX(generation) AS generation
       FROM hr_payroll_lines
       WHERE employee_id = :id
       GROUP BY month_key
     ) t ON t.month_key = l.month_key AND t.generation = l.generation
     INNER JOIN hr_payroll_periods p ON p.month_key = l.month_key
     WHERE l.employee_id = :id AND p.status IN ('locked', 'awaiting_payment')
     ORDER BY l.month_key DESC`,
    { id }
  );
  let deductionRows = [];
  let settlementRows = [];
  try {
    deductionRows = await query(
      `SELECT month_key, amount, currency_code
       FROM hr_payroll_advance_deductions
       WHERE employee_id = :id`,
      { id }
    );
    settlementRows = await query(
      `SELECT document_id, month_key, amount, currency_code
       FROM finance_employee_advance_settlements
       WHERE employee_id = :id`,
      { id }
    );
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
  }
  const deductionByMonth = new Map(deductionRows.map((row) => [row.month_key, row]));
  function paySplit(gross, monthKey, currency) {
    const row = deductionByMonth.get(monthKey);
    const deduction = row && row.currency_code === currency ? asMinor(row.amount) : 0n;
    const base = asMinor(gross);
    const net = base > deduction ? base - deduction : 0n;
    return {
      amount: toDb(base),
      deduction: toDb(deduction),
      netAmount: toDb(net),
      currencyCode: currency || null
    };
  }
  const confirmed = confirmedRows.map((row) => ({
    monthKey: row.month_key,
    ...paySplit(row.total_reporting, row.month_key, row.reporting_currency_code),
    status: row.status
  }));

  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const period = await getPeriod(monthKey);
  const open = [];
  let openNote = null;
  if (!period || period.status === 'open') {
    try {
      const view = await preview(monthKey);
      const line = (view.lines || []).find((row) => Number(row.employeeId) === id);
      if (line) {
        const currency = line.reportingCurrency || view.reportingCurrency || null;
        open.push({
          monthKey,
          ...paySplit(line.totalReporting, monthKey, currency),
          status: 'open'
        });
      }
    } catch (err) {
      if (!(err instanceof HrError)) throw err;
      openNote = err.message;
    }
  }

  let advances = [];
  try {
    const rows = await query(
      `SELECT d.id AS document_id, d.document_no, d.amount, d.currency_code, d.occurred_on, d.reversed_by_id,
              a.account_code, a.name AS account_name, ea.note
       FROM finance_employee_advances ea
       INNER JOIN finance_documents d ON d.id = ea.document_id
       INNER JOIN finance_accounts a ON a.id = d.from_account_id
       WHERE ea.employee_id = :id
       ORDER BY d.occurred_on DESC, d.id DESC`,
      { id }
    );
    const partsByDoc = new Map();
    for (const part of settlementRows) {
      const key = Number(part.document_id);
      if (!partsByDoc.has(key)) partsByDoc.set(key, []);
      partsByDoc.get(key).push(part);
    }
    advances = rows.map((row) => {
      const parts = (partsByDoc.get(Number(row.document_id)) || [])
        .slice()
        .sort((a, b) => String(a.month_key).localeCompare(String(b.month_key)));
      const deducted = parts.reduce((sum, part) => sum + asMinor(part.amount), 0n);
      const original = asMinor(row.amount);
      const reversed = Boolean(row.reversed_by_id);
      const remaining = reversed || original <= deducted ? 0n : original - deducted;
      return {
        documentNo: row.document_no,
        occurredOn: isoDate(row.occurred_on),
        amount: toDb(original),
        deducted: toDb(deducted),
        remaining: toDb(remaining),
        currencyCode: row.currency_code,
        accountCode: row.account_code,
        accountName: row.account_name,
        note: row.note || null,
        reversed,
        periods: parts.map((part) => ({
          monthKey: part.month_key,
          amount: toDb(asMinor(part.amount)),
          currencyCode: part.currency_code
        }))
      };
    });
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
  }
  const openAdvanceTotals = [];
  const totals = new Map();
  for (const row of advances) {
    if (row.reversed || !row.currencyCode) continue;
    totals.set(row.currencyCode, (totals.get(row.currencyCode) || 0n) + asMinor(row.remaining));
  }
  for (const [currencyCode, amount] of totals) {
    if (amount <= 0n) continue;
    openAdvanceTotals.push({ currencyCode, amount: toDb(amount) });
  }

  return {
    confirmed,
    open,
    openNote,
    paid: [],
    advances,
    openAdvanceTotals
  };
}

module.exports = {
  preview,
  listPeriods,
  lockMonth,
  unlockMonth,
  requestPayment,
  confirmPaid,
  applyAdvance,
  employeePayFile,
  saveAdvanceDeduction
};
