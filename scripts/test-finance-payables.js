'use strict';

/**
 * İkinci finans paketi. Uygulama veritabanında çalışmaz.
 */

require('dotenv').config();

const host = process.env.DB_HOST || '';
const appDb = process.env.DB_NAME || '';
const testDb = process.env.FINANCE_TEST_DB || '';

function refuse(message) {
  console.error(message);
  process.exit(1);
}

if (!['localhost', '127.0.0.1'].includes(host)) refuse('Finans testi durdu: DB_HOST localhost değil.');
if (!testDb || testDb === appDb || testDb === 'factoryos_v3' || !/^factoryos_v3_test_[a-z0-9_]+$/.test(testDb)) {
  refuse('Finans testi durdu: FINANCE_TEST_DB geçersiz.');
}
if (String(process.env.DB_PORT || '3306') === '3306' || (process.env.DB_USER || '') === 'factoryos') {
  refuse('Finans testi durdu: bağlantı uygulama MySQL örneğidir.');
}

process.env.DB_NAME = testDb;
process.env.FINANCE_TEST_HOOKS = '1';

const crypto = require('crypto');
const assert = require('assert');
const bcrypt = require('bcrypt');
const { spawn } = require('child_process');
const { query } = require('../backend/config/db');
const { parseExact, toDb } = require('../backend/utils/exactMoney');
const fin = require('../backend/services/financeService');
const pay = require('../backend/services/financePayablesService');

async function approvalBody(id, extra = {}) {
  const request = await pay.getPaymentRequest(id);
  return {
    approvalRequestId: request.approvalRequestId,
    step: request.approvalStep,
    contentHash: request.contentHash,
    ...extra
  };
}

const DAY = '2026-10-15';
const results = [];

function pass(name) {
  results.push(name);
  console.log(`PASS ${name}`);
}

function key() {
  return crypto.randomUUID();
}

function dates(posting = DAY) {
  return { documentDate: posting, occurredOn: posting, postingDate: posting };
}

function eq(actual, expected, label) {
  assert.strictEqual(parseExact(actual).toString(), parseExact(expected).toString(), `${label || ''} ${actual} != ${expected}`);
}

async function expectCode(fn, code) {
  try {
    await fn();
  } catch (err) {
    assert.strictEqual(err.code, code, err.message);
    return;
  }
  throw new Error(`${code} bekleniyordu`);
}

async function balanceOf(accountId) {
  const rows = await query('SELECT direction, amount FROM finance_movements WHERE account_id = :id', { id: accountId });
  let total = 0n;
  for (const row of rows) total += row.direction === 'in' ? parseExact(row.amount) : -parseExact(row.amount);
  return toDb(total);
}

async function counts() {
  const moves = await query('SELECT COUNT(*) AS c FROM finance_movements');
  const stock = await query('SELECT COUNT(*) AS c FROM stock_movements');
  return { moves: Number(moves[0].c), stock: Number(stock[0].c) };
}

async function userId(username) {
  const rows = await query('SELECT id FROM users WHERE username = :username', { username });
  return Number(rows[0].id);
}

