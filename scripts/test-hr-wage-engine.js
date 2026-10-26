'use strict';

const assert = require('assert');
const v3 = require('../backend/services/hrWageEngine');

function pick(b) {
  if (!b) return null;
  const keys = [
    'isValid', 'fx_used', 'total_salary_amount', 'total_salary_currency',
    'official_salary_amount', 'official_salary_currency', 'official_salary_fx_rate',
    'unofficial_salary_amount', 'unofficial_salary_currency',
    'total_salary_uzs', 'total_salary_usd', 'official_salary_uzs', 'official_salary_usd',
    'unofficial_salary_uzs', 'unofficial_salary_usd'
  ];
  const out = {};
  keys.forEach((k) => { out[k] = b[k]; });
  out.errors = (b.errors || []).map((e) => e.code);
  return out;
}

const cases = [
  {
    name: 'usd-usd',
    input: {
      total_salary_amount: 1000,
      total_salary_currency: 'USD',
      official_salary_amount: 400,
      official_salary_currency: 'USD'
    }
  },
  {
    name: 'uzs-uzs',
    input: {
      total_salary_amount: 12000000,
      total_salary_currency: 'UZS',
      official_salary_amount: 8000000,
      official_salary_currency: 'UZS'
    }
  },
  {
    name: 'usd-total-uzs-official',
    input: {
      total_salary_amount: 1500,
      total_salary_currency: 'USD',
      official_salary_amount: 8000000,
      official_salary_currency: 'UZS',
      official_salary_fx_rate: 11770
    }
  },
  {
    name: 'uzs-total-usd-official',
    input: {
      total_salary_amount: 20000000,
      total_salary_currency: 'UZS',
      official_salary_amount: 500,
      official_salary_currency: 'USD',
      official_salary_fx_rate: 12000
    }
  },
  {
    name: 'mislabeled-small-uzs',
    input: {
      total_salary_amount: 1000,
      total_salary_currency: 'USD',
      official_salary_amount: 100,
      official_salary_currency: 'UZS',
      official_salary_fx_rate: 11770
    }
  },
  {
    name: 'blank-official',
    input: {
      total_salary_amount: 900,
      total_salary_currency: 'USD',
      official_salary_amount: null,
      official_salary_currency: null
    }
  },
  {
    name: 'negative-unofficial',
    input: {
      total_salary_amount: 100,
      total_salary_currency: 'USD',
      official_salary_amount: 200,
      official_salary_currency: 'USD'
    }
  },
  {
    name: 'fx-missing',
    input: {
      total_salary_amount: 1500,
      total_salary_currency: 'USD',
      official_salary_amount: 8000000,
      official_salary_currency: 'UZS'
    }
  }
];

let v2 = null;
let v2Error = null;
try {
  v2 = require('F:/Fabrika-ERP-V2/backend/services/hrService');
} catch (err) {
  v2Error = err.message;
}

let failed = 0;
for (const item of cases) {
  const a = pick(v3.computeWageBreakdown(item.input));
  if (!v2) {
    console.log('V3', item.name, JSON.stringify(a));
    continue;
  }
  const b = pick(v2.computeWageBreakdown(item.input));
  try {
    assert.deepStrictEqual(a, b);
    console.log('OK', item.name);
  } catch (err) {
    failed += 1;
    console.error('DIFF', item.name);
    console.error(' V3', JSON.stringify(a));
    console.error(' V2', JSON.stringify(b));
  }
}

const mixed = v3.wageInputFromSalaryPlan({
  wagePlan: 'official-local-unofficial-reporting',
  officialLocal: 8000000,
  unofficialReporting: 400,
  fxRate: 11770
});
const mixedOut = v3.computeWageBreakdown(mixed);
const mixedV2 = v2 ? v2.computeWageBreakdown(mixed) : null;
if (mixedV2) {
  try {
    assert.deepStrictEqual(pick(mixedOut), pick(mixedV2));
    console.log('OK plan-mixed-roundtrip', JSON.stringify(pick(mixedOut)));
  } catch (err) {
    failed += 1;
    console.error('DIFF plan-mixed-roundtrip');
  }
}

