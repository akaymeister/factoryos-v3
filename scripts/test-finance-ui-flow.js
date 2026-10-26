'use strict';

/**
 * Giriş yapmış kullanıcılarla cari, borç, eşleştirme, talep, onay, ödeme ve ekstre.
 * Uygulama veritabanında çalışmaz.
 */

require('dotenv').config();

const host = process.env.DB_HOST || '';
const appDb = process.env.DB_NAME || '';
const testDb = process.env.FINANCE_TEST_DB || '';

function refuse(message) {
  console.error(message);
  process.exit(1);
}

if (!['localhost', '127.0.0.1'].includes(host)) refuse('Arayüz akışı durdu: DB_HOST localhost değil.');
if (!testDb || testDb === appDb || testDb === 'factoryos_v3' || !/^factoryos_v3_test_[a-z0-9_]+$/.test(testDb)) {
  refuse('Arayüz akışı durdu: FINANCE_TEST_DB geçersiz.');
}
if (String(process.env.DB_PORT || '3306') === '3306' || (process.env.DB_USER || '') === 'factoryos') {
  refuse('Arayüz akışı durdu: bağlantı uygulama MySQL örneğidir.');
}

process.env.DB_NAME = testDb;
process.env.PORT = process.env.PORT || '3097';
if (process.env.PORT === '3001') refuse('Bağlantı koruması durdu: 3001 geliştirme uygulamasının portudur.');
process.env.FACTORYOS_TEST_BASE_URL = `http://127.0.0.1:${process.env.PORT}`;

const crypto = require('crypto');
const assert = require('assert');
const bcrypt = require('bcrypt');
const path = require('path');
const { spawn } = require('child_process');
const { getPool, query } = require('../backend/config/db');
const { parseExact } = require('../backend/utils/exactMoney');
const fin = require('../backend/services/financeService');
const { TestHttpClient, verifyFactoryOsTarget } = require('./lib/gate2a-http');

const DAY = '2026-10-15';

async function userId(username) {
  const rows = await query('SELECT id FROM users WHERE username = :username', { username });
  return Number(rows[0].id);
}

async function ensureRole(slug, permKeys) {
  await query(
    'INSERT INTO roles (slug, name, is_system) VALUES (:slug, :name, 0) ON DUPLICATE KEY UPDATE name = VALUES(name)',
    { slug, name: slug }
  );
  const roleId = Number((await query('SELECT id FROM roles WHERE slug = :slug', { slug }))[0].id);
  await query('DELETE FROM role_permissions WHERE role_id = :roleId', { roleId });
  for (const permKey of permKeys) {
    const perms = await query('SELECT id FROM permissions WHERE perm_key = :permKey', { permKey });
    if (!perms.length) throw new Error(`Yetki yok: ${permKey}`);
    await query(
      'INSERT INTO role_permissions (role_id, permission_id) VALUES (:roleId, :permId)',
      { roleId, permId: perms[0].id }
    );
  }
  return roleId;
}

