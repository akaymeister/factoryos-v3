'use strict';

const { query } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { assertFiscalOpen, FiscalError } = require('./fiscalPeriodGuard');
const { ARCHIVED_MESSAGE } = require('./projectEntryGuard');
const {
  computeDailyHoursBreakdownByRules,
  computeStandardDailyMinutes,
  computeShift24Minutes,
  shift24CheckoutTooLate,
  formatShift24Clocks,
  leaveDayHours,
  attendanceDayState,
  validateAttendanceRule,
  isoDate,
  clockFromMinutes,
  formatSexagesimalHours
} = require('./hrAttendanceEngine');
const { resolveRulesForDate, tryResolveRulesForDate, ruleSnapshot } = require('./hrRuleService');
const { computePayrollAccrual, employmentCoversFullMonth, daysInCalendarMonth, calendarDayAdjustment, roundInternal6 } = require('./hrWageEngine');
const { resolveHrReportingRate } = require('./hrFxService');
const { overtimePaidForMonth } = require('./hrOvertimeEligibilityService');
const { applyMonthSalary } = require('./hrSalaryMonthService');
const { normalizeClass, FACTORY_CLASSES } = require('./hrLaborAllocation');

function roundHours(minutes) {
  return Math.round((Math.max(0, Number(minutes) || 0) / 60) * 100) / 100;
}

function clockTime(value, optional) {
  const raw = String(value || '').trim();
  if (!raw) {
    if (optional) return null;
    throw new HrError(400, 'ATTENDANCE_TIME_REQUIRED', 'Giriş ve çıkış saati zorunludur.');
  }
  const match = raw.match(/^([01]\d|2[0-3]):([0-5]\d)/);
  if (!match) throw new HrError(400, 'TIME_INVALID', 'Saat 00:00 biçiminde olmalıdır.');
  return `${match[1]}:${match[2]}`;
}

function displayTime(value) {
  if (!value) return '';
  return String(value).slice(0, 5);
}

async function assertMonthOpen(workDate) {
  const monthKey = String(workDate).slice(0, 7);
  const rows = await query(
    'SELECT status FROM hr_payroll_periods WHERE month_key = :monthKey LIMIT 1',
    { monthKey }
  );
  if (rows.length && rows[0].status !== 'open') {
    throw new HrError(409, 'MONTH_LOCKED', 'Bu ay kilitli. Günlük puantaj değiştirilmedi.');
  }
  await assertFiscalOpen([`${monthKey}-01`], { entity: 'hr_attendance', entityRef: String(workDate).slice(0, 10) });
}

async function monthIsOpen(workDate) {
  try {
    await assertMonthOpen(workDate);
    return true;
  } catch (err) {
    if (err instanceof HrError && err.code === 'MONTH_LOCKED') return false;
    if (err instanceof FiscalError) return false;
    throw err;
  }
}

function leaveKind(type) {
  if (!type) return '';
  const code = String(type.code || '').trim().toLowerCase();
  if (code === 'yillik_izin') return 'annual';
  if (code === 'ucretli_izin') return 'paid';
  if (code === 'ucretsiz_izin') return 'unpaid';
  const names = [type.nameTr, type.nameEn, type.nameRu, type.nameUz].map((name) =>
    String(name || '').trim().toLocaleLowerCase('tr')
  );
  if (names.includes('yıllık izin')) return 'annual';
  if (names.includes('ücretli izin')) return 'paid';
  if (names.includes('ücretsiz izin')) return 'unpaid';
  return '';
}

function isShift24Type(type) {
  if (!type) return false;
  const code = String(type.code || '').trim().toLowerCase();
  if (code === 'saat_24') return true;
  return [type.nameTr, type.nameEn, type.nameRu, type.nameUz].some((name) => {
    const text = String(name || '').trim().toLocaleLowerCase('tr');
    return text === '24 saat' || text === '24 hours' || text === '24 часа' || text === '24 soat';
  });
}

function isNoEntryType(type) {
  if (!type) return false;
  if (type.hourSource === 'zero') return true;
  return [type.nameTr, type.nameEn, type.nameRu, type.nameUz].some((name) =>
    String(name || '').trim().toLocaleLowerCase('tr') === 'gelmedi'
  );
}

async function loadSheetWorkType(id) {
  const rows = await query(
    `SELECT id, code, name_tr, name_en, name_ru, name_uz, work_type, hour_source, fixed_minutes, is_active
     FROM hr_work_types WHERE id = :id LIMIT 1`,
    { id: Number(id) }
  );
  if (!rows.length || !Number(rows[0].is_active)) {
    throw new HrError(400, 'WORK_TYPE_REQUIRED', 'Aktif bir çalışma şekli seçin.');
  }
  if (rows[0].work_type === 'overtime') {
    throw new HrError(400, 'OVERTIME_NOT_DAILY', 'Fazla mesai şekli günde seçilmez. Mesai bitişinden sonraki süre sunucuda fazla mesai olarak yazılır.');
  }
  return {
    id: Number(rows[0].id),
    code: rows[0].code,
    nameTr: rows[0].name_tr,
    nameEn: rows[0].name_en || '',
    nameRu: rows[0].name_ru || '',
    nameUz: rows[0].name_uz || '',
    workType: rows[0].work_type,
    hourSource: rows[0].hour_source,
    fixedMinutes: rows[0].fixed_minutes == null ? null : Number(rows[0].fixed_minutes)
  };
}

