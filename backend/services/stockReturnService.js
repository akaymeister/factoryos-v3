'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../config/db');
const { StockError, nextSequence, parseQty, getUserWarehouseScopeIds, warehouseScopeSql } = require('./stockCommon');
const { getCurrencyCodes } = require('./purchasingCommon');
const { assertWarehouseAccess } = require('./stockWarehouseService');
const { adjustBalance } = require('./stockBalanceService');
const { claimStockOutRequest, parseIdempotencyKey } = require('./stockOutService');

const QTY_EPS = 0.000001;

function round6(value) {
  return Math.round(Number(value) * 1e6) / 1e6;
}

function returnFingerprint(movementId, quantity, notes) {
  return crypto.createHash('sha256').update(JSON.stringify({
    kind: 'project_issue_return',
    movementId,
    quantity,
    notes
  })).digest('hex');
}

/** Çıkışın katman detayı düzeltmeyle kurulmuş veya maliyetine tarihsel fark yazılmışsa true. */
async function historyCorrected(conn, movementId) {
  try {
    const [rows] = await conn.query(
      `SELECT (SELECT COUNT(*) FROM stock_cost_consumptions WHERE movement_id = ? AND correction_id IS NOT NULL) AS rebuilt,
              (SELECT COUNT(*) FROM stock_cost_adjustments WHERE movement_id = ?) AS adjusted`,
      [movementId, movementId]
    );
    return Number(rows[0].rebuilt) > 0 || Number(rows[0].adjusted) > 0;
  } catch (err) {
    if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) return false;
    throw err;
  }
}

/**
 * Projeye yapılmış stok çıkışını depoya iade eder.
 * Miktar, çıkışın tükettiği FIFO katmanlarına son tüketilenden başlayarak geri yazılır; maliyet çıkıştaki
 * birim maliyet anlık görüntüsüdür. Satınalma, fatura veya tedarikçi borcu oluşturmaz.
 */
