'use strict';

const { roundInternal6 } = require('./hrWageEngine');

/**
 * Kur yönü: 1 rapor para birimi = fxLocalPerReporting yerel.
 * Rapor tutarı = yerel tutar / kur.
 * Üçüncü para biriminde 1 baz = pair.rate kotasyon. Çift kayda yazılır.
 * Bu fonksiyon güncel üst bar kurunu okumaz.
 */

class ProjectFxError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function money(value) {
  return roundInternal6(value);
}

function positiveRate(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1e12) / 1e12;
}

function code(value) {
  return String(value || '').trim().toUpperCase();
}

function lockAmounts({
  amount,
  currency,
  localCurrency,
  reportingCurrency,
  fxLocalPerReporting,
  pair = null
}) {
  const amt = money(amount);
  const cur = code(currency);
  const local = code(localCurrency);
  const reporting = code(reportingCurrency);
  if (amt == null || amt < 0) throw new ProjectFxError('AMOUNT_INVALID', 'Tutar geçersiz.');
  if (!/^[A-Z]{3}$/.test(cur) || !/^[A-Z]{3}$/.test(local) || !/^[A-Z]{3}$/.test(reporting)) {
    throw new ProjectFxError('CURRENCY_INVALID', 'Para birimi kodu geçersiz.');
  }

  const same = local === reporting;
  const rate = same ? 1 : positiveRate(fxLocalPerReporting);
  if (rate == null) throw new ProjectFxError('FX_REQUIRED', 'İmza veya tahsilat gününün kuru gerekli. 1 rapor para birimi = X yerel.');

  let amountLocal = null;
  let amountReporting = null;
  let storedPair = null;

  if (cur === local) {
    amountLocal = amt;
    amountReporting = same ? amt : money(amt / rate);
  } else if (cur === reporting) {
    amountReporting = amt;
    amountLocal = same ? amt : money(amt * rate);
  } else {
    const base = code(pair && pair.base);
    const quote = code(pair && pair.quote);
    const pairRate = positiveRate(pair && pair.rate);
    if (!base || !quote || pairRate == null) {
      throw new ProjectFxError('FX_PAIR_REQUIRED', 'Bu para birimi için dönüşüm çifti ve kuru yazılmalı.');
    }
    if (base !== cur) throw new ProjectFxError('FX_PAIR_BASE', 'Kur çiftinin baz para birimi, tutarın para birimi olmalı.');
    if (quote !== local && quote !== reporting) {
      throw new ProjectFxError('FX_PAIR_QUOTE', 'Kur çifti yerel ya da rapor para birimine bağlanmalı.');
    }
    storedPair = { base, quote, rate: pairRate };
    if (quote === local) {
      amountLocal = money(amt * pairRate);
      amountReporting = same ? amountLocal : money(amountLocal / rate);
    } else {
      amountReporting = money(amt * pairRate);
      amountLocal = same ? amountReporting : money(amountReporting * rate);
    }
  }

  if (amountLocal == null || amountReporting == null) {
    throw new ProjectFxError('FX_RESULT', 'Kilitli tutar üretilemedi.');
  }

  return {
    amount: amt,
    currency: cur,
    fxLocalPerReporting: rate,
    pair: storedPair,
    amountLocal,
    amountReporting
  };
}

function contractRateShare(lineAmount, lineLocked, closedAmount) {
  const base = Number(lineAmount);
  const locked = Number(lineLocked);
  const closed = Number(closedAmount);
  if (!Number.isFinite(base) || base < 0 || !Number.isFinite(locked) || !Number.isFinite(closed)) {
    throw new ProjectFxError('ALLOCATION_INVALID', 'Kapatılan tutar geçersiz.');
  }
  if (base === 0) {
    if (closed === 0) return money(0);
    throw new ProjectFxError('LINE_AMOUNT', 'Bedel kalemi sıfırken tahsilat kapatılamaz.');
  }
  return money(locked * (closed / base));
}

/**
 * Tam kapanışta kalanı sıfırlamak için son pay, oranın yuvarlama farkı yerine
 * kalemin kilitli tutarından önceki paylar düşülerek yazılır.
 */
function contractRateAllocation(lineAmount, lineLocked, previousClosed, previousAllocated, closedAmount) {
  const nextClosed = money(Number(previousClosed) + Number(closedAmount));
  const full = money(lineAmount);
  if (nextClosed != null && full != null && nextClosed === full) {
    return money(Number(lineLocked) - Number(previousAllocated || 0));
  }
  return contractRateShare(lineAmount, lineLocked, closedAmount);
}

function lineRemaining(lineAmount, lineLocal, lineReporting, closedAmount, allocatedLocal, allocatedReporting) {
  return {
    currency: money(Number(lineAmount) - Number(closedAmount)),
    local: money(Number(lineLocal) - Number(allocatedLocal)),
    reporting: money(Number(lineReporting) - Number(allocatedReporting))
  };
}

function sumMoney(values) {
  let sum = 0;
  for (const value of values) {
    const n = money(value);
    if (n == null) continue;
    sum += n;
  }
  return money(sum);
}

module.exports = {
  ProjectFxError,
  money,
  lockAmounts,
  contractRateShare,
  contractRateAllocation,
  lineRemaining,
  sumMoney
};
