'use strict';

const mysql = require('../node_modules/mysql2/promise');

const DB_NAME = 'factoryos_v3_test_20261020_smoke';

(async () => {
  const conn = await mysql.createConnection({
    host: '127.0.0.1',
    port: 3307,
    user: 'root',
    password: ''
  });
  try {
    const [rows] = await conn.query('SELECT @@port AS port, @@datadir AS datadir');
    const actual = rows[0];
    const normalized = String(actual.datadir || '').replace(/\\/g, '/');
    if (Number(actual.port) !== 3307 || !normalized.includes('/.smoke-test/mysql-data/')) {
      throw new Error('ISOLATION_GUARD_FAILED');
    }
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS ${DB_NAME} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await conn.query("CREATE USER IF NOT EXISTS 'factoryos_smoke'@'localhost' IDENTIFIED BY 'SmokeOnly_2026!'");
    await conn.query(
      `GRANT ALL PRIVILEGES ON ${DB_NAME}.* TO 'factoryos_smoke'@'localhost'`
    );
    console.log(JSON.stringify({
      isolationVerified: true,
      port: Number(actual.port),
      database: DB_NAME,
      dataDirUnderWorkspace: true
    }));
  } finally {
    await conn.end();
  }
})().catch((err) => {
  console.error(err.code || err.message);
  process.exit(1);
});