async function createIssueReturn(userId, body, idempotencyKey) {
  const key = parseIdempotencyKey(idempotencyKey);
  if (!key) throw new StockError('VALIDATION', 'İade için işlem anahtarı zorunludur', 400);
  const movementId = Number(body?.movementId ?? body?.movement_id);
  if (!Number.isInteger(movementId) || movementId <= 0) {
    throw new StockError('VALIDATION', 'İade edilecek çıkış hareketi seçilmelidir', 400);
  }
  const quantity = parseQty(body?.quantity);
  const notesRaw = body?.notes;
  const notes = notesRaw == null || String(notesRaw).trim() === '' ? null : String(notesRaw).trim();
  const hash = returnFingerprint(movementId, quantity, notes);

  return withTransaction(async (conn) => {
    const replay = await claimStockOutRequest(conn, userId, key, hash);
    if (replay) return { replayed: true, payload: replay };

    const [issueRows] = await conn.query(
      `SELECT id, movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
              project_id, consumer_project_id, cost_stale
       FROM stock_movements WHERE id = ? FOR UPDATE`,
      [movementId]
    );
    const issue = issueRows[0];
    if (!issue) throw new StockError('NOT_FOUND', 'Çıkış hareketi bulunamadı', 404);
    if (issue.movement_type !== 'PROJECT_ISSUE_OUT' || issue.consumer_project_id == null) {
      throw new StockError('RETURN_NOT_ISSUE', 'Yalnız projeye yapılmış stok çıkışı iade edilebilir', 409);
    }
    await assertWarehouseAccess(userId, issue.warehouse_id);

    await conn.query(
      `SELECT id FROM product_stock_balances
       WHERE product_id = ? AND warehouse_id = ? AND unit_code = ?
       FOR UPDATE`,
      [issue.product_id, issue.warehouse_id, issue.unit_code]
    );
    const [consumptions] = await conn.query(
      `SELECT id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot
       FROM stock_cost_consumptions
       WHERE movement_id = ?
       ORDER BY id DESC
       FOR UPDATE`,
      [movementId]
    );
    const traced = consumptions.reduce((sum, row) => sum + Number(row.quantity), 0);
    if (!consumptions.length || Math.abs(traced - Number(issue.quantity)) > QTY_EPS) {
      throw new StockError(
        'RETURN_SOURCE_UNTRACEABLE',
        'Çıkışın FIFO katman detayı eksik; iade kaynağı belirlenemiyor',
        409
      );
    }
    if (await historyCorrected(conn, movementId)) {
      throw new StockError(
        'RETURN_HISTORY_CORRECTED',
        'Bu çıkış tarihsel FIFO düzeltmesine konu; iade katmanı ve maliyeti kesin değil. Ayrı onay gerekir.',
        409
      );
    }

    const [returnedRows] = await conn.query(
      `SELECT consumption_id, COALESCE(SUM(quantity), 0) AS qty
       FROM stock_cost_returns
       WHERE consumption_id IN (?)
       GROUP BY consumption_id`,
      [consumptions.map((row) => row.id)]
    );
    const returnedBy = new Map(returnedRows.map((row) => [Number(row.consumption_id), Number(row.qty)]));
    const alreadyReturned = [...returnedBy.values()].reduce((sum, qty) => sum + qty, 0);
    const openQty = round6(Number(issue.quantity) - alreadyReturned);
    if (quantity > openQty + QTY_EPS) {
      throw new StockError('RETURN_EXCEEDS', 'İade miktarı çıkışın iade edilmemiş miktarını aşamaz', 409);
    }

    let remaining = quantity;
    const lines = [];
    for (const row of consumptions) {
      if (remaining <= QTY_EPS) break;
      const open = round6(Number(row.quantity) - (returnedBy.get(Number(row.id)) || 0));
      if (open <= QTY_EPS) continue;
      const take = round6(Math.min(remaining, open));
      lines.push({
        consumptionId: Number(row.id),
        layerId: Number(row.layer_id),
        quantity: take,
        unitCostLocal: row.unit_cost_local_snapshot == null ? null : Number(row.unit_cost_local_snapshot),
        unitCostReporting: row.unit_cost_reporting_snapshot == null ? null : Number(row.unit_cost_reporting_snapshot)
      });
      remaining = round6(remaining - take);
    }
    if (remaining > QTY_EPS) {
      throw new StockError('RETURN_EXCEEDS', 'İade miktarı çıkışın iade edilmemiş miktarını aşamaz', 409);
    }

    let localKnown = 0;
    let reportingKnown = 0;
    let missingLocal = 0;
    let missingReporting = 0;
    for (const line of lines) {
      const [upd] = await conn.query(
        `UPDATE stock_cost_layers
         SET quantity_remaining = quantity_remaining + ?
         WHERE id = ? AND quantity_remaining + ? <= quantity_original + 0.000001`,
        [line.quantity, line.layerId, line.quantity]
      );
      if (upd.affectedRows !== 1) {
        throw new StockError('RETURN_LAYER_MISMATCH', 'İade katmanın ilk miktarını aşıyor', 409);
      }
      if (line.unitCostLocal == null) missingLocal += line.quantity;
      else localKnown += line.quantity * line.unitCostLocal;
      if (line.unitCostReporting == null) missingReporting += line.quantity;
      else reportingKnown += line.quantity * line.unitCostReporting;
    }
    const localComplete = missingLocal <= QTY_EPS;
    const reportingComplete = missingReporting <= QTY_EPS;
    const costLocal = localComplete ? round6(localKnown) : null;
    const costReporting = reportingComplete ? round6(reportingKnown) : null;

    const movementNo = await nextSequence(conn, 'stock_movements', 'movement_no', 'MOV', 6);
    const [mov] = await conn.query(
      `INSERT INTO stock_movements (
        movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
        project_id, consumer_project_id, return_of_movement_id, source_type, source_id, movement_date, notes,
        cost_local, cost_reporting, cost_local_known, cost_reporting_known,
        uncosted_qty_local, uncosted_qty_reporting, cost_complete_local, cost_complete_reporting,
        cost_stale, created_by
      ) VALUES (?, 'PROJECT_RETURN_IN', ?, ?, ?, ?, ?, ?, ?, 'stock_movement', ?, CURDATE(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        movementNo,
        issue.product_id,
        issue.warehouse_id,
        quantity,
        issue.unit_code,
        issue.project_id,
        issue.consumer_project_id,
        movementId,
        movementId,
        notes,
        costLocal,
        costReporting,
        lines.some((l) => l.unitCostLocal != null) ? round6(localKnown) : null,
        lines.some((l) => l.unitCostReporting != null) ? round6(reportingKnown) : null,
        round6(missingLocal),
        round6(missingReporting),
        localComplete ? 1 : 0,
        reportingComplete ? 1 : 0,
        Number(issue.cost_stale) === 1 ? 1 : 0,
        userId
      ]
    );
    for (const line of lines) {
      await conn.query(
        `INSERT INTO stock_cost_returns (
          return_movement_id, consumption_id, layer_id, quantity,
          unit_cost_local_snapshot, unit_cost_reporting_snapshot
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [mov.insertId, line.consumptionId, line.layerId, line.quantity, line.unitCostLocal, line.unitCostReporting]
      );
    }
    await adjustBalance(conn, issue.product_id, issue.warehouse_id, issue.unit_code, quantity);

    const payload = {
      movement: { movementId: mov.insertId, movementNo },
      returnOf: { movementId, movementNo: issue.movement_no },
      quantity,
      remainingReturnable: round6(openQty - quantity),
      costLocal,
      costReporting,
      layers: lines.map((line) => ({ layerId: line.layerId, quantity: line.quantity }))
    };
    await conn.query(
      `UPDATE stock_out_requests
       SET http_status = 201, response_json = ?
       WHERE user_id = ? AND idempotency_key = ?`,
      [JSON.stringify(payload), userId, key]
    );
    return { replayed: false, payload };
  });
}

