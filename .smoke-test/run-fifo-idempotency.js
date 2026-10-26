'use strict';

process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3307';
process.env.DB_USER = 'root';
process.env.DB_PASSWORD = '';
process.env.DB_NAME = 'factoryos_v3_test_20261020_fifo';
process.env.PORT = '3018';
process.env.REMOTE_ACCESS_ENABLED = 'false';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const mysql = require('../node_modules/mysql2/promise');

const DB_NAME = process.env.DB_NAME;
const BASE = 'http://127.0.0.1:3018';
const ROOT = path.join(__dirname, '..');
const results = [];
let failed = 0;
let server;
let conn;

function record(entry) {
  results.push({ executed: true, channel: 'HTTP API', ...entry });
  console.log(`${entry.status} ${entry.id} ${entry.actual}`);
  if (entry.status === 'FAIL') failed += 1;
}

function detail(res) {
  const data = res?.data || {};
  return `${res?.status || ''} ${data.error || ''} ${data.message || ''}`.trim();
}

function near(actual, expected) {
  return Math.abs(Number(actual) - Number(expected)) < 0.001;
}

class Client {
  constructor() { this.cookie = ''; }
  async call(method, urlPath, body, extraHeaders) {
    const headers = { 'content-type': 'application/json', cookie: this.cookie, ...(extraHeaders || {}) };
    const res = await fetch(BASE + urlPath, {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body)
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 400) }; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, data };
  }
  get(p) { return this.call('GET', p); }
  post(p, body, headers) { return this.call('POST', p, body, headers); }
  patch(p, body) { return this.call('PATCH', p, body); }
}

function runNode(script, args = []) {
  const child = spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    env: process.env,
    encoding: 'utf8'
  });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.status !== 0) throw new Error(`${script} çıktı ${child.status}`);
}

async function issueRows(movementIds) {
  if (!movementIds.length) return [];
  const [rows] = await conn.query(
    `SELECT sm.id, sm.movement_no, sm.movement_type, sm.project_id, sm.consumer_project_id,
            sm.quantity, sm.cost_local, src.project_id AS layer_owner, scl.unit_cost_local,
            scc.quantity AS consumed_qty
     FROM stock_movements sm
     INNER JOIN stock_cost_consumptions scc ON scc.movement_id = sm.id
     INNER JOIN stock_cost_layers scl ON scl.id = scc.layer_id
     INNER JOIN stock_movements src ON src.id = scl.source_movement_id
     WHERE sm.id IN (${movementIds.map(() => '?').join(',')})
     ORDER BY sm.id, scl.id`,
    movementIds
  );
  return rows;
}

async function layerRemaining(productId, ownerId) {
  const [rows] = await conn.query(
    `SELECT COALESCE(SUM(scl.quantity_remaining), 0) AS remaining
     FROM stock_cost_layers scl
     INNER JOIN stock_movements src ON src.id = scl.source_movement_id
     WHERE scl.product_id = ? AND src.project_id <=> ?`,
    [productId, ownerId]
  );
  return Number(rows[0].remaining);
}

