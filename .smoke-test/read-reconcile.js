'use strict';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3307';
process.env.DB_USER = 'root';
process.env.DB_PASSWORD = '';
process.env.DB_NAME = 'factoryos_v3_test_20261020_smoke';
const mysql = require('../node_modules/mysql2/promise');
(async () => {
  const conn = await mysql.createConnection({ host: '127.0.0.1', port: 3307, user: 'root', password: '', database: process.env.DB_NAME });
  const [guard] = await conn.query('SELECT DATABASE() AS db, @@port AS port, @@datadir AS datadir');
  const datadir = String(guard[0].datadir).replace(/\\/g, '/');
  if (guard[0].db !== process.env.DB_NAME || Number(guard[0].port) !== 3307 || !datadir.includes('/.smoke-test/mysql-data/')) throw new Error('ISOLATION');
  const [lines] = await conn.query(
    `SELECT sp.material_name, p.project_name, pol.quantity, pol.received_qty, pol.line_status
     FROM purchase_order_lines pol
     INNER JOIN stock_products sp ON sp.id = pol.product_id
     INNER JOIN purchase_orders o ON o.id = pol.order_id
     INNER JOIN purchase_requests r ON r.id = o.request_id
     INNER JOIN projects p ON p.id = r.project_id
     WHERE p.project_name LIKE 'TEST PROJE %'`
  );
  const [bills] = await conn.query("SELECT document_no, amount, status FROM finance_supplier_bills");
  console.log(JSON.stringify({ lines, bills }, null, 2));
  await conn.end();
})().catch((err) => { console.error(err.message); process.exit(1); });