function hoursForType(type, { workDate, checkIn, checkOut, rules, preview }) {
  const kind = leaveKind(type);
  if (kind) {
    const leave = leaveDayHours(kind, workDate, rules);
    const noEntry = kind === 'unpaid' || !leave.countsAsLeave;
    return {
      totalHours: roundHours(leave.totalMinutes),
      overtimeHours: 0,
      totalClock: clockFromMinutes(leave.totalMinutes),
      overtimeClock: '0:00',
      workStatus: leave.workStatus,
      dayClosed: false,
      noEntry
    };
  }
  if (isNoEntryType(type)) {
    return {
      totalHours: 0,
      overtimeHours: 0,
      totalClock: '0:00',
      overtimeClock: '0:00',
      workStatus: 'absent',
      dayClosed: false,
      noEntry: true
    };
  }
  const day = attendanceDayState(workDate, rules);
  const shift24 = isShift24Type(type);
  const sundayClock = day.dayKey === 'sun' && type.hourSource === 'clock';
  if (!day.allowed && !sundayClock && !shift24) {
    return { totalHours: 0, overtimeHours: 0, totalClock: '0:00', overtimeClock: '0:00', workStatus: 'absent', dayClosed: true };
  }
  if (type.hourSource === 'zero') {
    return { totalHours: 0, overtimeHours: 0, totalClock: '0:00', overtimeClock: '0:00', workStatus: 'absent', dayClosed: false };
  }
  if (type.hourSource === 'fixed') {
    return {
      totalHours: roundHours(type.fixedMinutes),
      overtimeHours: 0,
      totalClock: clockFromMinutes(type.fixedMinutes),
      overtimeClock: '0:00',
      workStatus: 'paid_leave',
      dayClosed: false
    };
  }
  if (type.hourSource === 'standard_day') {
    const hours = computeDailyHoursBreakdownByRules({
      workDate,
      workStatus: 'paid_leave',
      rules
    });
    return { ...hours, workStatus: 'paid_leave', dayClosed: false };
  }
  if (!checkIn || !checkOut) {
    if (preview) return { totalHours: null, overtimeHours: null, totalClock: null, overtimeClock: null, workStatus: 'worked', dayClosed: false, pending: true };
    throw new HrError(400, 'ATTENDANCE_TIME_REQUIRED', 'Giriş ve çıkış saati zorunludur.');
  }
  if (shift24) {
    if (shift24CheckoutTooLate(checkIn, checkOut)) {
      throw new HrError(400, 'SHIFT24_CHECKOUT_ORDER', '24 saat çalışmada çıkış saati giriş saatinden büyük olamaz.');
    }
    const calc = computeShift24Minutes(checkIn, checkOut, rules);
    if (!calc) throw new HrError(409, 'HR_RULES_MISSING', '24 saat hesabı için çalışma kuralı gerekir.');
    const clocks = formatShift24Clocks(calc);
    return {
      totalHours: roundHours(calc.normalMinutes),
      overtimeHours: roundHours(calc.overtimeMinutes),
      totalClock: clocks.totalClock,
      overtimeClock: clocks.overtimeClock,
      workStatus: 'worked',
      dayClosed: false
    };
  }
  const rule = validateAttendanceRule('worked', checkIn, checkOut);
  if (rule) throw new HrError(400, 'ATTENDANCE_TIME_ORDER', 'Çıkış saati giriş saatiyle aynı olamaz.');
  const hours = computeDailyHoursBreakdownByRules({
    workDate,
    workStatus: 'worked',
    checkIn,
    checkOut,
    rules
  });
  return { ...hours, workStatus: 'worked', dayClosed: false };
}

async function resolveAttendanceHours(body, { preview = false } = {}) {
  const employeeId = Number(body.employeeId);
  const workDate = String(body.workDate || '').slice(0, 10);
  if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
    throw new HrError(400, 'ATTENDANCE_REQUIRED', 'Personel ve tarih zorunludur.');
  }
  const employees = await query(
    'SELECT hire_date, termination_date, employment_status, shift_id FROM hr_employees WHERE id = :id LIMIT 1',
    { id: employeeId }
  );
  if (!employees.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  if (employees[0].employment_status === 'draft') {
    throw new HrError(400, 'DRAFT_ATTENDANCE', 'Taslak personel için puantaj yazılmaz. Önce kayıt tamamlanır.');
  }
  const { employmentAllowsDate } = require('./hrAttendanceEngine');
  const window = employmentAllowsDate(employees[0].hire_date, employees[0].termination_date, workDate);
  if (!window.ok) {
    throw new HrError(400, window.code, 'Bu tarih personelin çalışma aralığında değil. Kayıt yazılmadı.');
  }
  const type = await loadSheetWorkType(body.workTypeId);
  const noEntry = isNoEntryType(type);
  const needsClock = !noEntry && type.hourSource === 'clock';
  const checkIn = noEntry ? null : clockTime(body.checkIn, !needsClock || preview);
  const checkOut = noEntry ? null : clockTime(body.checkOut, !needsClock || preview);
  const resolved = preview
    ? await tryResolveRulesForDate(workDate, { shiftId: employees[0].shift_id || null })
    : await resolveRulesForDate(workDate, { shiftId: employees[0].shift_id || null });
  if (preview && resolved.error) {
    throw new HrError(409, 'HR_RULES_MISSING', resolved.message);
  }
  const hours = hoursForType(type, {
    workDate,
    checkIn,
    checkOut,
    rules: resolved.rules,
    preview
  });
  return { employeeId, workDate, type, checkIn, checkOut, resolved, hours, shiftId: employees[0].shift_id || null };
}

async function resolveStoredWorkItem(employeeId, workDate, raw) {
  if (raw === undefined) {
    const rows = await query(
      `SELECT work_item_id FROM hr_attendance
       WHERE employee_id = :employeeId AND work_date = :workDate LIMIT 1`,
      { employeeId, workDate }
    );
    if (!rows.length || rows[0].work_item_id == null) return null;
    return Number(rows[0].work_item_id);
  }
  if (raw === null || raw === '') return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) {
    throw new HrError(400, 'WORK_ITEM_INVALID', 'Yapılan iş geçersiz.');
  }
  const rows = await query('SELECT id FROM hr_work_items WHERE id = :id LIMIT 1', { id });
  if (!rows.length) throw new HrError(400, 'WORK_ITEM_INVALID', 'Yapılan iş bulunamadı.');
  return id;
}

