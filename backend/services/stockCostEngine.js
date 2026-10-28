'use strict';

const { query } = require('../config/db');
const { StockError } = require('./stockCommon');
const { getCurrencyCodes, computeLinePrices } = require('./purchasingCommon');

/**
 * FIFO CostEngine — backend only; frontend maliyet hesaplamaz.
 */
async function createCostLayer(conn, {
  productId,
  warehouseId,
  sourceMovementId,
  quantity,
  unitCode,
  unitCostTransaction = null,
  transactionCurrency = null,
  unitCostLocal = null,
  unitCostBase = null,
  fxRateToLocal = null,
  fxRateToBase = null,
  pendingCost = false
}) {
  const [result] = await conn.query(
    `INSERT INTO stock_cost_layers (
      product_id, warehouse_id, source_movement_id,
      quantity_original, quantity_remaining, unit_code,
      unit_cost_transaction, transaction_currency,
      unit_cost_local, unit_cost_base,
      fx_rate_to_local, fx_rate_to_base, pending_cost
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      productId,
      warehouseId,
      sourceMovementId,
      quantity,
      quantity,
      unitCode,
      unitCostTransaction,
      transactionCurrency,
      unitCostLocal,
      unitCostBase,
      fxRateToLocal,
      fxRateToBase,
      pendingCost ? 1 : 0
    ]
  );
  return result.insertId;
}

async function consumeFifoLayers(conn, { productId, warehouseId, quantity, unitCode, sourceProjectId }) {
  if (sourceProjectId === undefined) {
    throw new StockError('VALIDATION', 'Stok kaynağı seçilmeden katman tüketilemez', 400);
  }
  const ownerId = sourceProjectId == null ? null : Number(sourceProjectId);
  const [layers] = await conn.query(
    `SELECT scl.id, scl.quantity_remaining, scl.unit_code,
            scl.unit_cost_transaction, scl.unit_cost_local, scl.unit_cost_base,
            scl.transaction_currency, scl.pending_cost
     FROM stock_cost_layers scl
     INNER JOIN stock_movements src ON src.id = scl.source_movement_id
     WHERE scl.product_id = ? AND scl.warehouse_id = ? AND scl.quantity_remaining > 0
       AND src.project_id <=> ?
     ORDER BY scl.created_at ASC, scl.id ASC
     FOR UPDATE`,
    [productId, warehouseId, ownerId]
  );

  let remaining = quantity;
  const consumptions = [];
  let localKnown = 0;
  let reportingKnown = 0;
  let sawLocal = false;
  let sawReporting = false;
  let missingLocal = 0;
  let missingReporting = 0;

  for (const layer of layers) {
    if (remaining <= 0) break;
    if (layer.unit_code !== unitCode) continue;
    const take = Math.min(remaining, Number(layer.quantity_remaining));
    if (take <= 0) continue;

    const newRemaining = Number(layer.quantity_remaining) - take;
    await conn.query(`UPDATE stock_cost_layers SET quantity_remaining = ? WHERE id = ?`, [
      newRemaining,
      layer.id
    ]);

    const unitLocal = layer.unit_cost_local == null ? null : Number(layer.unit_cost_local);
    const unitReporting = layer.unit_cost_base == null ? null : Number(layer.unit_cost_base);
    consumptions.push({
      layerId: layer.id,
      quantity: take,
      unitCostLocal: unitLocal,
      unitCostReporting: unitReporting
    });
    remaining -= take;

    if (unitLocal == null) missingLocal += take;
    else {
      localKnown += take * unitLocal;
      sawLocal = true;
    }
    if (unitReporting == null) missingReporting += take;
    else {
      reportingKnown += take * unitReporting;
      sawReporting = true;
    }
  }

  if (remaining > 0.000001) {
    throw new StockError('INSUFFICIENT_STOCK', 'Seçilen stok kaynağında FIFO katmanı yetersiz', 409);
  }

  const localComplete = missingLocal <= 0.000001;
  const reportingComplete = missingReporting <= 0.000001;
  return {
    consumptions,
    localKnown: sawLocal ? localKnown : null,
    reportingKnown: sawReporting ? reportingKnown : null,
    uncostedQtyLocal: missingLocal,
    uncostedQtyReporting: missingReporting,
    localComplete,
    reportingComplete,
    totalCostLocal: localComplete ? (sawLocal ? localKnown : 0) : null,
    totalCostBase: reportingComplete ? (sawReporting ? reportingKnown : 0) : null
  };
}

async function costDatesForPurchaseLines(lineIds) {
  const ids = [...new Set((lineIds || []).map(Number).filter((id) => id > 0))];
  if (!ids.length) return [];
  const rows = await query(
    `SELECT DISTINCT DATE_FORMAT(sm.movement_date, '%Y-%m-%d') AS day
     FROM goods_receipt_items gri
     INNER JOIN stock_cost_layers scl ON scl.source_movement_id = gri.stock_movement_id
     INNER JOIN stock_movements sm ON sm.id = gri.stock_movement_id
     WHERE gri.purchase_order_line_id IN (${ids.map(() => '?').join(',')})
     UNION
     SELECT DISTINCT DATE_FORMAT(sm.movement_date, '%Y-%m-%d') AS day
     FROM goods_receipt_items gri
     INNER JOIN stock_cost_layers scl ON scl.source_movement_id = gri.stock_movement_id
     INNER JOIN stock_cost_consumptions scc ON scc.layer_id = scl.id
     INNER JOIN stock_movements sm ON sm.id = scc.movement_id
     WHERE gri.purchase_order_line_id IN (${ids.map(() => '?').join(',')})`,
    [...ids, ...ids]
  );
  return rows.map((row) => row.day).filter(Boolean);
}

/**
 * Satınalma satırındaki fiyatı, o satırdan yapılmış mal kabul katmanlarına yazar.
 * Fiyat sonradan girildiyse bekleyen katmanlar da güncellenir.
 */
async function syncPurchaseCostsToStock(orderId) {
  const currencies = await getCurrencyCodes();
  const lines = await query(
    `SELECT id, quantity, transaction_currency, unit_price_transaction,
            fx_rate_to_local, fx_rate_to_reporting
     FROM purchase_order_lines
     WHERE order_id = :orderId AND line_status = 'active'`,
    { orderId }
  );
  for (const line of lines) {
    if (line.unit_price_transaction == null) continue;
    const computed = computeLinePrices({
      quantity: line.quantity,
      unit_price_transaction: line.unit_price_transaction,
      transaction_currency: line.transaction_currency,
      fx_rate_to_local: line.fx_rate_to_local,
      fx_rate_to_reporting: line.fx_rate_to_reporting
    }, currencies);
    await query(
      `UPDATE purchase_order_lines
       SET fx_rate_to_local = :fxLocal,
           fx_rate_to_reporting = :fxReporting,
           unit_price_local = :unitLocal,
           unit_price_reporting = :unitReporting,
           line_total_local = :lineTotalLocal,
           line_total_reporting = :lineTotalReporting
       WHERE id = :id`,
      {
        id: line.id,
        fxLocal: computed.fx_rate_to_local,
        fxReporting: computed.fx_rate_to_reporting,
        unitLocal: computed.unit_price_local,
        unitReporting: computed.unit_price_reporting,
        lineTotalLocal: computed.line_total_local,
        lineTotalReporting: computed.line_total_reporting
      }
    );
  }

  await query(
    `UPDATE stock_movements sm
     INNER JOIN stock_cost_consumptions scc ON scc.movement_id = sm.id
     INNER JOIN stock_cost_layers scl ON scl.id = scc.layer_id
     INNER JOIN goods_receipt_items gri ON gri.stock_movement_id = scl.source_movement_id
     INNER JOIN purchase_order_lines pol ON pol.id = gri.purchase_order_line_id
     SET sm.cost_stale = 1,
         sm.cost_review = CASE
           WHEN sm.cost_review = 'price_changed' THEN 'price_changed'
           WHEN (scc.unit_cost_local_snapshot IS NOT NULL AND ABS(scc.unit_cost_local_snapshot - pol.unit_price_local) > 0.0000005)
             OR (scc.unit_cost_reporting_snapshot IS NOT NULL AND pol.unit_price_reporting IS NOT NULL
                 AND ABS(scc.unit_cost_reporting_snapshot - pol.unit_price_reporting) > 0.0000005)
             OR (scl.unit_cost_local IS NOT NULL AND ABS(scl.unit_cost_local - pol.unit_price_local) > 0.0000005)
             OR (scl.unit_cost_base IS NOT NULL AND pol.unit_price_reporting IS NOT NULL
                 AND ABS(scl.unit_cost_base - pol.unit_price_reporting) > 0.0000005)
           THEN 'price_changed'
           ELSE 'first_price'
         END
     WHERE pol.order_id = :orderId
       AND pol.line_status = 'active'
       AND pol.unit_price_local IS NOT NULL
       AND (
         (scc.unit_cost_local_snapshot IS NULL AND scl.unit_cost_local IS NULL)
         OR (scc.unit_cost_reporting_snapshot IS NULL AND scl.unit_cost_base IS NULL)
         OR (scl.unit_cost_local IS NOT NULL AND ABS(scl.unit_cost_local - pol.unit_price_local) > 0.0000005)
         OR (pol.unit_price_reporting IS NOT NULL AND scl.unit_cost_base IS NOT NULL AND ABS(scl.unit_cost_base - pol.unit_price_reporting) > 0.0000005)
         OR (scc.unit_cost_local_snapshot IS NOT NULL AND ABS(scc.unit_cost_local_snapshot - pol.unit_price_local) > 0.0000005)
         OR (scc.unit_cost_reporting_snapshot IS NOT NULL AND pol.unit_price_reporting IS NOT NULL
             AND ABS(scc.unit_cost_reporting_snapshot - pol.unit_price_reporting) > 0.0000005)
       )`,
    { orderId }
  );

  await query(
    `UPDATE stock_cost_layers scl
     INNER JOIN goods_receipt_items gri ON gri.stock_movement_id = scl.source_movement_id
     INNER JOIN purchase_order_lines pol ON pol.id = gri.purchase_order_line_id
     SET scl.unit_cost_transaction = pol.unit_price_transaction,
         scl.transaction_currency = pol.transaction_currency,
         scl.unit_cost_local = pol.unit_price_local,
         scl.unit_cost_base = pol.unit_price_reporting,
         scl.fx_rate_to_local = pol.fx_rate_to_local,
         scl.fx_rate_to_base = pol.fx_rate_to_reporting,
         scl.pending_cost = 0
     WHERE pol.order_id = :orderId
       AND pol.line_status = 'active'
       AND pol.unit_price_local IS NOT NULL`,
    { orderId }
  );
}

module.exports = {
  createCostLayer,
  consumeFifoLayers,
  syncPurchaseCostsToStock,
  costDatesForPurchaseLines
};
