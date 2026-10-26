'use strict';

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { query } = require('../config/db');
const { HrError, createEmployee } = require('./hrEmployeeService');
const { computeSalaryPlan } = require('./hrWageEngine');
const { resolveHrReportingRate } = require('./hrFxService');
const { logActivity } = require('./activityLogService');

const MAX_ROWS = 300;
const MAX_BYTES = 1024 * 1024;
const LOCALES = ['tr', 'en', 'ru', 'uz'];
const PLANS = ['official-local', 'both-local', 'official-local-unofficial-reporting', 'unofficial-reporting'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const COLUMNS = [
  'firstName', 'middleName', 'lastName', 'phone', 'email', 'identityNo', 'birthDate', 'hireDate',
  'department', 'position', 'workSystem', 'shift', 'overtimePaid'
];
const SALARY_COLUMNS = ['wagePlan', 'totalAmount', 'officialAmount'];

const localeCache = new Map();
function localeData(locale) {
  const loc = LOCALES.includes(locale) ? locale : 'tr';
  if (!localeCache.has(loc)) {
    const file = path.join(__dirname, '../../frontend/public/locales', `${loc}.json`);
    localeCache.set(loc, JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  return localeCache.get(loc);
}

function tr(locale, key, vars = {}) {
  const text = localeData(locale)[key] || localeData('tr')[key] || key;
  return text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

function normalizeKey(value) {
  return String(value ?? '')
    .trim()
    .toLocaleLowerCase('tr')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[*‘’'`]/g, '')
    .replace(/\s+/g, ' ');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function text(value, max = 200) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
}

/** Excel tarih sayısı, YYYY-AA-GG veya GG.AA.YYYY kabul edilir; okunamazsa ham metin döner. */
function parseDate(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number' && value > 0 && value < 100000) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed && parsed.y) return `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
  }
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const local = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (local) {
    const iso = `${local[3]}-${pad2(local[2])}-${pad2(local[1])}`;
    return validDate(iso) ? iso : s;
  }
  return s;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function amountText(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number') return String(value);
  return text(value, 40);
}

const YES = new Set(['evet', 'yes', 'da', 'ha', '1', 'true', 'alir', 'mesai alir']);
const NO = new Set(['hayir', 'no', 'net', 'yoq', 'yuq', '0', 'false', 'almaz', 'mesai almaz']);
function parseYesNo(value) {
  const key = normalizeKey(value);
  if (!key) return true;
  if (NO.has(key)) return false;
  if (YES.has(key)) return true;
  return true;
}

async function catalog() {
  const [departments, positions, systems, shifts] = await Promise.all([
    query('SELECT id, name FROM hr_departments WHERE is_active = 1 ORDER BY name'),
    query('SELECT id, department_id, name FROM hr_positions WHERE is_active = 1 ORDER BY name'),
    query('SELECT id, name FROM hr_work_systems WHERE is_active = 1 ORDER BY name'),
    query('SELECT id, work_system_id, name FROM hr_shifts WHERE is_active = 1 ORDER BY name')
  ]);
  return { departments, positions, systems, shifts };
}

function findByName(list, name, extra = () => true) {
  const key = normalizeKey(name);
  if (!key) return null;
  return list.find((item) => normalizeKey(item.name) === key && extra(item)) || null;
}

async function moneyCodes() {
  const fx = await resolveHrReportingRate();
  return { fx, local: fx.local || '', reporting: fx.reporting || '' };
}

function planLabels(locale, codes) {
  return PLANS.map((plan, i) => ({
    code: i + 1,
    plan,
    label: tr(locale, `hr.comp.plan.${plan}`, { local: codes.local, reporting: codes.reporting })
  }));
}

function parsePlan(value, labels) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (PLANS.includes(raw)) return raw;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= PLANS.length) return PLANS[n - 1];
  const key = normalizeKey(raw);
  const hit = labels.find((l) => normalizeKey(l.label) === key);
  return hit ? hit.plan : raw;
}

/* ---- Şablon ---- */

async function buildTemplate({ locale, canManageSalary }) {
  const columns = canManageSalary ? [...COLUMNS, ...SALARY_COLUMNS] : COLUMNS;
  const header = columns.map((c) => tr(locale, `hr.import.col.${c}`));
  const sample = {
    firstName: 'Ali', middleName: '', lastName: 'Valiyev', phone: '+998901234567', email: '',
    identityNo: 'AA1234567', birthDate: '1990-05-20', hireDate: new Date().toISOString().slice(0, 10),
    department: '', position: '', workSystem: '', shift: '', overtimePaid: tr(locale, 'common.yes'),
    wagePlan: 1, totalAmount: 5000000, officialAmount: ''
  };
  const sheet = XLSX.utils.aoa_to_sheet([header, columns.map((c) => sample[c])]);
  sheet['!cols'] = columns.map(() => ({ wch: 20 }));

  const cat = await catalog();
  const codes = await moneyCodes();
  const deptName = new Map(cat.departments.map((d) => [Number(d.id), d.name]));
  const systemName = new Map(cat.systems.map((s) => [Number(s.id), s.name]));
  const lists = [[
    tr(locale, 'hr.import.col.department'), tr(locale, 'hr.import.col.position'), '',
    tr(locale, 'hr.import.col.workSystem'), tr(locale, 'hr.import.col.shift'), '',
    tr(locale, 'hr.import.list.code'), tr(locale, 'hr.import.col.wagePlan')
  ]];
  const plans = canManageSalary ? planLabels(locale, codes) : [];
  const rowCount = Math.max(cat.positions.length, cat.shifts.length, plans.length);
  for (let i = 0; i < rowCount; i += 1) {
    const p = cat.positions[i];
    const s = cat.shifts[i];
    const plan = plans[i];
    lists.push([
      p ? deptName.get(Number(p.department_id)) || '' : '', p ? p.name : '', '',
      s ? systemName.get(Number(s.work_system_id)) || '' : '', s ? s.name : '', '',
      plan ? plan.code : '', plan ? plan.label : ''
    ]);
  }
  const listSheet = XLSX.utils.aoa_to_sheet(lists);
  listSheet['!cols'] = [{ wch: 24 }, { wch: 24 }, { wch: 2 }, { wch: 22 }, { wch: 22 }, { wch: 2 }, { wch: 6 }, { wch: 36 }];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, tr(locale, 'hr.import.sheet.people').slice(0, 31));
  XLSX.utils.book_append_sheet(book, listSheet, tr(locale, 'hr.import.sheet.lists').slice(0, 31));
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

/* ---- Dosya okuma ---- */

function headerAliases() {
  const map = new Map();
  for (const c of [...COLUMNS, ...SALARY_COLUMNS]) {
    map.set(normalizeKey(c), c);
    for (const loc of LOCALES) {
      const label = localeData(loc)[`hr.import.col.${c}`];
      if (label) map.set(normalizeKey(label), c);
    }
  }
  return map;
}

function decodeRows(xlsxBase64) {
  const raw = String(xlsxBase64 || '').trim();
  if (!raw) throw new HrError(400, 'IMPORT_FILE_REQUIRED', 'Excel dosyası seçilmedi.');
  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length || buffer.length > MAX_BYTES) {
    throw new HrError(400, 'IMPORT_FILE_INVALID', 'Excel dosyası boş veya 1 MB’tan büyük.');
  }
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer' });
  } catch {
    throw new HrError(400, 'IMPORT_FILE_INVALID', 'Excel dosyası okunamadı.');
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new HrError(400, 'IMPORT_FILE_INVALID', 'Excel sayfası bulunamadı.');
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true }).map((r) => (Array.isArray(r) ? r : []));
}

