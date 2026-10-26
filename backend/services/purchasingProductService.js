'use strict';

const { query } = require('../config/db');
const { PurchasingError } = require('./purchasingCommon');

function formatStockDisplay(qty, unitCode) {
  const n = Number(qty);
  if (!Number.isFinite(n)) return { text: '—' };
  const formatted = n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return { text: unitCode ? `${formatted} ${unitCode}` : formatted, quantity: n, unitCode };
}

async function listProductsForRequest({ warehouseId, subcategoryId }) {
  const wid = Number(warehouseId);
  if (!wid) throw new PurchasingError('VALIDATION', 'Depo zorunludur', 400);
  const sid = subcategoryId ? Number(subcategoryId) : null;
  if (!sid) throw new PurchasingError('VALIDATION', 'Alt kategori zorunludur', 400);

  const rows = await query(
    `SELECT p.id, p.product_code, p.display_name, p.material_name, p.unit_code, p.subcategory_id,
            COALESCE(psb.quantity, 0) AS stock_qty
     FROM stock_products p
     LEFT JOIN product_stock_balances psb
       ON psb.product_id = p.id AND psb.warehouse_id = :warehouseId
     WHERE p.is_active = 1
       AND p.warehouse_id = :warehouseId
       AND p.subcategory_id = :subcategoryId
     ORDER BY p.display_name, p.material_name`,
    { warehouseId: wid, subcategoryId: sid }
  );

  return {
    products: rows.map((row) => ({
      id: row.id,
      productCode: row.product_code,
      name: row.display_name || row.material_name,
      displayName: row.display_name || row.material_name,
      unitCode: row.unit_code,
      subcategoryId: row.subcategory_id,
      stockDisplay: formatStockDisplay(row.stock_qty, row.unit_code)
    }))
  };
}

async function previewNextRequestNo() {
  const { nextDocumentNo } = require('./purchasingCommon');
  const code = await nextDocumentNo('purchase_requests', 'request_no', 'PRQ');
  return { requestCode: code };
}

module.exports = {
  listProductsForRequest,
  previewNextRequestNo,
  formatStockDisplay
};
