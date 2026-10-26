'use strict';

/**
 * Maliyeti boş kalmış eski PROJECT_ISSUE_OUT hareketlerini FIFO katmanlarını
 * kronolojik sırayla yeniden oynatarak doldurur.
 * Oynatma sonucu katmanların bugünkü kalan miktarıyla tutmazsa o ürün/depo atlanır.
 * Varsayılan kuru çalıştırmadır; yazmak için --apply.
 */
const { query, getPool } = require('../backend/config/db');

const EPS = 0.000001;
const apply = process.argv.includes('--apply');

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

(async () => {
  const groups = await query(
    `SELECT DISTINCT product_id, warehouse_id, unit_code
     FROM stock_movements
     WHERE movement_type = 'PROJECT_ISSUE_OUT' AND cost_local IS NULL AND cost_reporting IS NULL`
  );
  const report = [];

  for (const group of groups) {
    const layers = await query(
      `SELECT id, quantity_original, quantity_remaining, unit_cost_local, unit_cost_base, created_at
       FROM stock_cost_layers
       WHERE product_id = :productId AND warehouse_id = :warehouseId AND unit_code = :unitCode
       ORDER BY created_at ASC, id ASC`,
      { productId: group.product_id, warehouseId: group.warehouse_id, unitCode: group.unit_code }
    );
    const outs = await query(
      `SELECT id, movement_no, quantity, cost_local, cost_reporting, created_at
       FROM stock_movements
       WHERE product_id = :productId AND warehouse_id = :warehouseId AND unit_code = :unitCode
         AND movement_type = 'PROJECT_ISSUE_OUT'
       ORDER BY created_at ASC, id ASC`,
      { productId: group.product_id, warehouseId: group.warehouse_id, unitCode: group.unit_code }
    );

    const state = layers.map((layer) => ({ ...layer, left: Number(layer.quantity_original) }));
    const fills = [];
    let failed = null;

    for (const out of outs) {
      let need = Number(out.quantity);
      let local = 0;
      let base = 0;
      let hasLocal = false;
      let hasBase = false;
      for (const layer of state) {
        if (need <= EPS) break;
        if (new Date(layer.created_at) > new Date(out.created_at)) break;
        const take = Math.min(need, layer.left);
        if (take <= EPS) continue;
        layer.left -= take;
        need -= take;
        if (layer.unit_cost_local != null) {
          local += take * Number(layer.unit_cost_local);
          hasLocal = true;
        }
        if (layer.unit_cost_base != null) {
          base += take * Number(layer.unit_cost_base);
          hasBase = true;
        }
      }
      if (need > EPS) {
        failed = `${out.movement_no}: katman yetmedi`;
        break;
      }
      if (out.cost_local == null && out.cost_reporting == null) {
        fills.push({
          id: out.id,
          movementNo: out.movement_no,
          costLocal: hasLocal ? round6(local) : null,
          costReporting: hasBase ? round6(base) : null
        });
      }
    }

    if (!failed) {
      const drift = state.find((layer) => Math.abs(layer.left - Number(layer.quantity_remaining)) > EPS);
      if (drift) failed = `katman ${drift.id} kalan ${drift.quantity_remaining}, oynatma ${round6(drift.left)}`;
    }

    if (failed) {
      report.push({ productId: group.product_id, warehouseId: group.warehouse_id, skipped: failed });
      continue;
    }

    for (const fill of fills) {
      if (fill.costLocal == null && fill.costReporting == null) {
        report.push({ ...fill, skipped: 'katmanda birim maliyet yok' });
        continue;
      }
      if (apply) {
        await query(
          `UPDATE stock_movements SET cost_local = :costLocal, cost_reporting = :costReporting
           WHERE id = :id AND cost_local IS NULL AND cost_reporting IS NULL`,
          fill
        );
      }
      report.push({ ...fill, written: apply });
    }
  }

  console.log(JSON.stringify(report, null, 1));
  await getPool().end();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
