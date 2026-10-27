'use strict';

const XLSX = require('xlsx');
const { query } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { saveAttendance, previewAttendance, checkLaborTarget } = require('./hrAttendanceService');
const { isoDate, employmentAllowsDate } = require('./hrAttendanceEngine');

const MAX_ROWS = 40;
const MAX_BYTES = 60 * 1024;

const HEADER_MAP = {
  tarih: 'date',
  date: 'date',
  'calisma sekli': 'type',
  'work type': 'type',
  'vid raboty': 'type',
  'ish turi': 'type',
  proje: 'project',
  project: 'project',
  proekt: 'project',
  loyiha: 'project',
  giris: 'in',
  in: 'in',
  vhod: 'in',
  kirish: 'in',
  cikis: 'out',
  out: 'out',
  vyhod: 'out',
  chiqish: 'out',
  not: 'note',
  note: 'note',
  primechanie: 'note',
  izoh: 'note',
  sinif: 'class',
  'puantaj sinifi': 'class',
  'iscilik sinifi': 'class',
  'labor class': 'class',
  class: 'class',
  klass: 'class',
  sinf: 'class',
  'tabel sinfi': 'class',
  fabrika: 'factory',
  factory: 'factory',
  fabrik: 'factory'
};

const IMPORT_CLASSES = ['A', 'B', 'C', 'D', 'E'];
const CLASS_LABELS = {
  A: 'Proje çalışması',
  B: 'Fabrika çalışması',
  C: 'Ücretli atıl zaman',
  D: 'Ücretli izin',
  E: 'Ücretsiz izin'
};

/** "B", "b", "B · Fabrika çalışması" → B; boş → null; geçersiz → undefined. */
function parseImportClass(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const match = text.match(/^([A-Za-z])(?:$|[\s·.\-:])/);
  const cls = match ? match[1].toUpperCase() : '';
  return IMPORT_CLASSES.includes(cls) ? cls : undefined;
}

function normalizeKey(value) {
  return String(value ?? '')
    .trim()
    .toLocaleLowerCase('tr')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/\s+/g, ' ');
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function monthBounds(month) {
  const key = String(month || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(key)) throw new HrError(400, 'MONTH_INVALID', 'Ay biçimi YYYY-MM olmalıdır.');
  const [y, m] = key.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  const days = [];
  for (let d = 1; d <= last; d += 1) days.push(`${key}-${pad2(d)}`);
  return { month: key, start: `${key}-01`, end: days[days.length - 1], days };
}

function parseImportDate(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed && parsed.y) return `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
  }
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const local = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (!local) return '';
  return `${local[3]}-${pad2(local[2])}-${pad2(local[1])}`;
}

function parseImportClock(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number' && value >= 0 && value < 1) {
    const total = Math.round(value * 24 * 60);
    return `${pad2(Math.floor(total / 60) % 24)}:${pad2(total % 60)}`;
  }
  const match = String(value).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${pad2(hour)}:${pad2(minute)}`;
}

function decodeWorkbook(xlsxBase64) {
  const raw = String(xlsxBase64 || '').trim();
  if (!raw) throw new HrError(400, 'IMPORT_FILE_REQUIRED', 'Excel dosyası seçilmedi.');
  let buffer;
  try {
    buffer = Buffer.from(raw, 'base64');
  } catch {
    throw new HrError(400, 'IMPORT_FILE_INVALID', 'Excel dosyası okunamadı.');
  }
  if (!buffer.length || buffer.length > MAX_BYTES) {
    throw new HrError(400, 'IMPORT_FILE_INVALID', 'Excel dosyası boş veya çok büyük.');
  }
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer' });
  } catch {
    throw new HrError(400, 'IMPORT_FILE_INVALID', 'Excel dosyası okunamadı.');
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new HrError(400, 'IMPORT_FILE_INVALID', 'Excel sayfası bulunamadı.');
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
  return rows.map((row) => (Array.isArray(row) ? row : []));
}

function mapHeaders(headerRow) {
  const index = {};
  headerRow.forEach((cell, i) => {
    const key = HEADER_MAP[normalizeKey(cell)];
    if (key && index[key] == null) index[key] = i;
  });
  if (index.date == null || index.type == null) {
    throw new HrError(400, 'IMPORT_HEADER', 'Başlık satırında Tarih ve Çalışma şekli olmalıdır.');
  }
  return index;
}

