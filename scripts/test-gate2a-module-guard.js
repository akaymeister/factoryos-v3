'use strict';

/**
 * Gate 2A — pasif modül guard doğrulaması.
 * admin modülünü geçici pasif yapar, nav + API test eder, eski haline döndürür.
 */
require('dotenv').config();
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate2a-module-guard]';
const MODULE_KEY = 'admin';

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  process.exitCode = 1;
  return false;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
  return true;
}

async function loadModuleState(conn) {
  const [rows] = await conn.query(
    'SELECT module_key, is_active, is_visible FROM erp_modules WHERE module_key = ? LIMIT 1',
    [MODULE_KEY]
  );
  if (!rows.length) throw new Error(`Modül bulunamadı: ${MODULE_KEY}`);
  return rows[0];
}

async function setModuleActive(conn, isActive) {
  await conn.query('UPDATE erp_modules SET is_active = ? WHERE module_key = ?', [
    isActive ? 1 : 0,
    MODULE_KEY
  ]);
}

async function main() {
  const pool = getPool();
  const conn = await pool.getConnection();
  let backup = null;
  let hadError = false;

  try {
    backup = await loadModuleState(conn);
    console.log(`${TAG} Yedek: is_active=${backup.is_active}, is_visible=${backup.is_visible}`);

    await setModuleActive(conn, false);

    const client = new TestHttpClient();
    const login = await client.login('admin', '1234');
    if (login.status !== 200 || !login.data?.ok) {
      fail(`admin login beklenen 200, alınan ${login.status}`);
      hadError = true;
    } else {
      pass('admin login 200');
    }

    const nav = await client.get('/api/nav');
    if (nav.status !== 200) {
      fail(`/api/nav beklenen 200, alınan ${nav.status}`);
      hadError = true;
    } else {
      const adminItems = (nav.data?.items || []).filter((i) => i.moduleKey === MODULE_KEY);
      if (adminItems.length === 0) {
        pass('Pasif admin modülü /api/nav menüsünde görünmüyor');
      } else {
        fail(`/api/nav içinde admin öğesi var: ${JSON.stringify(adminItems)}`);
        hadError = true;
      }
    }

    const registry = await client.get('/api/admin/registry/modules');
    if (registry.status === 403 && registry.data?.error === 'MODULE_INACTIVE') {
      pass('/api/admin/registry/modules → 403 MODULE_INACTIVE');
    } else {
      fail(
        `/api/admin/registry/modules beklenen 403 MODULE_INACTIVE, alınan ${registry.status} ${JSON.stringify(registry.data)}`
      );
      hadError = true;
    }

    const users = await client.get('/api/admin/users');
    if (users.status === 403 && users.data?.error === 'MODULE_INACTIVE') {
      pass('/api/admin/users → 403 MODULE_INACTIVE');
    } else {
      fail(
        `/api/admin/users beklenen 403 MODULE_INACTIVE, alınan ${users.status} ${JSON.stringify(users.data)}`
      );
      hadError = true;
    }
  } catch (err) {
    console.error(`${TAG} Hata:`, err.message);
    hadError = true;
  } finally {
    try {
      if (backup) {
        await conn.query(
          'UPDATE erp_modules SET is_active = ?, is_visible = ? WHERE module_key = ?',
          [backup.is_active, backup.is_visible, MODULE_KEY]
        );
        console.log(`${TAG} Modül durumu geri yüklendi (is_active=${backup.is_active})`);
      }
    } catch (restoreErr) {
      console.error(`${TAG} GERİ YÜKLEME HATASI:`, restoreErr.message);
      hadError = true;
    }
    conn.release();
    await pool.end();
  }

  if (hadError) {
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti.`);
  process.exit(0);
}

main();
