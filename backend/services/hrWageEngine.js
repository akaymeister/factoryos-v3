'use strict';

/**
 * V2 kaynak: Fabrika-ERP-V2/backend/services/hrService.js
 * computeWageBreakdown (satır 154–322), _wage* yardımcıları (99–130),
 * parseFxRate (82–87), resolveMonthPayrollUsdUzsRate (375–381),
 * listEmployees içindeki divSafe ve rgu/grgu/gu/rsu/grsu/su (1148–1171).
 * Aritmetik değiştirilmedi. Bu dosya veritabanına yazmaz.
 */

const WAGE_CURRENCIES = new Set(['USD', 'UZS']);

function parseFxRate(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1000000) / 1000000;
}

function _wageNormCurrency(v, fallback) {
  const c = String(v == null ? '' : v).trim().toUpperCase();
  if (WAGE_CURRENCIES.has(c)) return c;
  const fb = String(fallback || 'UZS').trim().toUpperCase();
  return WAGE_CURRENCIES.has(fb) ? fb : 'UZS';
}

function _wageRound2(n) {
  if (n == null || n === '') return null;
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  return Math.round(x * 100) / 100;
}

function _wageParseAmount(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (n < 0) return null;
  return Math.round(n * 100) / 100;
}

function _wageParseFx(v) {
  return parseFxRate(v);
}

function _wageHasFxInput(v) {
  return v != null && String(v).trim() !== '';
}

function computeWageBreakdown(input) {
  const errors = [];
  const totalCurrency = _wageNormCurrency(input?.total_salary_currency);
  const totalAmount = _wageParseAmount(input?.total_salary_amount);
  let officialAmount = _wageParseAmount(input?.official_salary_amount);
  const offAmtRaw = input?.official_salary_amount;
  const officialBlank = offAmtRaw == null || String(offAmtRaw).trim() === '';
  if (officialAmount == null && officialBlank) {
    officialAmount = 0;
  }
  const positiveOfficial = officialAmount != null && officialAmount > 0;
  const rawOfficial = positiveOfficial ? input?.official_salary_currency : null;

  const explicitUzs =
    rawOfficial != null &&
    String(rawOfficial).trim() !== '' &&
    _wageNormCurrency(rawOfficial) === 'UZS';

  let officialCurrency;
  if (totalCurrency === 'USD') {
    if (!explicitUzs) {
      officialCurrency = 'USD';
    } else if (
      totalAmount != null &&
      officialAmount != null &&
      totalAmount < 2_000_000 &&
      officialAmount < 500_000
    ) {
      officialCurrency = 'USD';
    } else {
      officialCurrency = 'UZS';
    }
  } else {
    const eff =
      rawOfficial != null && String(rawOfficial).trim() !== ''
        ? rawOfficial
        : input?.total_salary_currency;
    officialCurrency = _wageNormCurrency(eff, totalCurrency);
  }

  const fxParsed = _wageParseFx(input?.official_salary_fx_rate);
  const fxProvided = _wageHasFxInput(input?.official_salary_fx_rate);

  if (totalAmount == null) {
    errors.push({ code: 'salary_amount_invalid', messageKey: 'api.hr.salary_amount_invalid' });
  }
  if (officialAmount == null) {
    errors.push({ code: 'official_salary_invalid', messageKey: 'api.hr.official_salary_invalid' });
  }

  const sameCurrency = totalCurrency === officialCurrency;
  const fxRequired = !sameCurrency;
  const fxApplicable = !sameCurrency;

  let fxUsed = null;
  if (sameCurrency) {
    fxUsed = 1;
  } else if (fxParsed != null) {
    fxUsed = fxParsed;
  } else if (!fxProvided) {
    errors.push({ code: 'salary_fx_required', messageKey: 'api.hr.salary_fx_required' });
  } else {
    errors.push({ code: 'salary_fx_invalid', messageKey: 'api.hr.salary_fx_invalid' });
  }

  if (errors.length || totalAmount == null || officialAmount == null || fxUsed == null) {
    return {
      isValid: false,
      errors,
      fx_required: fxRequired,
      fx_applicable: fxApplicable,
      fx_used: sameCurrency ? 1 : (fxParsed || null),
      total_salary_amount: totalAmount,
      total_salary_currency: totalCurrency,
      official_salary_amount: officialAmount,
      official_salary_currency: officialCurrency,
      official_salary_fx_rate: sameCurrency ? 1 : (fxParsed || null),
      unofficial_salary_amount: null,
      unofficial_salary_currency: totalCurrency,
      total_salary_uzs: null,
      total_salary_usd: null,
      official_salary_uzs: null,
      official_salary_usd: null,
      unofficial_salary_uzs: null,
      unofficial_salary_usd: null
    };
  }

  let unofficialAmount;
  if (sameCurrency) {
    unofficialAmount = totalAmount - officialAmount;
  } else if (totalCurrency === 'USD' && officialCurrency === 'UZS') {
    unofficialAmount = totalAmount - officialAmount / fxUsed;
  } else {
    unofficialAmount = totalAmount - officialAmount * fxUsed;
  }
  unofficialAmount = _wageRound2(unofficialAmount);

  if (unofficialAmount != null && unofficialAmount < 0) {
    errors.push({ code: 'salary_unofficial_negative', messageKey: 'api.hr.salary_unofficial_negative' });
  }

  let totalUzs = null;
  let totalUsd = null;
  let officialUzs = null;
  let officialUsd = null;
  let unofficialUzs = null;
  let unofficialUsd = null;

  if (sameCurrency) {
    if (totalCurrency === 'UZS') {
      totalUzs = _wageRound2(totalAmount);
      officialUzs = _wageRound2(officialAmount);
      unofficialUzs = _wageRound2(unofficialAmount);
    } else {
      totalUsd = _wageRound2(totalAmount);
      officialUsd = _wageRound2(officialAmount);
      unofficialUsd = _wageRound2(unofficialAmount);
    }
  } else {
    if (totalCurrency === 'USD') {
      totalUsd = _wageRound2(totalAmount);
      totalUzs = _wageRound2(totalAmount * fxUsed);
      unofficialUsd = _wageRound2(unofficialAmount);
      unofficialUzs = _wageRound2(unofficialAmount * fxUsed);
    } else {
      totalUzs = _wageRound2(totalAmount);
      totalUsd = _wageRound2(totalAmount / fxUsed);
      unofficialUzs = _wageRound2(unofficialAmount);
      unofficialUsd = _wageRound2(unofficialAmount / fxUsed);
    }
    if (officialCurrency === 'USD') {
      officialUsd = _wageRound2(officialAmount);
      officialUzs = _wageRound2(officialAmount * fxUsed);
    } else {
      officialUzs = _wageRound2(officialAmount);
      officialUsd = _wageRound2(officialAmount / fxUsed);
    }
  }

  return {
    isValid: errors.length === 0,
    errors,
    fx_required: fxRequired,
    fx_applicable: fxApplicable,
    fx_used: fxUsed,
    total_salary_amount: _wageRound2(totalAmount),
    total_salary_currency: totalCurrency,
    official_salary_amount: _wageRound2(officialAmount),
    official_salary_currency: officialCurrency,
    official_salary_fx_rate: fxUsed,
    unofficial_salary_amount: unofficialAmount,
    unofficial_salary_currency: totalCurrency,
    total_salary_uzs: totalUzs,
    total_salary_usd: totalUsd,
    official_salary_uzs: officialUzs,
    official_salary_usd: officialUsd,
    unofficial_salary_uzs: unofficialUzs,
    unofficial_salary_usd: unofficialUsd
  };
}

