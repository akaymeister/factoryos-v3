'use strict';

const { query } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { logActivity } = require('./activityLogService');

const WORK_TYPES = new Set(['normal', 'overtime', 'leave']);
const HOUR_SOURCES = new Set(['clock', 'fixed', 'standard_day', 'zero']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isoDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function text(value, max) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, max) || null;
}

function normalizeCode(value) {
  const code = String(value || '').trim().toLowerCase()
    .replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİ]/g, 'i')
    .replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 's').replace(/[üÜ]/g, 'u')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50);
  if (!code) throw new HrError(400, 'WORK_TYPE_CODE_REQUIRED', 'Kod zorunludur.');
  return code;
}

function normalizeWorkType(body = {}) {
  const nameTr = text(body.nameTr, 100);
  if (!nameTr) throw new HrError(400, 'WORK_TYPE_NAME_REQUIRED', 'Türkçe ad zorunludur.');
  const workType = String(body.workType || '').trim();
  if (!WORK_TYPES.has(workType)) throw new HrError(400, 'WORK_TYPE_INVALID', 'Çalışma şekli türü geçersizdir.');
  const hourSource = String(body.hourSource || '').trim();
  if (!HOUR_SOURCES.has(hourSource)) throw new HrError(400, 'HOUR_SOURCE_INVALID', 'Saat kaynağı geçersizdir.');
  const multiplier = Number(String(body.payMultiplier ?? '').replace(',', '.'));
  if (!Number.isFinite(multiplier) || multiplier < 0 || multiplier > 10) {
    throw new HrError(400, 'PAY_MULTIPLIER_INVALID', 'Ücret katsayısı 0 ile 10 arasında olmalıdır.');
  }
  let fixedMinutes = null;
  if (hourSource === 'fixed') {
    fixedMinutes = Number(body.fixedMinutes);
    if (!Number.isInteger(fixedMinutes) || fixedMinutes <= 0 || fixedMinutes > 1440) {
      throw new HrError(400, 'FIXED_MINUTES_INVALID', 'Sabit süre 1 ile 1440 dakika arasında olmalıdır.');
    }
  }
  return {
    code: normalizeCode(body.code || nameTr),
    nameTr,
    nameEn: text(body.nameEn, 100),
    nameRu: text(body.nameRu, 100),
    nameUz: text(body.nameUz, 100),
    workType,
    hourSource,
    fixedMinutes,
    payMultiplier: Math.round(multiplier * 10000) / 10000,
    isActive: body.isActive !== false,
    sortOrder: Number.isInteger(Number(body.sortOrder)) ? Number(body.sortOrder) : 0
  };
}

function mapWorkType(row) {
  return {
    id: Number(row.id),
    code: row.code,
    nameTr: row.name_tr,
    nameEn: row.name_en || '',
    nameRu: row.name_ru || '',
    nameUz: row.name_uz || '',
    workType: row.work_type,
    hourSource: row.hour_source,
    fixedMinutes: row.fixed_minutes == null ? null : Number(row.fixed_minutes),
    payMultiplier: Number(row.pay_multiplier),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order || 0)
  };
}

async function listWorkTypes({ includeInactive = true } = {}) {
  const rows = await query(
    `SELECT * FROM hr_work_types
     ${includeInactive ? '' : 'WHERE is_active = 1'}
     ORDER BY is_active DESC, sort_order, name_tr`
  );
  return { workTypes: rows.map(mapWorkType) };
}

async function getWorkType(id) {
  const rows = await query('SELECT * FROM hr_work_types WHERE id = :id LIMIT 1', { id });
  if (!rows.length) throw new HrError(404, 'WORK_TYPE_NOT_FOUND', 'Çalışma şekli bulunamadı.');
  return mapWorkType(rows[0]);
}

async function logChange(actorId, action, entityType, entityId, reason, before, after) {
  await logActivity({
    userId: actorId || null,
    action,
    entityType,
    entityId: entityId == null ? null : String(entityId),
    moduleKey: 'hr',
    summary: reason || action,
    metadata: { before: before || null, after: after || null, reason: reason || null }
  });
}

function duplicateError(err) {
  return err?.code === 'ER_DUP_ENTRY'
    ? new HrError(409, 'WORK_TYPE_CODE_EXISTS', 'Bu kodla bir çalışma şekli zaten var.')
    : err;
}