async function ensureUser(username, roleId) {
  const hash = await bcrypt.hash('1234', 10);
  await query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active)
     VALUES (:username, :email, :hash, :username, :roleId, 'tr', 1)
     ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role_id = VALUES(role_id), is_active = 1`,
    { username, email: `${username}@localhost`, hash, roleId }
  );
}

async function ensureApprovalStep() {
  const flows = await query("SELECT id FROM approval_flows WHERE flow_key = 'finance.payment'");
  if (!flows.length) throw new Error('finance.payment akışı yok');
  const steps = await query('SELECT id FROM approval_flow_steps WHERE flow_id = :id', { id: flows[0].id });
  if (!steps.length) {
    await query(
      'INSERT INTO approval_flow_steps (flow_id, step_order, approver_type) VALUES (:id, 1, :type)',
      { id: flows[0].id, type: 'permission' }
    );
  }
}

async function receiptFixture(admin, supplierId) {
  await query(
    `INSERT INTO stock_units (unit_code, unit_name) VALUES ('ad', 'adet')
     ON DUPLICATE KEY UPDATE unit_name = VALUES(unit_name)`
  );
  await query(
    `INSERT INTO projects
      (project_code, project_prefix, project_auto_number, project_month, project_year_short, project_short_code, project_name, status)
     VALUES ('PRJ-00011026-TSTA', 'PRJ', '0001', '10', '26', 'TSTA', 'TST-UI', 'active')
     ON DUPLICATE KEY UPDATE project_name = VALUES(project_name)`
  );
  await query(
    `INSERT INTO stock_warehouses (warehouse_code, name) VALUES ('TST-UI-WH', 'TST-UI')
     ON DUPLICATE KEY UPDATE name = VALUES(name)`
  );
  const project = (await query("SELECT id FROM projects WHERE project_code = 'PRJ-00011026-TSTA'"))[0].id;
  const warehouse = (await query("SELECT id FROM stock_warehouses WHERE warehouse_code = 'TST-UI-WH'"))[0].id;
  await query(
    `INSERT INTO stock_products (product_code, warehouse_id, display_name, material_name, unit_code)
     VALUES ('TST-UI-P', :warehouse, 'TST-UI', 'TST-UI', 'ad')
     ON DUPLICATE KEY UPDATE material_name = VALUES(material_name)`,
    { warehouse }
  );
  const product = (await query("SELECT id FROM stock_products WHERE product_code = 'TST-UI-P'"))[0].id;
  const requestNo = `PR-UI-${crypto.randomBytes(3).toString('hex')}`;
  const request = await query(
    `INSERT INTO purchase_requests (request_no, status, project_id, requested_by)
     VALUES (:requestNo, 'approved', :project, :admin)`,
    { requestNo, project, admin }
  );
  await query(
    `INSERT INTO purchase_request_lines
      (request_id, line_no, project_id, warehouse_id, product_id, unit_code, requested_qty)
     VALUES (:requestId, 1, :project, :warehouse, :product, 'ad', 4)`,
    { requestId: request.insertId, project, warehouse, product }
  );
  const line = (await query('SELECT id FROM purchase_request_lines WHERE request_id = :id', { id: request.insertId }))[0];
  const orderNo = `PO-UI-${crypto.randomBytes(3).toString('hex')}`;
  const order = await query(
    `INSERT INTO purchase_orders (order_no, request_id, status, supplier_id, receipt_status)
     VALUES (:orderNo, :requestId, 'po_issued', :supplierId, 'partial_received')`,
    { orderNo, requestId: request.insertId, supplierId }
  );
  await query(
    `INSERT INTO purchase_order_lines
      (order_id, request_line_id, line_no, product_id, warehouse_id, unit_code, quantity)
     VALUES (:orderId, :lineId, 1, :product, :warehouse, 'ad', 4)`,
    { orderId: order.insertId, lineId: line.id, product, warehouse }
  );
  const orderLine = (await query('SELECT id FROM purchase_order_lines WHERE order_id = :id', { id: order.insertId }))[0];
  const receiptNo = `GR-UI-${crypto.randomBytes(3).toString('hex')}`;
  const receipt = await query(
    `INSERT INTO goods_receipts (receipt_no, purchase_order_id, status, received_by)
     VALUES (:receiptNo, :orderId, 'posted', :admin)`,
    { receiptNo, orderId: order.insertId, admin }
  );
  const item = await query(
    `INSERT INTO goods_receipt_items (goods_receipt_id, purchase_order_line_id, received_qty)
     VALUES (:receiptId, :lineId, 4)`,
    { receiptId: receipt.insertId, lineId: orderLine.id }
  );
  return Number(item.insertId);
}

function eq(actual, expected) {
  assert.strictEqual(parseExact(actual).toString(), parseExact(expected).toString(), `${actual} != ${expected}`);
}

async function login(username) {
  const client = new TestHttpClient();
  const response = await client.post('/api/auth/login', { username, password: '1234' });
  assert.strictEqual(response.status, 200, `${username} ${JSON.stringify(response.data)}`);
  return client;
}

async function waitForHealth(port) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      await verifyFactoryOsTarget(`http://127.0.0.1:${port}`);
      return;
    } catch {
      /* sunucu henüz dinlemiyor veya FactoryOS değil */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Geçici finans sunucusu açılmadı.');
}