function resolveMonthPayrollUsdUzsRate(lockRow, settingMap) {
  const frozen = lockRow && parseFxRate(lockRow.payroll_usd_uzs_rate);
  if (frozen != null) return { rate: frozen, source: 'month_locked' };
  const fromSet = settingMap && parseFxRate(settingMap.payroll_usd_uzs_rate);
  if (fromSet != null) return { rate: fromSet, source: 'settings' };
  return { rate: null, source: 'employee' };
}

function divSafe(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || y <= 0) return null;
  return Math.round((x / y) * 100) / 100;
}

function computeDailyWageColumns(breakdown, monthlyWorkDays, standardDailyHours) {
  const officialUzsForRow = breakdown && breakdown.official_salary_uzs;
  const unofficialUzsForRow = breakdown && breakdown.unofficial_salary_uzs;
  const unofficialUsdForRow = breakdown && breakdown.unofficial_salary_usd;
  const rgu = officialUzsForRow != null ? divSafe(officialUzsForRow, monthlyWorkDays) : null;
  const grgu = unofficialUzsForRow != null ? divSafe(unofficialUzsForRow, monthlyWorkDays) : null;
  const gu = unofficialUsdForRow != null ? divSafe(unofficialUsdForRow, monthlyWorkDays) : null;
  const rsu = rgu != null ? divSafe(rgu, standardDailyHours) : null;
  const grsu = grgu != null ? divSafe(grgu, standardDailyHours) : null;
  const su = gu != null ? divSafe(gu, standardDailyHours) : null;
  return { rgu, grgu, gu, rsu, grsu, su };
}