async function createWorkType(body, actorId) {
  const value = normalizeWorkType(body);
  try {
    const result = await query(
      `INSERT INTO hr_work_types
        (code, name_tr, name_en, name_ru, name_uz, work_type, hour_source, fixed_minutes,
         pay_multiplier, is_active, sort_order, created_by, updated_by)
       VALUES
        (:code, :nameTr, :nameEn, :nameRu, :nameUz, :workType, :hourSource, :fixedMinutes,
         :payMultiplier, :isActive, :sortOrder, :actorId, :actorId)`,
      { ...value, isActive: value.isActive ? 1 : 0, actorId: actorId || null }
    );
    await logChange(actorId, 'HR_WORK_TYPE_CREATE', 'hr_work_type', result.insertId, null, null, value);
    return getWorkType(result.insertId);
  } catch (err) {
    throw duplicateError(err);
  }
}

async function updateWorkType(id, body, actorId) {
  const before = await getWorkType(id);
  const value = normalizeWorkType(body);
  try {
    await query(
      `UPDATE hr_work_types SET
       code=:code, name_tr=:nameTr, name_en=:nameEn, name_ru=:nameRu, name_uz=:nameUz,
       work_type=:workType, hour_source=:hourSource, fixed_minutes=:fixedMinutes,
       pay_multiplier=:payMultiplier, is_active=:isActive, sort_order=:sortOrder, updated_by=:actorId
       WHERE id=:id`,
      { ...value, isActive: value.isActive ? 1 : 0, actorId: actorId || null, id }
    );
    await logChange(actorId, 'HR_WORK_TYPE_UPDATE', 'hr_work_type', id, null, before, value);
    return getWorkType(id);
  } catch (err) {
    throw duplicateError(err);
  }
}

async function deleteWorkType(id, body, actorId) {
  const before = await getWorkType(id);
  const used = await query(
    `SELECT
       (SELECT COUNT(*) FROM hr_overtime_rule_periods
        WHERE overtime_work_type_id = :id OR sunday_overtime_work_type_id = :id) AS periods,
       (SELECT COUNT(*) FROM hr_attendance WHERE work_type_id = :id) AS attendance`,
    { id }
  );
  if (Number(used[0].periods) > 0) {
    throw new HrError(409, 'WORK_TYPE_IN_USE', 'Bu çalışma şekli kullanılan fazla mesaide seçili. Önce seçimi değiştirin.');
  }
  if (Number(used[0].attendance) > 0) {
    throw new HrError(409, 'WORK_TYPE_IN_USE', 'Bu çalışma şekli puantajda kullanılıyor. Silinmedi.');
  }
  await query('DELETE FROM hr_work_types WHERE id = :id', { id });
  await logChange(actorId, 'HR_WORK_TYPE_DELETE', 'hr_work_type', id, null, before, null);
  return { deleted: true, id: Number(id) };
}

function validDate(value, label, optional = false) {
  const date = String(value || '').trim();
  if (!date && optional) return null;
  if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new HrError(400, 'DATE_INVALID', `${label} geçerli bir tarih olmalıdır.`);
  }
  return date;
}

async function assertOvertimeType(id, label) {
  const row = await getWorkType(id);
  if (!row.isActive || row.workType !== 'overtime') {
    throw new HrError(400, 'OVERTIME_TYPE_REQUIRED', `${label} için aktif bir fazla mesai çalışma şekli seçilmelidir.`);
  }
  return row;
}

function mapOvertimePeriod(row) {
  return {
    id: Number(row.id),
    validFrom: isoDate(row.valid_from),
    validTo: isoDate(row.valid_to),
    overtimeWorkTypeId: Number(row.overtime_work_type_id),
    sundayOvertimeWorkTypeId: Number(row.sunday_overtime_work_type_id),
    overtimeName: row.overtime_name,
    overtimeMultiplier: Number(row.overtime_multiplier),
    sundayOvertimeName: row.sunday_overtime_name,
    sundayOvertimeMultiplier: Number(row.sunday_overtime_multiplier),
    note: row.note || ''
  };
}

async function listOvertimePeriods() {
  const rows = await query(
    `SELECT p.*, n.name_tr AS overtime_name, n.pay_multiplier AS overtime_multiplier,
            s.name_tr AS sunday_overtime_name, s.pay_multiplier AS sunday_overtime_multiplier
     FROM hr_overtime_rule_periods p
     INNER JOIN hr_work_types n ON n.id = p.overtime_work_type_id
     INNER JOIN hr_work_types s ON s.id = p.sunday_overtime_work_type_id
     ORDER BY p.valid_from DESC, p.id DESC`
  );
  return { periods: rows.map(mapOvertimePeriod) };
}

async function getOvertimePeriod(id) {
  const data = await listOvertimePeriods();
  const item = data.periods.find((p) => p.id === Number(id));
  if (!item) throw new HrError(404, 'OVERTIME_PERIOD_NOT_FOUND', 'Fazla mesai dönemi bulunamadı.');
  return item;
}

