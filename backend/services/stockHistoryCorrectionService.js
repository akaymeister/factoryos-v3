'use strict';

const crypto = require('crypto');
const { getPool, withTransaction } = require('../config/db');
const { StockError, nextSequence } = require('./stockCommon');
const { adjustBalance } = require('./stockBalanceService');

/**
 * Tarihsel FIFO sahiplik düzeltmesi.
 * Eski kod çıkışlarda katman sahibine bakmadan global FIFO tüketti ve bazı çıkışlarda katman detayı yazmadı.
 * Plan yalnız okur: hareketleri kayıtlı katman detayıyla, detayı olmayanları global FIFO ile yeniden oynatır;
 * sonuç bugünkü katmanlarla birebir tutmazsa detay "kesin" sayılmaz ve düzeltme engellenir.
 * Uygulama mevcut hareketleri silmez, değiştirmez: eksik detayı correction_id ile ekler, sahiplik farkını
 * OWNERSHIP_CORRECTION_OUT/_IN eş hareketleriyle taşır, maliyet farkını stock_cost_adjustments satırına yazar.
 */

const CORRECTION_TYPE = 'HISTORICAL_FIFO_OWNER';
const QTY_EPS = 0.000001;
const LOCAL_EPS = 0.05;
const REPORTING_EPS = 0.005;
const OUTFLOW_TYPES = new Set(['PROJECT_ISSUE_OUT', 'RECEIPT_REVERSAL_OUT', 'OWNERSHIP_CORRECTION_OUT', 'SHIPMENT_OUT', 'OUT']);
const CORRECTION_TYPES = new Set(['OWNERSHIP_CORRECTION_OUT', 'OWNERSHIP_CORRECTION_IN']);

const r6 = (value) => Math.round(Number(value) * 1e6) / 1e6;
const numOrNull = (value) => (value == null ? null : Number(value));
const ownerKey = (owner) => (owner == null ? 'factory' : String(owner));

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc, key) => {
      acc[key] = stable(value[key]);
      return acc;
    }, {});
  }
  return value;
}

