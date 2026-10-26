'use strict';

/**
 * Finans migration sırası.
 * Uygulama veritabanına yazmaz. Yalnız factoryos_v3_test_* veritabanlarını kullanır.
 */

require('dotenv').config();
const { spawnSync } = require('child_process');
const mysql = require('mysql2/promise');
const { discoverMigrationFiles } = require('../backend/services/migrationRunner');

const APP_DB = 'factoryos_v3';
const CLEAN_DB = 'factoryos_v3_test_finance_clean';
const UPGRADE_DB = 'factoryos_v3_test_finance_upgrade';

function assertTestDb(name) {
  if (!name || name === APP_DB || name === process.env.DB_NAME) {
    throw new Error(`Yasak veritabanı: ${name || '(boş)'}`);
  }
  if (!/^factoryos_v3_test_[a-z0-9_]+$/.test(name)) {
    throw new Error(`Test veritabanı adı geçersiz: ${name}`);
  }
}

function assertOrder() {
  const versions = discoverMigrationFiles().map((file) => file.version);
  const projectsBase = versions.indexOf('projects_0001_projects_foundation');
  const hr = versions.indexOf('hr_0001_foundation');
  const projectsLabor = versions.indexOf('projects_0003_contracts_receipts_labor');
  const purchasing = versions.indexOf('purchasing_0003_order_processing');
  const finance = versions.indexOf('finance_0001_foundation');
  const payables = versions.indexOf('finance_0002_payables');
  const receipts = versions.indexOf('stock_0008_goods_receipts');
  if ([projectsBase, hr, projectsLabor, purchasing, finance, payables, receipts].some((index) => index < 0)) {
    throw new Error('Beklenen migration dosyası bulunamadı.');
  }
  if (!(projectsBase < hr && purchasing < finance && finance < hr && hr < projectsLabor && receipts < payables)) {
    throw new Error(`Sıra hatalı. projects=${projectsBase} hr=${hr} labor=${projectsLabor} finance=${finance} receipts=${receipts} payables=${payables}`);
  }
  console.log(`ORDER_OK files=${versions.length} financeIndex=${finance} payablesIndex=${payables} laborIndex=${projectsLabor}`);
}

const appConfig = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD
};
const testConfig = {
  host: process.env.FINANCE_TEST_HOST || '127.0.0.1',
  port: Number(process.env.FINANCE_TEST_PORT || 0),
  user: process.env.FINANCE_TEST_USER || '',
  password: process.env.FINANCE_TEST_PASSWORD || ''
};

function assertTestServer() {
  if (!['localhost', '127.0.0.1'].includes(testConfig.host)) {
    throw new Error('Test MySQL yalnız localhost üzerinde olabilir.');
  }
  if (!testConfig.port || !testConfig.user || !testConfig.password) {
    throw new Error('FINANCE_TEST_PORT, FINANCE_TEST_USER ve FINANCE_TEST_PASSWORD zorunludur.');
  }
  if (testConfig.port === appConfig.port || testConfig.user === 'factoryos') {
    throw new Error('Test bağlantısı uygulama MySQL örneği olamaz.');
  }
}

function connectApp(database) {
  return mysql.createConnection({
    ...appConfig,
    database: database || undefined,
    multipleStatements: false
  });
}

function connectTest(database) {
  assertTestServer();
  return mysql.createConnection({
    ...testConfig,
    database: database || undefined,
    multipleStatements: false
  });
}