/**
 * İK belgesindeki dört maaş planını V2 girdisine çevirir.
 * Bölme ve yuvarlama computeWageBreakdown içindedir.
 * Karma planda toplam USD = gayriresmî USD + resmî UZS / kur olur; bu toplam
 * motora girmeden önce 2 haneye yuvarlanır çünkü motor tutarı girişte 2 haneye çeker.
 * Kur bu fonksiyonun parametresidir. HTTP katmanı istemciden kur almaz.
 */
function wageInputFromSalaryPlan({ wagePlan, officialLocal, unofficialLocal, unofficialReporting, fxRate }) {
  if (wagePlan === 'official-local') {
    const official = _wageParseAmount(officialLocal);
    return {
      total_salary_amount: official,
      total_salary_currency: 'UZS',
      official_salary_amount: official,
      official_salary_currency: 'UZS',
      official_salary_fx_rate: 1
    };
  }
  if (wagePlan === 'both-local') {
    const official = _wageParseAmount(officialLocal);
    const extra = _wageParseAmount(unofficialLocal);
    if (official == null || extra == null) {
      return { error: 'salary_amount_invalid' };
    }
    return {
      total_salary_amount: _wageRound2(official + extra),
      total_salary_currency: 'UZS',
      official_salary_amount: official,
      official_salary_currency: 'UZS',
      official_salary_fx_rate: 1
    };
  }
  if (wagePlan === 'unofficial-reporting') {
    return {
      total_salary_amount: unofficialReporting,
      total_salary_currency: 'USD',
      official_salary_amount: 0,
      official_salary_currency: 'USD',
      official_salary_fx_rate: 1
    };
  }
  if (wagePlan === 'official-local-unofficial-reporting') {
    const fx = _wageParseFx(fxRate);
    const official = _wageParseAmount(officialLocal);
    const unrep = _wageParseAmount(unofficialReporting);
    if (fx == null) return { error: 'salary_fx_required' };
    if (official == null || unrep == null) return { error: 'salary_amount_invalid' };
    return {
      total_salary_amount: _wageRound2(unrep + official / fx),
      total_salary_currency: 'USD',
      official_salary_amount: official,
      official_salary_currency: 'UZS',
      official_salary_fx_rate: fx
    };
  }
  return { error: 'salary_plan_unknown' };
}

const SALARY_PLANS = new Set([
  'official-local',
  'both-local',
  'official-local-unofficial-reporting',
  'unofficial-reporting'
]);

function roundSystemFx(n) {
  const x = Number(n);
  if (!Number.isFinite(x) || x <= 0) return null;
  return Math.round(x * 1e12) / 1e12;
}

function moneyToReporting(amount, rate, same) {
  const a = Number(amount);
  if (!Number.isFinite(a)) return null;
  if (same) return roundInternal6(a);
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return null;
  return roundInternal6(a / r);
}

/**
 * Dört maaş planı. Kur yönü: 1 rapor para = fxRate yerel para.
 * Örnek: yerel UZS ve rapor USD ise 1 USD = 11770 UZS.
 * Kodlar admindeki yerel ve rapor para biriminden gelir.
 * Aynı para biriminde bölme yapılmaz.
 * Hesap 6 hane tutulur. Ekranda 2 hane gösterilir.
 */
function parseWageAmount(value, { blankIsZero = false } = {}) {
  if (value == null || String(value).trim() === '') return blankIsZero ? 0 : null;
  let text = String(value).trim().replace(/\s/g, '');
  if (text.includes(',')) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return null;
  return roundInternal6(n);
}

/**
 * Toplam yazılır. Resmi tutar varsa düşülür. Gayri resmi sonuçtur.
 * Para birimi kombinasyondan ve admin kodlarından gelir. Tutarın büyüklüğünden tahmin edilmez.
 * Saklama 6 hane. Kur yönü: 1 rapor para = fxRate yerel para.
 */