const daily = v3.computeDailyWageColumns(
  v3.computeWageBreakdown(cases[1].input),
  26,
  8
);
const expectedDaily = {
  rgu: Math.round((8000000 / 26) * 100) / 100,
  grgu: Math.round((4000000 / 26) * 100) / 100,
  gu: null,
  rsu: null,
  grsu: null,
  su: null
};
expectedDaily.rsu = Math.round((expectedDaily.rgu / 8) * 100) / 100;
expectedDaily.grsu = Math.round((expectedDaily.grgu / 8) * 100) / 100;
try {
  assert.deepStrictEqual(daily, expectedDaily);
  console.log('OK daily-columns', JSON.stringify(daily));
} catch (err) {
  failed += 1;
  console.error('DIFF daily', daily, expectedDaily);
}

const zeroDays = v3.computeDailyWageColumns(v3.computeWageBreakdown(cases[1].input), 0, 8);
try {
  assert.strictEqual(zeroDays.rgu, null);
  console.log('OK daily-without-work-days-is-null');
} catch (err) {
  failed += 1;
  console.error('DIFF zero days', zeroDays);
}

const lock = v3.resolveMonthPayrollUsdUzsRate(
  { payroll_usd_uzs_rate: 12500.5 },
  { payroll_usd_uzs_rate: 11000 }
);
try {
  assert.deepStrictEqual(lock, { rate: 12500.5, source: 'month_locked' });
  console.log('OK month-lock-rate-priority');
} catch (err) {
  failed += 1;
  console.error('DIFF lock', lock);
}

const same = v3.computeSalaryPlan({
  wagePlan: 'both-local',
  totalAmount: 150,
  officialAmount: 100,
  localCurrency: 'EUR',
  reportingCurrency: 'EUR'
});
assert.strictEqual(same.isValid, true);
assert.strictEqual(same.unofficialLocal, 50);
assert.strictEqual(same.totalReporting, 150);
assert.strictEqual(same.fxRate, 1);
console.log('OK same-currency-no-conversion');

const cross = v3.computeSalaryPlan({
  wagePlan: 'official-local-unofficial-reporting',
  totalAmount: 1500,
  officialAmount: 8000000,
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxRate: 11800
});
assert.strictEqual(cross.isValid, true);
assert.strictEqual(cross.officialReporting, 677.966102);
assert.strictEqual(cross.unofficialReporting, 822.033898);
assert.strictEqual(cross.totalReporting, 1500);
assert.strictEqual(cross.fxDirection, 'reporting_to_local');
console.log('OK cross-currency-total-minus-official', cross.unofficialReporting);

const over = v3.computeSalaryPlan({
  wagePlan: 'both-local',
  totalAmount: 100,
  officialAmount: 200,
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxRate: 11800
});
assert.strictEqual(over.isValid, false);
assert.ok(over.errors.some((e) => e.code === 'salary_unofficial_negative'));
console.log('OK official-over-total-rejected');

const missing = v3.computeSalaryPlan({
  wagePlan: 'official-local',
  officialLocal: 10,
  localCurrency: 'TRY',
  reportingCurrency: 'EUR'
});
assert.strictEqual(missing.isValid, false);
assert.ok(missing.errors.some((e) => e.code === 'salary_fx_required'));
console.log('OK missing-rate-rejected');

const zeroDay = v3.componentDaily(1000, 0, 8);
assert.strictEqual(zeroDay.daily, null);
console.log('OK component-daily-zero-days-null');

const accrual = v3.computePayrollAccrual({
  officialLocal: 1000,
  unofficialLocal: null,
  unofficialReporting: null,
  totalNormalHours: 80,
  totalOvertimeHours: 0,
  monthlyWorkDays: 20,
  monthlyWorkHours: 160,
  standardDailyHours: 8,
  localCurrency: 'EUR',
  reportingCurrency: 'EUR'
});
assert.strictEqual(accrual.officialNormalLocal, 500);
console.log('OK payroll-proportional', accrual.officialNormalLocal);

const accrualFx = v3.computePayrollAccrual({
  officialLocal: 11770,
  unofficialLocal: null,
  unofficialReporting: null,
  totalNormalHours: 160,
  totalOvertimeHours: 0,
  monthlyWorkDays: 20,
  monthlyWorkHours: 160,
  standardDailyHours: 8,
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxRate: 11770
});
assert.strictEqual(accrualFx.totalReporting, 1);
console.log('OK payroll-divides-by-reporting-rate', accrualFx.totalReporting);