async function resolveSheetProject(raw, allowEmpty) {
  const projectId = Number(raw);
  if (!projectId) {
    if (allowEmpty) return null;
    throw new HrError(400, 'PROJECT_REQUIRED', 'Proje seçilmeden puantaj yazılmaz.');
  }
  const projects = await query('SELECT id FROM projects WHERE id = :id AND is_active = 1 LIMIT 1', { id: projectId });
  if (!projects.length) throw new HrError(400, 'PROJECT_REQUIRED', 'Proje bulunamadı. Proje boş bırakılamaz.');
  return projectId;
}

function homeUnitOf(row) {
  if (row.home_unit_type === 'factory' && row.home_factory_id != null) {
    return { type: 'factory', factoryId: Number(row.home_factory_id), projectId: null };
  }
  if (row.home_unit_type === 'project' && row.home_project_id != null) {
    return { type: 'project', factoryId: null, projectId: Number(row.home_project_id) };
  }
  return null;
}

async function resolveSheetFactory(raw) {
  const id = Number(raw);
  if (id) {
    const rows = await query('SELECT id FROM factories WHERE id = :id AND is_active = 1 LIMIT 1', { id });
    if (!rows.length) throw new HrError(400, 'FACTORY_REQUIRED', 'Fabrika bulunamadı.');
    return id;
  }
  const active = await query('SELECT id FROM factories WHERE is_active = 1 ORDER BY id LIMIT 2');
  if (active.length !== 1) throw new HrError(400, 'FACTORY_REQUIRED', 'Fabrika seçilmeden B, C veya D sınıfı yazılmaz.');
  return Number(active[0].id);
}

/**
 * Puantaj sınıfı ve günlük hedef. Personelin ana birimi burada okunmaz.
 * Sınıf gönderilmezse kayıtlı sınıf korunur; hiç sınıf yoksa eski kural sürer.
 */
/**
 * Sınıf verilmezse: yeni satır F (eksik/onaysız) yazılır; sınıfsız eski satır eski kuralda kalır;
 * sınıflı satırda sınıf korunur (açıkça boş gönderilirse F olur).
 */
async function resolveLaborTarget(body, built) {
  let cls;
  let factoryRaw = body.factoryId;
  const explicit = body.laborClass !== undefined && body.laborClass !== null && body.laborClass !== '';
  if (explicit) {
    cls = normalizeClass(body.laborClass);
    if (!cls) throw new HrError(400, 'LABOR_CLASS_INVALID', 'Puantaj sınıfı A, B, C, D, E veya F olmalıdır.');
  } else {
    const rows = await query(
      `SELECT labor_class, factory_id FROM hr_attendance
       WHERE employee_id = :employeeId AND work_date = :workDate LIMIT 1`,
      { employeeId: built.employeeId, workDate: built.workDate }
    );
    const stored = rows.length ? normalizeClass(rows[0].labor_class) : null;
    if (!rows.length) cls = 'F';
    else if (!stored) return null;
    else if (body.laborClass === undefined) {
      cls = stored;
      if (factoryRaw === undefined) factoryRaw = rows[0].factory_id;
    } else cls = 'F';
  }
  const kind = leaveKind(built.type);
  const noEntry = Boolean(built.hours.noEntry) || isNoEntryType(built.type);
  const paidLeave = kind === 'paid' || kind === 'annual' || (!kind && !noEntry && built.hours.workStatus === 'paid_leave' && built.type.workType === 'leave');
  const mismatch = () => new HrError(400, 'LABOR_CLASS_TYPE_MISMATCH', 'Puantaj sınıfı çalışma şekliyle uyuşmuyor. Kayıt yazılmadı.');
  if (cls === 'A' || cls === 'B' || cls === 'C') {
    if (kind || noEntry || built.type.workType === 'leave') throw mismatch();
  } else if (cls === 'D') {
    if (!paidLeave) throw mismatch();
  } else if (cls === 'E') {
    if (kind !== 'unpaid' && !noEntry) throw mismatch();
  }
  const hasProject = body.projectId != null && body.projectId !== '' && Number(body.projectId) > 0;
  if (cls === 'A') {
    return { laborClass: cls, projectId: await resolveSheetProject(body.projectId, false), factoryId: null };
  }
  if (FACTORY_CLASSES.has(cls)) {
    if (hasProject) {
      throw new HrError(400, 'LABOR_CLASS_TARGET_CONFLICT', 'B, C ve D sınıfı fabrikaya yazılır. Proje için A sınıfını seçin.');
    }
    return { laborClass: cls, projectId: null, factoryId: await resolveSheetFactory(factoryRaw) };
  }
  if (cls === 'E') return { laborClass: cls, projectId: null, factoryId: null };
  const projectId = await resolveSheetProject(body.projectId, true);
  const factoryId = projectId ? null : (Number(factoryRaw) ? await resolveSheetFactory(factoryRaw) : null);
  return { laborClass: cls, projectId, factoryId };
}

/** Yazmadan sınıf/hedef/çalışma şekli uyumunu doğrular (aktarım önizlemesi). */
async function checkLaborTarget(body) {
  const built = await resolveAttendanceHours(body, { preview: true });
  const labor = await resolveLaborTarget(body, built);
  if (!labor) await resolveSheetProject(body.projectId, leaveKind(built.type) === 'unpaid');
  return labor;
}