function computeSalaryPlan(input) {
  const errors = [];
  const plan = String(input?.wagePlan || '');
  const local = String(input?.localCurrency || '').trim().toUpperCase();
  const reporting = String(input?.reportingCurrency || '').trim().toUpperCase();
  if (!SALARY_PLANS.has(plan)) errors.push({ code: 'salary_plan_unknown' });
  if (!local || !reporting) errors.push({ code: 'currency_missing' });
  const same = Boolean(local && reporting && local === reporting);
  const rate = same ? 1 : roundSystemFx(input?.fxRate);
  if (!same && rate == null) errors.push({ code: 'salary_fx_required' });

  const totalIsLocal = plan === 'official-local' || plan === 'both-local';
  const totalCurrency = totalIsLocal ? local : reporting;
  let totalAmount = parseWageAmount(input?.totalAmount);
  if (totalAmount == null && plan === 'official-local') totalAmount = parseWageAmount(input?.officialLocal);
  if (totalAmount == null) errors.push({ code: 'salary_amount_invalid' });

  const asksOfficial = plan === 'both-local' || plan === 'official-local-unofficial-reporting';
  const officialAmount = asksOfficial
    ? parseWageAmount(input?.officialAmount != null ? input.officialAmount : input?.officialLocal, { blankIsZero: true })
    : 0;
  if (asksOfficial && officialAmount == null) errors.push({ code: 'official_salary_invalid' });

  if (errors.length) {
    return { isValid: false, errors, localCurrency: local, reportingCurrency: reporting, fxRate: rate, steps: [] };
  }

  let officialLocal = 0;
  let unofficialLocal = 0;
  let unofficialReporting = 0;
  let officialReporting = 0;
  let unofficialResult = 0;
  let unofficialCurrency = totalCurrency;

  if (plan === 'official-local') {
    officialLocal = totalAmount;
    officialReporting = moneyToReporting(totalAmount, rate, same);
    unofficialResult = 0;
    unofficialCurrency = local;
  } else if (plan === 'both-local') {
    officialLocal = officialAmount;
    unofficialLocal = roundInternal6(totalAmount - officialAmount);
    unofficialResult = unofficialLocal;
    unofficialCurrency = local;
    if (unofficialLocal < 0) errors.push({ code: 'salary_unofficial_negative' });
    else officialReporting = moneyToReporting(officialLocal, rate, same);
  } else if (plan === 'unofficial-reporting') {
    unofficialReporting = totalAmount;
    unofficialResult = totalAmount;
    unofficialCurrency = reporting;
    officialReporting = 0;
  } else {
    officialLocal = officialAmount;
    officialReporting = moneyToReporting(officialAmount, rate, same);
    unofficialReporting = roundInternal6(totalAmount - officialReporting);
    unofficialResult = unofficialReporting;
    unofficialCurrency = reporting;
    if (unofficialReporting < 0) errors.push({ code: 'salary_unofficial_negative' });
  }

  if (errors.length) {
    return { isValid: false, errors, localCurrency: local, reportingCurrency: reporting, fxRate: rate, steps: [] };
  }

  const unofficialLocalReporting = moneyToReporting(unofficialLocal, rate, same);
  const totalReporting = totalIsLocal
    ? moneyToReporting(totalAmount, rate, same)
    : roundInternal6(totalAmount);
  const totalLocal = totalIsLocal ? roundInternal6(totalAmount) : roundInternal6(officialLocal + unofficialLocal);
  const steps = [
    { key: 'total', amount: totalAmount, currency: totalCurrency }
  ];
  if (plan !== 'unofficial-reporting') {
    steps.push({
      key: 'official',
      amount: plan === 'official-local' ? totalAmount : officialAmount,
      currency: local
    });
  } else {
    steps.push({ key: 'official', amount: 0, currency: reporting });
  }
  if (plan === 'official-local-unofficial-reporting' && !same) {
    steps.push({
      key: 'official_reporting',
      amount: officialReporting,
      currency: reporting,
      localAmount: officialAmount,
      localCurrency: local,
      rate
    });
  }
  steps.push({ key: 'unofficial', amount: unofficialResult, currency: unofficialCurrency });

  return {
    isValid: true,
    errors: [],
    wagePlan: plan,
    localCurrency: local,
    reportingCurrency: reporting,
    sameCurrency: same,
    fxRate: same ? 1 : rate,
    fxDirection: 'reporting_to_local',
    totalAmount,
    totalCurrency,
    officialAmount: plan === 'official-local' ? totalAmount : (officialAmount || 0),
    officialLocal,
    unofficialLocal,
    unofficialReporting,
    officialReporting,
    unofficialLocalReporting,
    totalLocal: same ? totalReporting : totalLocal,
    totalReporting,
    steps
  };
}

function componentDaily(amount, monthlyWorkDays, standardDailyHours) {
  if (amount == null) return { daily: null, hourly: null };
  const daily = divSafe(amount, monthlyWorkDays);
  const hourly = daily != null ? divSafe(daily, standardDailyHours) : null;
  return { daily, hourly };
}

const MONEY_INTERNAL_PREC = 1e6;

function roundInternal6(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  return Math.round(x * MONEY_INTERNAL_PREC) / MONEY_INTERNAL_PREC;
}

function divSafe6(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || y <= 0) return null;
  return roundInternal6(x / y);
}

function mulSafe6(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return Math.max(0, roundInternal6(x * y));
}