async function run() {
  const admin = await userId('admin');
  await ensureRole('tst_ui_request', [
    'module.finance', 'finance.hub.view', 'finance.parties.view', 'finance.parties.manage',
    'finance.bills.view', 'finance.bills.manage', 'finance.bills.match',
    'finance.payments.request', 'finance.payables.view'
  ]);
  const approverRole = await ensureRole('tst_ui_approve', [
    'module.finance', 'finance.hub.view', 'finance.payment.approve', 'finance.payables.view'
  ]);
  const payerRole = await ensureRole('tst_ui_pay', [
    'module.finance', 'finance.hub.view', 'finance.payments.record', 'finance.balances.view', 'finance.payables.view'
  ]);
  const deniedRole = await ensureRole('tst_ui_denied', ['module.projects']);
  await ensureUser('tst_ui_requester', (await query("SELECT id FROM roles WHERE slug = 'tst_ui_request'"))[0].id);
  await ensureUser('tst_ui_approver', approverRole);
  await ensureUser('tst_ui_payer', payerRole);
  await ensureUser('tst_ui_denied', deniedRole);
  await ensureApprovalStep();

  const bank = await fin.createAccount(admin, { name: 'TST-UI Banka', accountType: 'bank', currencyCode: 'UZS' });
  await fin.postOpening(admin, {
    accountId: bank.id,
    amount: '50000.00',
    reconciliationNote: 'TST-UI açılış',
    idempotencyKey: crypto.randomUUID(),
    documentDate: DAY,
    occurredOn: DAY,
    postingDate: DAY
  });
  const supplier = await query(
    `INSERT INTO purchase_suppliers (supplier_code, supplier_name) VALUES (:code, 'TST-UI Tedarikçi')`,
    { code: `TST-UI-S-${crypto.randomBytes(3).toString('hex')}` }
  );
  const itemId = await receiptFixture(admin, supplier.insertId);

  const port = process.env.PORT;
  const child = spawn(process.execPath, ['backend/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      DB_NAME: testDb,
      PORT: port,
      REMOTE_ACCESS_ENABLED: 'false',
      FINANCE_TEST_HOOKS: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});

  try {
    await waitForHealth(port);
    const page = await fetch(`http://127.0.0.1:${port}/finance.html`);
    const html = await page.text();
    assert.strictEqual(html.includes('id="formParty"'), true);
    assert.strictEqual(html.includes('type="password"'), false);
    assert.strictEqual(html.includes('bankaya talimat göndermez'), true);

    const requester = await login('tst_ui_requester');
    const party = await requester.post('/api/finance/parties', {
      name: 'Ekran Tedarikçi',
      isCustomer: false,
      isSupplier: true,
      countryCode: 'UZ',
      taxIdType: 'tax_number',
      taxId: `UI-${crypto.randomBytes(3).toString('hex')}`,
      defaultTermDays: '15'
    });
    assert.strictEqual(party.status, 201, JSON.stringify(party.data));
    const partyId = party.data.party.id;

    await requester.post('/api/finance/party-supplier-links', {
      partyId,
      purchaseSupplierId: supplier.insertId,
      reason: 'Ekran eşleştirmesi için açık bağ'
    });

    const draft = await requester.post('/api/finance/supplier-bills', {
      partyId,
      currencyCode: 'UZS',
      externalDocType: 'invoice',
      externalDocNo: 'UI-FAT-1',
      documentDate: DAY,
      postingDate: DAY,
      dueDate: '2026-11-15',
      lines: [{ description: 'Ekran malı', amount: '1000.00', quantity: '4' }]
    });
    assert.strictEqual(draft.status, 201, JSON.stringify(draft.data));
    const billId = draft.data.bill.id;
    const posted = await requester.post(`/api/finance/supplier-bills/${billId}/post`, {});
    assert.strictEqual(posted.status, 200, JSON.stringify(posted.data));
    eq(posted.data.bill.open, '1000.00');

    const matched = await requester.post('/api/finance/supplier-bills/matches', {
      billId,
      lines: [{ goodsReceiptItemId: itemId, quantity: '4', amount: '1000.00' }]
    });
    assert.strictEqual(matched.status, 201, JSON.stringify(matched.data));

    const request = await requester.post('/api/finance/payment-requests', {
      partyId,
      currencyCode: 'UZS',
      plannedDate: DAY,
      reason: 'Ekran ödeme talebi',
      lines: [{ billId, amount: '400.00' }]
    });
    assert.strictEqual(request.status, 201, JSON.stringify(request.data));
    const requestId = request.data.request.id;
    const submitted = await requester.post(`/api/finance/payment-requests/${requestId}/submit`, {});
    assert.strictEqual(submitted.status, 200, JSON.stringify(submitted.data));
    assert.strictEqual(submitted.data.request.status, 'pending_approval');

    const pending = submitted.data.request;
    const approvalBody = {
      approvalRequestId: pending.approvalRequestId,
      step: pending.approvalStep,
      contentHash: pending.contentHash
    };
    const blank = await requester.post(`/api/finance/payment-requests/${requestId}/approve`, {});
    assert.strictEqual(blank.status, 409);
    const selfApprove = await requester.post(`/api/finance/payment-requests/${requestId}/approve`, approvalBody);
    assert.notStrictEqual(selfApprove.status, 200);

    const approver = await login('tst_ui_approver');
    const approved = await approver.post(`/api/finance/payment-requests/${requestId}/approve`, approvalBody);
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.data));
    assert.strictEqual(approved.data.request.status, 'approved');

    const payer = await login('tst_ui_payer');
    const payment = await payer.post('/api/finance/supplier-payments', {
      requestId,
      accountId: bank.id,
      amount: '400.00',
      allocations: [{ billId, amount: '400.00' }],
      documentDate: DAY,
      occurredOn: DAY,
      postingDate: DAY,
      reason: 'Ekran banka ödemesi',
      idempotencyKey: crypto.randomUUID()
    });
    assert.strictEqual(payment.status, 201, JSON.stringify(payment.data));

    const statement = await requester.get(`/api/finance/parties/${partyId}/statement?currency=UZS`);
    assert.strictEqual(statement.status, 200, JSON.stringify(statement.data));
    eq(statement.data.statement.posted, '1000.00');
    eq(statement.data.statement.paid, '400.00');
    eq(statement.data.statement.open, '600.00');

    const denied = await login('tst_ui_denied');
    const blocked = await denied.get('/api/finance/parties');
    assert.strictEqual(blocked.status, 403, JSON.stringify(blocked.data));
    const blockedPay = await denied.post('/api/finance/supplier-payments', { amount: '1.00' });
    assert.strictEqual(blockedPay.status, 403);

    console.log(`UI_FLOW_OK party=${party.data.party.code} bill=${posted.data.bill.documentNo} request=${request.data.request.requestNo} open=600.00`);
    await getPool().end();
  } finally {
    child.kill();
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).unref();
    }
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
