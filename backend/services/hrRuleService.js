'use strict';

const { query, getPool } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { logActivity } = require('./activityLogService');
const { resolveOvertimeForDate } = require('./hrWorkTypeService');
const {
  WEEK_DAYS,
  parseTimeMinutes,
  safeRange,
  overlapMinutes,
  normalizeWorkingDays,
  computeStandardDailyMinutes,
  isoDate
} = require('./hrAttendanceEngine');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BREAKS = 20;
const MIN_REASON_LEN = 5;
const RULES_MISSING_MESSAGE = 'Bu tarih için geçerli çalışma kuralı yok. İK Ayarları > Çalışma kuralları bölümünden dönem tanımlayın.';

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function timeText(v) {
  if (v == null) return '';
  const s = String(v);
  return /^\d{2}:\d{2}/.test(s) ? s.slice(0, 5) : '';
}

function requireTime(value, field, label) {
  const s = String(value || '').trim();
  if (parseTimeMinutes(s) == null) {
    throw new HrError(400, 'RULE_TIME_INVALID', `${label} geçerli bir saat olmalıdır (SS:DD).`);
  }
  return s.slice(0, 5);
}

function requireReason(reason) {
  const text = String(reason || '').trim();
  if (text.length < MIN_REASON_LEN) {
    throw new HrError(400, 'REASON_REQUIRED', `Gerekçe en az ${MIN_REASON_LEN} karakter olmalıdır.`);
  }
  return text.slice(0, 500);
}

function normalizeBreaks(list, std) {
  const rows = Array.isArray(list) ? list : [];
  if (rows.length > MAX_BREAKS) throw new HrError(400, 'RULE_BREAKS_LIMIT', `En fazla ${MAX_BREAKS} mola tanımlanır.`);
  return rows.map((raw, index) => {
    const name = String(raw?.name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!name) throw new HrError(400, 'RULE_BREAK_NAME', `${index + 1}. molanın adı zorunludur.`);
    const start = requireTime(raw.start, 'start', `"${name}" başlangıcı`);
    const end = requireTime(raw.end, 'end', `"${name}" bitişi`);
    const range = safeRange(start, end);
    if (!range) throw new HrError(400, 'RULE_BREAK_RANGE', `"${name}" başlangıç ve bitiş saati aynı olamaz.`);
    const kind = raw.kind === 'overtime' ? 'overtime' : 'normal';
    const duration = range.end - range.start;
    const inside = overlapMinutes(std.start, std.end, range.start, range.end)
      + overlapMinutes(std.start, std.end, range.start + 1440, range.end + 1440);
    if (kind === 'normal' && inside !== duration) {
      throw new HrError(400, 'RULE_BREAK_OUTSIDE', `"${name}" normal mesaiden düşülen mola olduğu için mesai saatleri içinde olmalıdır.`);
    }
    if (kind === 'overtime' && inside > 0) {
      throw new HrError(400, 'RULE_BREAK_INSIDE', `"${name}" fazla mesaiden düşülen mola olduğu için mesai bitişinden sonra olmalıdır.`);
    }
    return { name, start, end, kind, sortOrder: index };
  });
}

const OPEN_SCHEDULE_FROM = '2000-01-01';

/** İstemciden gelen mesai ayarını doğrular. Tarih, aktif etme adımında sorulur. */
function normalizePeriodInput(body = {}) {
  const standardStart = requireTime(body.standardStart, 'standardStart', 'Mesai başlangıcı');
  const standardEnd = requireTime(body.standardEnd, 'standardEnd', 'Mesai bitişi');
  const std = safeRange(standardStart, standardEnd);
  if (!std) throw new HrError(400, 'RULE_STD_RANGE', 'Mesai başlangıç ve bitiş saati aynı olamaz.');
  const deduction = Number(String(body.timeDeductionMinutes ?? 0).replace(',', '.'));
  if (!Number.isInteger(deduction) || deduction < 0 || deduction > 600) {
    throw new HrError(400, 'RULE_DEDUCTION_INVALID', 'Zaman kesintisi 0 ile 600 dakika arasında tam sayı olmalıdır.');
  }
  const workingDays = normalizeWorkingDays(body.workingDays);
  if (!workingDays.length) throw new HrError(400, 'RULE_DAYS_REQUIRED', 'En az bir çalışma günü seçilmelidir.');
  const monthlyWorkDays = Number(String(body.monthlyWorkDays ?? '').replace(',', '.'));
  if (!Number.isFinite(monthlyWorkDays) || monthlyWorkDays <= 0 || monthlyWorkDays > 31) {
    throw new HrError(400, 'RULE_MONTH_DAYS_INVALID', 'Aylık iş günü 0’dan büyük ve en fazla 31 olmalıdır.');
  }
  const dayCompletionDiff = Number(String(body.dayCompletionDiff ?? 0).replace(',', '.'));
  if (!Number.isFinite(dayCompletionDiff) || dayCompletionDiff < 0 || dayCompletionDiff > 31) {
    throw new HrError(400, 'RULE_DAY_COMPLETION_INVALID', 'Gün tamamlama farkı 0 ile 31 arasında olmalıdır.');
  }
  const breaks = normalizeBreaks(body.breaks, std);
  const rules = {
    standardStart,
    standardEnd,
    breaks,
    timeDeductionMinutes: deduction,
    workingDays,
    sundayWorkable: Boolean(body.sundayWorkable) || workingDays.includes('sun'),
    sundayPaid: Boolean(body.sundayPaid),
    monthlyWorkDays: round2(monthlyWorkDays),
    dayCompletionDiff: round2(dayCompletionDiff)
  };
  const standardDailyMinutes = computeStandardDailyMinutes(rules);
  if (standardDailyMinutes <= 0) {
    throw new HrError(400, 'RULE_STD_ZERO', 'Molalar ve zaman kesintisi düşüldükten sonra günlük çalışma süresi sıfır kalıyor.');
  }
  const note = String(body.note || '').trim().slice(0, 255) || null;
  const name = String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 80) || null;
  return {
    name,
    note,
    rules,
    derived: deriveFromRules(rules, standardDailyMinutes)
  };
}