async function optionalQuery(sql, params) {
  try {
    return await query(sql, params);
  } catch (err) {
    if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) return [];
    throw err;
  }
}

function sourceType(row) {
  if (row.project_id == null) return 'factory';
  return Number(row.project_id) === Number(row.consumer_project_id) ? 'own' : 'project';
}

/**
 * İade ekranı listesi: projeye yapılmış çıkışlar, iade edilen ve iade edilebilir miktar, FIFO katman detayı.
 * Maliyet alanları yalnız stock.cost.view yetkisiyle döner.
 */
async function listReturnableIssues(userId, { projectId = null, status = 'open', limit = 100 } = {}, canViewCost = false) {
  const scope = warehouseScopeSql('sm', await getUserWarehouseScopeIds(userId));
  const maxRows = Math.min(Math.max(Math.floor(Number(limit)) || 100, 1), 500);
  const params = { ...scope.params };
  let projectSql = '';
  if (projectId) {
    projectSql = ' AND sm.consumer_project_id = :projectId';
    params.projectId = Number(projectId);
  }
  const issues = await query(
    `SELECT sm.id, sm.movement_no, sm.movement_date, sm.product_id, sm.warehouse_id, sm.quantity, sm.unit_code,
            sm.project_id, sm.consumer_project_id, sm.cost_local, sm.cost_reporting, sm.notes,
            sp.product_code, sp.display_name, w.name AS warehouse_name,
            cp.project_code AS consumer_code, cp.project_name AS consumer_name,
            spj.project_code AS source_code, spj.project_name AS source_name
     FROM stock_movements sm
     INNER JOIN stock_products sp ON sp.id = sm.product_id
     INNER JOIN stock_warehouses w ON w.id = sm.warehouse_id
     LEFT JOIN projects cp ON cp.id = sm.consumer_project_id
     LEFT JOIN projects spj ON spj.id = sm.project_id
     WHERE sm.movement_type = 'PROJECT_ISSUE_OUT' AND sm.consumer_project_id IS NOT NULL${projectSql}${scope.sql}
     ORDER BY sm.id DESC${status === 'all' ? ` LIMIT ${maxRows}` : ''}`,
    params
  );
  const ids = issues.map((row) => Number(row.id));
  const consumptions = ids.length
    ? await query(
      `SELECT id, movement_id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot
       FROM stock_cost_consumptions WHERE movement_id IN (:ids) ORDER BY id`,
      { ids }
    )
    : [];
  const consIds = consumptions.map((row) => Number(row.id));
  const returned = consIds.length
    ? await optionalQuery(
      `SELECT consumption_id, SUM(quantity) AS qty FROM stock_cost_returns WHERE consumption_id IN (:consIds) GROUP BY consumption_id`,
      { consIds }
    )
    : [];
  const corrected = ids.length
    ? await optionalQuery(
      `SELECT movement_id FROM stock_cost_consumptions WHERE movement_id IN (:ids) AND correction_id IS NOT NULL
       UNION SELECT movement_id FROM stock_cost_adjustments WHERE movement_id IN (:ids)`,
      { ids }
    )
    : [];
  const returnedBy = new Map(returned.map((row) => [Number(row.consumption_id), Number(row.qty)]));
  const correctedIds = new Set(corrected.map((row) => Number(row.movement_id)));
  const consBy = new Map();
  for (const row of consumptions) {
    const list = consBy.get(Number(row.movement_id)) || [];
    list.push(row);
    consBy.set(Number(row.movement_id), list);
  }

  const items = issues.map((row) => {
    const cons = consBy.get(Number(row.id)) || [];
    const issued = Number(row.quantity);
    const traced = cons.reduce((sum, c) => sum + Number(c.quantity), 0);
    const returnedQty = round6(cons.reduce((sum, c) => sum + (returnedBy.get(Number(c.id)) || 0), 0));
    let blockedReason = null;
    if (!cons.length || Math.abs(traced - issued) > QTY_EPS) blockedReason = 'untraceable';
    else if (correctedIds.has(Number(row.id))) blockedReason = 'history_corrected';
    const cost = (value) => (canViewCost && value != null ? Number(value) : null);
    return {
      movementId: Number(row.id),
      movementNo: row.movement_no,
      movementDate: row.movement_date instanceof Date ? row.movement_date.toISOString().slice(0, 10) : String(row.movement_date).slice(0, 10),
      productId: Number(row.product_id),
      productCode: row.product_code,
      productName: row.display_name,
      warehouseId: Number(row.warehouse_id),
      warehouseName: row.warehouse_name,
      unitCode: row.unit_code,
      consumerProjectId: Number(row.consumer_project_id),
      consumerProjectCode: row.consumer_code,
      consumerProjectName: row.consumer_name,
      sourceType: sourceType(row),
      sourceProjectId: row.project_id == null ? null : Number(row.project_id),
      sourceProjectCode: row.source_code || null,
      sourceProjectName: row.source_name || null,
      issuedQty: issued,
      returnedQty,
      returnableQty: blockedReason ? 0 : round6(issued - returnedQty),
      blockedReason,
      notes: row.notes || null,
      costLocal: cost(row.cost_local),
      costReporting: cost(row.cost_reporting),
      layers: cons.map((c) => {
        const back = returnedBy.get(Number(c.id)) || 0;
        return {
          layerId: Number(c.layer_id),
          quantity: Number(c.quantity),
          returnedQty: back,
          openQty: round6(Number(c.quantity) - back),
          unitCostLocal: cost(c.unit_cost_local_snapshot),
          unitCostReporting: cost(c.unit_cost_reporting_snapshot)
        };
      })
    };
  });

  const returnsParams = { ...scope.params };
  let returnsProject = '';
  if (projectId) {
    returnsProject = ' AND sm.consumer_project_id = :projectId';
    returnsParams.projectId = Number(projectId);
  }
  const history = await optionalQuery(
    `SELECT sm.id, sm.movement_no, sm.movement_date, sm.quantity, sm.unit_code, sm.cost_local, sm.cost_reporting, sm.notes,
            sm.return_of_movement_id, o.movement_no AS return_of_no, sp.display_name,
            cp.project_code AS consumer_code, cp.project_name AS consumer_name, u.full_name AS created_by_name
     FROM stock_movements sm
     INNER JOIN stock_movements o ON o.id = sm.return_of_movement_id
     INNER JOIN stock_products sp ON sp.id = sm.product_id
     LEFT JOIN projects cp ON cp.id = sm.consumer_project_id
     LEFT JOIN users u ON u.id = sm.created_by
     WHERE sm.movement_type = 'PROJECT_RETURN_IN'${returnsProject}${scope.sql}
     ORDER BY sm.id DESC
     LIMIT 50`,
    returnsParams
  );
  const codes = await getCurrencyCodes();
  return {
    localCurrencyCode: codes.localCurrencyCode || null,
    reportingCurrencyCode: codes.reportingCurrencyCode || null,
    canViewCost,
    issues: status === 'all' ? items : items.filter((item) => item.returnableQty > QTY_EPS).slice(0, maxRows),
    returns: history.map((row) => ({
      movementId: Number(row.id),
      movementNo: row.movement_no,
      movementDate: row.movement_date instanceof Date ? row.movement_date.toISOString().slice(0, 10) : String(row.movement_date).slice(0, 10),
      returnOfMovementId: Number(row.return_of_movement_id),
      returnOfMovementNo: row.return_of_no,
      productName: row.display_name,
      consumerProjectCode: row.consumer_code,
      consumerProjectName: row.consumer_name,
      quantity: Number(row.quantity),
      unitCode: row.unit_code,
      costLocal: canViewCost && row.cost_local != null ? Number(row.cost_local) : null,
      costReporting: canViewCost && row.cost_reporting != null ? Number(row.cost_reporting) : null,
      notes: row.notes || null,
      createdByName: row.created_by_name || null
    }))
  };
}

module.exports = { createIssueReturn, listReturnableIssues };