function monthlyNormalPayProportional(baseAmount, totalNormalHours, monthlyWorkHours) {
  const amt = Number(baseAmount);
  const nh = Number(totalNormalHours);
  const mw = Number(monthlyWorkHours);
  if (!Number.isFinite(mw) || mw <= 0) return null;
  if (!Number.isFinite(amt) || !Number.isFinite(nh)) return null;
  return roundInternal6((amt * nh) / mw);
}

function calendarMonthParts(monthKey) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { year, month };
}

/** Seçilen yıl-ayın gerçek uzunluğu. Artık yıl Gregoryen takvime göredir; Şubat sabitlenmez. */
function daysInCalendarMonth(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return null;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const ADJUST_DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function scheduledWorkDaysInMonth(year, month, workingDays) {
  const length = daysInCalendarMonth(year, month);
  const allowed = new Set(Array.isArray(workingDays) ? workingDays : []);
  if (length == null || !allowed.size) return null;
  let count = 0;
  const mm = String(month).padStart(2, '0');
  for (let day = 1; day <= length; day += 1) {
    const date = new Date(`${year}-${mm}-${String(day).padStart(2, '0')}T00:00:00`);
    if (!Number.isFinite(date.getTime())) return null;
    if (allowed.has(ADJUST_DAY_KEYS[date.getDay()])) count += 1;
  }
  return count;
}

/**
 * İş günü, İK ayarlarındaki çalışma günlerinden sayılır. Hedef, ayarlardaki aylık iş günüdür.
 * Şubat bu hedefin altındaysa hedefe çıkar. 31 günlü ay hedefin üstündeyse hedefe iner.
 */
function calendarDayAdjustment(yearOrMonthKey, month, options) {
  let year = yearOrMonthKey;
  let monthNo = month;
  let settings = options;
  if (month != null && typeof month === 'object') {
    const parts = calendarMonthParts(yearOrMonthKey);
    if (!parts) return null;
    year = parts.year;
    monthNo = parts.month;
    settings = month;
  } else if (typeof yearOrMonthKey === 'string' && month == null) {
    const parts = calendarMonthParts(yearOrMonthKey);
    if (!parts) return null;
    year = parts.year;
    monthNo = parts.month;
    settings = options || {};
  }
  const calendarDays = daysInCalendarMonth(year, monthNo);
  const target = Number(settings && settings.monthlyWorkDays);
  const scheduled = scheduledWorkDaysInMonth(year, monthNo, settings && settings.workingDays);
  if (calendarDays == null || scheduled == null || !Number.isFinite(target) || target <= 0) return null;
  if (monthNo === 2 && scheduled < target) return target - scheduled;
  if (calendarDays === 31 && scheduled > target) return target - scheduled;
  return 0;
}

/**
 * Tam ay: işe giriş ayın ilk gününden sonra değil, çıkış ayın son gününden sonra.
 * Çıkış günü puantaja kapalıdır (gün >= çıkış). Ay içi giriş/çıkışta tam düzeltme yok.
 */
function employmentCoversFullMonth(hireDate, terminationDate, monthKey) {
  const parts = calendarMonthParts(monthKey);
  if (!parts) return false;
  const last = daysInCalendarMonth(parts.year, parts.month);
  if (last == null) return false;
  const start = `${parts.year}-${String(parts.month).padStart(2, '0')}-01`;
  const end = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  const hire = hireDate ? String(hireDate).slice(0, 10) : '';
  const exit = terminationDate ? String(terminationDate).slice(0, 10) : '';
  if (hire && hire > start) return false;
  if (exit && exit <= end) return false;
  return true;
}

function isMonthlyPayBasis(input) {
  const plan = String(input.wagePlan || '').toLowerCase();
  return plan !== 'hourly' && plan !== 'daily';
}

function calendarMoneyAdjustment(input, delta, same, rate) {
  const pieces = [
    [input.officialLocal, false],
    [input.unofficialLocal, false],
    [input.unofficialReporting, true]
  ];
  let sum = 0;
  let any = false;
  for (const [amount, alreadyReporting] of pieces) {
    if (amount == null) continue;
    any = true;
    const daily = divSafe6(amount, input.monthlyWorkDays);
    if (daily == null) return null;
    const money = roundInternal6(daily * delta);
    if (money == null) return null;
    const reporting = alreadyReporting ? money : toReporting6(money, same, rate);
    if (reporting == null) return null;
    sum += Number(reporting);
  }
  if (!any) return null;
  return roundInternal6(sum);
}

function toReporting6(amount, same, rate) {
  if (amount == null) return null;
  if (same) return roundInternal6(amount);
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return null;
  return roundInternal6(Number(amount) / r);
}

/**
 * V2 listMonthlyAttendance satır 2499–2545.
 * Normal ücret: maaş × (normal saat / monthly_work_hours), 6 hane.
 * Fazla mesai: saatlik (6 hane) × fazla mesai saati.
 * Yerel tutarlar 1 rapor = fxRate yerel kuruyla rapora bölünür. Kur yoksa hesap yazılmaz.
 */
function computePayrollAccrual(input) {
  const local = String(input.localCurrency || '').toUpperCase();
  const reporting = String(input.reportingCurrency || '').toUpperCase();
  const same = local === reporting;
  const rate = same ? 1 : roundSystemFx(input.fxRate);
  if (!same && rate == null) return { error: 'salary_fx_required' };
  const days = Number(input.monthlyWorkDays);
  const hours = Number(input.monthlyWorkHours);
  const standard = Number(input.standardDailyHours);
  const canProp = Number.isFinite(hours) && hours > 0;
  const normalHours = Number(input.totalNormalHours || 0);
  const overtimePaid = input.overtimePaid !== false;
  const recordedOtHours = Number(input.totalOvertimeHours || 0);
  const otHours = overtimePaid ? recordedOtHours : 0;
  const pay = { ...input };
  if (
    String(pay.wagePlan || '') === 'official-local-unofficial-reporting'
    && pay.fixedTotalReporting != null
    && pay.officialLocal != null
  ) {
    const officialFull = moneyToReporting(pay.officialLocal, rate, same);
    if (officialFull == null) return { error: 'salary_fx_required' };
    const gap = roundInternal6(Number(pay.fixedTotalReporting) - officialFull);
    pay.unofficialReporting = gap == null || gap < 0 ? 0 : gap;
  }

  const officialNormalLocal = !canProp || pay.officialLocal == null
    ? null
    : monthlyNormalPayProportional(pay.officialLocal, normalHours, hours);
  const unofficialNormalLocal = !canProp || pay.unofficialLocal == null
    ? null
    : monthlyNormalPayProportional(pay.unofficialLocal, normalHours, hours);
  const unofficialNormalReporting = !canProp || pay.unofficialReporting == null
    ? null
    : monthlyNormalPayProportional(pay.unofficialReporting, normalHours, hours);

  const officialDaily = pay.officialLocal != null && days > 0 ? divSafe6(pay.officialLocal, days) : null;
  const unofficialDailyLocal = pay.unofficialLocal != null && days > 0 ? divSafe6(pay.unofficialLocal, days) : null;
  const unofficialDailyReporting = pay.unofficialReporting != null && days > 0 ? divSafe6(pay.unofficialReporting, days) : null;
  const officialHourly = officialDaily != null && standard > 0 ? divSafe6(officialDaily, standard) : null;
  const unofficialHourlyLocal = unofficialDailyLocal != null && standard > 0 ? divSafe6(unofficialDailyLocal, standard) : null;
  const unofficialHourlyReporting = unofficialDailyReporting != null && standard > 0 ? divSafe6(unofficialDailyReporting, standard) : null;

  const otLocalRate = (officialHourly || 0) + (unofficialHourlyLocal || 0);
  const overtimeLocal = otHours > 0 && otLocalRate > 0 ? mulSafe6(otHours, otLocalRate) : null;
  const overtimeUnofficialReporting = unofficialHourlyReporting == null ? null : mulSafe6(otHours, unofficialHourlyReporting);

  const normalParts = [
    toReporting6(officialNormalLocal, same, rate),
    toReporting6(unofficialNormalLocal, same, rate),
    unofficialNormalReporting
  ].filter((n) => n != null);
  const overtimeReporting = roundInternal6(
    Number(toReporting6(overtimeLocal, same, rate) || 0) + Number(overtimeUnofficialReporting || 0)
  );
  const recordedNormalReporting = normalParts.length
    ? roundInternal6(normalParts.reduce((sum, n) => sum + Number(n), 0))
    : 0;
  const parts = [...normalParts, overtimeReporting].filter((n) => n != null);
  const recordedTotal = parts.length ? roundInternal6(parts.reduce((sum, n) => sum + Number(n), 0)) : null;
  const recordedNormal = recordedTotal == null ? null : recordedNormalReporting;
  const overtimeOut = recordedTotal == null ? null : overtimeReporting;

  const month = calendarMonthParts(input.monthKey);
  const calendarDays = month ? daysInCalendarMonth(month.year, month.month) : null;
  const calendarDayDelta = month
    ? calendarDayAdjustment(month.year, month.month, {
      workingDays: input.workingDays,
      monthlyWorkDays: days
    })
    : null;
  const wageBaseDays = input.wageBaseDays == null || input.wageBaseDays === ''
    ? null
    : Number(input.wageBaseDays);
  const hasEntitlement = wageBaseDays == null ? normalHours > 0 : wageBaseDays > 0;
  const dailyKnown = Number.isFinite(days) && days > 0 && (
    pay.officialLocal != null || pay.unofficialLocal != null || pay.unofficialReporting != null
  );

  let appliedDayDelta = 0;
  let adjustmentSkip = null;
  let dayAdjustmentReporting = recordedNormal == null ? null : 0;
  let resultNormal = recordedNormal;

  if (month && recordedNormal != null) {
    if (!isMonthlyPayBasis(input)) adjustmentSkip = 'not_monthly';
    else if (!hasEntitlement) adjustmentSkip = 'no_entitlement';
    else if (input.employmentCoversFullMonth !== true) adjustmentSkip = 'partial_employment';
    else if (!dailyKnown) adjustmentSkip = 'daily_unknown';
    else if (calendarDayDelta) appliedDayDelta = calendarDayDelta;

    if (appliedDayDelta !== 0) {
      const raw = calendarMoneyAdjustment(pay, appliedDayDelta, same, rate);
      if (raw == null) {
        appliedDayDelta = 0;
        adjustmentSkip = 'daily_unknown';
        dayAdjustmentReporting = 0;
      } else {
        const combined = roundInternal6(recordedNormal + raw);
        if (combined == null) {
          appliedDayDelta = 0;
          adjustmentSkip = 'daily_unknown';
        } else if (combined < 0) {
          resultNormal = 0;
          dayAdjustmentReporting = roundInternal6(0 - recordedNormal);
        } else {
          resultNormal = combined;
          dayAdjustmentReporting = raw;
        }
      }
    }
  }

  const totalReporting = resultNormal == null && overtimeOut == null
    ? null
    : roundInternal6(Number(resultNormal || 0) + Number(overtimeOut || 0));
  const clampedToZero = resultNormal === 0 && recordedNormal != null && Number(recordedNormal) > 0 && appliedDayDelta !== 0;
  const componentResult = (base, daily) => {
    if (base == null) return null;
    if (clampedToZero) return 0;
    if (!appliedDayDelta || daily == null) return roundInternal6(base);
    const bump = roundInternal6(Number(daily) * appliedDayDelta);
    if (bump == null) return roundInternal6(base);
    return roundInternal6(Number(base) + Number(bump));
  };
  const officialResultLocal = componentResult(officialNormalLocal, officialDaily);
  const unofficialResultLocal = componentResult(unofficialNormalLocal, unofficialDailyLocal);
  const unofficialResultReporting = componentResult(unofficialNormalReporting, unofficialDailyReporting);
  const calcDays = wageBaseDays == null || !Number.isFinite(wageBaseDays)
    ? null
    : Math.max(0, wageBaseDays + appliedDayDelta);

  const shift = shiftOfficialShortfall({
    officialFull: pay.officialLocal,
    officialResultLocal,
    unofficialResultLocal,
    unofficialResultReporting,
    overtimeReporting: overtimeOut,
    overtimeUnofficialReporting,
    hasUnofficial: Number(pay.unofficialLocal || 0) > 0 || Number(pay.unofficialReporting || 0) > 0,
    eligible: input.employmentCoversFullMonth === true && isMonthlyPayBasis(input),
    same,
    rate
  });
  const normalFinal = resultNormal == null ? null : roundInternal6(resultNormal + shift.fromOvertimeReporting);
  const basePayable = roundInternal6(
    Number(unofficialNormalReporting || 0)
    + Number(overtimeUnofficialReporting || 0)
    + Number(appliedDayDelta && unofficialDailyReporting != null ? roundInternal6(unofficialDailyReporting * appliedDayDelta) || 0 : 0)
  );

  return {
    officialNormalLocal,
    unofficialNormalLocal,
    unofficialNormalReporting,
    officialResultLocal: shift.officialResultLocal,
    unofficialResultLocal: shift.unofficialResultLocal,
    unofficialResultReporting: shift.unofficialResultReporting,
    recordedNormalReporting: recordedNormal,
    dayAdjustmentReporting,
    normalReporting: normalFinal,
    overtimeReporting: shift.overtimeReporting,
    absenceShift: shift.detail,
    totalReporting,
    calendarDays,
    calendarDayDelta,
    appliedDayDelta,
    adjustmentSkip,
    wageBaseDays: Number.isFinite(wageBaseDays) ? wageBaseDays : null,
    actualWorkDays: input.actualWorkDays == null ? null : Number(input.actualWorkDays),
    paidLeaveDays: input.paidLeaveDays == null ? null : Number(input.paidLeaveDays),
    calcDays,
    overtimePaid,
    unpaidOvertimeHours: overtimePaid ? 0 : recordedOtHours,
    fxRate: same ? 1 : rate,
    unofficialReportingBase: pay.unofficialReporting == null ? null : Number(pay.unofficialReporting),
    reportingPayable: roundInternal6(Math.max(0, basePayable - shift.payableReductionReporting))
  };
}

/**
 * Yerel resmi maaşla birlikte gayri resmi kalemi olan personelde resmi maaş tam ödenir.
 * Gelinmeyen gün / ücretsiz izin nedeniyle resmiden düşülecek tutar önce gayri resmi alacaktan,
 * yetmezse fazla mesaiden düşülür; ikisi de yetmezse kalan resmiden düşer. Toplam değişmez.
 * Yalnız resmi maaş alan personelde düşüm resmiden yapılır (shift uygulanmaz).
 */
function shiftOfficialShortfall(p) {
  const result = {
    officialResultLocal: p.officialResultLocal,
    unofficialResultLocal: p.unofficialResultLocal,
    unofficialResultReporting: p.unofficialResultReporting,
    overtimeReporting: p.overtimeReporting,
    fromOvertimeReporting: 0,
    payableReductionReporting: 0,
    detail: null
  };
  if (!p.hasUnofficial || !p.eligible || p.officialFull == null || p.officialResultLocal == null) return result;
  const shortfallLocal = roundInternal6(Number(p.officialFull) - Number(p.officialResultLocal));
  if (!(shortfallLocal > 0)) return result;

  let remainingLocal = shortfallLocal;
  let fromUnofficialLocal = 0;
  if (p.unofficialResultLocal != null && p.unofficialResultLocal > 0) {
    fromUnofficialLocal = roundInternal6(Math.min(Number(p.unofficialResultLocal), remainingLocal));
    result.unofficialResultLocal = roundInternal6(Number(p.unofficialResultLocal) - fromUnofficialLocal);
    remainingLocal = roundInternal6(remainingLocal - fromUnofficialLocal);
  }
  let remainingReporting = remainingLocal > 0 ? Number(toReporting6(remainingLocal, p.same, p.rate) || 0) : 0;

  let fromUnofficialReporting = 0;
  if (remainingReporting > 0 && p.unofficialResultReporting != null && p.unofficialResultReporting > 0) {
    fromUnofficialReporting = roundInternal6(Math.min(Number(p.unofficialResultReporting), remainingReporting));
    result.unofficialResultReporting = roundInternal6(Number(p.unofficialResultReporting) - fromUnofficialReporting);
    remainingReporting = roundInternal6(remainingReporting - fromUnofficialReporting);
  }

  let fromOvertimeReporting = 0;
  if (remainingReporting > 0 && p.overtimeReporting != null && p.overtimeReporting > 0) {
    fromOvertimeReporting = roundInternal6(Math.min(Number(p.overtimeReporting), remainingReporting));
    result.overtimeReporting = roundInternal6(Number(p.overtimeReporting) - fromOvertimeReporting);
    remainingReporting = roundInternal6(remainingReporting - fromOvertimeReporting);
  }

  const leftLocal = remainingReporting > 0
    ? (p.same ? remainingReporting : roundInternal6(remainingReporting * Number(p.rate)))
    : 0;
  result.officialResultLocal = roundInternal6(Number(p.officialFull) - Math.min(leftLocal, shortfallLocal));
  result.fromOvertimeReporting = fromOvertimeReporting;
  result.payableReductionReporting = roundInternal6(
    fromUnofficialReporting + Math.min(fromOvertimeReporting, Number(p.overtimeUnofficialReporting || 0))
  );
  result.detail = {
    shortfallLocal,
    fromUnofficialLocal,
    fromUnofficialReporting,
    fromOvertimeReporting,
    leftOnOfficialLocal: roundInternal6(Math.min(leftLocal, shortfallLocal))
  };
  return result;
}

module.exports = {
  WAGE_CURRENCIES,
  SALARY_PLANS,
  computeWageBreakdown,
  resolveMonthPayrollUsdUzsRate,
  computeDailyWageColumns,
  wageInputFromSalaryPlan,
  computeSalaryPlan,
  parseWageAmount,
  componentDaily,
  computePayrollAccrual,
  daysInCalendarMonth,
  scheduledWorkDaysInMonth,
  calendarDayAdjustment,
  employmentCoversFullMonth,
  toReporting6,
  roundInternal6,
  monthlyNormalPayProportional,
  divSafe,
  divSafe6,
  parseFxRate,
  roundSystemFx
};