async function saveAttendance(body, actorId) {
  if (!body.workTypeId && body.workStatus) return saveAttendanceByStatus(body, actorId);
  const built = await resolveAttendanceHours(body, { preview: false });
  const labor = await resolveLaborTarget(body, built);
  const projectId = labor
    ? labor.projectId
    : await resolveSheetProject(body.projectId, leaveKind(built.type) === 'unpaid');
  const workItemId = await resolveStoredWorkItem(built.employeeId, built.workDate, body.workItemId);
  await assertMonthOpen(built.workDate);
  const note = String(body.note || '').trim().slice(0, 1000) || null;
  await query(
    `INSERT INTO hr_attendance
      (employee_id, work_date, project_id, factory_id, work_status, labor_class, work_type_id, work_item_id,
       check_in_time, check_out_time, total_hours, overtime_hours, rule_period_id, rule_snapshot_json, note, created_by)
     VALUES (:employeeId, :workDate, :projectId, :factoryId, :workStatus, :laborClass, :workTypeId, :workItemId,
       :checkIn, :checkOut, :totalHours, :overtimeHours, :rulePeriodId, :ruleSnapshot, :note, :actorId)
     ON DUPLICATE KEY UPDATE
       project_id = VALUES(project_id),
       factory_id = VALUES(factory_id),
       labor_class = VALUES(labor_class),
       work_status = VALUES(work_status),
       work_type_id = VALUES(work_type_id),
       work_item_id = VALUES(work_item_id),
       check_in_time = VALUES(check_in_time),
       check_out_time = VALUES(check_out_time),
       total_hours = VALUES(total_hours),
       overtime_hours = VALUES(overtime_hours),
       rule_period_id = VALUES(rule_period_id),
       rule_snapshot_json = VALUES(rule_snapshot_json),
       note = VALUES(note)`,
    {
      employeeId: built.employeeId,
      workDate: built.workDate,
      projectId,
      factoryId: labor ? labor.factoryId : null,
      laborClass: labor ? labor.laborClass : null,
      workStatus: built.hours.workStatus,
      workTypeId: built.type.id,
      checkIn: built.checkIn,
      checkOut: built.checkOut,
      totalHours: built.hours.totalHours,
      overtimeHours: built.hours.overtimeHours,
      rulePeriodId: built.resolved.period.id,
      ruleSnapshot: JSON.stringify(ruleSnapshot(built.resolved)),
      note,
      workItemId,
      actorId
    }
  );
  return {
    employeeId: built.employeeId,
    workDate: built.workDate,
    totalHours: built.hours.totalHours,
    overtimeHours: built.hours.overtimeHours,
    totalClock: built.hours.totalClock || formatSexagesimalHours(built.hours.totalHours),
    overtimeClock: built.hours.overtimeClock || formatSexagesimalHours(built.hours.overtimeHours),
    dayClosed: built.hours.dayClosed,
    laborClass: labor ? labor.laborClass : null,
    projectId,
    factoryId: labor ? labor.factoryId : null
  };
}

async function saveAttendanceByStatus(body, actorId) {
  const employeeId = Number(body.employeeId);
  const workDate = String(body.workDate || '').slice(0, 10);
  const projectId = Number(body.projectId);
  const workStatus = String(body.workStatus || '').trim().toLowerCase();
  if (!employeeId || !workDate || !projectId || !workStatus) {
    throw new HrError(400, 'ATTENDANCE_REQUIRED', 'Personel, tarih, proje ve çalışma durumu zorunludur.');
  }
  const employees = await query(
    'SELECT hire_date, termination_date, employment_status, shift_id FROM hr_employees WHERE id = :id LIMIT 1',
    { id: employeeId }
  );
  if (!employees.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  if (employees[0].employment_status === 'draft') {
    throw new HrError(400, 'DRAFT_ATTENDANCE', 'Taslak personel için puantaj yazılmaz. Önce kayıt tamamlanır.');
  }
  const projects = await query('SELECT id, status, archived_at FROM projects WHERE id = :id LIMIT 1', { id: projectId });
  if (!projects.length) throw new HrError(400, 'PROJECT_REQUIRED', 'Proje bulunamadı. Proje boş bırakılamaz.');
  if (projects[0].status === 'archived' || projects[0].archived_at) throw new HrError(409, 'PROJECT_ARCHIVED', ARCHIVED_MESSAGE);
  const { employmentAllowsDate } = require('./hrAttendanceEngine');
  const window = employmentAllowsDate(employees[0].hire_date, employees[0].termination_date, workDate);
  if (!window.ok) {
    throw new HrError(400, window.code, 'Bu tarih personelin çalışma aralığında değil. Kayıt yazılmadı.');
  }
  const rule = validateAttendanceRule(workStatus, body.checkIn, body.checkOut);
  if (rule) throw new HrError(400, rule.code, 'Giriş ve çıkış saati kuralı sağlanmadı.');
  await assertMonthOpen(workDate);
  const resolved = await resolveRulesForDate(workDate, { shiftId: employees[0].shift_id || null });
  const hours = computeDailyHoursBreakdownByRules({
    workDate,
    workStatus,
    checkIn: body.checkIn,
    checkOut: body.checkOut,
    rules: resolved.rules
  });
  await query(
    `INSERT INTO hr_attendance
      (employee_id, work_date, project_id, labor_class, work_status, check_in_time, check_out_time, total_hours, overtime_hours,
       rule_period_id, rule_snapshot_json, note, created_by)
     VALUES (:employeeId, :workDate, :projectId, 'F', :workStatus, :checkIn, :checkOut, :totalHours, :overtimeHours,
       :rulePeriodId, :ruleSnapshot, :note, :actorId)
     ON DUPLICATE KEY UPDATE
       project_id = VALUES(project_id),
       factory_id = NULL,
       labor_class = IF(labor_class IS NULL, NULL, 'F'),
       work_status = VALUES(work_status),
       check_in_time = VALUES(check_in_time),
       check_out_time = VALUES(check_out_time),
       total_hours = VALUES(total_hours),
       overtime_hours = VALUES(overtime_hours),
       rule_period_id = VALUES(rule_period_id),
       rule_snapshot_json = VALUES(rule_snapshot_json),
       note = VALUES(note)`,
    {
      employeeId,
      workDate,
      projectId,
      workStatus,
      checkIn: body.checkIn || null,
      checkOut: body.checkOut || null,
      totalHours: hours.totalHours,
      overtimeHours: hours.overtimeHours,
      rulePeriodId: resolved.period.id,
      ruleSnapshot: JSON.stringify(ruleSnapshot(resolved)),
      note: body.note || null,
      actorId
    }
  );
  return { employeeId, workDate, ...hours };
}

async function previewAttendance(body) {
  const built = await resolveAttendanceHours(body, { preview: true });
  return {
    employeeId: built.employeeId,
    workDate: built.workDate,
    totalHours: built.hours.totalHours,
    overtimeHours: built.hours.overtimeHours,
    totalClock: built.hours.totalClock || null,
    overtimeClock: built.hours.overtimeClock || null,
    dayClosed: Boolean(built.hours.dayClosed),
    pending: Boolean(built.hours.pending),
    noEntry: Boolean(built.hours.noEntry),
    standardDailyHours: roundHours(computeStandardDailyMinutes(built.resolved.rules)),
    standardDailyClock: clockFromMinutes(computeStandardDailyMinutes(built.resolved.rules))
  };
}

async function saveAttendanceBatch(body, actorId) {
  const workDate = String(body.workDate || '').slice(0, 10);
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) throw new HrError(400, 'ATTENDANCE_EMPTY', 'Kaydedilecek satır yok.');
  const results = [];
  for (const row of rows) {
    try {
      const saved = await saveAttendance({ ...row, workDate: row.workDate || workDate }, actorId);
      results.push({ ok: true, ...saved });
    } catch (err) {
      results.push({
        ok: false,
        employeeId: Number(row.employeeId) || null,
        workDate: String(row.workDate || workDate || '').slice(0, 10),
        message: err instanceof HrError ? err.message : 'Satır kaydedilemedi.'
      });
    }
  }
  return { workDate, results };
}

