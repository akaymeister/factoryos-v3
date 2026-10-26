'use strict';

const { query } = require('../config/db');
const { userHasAnyPermission } = require('./permissionResolver');
const { resolveMoneySettings } = require('./moneyService');

class PurchasingError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const COST_KEYS = [
  'unitPriceTransaction',
  'unit_price_transaction',
  'unitPriceLocal',
  'unit_price_local',
  'unitPriceReporting',
  'unit_price_reporting',
  'lineTotalLocal',
  'line_total_local',
  'lineTotalReporting',
  'line_total_reporting',
  'fxRateToLocal',
  'fx_rate_to_local',
  'fxRateToReporting',
  'fx_rate_to_reporting',
  'transactionCurrency',
  'transaction_currency'
];

async function userCanViewPurchasingCost(userId) {
  return userHasAnyPermission(userId, ['purchasing.cost.view']);
}

function redactPurchasingCostFields(row, canView) {
  if (!row || canView) return row;
  const copy = { ...row };
  for (const k of COST_KEYS) {
    if (k in copy) copy[k] = null;
  }
  return copy;
}

function redactLines(lines, canView) {
  if (!Array.isArray(lines)) return lines;
  return lines.map((line) => redactPurchasingCostFields(line, canView));
}

function buildAllowedPricingCurrencies(localCurrencyCode, reportingCurrencyCode) {
  return [...new Set([localCurrencyCode, reportingCurrencyCode].filter(Boolean))];
}

async function getCurrencyCodes() {
  try {
    const money = await resolveMoneySettings();
    const localCurrencyCode = money.localCurrencyCode || null;
    const reportingCurrencyCode = money.reportingCurrencyCode || null;
    return {
      localCurrencyCode,
      reportingCurrencyCode,
      allowedPricingCurrencies: buildAllowedPricingCurrencies(localCurrencyCode, reportingCurrencyCode)
    };
  } catch {
    return { localCurrencyCode: null, reportingCurrencyCode: null, allowedPricingCurrencies: [] };
  }
}

function assertAllowedPricingCurrency(code, allowed) {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) {
    throw new PurchasingError('VALIDATION', 'Para birimi seçilmelidir', 400);
  }
  const list = Array.isArray(allowed) ? allowed.map((c) => String(c).toUpperCase()) : [];
  if (!list.length || !list.includes(normalized)) {
    throw new PurchasingError('VALIDATION', 'Geçersiz işlem para birimi — sistem para birimi ayarlarından seçin', 400);
  }
  return normalized;
}

function parsePositiveQty(value, field = 'quantity') {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new PurchasingError('VALIDATION', `Geçersiz ${field}`, 400);
  }
  return n;
}

function requireReason(reason, label = 'Açıklama') {
  const text = String(reason || '').trim();
  if (text.length < 3) {
    throw new PurchasingError('VALIDATION', `${label} zorunludur`, 400);
  }
  return text;
}

async function nextDocumentNo(table, column, prefix, pad = 4) {
  const rows = await query(
    `SELECT ${column} AS val FROM ${table} WHERE ${column} LIKE :pfx ORDER BY id DESC LIMIT 100`,
    { pfx: `${prefix}-%` }
  );
  let max = 0;
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`);
  for (const row of rows) {
    const m = String(row.val).match(re);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${prefix}-${String(max + 1).padStart(pad, '0')}`;
}

function resolveFxToReporting({
  transactionCurrency,
  fxRateToLocal = null,
  fxRateToReporting = null,
  localCurrencyCode,
  reportingCurrencyCode
} = {}) {
  const explicit = fxRateToReporting != null && fxRateToReporting !== '' ? Number(fxRateToReporting) : null;
  if (explicit != null && Number.isFinite(explicit) && explicit > 0) return explicit;

  const tx = String(transactionCurrency || '').trim().toUpperCase();
  const local = String(localCurrencyCode || '').trim().toUpperCase();
  const reporting = String(reportingCurrencyCode || '').trim().toUpperCase();
  if (!tx || !reporting) return null;
  if (tx === reporting) return 1;

  const fxLocal = fxRateToLocal != null && fxRateToLocal !== '' ? Number(fxRateToLocal) : null;
  if (local && reporting === local && fxLocal != null && Number.isFinite(fxLocal) && fxLocal > 0) {
    return fxLocal;
  }
  return null;
}

