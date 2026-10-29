'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../config/db');
const { StockError, parseQty } = require('./stockCommon');
const { assertWarehouseAccess } = require('./stockWarehouseService');
const { getProductById } = require('./stockProductService');
const { recordOutbound } = require('./stockBalanceService');
const { assertProjectsOpen } = require('./projectEntryGuard');

const QTY_EPS = 0.000001;

function rowsOf(result) {
  if (Array.isArray(result) && Array.isArray(result[0])) return result[0];
  return result;
}

async function run(runner, sql, params) {
  return rowsOf(await runner.query(sql, params));
}

function sameQty(left, right) {
  return Math.abs(Number(left) - Number(right)) <= QTY_EPS;
}

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

function parseIdempotencyKey(headerValue) {
  if (headerValue == null) return null;
  const key = String(headerValue).trim();
  if (!key) return null;
  if (!IDEMPOTENCY_KEY_RE.test(key)) {
    throw new StockError('VALIDATION', 'İşlem anahtarı geçersiz', 400);
  }
  return key;
}

function requestFingerprint(body) {
  const allocations = parseAllocations(body?.allocations).map((item) => ({
    projectId: item.factory ? null : item.projectId,
    quantity: item.quantity
  }));
  allocations.sort((left, right) => {
    if (left.projectId == null && right.projectId != null) return -1;
    if (left.projectId != null && right.projectId == null) return 1;
    return Number(left.projectId) - Number(right.projectId) || left.quantity - right.quantity;
  });
  const notesRaw = body?.notes;
  const notes = notesRaw == null || String(notesRaw).trim() === '' ? null : String(notesRaw).trim();
  return crypto.createHash('sha256').update(JSON.stringify({
    productId: Number(body?.productId ?? body?.product_id),
    warehouseId: Number(body?.warehouseId ?? body?.warehouse_id),
    projectId: Number(body?.projectId ?? body?.project_id),
    quantity: parseQty(body?.quantity),
    notes,
    allocations
  })).digest('hex');
}

function parseStoredPayload(value) {
  if (value == null) return null;
  if (typeof value === 'string') return JSON.parse(value);
  if (Buffer.isBuffer(value)) return JSON.parse(value.toString('utf8'));
  return value;
}

async function claimStockOutRequest(conn, userId, key, hash) {
  try {
    await conn.query(
      `INSERT INTO stock_out_requests (user_id, idempotency_key, request_hash, http_status, response_json)
       VALUES (?, ?, ?, 0, JSON_OBJECT())`,
      [userId, key, hash]
    );
    return null;
  } catch (err) {
    if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) {
      throw new StockError(
        'STOCK_SCHEMA_PENDING',
        'Stok çıkış işlem anahtarı kurulumu eksik. Komut: npm run db:migrate. Bu istek migration başlatmaz.',
        503
      );
    }
    if (!(err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062))) throw err;
  }

  const [rows] = await conn.query(
    `SELECT request_hash, http_status, response_json
     FROM stock_out_requests
     WHERE user_id = ? AND idempotency_key = ?
     FOR UPDATE`,
    [userId, key]
  );
  const row = rows[0];
  if (!row) {
    throw new StockError('IDEMPOTENCY_CONFLICT', 'İşlem anahtarı şu anda kullanılıyor', 409);
  }
  if (row.request_hash !== hash) {
    throw new StockError(
      'IDEMPOTENCY_PAYLOAD_MISMATCH',
      'Aynı işlem anahtarı farklı bir stok çıkışı için kullanıldı',
      409
    );
  }
  if (Number(row.http_status) !== 201) {
    throw new StockError('IDEMPOTENCY_CONFLICT', 'İşlem anahtarı şu anda kullanılıyor', 409);
  }
  return parseStoredPayload(row.response_json);
}

