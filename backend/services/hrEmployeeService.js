'use strict';

const fs = require('fs');
const path = require('path');
const { query } = require('../config/db');
const { getPool } = require('../config/db');
const { computeSalaryPlan, componentDaily, parseWageAmount } = require('./hrWageEngine');
const { resolveHrReportingRate } = require('./hrFxService');
const {
  FROM_START,
  effectiveMonthForChange,
  recordOvertimeChange,
  overtimeHistory
} = require('./hrOvertimeEligibilityService');

const PHOTO_DIR = path.join(__dirname, '../../frontend/public/uploads/hr');
const PHOTO_PREFIX = '/uploads/hr/';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class HrError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function dateOnly(v) {
  if (!v) return null;
  if (v instanceof Date) {
    const y = v.getUTCFullYear();
    const m = String(v.getUTCMonth() + 1).padStart(2, '0');
    const d = String(v.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s.slice(0, 10);
}

function mapEmployee(row, extras = {}) {
  if (!row) return null;
  return {
    id: Number(row.id),
    employeeNo: row.employee_no,
    fullName: row.full_name,
    firstName: row.first_name || '',
    middleName: row.middle_name || '',
    lastName: row.last_name || '',
    email: row.email || '',
    phone: row.phone || '',
    identityType: row.identity_type || '',
    identityNo: row.identity_no || '',
    birthDate: dateOnly(row.birth_date) || '',
    gender: row.gender || '',
    marital: row.marital_status || '',
    nationality: row.nationality || '',
    country: row.country || '',
    region: row.region_name || '',
    city: row.city || '',
    address: row.address_line || '',
    location: row.location_name || '',
    hireDate: dateOnly(row.hire_date) || '',
    terminationDate: dateOnly(row.termination_date) || '',
    employmentStatus: row.employment_status,
    departmentId: row.department_id != null ? Number(row.department_id) : null,
    department: row.department_name || '',
    positionId: row.position_id != null ? Number(row.position_id) : null,
    position: row.position_name || '',
    workSystemId: row.work_system_id != null ? Number(row.work_system_id) : null,
    workSystem: row.work_system_name || '',
    shiftId: row.shift_id != null ? Number(row.shift_id) : null,
    shift: row.shift_name || '',
    overtimePaid: row.overtime_paid == null ? true : Boolean(row.overtime_paid),
    telegramOn: Boolean(row.telegram_enabled),
    telegramUser: row.telegram_username || '',
    photoPath: row.photo_path || '',
    photoX: Number(row.photo_x ?? 50),
    photoY: Number(row.photo_y ?? 50),
    homeUnit: mapHomeUnit(row),
    ...extras
  };
}

function mapHomeUnit(row) {
  if (row.home_unit_type === 'factory' && row.home_factory_id != null) {
    return { type: 'factory', factoryId: Number(row.home_factory_id), projectId: null };
  }
  if (row.home_unit_type === 'project' && row.home_project_id != null) {
    return { type: 'project', factoryId: null, projectId: Number(row.home_project_id) };
  }
  return null;
}

/** "factory:1" / "project:5" / { type, factoryId|projectId } / boş → bağlı birim yok. */
async function resolveHomeUnit(raw) {
  if (raw == null || raw === '') return { type: null, factoryId: null, projectId: null };
  let type;
  let ref;
  if (typeof raw === 'string') {
    [type, ref] = raw.split(':');
  } else {
    type = raw.type;
    ref = type === 'factory' ? raw.factoryId : raw.projectId;
  }
  const id = Number(ref);
  if (!['factory', 'project'].includes(type) || !Number.isInteger(id) || id <= 0) {
    throw new HrError(400, 'HOME_UNIT_INVALID', 'Ana bağlı birim fabrika veya proje olarak seçilmelidir.');
  }
  const rows = type === 'factory'
    ? await query('SELECT id FROM factories WHERE id = :id AND is_active = 1 LIMIT 1', { id })
    : await query('SELECT id FROM projects WHERE id = :id AND is_active = 1 LIMIT 1', { id });
  if (!rows.length) throw new HrError(400, 'HOME_UNIT_INVALID', 'Seçilen bağlı birim bulunamadı.');
  return { type, factoryId: type === 'factory' ? id : null, projectId: type === 'project' ? id : null };
}

const HOME_UNIT_SQL = 'UPDATE hr_employees SET home_unit_type = ?, home_factory_id = ?, home_project_id = ? WHERE id = ?';

function storedAmount(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function salaryView(row, daily) {
  const officialLocal = storedAmount(row.official_local_amount);
  const unofficialLocal = storedAmount(row.unofficial_local_amount);
  const unofficialReporting = storedAmount(row.unofficial_reporting_amount);
  const totalReporting = storedAmount(row.salary_amount);
  const plan = row.wage_plan;
  let enteredTotal = officialLocal;
  let enteredCurrency = row.local_currency_code || '';
  let enteredOfficial = officialLocal || 0;
  if (plan === 'both-local') {
    enteredTotal = Math.round(((officialLocal || 0) + (unofficialLocal || 0)) * 1e6) / 1e6;
    enteredCurrency = row.local_currency_code || '';
    enteredOfficial = officialLocal || 0;
  } else if (plan === 'official-local-unofficial-reporting') {
    enteredTotal = totalReporting;
    enteredCurrency = row.reporting_currency_code || '';
    enteredOfficial = officialLocal || 0;
  } else if (plan === 'unofficial-reporting') {
    enteredTotal = unofficialReporting;
    enteredCurrency = row.reporting_currency_code || '';
    enteredOfficial = 0;
  }
  return {
    wagePlan: plan,
    localCurrency: row.local_currency_code,
    reportingCurrency: row.reporting_currency_code,
    officialLocal,
    unofficialLocal,
    unofficialReporting,
    totalReporting,
    enteredTotal,
    enteredCurrency,
    enteredOfficial,
    fxRate: row.fx_local_to_reporting != null ? Number(row.fx_local_to_reporting) : null,
    fxSource: row.fx_source,
    daily
  };
}

const SELECT_EMP = `
  SELECT e.*, d.name AS department_name, p.name AS position_name,
         w.name AS work_system_name, s.name AS shift_name
  FROM hr_employees e
  LEFT JOIN hr_departments d ON d.id = e.department_id
  LEFT JOIN hr_positions p ON p.id = e.position_id
  LEFT JOIN hr_work_systems w ON w.id = e.work_system_id
  LEFT JOIN hr_shifts s ON s.id = e.shift_id
`;

function todayIso() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

async function dailyFor(row) {
  // hrRuleService bu modülden HrError aldığı için geç yüklenir.
  const { tryResolveRulesForDate } = require('./hrRuleService');
  const resolved = await tryResolveRulesForDate(todayIso(), { shiftId: row.shift_id || null });
  const days = resolved.error ? 0 : resolved.rules.monthlyWorkDays;
  const standard = resolved.error ? 0 : resolved.derived.standardDailyHours;
  return {
    officialLocal: componentDaily(row.official_local_amount != null ? Number(row.official_local_amount) : null, days, standard),
    unofficialLocal: componentDaily(row.unofficial_local_amount != null ? Number(row.unofficial_local_amount) : null, days, standard),
    unofficialReporting: componentDaily(row.unofficial_reporting_amount != null ? Number(row.unofficial_reporting_amount) : null, days, standard),
    monthlyWorkDays: days,
    standardDailyHours: standard || null,
    dailyReason: resolved.error ? resolved.message : null
  };
}

async function listEmployees({ canViewSalary }) {
  const rows = await query(`${SELECT_EMP} ORDER BY e.full_name`);
  const employees = [];
  for (const row of rows) {
    const item = mapEmployee(row);
    if (canViewSalary) item.salary = salaryView(row, null);
    employees.push(item);
  }
  return { employees, persistence: 'hr_employees' };
}

async function getEmployee(id, { canViewSalary }) {
  const rows = await query(`${SELECT_EMP} WHERE e.id = :id LIMIT 1`, { id });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  const row = rows[0];
  const item = mapEmployee(row);
  if (canViewSalary) item.salary = salaryView(row, await dailyFor(row));
  const history = canViewSalary
    ? await query(
      `SELECT effective_from, reason, salary_amount, salary_currency, wage_plan
       FROM hr_compensation_history WHERE employee_id = :id
       ORDER BY DATE_FORMAT(effective_from, '%Y-%m'), created_at, id`,
      { id }
    )
    : [];
  item.wageHistory = history.map((h) => ({
    date: dateOnly(h.effective_from),
    note: h.reason || '',
    total: h.salary_amount != null ? Number(h.salary_amount) : null,
    code: h.salary_currency || ''
  }));
  item.overtimeHistory = await overtimeHistory(id);
  item.overtimeNextEffective = await effectiveMonthForChange();
  return item;
}

function assertEmail(email) {
  if (!email) return null;
  if (!EMAIL_RE.test(email)) throw new HrError(400, 'EMAIL_INVALID', 'E-posta zorunlu değildir. Doldurulursa geçerli bir adres olmalıdır.');
  return email;
}

function assertDates(hireDate, terminationDate) {
  if (!hireDate) throw new HrError(400, 'HIRE_REQUIRED', 'İşe giriş tarihi zorunludur.');
  if (terminationDate && terminationDate < hireDate) {
    throw new HrError(400, 'EXIT_BEFORE_HIRE', 'İşten çıkış tarihi işe girişten önce olamaz.');
  }
}

async function assertOrg(departmentId, positionId) {
  if (!departmentId || !positionId) throw new HrError(400, 'ORG_REQUIRED', 'Departman ve pozisyon zorunludur.');
  const rows = await query(
    `SELECT id FROM hr_positions WHERE id = :id AND department_id = :departmentId AND is_active = 1 LIMIT 1`,
    { id: positionId, departmentId }
  );
  if (!rows.length) throw new HrError(400, 'POSITION_DEPARTMENT', 'Pozisyon seçilen departmana bağlı değil.');
}

async function buildSalary(body) {
  const fx = await resolveHrReportingRate();
  if (fx.error) {
    throw new HrError(409, fx.error, fx.message || 'Kur çözülemedi. Tutar yazılmadı.');
  }
  const plan = computeSalaryPlan({
    wagePlan: body.wagePlan,
    totalAmount: body.totalAmount,
    officialAmount: body.officialAmount,
    officialLocal: body.officialLocal,
    localCurrency: fx.local,
    reportingCurrency: fx.reporting,
    fxRate: fx.rate
  });
  if (!plan.isValid) {
    const messages = {
      salary_amount_invalid: 'Toplam maaş yazılmalıdır.',
      official_salary_invalid: 'Resmi tutar 0 veya daha büyük olmalıdır.',
      salary_unofficial_negative: 'Resmi tutar toplamı aşıyor. Gayri resmi tutar yazılmadı.',
      salary_fx_required: 'Kur yok. Tutar yazılmadı.'
    };
    const code = plan.errors[0].code;
    throw new HrError(400, code, messages[code] || 'Maaş planı geçersiz. Tutar yazılmadı.');
  }
  return { fx, plan };
}

function hasWagePayload(body) {
  return body && (body.wagePlan != null || body.totalAmount != null || body.officialAmount != null || body.officialLocal != null);
}

function optionalId(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function wageAmountsEntered(body) {
  const raw = body.totalAmount != null && String(body.totalAmount).trim() !== ''
    ? body.totalAmount
    : body.officialLocal;
  const total = parseWageAmount(raw);
  return total != null && total > 0;
}

const DRAFT_NAME = 'Taslak';

function namePart(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 100);
}

function hasNamePayload(body) {
  return ['firstName', 'middleName', 'lastName', 'fullName'].some((k) => body[k] !== undefined);
}

function resolveName(body, current, asDraft) {
  let parts;
  if (!hasNamePayload(body) && current) {
    parts = { first: current.first_name || '', middle: current.middle_name || '', last: current.last_name || '' };
  } else if (body.firstName !== undefined || body.middleName !== undefined || body.lastName !== undefined) {
    parts = { first: namePart(body.firstName), middle: namePart(body.middleName), last: namePart(body.lastName) };
  } else {
    const words = namePart(body.fullName).split(' ').filter(Boolean);
    parts = {
      first: words[0] || '',
      middle: words.length > 2 ? words.slice(1, -1).join(' ') : '',
      last: words.length > 1 ? words[words.length - 1] : ''
    };
  }
  if (!asDraft && (!parts.first || !parts.last)) {
    throw new HrError(400, 'NAME_REQUIRED', 'Ad ve soyad zorunludur.');
  }
  const fullName = [parts.first, parts.middle, parts.last].filter(Boolean).join(' ') || DRAFT_NAME;
  return {
    fullName,
    firstName: parts.first || null,
    middleName: parts.middle || null,
    lastName: parts.last || null
  };
}

async function resolveSalary(body, canManageSalary, asDraft) {
  if (hasWagePayload(body) && !canManageSalary) {
    throw new HrError(403, 'FORBIDDEN', 'Ücret düzenleme yetkisi yok.');
  }
  if (!canManageSalary || !body.wagePlan) return { salary: null, wageWarning: null };
  if (asDraft && !wageAmountsEntered(body)) return { salary: null, wageWarning: null };
  try {
    return { salary: await buildSalary(body), wageWarning: null };
  } catch (err) {
    if (asDraft && err instanceof HrError) return { salary: null, wageWarning: err.message };
    throw err;
  }
}

async function insertHistory(conn, employeeId, plan, fx, reason, actorId, effectiveFrom) {
  await conn.query(
    `INSERT INTO hr_compensation_history
      (employee_id, effective_from, wage_plan, local_currency_code, reporting_currency_code,
       official_local_amount, unofficial_local_amount, unofficial_reporting_amount,
       salary_amount, salary_currency, fx_local_to_reporting, reason, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE
       wage_plan = VALUES(wage_plan),
       local_currency_code = VALUES(local_currency_code),
       reporting_currency_code = VALUES(reporting_currency_code),
       official_local_amount = VALUES(official_local_amount),
       unofficial_local_amount = VALUES(unofficial_local_amount),
       unofficial_reporting_amount = VALUES(unofficial_reporting_amount),
       salary_amount = VALUES(salary_amount),
       salary_currency = VALUES(salary_currency),
       reason = VALUES(reason),
       fx_local_to_reporting = VALUES(fx_local_to_reporting),
       created_by = VALUES(created_by),
       created_at = CURRENT_TIMESTAMP`,
    [
      employeeId, effectiveFrom, plan.wagePlan, plan.localCurrency, plan.reportingCurrency,
      plan.officialLocal, plan.unofficialLocal, plan.unofficialReporting,
      plan.totalReporting, plan.reportingCurrency, plan.sameCurrency ? null : plan.fxRate,
      reason || null, actorId
    ]
  );
}

async function createEmployee(body, actorId, { canManageSalary }) {
  const asDraft = Boolean(body.asDraft);
  const name = resolveName(body, null, asDraft);
  const hireDate = dateOnly(body.hireDate);
  const terminationDate = asDraft ? null : dateOnly(body.terminationDate);
  assertEmail(String(body.email || '').trim());
  if (asDraft) {
    const departmentId = optionalId(body.departmentId);
    const positionId = optionalId(body.positionId);
    if (departmentId && positionId) await assertOrg(departmentId, positionId);
  } else {
    assertDates(hireDate, terminationDate);
    await assertOrg(body.departmentId, body.positionId);
    if (terminationDate && !body.confirmExit) {
      throw new HrError(400, 'EXIT_CONFIRM', 'Çıkış tarihi pasife alma adımında kaydedilir.');
    }
  }
  const { salary, wageWarning } = await resolveSalary(body, canManageSalary, asDraft);
  const telegramOn = Boolean(body.telegramOn);
  const overtimePaid = body.overtimePaid === undefined ? true : Boolean(body.overtimePaid);
  const homeUnit = body.homeUnit === undefined ? null : await resolveHomeUnit(body.homeUnit);
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [result] = await conn.query(
      `INSERT INTO hr_employees
        (full_name, first_name, middle_name, last_name, email, phone, identity_type, identity_no, birth_date, gender, marital_status, nationality,
         country, region_name, city, address_line, location_name, hire_date, termination_date, employment_status,
         department_id, position_id, work_system_id, shift_id, overtime_paid, telegram_enabled, telegram_username,
         wage_plan, local_currency_code, reporting_currency_code, official_local_amount, unofficial_local_amount,
         unofficial_reporting_amount, salary_amount, salary_currency, fx_local_to_reporting, fx_source, photo_x, photo_y)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        name.fullName,
        name.firstName,
        name.middleName,
        name.lastName,
        String(body.email || '').trim() || null,
        body.phone || null,
        body.identityType || null,
        body.identityNo || null,
        dateOnly(body.birthDate),
        body.gender || null,
        body.marital || null,
        body.nationality || null,
        body.country || null,
        body.region || null,
        body.city || null,
        body.address || null,
        body.location || null,
        hireDate,
        null,
        asDraft ? 'draft' : 'active',
        asDraft ? optionalId(body.departmentId) : body.departmentId,
        asDraft ? optionalId(body.positionId) : body.positionId,
        body.workSystemId || null,
        body.shiftId || null,
        overtimePaid ? 1 : 0,
        telegramOn ? 1 : 0,
        telegramOn ? (body.telegramUser || null) : null,
        salary ? salary.plan.wagePlan : null,
        salary ? salary.plan.localCurrency : null,
        salary ? salary.plan.reportingCurrency : null,
        salary ? salary.plan.officialLocal : null,
        salary ? salary.plan.unofficialLocal : null,
        salary ? salary.plan.unofficialReporting : null,
        salary ? salary.plan.totalReporting : null,
        salary ? salary.plan.reportingCurrency : null,
        salary && !salary.plan.sameCurrency ? salary.plan.fxRate : null,
        salary ? salary.fx.source : null,
        Number(body.photoX ?? 50),
        Number(body.photoY ?? 50)
      ]
    );
    const id = result.insertId;
    const employeeNo = `SIC-${String(id).padStart(6, '0')}`;
    await conn.query('UPDATE hr_employees SET employee_no = ? WHERE id = ?', [employeeNo, id]);
    if (homeUnit && homeUnit.type) {
      await conn.query(HOME_UNIT_SQL, [homeUnit.type, homeUnit.factoryId, homeUnit.projectId, id]);
    }
    await recordOvertimeChange(conn, { employeeId: id, overtimePaid, actorId, effectiveMonth: FROM_START });
    if (salary) {
      const effective = hireDate || new Date().toISOString().slice(0, 10);
      await insertHistory(conn, id, salary.plan, salary.fx, body.wageNote || (asDraft ? 'Taslak' : 'İşe giriş'), actorId, effective);
    }
    await conn.commit();
    const created = await getEmployee(id, { canViewSalary: true });
    if (wageWarning) created.wageWarning = wageWarning;
    return created;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function updateEmployee(id, body, actorId, { canManageSalary }) {
  const currentRows = await query('SELECT * FROM hr_employees WHERE id = :id LIMIT 1', { id });
  if (!currentRows.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  const current = currentRows[0];
  const asDraft = Boolean(body.asDraft);
  if (asDraft && current.employment_status !== 'draft') {
    throw new HrError(409, 'NOT_DRAFT', 'Kayıtlı personel taslağa çevrilmez.');
  }
  const hireDate = asDraft ? dateOnly(body.hireDate) : dateOnly(body.hireDate || current.hire_date);
  const terminationDate = asDraft
    ? null
    : (body.terminationDate !== undefined ? dateOnly(body.terminationDate) : dateOnly(current.termination_date));
  if (body.email !== undefined) assertEmail(String(body.email || '').trim());
  const departmentId = asDraft ? optionalId(body.departmentId) : (body.departmentId || current.department_id);
  const positionId = asDraft ? optionalId(body.positionId) : (body.positionId || current.position_id);
  if (asDraft) {
    if (departmentId && positionId) await assertOrg(departmentId, positionId);
  } else {
    assertDates(hireDate, terminationDate);
    if (body.departmentId || body.positionId) await assertOrg(departmentId, positionId);
  }
  const name = resolveName(body, current, asDraft || !hasNamePayload(body));
  const { salary, wageWarning } = await resolveSalary(body, canManageSalary, asDraft);
  const status = asDraft ? 'draft' : (terminationDate ? 'passive' : 'active');
  const telegramOn = body.telegramOn !== undefined ? Boolean(body.telegramOn) : Boolean(current.telegram_enabled);
  const homeUnit = body.homeUnit === undefined ? null : await resolveHomeUnit(body.homeUnit);
  await query(
    `UPDATE hr_employees SET
      full_name = :fullName, first_name = :firstName, middle_name = :middleName, last_name = :lastName,
      email = :email, phone = :phone, identity_type = :identityType,
      identity_no = :identityNo, birth_date = :birthDate, gender = :gender, marital_status = :marital,
      nationality = :nationality, country = :country, region_name = :region, city = :city,
      address_line = :address, location_name = :location, hire_date = :hireDate,
      termination_date = :terminationDate, employment_status = :status,
      department_id = :departmentId, position_id = :positionId, work_system_id = :workSystemId,
      shift_id = :shiftId, telegram_enabled = :telegramOn, telegram_username = :telegramUser,
      photo_x = :photoX, photo_y = :photoY
     WHERE id = :id`,
    {
      id,
      fullName: hasNamePayload(body) ? name.fullName : current.full_name,
      firstName: name.firstName,
      middleName: name.middleName,
      lastName: name.lastName,
      email: body.email !== undefined ? (String(body.email || '').trim() || null) : current.email,
      phone: body.phone !== undefined ? body.phone : current.phone,
      identityType: body.identityType !== undefined ? body.identityType : current.identity_type,
      identityNo: body.identityNo !== undefined ? body.identityNo : current.identity_no,
      birthDate: body.birthDate !== undefined ? dateOnly(body.birthDate) : dateOnly(current.birth_date),
      gender: body.gender !== undefined ? body.gender : current.gender,
      marital: body.marital !== undefined ? body.marital : current.marital_status,
      nationality: body.nationality !== undefined ? body.nationality : current.nationality,
      country: body.country !== undefined ? body.country : current.country,
      region: body.region !== undefined ? body.region : current.region_name,
      city: body.city !== undefined ? body.city : current.city,
      address: body.address !== undefined ? body.address : current.address_line,
      location: body.location !== undefined ? body.location : current.location_name,
      hireDate,
      terminationDate,
      status,
      departmentId,
      positionId,
      workSystemId: body.workSystemId !== undefined ? body.workSystemId : current.work_system_id,
      shiftId: body.shiftId !== undefined ? body.shiftId : current.shift_id,
      telegramOn: telegramOn ? 1 : 0,
      telegramUser: telegramOn ? (body.telegramUser !== undefined ? body.telegramUser : current.telegram_username) : null,
      photoX: body.photoX !== undefined ? Number(body.photoX) : current.photo_x,
      photoY: body.photoY !== undefined ? Number(body.photoY) : current.photo_y
    }
  );
  if (homeUnit) {
    await getPool().query(HOME_UNIT_SQL, [homeUnit.type, homeUnit.factoryId, homeUnit.projectId, id]);
  }
  const currentOvertime = current.overtime_paid == null ? true : Boolean(current.overtime_paid);
  if (body.overtimePaid !== undefined && Boolean(body.overtimePaid) !== currentOvertime) {
    const pool = getPool();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const nextValue = Boolean(body.overtimePaid);
      const effectiveMonth = current.employment_status === 'draft'
        ? FROM_START
        : await effectiveMonthForChange(conn);
      await conn.query('UPDATE hr_employees SET overtime_paid = ? WHERE id = ?', [nextValue ? 1 : 0, id]);
      await recordOvertimeChange(conn, { employeeId: id, overtimePaid: nextValue, actorId, effectiveMonth });
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }
  if (salary) {
    const pool = getPool();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(
        `UPDATE hr_employees SET wage_plan=?, local_currency_code=?, reporting_currency_code=?,
          official_local_amount=?, unofficial_local_amount=?, unofficial_reporting_amount=?,
          salary_amount=?, salary_currency=?, fx_local_to_reporting=?, fx_source=?
         WHERE id=?`,
        [
          salary.plan.wagePlan, salary.plan.localCurrency, salary.plan.reportingCurrency,
          salary.plan.officialLocal, salary.plan.unofficialLocal, salary.plan.unofficialReporting,
          salary.plan.totalReporting, salary.plan.reportingCurrency,
          salary.plan.sameCurrency ? null : salary.plan.fxRate, salary.fx.source, id
        ]
      );
      const effective = dateOnly(body.wageEffectiveFrom) || new Date().toISOString().slice(0, 10);
      await insertHistory(conn, id, salary.plan, salary.fx, body.wageNote || 'Ücret güncellemesi', actorId, effective);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }
  const updated = await getEmployee(id, { canViewSalary: Boolean(canManageSalary) });
  if (wageWarning) updated.wageWarning = wageWarning;
  return updated;
}

async function deleteDraftEmployee(id) {
  const rows = await query(
    'SELECT employment_status, photo_path FROM hr_employees WHERE id = :id LIMIT 1',
    { id }
  );
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  if (rows[0].employment_status !== 'draft') {
    throw new HrError(409, 'DRAFT_ONLY', 'Yalnızca taslak personel silinir.');
  }
  const rel = rows[0].photo_path || '';
  if (rel.startsWith(PHOTO_PREFIX)) {
    const full = path.join(PHOTO_DIR, path.basename(rel));
    if (fs.existsSync(full)) fs.unlinkSync(full);
  }
  await query('DELETE FROM hr_employees WHERE id = :id AND employment_status = \'draft\'', { id });
  return { deleted: true, id: Number(id) };
}

async function deactivateEmployee(id, terminationDate) {
  const rows = await query('SELECT hire_date, employment_status FROM hr_employees WHERE id = :id', { id });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  if (rows[0].employment_status === 'draft') {
    throw new HrError(409, 'DRAFT_EXIT', 'Taslak personel pasif yapılmaz. Kayıt tamamlanır veya taslak silinir.');
  }
  const exit = dateOnly(terminationDate);
  if (!exit) throw new HrError(400, 'EXIT_REQUIRED', 'İşten çıkış tarihi zorunludur.');
  const hire = dateOnly(rows[0].hire_date);
  if (hire && exit < hire) throw new HrError(400, 'EXIT_BEFORE_HIRE', 'İşten çıkış tarihi işe girişten önce olamaz.');
  await query(
    `UPDATE hr_employees SET termination_date = :exit, employment_status = 'passive' WHERE id = :id`,
    { id, exit }
  );
  return getEmployee(id, { canViewSalary: true });
}

function photoFileName(id, contentType) {
  const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
  return `employee-${id}.${ext}`;
}

async function savePhoto(id, buffer, contentType) {
  const rows = await query('SELECT id, photo_path FROM hr_employees WHERE id = :id', { id });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  if (!buffer || !buffer.length) throw new HrError(400, 'PHOTO_EMPTY', 'Fotoğraf dosyası boş');
  if (!fs.existsSync(PHOTO_DIR)) fs.mkdirSync(PHOTO_DIR, { recursive: true });
  const name = photoFileName(id, contentType);
  fs.writeFileSync(path.join(PHOTO_DIR, name), buffer);
  const publicPath = `${PHOTO_PREFIX}${name}`;
  await query('UPDATE hr_employees SET photo_path = :path WHERE id = :id', { id, path: publicPath });
  return { photoPath: publicPath };
}

async function removePhoto(id) {
  const rows = await query('SELECT photo_path FROM hr_employees WHERE id = :id', { id });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
  const rel = rows[0].photo_path || '';
  if (rel.startsWith(PHOTO_PREFIX)) {
    const full = path.join(PHOTO_DIR, path.basename(rel));
    if (fs.existsSync(full)) fs.unlinkSync(full);
  }
  await query('UPDATE hr_employees SET photo_path = NULL WHERE id = :id', { id });
  return { photoPath: '' };
}

module.exports = {
  HrError,
  listEmployees,
  getEmployee,
  createEmployee,
  updateEmployee,
  deleteDraftEmployee,
  deactivateEmployee,
  savePhoto,
  removePhoto,
  salaryView,
  buildSalary,
  insertHistory
};
