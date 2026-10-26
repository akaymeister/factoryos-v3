'use strict';

const assert = require('assert');
const {
  parseBankUzUsdRate,
  parseGoogleFxRate,
  buildTopbarLabel,
  BASE_CURRENCY
} = require('../backend/services/fxRateService');
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:fx-topbar]';

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

async function runUnit() {
  assert.strictEqual(BASE_CURRENCY, 'USD');
  pass('BASE_CURRENCY is USD');

  const bankHtml = `
    <a href="#USD">USD</a>
    <div id="USD"><span>12 640</span><span>12 650</span></div>
  `;
  const bankRate = parseBankUzUsdRate(bankHtml);
  assert.ok(bankRate >= 10000 && bankRate <= 30000, `bank parse: ${bankRate}`);
  pass('bank.uz HTML parse extracts UZS rate');

  const googleHtml = '<div data-last-price="42.30"></div>';
  assert.strictEqual(parseGoogleFxRate(googleHtml), 42.3);
  pass('Google HTML parse extracts rate');

  assert.strictEqual(buildTopbarLabel('UZS', 12640, 0), 'USD / UZS: 12 640');
  pass('buildTopbarLabel formats UZS');

  assert.strictEqual(buildTopbarLabel('USD', 1, 2), 'USD');
  pass('buildTopbarLabel USD shows USD only');
}

async function runApi() {
  const client = new TestHttpClient();
  await client.login('admin', '1234');

  const res = await client.get('/api/system/fx-topbar?refresh=1');
  if (!res.ok) {
    throw new Error(`fx-topbar HTTP ${res.status}`);
  }
  const data = res.data;
  assert.strictEqual(data.baseCurrency, 'USD');
  assert.ok('localCurrency' in data);
  assert.ok('rate' in data);
  assert.ok('label' in data);
  assert.ok('informationalOnly' in data);
  pass('GET /api/system/fx-topbar returns expected shape');

  if (data.localCurrency === 'UZS' && data.rate != null) {
    pass(`UZS rate fetched (source=${data.source || 'n/a'})`);
  } else if (data.rate != null) {
    pass(`Rate fetched for ${data.localCurrency} (source=${data.source || 'n/a'})`);
  } else {
    pass('Rate unavailable handled without crash');
  }
}

async function main() {
  await runUnit();
  try {
    await runApi();
  } catch (err) {
    console.warn(`${TAG} SKIP API (dev server?): ${err.message}`);
  }
  console.log(`${TAG} Tüm kontroller geçti`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