async function listDaily(workDate) {
  const day = String(workDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new HrError(400, 'DATE_INVALID', 'Tarih geçerli olmalıdır.');
  }
  const resolved = await tryResolveRulesForDate(day);
  const [people, projects, types, workItems, open, factories] = await Promise.all([
    query(
      `SELECT e.id, e.employee_no, e.full_name, e.department_id, d.name AS department_name,
              e.home_unit_type, e.home_factory_id, e.home_project_id,
              a.id AS attendance_id, a.project_id, a.factory_id, a.labor_class, a.work_type_id, a.work_item_id, a.work_status,
              a.check_in_time, a.check_out_time, a.total_hours, a.overtime_hours, a.note,
              p.project_name, wi.name AS work_item_name
       FROM hr_employees e
       LEFT JOIN hr_departments d ON d.id = e.department_id
       LEFT JOIN hr_attendance a ON a.employee_id = e.id AND a.work_date = :day
       LEFT JOIN projects p ON p.id = a.project_id
       LEFT JOIN hr_work_items wi ON wi.id = a.work_item_id
       WHERE e.employment_status = 'active'
         AND (e.hire_date IS NULL OR e.hire_date <= :day)
         AND (e.termination_date IS NULL OR e.termination_date > :day)
       ORDER BY e.full_name`,
      { day }
    ),
    query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE is_active = 1 AND status = 'active'
       ORDER BY project_name`
    ),
    query(
      `SELECT id, code, name_tr, name_en, name_ru, name_uz, work_type, hour_source, fixed_minutes
       FROM hr_work_types
       WHERE is_active = 1 AND work_type <> 'overtime'
       ORDER BY sort_order, name_tr`
    ),
    query(
      `SELECT id, name, is_active
       FROM hr_work_items
       WHERE is_active = 1
       ORDER BY sort_order, name`
    ),
    monthIsOpen(day),
    query('SELECT id, code, name FROM factories WHERE is_active = 1 ORDER BY code')
  ]);
  const typeById = new Map(types.map((row) => [Number(row.id), row]));
  const rows = people.map((row) => {
    let totalClock = row.attendance_id == null ? null : formatSexagesimalHours(row.total_hours);
    let overtimeClock = row.attendance_id == null ? null : formatSexagesimalHours(row.overtime_hours);
    const chosen = typeById.get(Number(row.work_type_id));
    if (row.attendance_id && chosen && resolved.rules && row.check_in_time && row.check_out_time && isShift24Type({
      code: chosen.code,
      nameTr: chosen.name_tr,
      nameEn: chosen.name_en,
      nameRu: chosen.name_ru,
      nameUz: chosen.name_uz
    })) {
      const clocks = formatShift24Clocks(computeShift24Minutes(
        displayTime(row.check_in_time),
        displayTime(row.check_out_time),
        resolved.rules
      ));
      if (clocks) {
        totalClock = clocks.totalClock;
        overtimeClock = clocks.overtimeClock;
      }
    }
    return {
      employeeId: Number(row.id),
      employeeNo: row.employee_no || '',
      fullName: row.full_name,
      departmentId: row.department_id == null ? null : Number(row.department_id),
      department: row.department_name || '',
      attendanceId: row.attendance_id == null ? null : Number(row.attendance_id),
      projectId: row.project_id == null ? null : Number(row.project_id),
      projectName: row.project_name || '',
      factoryId: row.factory_id == null ? null : Number(row.factory_id),
      laborClass: row.labor_class || null,
      homeUnit: homeUnitOf(row),
      workItemId: row.work_item_id == null ? null : Number(row.work_item_id),
      workItemName: row.work_item_name || '',
      workTypeId: row.work_type_id == null ? null : Number(row.work_type_id),
      workStatus: row.work_status || '',
      checkIn: displayTime(row.check_in_time),
      checkOut: displayTime(row.check_out_time),
      totalHours: row.attendance_id == null ? null : Number(row.total_hours),
      overtimeHours: row.attendance_id == null ? null : Number(row.overtime_hours),
      totalClock,
      overtimeClock,
      note: row.note || ''
    };
  });
  return {
    workDate: day,
    isLocked: !open,
    missingCount: rows.filter((row) => !row.attendanceId).length,
    missingMessage: resolved.error ? resolved.message : '',
    schedule: resolved.error ? null : (() => {
      const state = attendanceDayState(day, resolved.rules);
      return {
        standardStart: resolved.rules.standardStart,
        standardEnd: resolved.rules.standardEnd,
        dayClosed: !state.allowed && state.dayKey !== 'sun',
        sunday: state.dayKey === 'sun'
      };
    })(),
    projects: projects.map((p) => ({
      id: Number(p.id),
      code: p.project_code,
      name: p.project_name
    })),
    factories: factories.map((f) => ({ id: Number(f.id), code: f.code, name: f.name })),
    workTypes: types.map((row) => ({
      id: Number(row.id),
      code: row.code,
      nameTr: row.name_tr,
      nameEn: row.name_en || '',
      nameRu: row.name_ru || '',
      nameUz: row.name_uz || '',
      workType: row.work_type,
      hourSource: row.hour_source,
      fixedMinutes: row.fixed_minutes == null ? null : Number(row.fixed_minutes)
    })),
    workItems: workItems.map((row) => ({
      id: Number(row.id),
      name: row.name,
      isActive: Boolean(row.is_active)
    })),
    rows
  };
}

async function listEmployeeMonth(monthKey, employeeId) {
  const month = String(monthKey || '').slice(0, 7);
  const id = Number(employeeId);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HrError(400, 'MONTH_INVALID', 'Ay biçimi YYYY-MM olmalıdır.');
  if (!id) throw new HrError(400, 'EMPLOYEE_REQUIRED', 'Personel seçilmelidir.');
  const people = await query(
    'SELECT id, full_name, employee_no FROM hr_employees WHERE id = :id LIMIT 1',
    { id }
  );
  if (!people.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı.');
  const [rows, projects, types, itemRows, open, factories] = await Promise.all([
    query(
      `SELECT a.work_date, a.project_id, a.factory_id, a.labor_class, a.work_type_id, a.work_item_id, a.work_status,
              a.check_in_time, a.check_out_time, a.total_hours, a.overtime_hours, a.note,
              p.project_code, p.project_name, f.code AS factory_code, f.name AS factory_name,
              w.code, w.name_tr, w.name_en, w.name_ru, w.name_uz, w.work_type, w.hour_source, w.fixed_minutes,
              wi.name AS work_item_name
       FROM hr_attendance a
       LEFT JOIN projects p ON p.id = a.project_id
       LEFT JOIN factories f ON f.id = a.factory_id
       LEFT JOIN hr_work_types w ON w.id = a.work_type_id
       LEFT JOIN hr_work_items wi ON wi.id = a.work_item_id
       WHERE a.employee_id = :id AND a.work_date >= :start AND a.work_date < :end
       ORDER BY a.work_date`,
      { id, start: `${month}-01`, end: nextMonth(month) }
    ),
    query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE is_active = 1 AND status = 'active'
       ORDER BY project_name`
    ),
    query(
      `SELECT id, code, name_tr, name_en, name_ru, name_uz, work_type, hour_source, fixed_minutes
       FROM hr_work_types
       WHERE is_active = 1 AND work_type <> 'overtime'
       ORDER BY sort_order, name_tr`
    ),
    query(
      `SELECT id, name
       FROM hr_work_items
       WHERE is_active = 1
       ORDER BY sort_order, name`
    ),
    monthIsOpen(`${month}-01`),
    query('SELECT id, code, name FROM factories WHERE is_active = 1 ORDER BY code')
  ]);
  const days = [];
  const ruleCache = new Map();
  for (const row of rows) {
    const workDate = isoDate(row.work_date);
    let totalClock = formatSexagesimalHours(row.total_hours);
    let overtimeClock = formatSexagesimalHours(row.overtime_hours);
    const shift24 = isShift24Type({
      code: row.code,
      nameTr: row.name_tr,
      nameEn: row.name_en,
      nameRu: row.name_ru,
      nameUz: row.name_uz
    });
    if (shift24 && row.check_in_time && row.check_out_time) {
      if (!ruleCache.has(workDate)) ruleCache.set(workDate, await tryResolveRulesForDate(workDate));
      const resolvedDay = ruleCache.get(workDate);
      if (resolvedDay && resolvedDay.rules) {
        const clocks = formatShift24Clocks(computeShift24Minutes(
          displayTime(row.check_in_time),
          displayTime(row.check_out_time),
          resolvedDay.rules
        ));
        if (clocks) {
          totalClock = clocks.totalClock;
          overtimeClock = clocks.overtimeClock;
        }
      }
    }
    days.push({
      workDate,
      workStatus: row.work_status || '',
      projectId: row.project_id == null ? null : Number(row.project_id),
      factoryId: row.factory_id == null ? null : Number(row.factory_id),
      factory: [row.factory_code, row.factory_name].filter(Boolean).join(' · '),
      laborClass: row.labor_class || null,
      workItemId: row.work_item_id == null ? null : Number(row.work_item_id),
      workItemName: row.work_item_name || '',
      workTypeId: row.work_type_id == null ? null : Number(row.work_type_id),
      checkIn: displayTime(row.check_in_time),
      checkOut: displayTime(row.check_out_time),
      totalClock,
      overtimeClock,
      project: [row.project_code, row.project_name].filter(Boolean).join(' · '),
      projectCode: row.project_code || '',
      projectName: row.project_name || '',
      note: row.note || '',
      code: row.code || '',
      nameTr: row.name_tr || '',
      nameEn: row.name_en || '',
      nameRu: row.name_ru || '',
      nameUz: row.name_uz || '',
      hourSource: row.hour_source || '',
      fixedMinutes: row.fixed_minutes == null ? null : Number(row.fixed_minutes)
    });
  }
  const projectOptions = projects.map((p) => ({
    id: Number(p.id),
    code: p.project_code,
    name: p.project_name
  }));
  days.forEach((day) => {
    if (day.projectId && !projectOptions.some((item) => item.id === day.projectId)) {
      projectOptions.push({ id: day.projectId, code: day.projectCode, name: day.projectName });
    }
  });
  const workTypes = types.map((row) => ({
    id: Number(row.id),
    code: row.code,
    nameTr: row.name_tr,
    nameEn: row.name_en || '',
    nameRu: row.name_ru || '',
    nameUz: row.name_uz || '',
    workType: row.work_type,
    hourSource: row.hour_source,
    fixedMinutes: row.fixed_minutes == null ? null : Number(row.fixed_minutes)
  }));
  const workItems = itemRows.map((row) => ({ id: Number(row.id), name: row.name, isActive: true }));
  days.forEach((day) => {
    if (day.workItemId && !workItems.some((item) => item.id === day.workItemId)) {
      workItems.push({ id: day.workItemId, name: day.workItemName, isActive: false });
    }
  });
  days.forEach((day) => {
    if (day.workTypeId && !workTypes.some((item) => item.id === day.workTypeId)) {
      workTypes.push({
        id: day.workTypeId,
        code: day.code,
        nameTr: day.nameTr,
        nameEn: day.nameEn,
        nameRu: day.nameRu,
        nameUz: day.nameUz,
        workType: 'normal',
        hourSource: day.hourSource || 'clock',
        fixedMinutes: day.fixedMinutes
      });
    }
  });
  return {
    monthKey: month,
    employeeId: id,
    fullName: people[0].full_name,
    employeeNo: people[0].employee_no || '',
    locked: !open,
    projects: projectOptions,
    factories: factories.map((f) => ({ id: Number(f.id), code: f.code, name: f.name })),
    workTypes,
    workItems,
    days
  };
}