async function recreate(server, name) {
  assertTestDb(name);
  assertTestServer();
  await server.query(`DROP DATABASE IF EXISTS \`${name}\``);
  await server.query(
    `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
}

function runMigrate(dbName) {
  assertTestDb(dbName);
  assertTestServer();
  const result = spawnSync(process.execPath, ['scripts/run-migration.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DB_HOST: testConfig.host,
      DB_PORT: String(testConfig.port),
      DB_USER: testConfig.user,
      DB_PASSWORD: testConfig.password,
      DB_NAME: dbName
    },
    encoding: 'utf8'
  });
  const text = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (result.status !== 0) {
    throw new Error(`Migration başarısız (${dbName}): ${text.slice(-1000)}`);
  }
  const marker = 'Migration tamamlandı:';
  const start = text.lastIndexOf(marker);
  if (start < 0) throw new Error(`Migration çıktısı okunamadı (${dbName})`);
  return JSON.parse(text.slice(start + marker.length));
}

function summarize(results) {
  const counts = {};
  for (const row of results) counts[row.status] = (counts[row.status] || 0) + 1;
  const applied = results.filter((row) => row.status === 'success').map((row) => row.version);
  return { counts, applied };
}

async function copySchema(app, targetName) {
  assertTestDb(targetName);
  const target = await connectTest(targetName);
  try {
    const [tables] = await app.query('SHOW FULL TABLES WHERE Table_type = ?', ['BASE TABLE']);
    await target.query('SET FOREIGN_KEY_CHECKS=0');
    for (const row of tables) {
      const table = Object.values(row)[0];
      if (!/^[A-Za-z0-9_]+$/.test(table)) throw new Error(`Beklenmeyen tablo adı: ${table}`);
      const [created] = await app.query(`SHOW CREATE TABLE \`${table}\``);
      await target.query(created[0]['Create Table']);
    }
    const [migrations] = await app.query(
      'SELECT version, module, checksum, executed_at, applied_by, duration_ms FROM schema_migrations'
    );
    for (const row of migrations) {
      await target.query(
        `INSERT INTO schema_migrations (version, module, checksum, executed_at, applied_by, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [row.version, row.module, row.checksum, row.executed_at, row.applied_by, row.duration_ms]
      );
    }
    await target.query('SET FOREIGN_KEY_CHECKS=1');
    const [check] = await target.query('SELECT DATABASE() AS db, COUNT(*) AS c FROM schema_migrations');
    if (check[0].db !== targetName) throw new Error('Kopya yanlış veritabanına yazıldı.');
    console.log(`SCHEMA_COPIED ${targetName} migrations=${check[0].c}`);
  } finally {
    await target.end();
  }
}

async function stripFinance(dbName) {
  assertTestDb(dbName);
  const conn = await connectTest(dbName);
  try {
    const [before] = await conn.query(
      `SELECT version, executed_at FROM schema_migrations WHERE version LIKE 'hr\\_%' ORDER BY version`
    );
    await conn.query('SET FOREIGN_KEY_CHECKS=0');
    await conn.query('DROP TABLE IF EXISTS finance_collection_allocations');
    await conn.query('DROP TABLE IF EXISTS finance_collection_events');
    await conn.query('DROP TABLE IF EXISTS finance_customer_receivables');
    await conn.query('DROP TABLE IF EXISTS finance_ap_allocations');
    await conn.query('DROP TABLE IF EXISTS finance_ap_events');
    await conn.query('DROP TABLE IF EXISTS finance_payment_request_lines');
    await conn.query('DROP TABLE IF EXISTS finance_payment_requests');
    await conn.query('DROP TABLE IF EXISTS finance_bill_matches');
    await conn.query('DROP TABLE IF EXISTS finance_bill_attachments');
    await conn.query('DROP TABLE IF EXISTS finance_supplier_bill_lines');
    await conn.query('DROP TABLE IF EXISTS finance_supplier_bills');
    await conn.query('DROP TABLE IF EXISTS company_match_decisions');
    await conn.query('ALTER TABLE projects DROP FOREIGN KEY fk_projects_customer_party');
    await conn.query('DROP TABLE IF EXISTS finance_party_supplier_links');
    await conn.query('DROP TABLE IF EXISTS finance_party_events');
    await conn.query('DROP TABLE IF EXISTS finance_parties');
    await conn.query('DROP TABLE IF EXISTS finance_idempotency');
    await conn.query('DROP TABLE IF EXISTS finance_movements');
    await conn.query('DROP TABLE IF EXISTS finance_documents');
    await conn.query('DROP TABLE IF EXISTS finance_lock_events');
    await conn.query('DROP TABLE IF EXISTS finance_lock');
    await conn.query('DROP TABLE IF EXISTS finance_accounts');
    await conn.query('DROP TABLE IF EXISTS finance_counters');
    await conn.query("DELETE FROM schema_migrations WHERE version IN ('finance_0001_foundation', 'finance_0002_payables')");
    await conn.query('SET FOREIGN_KEY_CHECKS=1');
    return before;
  } finally {
    await conn.end();
  }
}

(async () => {
  if ((process.env.DB_NAME || '') !== APP_DB) {
    throw new Error('Bu kontrol .env içindeki uygulama veritabanının factoryos_v3 olduğunu varsayar. Farklıysa durdu.');
  }
  assertOrder();
  assertTestServer();
  const server = await connectTest();
  const app = await connectApp(APP_DB);
  try {
    await recreate(server, CLEAN_DB);
    await recreate(server, UPGRADE_DB);
    let cleanError = null;
    try {
      const clean = summarize(runMigrate(CLEAN_DB).results);
      if (clean.counts.skipped || clean.counts.failed) {
        throw new Error(`Temiz kurulum atlama/hata: ${JSON.stringify(clean.counts)}`);
      }
      if (!clean.applied.includes('finance_0001_foundation') || !clean.applied.includes('finance_0002_payables')) {
        throw new Error('Temiz kurulum finans migration dosyalarını uygulamadı.');
      }
      console.log(`CLEAN_OK applied=${clean.applied.length}`);
    } catch (err) {
      cleanError = err;
      const probe = await connectTest(CLEAN_DB);
      try {
        const [failed] = await probe.query(
          "SELECT version, error_message FROM migration_runs WHERE status = 'failed' ORDER BY id DESC LIMIT 1"
        );
        console.log(`CLEAN_FAIL ${failed[0] ? failed[0].version : 'unknown'} ${failed[0] ? failed[0].error_message : err.message}`);
      } finally {
        await probe.end();
      }
    }

    await copySchema(app, UPGRADE_DB);
    const current = summarize(runMigrate(UPGRADE_DB).results);
    if (current.applied.includes('finance_0002_payables')) {
      throw new Error(`Uygulanmış finance_0002 yeniden işlendi: ${current.applied.join(', ')}`);
    }
    if (current.applied.length !== 1 || current.applied[0] !== 'finance_0004_customer_receivables') {
      throw new Error(`Mevcut şemadan yükseltme yalnız müşteri alacağı adımını uygulamalıydı: ${current.applied.join(', ') || '(boş)'}`);
    }
    const rerun = summarize(runMigrate(UPGRADE_DB).results);
    if (rerun.applied.length !== 0) {
      throw new Error(`Migration tekrarı yeniden uyguladı: ${rerun.applied.join(', ')}`);
    }
    console.log(`UPGRADE_FROM_CURRENT_SCHEMA_OK applied=${current.applied[0]} rerunSkipped=${rerun.counts.skipped}`);

    const hrBefore = await stripFinance(UPGRADE_DB);
    const upgraded = summarize(runMigrate(UPGRADE_DB).results);
    if (upgraded.applied.length !== 2
      || upgraded.applied[0] !== 'finance_0001_foundation'
      || upgraded.applied[1] !== 'finance_0002_payables') {
      throw new Error(`Finans öncesi yükseltme beklenen dosyaları uygulamadı: ${upgraded.applied.join(', ')}`);
    }
    const after = await connectTest(UPGRADE_DB);
    try {
      const [hrAfter] = await after.query(
        `SELECT version, executed_at FROM schema_migrations WHERE version LIKE 'hr\\_%' ORDER BY version`
      );
      if (hrAfter.length !== hrBefore.length) throw new Error('hr migration sayısı değişti.');
      for (let i = 0; i < hrBefore.length; i += 1) {
        const left = new Date(hrBefore[i].executed_at).toISOString();
        const right = new Date(hrAfter[i].executed_at).toISOString();
        if (hrBefore[i].version !== hrAfter[i].version || left !== right) {
          throw new Error(`hr migration yeniden işlendi: ${hrBefore[i].version}`);
        }
      }
      const [financeRow] = await after.query(
        "SELECT version FROM schema_migrations WHERE version = 'finance_0001_foundation'"
      );
      if (!financeRow.length) throw new Error('Yükseltme finans kaydını yazmadı.');
    } finally {
      await after.end();
    }
    console.log('UPGRADE_PRE_FINANCE_OK applied=finance_0001_foundation,finance_0002_payables');
    if (cleanError) {
      throw new Error(`Yükseltme tamam. Temiz kurulum ayrı kaldı: ${cleanError.message}`);
    }
  } finally {
    await app.end();
    await server.end();
  }
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