async function listImportEmployees(month) {
  const bounds = monthBounds(month);
  const rows = await query(
    `SELECT id, employee_no, full_name, hire_date, termination_date
     FROM hr_employees
     WHERE employment_status <> 'draft'
       AND (hire_date IS NULL OR hire_date <= :end)
       AND (termination_date IS NULL OR termination_date > :start)
     ORDER BY full_name`,
    { start: bounds.start, end: bounds.end }
  );
  return {
    month: bounds.month,
    employees: rows.map((row) => ({
      id: Number(row.id),
      employeeNo: row.employee_no || '',
      fullName: row.full_name
    }))
  };
}

async function loadEmployee(employeeId, bounds) {
  const rows = await query(
    `SELECT id, employee_no, full_name, hire_date, termination_date, employment_status
     FROM hr_employees WHERE id = :id LIMIT 1`,
    { id: employeeId }
  );
  if (!rows.length || rows[0].employment_status === 'draft') {
    throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı.');
  }
  const employee = rows[0];
  const overlaps = bounds.days.some((day) => employmentAllowsDate(employee.hire_date, employee.termination_date, day).ok);
  if (!overlaps) throw new HrError(400, 'ATTENDANCE_WINDOW', 'Bu personelin seçilen ayda çalışma aralığı yok.');
  return employee;
}

async function monthIsLocked(month) {
  const rows = await query(
    'SELECT status FROM hr_payroll_periods WHERE month_key = :monthKey LIMIT 1',
    { monthKey: month }
  );
  return Boolean(rows.length && rows[0].status !== 'open');
}

async function referenceLists() {
  const [types, projects, factories] = await Promise.all([
    query(
      `SELECT id, code, name_tr, name_en, name_ru, name_uz
       FROM hr_work_types
       WHERE is_active = 1 AND work_type <> 'overtime'
       ORDER BY sort_order, name_tr`
    ),
    query(
      `SELECT id, project_code, project_name
       FROM projects
       WHERE is_active = 1 AND status = 'active'
       ORDER BY project_name`
    ),
    query('SELECT id, code, name FROM factories WHERE is_active = 1 ORDER BY code')
  ]);
  return { types, projects, factories };
}

function matchFactory(factories, raw) {
  const key = normalizeKey(raw);
  if (!key) return null;
  return factories.find((row) => [row.code, row.name, `${row.code} · ${row.name}`, `${row.code} - ${row.name}`]
    .some((name) => normalizeKey(name) === key)) || null;
}

function matchType(types, raw) {
  const key = normalizeKey(raw);
  if (!key) return null;
  return types.find((row) => [row.code, row.name_tr, row.name_en, row.name_ru, row.name_uz]
    .some((name) => normalizeKey(name) === key)) || null;
}

function matchProject(projects, raw) {
  const key = normalizeKey(raw);
  if (!key) return null;
  const byCode = projects.find((row) => normalizeKey(row.project_code) === key);
  if (byCode) return byCode;
  const byName = projects.filter((row) => normalizeKey(row.project_name) === key
    || normalizeKey(`${row.project_code} · ${row.project_name}`) === key
    || normalizeKey(`${row.project_code} - ${row.project_name}`) === key);
  return byName.length === 1 ? byName[0] : null;
}

function buildTemplate(employee, bounds, types, projects, factories) {
  const header = ['Tarih', 'Çalışma şekli', 'Sınıf', 'Proje', 'Fabrika', 'Giriş', 'Çıkış', 'Not'];
  const days = bounds.days.filter((day) => employmentAllowsDate(employee.hire_date, employee.termination_date, day).ok);
  const sheet = XLSX.utils.aoa_to_sheet([header, ...days.map((day) => [day, ...header.slice(1).map(() => '')])]);
  header.forEach((_, col) => {
    days.forEach((__, row) => {
      const addr = XLSX.utils.encode_cell({ r: row + 1, c: col });
      if (sheet[addr]) sheet[addr].t = 's';
    });
  });
  sheet['!cols'] = [{ wch: 14 }, { wch: 22 }, { wch: 8 }, { wch: 28 }, { wch: 18 }, { wch: 10 }, { wch: 10 }, { wch: 24 }];
  const lists = [
    ['Çalışma şekli'], ...types.map((row) => [row.name_tr]), [],
    ['Sınıf'], ...IMPORT_CLASSES.map((cls) => [`${cls} · ${CLASS_LABELS[cls]}`]), [],
    ['Proje'], ...projects.map((row) => [`${row.project_code} · ${row.project_name}`]), [],
    ['Fabrika'], ...factories.map((row) => [`${row.code} · ${row.name}`])
  ];
  const listSheet = XLSX.utils.aoa_to_sheet(lists);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Puantaj');
  XLSX.utils.book_append_sheet(book, listSheet, 'Listeler');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}

