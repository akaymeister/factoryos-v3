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
const PORT = 3017;
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-10-20';
const ROOT = path.join(__dirname, '..');
const USER_PASSWORD = 'SmokeOnly_2026!';
const results = [];
const ctx = {};

function record(entry) {
  results.push({ executed: true, priority: 'orta', suggestion: '', file: '', expected: '', actual: '', ...entry });
  console.log(`${entry.status} ${entry.id} ${entry.name}`);
}
function detail(res) {
  if (!res) return '';
  const data = res.data || {};
  return `${res.status} ${data.error || ''} ${data.message || ''}`.trim();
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
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 400) }; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, data };
  }
  get(p) { return this.call('GET', p); }
  post(p, b) { return this.call('POST', p, b); }
  put(p, b) { return this.call('PUT', p, b); }
  patch(p, b) { return this.call('PATCH', p, b); }
}
async function login(username, password) {
  const client = new Client();
  const res = await client.post('/api/auth/login', { username, password });
  if (!res.ok) throw new Error(`LOGIN ${username} ${detail(res)}`);
  return client;
}
function dates() {
  return { documentDate: DAY, occurredOn: DAY, postingDate: DAY };
}

async function main() {
  const conn = await mysql.createConnection({ host: '127.0.0.1', port: 3307, user: 'root', password: '', database: DB_NAME });
  const [guard] = await conn.query('SELECT DATABASE() AS db, @@port AS port, @@datadir AS datadir');
  const datadir = String(guard[0].datadir || '').replace(/\\/g, '/');
  if (guard[0].db !== DB_NAME || Number(guard[0].port) !== 3307 || !datadir.includes('/.smoke-test/mysql-data/')) {
    throw new Error('ISOLATION_GUARD_FAILED');
  }
  const server = spawn(process.execPath, ['backend/server.js'], { cwd: ROOT, env: process.env, stdio: 'ignore' });
  ctx.server = server;
  const started = Date.now();
  while (Date.now() - started < 20000) {
    try {
      const health = await fetch(`${BASE}/api/health`);
      if (health.status === 200) break;
    } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  const admin = await login('admin', '1234');
  const catalogRes = await admin.get('/api/admin/permissions');
  const catalog = (catalogRes.data?.permissions || []).map((item) => item.key).filter(Boolean);
  record({
    id: 'ENV-03',
    name: 'Yetki kataloğu',
    status: catalog.length ? 'PASS' : 'FAIL',
    expected: 'Kayıtlı yetki anahtarları',
    actual: `${catalog.length} anahtar`,
    file: 'backend/services/adminCatalogService.js'
  });
  const roles = await admin.get('/api/admin/roles');
  const bySlug = new Map((roles.data?.roles || []).map((role) => [role.slug, role.id]));
  const grants = [
    ['smoke_yonetici', catalog],
    ['smoke_proje_muduru', catalog.filter((key) => key.startsWith('projects.') || key.startsWith('module.projects') || key.startsWith('purchasing.requests') || key.startsWith('hr.attendance') || key === 'module.hr' || key === 'module.purchasing')],
    ['smoke_satin_almaci', catalog.filter((key) => key.startsWith('purchasing.') || key === 'module.purchasing' || key.startsWith('companies.'))],
    ['smoke_depocu', catalog.filter((key) => key.startsWith('stock.') || key === 'module.stock')],
    ['smoke_muhasebeci', catalog.filter((key) => key.startsWith('finance.') || key.startsWith('companies.') || key.startsWith('projects.') || key === 'system.money.manage' || key === 'module.finance' || key === 'module.projects')]
  ];
  for (const [slug, permissionKeys] of grants) {
    const roleId = bySlug.get(slug);
    const dry = await admin.post(`/api/admin/roles/${roleId}/permissions/dry-run`, {
      permissionKeys, reason: 'Smoke test rol yetkisi', confirmText: 'ONAYLIYORUM'
    });
    const committed = dry.ok ? await admin.put(`/api/admin/roles/${roleId}/permissions`, {
      permissionKeys, dryRunResultId: dry.data.dryRunResultId, reason: 'Smoke test rol yetkisi', confirmText: 'ONAYLIYORUM'
    }) : dry;
    record({
      id: `ROL-${slug}`,
      name: `${slug} yetki ataması`,
      status: committed.ok ? 'PASS' : 'FAIL',
      expected: `${permissionKeys.length} yetki`,
      actual: committed.ok ? 'yetki yazıldı' : detail(committed),
      file: 'backend/services/permissionCommitService.js',
      priority: 'yüksek'
    });
  }

  const buyer = await login('smoke.satin', USER_PASSWORD);
  const manager = await login('smoke.mudur', USER_PASSWORD);
  const warehouseUser = await login('smoke.depo', USER_PASSWORD);
  const accountant = await login('smoke.muhasebe', USER_PASSWORD);

  const units = await admin.get('/api/stock/units');
  const warehouses = await admin.get('/api/stock/warehouses');
  const wh = (warehouses.data?.warehouses || []).find((item) => item.name === 'Smoke Ana Depo');
  const subs = wh ? await admin.get(`/api/stock/warehouses/${wh.id}/subcategories`) : { ok: false, data: {} };
  const unitCodes = (units.data?.units || []).map((item) => item.unitCode);
  record({
    id: 'STK-WH',
    name: 'Depo, birim ve alt kategori',
    status: wh && unitCodes.includes('PLK') && unitCodes.includes('ADET') && (subs.data?.subcategories || []).length >= 2 ? 'PASS' : 'FAIL',
    expected: 'PLK, ADET, depo ve iki alt kategori',
    actual: `${wh?.warehouseCode || '-'} birimler ${unitCodes.join(',')} alt ${(subs.data?.subcategories || []).length}`,
    file: 'backend/routes/stockRoutes.js'
  });

  const products = await admin.get('/api/stock/products');
  const productByName = new Map((products.data?.products || []).map((item) => [String(item.materialName || '').toUpperCase(), item]));
  const projects = await admin.get('/api/projects?status=all');
  const projectByName = new Map((projects.data?.projects || []).map((item) => [item.projectName, item]));
  let mdf = productByName.get('18 MM MDF');
  if (!mdf) {
    const [rows] = await conn.query(
      `SELECT id, material_name, unit_code, subcategory_id, warehouse_id FROM stock_products WHERE material_name LIKE '%MDF%'`
    );
    for (const row of rows) {
      productByName.set(String(row.material_name).toUpperCase(), {
        id: row.id, materialName: row.material_name, unitCode: row.unit_code,
        subcategoryId: row.subcategory_id, warehouseId: row.warehouse_id
      });
    }
    mdf = productByName.get('18 MM MDF');
  }
  if (!mdf || !wh) throw new Error(`MASTER_DATA_MISSING mdf=${Boolean(mdf)} warehouse=${Boolean(wh)} products=${productByName.size}`);
  const projectA = projectByName.get('TEST PROJE A');
  const projectB = projectByName.get('TEST PROJE B');
  const projectC = projectByName.get('TEST PROJE C');

  const supplierA = await buyer.post('/api/purchasing/suppliers', { supplierName: 'Smoke Tedarikçi Bir', countryCode: 'UZ' });
  const supplierB = await buyer.post('/api/purchasing/suppliers', { supplierName: 'Smoke Tedarikçi İki', countryCode: 'UZ' });
  record({
    id: 'TED-01',
    name: 'İki test tedarikçisi',
    status: supplierA.ok && supplierB.ok ? 'PASS' : 'FAIL',
    expected: 'Satın almacı iki tedarikçi açar',
    actual: `${detail(supplierA)} | ${detail(supplierB)}`,
    file: 'backend/services/purchasingSupplierService.js',
    priority: 'yüksek'
  });

  const factoryTry = await buyer.post('/api/purchasing/requests', {
    title: 'Fabrika stok denemesi',
    lines: [{
      warehouseId: wh.id,
      subcategoryId: mdf.subcategoryId,
      productId: mdf.id,
      unitCode: mdf.unitCode,
      requestedQty: 30
    }]
  });
  const factoryMissing = factoryTry.status === 400 && /proje/i.test(String(factoryTry.data?.message || ''));
  record({
    id: 'SAT-FAB',
    name: 'Fabrika stok hedefi',
    status: factoryMissing ? 'NOT IMPLEMENTED' : 'FAIL',
    expected: 'Projesiz talep fabrika stokuna yazılsın',
    actual: factoryMissing ? factoryTry.data.message : detail(factoryTry),
    file: 'backend/services/purchasingRequestService.js',
    priority: 'yüksek',
    suggestion: 'Ayrı uygulama onayındaki fabrika hedefi. Bu testte kod yazılmadı.'
  });

  async function purchase(spec) {
    const product = productByName.get(spec.product);
    const project = spec.project;
    const supplier = spec.supplier;
    const created = await buyer.post('/api/purchasing/requests', {
      projectId: project.id,
      title: spec.title,
      lines: [{
        projectId: project.id,
        warehouseId: wh.id,
        subcategoryId: product.subcategoryId,
        productId: product.id,
        unitCode: product.unitCode,
        requestedQty: spec.qty
      }]
    });
    if (!created.ok) return { step: 'talep', res: created };
    const requestId = created.data.request.id;
    const submitted = await buyer.post(`/api/purchasing/requests/${requestId}/submit`, {});
    if (!submitted.ok) return { step: 'gönderim', res: submitted };
    const approved = await manager.post(`/api/purchasing/requests/${requestId}/approve`, {});
    if (!approved.ok) return { step: 'onay', res: approved };
    const order = approved.data.order;
    const line = order.lines[0];
    const priced = await buyer.patch(`/api/purchasing/orders/${order.id}`, {
      supplierId: supplier.id,
      transactionCurrency: 'UZS',
      fxRateToLocal: 12050,
      lines: [{
        id: line.id, quantity: spec.qty, supplierId: supplier.id,
        unitPriceTransaction: spec.unitPrice, transactionCurrency: 'UZS', fxRateToLocal: 12050
      }]
    });
    if (!priced.ok) return { step: 'fiyat', res: priced };
    const started = await buyer.post(`/api/purchasing/orders/${order.id}/start-processing`, {});
    if (!started.ok) return { step: 'işleme alma', res: started };
    if (spec.cancel) {
      const cancelled = await buyer.post(`/api/purchasing/orders/${order.id}/lines/${line.id}/cancel`, { reason: 'Smoke test satır iptali' });
      return { step: 'iptal', res: cancelled, orderId: order.id };
    }
    const completed = await buyer.post(`/api/purchasing/orders/${order.id}/complete`, {});
    if (!completed.ok) return { step: 'tamamlama', res: completed };
    const accepted = await warehouseUser.post(`/api/stock/receipts/${order.id}/accept`, {
      notes: spec.title,
      lines: [{ lineId: line.id, receivedQty: spec.acceptQty }]
    });
    return { step: 'mal kabul', res: accepted, orderId: order.id, lineId: line.id };
  }

  const flows = [
    { id: 'SAT-TAM', title: 'Menteşe tam teslim', product: 'MENTEŞE', qty: 10, acceptQty: 10, supplier: supplierA.data?.supplier, project: projectC, unitPrice: 12050 },
    { id: 'SAT-KISMI', title: 'Tutkal kısmi teslim', product: 'TUTKAL', qty: 10, acceptQty: 4, supplier: supplierA.data?.supplier, project: projectC, unitPrice: 12050 },
    { id: 'SAT-IPTAL', title: 'Kereste iptal', product: 'KERESTE', qty: 5, supplier: supplierB.data?.supplier, project: projectC, cancel: true, unitPrice: 120500 },
    { id: 'SAT-MDF-B', title: 'MDF proje B', product: '18 MM MDF', qty: 30, acceptQty: 30, supplier: supplierA.data?.supplier, project: projectB, unitPrice: 120500 },
    { id: 'SAT-MDF-A', title: 'MDF proje A', product: '18 MM MDF', qty: 30, acceptQty: 30, supplier: supplierA.data?.supplier, project: projectA, unitPrice: 120500 }
  ];
  for (const flow of flows) {
    if (!flow.supplier || !flow.project) {
      record({ id: flow.id, name: flow.title, status: 'BLOCKED', expected: 'Satın alma döngüsü', actual: 'Tedarikçi veya proje yok', file: 'backend/routes/purchasingRoutes.js', priority: 'yüksek' });
      continue;
    }
    const outcome = await purchase(flow);
    record({
      id: flow.id,
      name: flow.title,
      status: outcome.res?.ok ? 'PASS' : 'FAIL',
      expected: flow.cancel ? 'Satır iptal' : `${flow.acceptQty} kabul`,
      actual: outcome.res?.ok ? outcome.step : `${outcome.step}: ${detail(outcome.res)}`,
      file: 'backend/routes/purchasingRoutes.js',
      priority: 'yüksek'
    });
  }

  const issued = await warehouseUser.post('/api/stock/out', {
    productId: mdf.id, warehouseId: wh.id, projectId: projectA.id, quantity: 50,
    notes: 'Smoke 50 plaka', allocations: [{ projectId: projectB.id, quantity: 20 }]
  });
  record({
    id: 'STK-CIKIS',
    name: 'Proje A için 50 plaka, 20 plaka Proje B kaynağından',
    status: issued.ok ? 'PASS' : 'FAIL',
    expected: 'Kendi 30 ve B kaynağından 20 çıkış',
    actual: issued.ok ? 'çıkış kaydı oluştu' : detail(issued),
    file: 'backend/services/stockOutService.js',
    priority: 'yüksek'
  });
  const negative = await warehouseUser.post('/api/stock/out', {
    productId: mdf.id, warehouseId: wh.id, projectId: projectA.id, quantity: 99999, allocations: []
  });
  record({
    id: 'STK-NEG',
    name: 'Negatif stok engeli',
    status: negative.status === 409 || negative.status === 400 ? 'PASS' : 'FAIL',
    expected: 'Yetersiz stok reddi',
    actual: detail(negative),
    file: 'backend/services/stockOutService.js',
    priority: 'yüksek'
  });
  const [dup1, dup2] = await Promise.all([
    warehouseUser.post('/api/stock/out', { productId: mdf.id, warehouseId: wh.id, projectId: projectA.id, quantity: 1, allocations: [{ projectId: projectB.id, quantity: 1 }] }),
    warehouseUser.post('/api/stock/out', { productId: mdf.id, warehouseId: wh.id, projectId: projectA.id, quantity: 1, allocations: [{ projectId: projectB.id, quantity: 1 }] })
  ]);
  record({
    id: 'STK-MUKERRER',
    name: 'Aynı çıkışın eşzamanlı iki isteği',
    status: dup1.status === 201 && dup2.status === 201 ? 'FAIL' : (!dup1.ok && !dup2.ok ? 'BLOCKED' : 'PASS'),
    expected: 'Tekrarlanan istek ikinci çıkış yaratmamalı',
    actual: `${dup1.status} ${dup1.data?.error || ''} / ${dup2.status} ${dup2.data?.error || ''}`,
    file: 'backend/routes/stockRoutes.js',
    priority: 'yüksek',
    suggestion: 'Çıkışta idempotency anahtarı yok. Bu testte kod değiştirilmedi.'
  });
  const [leftRows] = await conn.query('SELECT quantity FROM product_stock_balances WHERE product_id = ? AND warehouse_id = ?', [mdf.id, wh.id]);
  const remaining = Number(leftRows[0]?.quantity || 0);
  const [c1, c2] = await Promise.all([
    warehouseUser.post('/api/stock/out', { productId: mdf.id, warehouseId: wh.id, projectId: projectA.id, quantity: remaining, allocations: [{ projectId: projectB.id, quantity: remaining }] }),
    warehouseUser.post('/api/stock/out', { productId: mdf.id, warehouseId: wh.id, projectId: projectA.id, quantity: remaining, allocations: [{ projectId: projectB.id, quantity: remaining }] })
  ]);
  const successCount = [c1.status, c2.status].filter((status) => status === 201).length;
  record({
    id: 'STK-ESZAMANLI',
    name: 'Kalan stoğu aşan iki eşzamanlı çıkış',
    status: remaining <= 0 ? 'BLOCKED' : (successCount === 1 ? 'PASS' : 'FAIL'),
    expected: 'Tam olarak bir istek başarılsın',
    actual: `kalan ${remaining}; ${c1.status} ${c1.data?.error || c1.data?.message || ''} / ${c2.status} ${c2.data?.error || c2.data?.message || ''}`,
    file: 'backend/services/stockBalanceService.js',
    priority: 'yüksek'
  });

  const cash = await accountant.post('/api/finance/accounts', { name: 'Smoke Kasa', accountType: 'cash', currencyCode: 'UZS' });
  const bank = await accountant.post('/api/finance/accounts', { name: 'Smoke Banka', accountType: 'bank', currencyCode: 'UZS' });
  const card = bank.ok ? await accountant.post('/api/finance/accounts', {
    name: 'Smoke Kart', accountType: 'prepaid_card', currencyCode: 'UZS', cardLastFour: '4242', fundingBankAccountId: bank.data.account.id
  }) : null;
  record({
    id: 'FIN-HESAP',
    name: 'Kasa, banka ve kart hesabı',
    status: cash.ok && bank.ok && card?.ok ? 'PASS' : 'FAIL',
    expected: 'Muhasebeci üç hesap açar',
    actual: `${detail(cash)} | ${detail(bank)} | ${detail(card)}`,
    file: 'backend/services/financeService.js',
    priority: 'yüksek'
  });
  if (cash.ok) {
    const opening = await accountant.post('/api/finance/openings', {
      accountId: cash.data.account.id, amount: '50000000', reconciliationNote: 'Smoke kasa açılış mutabakatı',
      idempotencyKey: crypto.randomUUID(), ...dates()
    });
    record({ id: 'FIN-ACILIS', name: 'Kasa açılışı', status: opening.ok ? 'PASS' : 'FAIL', expected: '50000000 UZS', actual: opening.ok ? 'açılış yazıldı' : detail(opening), file: 'backend/services/financeService.js', priority: 'yüksek' });
  }
  if (bank.ok) {
    const opening = await accountant.post('/api/finance/openings', {
      accountId: bank.data.account.id, amount: '20000000', reconciliationNote: 'Smoke banka açılış mutabakatı',
      idempotencyKey: crypto.randomUUID(), ...dates()
    });
    record({ id: 'FIN-BANKA-ACILIS', name: 'Banka açılışı', status: opening.ok ? 'PASS' : 'FAIL', expected: '20000000 UZS', actual: opening.ok ? 'açılış yazıldı' : detail(opening), file: 'backend/services/financeService.js' });
  }
  if (cash.ok && bank.ok) {
    const transfer = await accountant.post('/api/finance/transfers', {
      fromAccountId: cash.data.account.id, toAccountId: bank.data.account.id, amount: '1000000',
      reason: 'Smoke kasadan bankaya', idempotencyKey: crypto.randomUUID(), ...dates()
    });
    record({ id: 'FIN-TRANSFER', name: 'Kasadan bankaya transfer', status: transfer.ok ? 'PASS' : 'FAIL', expected: '1000000 UZS', actual: transfer.ok ? 'transfer yazıldı' : detail(transfer), file: 'backend/services/financeService.js' });
  }
  if (bank.ok && card?.ok) {
    const load = await accountant.post('/api/finance/card-loads', {
      bankAccountId: bank.data.account.id, cardAccountId: card.data.account.id, amount: '500000',
      reason: 'Smoke kart yükleme', idempotencyKey: crypto.randomUUID(), ...dates()
    });
    const spend = load.ok ? await accountant.post('/api/finance/card-spends', {
      cardAccountId: card.data.account.id, amount: '125000', reason: 'Smoke kart harcama',
      idempotencyKey: crypto.randomUUID(), ...dates()
    }) : null;
    record({ id: 'FIN-KART', name: 'Kart yükleme ve harcama', status: load.ok && spend?.ok ? 'PASS' : 'FAIL', expected: 'Yükleme ve harcama', actual: `${detail(load)} | ${detail(spend)}`, file: 'backend/services/financeService.js' });
  }

  const [employees] = await conn.query("SELECT id, full_name FROM hr_employees WHERE full_name LIKE 'Smoke %'");
  const guardId = employees.find((row) => row.full_name === 'Smoke Güvenlik')?.id;
  const prodId = employees.find((row) => row.full_name === 'Smoke Üretim Bir')?.id;
  if (cash.ok && guardId) {
    const expense = await accountant.post('/api/finance/daily-expenses', {
      idempotencyKey: crypto.randomUUID(), ...dates(),
      lines: [{ accountId: cash.data.account.id, amount: '241000', categoryName: 'Güvenlik', expenseName: 'Güvenlik hizmeti', payeeName: 'Smoke Güvenlik', employeeId: guardId }]
    });
    record({ id: 'FIN-FABRIKA-GIDER', name: 'Projesiz güvenlik harcaması', status: expense.ok ? 'PASS' : 'FAIL', expected: 'Fabrika kapsamlı harcama', actual: expense.ok ? 'harcama yazıldı' : detail(expense), file: 'backend/services/financeCashDeskService.js', priority: 'yüksek' });
  }
  const [contracts] = await conn.query(
    `SELECT c.id, c.project_id, l.id AS line_id
     FROM project_contracts c INNER JOIN project_contract_lines l ON l.contract_id = c.id
     WHERE c.contract_no = 'SMK-TSTA' LIMIT 1`
  );
  const [customer] = await conn.query("SELECT id FROM finance_parties WHERE name = 'Smoke Müşteri A.Ş.' LIMIT 1");
  if (cash.ok && customer[0] && projectA && contracts[0]) {
    const collection = await accountant.post('/api/finance/customer-collections', {
      accountId: cash.data.account.id, customerId: customer[0].id, projectId: projectA.id,
      contractId: contracts[0].id, lineId: contracts[0].line_id, amount: '1205000',
      reason: 'Smoke kısmi tahsilat', idempotencyKey: crypto.randomUUID(), fxLocalPerReporting: 12050, ...dates()
    });
    record({ id: 'FIN-TAHSILAT', name: 'Sözleşme tahsilatı', status: collection.ok ? 'PASS' : 'FAIL', expected: '1205000 UZS', actual: collection.ok ? 'tahsilat yazıldı' : detail(collection), file: 'backend/services/financeService.js', priority: 'yüksek' });
  }
  if (supplierA.ok && bank.ok) {
    const bill = await accountant.post('/api/finance/supplier-bills', {
      partyId: supplierA.data.supplier.companyId, currencyCode: 'UZS', externalDocType: 'invoice', externalDocNo: 'SMK-FAT-1',
      documentDate: DAY, postingDate: DAY, dueDate: '2026-11-20',
      lines: [{ description: 'Smoke MDF', amount: '3615000', quantity: '30' }]
    });
    const billId = bill.data?.bill?.id;
    const posted = bill.ok ? await accountant.post(`/api/finance/supplier-bills/${billId}/post`, {}) : null;
    record({ id: 'FIN-BORC', name: 'Tedarikçi faturası ve borç', status: posted?.ok ? 'PASS' : 'FAIL', expected: 'Borç belgesi', actual: posted?.ok ? 'borç işlendi' : `${detail(bill)} | ${detail(posted)}`, file: 'backend/routes/financeRoutes.js', priority: 'yüksek', suggestion: 'Mal kabul kendiliğinden borç açmıyor. Fatura ayrıca işlendi.' });
    if (posted?.ok) {
      const request = await accountant.post('/api/finance/payment-requests', {
        partyId: supplierA.data.supplier.companyId, currencyCode: 'UZS', plannedDate: DAY,
        reason: 'Smoke kısmi ödeme talebi', lines: [{ billId, amount: '1205000' }]
      });
      const requestId = request.data?.request?.id;
      const submitted = request.ok ? await accountant.post(`/api/finance/payment-requests/${requestId}/submit`, {}) : null;
      const pending = submitted?.data?.request;
      const approved = pending ? await admin.post(`/api/finance/payment-requests/${requestId}/approve`, {
        approvalRequestId: pending.approvalRequestId, step: pending.approvalStep, contentHash: pending.contentHash
      }) : null;
      const paid = approved?.ok ? await accountant.post('/api/finance/supplier-payments', {
        requestId, accountId: bank.data.account.id, amount: '1205000', allocations: [{ billId, amount: '1205000' }],
        reason: 'Smoke kısmi tedarikçi ödemesi', idempotencyKey: crypto.randomUUID(), ...dates()
      }) : null;
      record({ id: 'FIN-ODEME', name: 'Ödeme talebi, onay ve kısmi ödeme', status: paid?.ok ? 'PASS' : 'FAIL', expected: '1205000 UZS kısmi ödeme', actual: paid?.ok ? 'ödendi' : `${detail(request)} | ${detail(submitted)} | ${detail(approved)} | ${detail(paid)}`, file: 'backend/routes/financeRoutes.js', priority: 'yüksek' });
    }
  }
  if (cash.ok && prodId) {
    const advance = await accountant.post('/api/finance/employee-advances', {
      accountId: cash.data.account.id, employeeId: prodId, amount: '500000', reason: 'Smoke personel avansı',
      idempotencyKey: crypto.randomUUID(), ...dates()
    });
    record({ id: 'FIN-AVANS', name: 'Personel avans çıkışı', status: advance.ok ? 'PASS' : 'FAIL', expected: 'Kasadan avans', actual: advance.ok ? 'avans yazıldı' : detail(advance), file: 'backend/services/financeCashDeskService.js' });
  }

  const summary = await admin.get('/api/projects/finance/summary?status=active');
  const itemA = (summary.data?.projects || summary.data?.items || []).find((item) => item.id === projectA.id);
  record({
    id: 'FIN-KAR',
    name: 'Proje kârlılık özeti',
    status: summary.ok && itemA ? 'PASS' : 'FAIL',
    expected: 'Tüketim ve kâr alanları',
    actual: itemA ? `sözleşme ${itemA.contractReporting} tüketim ${itemA.consumptionReporting} işçilik ${itemA.laborReporting} genel ${itemA.generalExpenseReporting} kâr ${itemA.profitReporting}` : detail(summary),
    file: 'backend/services/projectFinanceService.js',
    priority: 'yüksek'
  });
  const expenses = await admin.get(`/api/projects/${projectA.id}/expenses`);
  record({
    id: 'FIN-DAGITIM',
    name: 'Proje A genel gider dağıtımı',
    status: expenses.ok ? 'PASS' : 'FAIL',
    expected: 'Dağıtım okuması',
    actual: expenses.ok ? JSON.stringify(expenses.data).slice(0, 400) : detail(expenses),
    file: 'backend/services/projectExpenseService.js'
  });

  const [balances] = await conn.query(
    `SELECT b.quantity AS on_hand, COALESCE(SUM(l.quantity_remaining),0) AS layer_qty
     FROM product_stock_balances b
     LEFT JOIN stock_cost_layers l ON l.product_id = b.product_id AND l.warehouse_id = b.warehouse_id AND l.unit_code = b.unit_code
     WHERE b.product_id = ? GROUP BY b.quantity`, [mdf.id]);
  const [consumed] = await conn.query(
    `SELECT outm.project_id AS issue_source, src.project_id AS layer_owner, SUM(c.quantity) AS qty
     FROM stock_cost_consumptions c
     INNER JOIN stock_movements outm ON outm.id = c.movement_id
     INNER JOIN stock_cost_layers l ON l.id = c.layer_id
     INNER JOIN stock_movements src ON src.id = l.source_movement_id
     WHERE outm.product_id = ? AND outm.movement_type = 'PROJECT_ISSUE_OUT'
     GROUP BY outm.project_id, src.project_id`, [mdf.id]);
  const [issues] = await conn.query(
    `SELECT project_id, consumer_project_id, SUM(quantity) AS qty, SUM(COALESCE(cost_local,0)) AS cost_local
     FROM stock_movements WHERE product_id = ? AND movement_type = 'PROJECT_ISSUE_OUT'
     GROUP BY project_id, consumer_project_id`, [mdf.id]);
  const [bills] = await conn.query("SELECT COUNT(*) AS bill_count, COALESCE(SUM(amount),0) AS bill_total FROM finance_supplier_bills");
  const [orders] = await conn.query("SELECT COALESCE(SUM(pol.quantity * COALESCE(pol.unit_price_local,0)),0) AS order_local FROM purchase_order_lines pol WHERE pol.line_status = 'active'");
  const onHand = Number(balances[0]?.on_hand || 0);
  const layer = Number(balances[0]?.layer_qty || 0);
  record({ id: 'MUT-DEPO', name: 'MDF depo bakiyesi ve FIFO katman toplamı', status: Math.abs(onHand - layer) < 0.000001 ? 'PASS' : 'FAIL', expected: 'Bakiye katman toplamına eşit', actual: `bakiye ${onHand} katman ${layer}`, file: 'stock_cost_layers', priority: 'yüksek' });
  const crossed = consumed.filter((row) => Number(row.issue_source) !== Number(row.layer_owner));
  record({ id: 'MUT-FIFO', name: 'Çıkışın kendi kaynağının katmanını tüketmesi', status: consumed.length === 0 ? 'BLOCKED' : (crossed.length ? 'FAIL' : 'PASS'), expected: 'Kaynak proje ile katman sahibi aynı', actual: JSON.stringify(consumed), file: 'backend/services/stockCostEngine.js', priority: 'yüksek', suggestion: crossed.length ? 'Kaynak filtresi ayrı onaylanan minimum plandadır. Bu testte kod değiştirilmedi.' : '' });
  const costWritten = issues.some((row) => Number(row.consumer_project_id) === Number(projectA.id) && Number(row.cost_local) > 0);
  record({ id: 'MUT-MALIYET', name: 'Çıkış maliyetinin tüketici projeye yazılması', status: issues.length === 0 ? 'BLOCKED' : (costWritten ? 'PASS' : 'FAIL'), expected: 'Tüketici proje maliyeti dolu', actual: JSON.stringify(issues), file: 'backend/services/stockBalanceService.js', priority: 'yüksek' });
  ctx.reconcile = { onHand, layer, consumed, issues, billCount: Number(bills[0].bill_count), billTotal: String(bills[0].bill_total), orderLocal: String(orders[0].order_local), profit: itemA || null, expenses: expenses.data || null };
  await conn.end();
  fs.writeFileSync(path.join(__dirname, 'continue-results.json'), JSON.stringify({ results, reconcile: ctx.reconcile }, null, 2));
  console.log('CONTINUE_DONE');
}

main().catch((err) => {
  console.error(err.stack || err.message);
  fs.writeFileSync(path.join(__dirname, 'continue-results.json'), JSON.stringify({ error: err.message, results }, null, 2));
  process.exitCode = 1;
}).finally(() => {
  if (ctx.server) ctx.server.kill();
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});
