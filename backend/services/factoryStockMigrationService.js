'use strict';

const crypto = require('crypto');
const { getPool, withTransaction } = require('../config/db');
const { StockError, nextSequence } = require('./stockCommon');
const { adjustBalance } = require('./stockBalanceService');
const { getFactoryIdentity } = require('./factoryService');

/**
 * Eski "FABRİKA STOK" projesinin kalan stoklarını fabrika (FAB-01) mülkiyetine taşır.
 * Fabrika stoku = kaynak hareketi project_id NULL olan katman.
 * Mevcut hareket, katman, tüketim, satınalma ve finans kayıtları silinmez veya değiştirilmez:
 * eski katmanın kalanı OWNERSHIP_CORRECTION_OUT ile kapanır (tüketim satırıyla izlenir), aynı birim maliyet ve
 * aynı FIFO tarihiyle project_id NULL bir OWNERSHIP_CORRECTION_IN katmanı açılır. Depo bakiyesi değişmez.
 * Yalnız sahipliği kesin katmanlar taşınır: kaynağı iptal edilmemiş mal kabul, satırın talep projesi eski proje,
 * maliyeti tam. Diğerleri dönüştürülmez, planda gerekçesiyle listelenir.
 * Geçiş stock_corrections'a tek anahtarla yazılır; ikinci çalıştırma yeni kayıt üretmez.
 */

const MIGRATION_TYPE = 'FACTORY_STOCK_OWNER';
const SOURCE_PROJECT_CODE = 'PRJ-00030926-AHKFS';
const DEFAULT_KEY = 'FACTORY-STOCK-AHKFS-FAB01';
const LOCK = 'factoryos.stock_history_correction';
const QTY_EPS = 0.000001;

const r6 = (value) => Math.round(Number(value) * 1e6) / 1e6;
const num = (value) => (value == null ? null : Number(value));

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

const groupKey = (row) => `${row.product_id}|${row.warehouse_id}|${row.unit_code}`;

/** Ürün/depo/birim için depo bakiyesi ve tüm katmanların kalan toplamı. */
async function groupState(conn, keys, forUpdate = '') {
  const groups = [];
  for (const { productId, warehouseId, unitCode } of keys) {
    const [[balance]] = await conn.query(
      `SELECT quantity FROM product_stock_balances WHERE product_id = ? AND warehouse_id = ? AND unit_code = ?${forUpdate}`,
      [productId, warehouseId, unitCode]
    );
    const [[sum]] = await conn.query(
      'SELECT COALESCE(SUM(quantity_remaining), 0) AS q FROM stock_cost_layers WHERE product_id = ? AND warehouse_id = ? AND unit_code = ?',
      [productId, warehouseId, unitCode]
    );
    groups.push({ productId, warehouseId, unitCode, balance: r6(balance?.quantity || 0), layerTotal: r6(sum.q) });
  }
  return groups;
}