async function parseFile({ xlsxBase64, locale, canManageSalary }) {
  const rows = decodeRows(xlsxBase64);
  const aliases = headerAliases();
  const index = {};
  (rows[0] || []).forEach((cell, i) => {
    const key = aliases.get(normalizeKey(cell));
    if (key && index[key] == null) index[key] = i;
  });
  if (index.firstName == null || index.lastName == null) {
    throw new HrError(400, 'IMPORT_HEADER', 'Başlık satırında Ad ve Soyad sütunları olmalıdır. Şablonu indirip kullanın.');
  }
  const body = rows.slice(1).filter((r) => r.some((cell) => String(cell ?? '').trim() !== ''));
  if (!body.length) throw new HrError(400, 'IMPORT_EMPTY', 'Dosyada personel satırı yok.');
  if (body.length > MAX_ROWS) throw new HrError(400, 'IMPORT_TOO_MANY', `Bir dosyada en fazla ${MAX_ROWS} personel yüklenir.`);

  const cat = await catalog();
  const codes = await moneyCodes();
  const labels = planLabels(locale, codes);
  const cell = (r, key) => (index[key] != null ? r[index[key]] : '');
  const parsed = body.map((r, i) => {
    const department = text(cell(r, 'department'));
    const position = text(cell(r, 'position'));
    const workSystem = text(cell(r, 'workSystem'));
    const shift = text(cell(r, 'shift'));
    const dept = findByName(cat.departments, department);
    const pos = dept ? findByName(cat.positions, position, (p) => Number(p.department_id) === Number(dept.id)) : null;
    const system = findByName(cat.systems, workSystem);
    const sh = findByName(cat.shifts, shift, (s) => !system || s.work_system_id == null || Number(s.work_system_id) === Number(system.id));
    const row = {
      sourceRow: i + 2,
      firstName: text(cell(r, 'firstName'), 100),
      middleName: text(cell(r, 'middleName'), 100),
      lastName: text(cell(r, 'lastName'), 100),
      phone: text(cell(r, 'phone'), 40),
      email: text(cell(r, 'email'), 200),
      identityNo: text(cell(r, 'identityNo'), 60),
      birthDate: parseDate(cell(r, 'birthDate')),
      hireDate: parseDate(cell(r, 'hireDate')),
      department,
      departmentId: dept ? Number(dept.id) : null,
      position,
      positionId: pos ? Number(pos.id) : null,
      workSystem,
      workSystemId: system ? Number(system.id) : null,
      shift,
      shiftId: sh ? Number(sh.id) : null,
      overtimePaid: parseYesNo(cell(r, 'overtimePaid')),
      wagePlan: '',
      totalAmount: '',
      officialAmount: ''
    };
    if (canManageSalary) {
      row.wagePlan = parsePlan(cell(r, 'wagePlan'), labels);
      row.totalAmount = amountText(cell(r, 'totalAmount'));
      row.officialAmount = amountText(cell(r, 'officialAmount'));
    }
    return row;
  });
  return checkRows({ rows: parsed, canManageSalary });
}