function deriveFromRules(rules, standardDailyMinutes = computeStandardDailyMinutes(rules)) {
  const standardDailyHours = round2(standardDailyMinutes / 60);
  return {
    standardDailyMinutes,
    standardDailyHours,
    monthlyWorkHours: round2(rules.monthlyWorkDays * (standardDailyMinutes / 60)),
    weeklyWorkHours: round2(rules.workingDays.length * (standardDailyMinutes / 60))
  };
}

function mapPeriod(row, breaks) {
  const rules = {
    standardStart: timeText(row.standard_start_time),
    standardEnd: timeText(row.standard_end_time),
    breaks: breaks.map((b) => ({
      id: Number(b.id),
      name: b.name,
      start: timeText(b.start_time),
      end: timeText(b.end_time),
      kind: b.break_kind
    })),
    timeDeductionMinutes: Number(row.time_deduction_minutes || 0),
    workingDays: normalizeWorkingDays(row.working_days),
    sundayWorkable: Boolean(row.sunday_workable),
    sundayPaid: Boolean(row.sunday_paid),
    monthlyWorkDays: Number(row.monthly_work_days),
    dayCompletionDiff: Number(row.day_completion_diff || 0)
  };
  return {
    id: Number(row.id),
    scope: row.scope,
    shiftId: row.shift_id != null ? Number(row.shift_id) : null,
    validFrom: isoDate(row.valid_from),
    validTo: row.valid_to ? isoDate(row.valid_to) : null,
    name: row.name || '',
    note: row.note || '',
    rules,
    derived: {
      standardDailyMinutes: Number(row.standard_daily_minutes),
      standardDailyHours: round2(Number(row.standard_daily_minutes) / 60),
      monthlyWorkHours: Number(row.monthly_work_hours),
      weeklyWorkHours: round2(rules.workingDays.length * (Number(row.standard_daily_minutes) / 60))
    },
    updatedAt: row.updated_at
  };
}

