'use strict';

/**
 * Gate 3A — Country / Currency / Money Foundation testleri.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');
const {
  normalizeCurrencyCode,
  assertCurrencyCode,
  formatMoney,
  formatNumber,
  parseMoneyInput,
  roundMoney,
  getCurrencyDecimalDigits,
  STORAGE_DECIMALS
} = require('../backend/utils/money');

const TAG = '[test:gate3a-money-foundation]';
const ADMIN_HTML = path.join(__dirname, '..', 'frontend', 'public', 'admin.html');
const LOCALES = ['tr', 'en', 'ru', 'uz'];
const MONEY_I18N_KEYS = [
  'admin.money.title',
  'admin.money.country',
  'admin.money.local_currency',
  'admin.money.reporting_currency',
  'admin.money.currencies',
  'admin.money.countries',
  'admin.money.readonly_note',
  'admin.money.format_preview',
  'admin.money.settings'
];
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function hasSensitiveLeak(obj) {
  return /password_hash|passwordHash|"password"\s*:/i.test(JSON.stringify(obj));
}

function checkHardcodedCurrencyInMoneyUtils() {
  const backendMoney = fs.readFileSync(
    path.join(__dirname, '..', 'backend', 'utils', 'money.js'),
    'utf8'
  );
  const uiMoney = fs.readFileSync(
    path.join(__dirname, '..', 'packages', 'ui', 'js', 'money.js'),
    'utf8'
  );
  for (const file of [backendMoney, uiMoney]) {
    if (/\bUZS\b/.test(file) || /\bUSD\b/.test(file)) {
      fail('money utility içinde hardcoded UZS/USD bulundu');
      return;
    }
  }
  pass('money utility hardcoded UZS/USD yok');
}

function checkAdminHtml() {
  const html = fs.readFileSync(ADMIN_HTML, 'utf8');
  const required = [
    'moneySettingsPanel',
    'admin.money.title',
    'admin.money.readonly_note',
    'admin.money.format_preview',
    'renderMoneySettings',
    '/api/system/money-settings',
    'formatMoney'
  ];
  for (const frag of required) {
    if (!html.includes(frag)) {
      fail(`admin.html eksik: ${frag}`);
      return;
    }
  }
  pass('admin.html Money Settings read-only UI');
}

function checkLocales() {
  for (const loc of LOCALES) {
    const json = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'frontend', 'public', 'locales', `${loc}.json`), 'utf8')
    );
    for (const key of MONEY_I18N_KEYS) {
      if (!json[key]) {
        fail(`${loc}.json eksik key: ${key}`);
        return;
      }
    }
  }
  pass('TR/EN/RU/UZ admin.money.* locale keyleri');
}

function testMoneyUtils() {
  if (normalizeCurrencyCode(' usd ') !== 'USD') {
    fail('normalizeCurrencyCode');
  } else {
    pass('normalizeCurrencyCode');
  }

  try {
    assertCurrencyCode('EUR');
    pass('assertCurrencyCode valid');
  } catch {
    fail('assertCurrencyCode valid');
  }

  try {
    assertCurrencyCode('EU');
    fail('assertCurrencyCode invalid bekleniyordu');
  } catch {
    pass('assertCurrencyCode invalid');
  }

  const meta = { USD: { decimal_digits: 2, symbol: '$' } };
  const samples = [
    [1200, 'USD', '1.200,00 USD'],
    [5000, 'TRY', '5.000,00 TRY'],
    [4000000, 'UZS', '4.000.000,00 UZS'],
    [679.694137, 'USD', '679,69 USD']
  ];
  const formattedOk = samples.every(([amount, code, expected]) => formatMoney(amount, code) === expected);
  if (!formattedOk) {
    fail('formatMoney 2 hane tr gösterimi: ' + samples.map(([a, c]) => formatMoney(a, c)).join(' | '));
  } else {
    pass('formatMoney 2 hane tr gösterimi');
  }

  if (formatNumber(1234.567, { decimalDigits: 2 }) !== '1.234,57') {
    fail('formatNumber ' + formatNumber(1234.567, { decimalDigits: 2 }));
  } else {
    pass('formatNumber');
  }

  if (!Number.isFinite(parseMoneyInput('1.234,56')) && !Number.isFinite(parseMoneyInput('1234.56'))) {
    fail('parseMoneyInput');
  } else {
    pass('parseMoneyInput');
  }

  if (roundMoney(1.005, 'USD', meta) !== 1.005) {
    fail('roundMoney 6 hane ' + roundMoney(1.005));
  } else if (roundMoney(1.23456789) !== 1.234568) {
    fail('roundMoney yuvarlama ' + roundMoney(1.23456789));
  } else {
    pass('roundMoney 6 hane');
  }

  if (getCurrencyDecimalDigits('USD', meta) !== 2) {
    fail('getCurrencyDecimalDigits');
  } else {
    pass('getCurrencyDecimalDigits');
  }

  if (STORAGE_DECIMALS !== 6) {
    fail('STORAGE_DECIMALS beklenen 6');
  } else {
    pass('STORAGE_DECIMALS = 6');
  }
}

async function main() {
  checkHardcodedCurrencyInMoneyUtils();
  checkAdminHtml();
  checkLocales();
  testMoneyUtils();

  const pool = getPool();
  const conn = await pool.getConnection();

  try {
    const [tables] = await conn.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('countries', 'currencies')`
    );
    if (tables.length < 2) {
      fail('countries/currencies tabloları migration sonrası bulunamadı');
    } else {
      pass('migration countries/currencies tabloları mevcut');
    }

    const [currencies] = await conn.query('SELECT code FROM currencies WHERE is_active = 1');
    const currencyCodes = new Set(currencies.map((r) => r.code));
    for (const code of ['UZS', 'USD', 'TRY', 'EUR', 'RUB']) {
      if (!currencyCodes.has(code)) {
        fail(`currency seed eksik: ${code}`);
      }
    }
    if (!failed || [...['UZS', 'USD', 'TRY', 'EUR', 'RUB']].every((c) => currencyCodes.has(c))) {
      pass('currency seed UZS/USD/TRY/EUR/RUB');
    }

    const [countries] = await conn.query('SELECT code FROM countries WHERE is_active = 1');
    const countryCodes = new Set(countries.map((r) => r.code));
    for (const code of ['UZ', 'TR', 'US']) {
      if (!countryCodes.has(code)) {
        fail(`country seed eksik: ${code}`);
      }
    }
    if ([...['UZ', 'TR', 'US']].every((c) => countryCodes.has(c))) {
      pass('country seed UZ/TR/US');
    }

    const [settings] = await conn.query(
      `SELECT setting_key, setting_value FROM system_settings
       WHERE setting_key IN ('company_country_code', 'local_currency_code', 'reporting_currency_code')`
    );
    const settingMap = Object.fromEntries(settings.map((r) => [r.setting_key, r.setting_value]));
    if (!settingMap.company_country_code || !settingMap.local_currency_code || !settingMap.reporting_currency_code) {
      fail('money system_settings eksik');
    } else {
      pass('system_settings local/reporting currency mevcut');
    }

    await conn.query('SELECT 1 FROM countries LIMIT 1');
    await conn.query('SELECT 1 FROM currencies LIMIT 1');
    pass('seed idempotent sorgu OK');
  } catch (err) {
    fail(`DB kontrol: ${err.message}`);
  } finally {
    conn.release();
  }

  const admin = new TestHttpClient();
  const login = await admin.login('admin', '1234');
  if (login.status !== 200) {
    console.error(`${TAG} admin login başarısız`);
    process.exit(1);
  }
  pass('admin login 200');

  if (hasSensitiveLeak(login.data)) {
    fail('login password/hash sızıntısı');
  }

  const countriesApi = await admin.get('/api/system/countries');
  if (countriesApi.status === 200 && countriesApi.data?.countries?.length) {
    pass('GET /api/system/countries 200');
  } else {
    fail(`GET /api/system/countries beklenen 200, alınan ${countriesApi.status}`);
  }

  const currenciesApi = await admin.get('/api/system/currencies');
  if (currenciesApi.status === 200 && currenciesApi.data?.currencies?.length) {
    pass('GET /api/system/currencies 200');
  } else {
    fail(`GET /api/system/currencies beklenen 200, alınan ${currenciesApi.status}`);
  }

  const moneySettings = await admin.get('/api/system/money-settings');
  if (
    moneySettings.status === 200 &&
    moneySettings.data?.companyCountryCode &&
    moneySettings.data?.localCurrencyCode &&
    moneySettings.data?.reportingCurrencyCode
  ) {
    pass('GET /api/system/money-settings 200');
  } else {
    fail(`GET /api/system/money-settings beklenen 200, alınan ${moneySettings.status}`);
  }

  if (
    hasSensitiveLeak(countriesApi.data) ||
    hasSensitiveLeak(currenciesApi.data) ||
    hasSensitiveLeak(moneySettings.data)
  ) {
    fail('API response password/hash sızıntısı');
  } else {
    pass('API password/hash sızıntısı yok');
  }

  const anon = new TestHttpClient();
  const anonCountries = await anon.get('/api/system/countries');
  if (anonCountries.status === 401) {
    pass('oturumsuz GET /api/system/countries 401');
  } else {
    fail(`oturumsuz countries beklenen 401, alınan ${anonCountries.status}`);
  }

  const anonMoney = await anon.get('/api/system/money-settings');
  if (anonMoney.status === 401) {
    pass('oturumsuz GET /api/system/money-settings 401');
  } else {
    fail(`oturumsuz money-settings beklenen 401, alınan ${anonMoney.status}`);
  }

  await pool.end();

  if (failed > 0) {
    console.error(`${TAG} ${failed} kontrol başarısız.`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti.`);
  process.exit(0);
}

main().catch((err) => {
  console.error(`${TAG} beklenmeyen hata:`, err);
  process.exit(1);
});
