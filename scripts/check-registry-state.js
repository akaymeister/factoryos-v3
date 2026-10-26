'use strict';
require('dotenv').config();
const { query } = require('../backend/config/db');

(async () => {
  const mods = await query(
    'SELECT module_key, is_active, is_visible, sort_order FROM erp_modules ORDER BY sort_order'
  );
  const stockPages = await query(
    `SELECT page_key, show_in_nav, is_active, is_visible, sort_order
     FROM erp_pages WHERE module_key = 'stock' ORDER BY sort_order`
  );
  const tables = await query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'stock_%'
     ORDER BY TABLE_NAME`
  );
  console.log('MODULES:', JSON.stringify(mods, null, 2));
  console.log('STOCK PAGES:', JSON.stringify(stockPages, null, 2));
  console.log('STOCK TABLES:', tables.map((t) => t.TABLE_NAME).join(', '));
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