async function loadBreaks(periodIds) {
  if (!periodIds.length) return new Map();
  const rows = await query(
    `SELECT * FROM hr_rule_breaks WHERE period_id IN (${periodIds.map(() => '?').join(',')}) ORDER BY sort_order, id`,
    periodIds
  );
  const map = new Map();
  rows.forEach((r) => {
    const key = Number(r.period_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  });
  return map;
}

async function getPeriodById(id) {
  const rows = await query('SELECT * FROM hr_rule_periods WHERE id = :id LIMIT 1', { id });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Çalışma kuralı dönemi bulunamadı.');
  const breaks = await loadBreaks([Number(rows[0].id)]);
  return mapPeriod(rows[0], breaks.get(Number(rows[0].id)) || []);
}

function scopeWhere(shiftId) {
  return shiftId
    ? { sql: "scope = 'shift' AND shift_id = :shiftId", params: { shiftId } }
    : { sql: "scope = 'general' AND shift_id IS NULL", params: {} };
}

async function findPeriodRow(dateIso, shiftId) {
  const where = scopeWhere(shiftId);
  const rows = await query(
    `SELECT * FROM hr_rule_periods
     WHERE ${where.sql} AND valid_from <= :d AND (valid_to IS NULL OR valid_to >= :d)
     ORDER BY valid_from DESC, id DESC LIMIT 1`,
    { ...where.params, d: dateIso }
  );
  return rows[0] || null;
}

/**
 * Tarihte geçerli kural: o tarihi kapsayan dönemlerden en son başlayanı.
 * Bitiş tarihli kısa dönem bitince önceki açık dönem kendiliğinden geçerli olur.
 */
async function tryResolveRulesForDate(dateRaw, { shiftId = null } = {}) {
  const dateIso = isoDate(dateRaw);
  if (!DATE_RE.test(dateIso)) return { error: 'RULE_DATE_INVALID', message: 'Tarih geçersiz.' };
  const row = (shiftId ? await findPeriodRow(dateIso, shiftId) : null) || await findPeriodRow(dateIso, null);
  if (!row) return { error: 'HR_RULES_MISSING', message: RULES_MISSING_MESSAGE };
  const breaks = await loadBreaks([Number(row.id)]);
  const period = mapPeriod(row, breaks.get(Number(row.id)) || []);
  const overtimeRule = await resolveOvertimeForDate(dateIso);
  return { period, rules: period.rules, derived: period.derived, overtimeRule };
}

async function resolveRulesForDate(dateRaw, options) {
  const resolved = await tryResolveRulesForDate(dateRaw, options);
  if (resolved.error) throw new HrError(409, resolved.error, resolved.message);
  return resolved;
}

function ruleSnapshot(resolved) {
  return {
    periodId: resolved.period.id,
    scope: resolved.period.scope,
    shiftId: resolved.period.shiftId,
    validFrom: resolved.period.validFrom,
    validTo: resolved.period.validTo,
    ...resolved.rules,
    ...resolved.derived,
    overtimeRule: resolved.overtimeRule || null
  };
}

async function listPeriods({ shiftId = null } = {}) {
  const where = scopeWhere(shiftId);
  const rows = await query(
    `SELECT * FROM hr_rule_periods WHERE ${where.sql} ORDER BY (valid_from IS NULL), valid_from DESC, id DESC`,
    where.params
  );
  const breaks = await loadBreaks(rows.map((r) => Number(r.id)));
  const periods = rows.map((r) => mapPeriod(r, breaks.get(Number(r.id)) || []));
  const today = isoDate(new Date(Date.now() - new Date().getTimezoneOffset() * 60000));
  const current = await tryResolveRulesForDate(today, { shiftId });
  const usage = periods.length
    ? await query(
      `SELECT rule_period_id, COUNT(*) AS n FROM hr_attendance
       WHERE rule_period_id IN (${periods.map(() => '?').join(',')}) GROUP BY rule_period_id`,
      periods.map((p) => p.id)
    )
    : [];
  const usageMap = new Map(usage.map((u) => [Number(u.rule_period_id), Number(u.n)]));
  periods.forEach((p) => {
    p.isCurrent = !current.error && current.period.id === p.id;
    p.attendanceCount = usageMap.get(p.id) || 0;
  });
  return {
    periods,
    today,
    currentPeriodId: current.error ? null : current.period.id,
    missingMessage: current.error ? current.message : null
  };
}

async function logRuleActivity({ actorId, action, entityId, reason, before, after }) {
  try {
    await logActivity({
      userId: actorId || null,
      action: `HR_RULE_${String(action || '').toUpperCase()}`,
      entityType: 'hr_rule_period',
      entityId: entityId != null ? String(entityId) : null,
      moduleKey: 'hr',
      summary: reason || `Çalışma kuralı: ${action}`,
      metadata: { before: before || null, after: after || null, reason: reason || null }
    });
  } catch {
    /* kural kaydı durmasın; admin günlüğü yazılamazsa işlem sürer */
  }
}

async function insertBreaks(conn, periodId, breaks) {
  for (const b of breaks) {
    await conn.query(
      `INSERT INTO hr_rule_breaks (period_id, name, start_time, end_time, break_kind, sort_order)
       VALUES (?,?,?,?,?,?)`,
      [periodId, b.name, b.start, b.end, b.kind, b.sortOrder]
    );
  }
}

function periodColumns(input) {
  return [
    input.name,
    input.rules.standardStart,
    input.rules.standardEnd,
    input.rules.timeDeductionMinutes,
    input.rules.workingDays.join(','),
    input.rules.sundayWorkable ? 1 : 0,
    input.rules.sundayPaid ? 1 : 0,
    input.rules.monthlyWorkDays,
    input.rules.dayCompletionDiff,
    input.derived.standardDailyMinutes,
    input.derived.monthlyWorkHours,
    input.note
  ];
}

function duplicateStart(err) {
  return err && err.code === 'ER_DUP_ENTRY'
    ? new HrError(409, 'RULE_PERIOD_EXISTS', 'Bu tarihte başka bir mesai saati var. Başka bir tarih seçin.')
    : err;
}

function requireScheduleName(input) {
  if (!input.name) throw new HrError(400, 'RULE_NAME_REQUIRED', 'Mesai saatine bir isim yazın.');
}

async function createPeriod(body, actorId) {
  const input = normalizePeriodInput(body);
  requireScheduleName(input);
  const existing = await query(
    `SELECT COUNT(*) AS n FROM hr_rule_periods WHERE scope = 'general' AND valid_from IS NOT NULL`
  );
  const validFrom = Number(existing[0].n) === 0 ? OPEN_SCHEDULE_FROM : null;
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [result] = await conn.query(
      `INSERT INTO hr_rule_periods
        (scope, shift_id, valid_from, valid_to, name, standard_start_time, standard_end_time, time_deduction_minutes,
         working_days, sunday_workable, sunday_paid, monthly_work_days, day_completion_diff, standard_daily_minutes, monthly_work_hours,
         note, created_by, updated_by)
       VALUES ('general', NULL, ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [validFrom, null, ...periodColumns(input), actorId || null, actorId || null]
    );
    await insertBreaks(conn, result.insertId, input.rules.breaks);
    await conn.commit();
    await logRuleActivity({
      actorId,
      action: 'create',
      entityId: result.insertId,
      reason: body.reason ? String(body.reason).trim().slice(0, 500) : null,
      after: { validFrom, name: input.name }
    });
    return getPeriodById(result.insertId);
  } catch (err) {
    await conn.rollback();
    throw duplicateStart(err);
  } finally {
    conn.release();
  }
}

async function updatePeriod(id, body, actorId) {
  const before = await getPeriodById(id);
  const reason = requireReason(body.reason);
  const input = normalizePeriodInput(body);
  requireScheduleName(input);
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `UPDATE hr_rule_periods SET
        name = ?, standard_start_time = ?, standard_end_time = ?, time_deduction_minutes = ?,
        working_days = ?, sunday_workable = ?, sunday_paid = ?, monthly_work_days = ?, day_completion_diff = ?, standard_daily_minutes = ?,
        monthly_work_hours = ?, note = ?, updated_by = ?
       WHERE id = ?`,
      [...periodColumns(input), actorId || null, id]
    );
    await conn.query('DELETE FROM hr_rule_breaks WHERE period_id = ?', [id]);
    await insertBreaks(conn, id, input.rules.breaks);
    await conn.commit();
    await logRuleActivity({ actorId, action: 'update', entityId: id, reason, before: { validFrom: before.validFrom, name: before.name }, after: { name: input.name } });
    return getPeriodById(id);
  } catch (err) {
    await conn.rollback();
    throw duplicateStart(err);
  } finally {
    conn.release();
  }
}

async function deletePeriod(id, body, actorId) {
  const before = await getPeriodById(id);
  const reason = requireReason(body && body.reason);
  const used = await query('SELECT COUNT(*) AS n FROM hr_attendance WHERE rule_period_id = :id', { id });
  if (Number(used[0].n) > 0) {
    throw new HrError(409, 'RULE_PERIOD_IN_USE', `Bu dönemle hesaplanmış ${used[0].n} puantaj kaydı var. Dönem silinmez; yeni bir dönem tanımlayın.`);
  }
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM hr_rule_periods WHERE id = ?', [id]);
    await conn.commit();
    await logRuleActivity({ actorId, action: 'delete', entityId: id, reason, before: { validFrom: before.validFrom } });
    return { deleted: true, id: Number(id) };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function activatePeriod(id, body, actorId) {
  const before = await getPeriodById(id);
  const validFrom = String(body.validFrom || '').trim();
  if (!DATE_RE.test(validFrom) || Number.isNaN(new Date(`${validFrom}T00:00:00Z`).getTime())) {
    throw new HrError(400, 'RULE_DATE_INVALID', 'Geçerli olacağı tarih seçilmelidir.');
  }
  await query(
    `UPDATE hr_rule_periods SET valid_from = :validFrom, valid_to = NULL, updated_by = :actorId WHERE id = :id`,
    { validFrom, actorId: actorId || null, id }
  ).catch((err) => { throw duplicateStart(err); });
  await logRuleActivity({
    actorId,
    action: 'activate',
    entityId: id,
    reason: validFrom,
    before: { validFrom: before.validFrom, name: before.name },
    after: { validFrom, name: before.name }
  });
  return getPeriodById(id);
}

function previewPeriod(body) {
  const input = normalizePeriodInput({ ...body, validFrom: '2000-01-01', validTo: null });
  return { rules: input.rules, derived: input.derived };
}

module.exports = {
  WEEK_DAYS,
  RULES_MISSING_MESSAGE,
  normalizePeriodInput,
  previewPeriod,
  listPeriods,
  getPeriodById,
  createPeriod,
  updatePeriod,
  activatePeriod,
  deletePeriod,
  tryResolveRulesForDate,
  resolveRulesForDate,
  ruleSnapshot
};