async function loadStockPositions(runner, { productId, warehouseId, unitCode, lock = false }) {
  const params = { productId, warehouseId, unitCode };
  const broken = await run(runner, `
    SELECT pol.id
    FROM purchase_order_lines pol
    INNER JOIN purchase_orders po ON po.id = pol.order_id
    LEFT JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
    WHERE pol.product_id = :productId
      AND pol.warehouse_id = :warehouseId
      AND pol.unit_code = :unitCode
      AND pol.line_status = 'active'
      AND po.status <> 'cancelled'
      AND (pol.request_line_id IS NULL OR prl.id IS NULL OR (prl.project_id IS NULL AND prl.factory_id IS NULL))
    LIMIT 1
  `, params);
  if (broken.length) {
    throw new StockError(
      'PROJECT_LINE_MISSING',
      'Satın alma satırının proje ilişkisi yok. Üst talebin projesine düşülmez.',
      409
    );
  }
  const receivedRows = await run(runner, `
    SELECT prl.project_id AS projectId,
           p.project_code AS projectCode,
           p.project_name AS projectName,
           COALESCE(SUM(pol.received_qty), 0) AS received,
           MAX(pol.unit_code) AS unitCode
    FROM purchase_order_lines pol
    INNER JOIN purchase_orders po ON po.id = pol.order_id
    INNER JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
    INNER JOIN projects p ON p.id = prl.project_id
    WHERE pol.product_id = :productId
      AND pol.warehouse_id = :warehouseId
      AND pol.unit_code = :unitCode
      AND pol.line_status = 'active'
      AND po.status <> 'cancelled'
    GROUP BY prl.project_id, p.project_code, p.project_name
  `, params);
  const issuedRows = await run(runner, `
    SELECT sm.project_id AS projectId,
           p.project_code AS projectCode,
           p.project_name AS projectName,
           COALESCE(SUM(sm.quantity), 0) AS issued
    FROM stock_movements sm
    INNER JOIN projects p ON p.id = sm.project_id
    WHERE sm.product_id = :productId
      AND sm.warehouse_id = :warehouseId
      AND sm.unit_code = :unitCode
      AND sm.movement_type = 'PROJECT_ISSUE_OUT'
      AND sm.project_id IS NOT NULL
    GROUP BY sm.project_id, p.project_code, p.project_name
  `, params);
  const balanceRows = await run(runner, `
    SELECT quantity FROM product_stock_balances
    WHERE product_id = :productId AND warehouse_id = :warehouseId AND unit_code = :unitCode
    LIMIT 1
  `, params);
  if (lock) {
    await run(runner, `
      SELECT scl.id
      FROM stock_cost_layers scl
      WHERE scl.product_id = :productId AND scl.warehouse_id = :warehouseId
        AND scl.unit_code = :unitCode AND scl.quantity_remaining > 0
      FOR UPDATE
    `, params);
  }
  // Kullanılabilir miktar consumeFifoLayers ile aynı süzgeçten gelir: katmanın sahibi kaynak hareketin project_id'sidir.
  const layerRows = await run(runner, `
    SELECT src.project_id AS projectId,
           p.project_code AS projectCode,
           p.project_name AS projectName,
           COALESCE(SUM(scl.quantity_remaining), 0) AS remaining
    FROM stock_cost_layers scl
    INNER JOIN stock_movements src ON src.id = scl.source_movement_id
    LEFT JOIN projects p ON p.id = src.project_id
    WHERE scl.product_id = :productId
      AND scl.warehouse_id = :warehouseId
      AND scl.unit_code = :unitCode
      AND scl.quantity_remaining > 0
    GROUP BY src.project_id, p.project_code, p.project_name
  `, params);

  const byProject = new Map();
  const ensure = (row) => {
    const key = String(row.projectId);
    if (!byProject.has(key)) {
      byProject.set(key, {
        projectId: Number(row.projectId),
        projectCode: row.projectCode,
        projectName: row.projectName,
        received: 0,
        issued: 0,
        remaining: 0,
        unitCode
      });
    }
    return byProject.get(key);
  };
  for (const row of receivedRows) ensure(row).received = Number(row.received || 0);
  for (const row of issuedRows) ensure(row).issued = Number(row.issued || 0);

  let factoryStock = 0;
  let layerTotal = 0;
  for (const row of layerRows) {
    const qty = Number(row.remaining || 0);
    layerTotal += qty;
    if (row.projectId == null) factoryStock += qty;
    else ensure(row).remaining = qty;
  }

  const onHand = Number(balanceRows[0]?.quantity || 0);
  return {
    projects: [...byProject.values()],
    onHand,
    factoryStock,
    layerTotal,
    untracked: onHand - layerTotal,
    unitCode
  };
}