/* ---- Kontrol ---- */

function idOrNull(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function cleanRow(input, canManageSalary) {
  const r = input || {};
  return {
    sourceRow: idOrNull(r.sourceRow),
    firstName: text(r.firstName, 100),
    middleName: text(r.middleName, 100),
    lastName: text(r.lastName, 100),
    phone: text(r.phone, 40),
    email: text(r.email, 200),
    identityNo: text(r.identityNo, 60),
    birthDate: text(r.birthDate, 10),
    hireDate: text(r.hireDate, 10),
    department: text(r.department),
    departmentId: idOrNull(r.departmentId),
    position: text(r.position),
    positionId: idOrNull(r.positionId),
    workSystem: text(r.workSystem),
    workSystemId: idOrNull(r.workSystemId),
    shift: text(r.shift),
    shiftId: idOrNull(r.shiftId),
    overtimePaid: r.overtimePaid !== false,
    wagePlan: canManageSalary ? text(r.wagePlan, 60) : '',
    totalAmount: canManageSalary ? text(r.totalAmount, 40) : '',
    officialAmount: canManageSalary ? text(r.officialAmount, 40) : ''
  };
}

/** Satırları kaydetmeden denetler. Hatalar alan → i18n anahtarı biçimindedir. */
async function checkRows({ rows, canManageSalary }) {
  const list = (Array.isArray(rows) ? rows : []).slice(0, MAX_ROWS).map((r) => cleanRow(r, canManageSalary));
  const cat = await catalog();
  const positions = new Map(cat.positions.map((p) => [Number(p.id), p]));
  const departments = new Set(cat.departments.map((d) => Number(d.id)));
  const systems = new Set(cat.systems.map((s) => Number(s.id)));
  const shifts = new Map(cat.shifts.map((s) => [Number(s.id), s]));

  const ids = [...new Set(list.map((r) => r.identityNo).filter(Boolean))];
  const takenIds = new Set();
  if (ids.length) {
    const found = await query(
      `SELECT identity_no FROM hr_employees WHERE identity_no IN (${ids.map(() => '?').join(',')})`,
      ids
    );
    found.forEach((f) => takenIds.add(normalizeKey(f.identity_no)));
  }
  const names = await query("SELECT full_name FROM hr_employees WHERE employment_status IN ('active','draft')");
  const takenNames = new Set(names.map((n) => normalizeKey(n.full_name)));
  const idCount = new Map();
  list.forEach((r) => {
    const k = normalizeKey(r.identityNo);
    if (k) idCount.set(k, (idCount.get(k) || 0) + 1);
  });

  const fx = canManageSalary ? await resolveHrReportingRate() : null;
  let readyCount = 0;
  const checked = list.map((row) => {
    const errors = {};
    const warnings = {};
    if (!row.firstName) errors.firstName = 'hr.import.err.required';
    if (!row.lastName) errors.lastName = 'hr.import.err.required';
    if (row.email && !EMAIL_RE.test(row.email)) errors.email = 'hr.import.err.email';
    if (row.birthDate && !validDate(row.birthDate)) errors.birthDate = 'hr.import.err.date';
    if (!row.hireDate) errors.hireDate = 'hr.import.err.required';
    else if (!validDate(row.hireDate)) errors.hireDate = 'hr.import.err.date';
    if (!row.departmentId || !departments.has(row.departmentId)) {
      errors.departmentId = row.department ? 'hr.import.err.dept_missing' : 'hr.import.err.required';
    }
    const pos = row.positionId ? positions.get(row.positionId) : null;
    if (!pos) errors.positionId = row.position ? 'hr.import.err.pos_missing' : 'hr.import.err.required';
    else if (row.departmentId && Number(pos.department_id) !== row.departmentId) errors.positionId = 'hr.import.err.pos_dept';
    if (row.workSystemId && !systems.has(row.workSystemId)) errors.workSystemId = 'hr.import.err.not_found';
    else if (!row.workSystemId && row.workSystem) errors.workSystemId = 'hr.import.err.not_found';
    const sh = row.shiftId ? shifts.get(row.shiftId) : null;
    if (row.shiftId && !sh) errors.shiftId = 'hr.import.err.not_found';
    else if (!row.shiftId && row.shift) errors.shiftId = 'hr.import.err.not_found';
    else if (sh && row.workSystemId && sh.work_system_id != null && Number(sh.work_system_id) !== row.workSystemId) {
      errors.shiftId = 'hr.import.err.shift_system';
    }
    const idKey = normalizeKey(row.identityNo);
    if (idKey && takenIds.has(idKey)) errors.identityNo = 'hr.import.err.identity_taken';
    else if (idKey && idCount.get(idKey) > 1) errors.identityNo = 'hr.import.err.identity_twice';
    const fullName = [row.firstName, row.middleName, row.lastName].filter(Boolean).join(' ');
    if (fullName && takenNames.has(normalizeKey(fullName))) warnings.lastName = 'hr.import.warn.name_exists';

    if (canManageSalary && (row.wagePlan || row.totalAmount || row.officialAmount)) {
      if (!PLANS.includes(row.wagePlan)) errors.wagePlan = row.wagePlan ? 'hr.import.err.plan' : 'hr.import.err.required';
      else if (fx && fx.error) errors.wagePlan = 'hr.import.err.fx';
      else {
        const plan = computeSalaryPlan({
          wagePlan: row.wagePlan,
          totalAmount: row.totalAmount,
          officialAmount: row.officialAmount,
          localCurrency: fx.local,
          reportingCurrency: fx.reporting,
          fxRate: fx.rate
        });
        if (!plan.isValid) {
          const code = plan.errors[0].code;
          if (code === 'official_salary_invalid') errors.officialAmount = 'hr.import.err.amount';
          else if (code === 'salary_unofficial_negative') errors.officialAmount = 'hr.import.err.official_over';
          else if (code === 'salary_fx_required') errors.wagePlan = 'hr.import.err.fx';
          else errors.totalAmount = 'hr.import.err.amount';
        }
      }
    } else if (canManageSalary) {
      warnings.wagePlan = 'hr.import.warn.no_salary';
    }
    const ready = !Object.keys(errors).length;
    if (ready) readyCount += 1;
    return { ...row, errors, warnings, ready };
  });
  return { rows: checked, readyCount, errorCount: checked.length - readyCount, maxRows: MAX_ROWS };
}

/* ---- Kayıt ---- */

/** Hatasız satırlar tek tek açılır; hatalı veya kayıtta reddedilen satırlar listede kalır. */
async function commitRows({ rows, actorId, flags }) {
  const checked = await checkRows({ rows, canManageSalary: flags.canManageSalary });
  const created = [];
  const remaining = [];
  for (const row of checked.rows) {
    if (!row.ready) {
      remaining.push(row);
      continue;
    }
    try {
      const body = {
        firstName: row.firstName,
        middleName: row.middleName,
        lastName: row.lastName,
        phone: row.phone,
        email: row.email,
        identityNo: row.identityNo,
        birthDate: row.birthDate || null,
        hireDate: row.hireDate,
        departmentId: row.departmentId,
        positionId: row.positionId,
        workSystemId: row.workSystemId,
        shiftId: row.shiftId,
        overtimePaid: row.overtimePaid
      };
      if (flags.canManageSalary && row.wagePlan) {
        Object.assign(body, {
          wagePlan: row.wagePlan,
          totalAmount: row.totalAmount,
          officialAmount: row.officialAmount,
          wageNote: 'İşe giriş (Excel)'
        });
      }
      const emp = await createEmployee(body, actorId, flags);
      created.push({ id: emp.id, employeeNo: emp.employeeNo, fullName: emp.fullName, sourceRow: row.sourceRow });
    } catch (err) {
      if (!(err instanceof HrError)) throw err;
      remaining.push({ ...row, ready: false, errors: { ...row.errors, _row: err.message } });
    }
  }
  if (created.length) {
    await logActivity({
      userId: actorId,
      action: 'hr.employees.imported',
      entityType: 'hr_employee',
      entityId: null,
      moduleKey: 'hr',
      summary: `Excel ile ${created.length} personel yüklendi`,
      metadata: { employeeNos: created.map((c) => c.employeeNo) }
    });
  }
  const readyCount = remaining.filter((r) => r.ready).length;
  return { created, rows: remaining, readyCount, errorCount: remaining.length - readyCount };
}

module.exports = {
  buildTemplate,
  parseFile,
  checkRows,
  commitRows
};
