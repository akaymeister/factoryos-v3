'use strict';

/**
 * Gate 3A.2 — Money Settings Edit (country / local / reporting currency)
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate3a2-money-settings-edit]';
const ROOT = path.join(__dirname, '..');
const ADMIN_HTML = path.join(ROOT, 'frontend', 'public', 'admin.html');
const LOCALES = ['tr', 'en', 'ru', 'uz'];

const MONEY_EDIT_I18N_KEYS = [
  'admin.money.edit_settings',
  'admin.money.save_settings',
  'admin.money.cancel_edit',
  'admin.money.reason',
  'admin.money.reason_placeholder',
  'admin.money.country_suggests_currency',
  'admin.money.history_not_affected',
  'admin.money.update_success',
  'admin.money.update_error',
  'admin.money.invalid_country',
  'admin.money.invalid_currency',
  'admin.money.reason_required',
  'admin.money.manage_permission_required'
];

const SETTING_KEYS = [
  'company_country_code',
  'local_currency_code',
  'reporting_currency_code'
];

const VALID_REASON = 'Gate 3A.2 automated test update reason';
const TEST_PAYLOAD = {
  companyCountryCode: 'TR',
  localCurrencyCode: 'TRY',
  reportingCurrencyCode: 'EUR',
  reason: VALID_REASON
};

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

async function snapshotSettings(conn) {
  const [rows] = await conn.query(
    `SELECT setting_key, setting_value FROM system_settings
     WHERE setting_key IN (?, ?, ?)`,
    SETTING_KEYS
  );
  return Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
}

async function restoreSettings(conn, snapshot, adminClient) {
  const body = {
    companyCountryCode: snapshot.company_country_code,
    localCurrencyCode: snapshot.local_currency_code,
    reportingCurrencyCode: snapshot.reporting_currency_code,
    reason: 'Gate 3A.2 test restore snapshot reason'
  };
  const res = await adminClient.patch('/api/system/money-settings', body);
  if (res.status !== 200) {
    fail(`restore PATCH beklenen 200, alınan ${res.status}`);
    return;
  }
  const current = await snapshotSettings(conn);
  for (const key of SETTING_KEYS) {
    if (String(current[key]) !== String(snapshot[key])) {
      fail(`restore sonrası ${key} eşleşmiyor`);
      return;
    }
  }
  pass('system_settings snapshot restore');
}

async function findRecentAudit(conn, action) {
  const [rows] = await conn.query(
    `SELECT action, metadata FROM activity_logs
     WHERE action = ?
     ORDER BY created_at DESC
     LIMIT 20`,
    [action]
  );
  return rows[0] || null;
}

function parseMetadata(row) {
  if (!row?.metadata) return null;
  try {
    return typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
  } catch {
    return null;
  }
}

function checkAdminHtml() {
  const html = fs.readFileSync(ADMIN_HTML, 'utf8');
  const required = [
    'btnMoneyEdit',
    'settingsEditModal',
    'settingsModal.open',
    'admin.money.history_not_affected',
    'admin.money.edit_settings',
    'PATCH',
    '/api/system/money-settings',
    'data-perm="system.money.manage"'
  ];
  for (const frag of required) {
    if (!html.includes(frag)) {
      fail(`admin.html eksik: ${frag}`);
      return;
    }
  }
  pass('admin.html money settings edit UI');
}

function checkLocales() {
  for (const loc of LOCALES) {
    const json = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'frontend', 'public', 'locales', `${loc}.json`), 'utf8')
    );
    for (const key of MONEY_EDIT_I18N_KEYS) {
      if (!json[key]) {
        fail(`${loc}.json eksik key: ${key}`);
        return;
      }
    }
  }
  pass('TR/EN/RU/UZ admin.money edit locale keyleri');
}

async function main() {
  checkAdminHtml();
  checkLocales();

  const pool = getPool();
  const conn = await pool.getConnection();
  let snapshot = null;

  try {
    snapshot = await snapshotSettings(conn);

    const admin = new TestHttpClient();
    const loginAdmin = await admin.login('admin', '1234');
    if (loginAdmin.status !== 200) {
      console.error(`${TAG} admin login başarısız`);
      process.exit(1);
    }
    pass('admin login 200');

    const getBefore = await admin.get('/api/system/money-settings');
    if (getBefore.status !== 200) {
      fail(`GET money-settings beklenen 200, alınan ${getBefore.status}`);
    } else {
      pass('GET /api/system/money-settings 200');
    }

    if (hasSensitiveLeak(getBefore.data)) {
      fail('GET money-settings password/hash sızıntısı');
    }

    const patchValid = await admin.patch('/api/system/money-settings', TEST_PAYLOAD);
    if (patchValid.status !== 200) {
      fail(`valid PATCH beklenen 200, alınan ${patchValid.status} ${JSON.stringify(patchValid.data)}`);
    } else {
      pass('PATCH valid body 200');
    }

    if (hasSensitiveLeak(patchValid.data)) {
      fail('PATCH response password/hash sızıntısı');
    }

    if (!patchValid.data?.historyNotAffected) {
      fail('PATCH response historyNotAffected eksik');
    } else {
      pass('PATCH response historyNotAffected');
    }

    const dbAfter = await snapshotSettings(conn);
    if (dbAfter.company_country_code !== TEST_PAYLOAD.companyCountryCode) {
      fail('DB company_country_code güncellenmedi');
    } else if (dbAfter.local_currency_code !== TEST_PAYLOAD.localCurrencyCode) {
      fail('DB local_currency_code güncellenmedi');
    } else if (dbAfter.reporting_currency_code !== TEST_PAYLOAD.reportingCurrencyCode) {
      fail('DB reporting_currency_code güncellenmedi');
    } else {
      pass('system_settings DB güncellendi');
    }

    const getAfter = await admin.get('/api/system/money-settings');
    if (
      getAfter.data?.companyCountryCode !== TEST_PAYLOAD.companyCountryCode
      || getAfter.data?.localCurrencyCode !== TEST_PAYLOAD.localCurrencyCode
      || getAfter.data?.reportingCurrencyCode !== TEST_PAYLOAD.reportingCurrencyCode
    ) {
      fail('GET yeni değerleri döndürmüyor');
    } else {
      pass('GET yeni money-settings değerleri');
    }

    const auditRow = await findRecentAudit(conn, 'SYSTEM_MONEY_SETTINGS_UPDATED');
    if (!auditRow) {
      fail('audit SYSTEM_MONEY_SETTINGS_UPDATED bulunamadı');
    } else {
      pass('audit SYSTEM_MONEY_SETTINGS_UPDATED');
      const meta = parseMetadata(auditRow);
      if (!meta?.actorUserId || !meta?.reason || !meta?.before || !meta?.after) {
        fail('audit metadata eksik alan');
      } else if (hasSensitiveLeak(meta)) {
        fail('audit metadata password/hash sızıntısı');
      } else {
        pass('audit payload actorUserId/before/after/reason');
      }
    }

    const noReason = await admin.patch('/api/system/money-settings', {
      ...TEST_PAYLOAD,
      reason: ''
    });
    if (noReason.status !== 400 || noReason.data?.error !== 'REASON_REQUIRED') {
      fail(`reason yok beklenen 400 REASON_REQUIRED, alınan ${noReason.status}`);
    } else {
      pass('reason yok → 400 REASON_REQUIRED');
    }

    const shortReason = await admin.patch('/api/system/money-settings', {
      ...TEST_PAYLOAD,
      reason: 'short'
    });
    if (shortReason.status !== 400 || shortReason.data?.error !== 'REASON_REQUIRED') {
      fail(`kısa reason beklenen 400 REASON_REQUIRED, alınan ${shortReason.status}`);
    } else {
      pass('kısa reason → 400 REASON_REQUIRED');
    }

    const badCountry = await admin.patch('/api/system/money-settings', {
      ...TEST_PAYLOAD,
      companyCountryCode: 'XX',
      reason: VALID_REASON
    });
    if (badCountry.status !== 400 || badCountry.data?.error !== 'VALIDATION_ERROR') {
      fail(`invalid country beklenen 400 VALIDATION_ERROR, alınan ${badCountry.status}`);
    } else {
      pass('invalid country → 400 VALIDATION_ERROR');
    }

    const badLocal = await admin.patch('/api/system/money-settings', {
      ...TEST_PAYLOAD,
      localCurrencyCode: 'GBP',
      reason: VALID_REASON
    });
    if (badLocal.status !== 400 || badLocal.data?.error !== 'VALIDATION_ERROR') {
      fail(`invalid local currency beklenen 400 VALIDATION_ERROR, alınan ${badLocal.status}`);
    } else {
      pass('invalid local currency → 400 VALIDATION_ERROR');
    }

    const badReporting = await admin.patch('/api/system/money-settings', {
      ...TEST_PAYLOAD,
      reportingCurrencyCode: 'GBP',
      reason: VALID_REASON
    });
    if (badReporting.status !== 400 || badReporting.data?.error !== 'VALIDATION_ERROR') {
      fail(`invalid reporting currency beklenen 400 VALIDATION_ERROR, alınan ${badReporting.status}`);
    } else {
      pass('invalid reporting currency → 400 VALIDATION_ERROR');
    }

    const viewer = new TestHttpClient();
    const loginViewer = await viewer.login('viewer', '1234');
    if (loginViewer.status !== 200) {
      fail('viewer login başarısız');
    } else {
      const viewerPatch = await viewer.patch('/api/system/money-settings', TEST_PAYLOAD);
      if (viewerPatch.status !== 403) {
        fail(`viewer PATCH beklenen 403, alınan ${viewerPatch.status}`);
      } else {
        pass('viewer PATCH → 403');
      }
    }

    const anon = new TestHttpClient();
    const anonPatch = await anon.patch('/api/system/money-settings', TEST_PAYLOAD);
    if (anonPatch.status !== 401) {
      fail(`oturumsuz PATCH beklenen 401, alınan ${anonPatch.status}`);
    } else {
      pass('oturumsuz PATCH → 401');
    }

    await restoreSettings(conn, snapshot, admin);
  } catch (err) {
    fail(`beklenmeyen hata: ${err.message}`);
  } finally {
    conn.release();
    await pool.end().catch(() => {});
  }

  if (failed > 0) {
    console.error(`${TAG} ${failed} kontrol başarısız`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti`);
}

main().catch((err) => {
  console.error(`${TAG} fatal:`, err);
  process.exit(1);
});
