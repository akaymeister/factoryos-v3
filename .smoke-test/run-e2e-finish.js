'use strict';

process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3307';
process.env.DB_USER = 'root';
process.env.DB_PASSWORD = '';
process.env.DB_NAME = 'factoryos_v3_test_20261020_smoke';
process.env.PORT = '3017';
process.env.REMOTE_ACCESS_ENABLED = 'false';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const mysql = require('../node_modules/mysql2/promise');

const DB_NAME = process.env.DB_NAME;
const BASE = 'http://127.0.0.1:3017';
const DAY = '2026-10-20';
const ROOT = path.join(__dirname, '..');
const USER_PASSWORD = 'SmokeOnly_2026!';
const results = [];
let server;
let conn;

function record(entry) {
  results.push({ executed: true, priority: 'yüksek', suggestion: '', file: '', expected: '', actual: '', ...entry });
  console.log(`${entry.status} ${entry.id} ${entry.name}`);
}
function detail(res) {
  const data = res?.data || {};
  return `${res?.status || ''} ${data.error || ''} ${data.message || ''}`.trim();
}
class Client {
  constructor() { this.cookie = ''; }
  async call(method, urlPath, body) {
    const res = await fetch(BASE + urlPath, {
      method,
      headers: { 'content-type': 'application/json', cookie: this.cookie },
      body: body == null ? undefined : JSON.stringify(body)
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 300) }; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, data };
  }
  get(p) { return this.call('GET', p); }
  post(p, b) { return this.call('POST', p, b); }
  put(p, b) { return this.call('PUT', p, b); }
  patch(p, b) { return this.call('PATCH', p, b); }
}

