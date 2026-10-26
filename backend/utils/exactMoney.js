'use strict';

/**
 * Finans defteri aritmetiği.
 * Saklama 6 ondalık basamaktır. Hesap BigInt ve 1.000.000 ölçeği ile yapılır.
 * JavaScript Number bu dosyada parasal toplama, çıkarma veya karşılaştırmada kullanılmaz.
 * Ekran biçimi bu değeri değiştirmez; gösterim ayrıca formatMoney ile yapılır.
 */

const SCALE_DIGITS = 6;
const SCALE = 1000000n;

class AmountError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = 400;
  }
}

function parseExact(value) {
  if (value == null || String(value).trim() === '') {
    throw new AmountError('AMOUNT_REQUIRED', 'Tutar zorunludur.');
  }

  let raw = String(value).trim().replace(/\s/g, '');
  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) raw = raw.replace(/\./g, '').replace(',', '.');
    else throw new AmountError('AMOUNT_INVALID', 'Tutar biçimi geçersiz.');
  } else if (lastComma >= 0) {
    raw = raw.replace(',', '.');
  }

  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    throw new AmountError('AMOUNT_INVALID', 'Tutar biçimi geçersiz.');
  }

  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [whole, frac = ''] = unsigned.split('.');
  if (frac.length > SCALE_DIGITS) {
    throw new AmountError('AMOUNT_SCALE', 'Tutar en fazla 6 ondalık basamak olabilir.');
  }
  if (whole.length > 18) {
    throw new AmountError('AMOUNT_OVERFLOW', 'Tutar izin verilen aralığın dışında.');
  }

  const minor = BigInt(whole) * SCALE + BigInt(frac.padEnd(SCALE_DIGITS, '0'));
  return negative ? -minor : minor;
}

function toDb(minor) {
  if (typeof minor !== 'bigint') {
    throw new AmountError('AMOUNT_INVALID', 'Tutar biçimi geçersiz.');
  }
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(SCALE_DIGITS, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

function add(a, b) {
  return a + b;
}

function isPositive(minor) {
  return minor > 0n;
}

function isNegative(minor) {
  return minor < 0n;
}

module.exports = {
  SCALE,
  SCALE_DIGITS,
  AmountError,
  parseExact,
  toDb,
  add,
  isPositive,
  isNegative
};