async function buildPlan(conn, { lock = false } = {}) {
  const forUpdate = lock ? ' FOR UPDATE' : '';
  const blockers = [];
  const factory = await getFactoryIdentity();
  if (!factory || !factory.isActive) blockers.push({ code: 'FACTORY_INACTIVE' });
  const [projects] = await conn.query(
    'SELECT id, project_code, project_name, status, archived_at FROM projects WHERE project_code = ?',
    [SOURCE_PROJECT_CODE]
  );
  const project = projects[0] || null;
  if (!project) {
    blockers.push({ code: 'SOURCE_PROJECT_MISSING', projectCode: SOURCE_PROJECT_CODE });
    return { plan: { sourceProject: null, factory: factory && { id: factory.id, code: factory.code }, items: [], excluded: [], blockers, totals: {} }, planHash: null };
  }
  const projectId = Number(project.id);
  const [layers] = await conn.query(
    `SELECT l.id, l.product_id, l.warehouse_id, l.unit_code, l.source_movement_id, l.quantity_original, l.quantity_remaining,
            l.unit_cost_transaction, l.transaction_currency, l.unit_cost_local, l.unit_cost_base,
            l.fx_rate_to_local, l.fx_rate_to_base, l.pending_cost, l.created_at,
            sm.movement_no, sm.movement_type,
            gr.id AS receipt_id, gr.status AS receipt_status, prl.project_id AS request_project_id
     FROM stock_cost_layers l
     INNER JOIN stock_movements sm ON sm.id = l.source_movement_id
     LEFT JOIN goods_receipt_items gri ON gri.stock_movement_id = sm.id
     LEFT JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
     LEFT JOIN purchase_order_lines pol ON pol.id = gri.purchase_order_line_id
     LEFT JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     WHERE sm.project_id = ? AND l.quantity_remaining > 0
     ORDER BY l.product_id, l.warehouse_id, l.created_at, l.id${forUpdate}`,
    [projectId]
  );
  const items = [];
  const excluded = [];
  for (const layer of layers) {
    const reasons = [];
    if (layer.movement_type !== 'RECEIPT_IN' || !layer.receipt_id) reasons.push('SOURCE_NOT_RECEIPT');
    else if (layer.receipt_status === 'cancelled') reasons.push('RECEIPT_CANCELLED');
    else if (Number(layer.request_project_id) !== projectId) reasons.push('REQUEST_PROJECT_MISMATCH');
    if (Number(layer.pending_cost) === 1 || layer.unit_cost_local == null || layer.unit_cost_base == null) reasons.push('LAYER_UNCOSTED');
    const row = {
      layerId: Number(layer.id),
      productId: Number(layer.product_id),
      warehouseId: Number(layer.warehouse_id),
      unitCode: layer.unit_code,
      sourceMovementId: Number(layer.source_movement_id),
      sourceMovementNo: layer.movement_no,
      receiptId: num(layer.receipt_id),
      quantity: r6(layer.quantity_remaining),
      unitCostTransaction: num(layer.unit_cost_transaction),
      transactionCurrency: layer.transaction_currency,
      unitCostLocal: num(layer.unit_cost_local),
      unitCostReporting: num(layer.unit_cost_base),
      fxRateToLocal: num(layer.fx_rate_to_local),
      fxRateToBase: num(layer.fx_rate_to_base),
      layerCreatedAt: new Date(layer.created_at).toISOString()
    };
    if (reasons.length) excluded.push({ ...row, reasons });
    else items.push({ ...row, valueLocal: r6(row.quantity * row.unitCostLocal), valueReporting: r6(row.quantity * row.unitCostReporting) });
  }

  const keys = [...new Set(layers.map(groupKey))].map((key) => {
    const [productId, warehouseId, unitCode] = key.split('|');
    return { productId: Number(productId), warehouseId: Number(warehouseId), unitCode };
  });
  const groups = await groupState(conn, keys, forUpdate);
  for (const group of groups) {
    if (Math.abs(group.balance - group.layerTotal) > QTY_EPS) blockers.push({ code: 'BALANCE_LAYER_MISMATCH', ...group });
  }

  const [openLines] = await conn.query(
    `SELECT pol.id, pol.quantity, pol.received_qty
     FROM purchase_order_lines pol
     INNER JOIN purchase_orders po ON po.id = pol.order_id
     INNER JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     WHERE prl.project_id = ? AND pol.line_status = 'active' AND po.status NOT IN ('cancelled', 'completed')
       AND pol.received_qty + 0.000001 < pol.quantity`,
    [projectId]
  );
  if (openLines.length) blockers.push({ code: 'OPEN_PURCHASE_LINES', lines: openLines.map((l) => Number(l.id)) });

  const byUnit = {};
  for (const item of items) byUnit[item.unitCode] = r6((byUnit[item.unitCode] || 0) + item.quantity);
  const plan = {
    sourceProject: { id: projectId, code: project.project_code, name: project.project_name, status: project.status },
    factory: factory ? { id: factory.id, code: factory.code } : null,
    items,
    excluded,
    groups,
    blockers,
    totals: {
      layers: items.length,
      quantityByUnit: byUnit,
      valueLocal: r6(items.reduce((acc, item) => acc + item.valueLocal, 0)),
      valueReporting: r6(items.reduce((acc, item) => acc + item.valueReporting, 0))
    }
  };
  return { plan, planHash: hashOf(plan) };
}

async function planFactoryStockMigration() {
  const conn = await getPool().getConnection();
  try {
    return await buildPlan(conn);
  } finally {
    conn.release();
  }
}

async function insertMovement(conn, { userId, type, item, projectId, correctionId, notes }) {
  const movementNo = await nextSequence(conn, 'stock_movements', 'movement_no', 'MOV', 6);
  const costLocal = r6(item.quantity * item.unitCostLocal);
  const costReporting = r6(item.quantity * item.unitCostReporting);
  const [mov] = await conn.query(
    `INSERT INTO stock_movements (
      movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
      project_id, consumer_project_id, source_type, source_id, movement_date, notes,
      cost_local, cost_reporting, cost_local_known, cost_reporting_known,
      uncosted_qty_local, uncosted_qty_reporting, cost_complete_local, cost_complete_reporting,
      cost_stale, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'stock_correction', ?, CURDATE(), ?, ?, ?, ?, ?, 0, 0, 1, 1, 0, ?)`,
    [movementNo, type, item.productId, item.warehouseId, item.quantity, item.unitCode, projectId, correctionId, notes,
      costLocal, costReporting, costLocal, costReporting, userId]
  );
  return { movementId: Number(mov.insertId), movementNo };
}