function computeLinePrices(line, currencies = {}) {
  const qty = Number(line.quantity) || 0;
  const unitTx = line.unit_price_transaction != null && line.unit_price_transaction !== ''
    ? Number(line.unit_price_transaction)
    : null;
  const tx = String(line.transaction_currency || '').trim().toUpperCase();
  const local = String(currencies.localCurrencyCode || '').trim().toUpperCase();
  const reporting = String(currencies.reportingCurrencyCode || '').trim().toUpperCase();
  const enteredFx = line.fx_rate_to_local != null && line.fx_rate_to_local !== ''
    ? Number(line.fx_rate_to_local)
    : null;
  const explicitReporting = line.fx_rate_to_reporting != null && line.fx_rate_to_reporting !== ''
    ? Number(line.fx_rate_to_reporting)
    : null;

  const empty = {
    fx_rate_to_local: enteredFx,
    fx_rate_to_reporting: explicitReporting,
    unit_price_local: null,
    unit_price_reporting: null,
    line_total_local: null,
    line_total_reporting: null
  };
  if (unitTx == null || !Number.isFinite(unitTx)) return empty;

  let fxLocal = enteredFx;
  let fxReporting = explicitReporting;
  let unitLocal = null;
  let unitReporting = null;

  if (tx && local && tx === local) {
    unitLocal = unitTx;
    fxLocal = enteredFx != null && Number.isFinite(enteredFx) && enteredFx > 0 ? enteredFx : 1;
    if (reporting && tx === reporting) {
      fxReporting = 1;
      unitReporting = unitTx;
    } else if (enteredFx != null && Number.isFinite(enteredFx) && enteredFx > 1) {
      fxReporting = 1 / enteredFx;
      unitReporting = unitTx / enteredFx;
    } else if (explicitReporting != null && Number.isFinite(explicitReporting) && explicitReporting > 0) {
      fxReporting = explicitReporting;
      unitReporting = unitTx * explicitReporting;
    }
  } else if (tx && reporting && tx === reporting) {
    unitReporting = unitTx;
    fxReporting = 1;
    if (enteredFx != null && Number.isFinite(enteredFx) && enteredFx > 0) {
      fxLocal = enteredFx;
      unitLocal = unitTx * enteredFx;
    }
  } else {
    if (enteredFx != null && Number.isFinite(enteredFx) && enteredFx > 0) {
      fxLocal = enteredFx;
      unitLocal = unitTx * enteredFx;
    }
    if (explicitReporting != null && Number.isFinite(explicitReporting) && explicitReporting > 0) {
      fxReporting = explicitReporting;
      unitReporting = unitTx * explicitReporting;
    }
  }

  return {
    fx_rate_to_local: fxLocal,
    fx_rate_to_reporting: fxReporting,
    unit_price_local: unitLocal,
    unit_price_reporting: unitReporting,
    line_total_local: unitLocal != null ? unitLocal * qty : null,
    line_total_reporting: unitReporting != null ? unitReporting * qty : null
  };
}

module.exports = {
  PurchasingError,
  userCanViewPurchasingCost,
  redactPurchasingCostFields,
  redactLines,
  getCurrencyCodes,
  buildAllowedPricingCurrencies,
  assertAllowedPricingCurrency,
  parsePositiveQty,
  requireReason,
  nextDocumentNo,
  computeLinePrices,
  resolveFxToReporting,
  COST_KEYS
};
