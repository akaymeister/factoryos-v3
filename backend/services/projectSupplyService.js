'use strict';

const { query } = require('../config/db');
const { ProjectError, getProjectById } = require('./projectService');
const { money, sumMoney } = require('./projectFx');

async function projectSupply(projectId, { canViewPurchaseCost, canViewStockCost }) {
  const project = await getProjectById(projectId);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);

  const purchases = await query(
    `SELECT pol.id, pol.quantity, pol.unit_code, pol.line_status,
            pol.line_total_local, pol.line_total_reporting, pol.transaction_currency,
            po.order_no, po.status AS order_status,
            p.display_name,
            COALESCE(SUM(CASE WHEN gr.status <> 'cancelled' THEN gri.received_qty ELSE 0 END), 0) AS received_qty
     FROM purchase_order_lines pol
     INNER JOIN purchase_orders po ON po.id = pol.order_id
     INNER JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     INNER JOIN stock_products p ON p.id = pol.product_id
     LEFT JOIN goods_receipt_items gri ON gri.purchase_order_line_id = pol.id
     LEFT JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
     WHERE prl.project_id = :projectId
       AND po.status <> 'cancelled'
       AND pol.line_status = 'active'
     GROUP BY pol.id, pol.quantity, pol.unit_code, pol.line_status,
              pol.line_total_local, pol.line_total_reporting, pol.transaction_currency,
              po.order_no, po.status, p.display_name
     ORDER BY po.order_no, pol.id`,
    { projectId }
  );

  const issues = await query(
    `SELECT sm.id, sm.movement_no, sm.movement_type, sm.quantity, sm.unit_code, sm.warehouse_id, sm.movement_date,
            sm.cost_local, sm.cost_reporting, sm.cost_local_known, sm.cost_reporting_known,
            sm.cost_complete_local, sm.cost_complete_reporting, sm.cost_stale, sm.cost_review,
            sm.project_id AS stock_project_id,
            p.display_name, w.name AS warehouse_name, sp.project_name AS stock_project_name
     FROM stock_movements sm
     INNER JOIN stock_products p ON p.id = sm.product_id
     INNER JOIN stock_warehouses w ON w.id = sm.warehouse_id
     LEFT JOIN projects sp ON sp.id = sm.project_id
     WHERE sm.consumer_project_id = :projectId
       AND sm.movement_type IN ('PROJECT_ISSUE_OUT', 'PROJECT_RETURN_IN')
     ORDER BY sm.movement_date, sm.id`,
    { projectId }
  );
  let adjustments = [];
  try {
    adjustments = await query(
      `SELECT a.delta_local, a.delta_reporting, a.recorded_cost_local, a.recorded_cost_reporting,
              a.corrected_cost_local, a.corrected_cost_reporting, sm.movement_no, p.display_name, c.correction_key
       FROM stock_cost_adjustments a
       INNER JOIN stock_corrections c ON c.id = a.correction_id
       INNER JOIN stock_movements sm ON sm.id = a.movement_id
       INNER JOIN stock_products p ON p.id = sm.product_id
       WHERE a.consumer_project_id = :projectId AND c.status = 'applied'
       ORDER BY sm.id`,
      { projectId }
    );
  } catch (err) {
    if (!(err && err.code === 'ER_NO_SUCH_TABLE')) throw err;
  }
  // İade satırı tüketimi azaltır: miktar ve tutarlar eksi işaretle döner, toplamlar net tüketimdir.
  const signed = (row, value) => (value == null ? null : (row.movement_type === 'PROJECT_RETURN_IN' ? -Number(value) : Number(value)));
  for (const row of issues) {
    row.quantity = signed(row, row.quantity);
    row.cost_local = signed(row, row.cost_local);
    row.cost_reporting = signed(row, row.cost_reporting);
    row.cost_local_known = signed(row, row.cost_local_known);
    row.cost_reporting_known = signed(row, row.cost_reporting_known);
  }

  const priced = purchases.filter((row) => row.line_total_reporting != null);
  const finalReporting = (row) => Number(row.cost_complete_reporting) === 1 && Number(row.cost_stale || 0) === 0;
  const finalLocal = (row) => Number(row.cost_complete_local) === 1 && Number(row.cost_stale || 0) === 0;
  const knownAmount = (known, recorded) => (known != null ? Number(known) : (recorded != null ? Number(recorded) : null));
  const reportingIncomplete = issues.some((row) => !finalReporting(row));
  const localIncomplete = issues.some((row) => !finalLocal(row));
  const knownReportingValues = issues
    .map((row) => knownAmount(row.cost_reporting_known, row.cost_reporting))
    .filter((value) => value != null);
  return {
    purchases: purchases.map((row) => ({
      orderNo: row.order_no,
      product: row.display_name,
      quantity: Number(row.quantity),
      receivedQty: Number(row.received_qty || 0),
      unit: row.unit_code,
      amountLocal: canViewPurchaseCost && row.line_total_local != null ? Number(row.line_total_local) : null,
      amountReporting: canViewPurchaseCost && row.line_total_reporting != null ? Number(row.line_total_reporting) : null,
      currency: row.transaction_currency
    })),
    purchaseTotalLocal: canViewPurchaseCost ? sumMoney(priced.map((row) => row.line_total_local)) : null,
    purchaseTotalReporting: canViewPurchaseCost ? sumMoney(priced.map((row) => row.line_total_reporting)) : null,
    purchaseUnpricedLines: purchases.filter((row) => row.line_total_reporting == null).length,
    issues: issues.map((row) => ({
      movementNo: row.movement_no,
      movementType: row.movement_type,
      product: row.display_name,
      warehouse: row.warehouse_name,
      stockSource: row.stock_project_id == null
        ? 'factory'
        : (Number(row.stock_project_id) === Number(projectId) ? 'own' : 'project'),
      stockProjectName: row.stock_project_name || null,
      quantity: Number(row.quantity),
      unit: row.unit_code,
      date: row.movement_date instanceof Date ? row.movement_date.toISOString().slice(0, 10) : String(row.movement_date).slice(0, 10),
      costLocal: canViewStockCost && finalLocal(row) && row.cost_local != null ? Number(row.cost_local) : null,
      costReporting: canViewStockCost && finalReporting(row) && row.cost_reporting != null ? Number(row.cost_reporting) : null,
      costKnownLocal: canViewStockCost ? knownAmount(row.cost_local_known, row.cost_local) : null,
      costKnownReporting: canViewStockCost ? knownAmount(row.cost_reporting_known, row.cost_reporting) : null,
      costCompleteLocal: finalLocal(row),
      costCompleteReporting: finalReporting(row),
      costStale: Number(row.cost_stale) === 1,
      costReview: row.cost_review || null,
      costRecorded: finalReporting(row)
    })),
    consumptionTotalLocal: canViewStockCost && !localIncomplete
      ? sumMoney([...issues.filter(finalLocal).map((row) => row.cost_local), ...adjustments.map((row) => row.delta_local)])
      : null,
    consumptionTotalReporting: canViewStockCost && !reportingIncomplete
      ? sumMoney([...issues.filter(finalReporting).map((row) => row.cost_reporting), ...adjustments.map((row) => row.delta_reporting)])
      : null,
    consumptionKnownReporting: canViewStockCost && knownReportingValues.length
      ? sumMoney([...knownReportingValues, ...adjustments.map((row) => row.delta_reporting)])
      : null,
    costAdjustments: canViewStockCost
      ? adjustments.map((row) => ({
        movementNo: row.movement_no,
        product: row.display_name,
        correctionKey: row.correction_key,
        recordedCostLocal: Number(row.recorded_cost_local),
        recordedCostReporting: Number(row.recorded_cost_reporting),
        correctedCostLocal: Number(row.corrected_cost_local),
        correctedCostReporting: Number(row.corrected_cost_reporting),
        deltaLocal: Number(row.delta_local),
        deltaReporting: Number(row.delta_reporting)
      }))
      : null,
    costAdjustmentTotalReporting: canViewStockCost && adjustments.length
      ? sumMoney(adjustments.map((row) => row.delta_reporting))
      : null,
    consumptionUncosted: issues.filter((row) => !finalReporting(row)).length,
    money
  };
}

module.exports = { projectSupply };