function hashOf(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

function isMissingSchema(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR');
}

async function optionalRows(conn, sql, params = []) {
  try {
    const [rows] = await conn.query(sql, params);
    return rows;
  } catch (err) {
    if (isMissingSchema(err)) return [];
    throw err;
  }
}

async function loadState(conn, { lock = false } = {}) {
  const forUpdate = lock ? ' FOR UPDATE' : '';
  const [balances] = await conn.query(
    `SELECT id, product_id, warehouse_id, unit_code, quantity FROM product_stock_balances ORDER BY id${forUpdate}`
  );
  const [layers] = await conn.query(
    `SELECT id, product_id, warehouse_id, unit_code, source_movement_id, quantity_original, quantity_remaining,
            unit_cost_transaction, transaction_currency, unit_cost_local, unit_cost_base,
            fx_rate_to_local, fx_rate_to_base, pending_cost, created_at
     FROM stock_cost_layers ORDER BY id${forUpdate}`
  );
  const [movements] = await conn.query(
    `SELECT id, movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
            project_id, consumer_project_id, cost_local, cost_reporting, source_type, source_id
     FROM stock_movements ORDER BY id`
  );
  const [consumptions] = await conn.query('SELECT * FROM stock_cost_consumptions ORDER BY id');
  const returns = await optionalRows(conn, 'SELECT * FROM stock_cost_returns ORDER BY id');
  return { balances, layers, movements, consumptions, returns };
}

function groupKey(row) {
  return `${row.product_id}|${row.warehouse_id}|${row.unit_code}`;
}

function fifoSort(layers) {
  return [...layers].sort((a, b) => {
    const ta = new Date(a.created_at).getTime();
    const tb = new Date(b.created_at).getTime();
    return ta - tb || Number(a.id) - Number(b.id);
  });
}

function takeFifo(layers, remaining, quantity, filter = () => true) {
  let left = Number(quantity);
  const takes = [];
  for (const layer of layers) {
    if (left <= QTY_EPS) break;
    if (!filter(layer)) continue;
    const available = remaining.get(layer.id) || 0;
    if (available <= QTY_EPS) continue;
    const take = r6(Math.min(left, available));
    remaining.set(layer.id, r6(available - take));
    takes.push({ layerId: layer.id, quantity: take });
    left = r6(left - take);
  }
  return { takes, short: left > QTY_EPS ? left : 0 };
}

function costOf(takes, layerById) {
  let local = 0;
  let reporting = 0;
  let localMissing = false;
  let reportingMissing = false;
  for (const take of takes) {
    const layer = layerById.get(take.layerId);
    if (layer.unit_cost_local == null) localMissing = true;
    else local += take.quantity * Number(layer.unit_cost_local);
    if (layer.unit_cost_base == null) reportingMissing = true;
    else reporting += take.quantity * Number(layer.unit_cost_base);
  }
  return { local: localMissing ? null : r6(local), reporting: reportingMissing ? null : r6(reporting) };
}

function detailTakes(takes, layerById) {
  return takes.map((take) => {
    const layer = layerById.get(take.layerId);
    return {
      layerId: take.layerId,
      quantity: take.quantity,
      unitCostLocal: numOrNull(layer.unit_cost_local),
      unitCostReporting: numOrNull(layer.unit_cost_base)
    };
  });
}

function planGroup(key, layers, movements, ctx) {
  const [productId, warehouseId, unitCode] = key.split('|');
  const group = {
    productId: Number(productId),
    warehouseId: Number(warehouseId),
    unitCode,
    status: 'ok',
    blockers: [],
    reconstructed: [],
    ownershipOut: [],
    ownershipIn: [],
    adjustments: [],
    ownerTotals: { before: {}, after: {} }
  };
  const block = (code, detail) => {
    group.status = 'blocked';
    group.blockers.push({ code, ...detail });
  };
  const fifo = fifoSort(layers);
  const layerById = new Map(fifo.map((layer) => [layer.id, layer]));
  const ownerOf = (layer) => {
    const src = ctx.movById.get(Number(layer.source_movement_id));
    return src && src.project_id != null ? Number(src.project_id) : null;
  };
  for (const layer of fifo) layer.owner = ownerOf(layer);
  const layersBySource = new Map();
  for (const layer of fifo) {
    const list = layersBySource.get(Number(layer.source_movement_id)) || [];
    list.push(layer);
    layersBySource.set(Number(layer.source_movement_id), list);
  }

  if (movements.some((m) => CORRECTION_TYPES.has(m.movement_type))
    || ctx.consumptions.some((c) => c.correction_id != null && layerById.has(Number(c.layer_id)))) {
    group.status = 'already_corrected';
    return group;
  }

  // 1) Kayıtlı detayla yeniden oynatma; detayı olmayan çıkış eski kodun global FIFO'su ile kurulur.
  const replay = new Map(fifo.map((layer) => [layer.id, 0]));
  let ownerMismatch = false;
  let hasReturns = false;
  let hasOtherOutflow = false;
  for (const mov of movements) {
    for (const layer of layersBySource.get(mov.id) || []) {
      replay.set(layer.id, r6(replay.get(layer.id) + Number(layer.quantity_original)));
    }
    const cons = ctx.consByMovement.get(mov.id) || [];
    if (OUTFLOW_TYPES.has(mov.movement_type)) {
      if (mov.movement_type !== 'PROJECT_ISSUE_OUT') hasOtherOutflow = true;
      if (cons.length) {
        const traced = cons.reduce((sum, c) => sum + Number(c.quantity), 0);
        if (Math.abs(traced - Number(mov.quantity)) > QTY_EPS) {
          block('TRACE_QTY_MISMATCH', { movementId: mov.id, traced: r6(traced), quantity: Number(mov.quantity) });
        }
        for (const c of cons) {
          const layerId = Number(c.layer_id);
          if (!replay.has(layerId)) {
            block('TRACE_FOREIGN_LAYER', { movementId: mov.id, layerId });
            continue;
          }
          replay.set(layerId, r6(replay.get(layerId) - Number(c.quantity)));
          if (replay.get(layerId) < -QTY_EPS) block('REPLAY_NEGATIVE', { movementId: mov.id, layerId });
          const owner = layerById.get(layerId).owner;
          const source = mov.project_id == null ? null : Number(mov.project_id);
          if (mov.movement_type === 'PROJECT_ISSUE_OUT' && owner !== source) ownerMismatch = true;
        }
      } else if (mov.movement_type === 'PROJECT_ISSUE_OUT') {
        const { takes, short } = takeFifo(fifo, replay, Number(mov.quantity));
        if (short) block('RECONSTRUCT_SHORT', { movementId: mov.id, short });
        const cost = costOf(takes, layerById);
        const localOk = mov.cost_local == null || (cost.local != null && Math.abs(cost.local - Number(mov.cost_local)) <= LOCAL_EPS);
        const reportingOk = mov.cost_reporting == null
          || (cost.reporting != null && Math.abs(cost.reporting - Number(mov.cost_reporting)) <= REPORTING_EPS);
        if (!localOk || !reportingOk) {
          block('RECONSTRUCT_COST_MISMATCH', {
            movementId: mov.id,
            recorded: { local: numOrNull(mov.cost_local), reporting: numOrNull(mov.cost_reporting) },
            reconstructed: cost
          });
        }
        group.reconstructed.push({
          movementId: mov.id,
          movementNo: mov.movement_no,
          quantity: Number(mov.quantity),
          takes: detailTakes(takes, layerById),
          costLocal: cost.local,
          costReporting: cost.reporting
        });
      } else {
        block('UNTRACED_OUTFLOW', { movementId: mov.id, movementType: mov.movement_type });
      }
    }
    if (mov.movement_type === 'PROJECT_RETURN_IN') {
      hasReturns = true;
      for (const ret of ctx.retByMovement.get(mov.id) || []) {
        const layerId = Number(ret.layer_id);
        if (replay.has(layerId)) replay.set(layerId, r6(replay.get(layerId) + Number(ret.quantity)));
      }
    }
  }
  for (const layer of fifo) {
    if (Math.abs(replay.get(layer.id) - Number(layer.quantity_remaining)) > QTY_EPS) {
      block('REPLAY_MISMATCH', { layerId: layer.id, replay: replay.get(layer.id), actual: Number(layer.quantity_remaining) });
    }
  }

  const ownerTotals = (remaining) => {
    const totals = {};
    for (const layer of fifo) {
      const qty = remaining(layer);
      if (Math.abs(qty) <= QTY_EPS) continue;
      totals[ownerKey(layer.owner)] = r6((totals[ownerKey(layer.owner)] || 0) + qty);
    }
    return totals;
  };
  group.ownerTotals.before = ownerTotals((layer) => Number(layer.quantity_remaining));

  if (!group.reconstructed.length && !ownerMismatch) {
    if (group.status !== 'blocked') group.status = 'ok';
    group.ownerTotals.after = group.ownerTotals.before;
    return group;
  }
  if (group.status === 'blocked') return group;
  if (hasReturns) block('GROUP_HAS_RETURNS', {});
  if (hasOtherOutflow) block('GROUP_HAS_OTHER_OUTFLOW', {});
  if (group.status === 'blocked') return group;

  // 2) Doğru sahiplikle FIFO: her çıkış yalnız kaynak projesinin (project_id) katmanından tüketir.
  const expected = new Map(fifo.map((layer) => [layer.id, 0]));
  const corrected = new Map();
  for (const mov of movements) {
    for (const layer of layersBySource.get(mov.id) || []) {
      expected.set(layer.id, r6(expected.get(layer.id) + Number(layer.quantity_original)));
    }
    if (mov.movement_type !== 'PROJECT_ISSUE_OUT') continue;
    const source = mov.project_id == null ? null : Number(mov.project_id);
    const { takes, short } = takeFifo(fifo, expected, Number(mov.quantity), (layer) => layer.owner === source);
    if (short) {
      block('OWNER_SHORT', { movementId: mov.id, sourceProjectId: source, short });
      continue;
    }
    corrected.set(mov.id, costOf(takes, layerById));
  }
  if (group.status === 'blocked') return group;

  for (const mov of movements) {
    if (mov.movement_type !== 'PROJECT_ISSUE_OUT') continue;
    const cost = corrected.get(mov.id);
    if (cost.local == null || cost.reporting == null || mov.cost_local == null || mov.cost_reporting == null) {
      block('COST_UNKNOWN', { movementId: mov.id });
      continue;
    }
    const deltaLocal = r6(cost.local - Number(mov.cost_local));
    const deltaReporting = r6(cost.reporting - Number(mov.cost_reporting));
    if (Math.abs(deltaLocal) <= LOCAL_EPS && Math.abs(deltaReporting) <= REPORTING_EPS) continue;
    group.adjustments.push({
      movementId: mov.id,
      movementNo: mov.movement_no,
      sourceProjectId: mov.project_id == null ? null : Number(mov.project_id),
      consumerProjectId: Number(mov.consumer_project_id),
      recordedCostLocal: Number(mov.cost_local),
      recordedCostReporting: Number(mov.cost_reporting),
      correctedCostLocal: cost.local,
      correctedCostReporting: cost.reporting,
      deltaLocal,
      deltaReporting
    });
  }

  const outByOwner = new Map();
  let netQty = 0;
  let valueOutLocal = 0;
  let valueOutReporting = 0;
  let valueInLocal = 0;
  let valueInReporting = 0;
  for (const layer of fifo) {
    const diff = r6(Number(layer.quantity_remaining) - expected.get(layer.id));
    if (Math.abs(diff) <= QTY_EPS) continue;
    netQty = r6(netQty + diff);
    if (layer.unit_cost_local == null || layer.unit_cost_base == null) {
      block('LAYER_COST_UNKNOWN', { layerId: layer.id });
      continue;
    }
    if (diff > 0) {
      const entry = outByOwner.get(ownerKey(layer.owner)) || { ownerProjectId: layer.owner, layers: [] };
      entry.layers.push({
        layerId: layer.id,
        quantity: diff,
        unitCostLocal: Number(layer.unit_cost_local),
        unitCostReporting: Number(layer.unit_cost_base)
      });
      outByOwner.set(ownerKey(layer.owner), entry);
      valueOutLocal += diff * Number(layer.unit_cost_local);
      valueOutReporting += diff * Number(layer.unit_cost_base);
    } else {
      group.ownershipIn.push({
        ownerProjectId: layer.owner,
        mirrorOfLayerId: layer.id,
        quantity: -diff,
        unitCostTransaction: numOrNull(layer.unit_cost_transaction),
        transactionCurrency: layer.transaction_currency || null,
        unitCostLocal: Number(layer.unit_cost_local),
        unitCostReporting: Number(layer.unit_cost_base),
        fxRateToLocal: numOrNull(layer.fx_rate_to_local),
        fxRateToBase: numOrNull(layer.fx_rate_to_base),
        layerCreatedAt: new Date(layer.created_at).toISOString()
      });
      valueInLocal += -diff * Number(layer.unit_cost_local);
      valueInReporting += -diff * Number(layer.unit_cost_base);
    }
  }
  group.ownershipOut = [...outByOwner.values()].map((entry) => ({
    ...entry,
    quantity: r6(entry.layers.reduce((sum, l) => sum + l.quantity, 0)),
    costLocal: r6(entry.layers.reduce((sum, l) => sum + l.quantity * l.unitCostLocal, 0)),
    costReporting: r6(entry.layers.reduce((sum, l) => sum + l.quantity * l.unitCostReporting, 0))
  }));
  if (Math.abs(netQty) > QTY_EPS) block('NET_QTY_NOT_ZERO', { netQty });

  const adjLocal = r6(group.adjustments.reduce((sum, a) => sum + a.deltaLocal, 0));
  const adjReporting = r6(group.adjustments.reduce((sum, a) => sum + a.deltaReporting, 0));
  const inventoryLocal = r6(valueInLocal - valueOutLocal);
  const inventoryReporting = r6(valueInReporting - valueOutReporting);
  group.valueCheck = {
    inventoryDeltaLocal: inventoryLocal,
    inventoryDeltaReporting: inventoryReporting,
    adjustmentLocal: adjLocal,
    adjustmentReporting: adjReporting
  };
  // Stok değerindeki değişim, projelere yazılan maliyet farkının tersi olmalı (toplam maliyet korunur).
  if (Math.abs(inventoryLocal + adjLocal) > LOCAL_EPS || Math.abs(inventoryReporting + adjReporting) > REPORTING_EPS) {
    block('VALUE_NOT_CONSERVED', group.valueCheck);
  }
  group.ownerTotals.after = ownerTotals((layer) => expected.get(layer.id));
  if (group.status !== 'blocked') group.status = 'correct';
  return group;
}

function computePlan(state) {
  const movById = new Map(state.movements.map((m) => [Number(m.id), { ...m, id: Number(m.id) }]));
  const consByMovement = new Map();
  for (const c of state.consumptions) {
    const list = consByMovement.get(Number(c.movement_id)) || [];
    list.push(c);
    consByMovement.set(Number(c.movement_id), list);
  }
  const retByMovement = new Map();
  for (const r of state.returns) {
    const list = retByMovement.get(Number(r.return_movement_id)) || [];
    list.push(r);
    retByMovement.set(Number(r.return_movement_id), list);
  }
  const ctx = { movById, consByMovement, retByMovement, consumptions: state.consumptions };
  const layersByGroup = new Map();
  for (const layer of state.layers) {
    const key = groupKey(layer);
    const list = layersByGroup.get(key) || [];
    list.push({ ...layer, id: Number(layer.id) });
    layersByGroup.set(key, list);
  }
  const movementsByGroup = new Map();
  for (const mov of movById.values()) {
    const key = groupKey(mov);
    const list = movementsByGroup.get(key) || [];
    list.push(mov);
    movementsByGroup.set(key, list);
  }
  const groups = [];
  for (const key of [...layersByGroup.keys()].sort()) {
    groups.push(planGroup(key, layersByGroup.get(key), movementsByGroup.get(key) || [], ctx));
  }
  const active = groups.filter((g) => g.status === 'correct' || g.status === 'blocked');
  const byProject = {};
  for (const group of active) {
    for (const adj of group.adjustments) {
      const row = byProject[adj.consumerProjectId] || { deltaLocal: 0, deltaReporting: 0 };
      row.deltaLocal = r6(row.deltaLocal + adj.deltaLocal);
      row.deltaReporting = r6(row.deltaReporting + adj.deltaReporting);
      byProject[adj.consumerProjectId] = row;
    }
  }
  const plan = {
    correctionType: CORRECTION_TYPE,
    basis: {
      movements: state.movements.length,
      maxMovementId: state.movements.reduce((max, m) => Math.max(max, Number(m.id)), 0),
      layers: state.layers.length,
      consumptions: state.consumptions.length
    },
    groups: active,
    untouchedGroups: groups.filter((g) => g.status === 'ok' || g.status === 'already_corrected')
      .map((g) => ({ productId: g.productId, warehouseId: g.warehouseId, unitCode: g.unitCode, status: g.status })),
    blockers: active.flatMap((g) => g.blockers.map((b) => ({ productId: g.productId, warehouseId: g.warehouseId, ...b }))),
    summary: {
      groupsToCorrect: active.filter((g) => g.status === 'correct').length,
      reconstructedIssues: active.reduce((sum, g) => sum + g.reconstructed.length, 0),
      ownershipOutMovements: active.reduce((sum, g) => sum + g.ownershipOut.length, 0),
      ownershipInMovements: active.reduce((sum, g) => sum + g.ownershipIn.length, 0),
      adjustments: active.reduce((sum, g) => sum + g.adjustments.length, 0),
      costDeltaByProject: byProject
    }
  };
  return { plan, planHash: hashOf(plan) };
}

async function planHistoricalCorrection() {
  const conn = await getPool().getConnection();
  try {
    return computePlan(await loadState(conn));
  } finally {
    conn.release();
  }
}

async function insertMovement(conn, { userId, type, group, quantity, projectId, correctionId, costLocal, costReporting, notes }) {
  const movementNo = await nextSequence(conn, 'stock_movements', 'movement_no', 'MOV', 6);
  const [mov] = await conn.query(
    `INSERT INTO stock_movements (
      movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
      project_id, consumer_project_id, source_type, source_id, movement_date, notes,
      cost_local, cost_reporting, cost_local_known, cost_reporting_known,
      uncosted_qty_local, uncosted_qty_reporting, cost_complete_local, cost_complete_reporting,
      cost_stale, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'stock_correction', ?, CURDATE(), ?, ?, ?, ?, ?, 0, 0, 1, 1, 0, ?)`,
    [movementNo, type, group.productId, group.warehouseId, quantity, group.unitCode, projectId, correctionId, notes,
      costLocal, costReporting, costLocal, costReporting, userId]
  );
  return { movementId: mov.insertId, movementNo };
}

async function applyGroup(conn, userId, correctionId, group, key) {
  for (const issue of group.reconstructed) {
    for (const take of issue.takes) {
      await conn.query(
        `INSERT INTO stock_cost_consumptions
          (movement_id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot, correction_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [issue.movementId, take.layerId, take.quantity, take.unitCostLocal, take.unitCostReporting, correctionId]
      );
    }
  }
  const created = [];
  for (const out of group.ownershipOut) {
    const mov = await insertMovement(conn, {
      userId,
      type: 'OWNERSHIP_CORRECTION_OUT',
      group,
      quantity: out.quantity,
      projectId: out.ownerProjectId,
      correctionId,
      costLocal: out.costLocal,
      costReporting: out.costReporting,
      notes: `${key}: tarihsel FIFO sahiplik düzeltmesi (çıkış)`
    });
    for (const layer of out.layers) {
      const [upd] = await conn.query(
        `UPDATE stock_cost_layers SET quantity_remaining = quantity_remaining - ?
         WHERE id = ? AND quantity_remaining + 0.000001 >= ?`,
        [layer.quantity, layer.layerId, layer.quantity]
      );
      if (upd.affectedRows !== 1) throw new StockError('CORRECTION_LAYER_CHANGED', 'Düzeltilecek katman değişti', 409);
      await conn.query(
        `INSERT INTO stock_cost_consumptions
          (movement_id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot, correction_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [mov.movementId, layer.layerId, layer.quantity, layer.unitCostLocal, layer.unitCostReporting, correctionId]
      );
    }
    await adjustBalance(conn, group.productId, group.warehouseId, group.unitCode, -out.quantity);
    created.push({ ...mov, type: 'OWNERSHIP_CORRECTION_OUT', ownerProjectId: out.ownerProjectId, quantity: out.quantity });
  }
  for (const entry of group.ownershipIn) {
    const costLocal = r6(entry.quantity * entry.unitCostLocal);
    const costReporting = r6(entry.quantity * entry.unitCostReporting);
    const mov = await insertMovement(conn, {
      userId,
      type: 'OWNERSHIP_CORRECTION_IN',
      group,
      quantity: entry.quantity,
      projectId: entry.ownerProjectId,
      correctionId,
      costLocal,
      costReporting,
      notes: `${key}: tarihsel FIFO sahiplik düzeltmesi (giriş, katman #${entry.mirrorOfLayerId} karşılığı)`
    });
    await adjustBalance(conn, group.productId, group.warehouseId, group.unitCode, entry.quantity);
    // Katman, karşılığı olduğu orijinal katmanın FIFO sırasını korur (created_at aynı).
    const [layerIns] = await conn.query(
      `INSERT INTO stock_cost_layers (
        product_id, warehouse_id, source_movement_id, quantity_original, quantity_remaining, unit_code,
        unit_cost_transaction, transaction_currency, unit_cost_local, unit_cost_base,
        fx_rate_to_local, fx_rate_to_base, pending_cost, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [group.productId, group.warehouseId, mov.movementId, entry.quantity, entry.quantity, group.unitCode,
        entry.unitCostTransaction, entry.transactionCurrency, entry.unitCostLocal, entry.unitCostReporting,
        entry.fxRateToLocal, entry.fxRateToBase, new Date(entry.layerCreatedAt)]
    );
    created.push({ ...mov, type: 'OWNERSHIP_CORRECTION_IN', ownerProjectId: entry.ownerProjectId, quantity: entry.quantity, layerId: layerIns.insertId, mirrorOfLayerId: entry.mirrorOfLayerId });
  }
  for (const adj of group.adjustments) {
    await conn.query(
      `INSERT INTO stock_cost_adjustments (
        correction_id, movement_id, consumer_project_id,
        recorded_cost_local, recorded_cost_reporting, corrected_cost_local, corrected_cost_reporting,
        delta_local, delta_reporting, reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [correctionId, adj.movementId, adj.consumerProjectId, adj.recordedCostLocal, adj.recordedCostReporting,
        adj.correctedCostLocal, adj.correctedCostReporting, adj.deltaLocal, adj.deltaReporting,
        `${key}: kaynak sahipliğine göre FIFO maliyet farkı`]
    );
  }
  return created;
}

function snapshot(state, groups) {
  const keys = new Set(groups.map((g) => `${g.productId}|${g.warehouseId}|${g.unitCode}`));
  return {
    balances: state.balances.filter((b) => keys.has(groupKey(b))).map((b) => ({
      productId: Number(b.product_id), warehouseId: Number(b.warehouse_id), unitCode: b.unit_code, quantity: Number(b.quantity)
    })),
    layers: state.layers.filter((l) => keys.has(groupKey(l))).map((l) => ({
      id: Number(l.id), sourceMovementId: Number(l.source_movement_id),
      original: Number(l.quantity_original), remaining: Number(l.quantity_remaining)
    }))
  };
}

function verifyAfter(stateAfter, groupsBefore, balancesBefore) {
  const problems = [];
  const { plan } = computePlan(stateAfter);
  for (const group of groupsBefore) {
    const key = `${group.productId}|${group.warehouseId}|${group.unitCode}`;
    const after = plan.untouchedGroups.find((g) => `${g.productId}|${g.warehouseId}|${g.unitCode}` === key);
    if (!after || after.status !== 'already_corrected') problems.push({ key, code: 'GROUP_NOT_MARKED' });
    const bal = stateAfter.balances.find((b) => groupKey(b) === key);
    const before = balancesBefore.find((b) => `${b.productId}|${b.warehouseId}|${b.unitCode}` === key);
    if (!bal || !before || Math.abs(Number(bal.quantity) - before.quantity) > QTY_EPS) problems.push({ key, code: 'BALANCE_CHANGED' });
    const layers = stateAfter.layers.filter((l) => groupKey(l) === key);
    const layerSum = layers.reduce((sum, l) => sum + Number(l.quantity_remaining), 0);
    if (bal && Math.abs(layerSum - Number(bal.quantity)) > QTY_EPS) problems.push({ key, code: 'BALANCE_LAYER_MISMATCH', layerSum });
    const movOwner = new Map(stateAfter.movements.map((m) => [Number(m.id), m.project_id == null ? null : Number(m.project_id)]));
    const totals = {};
    for (const layer of layers) {
      const rem = Number(layer.quantity_remaining);
      if (Math.abs(rem) <= QTY_EPS) continue;
      const owner = ownerKey(movOwner.get(Number(layer.source_movement_id)));
      totals[owner] = r6((totals[owner] || 0) + rem);
    }
    if (JSON.stringify(stable(totals)) !== JSON.stringify(stable(group.ownerTotals.after))) {
      problems.push({ key, code: 'OWNER_TOTALS', actual: totals, expected: group.ownerTotals.after });
    }
    for (const layer of layers) {
      const used = Number(layer.quantity_original) - Number(layer.quantity_remaining);
      const cons = stateAfter.consumptions.filter((c) => Number(c.layer_id) === Number(layer.id)).reduce((s, c) => s + Number(c.quantity), 0);
      const rets = stateAfter.returns.filter((r) => Number(r.layer_id) === Number(layer.id)).reduce((s, r) => s + Number(r.quantity), 0);
      if (Math.abs(used - (cons - rets)) > QTY_EPS) problems.push({ key, code: 'LAYER_TRACE', layerId: Number(layer.id), used, cons, rets });
    }
  }
  return problems;
}

const CORRECTION_LOCK = 'factoryos.stock_history_correction';

/** Uygulama ve geri alma birbirini bekler; eşzamanlı istek kilitlenme yerine kayıtlı sonucu veya plan değişti yanıtını alır. */
async function withCorrectionLock(fn) {
  const conn = await getPool().getConnection();
  try {
    const [rows] = await conn.query('SELECT GET_LOCK(?, 30) AS ok', [CORRECTION_LOCK]);
    if (Number(rows[0].ok) !== 1) throw new StockError('CORRECTION_BUSY', 'Başka bir stok düzeltme işlemi sürüyor', 409);
    return await fn();
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [CORRECTION_LOCK]).catch(() => {});
    conn.release();
  }
}

async function applyHistoricalCorrection(userId, { key, reason, expectedPlanHash = null }) {
  if (!key || !/^[A-Za-z0-9][A-Za-z0-9._:-]{3,63}$/.test(String(key))) {
    throw new StockError('VALIDATION', 'Düzeltme anahtarı geçersiz', 400);
  }
  const why = String(reason || '').trim();
  if (why.length < 10) throw new StockError('VALIDATION', 'Düzeltme gerekçesi zorunludur', 400);
  return withCorrectionLock(() => withTransaction(async (conn) => {
    let existing;
    try {
      [existing] = await conn.query(
        'SELECT id, status, plan_hash FROM stock_corrections WHERE correction_key = ? FOR UPDATE',
        [key]
      );
    } catch (err) {
      if (isMissingSchema(err)) throw new StockError('STOCK_SCHEMA_PENDING', 'Düzeltme şeması (stock_0017) kurulu değil', 503);
      throw err;
    }
    if (existing.length) {
      if (existing[0].status === 'applied') {
        return { alreadyApplied: true, correctionId: Number(existing[0].id), planHash: existing[0].plan_hash };
      }
      throw new StockError('CORRECTION_KEY_USED', 'Bu düzeltme anahtarı geri alınmış bir düzeltmeye ait; yeni anahtar verin', 409);
    }
    const state = await loadState(conn, { lock: true });
    const { plan, planHash } = computePlan(state);
    if (expectedPlanHash && expectedPlanHash !== planHash) {
      throw new StockError('CORRECTION_PLAN_CHANGED', 'Veri plan hazırlandıktan sonra değişti; planı yeniden inceleyin', 409);
    }
    if (plan.blockers.length) {
      const err = new StockError('CORRECTION_BLOCKED', 'Düzeltme kesin olarak hesaplanamıyor', 409);
      err.blockers = plan.blockers;
      throw err;
    }
    const groups = plan.groups.filter((g) => g.status === 'correct');
    if (!groups.length) return { noop: true, planHash };

    const before = snapshot(state, groups);
    const [ins] = await conn.query(
      `INSERT INTO stock_corrections (correction_key, correction_type, status, plan_hash, reason, before_json, applied_by)
       VALUES (?, ?, 'applied', ?, ?, ?, ?)`,
      [key, CORRECTION_TYPE, planHash, why.slice(0, 1000), JSON.stringify({ plan, snapshot: before }), userId]
    );
    const correctionId = ins.insertId;
    const created = [];
    for (const group of groups) created.push(...await applyGroup(conn, userId, correctionId, group, key));

    const stateAfter = await loadState(conn);
    const problems = verifyAfter(stateAfter, groups, before.balances);
    if (problems.length) {
      const err = new StockError('CORRECTION_VERIFY_FAILED', 'Düzeltme sonrası mutabakat tutmadı; işlem geri alındı', 409);
      err.problems = problems;
      throw err;
    }
    const after = { snapshot: snapshot(stateAfter, groups), created };
    await conn.query('UPDATE stock_corrections SET after_json = ? WHERE id = ?', [JSON.stringify(after), correctionId]);
    return { applied: true, correctionId, planHash, summary: plan.summary, created };
  }));
}

async function rollbackHistoricalCorrection(userId, { key }) {
  return withCorrectionLock(() => withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM stock_corrections WHERE correction_key = ? FOR UPDATE', [key]);
    const correction = rows[0];
    if (!correction) throw new StockError('NOT_FOUND', 'Düzeltme bulunamadı', 404);
    if (correction.status === 'rolled_back') return { alreadyRolledBack: true, correctionId: Number(correction.id) };
    const correctionId = Number(correction.id);
    await loadState(conn, { lock: true });
    const [movs] = await conn.query(
      `SELECT id, movement_type, product_id, warehouse_id, unit_code, quantity
       FROM stock_movements WHERE source_type = 'stock_correction' AND source_id = ? ORDER BY id`,
      [correctionId]
    );
    const inIds = movs.filter((m) => m.movement_type === 'OWNERSHIP_CORRECTION_IN').map((m) => m.id);
    if (inIds.length) {
      const [layers] = await conn.query(
        `SELECT id, quantity_original, quantity_remaining FROM stock_cost_layers WHERE source_movement_id IN (?)`,
        [inIds]
      );
      const used = layers.filter((l) => Math.abs(Number(l.quantity_original) - Number(l.quantity_remaining)) > QTY_EPS);
      const [consumed] = layers.length
        ? await conn.query('SELECT COUNT(*) AS n FROM stock_cost_consumptions WHERE layer_id IN (?)', [layers.map((l) => l.id)])
        : [[{ n: 0 }]];
      if (used.length || Number(consumed[0].n) > 0) {
        throw new StockError('CORRECTION_LAYER_USED', 'Düzeltmenin açtığı katman kullanılmış; geri alma için yedekten dönülmelidir', 409);
      }
    }
    const [cons] = await conn.query('SELECT id, movement_id, layer_id, quantity FROM stock_cost_consumptions WHERE correction_id = ?', [correctionId]);
    if (cons.length) {
      const returned = await optionalRows(conn, 'SELECT COUNT(*) AS n FROM stock_cost_returns WHERE consumption_id IN (?)', [cons.map((c) => c.id)]);
      if (Number(returned[0]?.n || 0) > 0) {
        throw new StockError('CORRECTION_RETURNED', 'Düzeltme satırına iade bağlanmış; geri alma için yedekten dönülmelidir', 409);
      }
    }
    const outIds = new Set(movs.filter((m) => m.movement_type === 'OWNERSHIP_CORRECTION_OUT').map((m) => Number(m.id)));
    for (const row of cons.filter((c) => outIds.has(Number(c.movement_id)))) {
      const [upd] = await conn.query(
        `UPDATE stock_cost_layers SET quantity_remaining = quantity_remaining + ?
         WHERE id = ? AND quantity_remaining + ? <= quantity_original + 0.000001`,
        [row.quantity, row.layer_id, row.quantity]
      );
      if (upd.affectedRows !== 1) throw new StockError('CORRECTION_LAYER_CHANGED', 'Geri yazılacak katman değişti', 409);
    }
    await conn.query('DELETE FROM stock_cost_adjustments WHERE correction_id = ?', [correctionId]);
    await conn.query('DELETE FROM stock_cost_consumptions WHERE correction_id = ?', [correctionId]);
    if (inIds.length) await conn.query('DELETE FROM stock_cost_layers WHERE source_movement_id IN (?)', [inIds]);
    for (const mov of movs) {
      const delta = mov.movement_type === 'OWNERSHIP_CORRECTION_OUT' ? Number(mov.quantity) : -Number(mov.quantity);
      await adjustBalance(conn, mov.product_id, mov.warehouse_id, mov.unit_code, delta);
    }
    if (movs.length) await conn.query('DELETE FROM stock_movements WHERE id IN (?)', [movs.map((m) => m.id)]);
    const stored = typeof correction.before_json === 'string' ? JSON.parse(correction.before_json) : correction.before_json;
    const { plan } = computePlan(await loadState(conn));
    const sameGroup = (a, b) => a.productId === b.productId && a.warehouseId === b.warehouseId && a.unitCode === b.unitCode;
    const restored = stored.plan.groups.filter((g) => g.status === 'correct').every((g) => {
      const now = plan.groups.find((x) => sameGroup(x, g));
      return now && hashOf(now) === hashOf(g);
    });
    if (!restored) {
      throw new StockError('CORRECTION_ROLLBACK_MISMATCH', 'Geri alma sonrası durum düzeltme öncesiyle aynı değil; işlem geri alındı', 409);
    }
    await conn.query(
      `UPDATE stock_corrections SET status = 'rolled_back', rolled_back_by = ?, rolled_back_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [userId, correctionId]
    );
    return { rolledBack: true, correctionId, removedMovements: movs.length, removedConsumptions: cons.length };
  }));
}

module.exports = {
  CORRECTION_TYPE,
  computePlan,
  loadState,
  planHistoricalCorrection,
  applyHistoricalCorrection,
  rollbackHistoricalCorrection
};
