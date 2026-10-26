'use strict';

/**
 * finance_0002 yokken finans istekleri kurulum hatası verir.
 * Migration başlatmaz. Uygulama veritabanında çalışmaz.
 */

require('dotenv').config();

const host = process.env.DB_HOST || '';
const appDb = process.env.DB_NAME || '';
const testDb = process.env.FINANCE_TEST_DB || '';

function refuse(message) {
  console.error(message);
  process.exit(1);
}

if (!['localhost', '127.0.0.1'].includes(host)) refuse('Şema koruması durdu: DB_HOST localhost değil.');
if (!testDb || testDb === appDb || testDb === 'factoryos_v3' || !/^factoryos_v3_test_[a-z0-9_]+$/.test(testDb)) {
  refuse('Şema koruması durdu: FINANCE_TEST_DB geçersiz.');
}
if (String(process.env.DB_PORT || '3306') === '3306' || (process.env.DB_USER || '') === 'factoryos') {
  refuse('Şema koruması durdu: bağlantı uygulama MySQL örneğidir.');
}

process.env.DB_NAME = testDb;
process.env.PORT = process.env.PORT || '3097';
if (process.env.PORT === '3001') refuse('Bağlantı koruması durdu: 3001 geliştirme uygulamasının portudur.');
process.env.FACTORYOS_TEST_BASE_URL = `http://127.0.0.1:${process.env.PORT}`;

const assert = require('assert');
const { spawn } = require('child_process');
const { getPool, query } = require('../backend/config/db');
const { TestHttpClient, verifyFactoryOsTarget } = require('./lib/gate2a-http');

const LEAKS = ['SELECT', 'INSERT', 'finance_parties', 'result_kind', 'ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR', 'sqlMessage', 'Unknown column'];

function assertSafe(response, label) {
  assert.strictEqual(response.status, 503, `${label} ${response.status} ${JSON.stringify(response.data)}`);
  assert.strictEqual(response.data.error, 'FINANCE_SCHEMA_PENDING');
  assert.strictEqual(
    response.data.message,
    'Finans kurulumunun ikinci adımı eksik. Komut: npm run db:migrate. Bu istek migration başlatmaz.'
  );
  const blob = JSON.stringify(response.data);
  for (const needle of LEAKS) assert.strictEqual(blob.includes(needle), false, `${label} sızıntı: ${needle}`);
}

async function waitForHealth(port) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      await verifyFactoryOsTarget(`http://127.0.0.1:${port}`);
      return;
    } catch {
      /* sunucu henüz dinlemiyor veya FactoryOS değil */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Geçici finans sunucusu açılmadı.');
}

async function run() {
  const versions = (await query('SELECT version FROM schema_migrations ORDER BY version')).map((row) => row.version);
  if (!versions.includes('finance_0001_foundation')) throw new Error('finance_0001 yok.');
  if (versions.includes('finance_0002_payables')) throw new Error('finance_0002 zaten uygulanmış. Koruma testi bunu istemez.');
  const before = versions.join(',');

  const port = process.env.PORT;
  const child = spawn(process.execPath, ['backend/server.js'], {
    cwd: require('path').join(__dirname, '..'),
    env: {
      ...process.env,
      DB_NAME: testDb,
      PORT: port,
      REMOTE_ACCESS_ENABLED: 'false',
      FINANCE_TEST_HOOKS: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });

  try {
    await waitForHealth(port);
    const admin = new TestHttpClient();
    const login = await admin.post('/api/auth/login', { username: 'admin', password: '1234' });
    assert.strictEqual(login.status, 200, JSON.stringify(login.data));

    assertSafe(await admin.get('/api/finance/accounts'), 'accounts');
    assertSafe(await admin.post('/api/finance/parties', { name: 'Kurulum Cari', isSupplier: true }), 'parties');
    assertSafe(await admin.post('/api/finance/cash-in', {
      accountId: 1,
      amount: '1.00',
      documentDate: '2026-10-15',
      occurredOn: '2026-10-15',
      postingDate: '2026-10-15',
      reason: 'kurulum denemesi',
      idempotencyKey: 'schema-guard-must-not-write'
    }), 'cash-in');

    const after = (await query('SELECT version FROM schema_migrations ORDER BY version')).map((row) => row.version).join(',');
    assert.strictEqual(after, before, 'İstek migration başlattı.');
    const parties = await query(
      `SELECT COUNT(*) AS n FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_parties'`
    );
    assert.strictEqual(Number(parties[0].n), 0);
    if (/runMigrations|Migration tamamlandı/.test(log)) throw new Error('Sunucu günlüğü migration çalıştırdığını gösteriyor.');
    console.log('SCHEMA_GUARD_OK');
    await getPool().end();
  } finally {
    child.kill();
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).unref();
    }
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