async function withMigrationLock(fn) {
  const conn = await getPool().getConnection();
  try {
    const [rows] = await conn.query('SELECT GET_LOCK(?, 30) AS ok', [LOCK]);
    if (Number(rows[0].ok) !== 1) throw new StockError('CORRECTION_BUSY', 'Başka bir stok düzeltme işlemi sürüyor', 409);
    return await fn();
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [LOCK]).catch(() => {});
    conn.release();
  }
}

async function ownerTotals(conn, plan) {
  const [rows] = await conn.query(
    `SELECT l.product_id, l.warehouse_id, l.unit_code, sm.project_id,
            SUM(l.quantity_remaining) AS q, SUM(l.quantity_remaining * l.unit_cost_base) AS v
     FROM stock_cost_layers l INNER JOIN stock_movements sm ON sm.id = l.source_movement_id
     WHERE l.quantity_remaining > 0 AND (l.product_id, l.warehouse_id, l.unit_code) IN (?)
     GROUP BY l.product_id, l.warehouse_id, l.unit_code, sm.project_id`,
    [plan.groups.map((g) => [g.productId, g.warehouseId, g.unitCode])]
  );
  return rows.map((r) => ({ key: groupKey(r), owner: r.project_id == null ? 'factory' : Number(r.project_id), quantity: r6(r.q), valueReporting: r6(r.v) }));
}