async function main() {
  conn = await mysql.createConnection({ host: '127.0.0.1', port: 3307, user: 'root', password: '', database: DB_NAME });
  const [guard] = await conn.query('SELECT DATABASE() AS db, @@port AS port, @@datadir AS datadir');
  const datadir = String(guard[0].datadir || '').replace(/\\/g, '/');
  if (guard[0].db !== DB_NAME || Number(guard[0].port) !== 3307 || !datadir.includes('/.smoke-test/mysql-data/')) {
    throw new Error('ISOLATION_GUARD_FAILED');
  }
  server = spawn(process.execPath, ['backend/server.js'], { cwd: ROOT, env: process.env, stdio: 'ignore' });
  const started = Date.now();
  let healthy = false;
  while (Date.now() - started < 20000) {
    try {
      const health = await fetch(`${BASE}/api/health`);
      if (health.status === 200) { healthy = true; break; }
    } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!healthy) throw new Error('SMOKE_API_HEALTH_TIMEOUT');

  async function login(username, password) {
    const client = new Client();
    const res = await client.post('/api/auth/login', { username, password });
    if (!res.ok) throw new Error(`LOGIN ${username} ${detail(res)}`);
    return { client, user: res.data.user };
  }
  const admin = await login('admin', '1234');
  const buyer = await login('smoke.satin', USER_PASSWORD);
  const manager = await login('smoke.mudur', USER_PASSWORD);
  const warehouse = await login('smoke.depo', USER_PASSWORD);
  const accountant = await login('smoke.muhasebe', USER_PASSWORD);

  const [orders] = await conn.query(
    `SELECT o.id AS order_id, o.status, pol.id AS line_id, pol.quantity, pol.received_qty, sp.material_name, p.project_name
     FROM purchase_orders o
     INNER JOIN purchase_order_lines pol ON pol.order_id = o.id
     INNER JOIN stock_products sp ON sp.id = pol.product_id
     INNER JOIN purchase_requests pr ON pr.id = o.request_id
     INNER JOIN projects p ON p.id = pr.project_id
     WHERE o.status = 'po_issued'
     ORDER BY CASE WHEN sp.material_name = '18 MM MDF' AND p.project_name = 'TEST PROJE B' THEN 1
                   WHEN sp.material_name = '18 MM MDF' THEN 2 ELSE 0 END, o.id`
  );
  const [supplierRows] = await conn.query("SELECT id FROM purchase_suppliers WHERE supplier_name = 'Smoke Tedarikçi Bir' ORDER BY id LIMIT 1");
  const supplier = supplierRows[0]?.id;
  for (const order of orders) {
    const material = String(order.material_name);
    const cancel = material.includes('KERESTE');
    const partial = material.includes('TUTKAL');
    const id = cancel ? 'SAT-IPTAL' : partial ? 'SAT-KISMI' : material.includes('MENTE') ? 'SAT-TAM' : material.includes('18 MM') && Number(order.quantity) === 30 ? `SAT-MDF-${order.order_id}` : `SAT-${order.order_id}`;
    const started = await buyer.client.post(`/api/purchasing/orders/${order.order_id}/start-processing`, {});
    if (!started.ok) {
      record({ id, name: `${material} işleme alma`, status: 'FAIL', expected: 'in_processing', actual: detail(started), file: 'backend/services/purchasingOrderService.js' });
      continue;
    }
    const priced = await buyer.client.patch(`/api/purchasing/orders/${order.order_id}`, {
      supplierId: supplier,
      transactionCurrency: 'UZS',
      fxRateToLocal: 12050,
      lines: [{
        id: order.line_id,
        quantity: Number(order.quantity),
        supplierId: supplier,
        unitPriceTransaction: material.includes('MDF') ? 120500 : 12050,
        transactionCurrency: 'UZS',
        fxRateToLocal: 12050
      }]
    });
    if (!priced.ok) {
      record({ id, name: `${material} fiyat`, status: 'FAIL', expected: 'Fiyat kaydı', actual: detail(priced), file: 'backend/services/purchasingOrderService.js' });
      continue;
    }
    if (cancel) {
      const cancelled = await buyer.client.post(`/api/purchasing/orders/${order.order_id}/lines/${order.line_id}/cancel`, { reason: 'Smoke test satır iptali' });
      record({ id: 'SAT-IPTAL', name: 'Kereste iptal', status: cancelled.ok ? 'PASS' : 'FAIL', expected: 'Satır iptal', actual: cancelled.ok ? 'iptal edildi' : detail(cancelled), file: 'backend/services/purchasingOrderService.js' });
      continue;
    }
    const completed = await buyer.client.post(`/api/purchasing/orders/${order.order_id}/complete`, {});
    if (!completed.ok) {
      record({ id, name: `${material} tamamlama`, status: 'FAIL', expected: 'finance_notified', actual: detail(completed), file: 'backend/services/purchasingOrderService.js' });
      continue;
    }
    const acceptQty = partial ? 4 : Number(order.quantity);
    const accepted = await warehouse.client.post(`/api/stock/receipts/${order.order_id}/accept`, {
      notes: material, lines: [{ lineId: order.line_id, receivedQty: acceptQty }]
    });
    const code = material.includes('18 MM')
      ? (order.project_name === 'TEST PROJE B' ? 'SAT-MDF-B' : 'SAT-MDF-A')
      : (partial ? 'SAT-KISMI' : 'SAT-TAM');
    record({
      id: code,
      name: partial ? 'Tutkal kısmi teslim' : material.includes('18 MM') ? `MDF kabul ${code}` : 'Menteşe tam teslim',
      status: accepted.ok ? 'PASS' : 'FAIL',
      expected: `${acceptQty} kabul`,
      actual: accepted.ok ? 'kabul edildi' : detail(accepted),
      file: 'backend/services/stockReceiptAcceptService.js'
    });
  }

  const [mdf] = await conn.query("SELECT id, warehouse_id FROM stock_products WHERE material_name = '18 MM MDF' LIMIT 1");
  const [projects] = await conn.query("SELECT id, project_name FROM projects WHERE project_name IN ('TEST PROJE A','TEST PROJE B')");
  const projectA = projects.find((row) => row.project_name === 'TEST PROJE A');
  const projectB = projects.find((row) => row.project_name === 'TEST PROJE B');
  if (mdf[0] && projectA && projectB) {
    const issued = await warehouse.client.post('/api/stock/out', {
      productId: mdf[0].id, warehouseId: mdf[0].warehouse_id, projectId: projectA.id, quantity: 50,
      notes: 'Smoke 50 plaka', allocations: [{ projectId: projectB.id, quantity: 20 }]
    });
    record({ id: 'STK-CIKIS', name: 'Proje A için 50 plaka, 20 plaka Proje B kaynağından', status: issued.ok ? 'PASS' : 'FAIL', expected: '30 kendi + 20 B', actual: issued.ok ? 'çıkış oluştu' : detail(issued), file: 'backend/services/stockOutService.js' });
    const negative = await warehouse.client.post('/api/stock/out', {
      productId: mdf[0].id, warehouseId: mdf[0].warehouse_id, projectId: projectA.id, quantity: 99999,
      allocations: [{ projectId: projectB.id, quantity: 99999 }]
    });
    record({ id: 'STK-NEG', name: 'Negatif stok engeli', status: negative.status === 400 || negative.status === 409 ? 'PASS' : 'FAIL', expected: 'Yetersiz stok reddi', actual: detail(negative), file: 'backend/services/stockOutService.js' });
    const [dup1, dup2] = await Promise.all([
      warehouse.client.post('/api/stock/out', { productId: mdf[0].id, warehouseId: mdf[0].warehouse_id, projectId: projectA.id, quantity: 1, allocations: [{ projectId: projectB.id, quantity: 1 }] }),
      warehouse.client.post('/api/stock/out', { productId: mdf[0].id, warehouseId: mdf[0].warehouse_id, projectId: projectA.id, quantity: 1, allocations: [{ projectId: projectB.id, quantity: 1 }] })
    ]);
    record({ id: 'STK-MUKERRER', name: 'Aynı çıkışın eşzamanlı iki isteği', status: dup1.status === 201 && dup2.status === 201 ? 'FAIL' : 'PASS', expected: 'İkinci aynı istek yeni çıkış yaratmamalı', actual: `${dup1.status} ${dup1.data?.error || ''} / ${dup2.status} ${dup2.data?.error || ''}`, file: 'backend/routes/stockRoutes.js', suggestion: dup1.status === 201 && dup2.status === 201 ? 'Idempotency anahtarı yok. Kod değiştirilmedi.' : '' });
    const [left] = await conn.query('SELECT quantity FROM product_stock_balances WHERE product_id = ?', [mdf[0].id]);
    const remaining = Number(left[0]?.quantity || 0);
    const [c1, c2] = await Promise.all([
      warehouse.client.post('/api/stock/out', { productId: mdf[0].id, warehouseId: mdf[0].warehouse_id, projectId: projectA.id, quantity: remaining, allocations: [{ projectId: projectB.id, quantity: remaining }] }),
      warehouse.client.post('/api/stock/out', { productId: mdf[0].id, warehouseId: mdf[0].warehouse_id, projectId: projectA.id, quantity: remaining, allocations: [{ projectId: projectB.id, quantity: remaining }] })
    ]);
    const successCount = [c1, c2].filter((res) => res.status === 201).length;
    record({ id: 'STK-ESZAMANLI', name: 'Kalan stoğu aşan iki eşzamanlı çıkış', status: remaining <= 0 ? 'BLOCKED' : (successCount === 1 ? 'PASS' : 'FAIL'), expected: 'Tam olarak bir istek başarılsın', actual: `kalan ${remaining}; ${detail(c1)} / ${detail(c2)}`, file: 'backend/services/stockBalanceService.js' });

    const [consumed] = await conn.query(
      `SELECT outm.project_id AS issue_source, src.project_id AS layer_owner, SUM(c.quantity) AS qty
       FROM stock_cost_consumptions c
       INNER JOIN stock_movements outm ON outm.id = c.movement_id
       INNER JOIN stock_cost_layers l ON l.id = c.layer_id
       INNER JOIN stock_movements src ON src.id = l.source_movement_id
       WHERE outm.product_id = ? AND outm.movement_type = 'PROJECT_ISSUE_OUT'
       GROUP BY outm.project_id, src.project_id`, [mdf[0].id]);
    const [issues] = await conn.query(
      `SELECT project_id, consumer_project_id, SUM(quantity) AS qty, SUM(COALESCE(cost_local,0)) AS cost_local
       FROM stock_movements WHERE product_id = ? AND movement_type = 'PROJECT_ISSUE_OUT'
       GROUP BY project_id, consumer_project_id`, [mdf[0].id]);
    const [balances] = await conn.query(
      `SELECT b.quantity AS on_hand, COALESCE(SUM(l.quantity_remaining),0) AS layer_qty
       FROM product_stock_balances b
       LEFT JOIN stock_cost_layers l ON l.product_id = b.product_id AND l.warehouse_id = b.warehouse_id
       WHERE b.product_id = ? GROUP BY b.quantity`, [mdf[0].id]);
    const onHand = Number(balances[0]?.on_hand || 0);
    const layer = Number(balances[0]?.layer_qty || 0);
    record({ id: 'MUT-DEPO', name: 'MDF depo bakiyesi ve FIFO katman toplamı', status: Math.abs(onHand - layer) < 0.000001 ? 'PASS' : 'FAIL', expected: 'Bakiye katman toplamına eşit', actual: `bakiye ${onHand} katman ${layer}`, file: 'stock_cost_layers' });
    const crossed = consumed.filter((row) => Number(row.issue_source) !== Number(row.layer_owner));
    record({ id: 'MUT-FIFO', name: 'Çıkışın kendi kaynağının katmanını tüketmesi', status: consumed.length ? (crossed.length ? 'FAIL' : 'PASS') : 'BLOCKED', expected: 'Kaynak ile katman sahibi aynı', actual: JSON.stringify(consumed), file: 'backend/services/stockCostEngine.js', suggestion: crossed.length ? 'Kaynak filtresi ayrı onay planındadır. Kod değiştirilmedi.' : '' });
    record({ id: 'MUT-MALIYET', name: 'Çıkış maliyetinin tüketici projeye yazılması', status: issues.some((row) => Number(row.cost_local) > 0) ? 'PASS' : 'FAIL', expected: 'Maliyet dolu', actual: JSON.stringify(issues), file: 'backend/services/stockBalanceService.js' });
  }

  const flow = await admin.client.put('/api/approvals/flows/finance.payment', {
    allowSelfApprove: false,
    steps: [{ approverType: 'user', userId: admin.user.id }]
  });
  record({ id: 'FIN-ONAY-AKIS', name: 'Ödeme onay adımı', status: flow.ok ? 'PASS' : 'FAIL', expected: 'finance.payment adımı', actual: flow.ok ? 'adım yazıldı' : detail(flow), file: 'backend/services/approvalService.js' });
  const [requests] = await conn.query("SELECT id FROM finance_payment_requests ORDER BY id DESC LIMIT 1");
  if (flow.ok && requests[0]) {
    const submitted = await accountant.client.post(`/api/finance/payment-requests/${requests[0].id}/submit`, {});
    const pending = submitted.data?.request;
    const approved = pending ? await admin.client.post(`/api/finance/payment-requests/${requests[0].id}/approve`, {
      approvalRequestId: pending.approvalRequestId, step: pending.approvalStep, contentHash: pending.contentHash
    }) : null;
    const [bank] = await conn.query("SELECT id FROM finance_accounts WHERE name = 'Smoke Banka' LIMIT 1");
    const [bill] = await conn.query("SELECT id FROM finance_supplier_bills WHERE external_doc_no = 'SMK-FAT-1' LIMIT 1");
    const paid = approved?.ok && bank[0] && bill[0] ? await accountant.client.post('/api/finance/supplier-payments', {
      requestId: requests[0].id, accountId: bank[0].id, amount: '1205000',
      allocations: [{ billId: bill[0].id, amount: '1205000' }],
      reason: 'Smoke kısmi tedarikçi ödemesi', idempotencyKey: crypto.randomUUID(),
      documentDate: DAY, occurredOn: DAY, postingDate: DAY
    }) : null;
    record({ id: 'FIN-ODEME', name: 'Ödeme talebi, onay ve kısmi ödeme', status: paid?.ok ? 'PASS' : 'FAIL', expected: '1205000 UZS', actual: paid?.ok ? 'ödendi' : `${detail(submitted)} | ${detail(approved)} | ${detail(paid)}`, file: 'backend/routes/financeRoutes.js' });
  }

  const summary = await admin.client.get('/api/projects/finance/summary?status=active');
  const itemA = (summary.data?.projects || summary.data?.items || []).find((item) => item.projectName === 'TEST PROJE A');
  record({ id: 'FIN-KAR', name: 'Proje kârlılık özeti', status: itemA ? 'PASS' : 'FAIL', expected: 'Tüketim maliyeti kâra yansısın', actual: itemA ? `sözleşme ${itemA.contractReporting} tüketim ${itemA.consumptionReporting} işçilik ${itemA.laborReporting} genel ${itemA.generalExpenseReporting} kâr ${itemA.profitReporting}` : detail(summary), file: 'backend/services/projectFinanceService.js' });
  fs.writeFileSync(path.join(__dirname, 'finish-results.json'), JSON.stringify({ results, profit: itemA || null }, null, 2));
  console.log('FINISH_DONE');
}

main().catch((err) => {
  console.error(err.stack || err.message);
  fs.writeFileSync(path.join(__dirname, 'finish-results.json'), JSON.stringify({ error: err.message, results }, null, 2));
  process.exitCode = 1;
}).finally(async () => {
  if (conn) await conn.end().catch(() => {});
  if (server) server.kill();
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