const att = require('../backend/services/hrAttendanceEngine');
const rules = {
  standardStart: '08:00',
  standardEnd: '18:00',
  breaks: [
    { start: '12:00', end: '13:00', kind: 'normal' },
    { start: '18:00', end: '18:30', kind: 'overtime' },
    { start: '00:30', end: '01:00', kind: 'overtime' }
  ],
  timeDeductionMinutes: 0,
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  sundayWorkable: false,
  sundayPaid: false
};
const day = (checkIn, checkOut, workDate = '2026-10-05') =>
  att.computeDailyHoursBreakdownByRules({ workDate, workStatus: 'worked', checkIn, checkOut, rules });
const hourPair = (result) => ({ totalHours: result.totalHours, overtimeHours: result.overtimeHours });
assert.strictEqual(att.computeStandardDailyMinutes(rules), 540);
assert.deepStrictEqual(hourPair(day('08:00', '18:00')), { totalHours: 9, overtimeHours: 0 });
assert.strictEqual(day('08:00', '18:00').totalClock, '9:00');
assert.strictEqual(day('08:00', '18:00').overtimeClock, '0:00');
assert.deepStrictEqual(hourPair(day('09:00', '18:00')), { totalHours: 8, overtimeHours: 0 });
assert.deepStrictEqual(hourPair(day('07:55', '18:00')), hourPair(day('08:00', '18:00')));
assert.deepStrictEqual(hourPair(day('07:55', '20:00')), hourPair(day('08:00', '20:00')));
assert.deepStrictEqual(hourPair(day('07:00', '07:30')), { totalHours: 0, overtimeHours: 0 });
assert.deepStrictEqual(hourPair(day('08:00', '20:00')), { totalHours: 9, overtimeHours: 1.5 });
assert.strictEqual(day('08:00', '20:00').overtimeClock, '1:30');
assert.deepStrictEqual(hourPair(day('19:00', '21:00')), { totalHours: 0, overtimeHours: 2 });
assert.deepStrictEqual(hourPair(day('08:00', '02:00')), { totalHours: 9, overtimeHours: 7 });
assert.deepStrictEqual(hourPair(day('08:00', '18:00', '2026-10-10')), { totalHours: 0, overtimeHours: 0 });
const sunday = day('08:00', '18:00', '2026-10-11');
assert.deepStrictEqual(hourPair(sunday), { totalHours: 0, overtimeHours: 9 });
assert.strictEqual(sunday.overtimeClock, '9:00');
assert.strictEqual(sunday.totalClock, '0:00');
assert.deepStrictEqual(hourPair(day('07:55', '18:00', '2026-10-11')), hourPair(sunday));
const sundayLeave = att.computeDailyHoursBreakdownByRules({
  workDate: '2026-10-11',
  workStatus: 'paid_leave',
  rules
});
assert.deepStrictEqual(hourPair(sundayLeave), { totalHours: 0, overtimeHours: 0 });
const annualMonday = att.leaveDayHours('annual', '2026-10-05', rules);
assert.strictEqual(annualMonday.totalMinutes, 540);
assert.strictEqual(annualMonday.workStatus, 'paid_leave');
assert.strictEqual(annualMonday.countsAsLeave, true);
const annualSunday = att.leaveDayHours('annual', '2026-10-11', rules);
assert.strictEqual(annualSunday.totalMinutes, 0);
assert.strictEqual(annualSunday.workStatus, 'leave_excluded');
assert.strictEqual(annualSunday.countsAsLeave, false);
const paidSunday = att.leaveDayHours('paid', '2026-10-11', rules);
assert.strictEqual(paidSunday.totalMinutes, 540);
assert.strictEqual(paidSunday.workStatus, 'paid_leave');
const unpaidDay = att.leaveDayHours('unpaid', '2026-10-05', rules);
assert.strictEqual(unpaidDay.totalMinutes, 0);
assert.strictEqual(unpaidDay.workStatus, 'unpaid_leave');
assert.strictEqual(att.formatSexagesimalHours(8.5), '8:30');
assert.strictEqual(att.formatSexagesimalHours(1.25), '1:15');
assert.strictEqual(att.formatSexagesimalHours(0), '0:00');
const liveDay = att.computeDailyHoursBreakdownByRules({
  workDate: '2026-10-02',
  workStatus: 'worked',
  checkIn: '08:00',
  checkOut: '18:00',
  rules: {
    standardStart: '08:00',
    standardEnd: '18:00',
    breaks: [
      { start: '10:00', end: '10:15', kind: 'normal' },
      { start: '12:30', end: '13:30', kind: 'normal' },
      { start: '15:00', end: '15:15', kind: 'normal' }
    ],
    timeDeductionMinutes: 0,
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
    sundayWorkable: false,
    sundayPaid: false
  }
});
assert.strictEqual(liveDay.totalHours, 8.5);
assert.strictEqual(liveDay.totalClock, '8:30');
assert.strictEqual(liveDay.overtimeClock, '0:00');
assert.strictEqual(att.computeStandardDailyMinutes({ ...rules, timeDeductionMinutes: 15 }), 525);
assert.throws(() => att.computeDailyHoursBreakdownByRules({ workDate: '2026-10-05', workStatus: 'worked', checkIn: '08:00', checkOut: '18:00' }));
console.log('OK attendance-rules-breaks-overtime-midnight');
const shiftRules = {
  standardStart: '08:00',
  standardEnd: '18:00',
  breaks: [
    { start: '10:00', end: '10:15', kind: 'normal' },
    { start: '12:30', end: '13:30', kind: 'normal' },
    { start: '15:00', end: '15:15', kind: 'normal' }
  ],
  timeDeductionMinutes: 30,
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  sundayWorkable: true,
  sundayPaid: false
};
const shift24 = (checkIn, checkOut) => att.computeShift24Minutes(checkIn, checkOut, shiftRules);
assert.strictEqual(att.computeStandardDailyMinutes(shiftRules), 480);
const fullShift = shift24('08:00', '08:00');
assert.strictEqual(fullShift.normalMinutes, 8 * 60);
assert.strictEqual(fullShift.baseOvertimeMinutes, 14 * 60);
assert.strictEqual(fullShift.extraOvertimeMinutes, 8 * 60);
assert.deepStrictEqual(att.formatShift24Clocks(fullShift), { totalClock: '8:00', overtimeClock: '14:00+8:00' });
const shift23 = shift24('08:00', '07:00');
assert.strictEqual(shift23.normalMinutes, 8 * 60);
assert.strictEqual(shift23.baseOvertimeMinutes, 13 * 60);
assert.strictEqual(shift23.extraOvertimeMinutes, 8 * 60);
assert.strictEqual(att.formatShift24Clocks(shift23).overtimeClock, '13:00+8:00');
const earlyShift = shift24('07:55', '07:55');
assert.strictEqual(earlyShift.normalMinutes, 8 * 60);
assert.strictEqual(earlyShift.baseOvertimeMinutes, 14 * 60 - 5);
assert.strictEqual(earlyShift.extraOvertimeMinutes, 8 * 60);
assert.strictEqual(att.formatShift24Clocks(earlyShift).overtimeClock, '13:55+8:00');
const shiftLate = shift24('09:00', '09:00');
assert.strictEqual(shiftLate.normalMinutes, 7 * 60);
assert.strictEqual(shiftLate.baseOvertimeMinutes, 14 * 60);
assert.strictEqual(shiftLate.extraOvertimeMinutes, 8 * 60);
assert.deepStrictEqual(att.formatShift24Clocks(shiftLate), { totalClock: '7:00', overtimeClock: '14:00+8:00' });
const start830 = { ...shiftRules, standardStart: '08:30' };
assert.strictEqual(att.computeStandardDailyMinutes(start830), 450);
const shift830 = att.computeShift24Minutes('08:30', '08:30', start830);
assert.strictEqual(shift830.normalMinutes, 450);
assert.strictEqual(shift830.baseOvertimeMinutes, (24 * 60) - (9 * 60 + 30));
const early830 = att.computeDailyHoursBreakdownByRules({
  workDate: '2026-10-05', workStatus: 'worked', checkIn: '08:00', checkOut: '18:00', rules: start830
});
const onTime830 = att.computeDailyHoursBreakdownByRules({
  workDate: '2026-10-05', workStatus: 'worked', checkIn: '08:30', checkOut: '18:00', rules: start830
});
assert.strictEqual(early830.totalHours, onTime830.totalHours);
assert.strictEqual(early830.totalClock, '7:30');
const shiftShort = shift24('08:00', '16:00');
assert.strictEqual(shiftShort.normalMinutes, 6 * 60);
assert.strictEqual(shiftShort.overtimeMinutes, 0);
assert.strictEqual(att.formatShift24Clocks(shiftShort).overtimeClock, '0:00');
assert.strictEqual(att.shift24CheckoutTooLate('08:00', '16:00'), true);
assert.strictEqual(att.shift24CheckoutTooLate('08:00', '08:00'), false);
assert.strictEqual(att.shift24CheckoutTooLate('08:00', '07:00'), false);
console.log('OK shift-24');
const monSat = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const monFri = ['mon', 'tue', 'wed', 'thu', 'fri'];
const allDays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
function dayAdjust(year, month, workingDays, monthlyWorkDays) {
  return v3.calendarDayAdjustment(year, month, { workingDays, monthlyWorkDays });
}
assert.strictEqual(v3.daysInCalendarMonth(2026, 2), 28);
assert.strictEqual(v3.scheduledWorkDaysInMonth(2026, 2, monSat), 24);
assert.strictEqual(dayAdjust(2026, 2, monSat, 26), 2);
assert.strictEqual(dayAdjust(2026, 2, monFri, 26), 6);
assert.strictEqual(dayAdjust(2026, 2, allDays, 26), 0);
assert.strictEqual(v3.daysInCalendarMonth(2025, 2), 28);
assert.strictEqual(v3.daysInCalendarMonth(2024, 2), 29);
assert.strictEqual(v3.calendarDayAdjustment('2024-02', { workingDays: monSat, monthlyWorkDays: 26 }), 1);
assert.strictEqual(v3.daysInCalendarMonth(2000, 2), 29);
assert.strictEqual(v3.daysInCalendarMonth(1900, 2), 28);
assert.strictEqual(v3.daysInCalendarMonth(2026, 3), 31);
assert.strictEqual(v3.scheduledWorkDaysInMonth(2026, 3, monSat), 26);
assert.strictEqual(dayAdjust(2026, 3, monSat, 26), 0);
assert.strictEqual(v3.daysInCalendarMonth(2026, 4), 30);
assert.strictEqual(dayAdjust(2026, 4, monSat, 26), 0);
assert.strictEqual(v3.daysInCalendarMonth(2026, 10), 31);
assert.strictEqual(v3.scheduledWorkDaysInMonth(2026, 10, monSat), 27);
assert.strictEqual(dayAdjust(2026, 10, monSat, 26), -1);
assert.strictEqual(dayAdjust(2026, 10, monFri, 26), 0);
assert.strictEqual(dayAdjust(2026, 10, monSat, 24), -3);
assert.strictEqual(v3.employmentCoversFullMonth('2026-02-01', '', '2026-02'), true);
assert.strictEqual(v3.employmentCoversFullMonth('2026-02-02', '', '2026-02'), false);
assert.strictEqual(v3.employmentCoversFullMonth('2026-01-01', '2026-03-01', '2026-02'), true);
assert.strictEqual(v3.employmentCoversFullMonth('2026-01-01', '2026-02-28', '2026-02'), false);
assert.strictEqual(v3.employmentCoversFullMonth('2024-01-01', '2024-03-01', '2024-02'), true);
assert.strictEqual(v3.employmentCoversFullMonth('2024-01-01', '2024-02-29', '2024-02'), false);
console.log('OK calendar-month-length');