async function applyFactoryStockMigration(userId, { key = DEFAULT_KEY, reason, expectedPlanHash = null } = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{3,63}$/.test(String(key))) throw new StockError('VALIDATION', 'Geçiş anahtarı geçersiz', 400);
  const why = String(reason || '').trim();
  if (why.length < 10) throw new StockError('VALIDATION', 'Geçiş gerekçesi zorunludur', 400);
  return withMigrationLock(() => withTransaction(async (conn) => {
    const [existing] = await conn.query(
      'SELECT id, status, plan_hash FROM stock_corrections WHERE correction_key = ? FOR UPDATE', [key]
    );
    if (existing.length) {
      if (existing[0].status === 'applied') return { alreadyApplied: true, correctionId: Number(existing[0].id), planHash: existing[0].plan_hash };
      throw new StockError('CORRECTION_KEY_USED', 'Bu anahtar geri alınmış bir geçişe ait; yeni anahtar verin', 409);
    }
    const { plan, planHash } = await buildPlan(conn, { lock: true });
    if (expectedPlanHash && expectedPlanHash !== planHash) {
      throw new StockError('CORRECTION_PLAN_CHANGED', 'Veri plan hazırlandıktan sonra değişti; planı yeniden inceleyin', 409);
    }
    if (plan.blockers.length) {
      const err = new StockError('CORRECTION_BLOCKED', 'Fabrika stok geçişi engellendi', 409);
      err.blockers = plan.blockers;
      throw err;
    }
    if (!plan.items.length) return { noop: true, planHash };

    const ownersBefore = await ownerTotals(conn, plan);
    const [ins] = await conn.query(
      `INSERT INTO stock_corrections (correction_key, correction_type, status, plan_hash, reason, before_json, applied_by)
       VALUES (?, ?, 'applied', ?, ?, ?, ?)`,
      [key, MIGRATION_TYPE, planHash, why.slice(0, 1000), JSON.stringify({ plan, owners: ownersBefore }), userId]
    );
    const correctionId = Number(ins.insertId);
    const created = [];
    for (const item of plan.items) {
      const label = `${key}: ${plan.sourceProject.code} stoku ${plan.factory.code} mülkiyetine`;
      const out = await insertMovement(conn, {
        userId, type: 'OWNERSHIP_CORRECTION_OUT', item, projectId: plan.sourceProject.id, correctionId,
        notes: `${label} (çıkış, katman #${item.layerId})`
      });
      const [upd] = await conn.query(
        `UPDATE stock_cost_layers SET quantity_remaining = quantity_remaining - ?
         WHERE id = ? AND ABS(quantity_remaining - ?) <= 0.000001`,
        [item.quantity, item.layerId, item.quantity]
      );
      if (upd.affectedRows !== 1) throw new StockError('CORRECTION_LAYER_CHANGED', 'Taşınacak katman değişti', 409);
      await conn.query(
        `INSERT INTO stock_cost_consumptions
          (movement_id, layer_id, quantity, unit_cost_local_snapshot, unit_cost_reporting_snapshot, correction_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [out.movementId, item.layerId, item.quantity, item.unitCostLocal, item.unitCostReporting, correctionId]
      );
      await adjustBalance(conn, item.productId, item.warehouseId, item.unitCode, -item.quantity);
      const inbound = await insertMovement(conn, {
        userId, type: 'OWNERSHIP_CORRECTION_IN', item, projectId: null, correctionId,
        notes: `${label} (giriş, katman #${item.layerId} karşılığı)`
      });
      await adjustBalance(conn, item.productId, item.warehouseId, item.unitCode, item.quantity);
      const [layerIns] = await conn.query(
        `INSERT INTO stock_cost_layers (
          product_id, warehouse_id, source_movement_id, quantity_original, quantity_remaining, unit_code,
          unit_cost_transaction, transaction_currency, unit_cost_local, unit_cost_base,
          fx_rate_to_local, fx_rate_to_base, pending_cost, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [item.productId, item.warehouseId, inbound.movementId, item.quantity, item.quantity, item.unitCode,
          item.unitCostTransaction, item.transactionCurrency, item.unitCostLocal, item.unitCostReporting,
          item.fxRateToLocal, item.fxRateToBase, new Date(item.layerCreatedAt)]
      );
      created.push({ fromLayerId: item.layerId, toLayerId: Number(layerIns.insertId), outMovementId: out.movementId, inMovementId: inbound.movementId, quantity: item.quantity });
    }

    const after = await buildPlan(conn);
    const ownersAfter = await ownerTotals(conn, plan);
    const problems = [];
    const groupsAfter = await groupState(conn, plan.groups);
    plan.groups.forEach((group, index) => {
      const now = groupsAfter[index];
      if (Math.abs(now.balance - group.balance) > QTY_EPS || Math.abs(now.layerTotal - group.layerTotal) > QTY_EPS) {
        problems.push({ code: 'BALANCE_CHANGED', group, now });
      }
    });
    if (after.plan.items.length) problems.push({ code: 'SOURCE_STILL_HOLDS', items: after.plan.items.map((i) => i.layerId) });
    const moved = new Map();
    for (const item of plan.items) {
      const k = `${item.productId}|${item.warehouseId}|${item.unitCode}`;
      const m = moved.get(k) || { quantity: 0, valueReporting: 0 };
      moved.set(k, { quantity: r6(m.quantity + item.quantity), valueReporting: r6(m.valueReporting + item.valueReporting) });
    }
    for (const [k, m] of moved) {
      const pick = (rows, owner) => rows.find((r) => r.key === k && r.owner === owner) || { quantity: 0, valueReporting: 0 };
      const fb = pick(ownersBefore, 'factory');
      const fa = pick(ownersAfter, 'factory');
      const sb = pick(ownersBefore, plan.sourceProject.id);
      const sa = pick(ownersAfter, plan.sourceProject.id);
      if (Math.abs(fa.quantity - fb.quantity - m.quantity) > QTY_EPS || Math.abs(fa.valueReporting - fb.valueReporting - m.valueReporting) > 0.000001
        || Math.abs(sb.quantity - sa.quantity - m.quantity) > QTY_EPS) {
        problems.push({ code: 'OWNER_TOTALS', key: k, moved: m, factory: [fb, fa], source: [sb, sa] });
      }
      const others = (rows) => rows.filter((r) => r.key === k && r.owner !== 'factory' && r.owner !== plan.sourceProject.id);
      if (JSON.stringify(stable(others(ownersBefore))) !== JSON.stringify(stable(others(ownersAfter)))) {
        problems.push({ code: 'OTHER_OWNERS_CHANGED', key: k });
      }
    }
    if (problems.length) {
      const err = new StockError('CORRECTION_VERIFY_FAILED', 'Geçiş sonrası mutabakat tutmadı; işlem geri alındı', 409);
      err.problems = problems;
      throw err;
    }
    await conn.query('UPDATE stock_corrections SET after_json = ? WHERE id = ?', [JSON.stringify({ created, owners: ownersAfter }), correctionId]);
    return { applied: true, correctionId, planHash, totals: plan.totals, created };
  }));
}

/** Geri alma yalnız açılan fabrika katmanları hiç kullanılmadıysa yapılır; aksi halde yedekten dönülür. */
async function rollbackFactoryStockMigration(userId, { key = DEFAULT_KEY } = {}) {
  return withMigrationLock(() => withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT * FROM stock_corrections WHERE correction_key = ? FOR UPDATE', [key]);
    const correction = rows[0];
    if (!correction || correction.correction_type !== MIGRATION_TYPE) throw new StockError('NOT_FOUND', 'Fabrika stok geçişi bulunamadı', 404);
    if (correction.status === 'rolled_back') return { alreadyRolledBack: true, correctionId: Number(correction.id) };
    const correctionId = Number(correction.id);
    const [source] = await conn.query('SELECT status, archived_at FROM projects WHERE project_code = ? FOR UPDATE', [SOURCE_PROJECT_CODE]);
    if (source[0] && (source[0].status === 'archived' || source[0].archived_at)) {
      throw new StockError('SOURCE_ARCHIVED', 'Eski proje arşivlendi; stok arşivli projeye geri yazılamaz', 409);
    }
    const [movs] = await conn.query(
      `SELECT id, movement_type, product_id, warehouse_id, unit_code, quantity
       FROM stock_movements WHERE source_type = 'stock_correction' AND source_id = ? ORDER BY id FOR UPDATE`,
      [correctionId]
    );
    const inIds = movs.filter((m) => m.movement_type === 'OWNERSHIP_CORRECTION_IN').map((m) => m.id);
    const [layers] = inIds.length
      ? await conn.query('SELECT id, quantity_original, quantity_remaining FROM stock_cost_layers WHERE source_movement_id IN (?) FOR UPDATE', [inIds])
      : [[]];
    const used = layers.filter((l) => Math.abs(Number(l.quantity_original) - Number(l.quantity_remaining)) > QTY_EPS);
    const [[consumed]] = layers.length
      ? await conn.query('SELECT COUNT(*) AS n FROM stock_cost_consumptions WHERE layer_id IN (?)', [layers.map((l) => l.id)])
      : [[{ n: 0 }]];
    if (used.length || Number(consumed.n) > 0) {
      throw new StockError('CORRECTION_LAYER_USED', 'Fabrikaya taşınan stok kullanılmış; geri alma için yedekten dönülmelidir', 409);
    }
    const [cons] = await conn.query('SELECT id, layer_id, quantity FROM stock_cost_consumptions WHERE correction_id = ?', [correctionId]);
    for (const row of cons) {
      const [upd] = await conn.query(
        `UPDATE stock_cost_layers SET quantity_remaining = quantity_remaining + ?
         WHERE id = ? AND quantity_remaining + ? <= quantity_original + 0.000001`,
        [row.quantity, row.layer_id, row.quantity]
      );
      if (upd.affectedRows !== 1) throw new StockError('CORRECTION_LAYER_CHANGED', 'Geri yazılacak katman değişti', 409);
    }
    await conn.query('DELETE FROM stock_cost_consumptions WHERE correction_id = ?', [correctionId]);
    if (layers.length) await conn.query('DELETE FROM stock_cost_layers WHERE id IN (?)', [layers.map((l) => l.id)]);
    for (const mov of movs) {
      const delta = mov.movement_type === 'OWNERSHIP_CORRECTION_OUT' ? Number(mov.quantity) : -Number(mov.quantity);
      await adjustBalance(conn, mov.product_id, mov.warehouse_id, mov.unit_code, delta);
    }
    if (movs.length) await conn.query('DELETE FROM stock_movements WHERE id IN (?)', [movs.map((m) => m.id)]);
    const stored = typeof correction.before_json === 'string' ? JSON.parse(correction.before_json) : correction.before_json;
    const { planHash } = await buildPlan(conn);
    if (planHash !== correction.plan_hash) {
      const err = new StockError('CORRECTION_ROLLBACK_MISMATCH', 'Geri alma sonrası durum geçiş öncesiyle aynı değil; işlem geri alındı', 409);
      err.expected = stored.plan.totals;
      throw err;
    }
    await conn.query(
      `UPDATE stock_corrections SET status = 'rolled_back', rolled_back_by = ?, rolled_back_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [userId, correctionId]
    );
    return { rolledBack: true, correctionId, removedMovements: movs.length };
  }));
}

module.exports = {
  MIGRATION_TYPE,
  SOURCE_PROJECT_CODE,
  DEFAULT_KEY,
  planFactoryStockMigration,
  applyFactoryStockMigration,
  rollbackFactoryStockMigration
};
