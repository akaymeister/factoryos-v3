'use strict';

/**
 * Salt okunur tespit sorgusu.
 * Mal kabul hareketinin projesi ile talep satırının projesi farklıysa satırı listeler.
 * Kayıt güncellemez. --apply ve --fix kabul edilmez.
 */

require('dotenv').config();

if (process.argv.includes('--apply') || process.argv.includes('--fix') || process.argv.includes('--update')) {
  console.error('Bu sorgu yalnız okur. Geçmiş kayıt düzeltmesi çalıştırılmaz.');
  process.exit(1);
}

const { query, getPool } = require('../backend/config/db');

const SQL = `
SELECT sm.id AS movement_id,
       sm.movement_no,
       sm.project_id AS movement_project_id,
       prl.project_id AS line_project_id,
       r.project_id AS header_project_id,
       pol.id AS order_line_id,
       gri.id AS receipt_item_id
FROM stock_movements sm
INNER JOIN goods_receipt_items gri ON gri.stock_movement_id = sm.id
INNER JOIN purchase_order_lines pol ON pol.id = gri.purchase_order_line_id
INNER JOIN purchase_orders po ON po.id = pol.order_id
INNER JOIN purchase_requests r ON r.id = po.request_id
LEFT JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
WHERE sm.movement_type = 'RECEIPT_IN'
  AND (
    prl.id IS NULL
    OR prl.project_id IS NULL
    OR sm.project_id IS NULL
    OR prl.project_id <> sm.project_id
    OR prl.project_id <> r.project_id
  )
ORDER BY sm.id
`;

async function main() {
  const rows = await query(SQL);
  console.log(JSON.stringify({ count: rows.length, rows }, null, 2));
  await getPool().end();
}

main().catch(async (err) => {
  console.error(err.message);
  try { await getPool().end(); } catch { /* ignore */ }
  process.exit(1);
});