async function buildImportTemplate(employeeId, month) {
  const bounds = monthBounds(month);
  const employee = await loadEmployee(Number(employeeId), bounds);
  const lists = await referenceLists();
  return {
    filename: `puantaj-${employee.employee_no || employee.id}-${bounds.month}.xlsx`,
    buffer: buildTemplate(employee, bounds, lists.types, lists.projects, lists.factories)
  };
}

function blankRow(line) {
  return !['type', 'class', 'project', 'factory', 'in', 'out', 'note'].some((key) => String(line[key] ?? '').trim() !== '');
}

async function inspectImport(employeeId, month, xlsxBase64) {
  const bounds = monthBounds(month);
  const employee = await loadEmployee(Number(employeeId), bounds);
  const locked = await monthIsLocked(bounds.month);
  const lists = await referenceLists();
  const grid = decodeWorkbook(xlsxBase64);
  const headerAt = grid.findIndex((row) => row.some((cell) => normalizeKey(cell) === 'tarih' || normalizeKey(cell) === 'date'));
  if (headerAt < 0) throw new HrError(400, 'IMPORT_HEADER', 'Başlık satırında Tarih ve Çalışma şekli olmalıdır.');
  const columns = mapHeaders(grid[headerAt]);
  const existingRows = await query(
    `SELECT work_date FROM hr_attendance
     WHERE employee_id = :employeeId AND work_date >= :start AND work_date <= :end`,
    { employeeId: Number(employee.id), start: bounds.start, end: bounds.end }
  );
  const existing = new Set(existingRows.map((row) => isoDate(row.work_date)));
  const seen = new Set();
  const rows = [];
  const data = grid.slice(headerAt + 1, headerAt + 1 + MAX_ROWS + 5);
  if (data.filter((row) => row.some((cell) => String(cell ?? '').trim() !== '')).length > MAX_ROWS) {
    throw new HrError(400, 'IMPORT_TOO_MANY', `Bir ay için en fazla ${MAX_ROWS} satır alınır.`);
  }
  for (let i = 0; i < data.length; i += 1) {
    const source = data[i];
    if (!source.some((cell) => String(cell ?? '').trim() !== '')) continue;
    const lineNo = headerAt + i + 2;
    const picked = {
      date: columns.date == null ? '' : source[columns.date],
      type: columns.type == null ? '' : source[columns.type],
      project: columns.project == null ? '' : source[columns.project],
      class: columns.class == null ? '' : source[columns.class],
      factory: columns.factory == null ? '' : source[columns.factory],
      in: columns.in == null ? '' : source[columns.in],
      out: columns.out == null ? '' : source[columns.out],
      note: columns.note == null ? '' : source[columns.note]
    };
    if (blankRow(picked)) continue;
    const workDate = parseImportDate(picked.date);
    const checkIn = parseImportClock(picked.in);
    const checkOut = parseImportClock(picked.out);
    const item = {
      line: lineNo,
      workDate,
      workTypeName: String(picked.type || '').trim(),
      projectName: String(picked.project || '').trim(),
      laborClass: null,
      factoryName: String(picked.factory || '').trim(),
      checkIn: checkIn || '',
      checkOut: checkOut || '',
      note: String(picked.note || '').trim().slice(0, 1000),
      totalClock: '',
      overtimeClock: '',
      status: 'error',
      message: ''
    };
    const type = matchType(lists.types, picked.type);
    const projectText = String(picked.project || '').trim();
    const project = projectText ? matchProject(lists.projects, picked.project) : null;
    const cls = parseImportClass(picked.class);
    const factory = item.factoryName ? matchFactory(lists.factories, picked.factory) : null;
    const factoryClass = cls === 'B' || cls === 'C' || cls === 'D';
    if (cls) item.laborClass = cls;
    if (!workDate || workDate < bounds.start || workDate > bounds.end) item.message = 'Tarih seçilen ayın içinde olmalıdır.';
    else if (seen.has(workDate)) item.message = 'Bu tarihte birden fazla satır var.';
    else if (!String(picked.type || '').trim()) item.message = 'Çalışma şekli zorunludur.';
    else if (!type) item.message = 'Çalışma şekli bulunamadı. Listeler sayfasındaki adı kullanın.';
    else if (cls === undefined) item.message = 'Sınıf A, B, C, D veya E olmalıdır.';
    else if (projectText && !project) item.message = 'Proje bulunamadı. Proje kodunu veya adını yazın.';
    else if (item.factoryName && !factory) item.message = 'Fabrika bulunamadı. Fabrika kodunu yazın.';
    else if (factoryClass && project) item.message = 'B, C ve D sınıfı fabrikaya yazılır. Proje boş bırakılmalıdır.';
    else if (!factoryClass && factory) item.message = 'Fabrika yalnız B, C ve D sınıfında yazılır.';
    else if (cls === 'A' && !project) item.message = 'A sınıfı için proje zorunludur.';
    else if (checkIn == null || checkOut == null) item.message = 'Giriş ve çıkış saati 08:00 biçiminde olmalıdır.';
    else if (!employmentAllowsDate(employee.hire_date, employee.termination_date, workDate).ok) {
      item.message = 'Bu tarih personelin çalışma aralığında değil.';
    } else {
      seen.add(workDate);
      try {
        const preview = await previewAttendance({
          employeeId: Number(employee.id),
          workDate,
          workTypeId: Number(type.id),
          checkIn: checkIn || null,
          checkOut: checkOut || null
        });
        const target = {
          employeeId: Number(employee.id),
          workDate,
          workTypeId: Number(type.id),
          checkIn: checkIn || null,
          checkOut: checkOut || null,
          projectId: project ? Number(project.id) : null,
          factoryId: factory ? Number(factory.id) : null,
          laborClass: cls || undefined
        };
        if (preview.dayClosed) item.message = 'Bu gün çalışma günü değil. Saat yazılmaz.';
        else if (preview.pending) item.message = 'Giriş ve çıkış saati zorunludur.';
        else {
          const labor = await checkLaborTarget(target);
          item.sourceClass = cls || null;
          item.laborClass = labor ? labor.laborClass : null;
          item.workTypeId = Number(type.id);
          item.projectId = target.projectId;
          item.factoryId = labor ? labor.factoryId : null;
          item.totalClock = preview.totalClock || '0:00';
          item.overtimeClock = preview.overtimeClock || '0:00';
          item.status = existing.has(workDate) ? 'replace' : 'new';
        }
      } catch (err) {
        item.message = err instanceof HrError ? err.message : 'Satır hesaplanamadı.';
      }
    }
    rows.push(item);
  }
  const errorCount = rows.filter((row) => row.status === 'error').length;
  const readyCount = rows.filter((row) => row.status === 'new' || row.status === 'replace').length;
  return {
    ok: errorCount === 0 && readyCount > 0 && !locked,
    locked,
    month: bounds.month,
    employee: {
      id: Number(employee.id),
      employeeNo: employee.employee_no || '',
      fullName: employee.full_name
    },
    errorCount,
    readyCount,
    rows
  };
}