async function listMonthly(monthKey, { includePay = false } = {}) {
  const month = String(monthKey || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HrError(400, 'MONTH_INVALID', 'Ay biçimi YYYY-MM olmalıdır.');
  const rawRows = await query(
    `SELECT a.employee_id, e.full_name, e.employee_no, e.wage_plan,
            e.official_local_amount, e.unofficial_local_amount, e.unofficial_reporting_amount, e.salary_amount,
            e.hire_date, e.termination_date,
            SUM(a.total_hours) AS normal_hours, SUM(a.overtime_hours) AS overtime_hours,
            SUM(CASE WHEN a.total_hours > 0 THEN 1 ELSE 0 END) AS wage_days,
            SUM(CASE WHEN a.work_status = 'worked' AND a.total_hours > 0 THEN 1 ELSE 0 END) AS actual_work_days,
            SUM(CASE WHEN a.work_status = 'paid_leave' AND a.total_hours > 0 THEN 1 ELSE 0 END) AS paid_leave_days
     FROM hr_attendance a
     INNER JOIN hr_employees e ON e.id = a.employee_id
     WHERE a.work_date >= :start AND a.work_date < :end
     GROUP BY a.employee_id, e.full_name, e.employee_no, e.wage_plan,
              e.official_local_amount, e.unofficial_local_amount, e.unofficial_reporting_amount, e.salary_amount,
              e.hire_date, e.termination_date
     ORDER BY e.full_name`,
    { start: `${month}-01`, end: nextMonth(month) }
  );
  const rows = await applyMonthSalary(rawRows.map((row) => ({ ...row, id: row.employee_id })), month);
  let rules = null;
  try {
    rules = await resolveRulesForDate(`${month}-01`);
  } catch (err) {
    rules = null;
  }
  const fx = await resolveHrReportingRate();
  const overtimePaid = await overtimePaidForMonth(rows.map((row) => row.employee_id), month);
  const mapped = rows.map((row) => {
    const paysOvertime = overtimePaid.get(Number(row.employee_id)) !== false;
    const base = {
      employee_id: Number(row.employee_id),
      overtimePaid: paysOvertime,
      full_name: row.full_name,
      employee_no: row.employee_no,
      normal_hours: row.normal_hours,
      overtime_hours: row.overtime_hours,
      actualWorkDays: Number(row.actual_work_days || 0),
      wageBaseDays: Number(row.wage_days || 0),
      paidLeaveDays: Number(row.paid_leave_days || 0),
      reportingCurrency: fx && !fx.error ? fx.reporting : null
    };
    const [yearText, monthText] = month.split('-');
    const calendarDays = daysInCalendarMonth(Number(yearText), Number(monthText));
    const calendarDayDelta = rules
      ? calendarDayAdjustment(month, {
        workingDays: rules.rules.workingDays,
        monthlyWorkDays: rules.rules.monthlyWorkDays
      })
      : null;
    if (!rules || fx.error) {
      return {
        ...base,
        calendarDays,
        calendarDayDelta,
        appliedDayDelta: 0,
        calcDays: null,
        recordedNormalReporting: null,
        dayAdjustmentReporting: null,
        normalReporting: null,
        overtimeReporting: null,
        totalReporting: null,
        adjustmentSkip: fx.error ? 'fx_missing' : 'daily_unknown'
      };
    }
    const accrual = computePayrollAccrual({
      overtimePaid: paysOvertime,
      wagePlan: row.wage_plan,
      officialLocal: row.official_local_amount != null ? Number(row.official_local_amount) : null,
      unofficialLocal: row.unofficial_local_amount != null ? Number(row.unofficial_local_amount) : null,
      unofficialReporting: row.unofficial_reporting_amount != null ? Number(row.unofficial_reporting_amount) : null,
      fixedTotalReporting: row.wage_plan === 'official-local-unofficial-reporting' && row.salary_amount != null
        ? Number(row.salary_amount)
        : null,
      totalNormalHours: Number(row.normal_hours || 0),
      totalOvertimeHours: Number(row.overtime_hours || 0),
      wageBaseDays: Number(row.wage_days || 0),
      actualWorkDays: Number(row.actual_work_days || 0),
      paidLeaveDays: Number(row.paid_leave_days || 0),
      employmentCoversFullMonth: employmentCoversFullMonth(isoDate(row.hire_date), isoDate(row.termination_date), month),
      monthKey: month,
      workingDays: rules.rules.workingDays,
      monthlyWorkDays: rules.rules.monthlyWorkDays,
      monthlyWorkHours: rules.derived.monthlyWorkHours,
      standardDailyHours: rules.derived.standardDailyHours,
      localCurrency: fx.local,
      reportingCurrency: fx.reporting,
      fxRate: fx.rate
    });
    if (accrual.error) {
      return { ...base, adjustmentSkip: accrual.error, dayAdjustmentReporting: null, normalReporting: null };
    }
    return {
      ...base,
      calendarDays: accrual.calendarDays,
      calendarDayDelta: accrual.calendarDayDelta,
      appliedDayDelta: accrual.appliedDayDelta,
      calcDays: accrual.calcDays,
      recordedNormalReporting: accrual.recordedNormalReporting,
      dayAdjustmentReporting: accrual.dayAdjustmentReporting,
      adjustmentSkip: accrual.adjustmentSkip,
      normalReporting: accrual.normalReporting,
      overtimeReporting: accrual.overtimeReporting,
      totalReporting: accrual.totalReporting,
      officialResultLocal: accrual.officialResultLocal,
      unofficialResultLocal: accrual.unofficialResultLocal,
      unofficialResultReporting: accrual.unofficialResultReporting
    };
  });
  const visibleRows = includePay ? mapped : mapped.map((row) => {
    const copy = { ...row };
    delete copy.officialResultLocal;
    delete copy.unofficialResultLocal;
    delete copy.unofficialResultReporting;
    return copy;
  });
  const payload = {
    monthKey: month,
    localCurrency: fx && !fx.error ? fx.local : null,
    reportingCurrency: fx && !fx.error ? fx.reporting : null,
    rows: visibleRows
  };
  if (includePay) payload.totals = monthlyTotals(mapped, Boolean(rules) && !fx.error);
  return payload;
}

function sumAmount(rows, key) {
  let sum = 0;
  for (const row of rows) {
    const n = Number(row[key]);
    if (!Number.isFinite(n)) continue;
    sum += n;
  }
  return roundInternal6(sum);
}

function monthlyTotals(rows, moneyReady) {
  const normalHours = rows.reduce((sum, row) => sum + Number(row.normal_hours || 0), 0);
  const overtimeHours = rows.reduce((sum, row) => sum + Number(row.overtime_hours || 0), 0);
  const normalRounded = Math.round(normalHours * 100) / 100;
  const overtimeRounded = Math.round(overtimeHours * 100) / 100;
  return {
    employeeCount: rows.length,
    totalNormalHours: normalRounded,
    totalOvertimeHours: overtimeRounded,
    totalNormalClock: formatSexagesimalHours(normalRounded),
    totalOvertimeClock: formatSexagesimalHours(overtimeRounded),
    officialPayLocal: moneyReady ? sumAmount(rows, 'officialResultLocal') : null,
    unofficialPayLocal: moneyReady ? sumAmount(rows, 'unofficialResultLocal') : null,
    unofficialPayReporting: moneyReady ? sumAmount(rows, 'unofficialResultReporting') : null,
    overtimePayReporting: moneyReady ? sumAmount(rows, 'overtimeReporting') : null,
    totalPayReporting: moneyReady ? sumAmount(rows, 'totalReporting') : null
  };
}

function isSundayDate(iso) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y || !m || !d) return false;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
}