function monthAccrual(extra) {
  return v3.computePayrollAccrual(Object.assign({
    wagePlan: 'official-local',
    officialLocal: 2600000,
    unofficialLocal: null,
    unofficialReporting: null,
    totalNormalHours: 212.5,
    totalOvertimeHours: 4,
    wageBaseDays: 25,
    actualWorkDays: 20,
    paidLeaveDays: 5,
    employmentCoversFullMonth: true,
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
    monthlyWorkDays: 26,
    monthlyWorkHours: 221,
    standardDailyHours: 8.5,
    localCurrency: 'UZS',
    reportingCurrency: 'UZS'
  }, extra));
}
const feb28 = monthAccrual({ monthKey: '2026-02' });
const feb29 = monthAccrual({ monthKey: '2024-02' });
const apr30 = monthAccrual({ monthKey: '2026-04' });
const oct31 = monthAccrual({
  monthKey: '2026-10',
  wageBaseDays: 27,
  actualWorkDays: 27,
  paidLeaveDays: 0,
  totalNormalHours: 229.5
});
const plain = monthAccrual({});
assert.strictEqual(feb28.calendarDayDelta, 2);
assert.strictEqual(feb28.appliedDayDelta, 2);
assert.strictEqual(feb28.calcDays, 27);
assert.strictEqual(feb28.dayAdjustmentReporting, 200000);
assert.strictEqual(feb28.normalReporting, v3.roundInternal6(feb28.recordedNormalReporting + 200000));
assert.strictEqual(feb28.officialNormalLocal, plain.officialNormalLocal);
assert.strictEqual(feb29.calendarDayDelta, 1);
assert.strictEqual(feb29.calcDays, 26);
assert.strictEqual(feb29.dayAdjustmentReporting, 100000);
assert.strictEqual(apr30.calendarDayDelta, 0);
assert.strictEqual(apr30.dayAdjustmentReporting, 0);
assert.strictEqual(apr30.calcDays, 25);
assert.strictEqual(apr30.normalReporting, apr30.recordedNormalReporting);
assert.strictEqual(oct31.calendarDayDelta, -1);
assert.strictEqual(oct31.calcDays, 26);
assert.strictEqual(oct31.dayAdjustmentReporting, -100000);
assert.strictEqual(feb28.overtimeReporting, plain.overtimeReporting);
assert.strictEqual(feb28.officialResultLocal, feb28.normalReporting);
assert.strictEqual(feb28.unofficialResultLocal, null);
assert.strictEqual(feb28.unofficialResultReporting, null);
assert.strictEqual(feb29.overtimeReporting, plain.overtimeReporting);
assert.strictEqual(apr30.overtimeReporting, plain.overtimeReporting);
assert.strictEqual(oct31.overtimeReporting, plain.overtimeReporting);
assert.strictEqual(plain.calendarDayDelta, null);
assert.strictEqual(plain.normalReporting, plain.recordedNormalReporting);
const again = monthAccrual({ monthKey: '2026-02' });
assert.deepStrictEqual(
  [again.recordedNormalReporting, again.dayAdjustmentReporting, again.normalReporting, again.overtimeReporting, again.totalReporting, again.calcDays],
  [feb28.recordedNormalReporting, feb28.dayAdjustmentReporting, feb28.normalReporting, feb28.overtimeReporting, feb28.totalReporting, feb28.calcDays]
);
const zeroWork = monthAccrual({
  monthKey: '2026-02',
  totalNormalHours: 0,
  totalOvertimeHours: 3,
  wageBaseDays: 0,
  actualWorkDays: 0,
  paidLeaveDays: 0
});
assert.strictEqual(zeroWork.adjustmentSkip, 'no_entitlement');
assert.strictEqual(zeroWork.dayAdjustmentReporting, 0);
assert.strictEqual(zeroWork.normalReporting, 0);
assert.strictEqual(zeroWork.calcDays, 0);
assert.ok(zeroWork.overtimeReporting > 0);
const paidLeave = monthAccrual({
  monthKey: '2024-02',
  totalNormalHours: 8.5,
  totalOvertimeHours: 0,
  wageBaseDays: 1,
  actualWorkDays: 0,
  paidLeaveDays: 1
});
assert.strictEqual(paidLeave.actualWorkDays, 0);
assert.strictEqual(paidLeave.appliedDayDelta, 1);
assert.strictEqual(paidLeave.calcDays, 2);
assert.strictEqual(paidLeave.dayAdjustmentReporting, 100000);
assert.strictEqual(paidLeave.overtimeReporting, 0);
const partial = monthAccrual({ monthKey: '2026-02', employmentCoversFullMonth: false });
assert.strictEqual(partial.adjustmentSkip, 'partial_employment');
assert.strictEqual(partial.appliedDayDelta, 0);
assert.strictEqual(partial.calcDays, 25);
assert.strictEqual(partial.normalReporting, partial.recordedNormalReporting);
assert.strictEqual(partial.overtimeReporting, feb28.overtimeReporting);
const hourlyWage = monthAccrual({ monthKey: '2026-02', wagePlan: 'hourly' });
assert.strictEqual(hourlyWage.adjustmentSkip, 'not_monthly');
assert.strictEqual(hourlyWage.dayAdjustmentReporting, 0);
assert.strictEqual(hourlyWage.normalReporting, hourlyWage.recordedNormalReporting);
const dailyWage = monthAccrual({ monthKey: '2026-02', wagePlan: 'daily' });
assert.strictEqual(dailyWage.adjustmentSkip, 'not_monthly');
const noSalary = v3.computePayrollAccrual({
  monthKey: '2026-02',
  officialLocal: null,
  totalNormalHours: 0,
  totalOvertimeHours: 0,
  wageBaseDays: 0,
  employmentCoversFullMonth: true,
  monthlyWorkDays: 26,
  monthlyWorkHours: 221,
  standardDailyHours: 8.5,
  localCurrency: 'UZS',
  reportingCurrency: 'UZS'
});
assert.strictEqual(noSalary.adjustmentSkip, 'no_entitlement');
assert.strictEqual(noSalary.dayAdjustmentReporting, 0);
const workedWithoutDaily = v3.computePayrollAccrual({
  monthKey: '2026-02',
  officialLocal: 2600000,
  totalNormalHours: 8.5,
  totalOvertimeHours: 1,
  wageBaseDays: 1,
  employmentCoversFullMonth: true,
  monthlyWorkDays: 0,
  monthlyWorkHours: 221,
  standardDailyHours: 8.5,
  localCurrency: 'UZS',
  reportingCurrency: 'UZS'
});
assert.strictEqual(workedWithoutDaily.adjustmentSkip, 'daily_unknown');
assert.strictEqual(workedWithoutDaily.dayAdjustmentReporting, 0);
assert.ok(workedWithoutDaily.recordedNormalReporting > 0);
assert.strictEqual(workedWithoutDaily.normalReporting, workedWithoutDaily.recordedNormalReporting);
const unknownDaily = monthAccrual({ monthKey: '2026-02', monthlyWorkDays: 0 });
assert.strictEqual(unknownDaily.adjustmentSkip, 'daily_unknown');
assert.strictEqual(unknownDaily.dayAdjustmentReporting, 0);
assert.strictEqual(unknownDaily.officialNormalLocal, plain.officialNormalLocal);
const clamped = v3.computePayrollAccrual({
  wagePlan: 'official-local',
  officialLocal: 26,
  totalNormalHours: 0.5,
  totalOvertimeHours: 2,
  wageBaseDays: 1,
  employmentCoversFullMonth: true,
  monthKey: '2026-10',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  monthlyWorkDays: 26,
  monthlyWorkHours: 26,
  standardDailyHours: 1,
  localCurrency: 'UZS',
  reportingCurrency: 'UZS'
});
assert.strictEqual(clamped.recordedNormalReporting, 0.5);
assert.strictEqual(clamped.normalReporting, 0);
assert.strictEqual(clamped.dayAdjustmentReporting, -0.5);
assert.strictEqual(clamped.totalReporting, clamped.overtimeReporting);
assert.strictEqual(clamped.officialResultLocal, 0);
const mixedMonth = v3.computePayrollAccrual({
  wagePlan: 'mixed',
  officialLocal: 2600000,
  unofficialReporting: 260,
  monthKey: '2026-02',
  totalNormalHours: 221,
  totalOvertimeHours: 0,
  wageBaseDays: 26,
  employmentCoversFullMonth: true,
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  monthlyWorkDays: 26,
  monthlyWorkHours: 221,
  standardDailyHours: 8.5,
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxRate: 11800
});
const mixedAdjust = v3.roundInternal6(Number(v3.toReporting6(200000, false, 11800)) + 20);
assert.strictEqual(mixedMonth.officialNormalLocal, 2600000);
assert.strictEqual(mixedMonth.dayAdjustmentReporting, mixedAdjust);
assert.strictEqual(mixedMonth.normalReporting, v3.roundInternal6(mixedMonth.recordedNormalReporting + mixedMonth.dayAdjustmentReporting));
assert.strictEqual(mixedMonth.overtimeReporting, 0);
assert.strictEqual(mixedMonth.officialResultLocal, 2800000);
assert.strictEqual(mixedMonth.unofficialResultReporting, 280);
assert.strictEqual(
  v3.roundInternal6(Number(v3.toReporting6(mixedMonth.officialResultLocal, false, 11800)) + mixedMonth.unofficialResultReporting),
  mixedMonth.normalReporting
);
function mixedRate(rate) {
  return v3.computePayrollAccrual({
    wagePlan: 'official-local-unofficial-reporting',
    officialLocal: 4000000,
    unofficialReporting: 1,
    fixedTotalReporting: 1200,
    totalNormalHours: 221,
    totalOvertimeHours: 0,
    wageBaseDays: 26,
    employmentCoversFullMonth: true,
    monthKey: '2026-04',
    monthlyWorkDays: 26,
    monthlyWorkHours: 221,
    standardDailyHours: 8.5,
    localCurrency: 'UZS',
    reportingCurrency: 'USD',
    fxRate: rate
  });
}
const rate11780 = mixedRate(11780);
const rate12000 = mixedRate(12000);
assert.strictEqual(rate11780.unofficialReportingBase, 860.441426);
assert.strictEqual(rate11780.normalReporting, 1200);
assert.strictEqual(rate11780.reportingPayable, 860.441426);
assert.strictEqual(rate12000.unofficialReportingBase, 866.666667);
assert.strictEqual(rate12000.normalReporting, 1200);
assert.strictEqual(rate12000.reportingPayable, 866.666667);
const bothLocal = v3.computePayrollAccrual({
  wagePlan: 'both-local',
  officialLocal: 8000000,
  unofficialLocal: 4000000,
  unofficialReporting: null,
  fixedTotalReporting: 999,
  totalNormalHours: 221,
  totalOvertimeHours: 0,
  wageBaseDays: 26,
  employmentCoversFullMonth: true,
  monthKey: '2026-04',
  monthlyWorkDays: 26,
  monthlyWorkHours: 221,
  standardDailyHours: 8.5,
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxRate: 12000
});
assert.strictEqual(bothLocal.normalReporting, 1000);
assert.strictEqual(bothLocal.reportingPayable, 0);
assert.strictEqual(bothLocal.officialNormalLocal, 8000000);
assert.strictEqual(bothLocal.unofficialNormalLocal, 4000000);
console.log('OK calendar-day-adjustment', feb28.normalReporting, feb28.overtimeReporting);