function projectPosition(snapshot, projectId) {
  return snapshot.projects.find((item) => item.projectId === Number(projectId)) || {
    projectId: Number(projectId),
    received: 0,
    issued: 0,
    remaining: 0,
    unitCode: snapshot.unitCode
  };
}

function parseAllocations(raw) {
  if (!Array.isArray(raw) || !raw.length) return [];
  const seen = new Set();
  const allocations = [];
  for (const item of raw) {
    const quantity = Number(item?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    const factory = item?.projectId == null || item?.projectId === '' || item?.factory === true;
    const projectId = factory ? null : Number(item.projectId);
    if (!factory && !projectId) {
      throw new StockError('STOCK_OUT_ALLOCATION_MISMATCH', 'Stok düşülecek proje seçilmelidir', 400);
    }
    const key = factory ? 'factory' : String(projectId);
    if (seen.has(key)) {
      throw new StockError('STOCK_OUT_ALLOCATION_MISMATCH', 'Aynı proje birden fazla seçilemez', 400);
    }
    seen.add(key);
    allocations.push({ projectId, quantity, factory });
  }
  return allocations;
}

async function createStockOut(userId, body, idempotencyKey = null) {
  const productId = body?.productId ?? body?.product_id;
  const warehouseId = body?.warehouseId ?? body?.warehouse_id;
  const projectId = body?.projectId ?? body?.project_id;
  const quantity = parseQty(body?.quantity);
  const notes = body?.notes ?? null;
  const allocations = parseAllocations(body?.allocations);

  if (!projectId) {
    throw new StockError('VALIDATION', 'Proje seçimi zorunludur', 400);
  }
  if (!productId || !warehouseId) {
    throw new StockError('VALIDATION', 'Ürün ve depo zorunludur', 400);
  }

  const product = await getProductById(productId);
  if (!product) throw new StockError('NOT_FOUND', 'Ürün bulunamadı', 404);
  await assertWarehouseAccess(userId, warehouseId);

  const destinationRows = await query(
    `SELECT project_code, project_name FROM projects WHERE id = :id LIMIT 1`,
    { id: projectId }
  );
  const destination = destinationRows[0];
  await assertProjectsOpen([projectId], (message) => new StockError('PROJECT_ARCHIVED', message, 409));
  const destinationLabel = destination
    ? `${destination.project_code} ${destination.project_name}`
    : String(projectId);

  const requestKey = idempotencyKey ? parseIdempotencyKey(idempotencyKey) : null;
  const requestHash = requestKey ? requestFingerprint(body) : null;

  const outcome = await withTransaction(async (conn) => {
    if (requestKey) {
      const replay = await claimStockOutRequest(conn, userId, requestKey, requestHash);
      if (replay) return { replayed: true, payload: replay };
    }
    await conn.query(
      `SELECT id FROM product_stock_balances
       WHERE product_id = ? AND warehouse_id = ? AND unit_code = ?
       FOR UPDATE`,
      [productId, warehouseId, product.unitCode]
    );
    const snapshot = await loadStockPositions(conn, {
      productId: Number(productId),
      warehouseId: Number(warehouseId),
      unitCode: product.unitCode,
      lock: true
    });
    const own = projectPosition(snapshot, projectId);
    const ownUse = Math.min(quantity, Math.max(own.remaining, 0));
    const gap = quantity - ownUse;
    const selected = allocations.reduce((sum, item) => sum + item.quantity, 0);
    if (!sameQty(selected, gap)) {
      throw new StockError('STOCK_OUT_ALLOCATION_MISMATCH', 'Seçilen miktar açık miktara eşit olmalı', 400);
    }

    for (const item of allocations) {
      if (!item.factory && item.projectId === Number(projectId)) {
        throw new StockError('STOCK_OUT_ALLOCATION_EXCEEDS', 'Çıkış yapılan projenin stoğu zaten kullanıldı', 400);
      }
      const available = item.factory
        ? snapshot.factoryStock
        : (projectPosition(snapshot, item.projectId).remaining);
      if (item.quantity > available + QTY_EPS) {
        throw new StockError('STOCK_OUT_ALLOCATION_EXCEEDS', 'Seçilen proje stoğu yetersiz', 400);
      }
    }

    const created = [];
    if (ownUse > QTY_EPS) {
      created.push(await recordOutbound(conn, {
        userId,
        productId,
        warehouseId,
        quantity: ownUse,
        unitCode: product.unitCode,
        movementType: 'PROJECT_ISSUE_OUT',
        projectId,
        consumerProjectId: projectId,
        notes
      }));
    }
    for (const item of allocations) {
      const sourceNote = notes ? `${notes} (${destinationLabel})` : destinationLabel;
      created.push(await recordOutbound(conn, {
        userId,
        productId,
        warehouseId,
        quantity: item.quantity,
        unitCode: product.unitCode,
        movementType: 'PROJECT_ISSUE_OUT',
        projectId: item.factory ? null : item.projectId,
        consumerProjectId: projectId,
        notes: sourceNote,
        allowUnassigned: item.factory
      }));
    }
    const payload = { movement: created[0] || null, movements: created };
    if (requestKey) {
      await conn.query(
        `UPDATE stock_out_requests
         SET http_status = 201, response_json = ?
         WHERE user_id = ? AND idempotency_key = ?`,
        [JSON.stringify(payload), userId, requestKey]
      );
    }
    return { replayed: false, payload };
  });

  return outcome;
}

async function getProjectPurchasedQty(userId, { projectId, productId, warehouseId }) {
  const pid = Number(projectId);
  const prod = Number(productId);
  const wid = Number(warehouseId);
  if (!pid || !prod || !wid) {
    throw new StockError('VALIDATION', 'Proje, ürün ve depo zorunludur', 400);
  }
  await assertWarehouseAccess(userId, wid);
  const product = await getProductById(prod);
  if (!product) throw new StockError('NOT_FOUND', 'Ürün bulunamadı', 404);

  const snapshot = await loadStockPositions({ query }, {
    productId: prod,
    warehouseId: wid,
    unitCode: product.unitCode
  });
  const own = projectPosition(snapshot, pid);
  const sources = snapshot.projects
    .filter((item) => item.projectId !== pid && item.remaining > QTY_EPS)
    .map((item) => ({
      projectId: item.projectId,
      projectCode: item.projectCode,
      projectName: item.projectName,
      remaining: item.remaining
    }))
    .sort((a, b) => String(a.projectName).localeCompare(String(b.projectName), 'tr'));

  return {
    purchased: own.received,
    issued: own.issued,
    quantity: own.remaining,
    onHand: snapshot.onHand,
    factoryStock: snapshot.factoryStock > QTY_EPS ? snapshot.factoryStock : 0,
    unitCode: product.unitCode,
    sources
  };
}

module.exports = {
  createStockOut,
  getProjectPurchasedQty,
  parseIdempotencyKey,
  claimStockOutRequest,
  loadStockPositions
};