async function listAnnualLeave(yearRaw) {
  const year = Number(yearRaw);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new HrError(400, 'YEAR_INVALID', 'Yıl 2000 ile 2100 arasında olmalıdır.');
  }
  const rows = await query(
    `SELECT e.id AS employee_id, e.full_name, e.employee_no,
            a.work_date, a.total_hours, a.work_status
     FROM hr_attendance a
     INNER JOIN hr_employees e ON e.id = a.employee_id
     INNER JOIN hr_work_types w ON w.id = a.work_type_id
     WHERE w.code = 'yillik_izin'
       AND a.work_date >= :start AND a.work_date < :end
     ORDER BY e.full_name, a.work_date`,
    { start: `${year}-01-01`, end: `${year + 1}-01-01` }
  );
  const people = new Map();
  const days = [];
  for (const row of rows) {
    const workDate = isoDate(row.work_date);
    const sunday = isSundayDate(workDate) || row.work_status === 'leave_excluded';
    const hours = Number(row.total_hours || 0);
    const counted = !sunday && hours > 0;
    const employeeId = Number(row.employee_id);
    if (!people.has(employeeId)) {
      people.set(employeeId, {
        employeeId,
        fullName: row.full_name,
        employeeNo: row.employee_no || '',
        leaveDays: 0,
        sundayDays: 0,
        totalHours: 0
      });
    }
    const person = people.get(employeeId);
    if (counted) person.leaveDays += 1;
    if (sunday) person.sundayDays += 1;
    person.totalHours += hours;
    days.push({
      employeeId,
      fullName: row.full_name,
      employeeNo: row.employee_no || '',
      workDate,
      counted,
      totalClock: formatSexagesimalHours(hours)
    });
  }
  const summary = [...people.values()].map((person) => {
    const totalHours = Math.round(person.totalHours * 100) / 100;
    return { ...person, totalHours, totalClock: formatSexagesimalHours(totalHours) };
  });
  return { year, rows: summary, days };
}

function nextMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 10);
}

module.exports = {
  saveAttendance,
  checkLaborTarget,
  previewAttendance,
  saveAttendanceBatch,
  listDaily,
  listMonthly,
  listEmployeeMonth,
  listAnnualLeave,
  nextMonth
};
