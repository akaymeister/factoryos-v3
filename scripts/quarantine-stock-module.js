'use strict';

/**
 * Stok modülünü registry'de karantinaya alır (DB tablolarına dokunmaz).
 * Kullanım: node scripts/quarantine-stock-module.js
 */
require('dotenv').config();
const { query } = require('../backend/config/db');

async function main() {
  await query(`UPDATE erp_modules SET is_active = 0, is_visible = 0 WHERE module_key = 'stock'`);
  await query(
    `UPDATE erp_pages SET is_active = 0, is_visible = 0, show_in_nav = 0 WHERE module_key = 'stock'`
  );
  await query(
    `UPDATE erp_page_cards SET is_active = 0, is_visible = 0 WHERE module_key = 'stock'`
  );

  const mod = await query(
    `SELECT module_key, is_active, is_visible FROM erp_modules WHERE module_key = 'stock'`
  );
  const navPages = await query(
    `SELECT COUNT(*) AS c FROM erp_pages
     WHERE module_key = 'stock' AND is_active = 1 AND is_visible = 1 AND show_in_nav = 1`
  );

  console.log('[quarantine-stock] Modül durumu:', mod[0]);
  console.log('[quarantine-stock] Navda görünen stok sayfası:', navPages[0]?.c ?? 0);
  console.log('[quarantine-stock] Tamamlandı — /api/stock istekleri MODULE_INACTIVE (403) döner.');
}

main().catch((err) => {
  console.error('[quarantine-stock] HATA:', err.message);
  process.exit(1);
});