async function normalizeOvertimePeriod(body) {
  const validFrom = validDate(body.validFrom, 'Başlangıç tarihi');
  const validTo = validDate(body.validTo, 'Bitiş tarihi', true);
  if (validTo && validTo < validFrom) throw new HrError(400, 'DATE_ORDER', 'Bitiş tarihi başlangıç tarihinden önce olamaz.');
  const overtime = await assertOvertimeType(Number(body.overtimeWorkTypeId), 'Normal fazla mesai');
  const sunday = await assertOvertimeType(Number(body.sundayOvertimeWorkTypeId), 'Pazar fazla mesaisi');
  return {
    validFrom,
    validTo,
    overtimeWorkTypeId: overtime.id,
    sundayOvertimeWorkTypeId: sunday.id,
    note: text(body.note, 255)
  };
}

async function createOvertimePeriod(body, actorId) {
  const value = await normalizeOvertimePeriod(body);
  try {
    const result = await query(
      `INSERT INTO hr_overtime_rule_periods
       (valid_from, valid_to, overtime_work_type_id, sunday_overtime_work_type_id, note, created_by, updated_by)
       VALUES (:validFrom, :validTo, :overtimeWorkTypeId, :sundayOvertimeWorkTypeId, :note, :actorId, :actorId)`,
      { ...value, actorId: actorId || null }
    );
    await logChange(actorId, 'HR_OVERTIME_PERIOD_CREATE', 'hr_overtime_rule_period', result.insertId, null, null, value);
    return getOvertimePeriod(result.insertId);
  } catch (err) {
    if (err?.code === 'ER_DUP_ENTRY') throw new HrError(409, 'OVERTIME_PERIOD_EXISTS', 'Bu başlangıç tarihiyle fazla mesai dönemi zaten var.');
    throw err;
  }
}

async function updateOvertimePeriod(id, body, actorId) {
  const before = await getOvertimePeriod(id);
  const reason = text(body.reason, 500);
  if (!reason || reason.length < 5) throw new HrError(400, 'REASON_REQUIRED', 'Gerekçe en az 5 karakter olmalıdır.');
  const value = await normalizeOvertimePeriod(body);
  try {
    await query(
      `UPDATE hr_overtime_rule_periods SET valid_from=:validFrom, valid_to=:validTo,
       overtime_work_type_id=:overtimeWorkTypeId, sunday_overtime_work_type_id=:sundayOvertimeWorkTypeId,
       note=:note, updated_by=:actorId WHERE id=:id`,
      { ...value, actorId: actorId || null, id }
    );
    await logChange(actorId, 'HR_OVERTIME_PERIOD_UPDATE', 'hr_overtime_rule_period', id, reason, before, value);
    return getOvertimePeriod(id);
  } catch (err) {
    if (err?.code === 'ER_DUP_ENTRY') throw new HrError(409, 'OVERTIME_PERIOD_EXISTS', 'Bu başlangıç tarihiyle fazla mesai dönemi zaten var.');
    throw err;
  }
}

async function deleteOvertimePeriod(id, body, actorId) {
  const before = await getOvertimePeriod(id);
  const reason = text(body?.reason, 500);
  if (!reason || reason.length < 5) throw new HrError(400, 'REASON_REQUIRED', 'Gerekçe en az 5 karakter olmalıdır.');
  await query('DELETE FROM hr_overtime_rule_periods WHERE id=:id', { id });
  await logChange(actorId, 'HR_OVERTIME_PERIOD_DELETE', 'hr_overtime_rule_period', id, reason, before, null);
  return { deleted: true, id: Number(id) };
}

async function resolveOvertimeForDate(dateRaw) {
  const date = validDate(isoDate(dateRaw), 'Tarih');
  const rows = await query(
    `SELECT p.*, n.name_tr AS overtime_name, n.pay_multiplier AS overtime_multiplier,
            s.name_tr AS sunday_overtime_name, s.pay_multiplier AS sunday_overtime_multiplier
     FROM hr_overtime_rule_periods p
     INNER JOIN hr_work_types n ON n.id = p.overtime_work_type_id
     INNER JOIN hr_work_types s ON s.id = p.sunday_overtime_work_type_id
     WHERE p.valid_from <= :date AND (p.valid_to IS NULL OR p.valid_to >= :date)
     ORDER BY p.valid_from DESC, p.id DESC LIMIT 1`,
    { date }
  );
  return rows.length ? mapOvertimePeriod(rows[0]) : null;
}

module.exports = {
  listWorkTypes,
  createWorkType,
  updateWorkType,
  deleteWorkType,
  listOvertimePeriods,
  createOvertimePeriod,
  updateOvertimePeriod,
  deleteOvertimePeriod,
  resolveOvertimeForDate
};