async function issueCount(productId) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS total FROM stock_movements
     WHERE product_id = ? AND movement_type = 'PROJECT_ISSUE_OUT'`,
    [productId]
  );
  return Number(rows[0].total);
}

async function main() {
  if (DB_NAME === 'factoryos_v3' || process.env.DB_PORT === '3306' || process.env.DB_USER === 'factoryos') {
    throw new Error('LIVE_DATABASE_REFUSED');
  }
  const adminConn = await mysql.createConnection({
    host: '127.0.0.1', port: 3307, user: 'root', password: ''
  });
  const [guard] = await adminConn.query('SELECT @@port AS port, @@datadir AS datadir');
  const datadir = String(guard[0].datadir || '').replace(/\\/g, '/');
  if (Number(guard[0].port) !== 3307 || !datadir.includes('/.smoke-test/mysql-data/')) {
    throw new Error('ISOLATION_GUARD_FAILED');
  }
  await adminConn.query(
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await adminConn.end();

  runNode('scripts/run-migration.js');
  runNode('scripts/run-seed.js');
  runNode('scripts/modules-register.js');

  conn = await mysql.createConnection({
    host: '127.0.0.1', port: 3307, user: 'root', password: '', database: DB_NAME
  });
  const [target] = await conn.query('SELECT DATABASE() AS db, @@port AS port, @@datadir AS datadir');
  const targetDir = String(target[0].datadir || '').replace(/\\/g, '/');
  if (target[0].db !== DB_NAME || Number(target[0].port) !== 3307 || !targetDir.includes('/.smoke-test/mysql-data/')) {
    throw new Error('ISOLATION_GUARD_FAILED');
  }

  const logPath = path.join(__dirname, 'fifo-api.log');
  const log = fs.openSync(logPath, 'w');
  server = spawn(process.execPath, ['backend/server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', log, log]
  });
  const started = Date.now();
  let healthy = false;
  while (Date.now() - started < 20000) {
    try {
      const health = await fetch(`${BASE}/api/health`);
      if (health.status === 200) { healthy = true; break; }
    } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!healthy) throw new Error('FIFO_API_HEALTH_TIMEOUT');

  const admin = new Client();
  const login = await admin.post('/api/auth/login', { username: 'admin', password: '1234' });
  if (!login.ok) throw new Error(`LOGIN ${detail(login)}`);
  const userId = login.data?.user?.id;

  const projectList = await admin.get('/api/projects?status=all');
  if (!projectList.ok) throw new Error(`Proje listesi ${detail(projectList)}`);
  const projects = {};
  const wanted = [['FIFOA', 'FIFO PROJE A'], ['FIFOB', 'FIFO PROJE B'], ['FIFOC', 'FIFO PROJE C']];
  const missing = wanted.filter(([, projectName]) => !(projectList.data.projects || []).some((item) => item.projectName === projectName));
  let customerId = null;
  if (missing.length) {
    const customer = await admin.post('/api/companies', {
      name: 'FIFO Müşteri A.Ş.', isCustomer: true, countryCode: 'UZ'
    });
    if (!customer.ok) throw new Error(`Müşteri ${detail(customer)}`);
    customerId = customer.data.company.id;
  }
  for (const [shortCode, projectName] of wanted) {
    const existing = (projectList.data.projects || []).find((item) => item.projectName === projectName);
    if (existing) {
      projects[shortCode] = existing;
      continue;
    }
    const created = await admin.post('/api/projects', {
      projectShortCode: shortCode, projectName, customerPartyId: customerId, status: 'active'
    });
    if (!created.ok) throw new Error(`Proje ${shortCode} ${detail(created)}`);
    projects[shortCode] = created.data.project;
  }
  const projectA = projects.FIFOA.id;
  const projectB = projects.FIFOB.id;
  const projectC = projects.FIFOC.id;

  const unit = await admin.post('/api/stock/units', { unitCode: 'PLK', unitName: 'Plaka' });
  if (!unit.ok && unit.status !== 409) throw new Error(`Birim ${detail(unit)}`);
  const warehouse = await admin.post('/api/stock/warehouses', { name: 'FIFO Depo', location: 'Test' });
  if (!warehouse.ok) throw new Error(`Depo ${detail(warehouse)}`);
  const warehouseId = warehouse.data.warehouse.id;
  const sub = await admin.post(`/api/stock/warehouses/${warehouseId}/subcategories`, { categoryName: 'Levha' });
  if (!sub.ok) throw new Error(`Alt depo ${detail(sub)}`);
  const subcategoryId = sub.data.subcategory.id;

  async function makeProduct(materialName) {
    const created = await admin.post('/api/stock/products', {
      warehouseId, subcategoryId, materialName, unitCode: 'PLK', thicknessMm: 18
    });
    if (!created.ok) throw new Error(`Ürün ${materialName} ${detail(created)}`);
    return created.data.product;
  }
  const plate = await makeProduct('FIFO Plaka');
  const control = await makeProduct('FIFO Kontrol');

  const supplier = await admin.post('/api/purchasing/suppliers', {
    supplierName: 'FIFO Tedarikçi', countryCode: 'UZ'
  });
  if (!supplier.ok) throw new Error(`Tedarikçi ${detail(supplier)}`);
  const supplierId = supplier.data.supplier.id;

  async function receive(spec) {
    const created = await admin.post('/api/purchasing/requests', {
      projectId: spec.projectId,
      title: spec.title,
      lines: [{
        projectId: spec.projectId,
        warehouseId,
        subcategoryId,
        productId: spec.product.id,
        unitCode: 'PLK',
        requestedQty: spec.qty
      }]
    });
    if (!created.ok) throw new Error(`${spec.title} talep ${detail(created)}`);
    const requestId = created.data.request.id;
    const submitted = await admin.post(`/api/purchasing/requests/${requestId}/submit`, {});
    if (!submitted.ok) throw new Error(`${spec.title} gönderim ${detail(submitted)}`);
    const approved = await admin.post(`/api/purchasing/requests/${requestId}/approve`, {});
    if (!approved.ok) throw new Error(`${spec.title} onay ${detail(approved)}`);
    const orderId = approved.data.order.id;
    const started = await admin.post(`/api/purchasing/orders/${orderId}/start-processing`, {});
    if (!started.ok) throw new Error(`${spec.title} işleme ${detail(started)}`);
    const loaded = await admin.get(`/api/purchasing/orders/${orderId}`);
    const line = (loaded.data.order || loaded.data).lines[0];
    const priced = await admin.patch(`/api/purchasing/orders/${orderId}`, {
      supplierId,
      transactionCurrency: 'UZS',
      fxRateToLocal: 12050,
      lines: [{
        id: line.id,
        quantity: spec.qty,
        supplierId,
        unitPriceTransaction: spec.unitPrice,
        transactionCurrency: 'UZS',
        fxRateToLocal: 12050
      }]
    });
    if (!priced.ok) throw new Error(`${spec.title} fiyat ${detail(priced)}`);
    const completed = await admin.post(`/api/purchasing/orders/${orderId}/complete`, {});
    if (!completed.ok) throw new Error(`${spec.title} tamamlama ${detail(completed)}`);
    const accepted = await admin.post(`/api/stock/receipts/${orderId}/accept`, {
      notes: spec.title,
      lines: [{ lineId: line.id, receivedQty: spec.qty }]
    });
    if (!accepted.ok) throw new Error(`${spec.title} kabul ${detail(accepted)}`);
  }

  await receive({ title: 'B pahalı', projectId: projectB, product: plate, qty: 10, unitPrice: 200000 });
  await receive({ title: 'A eski ucuz', projectId: projectA, product: plate, qty: 5, unitPrice: 100000 });
  await receive({ title: 'A yeni pahalı', projectId: projectA, product: plate, qty: 5, unitPrice: 300000 });
  await receive({ title: 'Kontrol A', projectId: projectA, product: control, qty: 10, unitPrice: 150000 });
  await receive({ title: 'Kontrol B', projectId: projectB, product: control, qty: 5, unitPrice: 250000 });

  const [balanceUpdate] = await conn.query(
    `UPDATE product_stock_balances SET quantity = quantity + 4
     WHERE product_id = ? AND warehouse_id = ? AND unit_code = 'PLK'`,
    [plate.id, warehouseId]
  );
  if (balanceUpdate.affectedRows !== 1) throw new Error('FACTORY_BALANCE_FIXTURE_FAILED');
  const [factoryMovement] = await conn.query(
    `INSERT INTO stock_movements (
      movement_no, movement_type, product_id, warehouse_id, quantity, unit_code,
      project_id, movement_date, notes, created_by
    ) VALUES ('MOV-000090', 'RECEIPT_IN', ?, ?, 4, 'PLK', NULL, CURDATE(), 'fifo factory fixture', ?)`,
    [plate.id, warehouseId, userId]
  );
  await conn.query(
    `INSERT INTO stock_cost_layers (
      product_id, warehouse_id, source_movement_id, quantity_original, quantity_remaining, unit_code,
      unit_cost_local, unit_cost_base, pending_cost
    ) VALUES (?, ?, ?, 4, 4, 'PLK', 50000, 4.149378, 0)`,
    [plate.id, warehouseId, factoryMovement.insertId]
  );

  async function postOut(body, key) {
    const headers = key ? { 'Idempotency-Key': key } : {};
    return admin.post('/api/stock/out', body, headers);
  }

  const older = await postOut({
    productId: plate.id, warehouseId, projectId: projectA, quantity: 5, notes: 'A eski katman'
  });
  const olderRows = older.ok ? await issueRows([older.data.movement.movementId]) : [];
  const olderOk = older.ok
    && olderRows.length === 1
    && Number(olderRows[0].layer_owner) === projectA
    && near(olderRows[0].cost_local, 500000)
    && near(olderRows[0].unit_cost_local, 100000)
    && olderRows[0].movement_type === 'PROJECT_ISSUE_OUT'
    && Number(olderRows[0].consumer_project_id) === projectA
    && await layerRemaining(plate.id, projectB) === 10
    && await layerRemaining(plate.id, null) === 4;
  record({
    id: 'FIFO-KAYNAK-A',
    name: 'Eski B katmanı dururken A çıkışı A katmanını tüketir',
    status: olderOk ? 'PASS' : 'FAIL',
    expected: '5 plaka, sahip A, 500.000,00 UZS; B kalan 10',
    actual: older.ok ? `sahip ${olderRows.map((row) => row.layer_owner).join(',')} maliyet ${olderRows.map((row) => row.cost_local).join(',')}` : detail(older)
  });

  const newer = await postOut({
    productId: plate.id, warehouseId, projectId: projectA, quantity: 2, notes: 'A yeni katman'
  });
  const newerRows = newer.ok ? await issueRows([newer.data.movement.movementId]) : [];
  const newerOk = newer.ok
    && newerRows.length === 1
    && Number(newerRows[0].layer_owner) === projectA
    && near(newerRows[0].unit_cost_local, 300000)
    && near(newerRows[0].cost_local, 600000)
    && await layerRemaining(plate.id, projectB) === 10;
  record({
    id: 'FIFO-SIRA',
    name: 'Aynı kaynağın sonraki katmanı created_at sırasıyla tüketilir',
    status: newerOk ? 'PASS' : 'FAIL',
    expected: '2 plaka, birim 300.000,00 UZS',
    actual: newer.ok ? `birim ${newerRows[0]?.unit_cost_local} maliyet ${newerRows[0]?.cost_local}` : detail(newer)
  });

  const beforeFactoryA = await layerRemaining(plate.id, projectA);
  const beforeFactoryB = await layerRemaining(plate.id, projectB);
  const factoryKey = crypto.randomUUID();
  const factoryBody = {
    productId: plate.id,
    warehouseId,
    projectId: projectC,
    quantity: 2,
    notes: 'fabrika kaynak',
    allocations: [{ projectId: null, quantity: 2 }]
  };
  const factory = await postOut(factoryBody, factoryKey);
  const factoryRows = factory.ok ? await issueRows([factory.data.movement.movementId]) : [];
  const factoryReplay = await postOut(factoryBody, factoryKey);
  const factoryOk = factory.ok
    && factoryRows.length === 1
    && factoryRows[0].layer_owner == null
    && near(factoryRows[0].unit_cost_local, 50000)
    && near(factoryRows[0].cost_local, 100000)
    && factoryRows[0].project_id == null
    && Number(factoryRows[0].consumer_project_id) === projectC
    && await layerRemaining(plate.id, projectA) === beforeFactoryA
    && await layerRemaining(plate.id, projectB) === beforeFactoryB
    && await layerRemaining(plate.id, null) === 2
    && factoryReplay.ok
    && factoryReplay.data.movement.movementId === factory.data.movement.movementId
    && await issueCount(plate.id) === 3;
  record({
    id: 'FIFO-FABRIKA',
    name: 'Fabrika kaynağı yalnız fabrika katmanını tüketir ve tekrar aynı sonucu döner',
    status: factoryOk ? 'PASS' : 'FAIL',
    expected: 'Sahip boş, birim 50.000,00 UZS; A ve B değişmez',
    actual: factory.ok ? `sahip ${factoryRows[0]?.layer_owner} tekrar ${factoryReplay.data?.movement?.movementId}` : detail(factory)
  });

  const beforeMulti = await issueCount(plate.id);
  const multiKey = crypto.randomUUID();
  const multiBody = {
    productId: plate.id,
    warehouseId,
    projectId: projectA,
    quantity: 5,
    notes: 'cok kaynak',
    allocations: [{ projectId: projectB, quantity: 2 }]
  };
  const multi = await postOut(multiBody, multiKey);
  const multiIds = multi.ok ? multi.data.movements.map((item) => item.movementId) : [];
  const multiRows = multi.ok ? await issueRows(multiIds) : [];
  const ownRow = multiRows.find((row) => Number(row.project_id) === Number(projectA));
  const otherRow = multiRows.find((row) => Number(row.project_id) === Number(projectB));
  const multiReplay = await postOut(multiBody, multiKey);
  const multiMismatch = await postOut({ ...multiBody, quantity: 1, allocations: [{ projectId: projectB, quantity: 1 }] }, multiKey);
  const multiOk = multi.ok
    && multi.data.movements.length === 2
    && ownRow && near(ownRow.quantity, 3) && near(ownRow.cost_local, 900000) && Number(ownRow.layer_owner) === Number(projectA)
    && otherRow && near(otherRow.quantity, 2) && near(otherRow.cost_local, 400000) && Number(otherRow.layer_owner) === Number(projectB)
    && Number(ownRow.consumer_project_id) === Number(projectA)
    && Number(otherRow.consumer_project_id) === Number(projectA)
    && multiReplay.ok
    && multiReplay.data.movements.map((item) => item.movementId).join(',') === multiIds.join(',')
    && await issueCount(plate.id) === beforeMulti + 2
    && multiMismatch.status === 409
    && multiMismatch.data?.error === 'IDEMPOTENCY_PAYLOAD_MISMATCH'
    && await issueCount(plate.id) === beforeMulti + 2;
  record({
    id: 'FIFO-COK-KAYNAK',
    name: 'Kendi stok önce, açık miktar B kaynağından; tek anahtar iki hareketi korur',
    status: multiOk ? 'PASS' : 'FAIL',
    expected: '3 x 300.000,00 A ve 2 x 200.000,00 B; farklı içerik 409',
    actual: multi.ok
      ? `hareket ${multiRows.map((row) => `${row.project_id}:${row.cost_local}`).join(' | ')} uyuşmazlık ${detail(multiMismatch)}`
      : detail(multi)
  });

  const sameKey = crypto.randomUUID();
  const sameBody = {
    productId: plate.id, warehouseId, projectId: projectA, quantity: 1, notes: 'ayni anahtar',
    allocations: [{ projectId: projectB, quantity: 1 }]
  };
  const first = await postOut(sameBody, sameKey);
  const second = await postOut(sameBody, sameKey);
  const sameCount = await issueCount(plate.id);
  const sameOk = first.ok && second.ok
    && first.data.movement.movementId === second.data.movement.movementId
    && near((await issueRows([first.data.movement.movementId]))[0].cost_local, 200000);
  record({
    id: 'IDEM-TEKRAR',
    name: 'Aynı anahtar ve aynı istek yeni çıkış açmaz',
    status: sameOk ? 'PASS' : 'FAIL',
    expected: 'Tek hareket, 200.000,00 UZS',
    actual: `${detail(first)} / ${detail(second)} hareket ${sameCount}`
  });

  const parallelKey = crypto.randomUUID();
  const parallelBody = {
    productId: plate.id, warehouseId, projectId: projectA, quantity: 1, notes: 'es zamanli ayni',
    allocations: [{ projectId: projectB, quantity: 1 }]
  };
  const beforeParallel = await issueCount(plate.id);
  const [left, right] = await Promise.all([
    postOut(parallelBody, parallelKey),
    postOut(parallelBody, parallelKey)
  ]);
  const afterParallel = await issueCount(plate.id);
  const parallelIds = [left, right].filter((res) => res.ok).map((res) => res.data.movement.movementId);
  const parallelOk = left.status === 201 && right.status === 201
    && parallelIds[0] === parallelIds[1]
    && afterParallel === beforeParallel + 1;
  record({
    id: 'IDEM-ESZAMANLI',
    name: 'Eşzamanlı aynı anahtar tek çıkış oluşturur',
    status: parallelOk ? 'PASS' : 'FAIL',
    expected: 'İki yanıt 201, hareket artışı 1',
    actual: `${left.status}/${right.status} artış ${afterParallel - beforeParallel}`
  });

  const beforeDistinct = await issueCount(plate.id);
  const distinctA = await postOut({
    productId: plate.id, warehouseId, projectId: projectA, quantity: 1, notes: 'meşru bir',
    allocations: [{ projectId: projectB, quantity: 1 }]
  }, crypto.randomUUID());
  const distinctB = await postOut({
    productId: plate.id, warehouseId, projectId: projectA, quantity: 1, notes: 'meşru iki',
    allocations: [{ projectId: projectB, quantity: 1 }]
  }, crypto.randomUUID());
  const distinctOk = distinctA.ok && distinctB.ok
    && distinctA.data.movement.movementId !== distinctB.data.movement.movementId
    && await issueCount(plate.id) === beforeDistinct + 2;
  record({
    id: 'IDEM-FARKLI',
    name: 'Farklı anahtarlar iki meşru çıkış açar',
    status: distinctOk ? 'PASS' : 'FAIL',
    expected: 'İki ayrı hareket',
    actual: `${distinctA.data?.movement?.movementId} / ${distinctB.data?.movement?.movementId}`
  });

  const beforePlain = await issueCount(plate.id);
  const plain = await postOut({
    productId: plate.id, warehouseId, projectId: projectA, quantity: 1, notes: 'anahtarsiz',
    allocations: [{ projectId: projectB, quantity: 1 }]
  });
  record({
    id: 'IDEM-ANAHTARSIZ',
    name: 'Anahtarsız çağrı yeni çıkış açmaya devam eder',
    status: plain.ok && await issueCount(plate.id) === beforePlain + 1 ? 'PASS' : 'FAIL',
    expected: '201 ve bir hareket',
    actual: detail(plain)
  });

  const beforeRace = await issueCount(plate.id);
  const [raceA, raceB] = await Promise.all([
    postOut({
      productId: plate.id, warehouseId, projectId: projectA, quantity: 3, notes: 'yaris bir',
      allocations: [{ projectId: projectB, quantity: 3 }]
    }, crypto.randomUUID()),
    postOut({
      productId: plate.id, warehouseId, projectId: projectA, quantity: 3, notes: 'yaris iki',
      allocations: [{ projectId: projectB, quantity: 3 }]
    }, crypto.randomUUID())
  ]);
  const raceSuccess = [raceA, raceB].filter((res) => res.status === 201).length;
  record({
    id: 'IDEM-YARIS',
    name: 'Kalanı birlikte aşan iki farklı anahtardan biri geçer',
    status: raceSuccess === 1 && await issueCount(plate.id) === beforeRace + 1 ? 'PASS' : 'FAIL',
    expected: 'Tam bir başarı',
    actual: `${detail(raceA)} / ${detail(raceB)}`
  });

  const [shrunk] = await conn.query(
    `UPDATE stock_cost_layers scl
     INNER JOIN stock_movements src ON src.id = scl.source_movement_id
     SET scl.quantity_remaining = 1
     WHERE scl.product_id = ? AND src.project_id = ?`,
    [control.id, projectB]
  );
  if (shrunk.affectedRows !== 1) throw new Error('SHORTAGE_FIXTURE_FAILED');
  const beforeShort = await issueCount(control.id);
  const shortKey = crypto.randomUUID();
  const [balanceBefore] = await conn.query(
    'SELECT quantity FROM product_stock_balances WHERE product_id = ? AND warehouse_id = ?',
    [control.id, warehouseId]
  );
  const shortage = await postOut({
    productId: control.id,
    warehouseId,
    projectId: projectA,
    quantity: 12,
    notes: 'katman yetmez',
    allocations: [{ projectId: projectB, quantity: 2 }]
  }, shortKey);
  const [balanceAfter] = await conn.query(
    'SELECT quantity FROM product_stock_balances WHERE product_id = ? AND warehouse_id = ?',
    [control.id, warehouseId]
  );
  const [keyRows] = await conn.query(
    'SELECT COUNT(*) AS total FROM stock_out_requests WHERE idempotency_key = ?',
    [shortKey]
  );
  const shortageOk = shortage.status === 409
    && shortage.data?.error === 'INSUFFICIENT_STOCK'
    && await issueCount(control.id) === beforeShort
    && await layerRemaining(control.id, projectA) === 10
    && await layerRemaining(control.id, projectB) === 1
    && near(balanceAfter[0].quantity, balanceBefore[0].quantity)
    && Number(keyRows[0].total) === 0;
  record({
    id: 'FIFO-YETERSIZ',
    name: 'Seçilen kaynakta katman yetmezse yarım hareket ve anahtar kaydı kalmaz',
    status: shortageOk ? 'PASS' : 'FAIL',
    expected: '409, A kalan 10, B kalan 1, bakiye aynı',
    actual: `${detail(shortage)} A ${await layerRemaining(control.id, projectA)} B ${await layerRemaining(control.id, projectB)}`
  });

  const [negative] = await conn.query(
    'SELECT COUNT(*) AS total FROM product_stock_balances WHERE quantity < 0'
  );
  record({
    id: 'STOK-NEGATIF',
    name: 'Bakiye negatif olmadı',
    status: Number(negative[0].total) === 0 ? 'PASS' : 'FAIL',
    expected: '0 negatif bakiye',
    actual: String(negative[0].total)
  });

  record({
    id: 'UI-CIKIS',
    name: 'Stok çıkış ekranı tıklama',
    status: 'NOT RUN',
    channel: 'UI',
    expected: 'Ekrandan çıkış, anahtar ve buton kilidi',
    actual: 'Tarayıcı tıklaması yapılmadı'
  });

  const reportPath = path.join(ROOT, 'reports', 'smoke-test', '2026-10-20-fifo-idempotency.json');
  fs.writeFileSync(reportPath, JSON.stringify({
    database: DB_NAME,
    port: 3307,
    api: BASE,
    failed,
    results
  }, null, 2));
  if (failed) throw new Error(`FIFO_REGRESSION_FAILED ${failed}`);
}

main()
  .catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (server && !server.killed) server.kill();
    if (conn) await conn.end().catch(() => {});
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  });
