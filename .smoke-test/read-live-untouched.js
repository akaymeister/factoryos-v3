'use strict';

require('dotenv').config();
const mysql = require('../node_modules/mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: '127.0.0.1',
    port: 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: 'factoryos_v3'
  });
  const [guard] = await conn.query('SELECT DATABASE() AS db, @@port AS port');
  const [projects] = await conn.query(
    "SELECT COUNT(*) AS total FROM projects WHERE project_name LIKE 'FIFO %'"
  );
  const [table] = await conn.query("SHOW TABLES LIKE 'stock_out_requests'");
  console.log(JSON.stringify({
    database: guard[0].db,
    port: Number(guard[0].port),
    fifoProjects: Number(projects[0].total),
    idempotencyTable: table.length
  }));
  await conn.end();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