function near(actual, expected, label) {
  assert.ok(Math.abs(Number(actual) - Number(expected)) < 0.00001, `${label}: ${actual} != ${expected}`);
}
function absent(extra) {
  return v3.computePayrollAccrual({
    totalNormalHours: 204,
    totalOvertimeHours: 0,
    wageBaseDays: 24,
    employmentCoversFullMonth: true,
    monthKey: '2026-04',
    monthlyWorkDays: 26,
    monthlyWorkHours: 221,
    standardDailyHours: 8.5,
    localCurrency: 'UZS',
    reportingCurrency: 'USD',
    fxRate: 12000,
    ...extra
  });
}
const mixedAbsent = absent({
  wagePlan: 'official-local-unofficial-reporting', officialLocal: 4000000, unofficialReporting: 1, fixedTotalReporting: 1200
});
near(mixedAbsent.officialResultLocal, 4000000, 'mixed official full');
near(mixedAbsent.unofficialResultReporting, 774.358974, 'mixed unofficial reduced');
near(mixedAbsent.normalReporting, 1107.692308, 'mixed total unchanged');
near(mixedAbsent.reportingPayable, 774.358974, 'mixed payable');
const bothAbsent = absent({ wagePlan: 'both-local', officialLocal: 8000000, unofficialLocal: 4000000 });
near(bothAbsent.officialResultLocal, 8000000, 'both official full');
near(bothAbsent.unofficialResultLocal, 3076923.076923, 'both unofficial reduced');
near(bothAbsent.normalReporting, 923.076923, 'both total unchanged');
const otAbsent = absent({
  wagePlan: 'official-local-unofficial-reporting', officialLocal: 4000000, unofficialReporting: 1, fixedTotalReporting: 340,
  totalOvertimeHours: 10
});
const otPlain = absent({
  wagePlan: 'official-local-unofficial-reporting', officialLocal: 4000000, unofficialReporting: 1, fixedTotalReporting: 340,
  totalOvertimeHours: 10, employmentCoversFullMonth: false
});
near(otAbsent.unofficialResultReporting, 0, 'ot unofficial exhausted');
near(otAbsent.overtimeReporting, 0, 'ot exhausted');
assert.ok(otAbsent.absenceShift.fromOvertimeReporting > 0);
assert.ok(otAbsent.officialResultLocal < 4000000 && otAbsent.officialResultLocal > otPlain.officialResultLocal);
near(otAbsent.totalReporting, otPlain.totalReporting, 'ot total unchanged');
const officialOnlyAbsent = absent({ wagePlan: 'official-local', officialLocal: 4000000 });
near(officialOnlyAbsent.officialResultLocal, 3692307.692308, 'official-only reduced');
assert.strictEqual(officialOnlyAbsent.absenceShift, null);
console.log('OK absence-shift-to-unofficial', mixedAbsent.unofficialResultReporting, otAbsent.absenceShift.fromOvertimeReporting);

const blocked = att.employmentAllowsDate('2026-01-01', '2026-10-01', '2026-10-01');
assert.strictEqual(blocked.ok, false);
const kept = att.employmentAllowsDate('2026-01-01', '2026-10-01', '2026-09-30');
assert.strictEqual(kept.ok, true);
console.log('OK attendance-window-and-hours');

if (v2Error) {
  console.error('V2 require failed:', v2Error);
  process.exit(2);
}
if (failed) process.exit(1);
console.log('wage engine comparison finished');