async function ensureRole(slug, permKeys) {
  await query(
    'INSERT INTO roles (slug, name, is_system) VALUES (:slug, :name, 0) ON DUPLICATE KEY UPDATE name = VALUES(name)',
    { slug, name: slug }
  );
  const roles = await query('SELECT id FROM roles WHERE slug = :slug', { slug });
  const roleId = Number(roles[0].id);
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
  return userId(username);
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

async function makeAccount(userId, body) {
  return fin.createAccount(userId, body);
}

async function openAccount(userId, accountId, amount) {
  await fin.postOpening(userId, {
    accountId,
    amount,
    reconciliationNote: 'TST-AP açılış',
    idempotencyKey: key(),
    ...dates()
  });
}

async function postedBill(actor, partyId, amount, extra = {}) {
  const draft = await pay.createBill(actor, {
    partyId,
    currencyCode: 'UZS',
    documentDate: extra.documentDate || DAY,
    postingDate: extra.postingDate || DAY,
    dueDate: extra.dueDate || '2026-11-15',
    externalDocType: extra.externalDocType || null,
    externalDocNo: extra.externalDocNo || null,
    lines: [{ description: extra.description || 'Mal', amount, quantity: extra.quantity || null }]
  });
  if (extra.leaveDraft) return draft;
  return pay.postBill(actor, draft.id);
}

async function receiptFixture(admin, supplierId) {
  await query(
    `INSERT INTO stock_units (unit_code, unit_name) VALUES ('ad', 'adet')
     ON DUPLICATE KEY UPDATE unit_name = VALUES(unit_name)`
  );
  await query(
    `INSERT INTO projects
      (project_code, project_prefix, project_auto_number, project_month, project_year_short, project_short_code, project_name, status)
     VALUES ('PRJ-00011026-TSTA', 'PRJ', '0001', '10', '26', 'TSTA', 'TST-AP', 'active')
     ON DUPLICATE KEY UPDATE project_name = VALUES(project_name)`
  );
  await query(
    `INSERT INTO stock_warehouses (warehouse_code, name) VALUES ('TST-AP-WH', 'TST-AP')
     ON DUPLICATE KEY UPDATE name = VALUES(name)`
  );
  const project = (await query("SELECT id FROM projects WHERE project_code = 'PRJ-00011026-TSTA'"))[0].id;
  const warehouse = (await query("SELECT id FROM stock_warehouses WHERE warehouse_code = 'TST-AP-WH'"))[0].id;
  await query(
    `INSERT INTO stock_products (product_code, warehouse_id, display_name, material_name, unit_code)
     VALUES ('TST-AP-P', :warehouse, 'TST-AP', 'TST-AP', 'ad')
     ON DUPLICATE KEY UPDATE material_name = VALUES(material_name)`,
    { warehouse }
  );
  const product = (await query("SELECT id FROM stock_products WHERE product_code = 'TST-AP-P'"))[0].id;
  const requestNo = `PR-AP-${crypto.randomBytes(3).toString('hex')}`;
  const request = await query(
    `INSERT INTO purchase_requests (request_no, status, project_id, requested_by)
     VALUES (:requestNo, 'approved', :project, :admin)`,
    { requestNo, project, admin }
  );
  await query(
    `INSERT INTO purchase_request_lines
      (request_id, line_no, project_id, warehouse_id, product_id, unit_code, requested_qty)
     VALUES (:requestId, 1, :project, :warehouse, :product, 'ad', 10)`,
    { requestId: request.insertId, project, warehouse, product }
  );
  const line = (await query('SELECT id FROM purchase_request_lines WHERE request_id = :id', { id: request.insertId }))[0];
  const orderNo = `PO-AP-${crypto.randomBytes(3).toString('hex')}`;
  const order = await query(
    `INSERT INTO purchase_orders (order_no, request_id, status, supplier_id, receipt_status)
     VALUES (:orderNo, :requestId, 'po_issued', :supplierId, 'partial_received')`,
    { orderNo, requestId: request.insertId, supplierId }
  );
  await query(
    `INSERT INTO purchase_order_lines
      (order_id, request_line_id, line_no, product_id, warehouse_id, unit_code, quantity)
     VALUES (:orderId, :lineId, 1, :product, :warehouse, 'ad', 10)`,
    { orderId: order.insertId, lineId: line.id, product, warehouse }
  );
  const orderLine = (await query('SELECT id FROM purchase_order_lines WHERE order_id = :id', { id: order.insertId }))[0];
  const receiptNo = `GR-AP-${crypto.randomBytes(3).toString('hex')}`;
  const receipt = await query(
    `INSERT INTO goods_receipts (receipt_no, purchase_order_id, status, received_by)
     VALUES (:receiptNo, :orderId, 'posted', :admin)`,
    { receiptNo, orderId: order.insertId, admin }
  );
  const item = await query(
    `INSERT INTO goods_receipt_items (goods_receipt_id, purchase_order_line_id, received_qty)
     VALUES (:receiptId, :lineId, 10)`,
    { receiptId: receipt.insertId, lineId: orderLine.id }
  );
  return { itemId: Number(item.insertId), supplierId };
}

async function run() {
  const admin = await userId('admin');
  const requesterRole = await ensureRole('tst_ap_request', [
    'module.finance', 'finance.hub.view', 'finance.parties.view', 'finance.parties.manage',
    'finance.bills.view', 'finance.bills.manage', 'finance.bills.match',
    'finance.payments.request', 'finance.payables.view'
  ]);
  const approverRole = await ensureRole('tst_ap_approve', [
    'module.finance', 'finance.hub.view', 'finance.payment.approve', 'finance.payables.view'
  ]);
  const payerRole = await ensureRole('tst_ap_pay', [
    'module.finance', 'finance.hub.view', 'finance.payments.record', 'finance.payments.link',
    'finance.reversal.create', 'finance.refund.create', 'finance.balances.view'
  ]);
  const deniedRole = await ensureRole('tst_ap_denied', ['module.projects']);
  const requester = await ensureUser('tst_ap_requester', requesterRole);
  const approver = await ensureUser('tst_ap_approver', approverRole);
  const payer = await ensureUser('tst_ap_payer', payerRole);
  await ensureUser('tst_ap_denied', deniedRole);
  await ensureApprovalStep();

  const tag = crypto.randomBytes(3).toString('hex');
  const both = await pay.createParty(requester, { name: `TST-AP Ortak ${tag}`, isCustomer: true, isSupplier: true });
  assert.strictEqual(both.isCustomer && both.isSupplier, true);
  const sameName = await pay.createParty(requester, { name: `TST-AP Ortak ${tag}`, isCustomer: true, isSupplier: false });
  assert.notStrictEqual(sameName.id, both.id);
  await pay.createParty(requester, {
    name: `TST-AP Kimlik ${tag}`,
    isSupplier: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `TST-AP-${tag}`
  });
  await expectCode(() => pay.createParty(requester, {
    name: `TST-AP Kimlik 2 ${tag}`,
    isSupplier: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `tst-ap-${tag}`
  }), 'PARTY_IDENTITY_EXISTS');
  pass('cari müşteri ve tedarikçi olabilir; kimlik ülke ve türle tekildir');

  const supplierA = await query(
    `INSERT INTO purchase_suppliers (supplier_code, supplier_name) VALUES (:code, 'Benzer Tedarikçi')`,
    { code: `TST-AP-S1-${tag}` }
  );
  const supplierB = await query(
    `INSERT INTO purchase_suppliers (supplier_code, supplier_name) VALUES (:code, 'Benzer Tedarikçi')`,
    { code: `TST-AP-S2-${tag}` }
  );
  await pay.linkSupplier(requester, {
    partyId: both.id,
    purchaseSupplierId: supplierA.insertId,
    reason: 'Sözleşmedeki tedarikçi kaydı'
  });
  const unlinked = await pay.listUnlinkedSuppliers();
  assert.ok(unlinked.some((row) => Number(row.id) === Number(supplierB.insertId)));
  pass('satın alma tedarikçisi yalnız açık gerekçeyle bağlanır');

  const before = await counts();
  const draft = await postedBill(requester, both.id, '1000.000000', { leaveDraft: true, description: 'Taslak' });
  assert.strictEqual(draft.status, 'draft');
  eq(draft.open, '0');
  const openWhileDraft = await pay.openItems(DAY);
  assert.ok(!openWhileDraft.some((row) => row.id === draft.id));
  const posted = await pay.postBill(requester, draft.id);
  const after = await counts();
  assert.strictEqual(after.moves, before.moves);
  assert.strictEqual(after.stock, before.stock);
  eq(posted.amount, '1000.000000');
  eq(posted.open, '1000.000000');
  pass('taslak bakiyeye girmez; kesinleşme nakit ve stok yazmaz');

  await postedBill(requester, both.id, '50', {
    externalDocType: 'invoice',
    externalDocNo: 'A 15',
    documentDate: '2025-01-01'
  });
  const duplicate = await postedBill(requester, both.id, '50', {
    externalDocType: 'invoice',
    externalDocNo: 'a   15',
    documentDate: '2026-06-01',
    leaveDraft: true
  });
  await expectCode(() => pay.postBill(requester, duplicate.id), 'DUPLICATE_EXTERNAL_DOCUMENT');
  pass('haricî numara yıl olmadan mükerrer reddedilir');

  const receipt = await receiptFixture(admin, supplierA.insertId);
  const stockBefore = (await counts()).stock;
  const matched = await pay.matchDeliveries(requester, {
    billId: posted.id,
    lines: [{ goodsReceiptItemId: receipt.itemId, quantity: '4', amount: '400' }]
  });
  eq(matched.matchedAmount, '400');
  eq(matched.open, '1000');
  await pay.matchDeliveries(requester, {
    billId: posted.id,
    lines: [{ goodsReceiptItemId: receipt.itemId, quantity: '6', amount: '600' }]
  });
  await expectCode(() => pay.matchDeliveries(requester, {
    billId: posted.id,
    lines: [{ goodsReceiptItemId: receipt.itemId, quantity: '1', amount: '1' }]
  }), 'MATCH_QTY_EXCEEDED');
  assert.strictEqual((await counts()).stock, stockBefore);
  const otherReceipt = await receiptFixture(admin, supplierB.insertId);
  await expectCode(() => pay.matchDeliveries(requester, {
    billId: posted.id,
    lines: [{ goodsReceiptItemId: otherReceipt.itemId, quantity: '1', amount: '1' }]
  }), 'SUPPLIER_MISMATCH');
  const raceItem = (await receiptFixture(admin, supplierA.insertId)).itemId;
  const races = await Promise.allSettled([
    pay.matchDeliveries(requester, { billId: posted.id, lines: [{ goodsReceiptItemId: raceItem, quantity: '8', amount: '1' }] }),
    pay.matchDeliveries(requester, { billId: posted.id, lines: [{ goodsReceiptItemId: raceItem, quantity: '8', amount: '1' }] })
  ]);
  const raceOk = races.filter((row) => row.status === 'fulfilled').length;
  assert.strictEqual(raceOk, 1);
  pass('kısmi teslimat eşleşir; aşım ve eşzamanlı aşım yazılmaz');

  const bank = await makeAccount(admin, { name: 'TST-AP Banka', accountType: 'bank', currencyCode: 'UZS' });
  const card = await makeAccount(admin, {
    name: 'TST-AP Kart',
    accountType: 'prepaid_card',
    currencyCode: 'UZS',
    fundingBankAccountId: bank.id,
    cardLastFour: '4242'
  });
  await openAccount(admin, bank.id, '50000');
  await openAccount(admin, card.id, '20000');
  const billA = await postedBill(requester, both.id, '10000', { dueDate: '2026-10-01' });
  const billB = await postedBill(requester, both.id, '5000', { dueDate: '2026-12-01' });
  const cashBeforeRequest = await balanceOf(bank.id);
  const request = await pay.createPaymentRequest(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason: 'İki borç',
    lines: [
      { billId: billA.id, amount: '10000' },
      { billId: billB.id, amount: '2000' }
    ]
  });
  await expectCode(() => pay.recordPayment(payer, {
    requestId: request.id,
    accountId: bank.id,
    amount: '12000',
    allocations: [
      { billId: billA.id, amount: '10000' },
      { billId: billB.id, amount: '2000' }
    ],
    reason: 'erken',
    idempotencyKey: key(),
    ...dates()
  }), 'PAYMENT_NOT_APPROVED');
  const movesBeforeSubmit = await counts();
  await pay.submitPaymentRequest(requester, request.id);
  assert.strictEqual((await balanceOf(bank.id)), cashBeforeRequest);
  assert.strictEqual((await counts()).moves, movesBeforeSubmit.moves);
  await expectCode(() => pay.approvePaymentRequest(requester, request.id, {}), 'APPROVAL_TARGET_REQUIRED');
  const pendingTarget = await pay.getPaymentRequest(request.id);
  assert.strictEqual(pendingTarget.status, 'pending_approval');
  assert.strictEqual(pendingTarget.approvalStep, 1);
  const requesterTarget = await approvalBody(request.id);
  await expectCode(() => pay.approvePaymentRequest(requester, request.id, requesterTarget), 'NOT_APPROVER');
  pass('talep ve onaysız çağrı bakiyeyi değiştirmez; kendi talebini onaylayamaz');

  const flows = await query("SELECT id FROM approval_flows WHERE flow_key = 'finance.payment'");
  await query('DELETE FROM approval_flow_steps WHERE flow_id = :id', { id: flows[0].id });
  const bare = await pay.createPaymentRequest(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason: 'Akışsız',
    lines: [{ billId: billB.id, amount: '1000' }]
  });
  await expectCode(() => pay.submitPaymentRequest(requester, bare.id), 'APPROVAL_NOT_CONFIGURED');
  const bareRow = await pay.getPaymentRequest(bare.id);
  assert.strictEqual(bareRow.status, 'draft');
  await ensureApprovalStep();
  await pay.cancelPaymentRequest(requester, bare.id, { reason: 'Test isteği kapatıldı' });
  pass('onay adımı yoksa gönderim kurulumu ister ve tutarı ayırmaz');

  await pay.approvePaymentRequest(approver, request.id, await approvalBody(request.id));
  const approved = await pay.getPaymentRequest(request.id);
  assert.strictEqual(approved.approvalValid, true);
  eq(approved.approvedAmount, '12000');
  eq(approved.paidAmount, '0');
  const revised = await pay.updatePaymentRequest(requester, request.id, {
    plannedDate: DAY,
    reason: 'Dağılım değişti',
    lines: [
      { billId: billA.id, amount: '9000' },
      { billId: billB.id, amount: '3000' }
    ]
  });
  assert.strictEqual(revised.status, 'draft');
  assert.strictEqual(revised.approvalValid, false);
  await pay.updatePaymentRequest(requester, request.id, {
    plannedDate: DAY,
    reason: 'İki borç',
    lines: [
      { billId: billA.id, amount: '10000' },
      { billId: billB.id, amount: '2000' }
    ]
  });
  await pay.submitPaymentRequest(requester, request.id);
  await pay.approvePaymentRequest(approver, request.id, await approvalBody(request.id));
  pass('talep değişince önceki onay geçersiz olur');

  const payKey = key();
  const paymentBody = {
    requestId: request.id,
    accountId: bank.id,
    amount: '12000',
    allocations: [
      { billId: billA.id, amount: '10000' },
      { billId: billB.id, amount: '2000' }
    ],
    reason: 'Bölünmüş ödeme',
    idempotencyKey: payKey,
    ...dates()
  };
  const paid = await pay.recordPayment(payer, paymentBody);
  eq(await balanceOf(bank.id), '38000');
  eq((await pay.getBill(billA.id)).open, '0');
  eq((await pay.getBill(billB.id)).open, '3000');
  const replay = await pay.recordPayment(payer, paymentBody);
  assert.strictEqual(replay.replay, true);
  assert.strictEqual(replay.document.id, paid.document.id);
  eq(await balanceOf(bank.id), '38000');
  const view = await pay.getPaymentRequest(request.id);
  assert.strictEqual(view.paymentStatus, 'paid');
  pass('12000 ödeme borçlara 10000 ve 2000 dağılır; tekrar ikinci ödeme yazmaz');

  await fin.postReversal(payer, {
    sourceDocumentId: paid.document.id,
    reason: 'Ödeme geri alındı',
    idempotencyKey: key(),
    ...dates()
  });
  eq(await balanceOf(bank.id), '50000');
  eq((await pay.getBill(billA.id)).open, '10000');
  eq((await pay.getBill(billB.id)).open, '5000');
  const reopened = await pay.getPaymentRequest(request.id);
  assert.strictEqual(reopened.paymentStatus, 'unpaid');
  await pay.cancelPaymentRequest(requester, request.id, { reason: 'Ters kayıttan sonra talep kapatıldı' });
  pass('ödeme ters kaydı borcu ve talebi yeniden açar');

  const rejected = await pay.createPaymentRequest(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason: 'Ret',
    lines: [{ billId: billA.id, amount: '10000' }]
  });
  await pay.submitPaymentRequest(requester, rejected.id);
  await pay.rejectPaymentRequest(approver, rejected.id, { reason: 'Uygun değil', ...(await approvalBody(rejected.id)) });
  await expectCode(() => pay.recordPayment(payer, {
    requestId: rejected.id,
    accountId: bank.id,
    amount: '10000',
    allocations: [{ billId: billA.id, amount: '10000' }],
    reason: 'ret sonrası',
    idempotencyKey: key(),
    ...dates()
  }), 'PAYMENT_NOT_APPROVED');
  pass('reddedilen talep ödenemez');

  const again = await pay.createPaymentRequest(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason: 'Yeniden',
    lines: [
      { billId: billA.id, amount: '10000' },
      { billId: billB.id, amount: '2000' }
    ]
  });
  await pay.submitPaymentRequest(requester, again.id);
  await pay.approvePaymentRequest(approver, again.id, await approvalBody(again.id));
  const second = await pay.recordPayment(payer, {
    requestId: again.id,
    accountId: bank.id,
    amount: '12000',
    allocations: [
      { billId: billA.id, amount: '10000' },
      { billId: billB.id, amount: '2000' }
    ],
    reason: 'İkinci kayıt',
    idempotencyKey: key(),
    ...dates()
  });
  const parallel = await Promise.allSettled([
    pay.recordPayment(payer, {
      requestId: again.id,
      accountId: bank.id,
      amount: '1',
      allocations: [{ billId: billB.id, amount: '1' }],
      reason: 'fazla',
      idempotencyKey: key(),
      ...dates()
    }),
    pay.recordPayment(payer, {
      requestId: again.id,
      accountId: bank.id,
      amount: '1',
      allocations: [{ billId: billB.id, amount: '1' }],
      reason: 'fazla',
      idempotencyKey: key(),
      ...dates()
    })
  ]);
  assert.ok(parallel.every((row) => row.status === 'rejected'));
  eq((await pay.getBill(billB.id)).open, '3000');
  pass('onaylı kalan ve eşzamanlı fazla kapatma engellenir');

  const cardBill = await postedBill(requester, both.id, '1500', { dueDate: '2026-11-01' });
  const cardRequest = await pay.createPaymentRequest(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason: 'Kart',
    lines: [{ billId: cardBill.id, amount: '1500' }]
  });
  await pay.submitPaymentRequest(requester, cardRequest.id);
  await pay.approvePaymentRequest(approver, cardRequest.id, await approvalBody(cardRequest.id));
  const bankBeforeCard = await balanceOf(bank.id);
  const cardPaid = await pay.recordPayment(payer, {
    requestId: cardRequest.id,
    accountId: card.id,
    amount: '1500',
    allocations: [{ billId: cardBill.id, amount: '1500' }],
    reason: 'Kart bakiyesinden',
    idempotencyKey: key(),
    ...dates()
  });
  eq(await balanceOf(card.id), '18500');
  eq(await balanceOf(bank.id), bankBeforeCard);
  assert.strictEqual(cardPaid.document.docType, 'card_spend');
  await expectCode(() => fin.postCardRefund(payer, {
    sourceDocumentId: cardPaid.document.id,
    amount: '100',
    reason: 'Bağlı iade',
    idempotencyKey: key(),
    ...dates()
  }), 'PAYABLE_LINKED');
  eq(await balanceOf(card.id), '18500');
  eq((await pay.getBill(cardBill.id)).open, '0');
  pass('kart ödemesi yalnız kartı azaltır; bağlı iade cariyi bozmaz');

  const past = await fin.postCashOut(admin, {
    accountId: bank.id,
    amount: '500',
    reason: 'Eski çıkış',
    idempotencyKey: key(),
    ...dates()
  });
  const movesBeforeLink = (await counts()).moves;
  const bankBeforeLink = await balanceOf(bank.id);
  const linked = await pay.linkHistorical(payer, {
    documentId: past.document.id,
    partyId: both.id,
    reason: 'Geçmiş çıkışın borca bağlanması',
    allocations: [{ billId: billB.id, amount: '500' }],
    idempotencyKey: key()
  });
  assert.strictEqual(linked.event.eventType, 'historical_link');
  assert.strictEqual((await counts()).moves, movesBeforeLink);
  eq(await balanceOf(bank.id), bankBeforeLink);
  eq((await pay.getBill(billB.id)).open, '2500');
  const corrected = await pay.correctAllocation(payer, {
    eventId: linked.event.id,
    reason: 'Yanlış borca bağlandı',
    idempotencyKey: key()
  });
  assert.strictEqual(corrected.event.eventType, 'allocation_reversal');
  assert.strictEqual((await counts()).moves, movesBeforeLink);
  eq(await balanceOf(bank.id), bankBeforeLink);
  eq((await pay.getBill(billB.id)).open, '3000');
  pass('geçmiş eşleştirme ve tahsis düzeltmesi nakit bakiyesini değiştirmez');

  const tiny = await postedBill(requester, both.id, '10.000001');
  const tinyRequest = await pay.createPaymentRequest(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason: 'Ondalık',
    lines: [{ billId: tiny.id, amount: '10.000001' }]
  });
  await pay.submitPaymentRequest(requester, tinyRequest.id);
  await pay.approvePaymentRequest(approver, tinyRequest.id, await approvalBody(tinyRequest.id));
  await pay.recordPayment(payer, {
    requestId: tinyRequest.id,
    accountId: bank.id,
    amount: '10.000001',
    allocations: [{ billId: tiny.id, amount: '10.000001' }],
    reason: 'Altı hane',
    idempotencyKey: key(),
    ...dates()
  });
  eq((await pay.getBill(tiny.id)).open, '0');
  pass('altı ondalık basamak sapmaz');

  const hookBill = await postedBill(requester, both.id, '20');
  const hookRequest = await pay.createPaymentRequest(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason: 'Kanca',
    lines: [{ billId: hookBill.id, amount: '20' }]
  });
  await pay.submitPaymentRequest(requester, hookRequest.id);
  await pay.approvePaymentRequest(approver, hookRequest.id, await approvalBody(hookRequest.id));
  const hookKey = key();
  const beforeHook = await counts();
  await expectCode(() => pay.recordPayment(payer, {
    requestId: hookRequest.id,
    accountId: bank.id,
    amount: '20',
    allocations: [{ billId: hookBill.id, amount: '20' }],
    reason: 'yarım',
    idempotencyKey: hookKey,
    failBeforeAllocation: true,
    ...dates()
  }), 'TEST_STEP_FAILED');
  assert.strictEqual((await counts()).moves, beforeHook.moves);
  const recovered = await pay.recordPayment(payer, {
    requestId: hookRequest.id,
    accountId: bank.id,
    amount: '20',
    allocations: [{ billId: hookBill.id, amount: '20' }],
    reason: 'yarım',
    idempotencyKey: hookKey,
    ...dates()
  });
  assert.strictEqual(recovered.replay, false);
  const replayHook = await pay.recordPayment(payer, {
    requestId: hookRequest.id,
    accountId: bank.id,
    amount: '20',
    allocations: [{ billId: hookBill.id, amount: '20' }],
    reason: 'yarım',
    idempotencyKey: hookKey,
    ...dates()
  });
  assert.strictEqual(replayHook.replay, true);
  pass('ikinci adım hatası tamamen geri alınır ve aynı anahtar bir kez başarılı olur');

  const currentLock = await fin.getLock();
  if (!currentLock.lockedThroughDate || currentLock.lockedThroughDate < '2026-10-14') {
    await fin.setLock(admin, { lockedThroughDate: '2026-10-14', reason: 'TST-AP kilit' });
  }
  const lockedDraft = await pay.createBill(requester, {
    partyId: both.id,
    currencyCode: 'UZS',
    documentDate: '2026-10-14',
    postingDate: '2026-10-14',
    dueDate: '2026-11-01',
    lines: [{ description: 'Kilit', amount: '5' }]
  });
  await expectCode(() => pay.postBill(requester, lockedDraft.id), 'POSTING_LOCKED');
  pass('kayıt tarihi kilidi borç kesinleşmesini durdurur');

  await expectCode(() => pay.reverseBill(requester, second.document ? billA.id : billA.id, {
    reason: 'bağlı borç',
    postingDate: DAY
  }), 'PAYMENTS_ATTACHED');
  pass('ödeme bağlıyken borç belgesi terslenemez');

  await httpChecks();
  console.log(`PAYABLES_OK ${results.length}`);
  await require('../backend/config/db').getPool().end();
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['backend/server.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DB_NAME: testDb,
        FINANCE_TEST_DB: testDb,
        PORT: '3098',
        REMOTE_ACCESS_ENABLED: 'false',
        FINANCE_TEST_HOOKS: ''
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let log = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Sunucu açılmadı: ${log.slice(-500)}`));
    }, 20000);
    child.stdout.on('data', (chunk) => {
      log += chunk.toString();
      if (log.includes('FactoryOS V3 API')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (chunk) => {
      log += chunk.toString();
    });
  });
}

async function httpChecks() {
  process.env.PORT = '3098';
  const { TestHttpClient } = require('./lib/gate2a-http');
  const child = await startServer();
  try {
    const denied = new TestHttpClient();
    const viewer = await denied.login('tst_ap_denied', '1234');
    assert.strictEqual(viewer.data.ok, true);
    assert.strictEqual((await denied.get('/api/finance/supplier-bills')).status, 403);
    assert.strictEqual((await denied.post('/api/finance/supplier-payments', { amount: '1' })).status, 403);
    const requester = new TestHttpClient();
    assert.strictEqual((await requester.login('tst_ap_requester', '1234')).data.ok, true);
    const page = await requester.get('/finance.html');
    assert.strictEqual(page.status, 200);
    const html = page.data && page.data.raw ? page.data.raw : '';
    assert.ok(html.includes('id="panel-parties"'));
    assert.ok(html.includes('id="panel-bills"'));
    assert.ok(html.includes('bankaya talimat göndermez'));
    pass('yetkisiz API giremez; finans ekranı cari panellerini taşır');
  } finally {
    child.stdout.destroy();
    child.stderr.destroy();
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).unref();
    } else {
      child.kill('SIGTERM');
    }
    child.unref();
  }
}

run().catch(async (err) => {
  console.error('FAIL', err);
  try { await require('../backend/config/db').getPool().end(); } catch { /* ignore */ }
  process.exit(1);
});
