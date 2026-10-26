'use strict';

/**
 * V2 kaynak: hrService.js
 * validateAttendanceRule 767–780
 * computeNormalDayMinutesByRules 859–875
 * computeSundayOvertimeMinutesByRules 877–894
 * computeDailyHoursBreakdownByRules 925–962
 *
 * Kurallar hrRuleService.resolveRulesForDate çıktısıdır (dönemli mesai + mola listesi).
 * Eksik kural için varsayılan saat veya gün kullanılmaz.
 */

const DAY_MINUTES = 24 * 60;
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function parseTimeMinutes(v) {
  const s = String(v || '').trim();
  const m = s.match(/^([01]\d|2[0-3]):([0-5]\d)/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function normalizeWorkingDays(list) {
  const set = new Set((Array.isArray(list) ? list : String(list || '').split(','))
    .map((x) => String(x).trim().toLowerCase())
    .filter((x) => WEEK_DAYS.includes(x)));
  return WEEK_DAYS.filter((d) => set.has(d));
}

function safeRange(startRaw, endRaw) {
  const start = parseTimeMinutes(startRaw);
  let end = parseTimeMinutes(endRaw);
  if (start == null || end == null || start === end) return null;
  if (end < start) end += DAY_MINUTES;
  return { start, end };
}

function overlapMinutes(rangeStart, rangeEnd, itemStart, itemEnd) {
  return Math.max(0, Math.min(rangeEnd, itemEnd) - Math.max(rangeStart, itemStart));
}

/** Mola gece yarısından sonra olabilir; ertesi güne kaydırılmış hali de sayılır. */
function breakOverlap(rangeStart, rangeEnd, brk) {
  const br = safeRange(brk.start, brk.end);
  if (!br || rangeEnd <= rangeStart) return 0;
  return overlapMinutes(rangeStart, rangeEnd, br.start, br.end)
    + overlapMinutes(rangeStart, rangeEnd, br.start + DAY_MINUTES, br.end + DAY_MINUTES);
}

function sumBreaks(rangeStart, rangeEnd, breaks, kind) {
  return (breaks || [])
    .filter((b) => b.kind === kind)
    .reduce((sum, b) => sum + breakOverlap(rangeStart, rangeEnd, b), 0);
}

function dayKeyFromDateLocal(dateRaw) {
  const d = new Date(`${String(dateRaw || '').slice(0, 10)}T00:00:00`);
  if (!Number.isFinite(d.getTime())) return '';
  return DAY_KEYS[d.getDay()] || '';
}

function toHours2(minutes) {
  return Math.round((Math.max(0, Number(minutes) || 0) / 60) * 100) / 100;
}

/** 60 dakikalık saat: 510 dakika → 8:30. Ücret hesabı ondalık saatte kalır. */
function clockFromMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return `${hours}:${String(mins).padStart(2, '0')}`;
}

function formatSexagesimalHours(hours) {
  if (hours == null || hours === '') return null;
  const n = Number(hours);
  if (!Number.isFinite(n)) return null;
  const sign = n < 0 ? '-' : '';
  return sign + clockFromMinutes(Math.abs(n) * 60);
}

function hourResult(normalMinutes, overtimeMinutes) {
  return {
    totalHours: toHours2(normalMinutes),
    overtimeHours: toHours2(overtimeMinutes),
    totalClock: clockFromMinutes(normalMinutes),
    overtimeClock: clockFromMinutes(overtimeMinutes)
  };
}

function standardRange(rules) {
  return safeRange(rules.standardStart, rules.standardEnd);
}

function computeStandardDailyMinutes(rules = {}) {
  const range = standardRange(rules);
  if (!range) return 0;
  const breaks = sumBreaks(range.start, range.end, rules.breaks, 'normal');
  const deduction = Math.max(0, Number(rules.timeDeductionMinutes) || 0);
  return Math.max(0, range.end - range.start - breaks - deduction);
}

/**
 * Yıllık izin: standart gün yazılır; pazar izinden düşülmez.
 * Ücretli izin: standart gün, kesinti yok. Ücretsiz izin: o günün ücreti yazılmaz.
 */
function leaveDayHours(kind, workDate, rules) {
  if (!rules) throw new Error('rules required');
  const sunday = dayKeyFromDateLocal(workDate) === 'sun';
  const standard = computeStandardDailyMinutes(rules);
  if (kind === 'annual' && sunday) {
    return { totalMinutes: 0, workStatus: 'leave_excluded', countsAsLeave: false };
  }
  if (kind === 'annual' || kind === 'paid') {
    return { totalMinutes: standard, workStatus: 'paid_leave', countsAsLeave: true };
  }
  if (kind === 'unpaid') {
    return { totalMinutes: 0, workStatus: 'unpaid_leave', countsAsLeave: false };
  }
  return null;
}

const SHIFT24_EXTRA_MINUTES = 8 * 60;

/** Mesai başlangıcından önceki giriş çalışma süresine yazılmaz. */
function dropTimeBeforeStandardStart(range, std) {
  if (!range || !std || range.start >= std.start) return range;
  if (std.start >= range.end) return null;
  return { start: std.start, end: range.end };
}

/**
 * 24 saatlik vardiya. Başlangıç ve bitiş, standart çalışma saati ayarındandır.
 * Normal saat, o pencerede fiilen çalışılan süredir; geç giriş 8 saati düşürür.
 * Mesai, ayardaki standart pencere aşıldıktan sonraki süredir. Üzerine 8 saat ek mesai gelir.
 * Giriş ve çıkış aynı saat ise süre 24:00 sayılır. Ertesi gün ayrı satırdır.
 */
function normalMinutesInRange(range, rules) {
  const std = standardRange(rules);
  if (!range || !std) return 0;
  const normalEnd = Math.min(range.end, std.end);
  const normalBase = Math.max(0, normalEnd - range.start);
  const normalBreaks = sumBreaks(range.start, normalEnd, rules.breaks, 'normal');
  const deduction = normalBase > 0 ? Math.max(0, Number(rules.timeDeductionMinutes) || 0) : 0;
  return Math.max(0, normalBase - normalBreaks - deduction);
}

function computeShift24Minutes(checkIn, checkOut, rules) {
  if (!rules) throw new Error('rules required');
  const start = parseTimeMinutes(checkIn);
  let end = parseTimeMinutes(checkOut);
  const std = standardRange(rules);
  const normalFull = computeStandardDailyMinutes(rules);
  if (start == null || end == null || !std || normalFull <= 0) return null;
  if (end <= start) end += DAY_MINUTES;
  const range = dropTimeBeforeStandardStart({ start, end }, std);
  const span = range ? range.end - range.start : 0;
  const windowMinutes = std.end - std.start;
  const normalMinutes = Math.min(normalMinutesInRange(range, rules), normalFull);
  const baseOvertimeMinutes = Math.max(0, span - windowMinutes);
  const extraOvertimeMinutes = baseOvertimeMinutes > 0 ? SHIFT24_EXTRA_MINUTES : 0;
  return {
    normalMinutes,
    baseOvertimeMinutes,
    extraOvertimeMinutes,
    overtimeMinutes: baseOvertimeMinutes + extraOvertimeMinutes
  };
}

function shift24CheckoutTooLate(checkIn, checkOut) {
  const start = parseTimeMinutes(checkIn);
  const end = parseTimeMinutes(checkOut);
  if (start == null || end == null) return false;
  return end > start;
}

function formatShift24Clocks(calc) {
  if (!calc) return null;
  const totalClock = clockFromMinutes(calc.normalMinutes);
  const overtimeClock = calc.extraOvertimeMinutes > 0
    ? `${clockFromMinutes(calc.baseOvertimeMinutes)}+${clockFromMinutes(calc.extraOvertimeMinutes)}`
    : clockFromMinutes(calc.overtimeMinutes);
  return { totalClock, overtimeClock };
}

function computeNormalDayMinutesByRules(checkIn, checkOut, rules) {
  const std = standardRange(rules);
  const range = dropTimeBeforeStandardStart(safeRange(checkIn, checkOut), std);
  if (!range || !std) return { normalMinutes: 0, overtimeMinutes: 0 };
  const stdEnd = std.end;
  const normalMinutes = normalMinutesInRange(range, rules);
  const overtimeStart = Math.max(range.start, stdEnd);
  const overtimeBase = Math.max(0, range.end - overtimeStart);
  const overtimeBreaks = sumBreaks(overtimeStart, range.end, rules.breaks, 'overtime');
  const overtimeMinutes = Math.max(0, overtimeBase - overtimeBreaks);
  return { normalMinutes, overtimeMinutes };
}

function computeSundayOvertimeMinutesByRules(checkIn, checkOut, rules) {
  const std = standardRange(rules);
  const range = dropTimeBeforeStandardStart(safeRange(checkIn, checkOut), std);
  if (!range || !std) return 0;
  const normalBreaks = sumBreaks(range.start, range.end, rules.breaks, 'normal');
  const deduction = Math.max(0, Number(rules.timeDeductionMinutes) || 0);
  let result = Math.max(0, range.end - range.start - normalBreaks - deduction);
  if (range.end > std.end) {
    result = Math.max(0, result - sumBreaks(Math.max(range.start, std.end), range.end, rules.breaks, 'overtime'));
  }
  return result;
}

function computeDailyHoursBreakdownByRules({
  workDate,
  workStatus,
  checkIn,
  checkOut,
  rules,
  statusMultipliers = new Map()
} = {}) {
  if (!rules) throw new Error('rules required');
  const status = String(workStatus || '').trim().toLowerCase();
  const dayKey = dayKeyFromDateLocal(workDate);
  const isSunday = dayKey === 'sun';
  const workingDays = normalizeWorkingDays(rules.workingDays);
  const sundayWorkable = Boolean(rules.sundayWorkable) || workingDays.includes('sun');
  const sundayPaid = Boolean(rules.sundayPaid);
  const dayAllowed = workingDays.includes(dayKey);
  const disallowEntry = isSunday ? false : !dayAllowed;
  if (disallowEntry) return hourResult(0, 0);
  if (status === 'absent' || status === 'unpaid_leave') return hourResult(0, 0);
  if (isSunday && status !== 'worked' && !sundayPaid && !sundayWorkable) return hourResult(0, 0);
  const mulRaw = Number(statusMultipliers.get(status));
  const multiplier = Number.isFinite(mulRaw) && mulRaw >= 0 ? mulRaw : 1;
  const standardDailyMinutes = computeStandardDailyMinutes(rules);
  if (!isSunday && status === 'paid_leave') {
    return hourResult(standardDailyMinutes * multiplier, 0);
  }
  if (isSunday) {
    const sundayOtMinutes = status === 'paid_leave'
      ? standardDailyMinutes
      : computeSundayOvertimeMinutesByRules(checkIn, checkOut, rules);
    return hourResult(0, sundayOtMinutes * multiplier);
  }
  const calc = computeNormalDayMinutesByRules(checkIn, checkOut, rules);
  return hourResult(calc.normalMinutes * multiplier, calc.overtimeMinutes * multiplier);
}

function attendanceDayState(workDate, rules = {}) {
  const dayKey = dayKeyFromDateLocal(workDate);
  const workingDays = normalizeWorkingDays(rules.workingDays);
  const sundayWorkable = Boolean(rules.sundayWorkable) || workingDays.includes('sun');
  const allowed = dayKey === 'sun' ? sundayWorkable : workingDays.includes(dayKey);
  return { dayKey, allowed };
}

function validateAttendanceRule(workStatus, checkIn, checkOut) {
  const strictTime = workStatus === 'worked' || workStatus === 'half_day' || workStatus === 'overtime';
  if (strictTime) {
    if (!checkIn || !checkOut) return { code: 'attendance_time_required' };
    if (checkOut === checkIn) return { code: 'attendance_time_order_invalid' };
    return null;
  }
  if (checkIn && checkOut && checkOut === checkIn) return { code: 'attendance_time_order_invalid' };
  return null;
}

function isoDate(v) {
  if (!v) return '';
  if (v instanceof Date) {
    const y = v.getUTCFullYear();
    const m = String(v.getUTCMonth() + 1).padStart(2, '0');
    const d = String(v.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

function employmentAllowsDate(hireDate, terminationDate, workDate) {
  const day = isoDate(workDate);
  const hire = isoDate(hireDate);
  const exit = isoDate(terminationDate);
  if (!day) return { ok: false, code: 'attendance_date_invalid' };
  if (hire && day < hire) return { ok: false, code: 'attendance_before_hire' };
  if (exit && day >= exit) return { ok: false, code: 'attendance_on_or_after_exit' };
  return { ok: true };
}

module.exports = {
  WEEK_DAYS,
  parseTimeMinutes,
  safeRange,
  overlapMinutes,
  normalizeWorkingDays,
  computeDailyHoursBreakdownByRules,
  clockFromMinutes,
  formatSexagesimalHours,
  attendanceDayState,
  validateAttendanceRule,
  employmentAllowsDate,
  computeStandardDailyMinutes,
  computeShift24Minutes,
  shift24CheckoutTooLate,
  formatShift24Clocks,
  leaveDayHours,
  isoDate
};