async function commitImport(employeeId, month, xlsxBase64, actorId) {
  const preview = await inspectImport(employeeId, month, xlsxBase64);
  if (preview.locked) {
    throw new HrError(409, 'MONTH_LOCKED', 'Bu ay kilitli. Puantaj içe aktarılmadı.');
  }
  if (preview.errorCount) {
    return { ...preview, ok: false, saved: 0, message: 'Hatalı satır var. Dosya düzeltilmeden yazılmadı.' };
  }
  if (!preview.readyCount) {
    throw new HrError(400, 'IMPORT_EMPTY', 'Yazılacak satır yok.');
  }
  let saved = 0;
  for (const row of preview.rows) {
    if (row.status !== 'new' && row.status !== 'replace') continue;
    await saveAttendance({
      employeeId: preview.employee.id,
      workDate: row.workDate,
      projectId: row.projectId,
      factoryId: row.factoryId || null,
      laborClass: row.sourceClass || undefined,
      workTypeId: row.workTypeId,
      checkIn: row.checkIn || null,
      checkOut: row.checkOut || null,
      note: row.note
    }, actorId);
    saved += 1;
    row.status = 'saved';
  }
  return { ...preview, ok: true, saved, errorCount: 0, message: '' };
}

module.exports = {
  listImportEmployees,
  buildImportTemplate,
  inspectImport,
  commitImport,
  parseImportDate,
  parseImportClock,
  normalizeKey
};
