'use strict';

process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3307';
process.env.DB_USER = 'root';
process.env.DB_PASSWORD = '';
process.env.DB_NAME = 'factoryos_v3_test_20261020_smoke';

const { spawnSync } = require('child_process');
const mysql = require('../node_modules/mysql2/promise');

const DB_NAME = process.env.DB_NAME;

(async () => {
  const conn = await mysql.createConnection({
    host: '127.0.0.1',
    port: 3307,
    user: 'root',
    password: '',
    database: DB_NAME
  });
  const [rows] = await conn.query('SELECT DATABASE() AS db, @@port AS port, @@datadir AS datadir');
  const actual = rows[0];
  const datadir = String(actual.datadir || '').replace(/\\/g, '/');
  if (actual.db !== DB_NAME || Number(actual.port) !== 3307 || !datadir.includes('/.smoke-test/mysql-data/')) {
    throw new Error('ISOLATION_GUARD_FAILED');
  }
  if (actual.db === 'factoryos_v3') throw new Error('LIVE_DATABASE_REFUSED');
  await conn.end();

  const { runMigrations } = require('../backend/services/migrationRunner');
  const result = await runMigrations({ appliedBy: 'smoke-test-isolated' });
  const failed = result.results.filter((row) => row.status === 'failed');
  console.log(JSON.stringify({
    database: DB_NAME,
    port: 3307,
    applied: result.results.filter((row) => row.status === 'success').length,
    skipped: result.results.filter((row) => row.status === 'skipped').length,
    failed: failed.length
  }));
  if (failed.length) process.exit(1);

  const seed = spawnSync(process.execPath, ['scripts/run-seed.js'], {
    cwd: require('path').join(__dirname, '..'),
    env: process.env,
    encoding: 'utf8'
  });
  if (seed.stdout) process.stdout.write(seed.stdout);
  if (seed.stderr) process.stderr.write(seed.stderr);
  if (seed.status !== 0) process.exit(seed.status || 1);

  const { getPool } = require('../backend/config/db');
  const check = await getPool().query('SELECT DATABASE() AS db');
  if (check[0][0].db !== DB_NAME) throw new Error('SEED_TARGET_MISMATCH');
  await getPool().end();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
