'use strict';

/** Hesap ve saklama 6 hane. Gösterim her para biriminde 2 hane: 5.000,00 TRY */
const STORAGE_DECIMALS = 6;
const DISPLAY_DECIMALS = 2;

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

function normalizeCurrencyCode(code) {
  if (code == null || code === '') return '';
  return String(code).trim().toUpperCase();
}

function assertCurrencyCode(code) {
  const normalized = normalizeCurrencyCode(code);
  if (!CURRENCY_CODE_RE.test(normalized)) {
    throw new Error(`Geçersiz para birimi kodu: ${code}`);
  }
  return normalized;
}

function getCurrencyDecimalDigits(currencyCode, currencyMeta = {}) {
  const code = normalizeCurrencyCode(currencyCode);
  if (currencyMeta[code] != null) {
    const digits = Number(currencyMeta[code].decimal_digits ?? currencyMeta[code].decimalDigits);
    if (Number.isInteger(digits) && digits >= 0) return digits;
  }
  if (typeof currencyMeta === 'number') return currencyMeta;
  return 2;
}

function roundMoney(amount) {
  const factor = 10 ** STORAGE_DECIMALS;
  const num = Number(amount);
  if (!Number.isFinite(num)) return NaN;
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

function formatNumber(amount, options = {}) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '—';
  const minimumFractionDigits = options.minimumFractionDigits ?? options.decimalDigits ?? DISPLAY_DECIMALS;
  const maximumFractionDigits = options.maximumFractionDigits ?? options.decimalDigits ?? DISPLAY_DECIMALS;
  return new Intl.NumberFormat('tr-TR', {
    minimumFractionDigits,
    maximumFractionDigits
  }).format(num);
}

function formatMoney(amount, currencyCode) {
  const code = assertCurrencyCode(currencyCode);
  const formatted = formatNumber(amount, { decimalDigits: DISPLAY_DECIMALS });
  if (formatted === '—') return formatted;
  return `${formatted} ${code}`;
}

function parseMoneyInput(input) {
  if (typeof input === 'number') {
    return Number.isFinite(input) ? input : NaN;
  }
  const raw = String(input ?? '').trim();
  if (!raw) return NaN;

  let normalized = raw.replace(/\s/g, '');
  const lastComma = normalized.lastIndexOf(',');
  const lastDot = normalized.lastIndexOf('.');

  if (lastComma > lastDot) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else {
    normalized = normalized.replace(/,/g, '');
  }

  normalized = normalized.replace(/[^\d.\-]/g, '');
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : NaN;
}

module.exports = {
  STORAGE_DECIMALS,
  DISPLAY_DECIMALS,
  normalizeCurrencyCode,
  assertCurrencyCode,
  getCurrencyDecimalDigits,
  roundMoney,
  formatNumber,
  formatMoney,
  parseMoneyInput
};
