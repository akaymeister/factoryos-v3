'use strict';

const { query, withTransaction } = require('../config/db');
const { STORAGE_DECIMALS, normalizeCurrencyCode, assertCurrencyCode } = require('../utils/money');
const { logActivity } = require('./activityLogService');

const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
const MIN_REASON_LEN = 10;

const SETTING_KEYS = {
  companyCountryCode: 'company_country_code',
  localCurrencyCode: 'local_currency_code',
  reportingCurrencyCode: 'reporting_currency_code'
};

function validationError(message, field = null) {
  const err = new Error(message);
  err.code = 'VALIDATION_ERROR';
  err.field = field;
  return err;
}

function reasonRequiredError() {
  const err = new Error(`Gerekçe en az ${MIN_REASON_LEN} karakter olmalıdır.`);
  err.code = 'REASON_REQUIRED';
  return err;
}

function normalizeCountryCode(code) {
  if (code == null || code === '') return '';
  return String(code).trim().toUpperCase();
}

function assertCountryCode(code) {
  const normalized = normalizeCountryCode(code);
  if (!COUNTRY_CODE_RE.test(normalized)) {
    throw validationError(`Geçersiz ülke kodu: ${code}`, 'companyCountryCode');
  }
  return normalized;
}

async function getSettingValue(key) {
  const rows = await query(
    `SELECT setting_value FROM system_settings WHERE setting_key = :key LIMIT 1`,
    { key }
  );
  return rows[0]?.setting_value ?? null;
}

async function listCountries({ activeOnly = true } = {}) {
  let sql = `SELECT id, code, name, default_currency_code, is_active, created_at, updated_at
             FROM countries`;
  if (activeOnly) sql += ' WHERE is_active = 1';
  sql += ' ORDER BY code';
  return query(sql);
}

async function listCurrencies({ activeOnly = true } = {}) {
  let sql = `SELECT id, code, name, symbol, decimal_digits, is_active, created_at, updated_at
             FROM currencies`;
  if (activeOnly) sql += ' WHERE is_active = 1';
  sql += ' ORDER BY code';
  return query(sql);
}

function buildCurrencyMeta(currencies) {
  const meta = {};
  for (const c of currencies) {
    meta[c.code] = {
      symbol: c.symbol,
      decimal_digits: c.decimal_digits,
      name: c.name
    };
  }
  return meta;
}

async function resolveMoneySettings() {
  const countries = await listCountries();
  const currencies = await listCurrencies();

  let companyCountryCode = await getSettingValue('company_country_code');
  let localCurrencyCode = await getSettingValue('local_currency_code');
  let reportingCurrencyCode = await getSettingValue('reporting_currency_code');

  if (!companyCountryCode) {
    companyCountryCode = await getSettingValue('active_country_code');
  }

  const countryRow = countries.find((c) => c.code === companyCountryCode);
  if (!localCurrencyCode && countryRow) {
    localCurrencyCode = countryRow.default_currency_code;
  }
  if (!reportingCurrencyCode && countryRow) {
    const profileRows = await query(
      `SELECT base_reporting_currency FROM country_profiles WHERE country_code = :code LIMIT 1`,
      { code: companyCountryCode }
    );
    reportingCurrencyCode = profileRows[0]?.base_reporting_currency ?? null;
  }

  return {
    companyCountryCode,
    localCurrencyCode,
    reportingCurrencyCode,
    countries,
    currencies,
    currencyMeta: buildCurrencyMeta(currencies),
    storageDecimals: STORAGE_DECIMALS
  };
}


async function assertActiveCountry(conn, code) {
  const [rows] = await conn.query(
    'SELECT code FROM countries WHERE code = ? AND is_active = 1 LIMIT 1',
    [code]
  );
  if (!rows.length) {
    throw validationError(`Geçersiz veya pasif ülke: ${code}`, 'companyCountryCode');
  }
}

async function assertActiveCurrency(conn, code, fieldName) {
  const [rows] = await conn.query(
    'SELECT code FROM currencies WHERE code = ? AND is_active = 1 LIMIT 1',
    [code]
  );
  if (!rows.length) {
    throw validationError(`Geçersiz veya pasif para birimi: ${code}`, fieldName);
  }
}

async function upsertSetting(conn, key, value, userId, description) {
  await conn.query(
    `INSERT INTO system_settings (setting_key, setting_value, value_type, description, updated_by)
     VALUES (?, ?, 'string', ?, ?)
     ON DUPLICATE KEY UPDATE
       setting_value = VALUES(setting_value),
       updated_by = VALUES(updated_by)`,
    [key, value, description, userId]
  );
}

async function updateMoneySettings(userId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw reasonRequiredError();
  }

  const companyCountryCode = assertCountryCode(body.companyCountryCode);
  let localCurrencyCode;
  let reportingCurrencyCode;
  try {
    localCurrencyCode = assertCurrencyCode(body.localCurrencyCode);
  } catch (e) {
    throw validationError(e.message, 'localCurrencyCode');
  }
  try {
    reportingCurrencyCode = assertCurrencyCode(body.reportingCurrencyCode);
  } catch (e) {
    throw validationError(e.message, 'reportingCurrencyCode');
  }

  const before = {
    companyCountryCode: await getSettingValue(SETTING_KEYS.companyCountryCode),
    localCurrencyCode: await getSettingValue(SETTING_KEYS.localCurrencyCode),
    reportingCurrencyCode: await getSettingValue(SETTING_KEYS.reportingCurrencyCode)
  };

  const after = {
    companyCountryCode,
    localCurrencyCode,
    reportingCurrencyCode
  };

  await withTransaction(async (conn) => {
    await assertActiveCountry(conn, companyCountryCode);
    await assertActiveCurrency(conn, localCurrencyCode, 'localCurrencyCode');
    await assertActiveCurrency(conn, reportingCurrencyCode, 'reportingCurrencyCode');

    await upsertSetting(
      conn,
      SETTING_KEYS.companyCountryCode,
      companyCountryCode,
      userId,
      'Şirket ülke kodu (ISO-3166 alpha-2)'
    );
    await upsertSetting(
      conn,
      SETTING_KEYS.localCurrencyCode,
      localCurrencyCode,
      userId,
      'Yerel para birimi (ISO 4217)'
    );
    await upsertSetting(
      conn,
      SETTING_KEYS.reportingCurrencyCode,
      reportingCurrencyCode,
      userId,
      'Raporlama para birimi (ISO 4217)'
    );
  });

  const changedFields = [];
  for (const key of Object.keys(after)) {
    if (String(before[key] ?? '') !== String(after[key] ?? '')) {
      changedFields.push(key);
    }
  }

  await logActivity({
    userId,
    action: 'SYSTEM_MONEY_SETTINGS_UPDATED',
    entityType: 'system_settings',
    moduleKey: 'admin',
    summary: 'Money settings updated',
    metadata: {
      actorUserId: userId,
      changedFields,
      before,
      after,
      reason,
      historyNotAffected: true
    },
    ipAddress
  });

  return {
    ...after,
    changedFields,
    historyNotAffected: true,
    message: 'Geçmiş işlem kayıtları etkilenmedi; yalnızca sistem para politikası güncellendi.'
  };
}

module.exports = {
  listCountries,
  listCurrencies,
  resolveMoneySettings,
  getSettingValue,
  updateMoneySettings,
  SETTING_KEYS,
  MIN_REASON_LEN
};
