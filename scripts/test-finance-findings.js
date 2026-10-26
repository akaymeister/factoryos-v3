'use strict';

/**
 * Dört bulgunun regresyonu. Uygulama veritabanında çalışmaz.
 * Onay isteği onay kaydı, beklenen adım ve içerik sürümü olmadan işlenmez.
 * Eski adım veya eski sürüm yeni adımı ve yeniden gönderilmiş talebi onaylamaz.
 */

require('dotenv').config();

const host = process.env.DB_HOST || '';
const appDb = process.env.DB_NAME || '';
const testDb = process.env.FINANCE_TEST_DB || '';

function refuse(message) {
  console.error(message);
  process.exit(1);
}

if (!['localhost', '127.0.0.1'].includes(host)) refuse('Test durdu: DB_HOST localhost değil.');
if (!testDb || testDb === appDb || testDb === 'factoryos_v3' || !/^factoryos_v3_test_[a-z0-9_]+$/.test(testDb)) {
  refuse('Test durdu: FINANCE_TEST_DB geçersiz.');
}
if (String(process.env.DB_PORT || '3306') === '3306' || (process.env.DB_USER || '') === 'factoryos') {
  refuse('Test durdu: bağlantı uygulama MySQL örneğidir.');
}

process.env.DB_NAME = testDb;

const assert = require('assert');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { query, getPool } = require('../backend/config/db');
const pay = require('../backend/services/financePayablesService');
const fin = require('../backend/services/financeService');
const hr = require('../backend/services/hrCompensationService');
const { recordInbound, recordOutbound } = require('../backend/services/stockBalanceService');
const { syncPurchaseCostsToStock } = require('../backend/services/stockCostEngine');
const requests = require('../backend/services/purchasingRequestService');
const orders = require('../backend/services/purchasingOrderService');
const { acceptPurchaseReceipt } = require('../backend/services/stockReceiptAcceptService');
const { getProjectPurchasedQty } = require('../backend/services/stockOutService');
const { financeSummary } = require('../backend/services/projectFinanceService');

const DAY = '2026-10-15';
const results = [];

function pass(name) {
  results.push(name);
  console.log(`PASS ${name}`);
}

function key() {
  return crypto.randomUUID();
}

async function expectCode(fn, code) {
  try {
    await fn();
  } catch (err) {
    assert.strictEqual(err.code, code, err.message);
    return err;
  }
  throw new Error(`${code} bekleniyordu`);
}

async function tx(work) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch { /* rollback */ }
    throw err;
  } finally {
    conn.release();
  }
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
  const roleId = Number((await query('SELECT id FROM roles WHERE slug = :slug', { slug }))[0].id);
  await query('DELETE FROM role_permissions WHERE role_id = :roleId', { roleId });
  for (const permKey of permKeys) {
    let perms = await query('SELECT id FROM permissions WHERE perm_key = :permKey', { permKey });
    if (!perms.length) {
      await query(
        'INSERT INTO permissions (perm_key, name, module_key) VALUES (:permKey, :permKey, :moduleKey)',
        { permKey, moduleKey: permKey.split('.')[0] }
      );
      perms = await query('SELECT id FROM permissions WHERE perm_key = :permKey', { permKey });
    }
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

async function setFlow(flowKey, assignees) {
  const flow = (await query('SELECT id FROM approval_flows WHERE flow_key = :flowKey', { flowKey }))[0];
  const pending = await query(
    'SELECT id FROM approval_requests WHERE flow_id = :id AND status = \'pending\'',
    { id: flow.id }
  );
  if (pending.length) throw new Error(`${flowKey} bekleyen onay varken adım değişmez`);
  await query('DELETE FROM approval_flow_steps WHERE flow_id = :id', { id: flow.id });
  let order = 1;
  for (const user of assignees) {
    await query(
      `INSERT INTO approval_flow_steps (flow_id, step_order, approver_type, user_id)
       VALUES (:id, :step, 'user', :userId)`,
      { id: flow.id, step: order, userId: user }
    );
    order += 1;
  }
}

async function moneyBase() {
  await query(
    `INSERT INTO currencies (code, name, symbol, decimal_digits, is_active)
     VALUES ('UZS', 'Som', 'soʻm', 2, 1), ('USD', 'Dollar', '$', 2, 1)
     ON DUPLICATE KEY UPDATE is_active = 1`
  );
  await query(
    `INSERT INTO countries (code, name, default_currency_code, is_active)
     VALUES ('UZ', 'Uzbekistan', 'UZS', 1)
     ON DUPLICATE KEY UPDATE default_currency_code = 'UZS'`
  );
  for (const [settingKey, settingValue] of [
    ['company_country_code', 'UZ'],
    ['local_currency_code', 'UZS'],
    ['reporting_currency_code', 'USD']
  ]) {
    await query(
      `INSERT INTO system_settings (setting_key, setting_value, value_type, description)
       VALUES (:settingKey, :settingValue, 'string', 'test')
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      { settingKey, settingValue }
    );
  }
}

async function postedBill(actor, partyId, amount) {
  const draft = await pay.createBill(actor, {
    partyId,
    currencyCode: 'UZS',
    documentDate: DAY,
    postingDate: DAY,
    dueDate: '2026-11-15',
    lines: [{ description: 'Mal', amount }]
  });
  return pay.postBill(actor, draft.id);
}

function target(request, step) {
  return {
    approvalRequestId: request.approvalRequestId,
    step: step == null ? request.approvalStep : step,
    contentHash: request.contentHash
  };
}

async function makeRequest(actor, partyId, billId, amount, reason) {
  const request = await pay.createPaymentRequest(actor, {
    partyId,
    currencyCode: 'UZS',
    plannedDate: DAY,
    reason,
    lines: [{ billId, amount }]
  });
  await pay.submitPaymentRequest(actor, request.id);
  return pay.getPaymentRequest(request.id);
}

async function approvalRow(requestId) {
  const rows = await query(
    `SELECT ar.status, ar.current_step, ar.step_count
     FROM finance_payment_requests r
     LEFT JOIN approval_requests ar ON ar.id = r.approval_request_id
     WHERE r.id = :id`,
    { id: requestId }
  );
  return rows[0];
}

async function main() {
  await moneyBase();
  const requestRole = await ensureRole('fnd_req', [
    'module.finance', 'finance.hub.view', 'finance.parties.view', 'finance.parties.manage',
    'finance.bills.view', 'finance.bills.manage', 'finance.payments.request', 'finance.payables.view'
  ]);
  const approveRole = await ensureRole('fnd_ap', [
    'module.finance', 'finance.hub.view', 'finance.payment.approve', 'finance.payables.view'
  ]);
  const payRole = await ensureRole('fnd_pay', [
    'module.finance', 'finance.hub.view', 'finance.payments.record', 'finance.balances.view'
  ]);
  const hrRole = await ensureRole('fnd_hr', ['hr.compensation.approve']);
  const requester = await ensureUser('fnd_req', requestRole);
  const a1 = await ensureUser('fnd_a1', approveRole);
  const a2 = await ensureUser('fnd_a2', approveRole);
  const a3 = await ensureUser('fnd_a3', approveRole);
  const payer = await ensureUser('fnd_pay', payRole);
  const hrReq = await ensureUser('fnd_hr_req', requestRole);
  const hr1 = await ensureUser('fnd_hr_a1', hrRole);
  const hr2 = await ensureUser('fnd_hr_a2', hrRole);

  const tag = crypto.randomBytes(3).toString('hex');
  const party = await pay.createParty(requester, {
    name: `FND Tedarikçi ${tag}`,
    isSupplier: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `FND-${tag}`
  });
  const bill = await postedBill(requester, party.id, '100');
  const bank = await fin.createAccount(requester, { name: 'FND Banka', accountType: 'bank', currencyCode: 'UZS' });
  await fin.postOpening(requester, {
    accountId: bank.id,
    amount: '1000',
    reconciliationNote: 'FND açılış',
    idempotencyKey: key(),
    documentDate: DAY,
    occurredOn: DAY,
    postingDate: DAY
  });

  await setFlow('finance.payment', [a1]);
  const one = await makeRequest(requester, party.id, bill.id, '80', 'Tek adım');
  assert.strictEqual(one.approvalStep, 1);
  assert.strictEqual(one.approvalStepCount, 1);
  assert.strictEqual(one.approvalFinal, true);
  await expectCode(() => pay.approvePaymentRequest(requester, one.id, target(one)), 'NOT_APPROVER');
  await expectCode(() => pay.recordPayment(payer, {
    requestId: one.id,
    accountId: bank.id,
    amount: '80',
    allocations: [{ billId: bill.id, amount: '80' }],
    reason: 'erken',
    idempotencyKey: key(),
    documentDate: DAY,
    occurredOn: DAY,
    postingDate: DAY
  }), 'PAYMENT_NOT_APPROVED');
  const decided = await pay.approvePaymentRequest(a1, one.id, target(one));
  assert.strictEqual(decided.status, 'approved');
  assert.strictEqual(decided.approvedAmount, '80.000000');
  const replay = await pay.approvePaymentRequest(a1, one.id, target(one));
  assert.strictEqual(replay.replay, true);
  assert.strictEqual(replay.status, 'approved');
  const completed = await query(
    `SELECT COUNT(*) AS c FROM approval_requests
     WHERE entity_type = 'finance_payment_request' AND entity_id = :id AND status = 'completed'`,
    { id: one.id }
  );
  assert.strictEqual(Number(completed[0].c), 1);
  await pay.recordPayment(payer, {
    requestId: one.id,
    accountId: bank.id,
    amount: '80',
    allocations: [{ billId: bill.id, amount: '80' }],
    reason: 'tek adım ödeme',
    idempotencyKey: key(),
    documentDate: DAY,
    occurredOn: DAY,
    postingDate: DAY
  });
  pass('tek adım: nihai onay tutarı kesinleşir, tekrar ikinci karar üretmez, sonra ödeme olur');

  const selfBill = await postedBill(requester, party.id, '15');
  const selfReq = await makeRequest(requester, party.id, selfBill.id, '15', 'Kendi talebi');
  const selfApproval = await query(
    'SELECT approval_request_id FROM finance_payment_requests WHERE id = :id',
    { id: selfReq.id }
  );
  await query(
    `INSERT INTO approval_tasks (request_id, step_order, user_id, is_override, status)
     VALUES (:requestId, 1, :userId, 0, 'pending')`,
    { requestId: selfApproval[0].approval_request_id, userId: requester }
  );
  await expectCode(() => pay.approvePaymentRequest(requester, selfReq.id, target(selfReq)), 'SELF_APPROVAL');
  const selfAfter = await pay.getPaymentRequest(selfReq.id);
  assert.strictEqual(selfAfter.status, 'pending_approval');
  await pay.cancelPaymentRequest(requester, selfReq.id, { reason: 'Kendi talebi kapatıldı' });
  pass('kendi talebine görev düşse de kullanıcı onu onaylayamaz');

  await setFlow('finance.payment', [a1, a2]);
  const twoBill = await postedBill(requester, party.id, '70');
  const two = await makeRequest(requester, party.id, twoBill.id, '70', 'İki adım');
  assert.strictEqual(two.approvalFinal, false);
  await expectCode(() => pay.recordPayment(payer, {
    requestId: two.id,
    accountId: bank.id,
    amount: '70',
    allocations: [{ billId: twoBill.id, amount: '70' }],
    reason: 'ara',
    idempotencyKey: key(),
    documentDate: DAY,
    occurredOn: DAY,
    postingDate: DAY
  }), 'PAYMENT_NOT_APPROVED');
  const forwarded = await pay.approvePaymentRequest(a1, two.id, target(two));
  assert.strictEqual(forwarded.forwarded, true);
  assert.strictEqual(forwarded.status, 'pending_approval');
  assert.strictEqual(forwarded.approvedAmount, null);
  assert.strictEqual(forwarded.approvalStep, 2);
  const again = await pay.approvePaymentRequest(a1, two.id, target(two));
  assert.strictEqual(again.replay, true);
  assert.strictEqual(again.approvalStep, 2);
  await expectCode(() => pay.approvePaymentRequest(a1, two.id, target(two, 2)), 'NOT_APPROVER');
  const finalTwo = await pay.approvePaymentRequest(a2, two.id, target(two, 2));
  assert.strictEqual(finalTwo.status, 'approved');
  assert.strictEqual(finalTwo.approvedAmount, '70.000000');
  const finalReplay = await pay.approvePaymentRequest(a2, two.id, target(two, 2));
  assert.strictEqual(finalReplay.replay, true);
  pass('iki adım: ara adım ödenebilir yapmaz, tekrar aynı adımı ilerletmez, son adım tutarı kesinleştirir');

  await setFlow('finance.payment', [a1, a2, a3]);
  const threeBill = await postedBill(requester, party.id, '60');
  const three = await makeRequest(requester, party.id, threeBill.id, '60', 'Üç adım');
  await pay.approvePaymentRequest(a1, three.id, target(three));
  const mid = await pay.getPaymentRequest(three.id);
  assert.strictEqual(mid.approvalStep, 2);
  assert.strictEqual(mid.approvalStepCount, 3);
  await expectCode(() => pay.recordPayment(payer, {
    requestId: three.id,
    accountId: bank.id,
    amount: '60',
    allocations: [{ billId: threeBill.id, amount: '60' }],
    reason: 'ara üç',
    idempotencyKey: key(),
    documentDate: DAY,
    occurredOn: DAY,
    postingDate: DAY
  }), 'PAYMENT_NOT_APPROVED');
  await pay.approvePaymentRequest(a2, three.id, target(three, 2));
  await pay.approvePaymentRequest(a3, three.id, target(three, 3));
  const threeDone = await pay.getPaymentRequest(three.id);
  assert.strictEqual(threeDone.status, 'approved');
  pass('üç adım: yalnız son kullanıcı talebi onaylar');

  await setFlow('finance.payment', [a1, a1]);
  const bindBill = await postedBill(requester, party.id, '25');
  const bind = await makeRequest(requester, party.id, bindBill.id, '25', 'Aynı kullanıcı');
  const firstAct = target(bind);
  await expectCode(() => pay.approvePaymentRequest(a1, bind.id, {}), 'APPROVAL_TARGET_REQUIRED');
  await expectCode(() => pay.approvePaymentRequest(a1, bind.id, {
    approvalRequestId: bind.approvalRequestId,
    contentHash: bind.contentHash
  }), 'APPROVAL_TARGET_REQUIRED');
  const untouched = await pay.getPaymentRequest(bind.id);
  assert.strictEqual(untouched.approvalStep, 1);
  assert.strictEqual(untouched.status, 'pending_approval');
  const moved = await pay.approvePaymentRequest(a1, bind.id, firstAct);
  assert.strictEqual(moved.forwarded, true);
  assert.strictEqual(moved.approvalStep, 2);
  assert.strictEqual(moved.status, 'pending_approval');
  assert.strictEqual(moved.approvedAmount, null);
  const oldStep = await pay.approvePaymentRequest(a1, bind.id, firstAct);
  assert.strictEqual(oldStep.replay, true);
  assert.strictEqual(oldStep.approvalStep, 2);
  assert.strictEqual(oldStep.status, 'pending_approval');
  assert.strictEqual(oldStep.approvedAmount, null);
  const finalAct = target(await pay.getPaymentRequest(bind.id));
  const finished = await pay.approvePaymentRequest(a1, bind.id, finalAct);
  assert.strictEqual(finished.status, 'approved');
  const finishedAgain = await pay.approvePaymentRequest(a1, bind.id, finalAct);
  assert.strictEqual(finishedAgain.replay, true);
  const bindDecisions = await query(
    `SELECT t.action AS task_action, COUNT(*) AS task_count
     FROM finance_payment_requests r
     INNER JOIN approval_tasks t ON t.request_id = r.approval_request_id
     WHERE r.id = :paymentId AND t.action IS NOT NULL
     GROUP BY t.action`,
    { paymentId: bind.id }
  );
  const bindActions = Object.fromEntries(bindDecisions.map((row) => [row.task_action, Number(row.task_count)]));
  assert.strictEqual(bindActions.forward, 1);
  assert.strictEqual(bindActions.decide, 1);
  await pay.updatePaymentRequest(requester, bind.id, {
    plannedDate: DAY,
    reason: 'Yeniden gönderildi',
    lines: [{ billId: bindBill.id, amount: '24' }]
  });
  await pay.submitPaymentRequest(requester, bind.id);
  const renewed = await pay.getPaymentRequest(bind.id);
  assert.strictEqual(renewed.status, 'pending_approval');
  assert.notStrictEqual(renewed.approvalRequestId, finalAct.approvalRequestId);
  assert.notStrictEqual(renewed.contentHash, finalAct.contentHash);
  const stale = await pay.approvePaymentRequest(a1, bind.id, finalAct);
  assert.strictEqual(stale.replay, true);
  assert.strictEqual(stale.status, 'pending_approval');
  assert.strictEqual(stale.approvalStep, 1);
  assert.strictEqual(stale.approvalRequestId, renewed.approvalRequestId);
  await expectCode(() => pay.recordPayment(payer, {
    requestId: bind.id,
    accountId: bank.id,
    amount: '24',
    allocations: [{ billId: bindBill.id, amount: '24' }],
    reason: 'eski onay',
    idempotencyKey: key(),
    documentDate: DAY,
    occurredOn: DAY,
    postingDate: DAY
  }), 'PAYMENT_NOT_APPROVED');
  const renewedTasks = await query(
    `SELECT COUNT(*) AS c
     FROM finance_payment_requests r
     INNER JOIN approval_tasks t ON t.request_id = r.approval_request_id AND t.action IS NOT NULL
     WHERE r.id = :paymentId`,
    { paymentId: bind.id }
  );
  assert.strictEqual(Number(renewedTasks[0].c), 0);

  const concBill = await postedBill(requester, party.id, '22');
  const conc = await makeRequest(requester, party.id, concBill.id, '22', 'Eşzamanlı aynı istek');
  const concAct = target(conc);
  const concResults = await Promise.all([
    pay.approvePaymentRequest(a1, conc.id, concAct),
    pay.approvePaymentRequest(a1, conc.id, concAct)
  ]);
  const concAfter = await pay.getPaymentRequest(conc.id);
  assert.strictEqual(concAfter.approvalStep, 2);
  assert.strictEqual(concAfter.status, 'pending_approval');
  assert.strictEqual(concAfter.approvedAmount, null);
  assert.strictEqual(concResults.filter((row) => row.forwarded).length, 1);
  assert.strictEqual(concResults.filter((row) => row.replay).length, 1);
  const concTasks = await query(
    `SELECT t.step_order, t.action
     FROM finance_payment_requests r
     INNER JOIN approval_tasks t ON t.request_id = r.approval_request_id
     WHERE r.id = :paymentId AND t.user_id = :userId AND t.action IS NOT NULL`,
    { paymentId: conc.id, userId: a1 }
  );
  assert.strictEqual(concTasks.length, 1);
  assert.strictEqual(Number(concTasks[0].step_order), 1);
  assert.strictEqual(concTasks[0].action, 'forward');
  pass('aynı kullanıcının tek isteği iki adımı ilerletmez; eski istek yeni sürümü onaylamaz');

  await pay.cancelPaymentRequest(requester, bind.id, { reason: 'Bağ testi kapatıldı' });
  await pay.cancelPaymentRequest(requester, conc.id, { reason: 'Eşzamanlı test kapatıldı' });
  await setFlow('finance.payment', [a1]);
  const faultBill = await postedBill(requester, party.id, '40');
  const fault = await makeRequest(requester, party.id, faultBill.id, '40', 'Hata');
  const notesBefore = await query(
    'SELECT COUNT(*) AS c FROM notifications WHERE entity_type = \'approval_request\''
  );
  process.env.FINANCE_TEST_FAULT = 'approve-after-decision';
  await expectCode(() => pay.approvePaymentRequest(a1, fault.id, target(fault)), 'TEST_FAULT');
  delete process.env.FINANCE_TEST_FAULT;
  const faultRow = await pay.getPaymentRequest(fault.id);
  const faultApproval = await approvalRow(fault.id);
  assert.strictEqual(faultRow.status, 'pending_approval');
  assert.strictEqual(faultRow.approvedAmount, null);
  assert.strictEqual(faultApproval.status, 'pending');
  assert.strictEqual(Number(faultApproval.current_step), 1);
  const notesAfter = await query(
    'SELECT COUNT(*) AS c FROM notifications WHERE entity_type = \'approval_request\''
  );
  assert.strictEqual(Number(notesAfter[0].c), Number(notesBefore[0].c));
  pass('onay kaydı ile finans güncellemesi arasındaki hata ikisini de geri alır');

  process.env.FINANCE_TEST_FAULT = 'revise-after-cancel';
  await expectCode(() => pay.updatePaymentRequest(requester, fault.id, {
    plannedDate: DAY,
    reason: 'Revizyon hatası',
    lines: [{ billId: faultBill.id, amount: '30' }]
  }), 'TEST_FAULT');
  delete process.env.FINANCE_TEST_FAULT;
  const revised = await pay.getPaymentRequest(fault.id);
  const revisedApproval = await approvalRow(fault.id);
  assert.strictEqual(revised.status, 'pending_approval');
  assert.strictEqual(revisedApproval.status, 'pending');
  pass('revizyon hatası onay kaydını iptal bırakmaz');

  const raceBill = await postedBill(requester, party.id, '55');
  const race = await makeRequest(requester, party.id, raceBill.id, '55', 'Yarış');
  const raceResults = await Promise.allSettled([
    pay.approvePaymentRequest(a1, race.id, target(race)),
    pay.updatePaymentRequest(requester, race.id, {
      plannedDate: DAY,
      reason: 'Eşzamanlı revizyon',
      lines: [{ billId: raceBill.id, amount: '50' }]
    })
  ]);
  const raceRow = await pay.getPaymentRequest(race.id);
  const raceStored = (await query(
    'SELECT status, approval_request_id, approved_hash, content_hash FROM finance_payment_requests WHERE id = :id',
    { id: race.id }
  ))[0];
  const raceApproval = raceStored.approval_request_id
    ? (await query('SELECT status FROM approval_requests WHERE id = :id', { id: raceStored.approval_request_id }))[0]
    : (await query(
      `SELECT status FROM approval_requests WHERE entity_type = 'finance_payment_request' AND entity_id = :id ORDER BY id DESC LIMIT 1`,
      { id: race.id }
    ))[0];
  const split = raceStored.status === 'pending_approval' && raceApproval && raceApproval.status !== 'pending';
  assert.strictEqual(split, false, JSON.stringify({ finance: raceStored.status, approval: raceApproval && raceApproval.status, results: raceResults.map((row) => row.status) }));
  if (raceStored.status === 'approved') {
    assert.strictEqual(raceApproval.status, 'completed');
    assert.strictEqual(raceStored.approved_hash, raceStored.content_hash);
  }
  if (raceStored.status === 'draft') {
    assert.strictEqual(raceStored.approval_request_id, null);
    assert.strictEqual(raceStored.approved_hash, null);
    assert.strictEqual(raceRow.approvedAmount, null);
  }
  pass('eşzamanlı onay ve revizyonda onay kaydı ile finans durumu ayrışmaz');

  await setFlow('hr.compensation', [hr1, hr2]);
  const employee = await query(
    `INSERT INTO hr_employees (full_name, hire_date, employment_status) VALUES ('FND Personel', '2026-01-01', 'active')`
  );
  const proposal = await query(
    `INSERT INTO hr_comp_proposals (status, created_by) VALUES ('draft', :userId)`,
    { userId: hrReq }
  );
  await query(
    `INSERT INTO hr_comp_proposal_lines
      (proposal_id, employee_id, wage_plan, currency_code, current_total, increase_percent, increase_amount, new_total)
     VALUES (:proposalId, :employeeId, 'official-local', 'UZS', 100, 10, 10, 110)`,
    { proposalId: proposal.insertId, employeeId: employee.insertId }
  );
  await hr.submitProposal(proposal.insertId, hrReq);
  const earlyLine = (await query('SELECT id FROM hr_comp_proposal_lines WHERE proposal_id = :id', { id: proposal.insertId }))[0].id;
  await expectCode(() => hr.decideProposal(proposal.insertId, {
    decisions: [{ lineId: earlyLine, decision: 'reject', note: 'olmaz' }]
  }, hr1), 'COMP_NOT_FINAL');
  const still = await query('SELECT status FROM hr_comp_proposals WHERE id = :id', { id: proposal.insertId });
  assert.strictEqual(still[0].status, 'submitted');
  const forwardedHr = await hr.forwardProposal(proposal.insertId, hr1);
  assert.strictEqual(forwardedHr.currentStep, 2);
  await hr.returnProposal(proposal.insertId, 'Geri', hr2);
  const returned = await query('SELECT status FROM hr_comp_proposals WHERE id = :id', { id: proposal.insertId });
  const returnedApproval = await query(
    `SELECT status FROM approval_requests WHERE entity_type = 'hr_comp_proposal' AND entity_id = :id ORDER BY id DESC LIMIT 1`,
    { id: proposal.insertId }
  );
  assert.strictEqual(returned[0].status, 'draft');
  assert.strictEqual(returnedApproval[0].status, 'returned');
  await hr.submitProposal(proposal.insertId, hrReq);
  await hr.forwardProposal(proposal.insertId, hr1);
  const lineId = (await query('SELECT id FROM hr_comp_proposal_lines WHERE proposal_id = :id', { id: proposal.insertId }))[0].id;
  const decision = await hr.decideProposal(proposal.insertId, {
    decisions: [{ lineId, decision: 'reject', note: 'uymaz' }]
  }, hr2);
  assert.strictEqual(decision.closed, true);
  const closedApproval = await query(
    `SELECT status FROM approval_requests WHERE entity_type = 'hr_comp_proposal' AND entity_id = :id AND status = 'completed'`,
    { id: proposal.insertId }
  );
  assert.strictEqual(closedApproval.length, 1);
  pass('İK ara adımı karar vermez; iletme, geri gönderme ve nihai ret aynı kayıtta kalır');

  await query(
    `INSERT INTO stock_warehouses (warehouse_code, name) VALUES ('FND-WH', 'FND Depo')
     ON DUPLICATE KEY UPDATE name = VALUES(name)`
  );
  const warehouse = Number((await query("SELECT id FROM stock_warehouses WHERE warehouse_code = 'FND-WH'"))[0].id);
  await query(
    `INSERT INTO stock_products (product_code, warehouse_id, display_name, material_name, unit_code)
     VALUES ('FND-P', :warehouse, 'FND Ürün', 'FND Ürün', 'ADET')`,
    { warehouse }
  );
  const product = Number((await query("SELECT id FROM stock_products WHERE product_code = 'FND-P'"))[0].id);
  await query(
    `INSERT INTO projects
      (project_code, project_prefix, project_auto_number, project_month, project_year_short, project_short_code, project_name, status)
     VALUES ('PRJ-FND-COST', 'PRJ', '0002', '10', '26', 'FNDC', 'FND Maliyet', 'active')`
  );
  const costProject = Number((await query("SELECT id FROM projects WHERE project_code = 'PRJ-FND-COST'"))[0].id);

  async function inbound(qty, local, reporting) {
    return tx((conn) => recordInbound(conn, {
      userId: requester,
      productId: product,
      warehouseId: warehouse,
      quantity: qty,
      unitCode: 'ADET',
      movementType: 'RECEIPT_IN',
      projectId: costProject,
      unitCostLocal: local,
      unitCostBase: reporting
    }));
  }
  async function issue(qty) {
    return tx((conn) => recordOutbound(conn, {
      userId: requester,
      productId: product,
      warehouseId: warehouse,
      quantity: qty,
      unitCode: 'ADET',
      movementType: 'PROJECT_ISSUE_OUT',
      projectId: costProject,
      consumerProjectId: costProject
    }));
  }
  async function movement(id) {
    return (await query('SELECT * FROM stock_movements WHERE id = :id', { id }))[0];
  }

  await inbound(2, 100, 10);
  const priced = await movement((await issue(2)).movementId);
  assert.strictEqual(Number(priced.cost_local), 200);
  assert.strictEqual(Number(priced.cost_reporting), 20);
  assert.strictEqual(Number(priced.cost_complete_local), 1);
  assert.strictEqual(Number(priced.cost_complete_reporting), 1);
  assert.strictEqual(Number(priced.uncosted_qty_local), 0);
  pass('tam fiyatlı çıkış her iki para biriminde tamdır');

  await inbound(2, null, null);
  const bare = await movement((await issue(2)).movementId);
  assert.strictEqual(bare.cost_local, null);
  assert.strictEqual(bare.cost_reporting, null);
  assert.strictEqual(bare.cost_local_known, null);
  assert.strictEqual(bare.cost_reporting_known, null);
  assert.strictEqual(Number(bare.cost_complete_reporting), 0);
  assert.strictEqual(Number(bare.uncosted_qty_reporting), 2);
  pass('tam fiyatsız çıkış bilinmeyen maliyeti sıfır yazmaz');

  await inbound(2, 100, 10);
  await inbound(4, null, null);
  const mixed = await movement((await issue(6)).movementId);
  assert.strictEqual(mixed.cost_local, null);
  assert.strictEqual(mixed.cost_reporting, null);
  assert.strictEqual(Number(mixed.cost_local_known), 200);
  assert.strictEqual(Number(mixed.cost_reporting_known), 20);
  assert.strictEqual(Number(mixed.uncosted_qty_local), 4);
  assert.strictEqual(Number(mixed.cost_complete_local), 0);
  assert.strictEqual(Number(mixed.cost_complete_reporting), 0);
  pass('karışık çıkış bilinen tutarı saklar ve tam saymaz');

  await inbound(2, 100, null);
  const localOnly = await movement((await issue(2)).movementId);
  assert.strictEqual(Number(localOnly.cost_local), 200);
  assert.strictEqual(localOnly.cost_reporting, null);
  assert.strictEqual(localOnly.cost_reporting_known, null);
  assert.strictEqual(Number(localOnly.cost_complete_local), 1);
  assert.strictEqual(Number(localOnly.cost_complete_reporting), 0);
  pass('yalnız yerel maliyet rapor maliyetini sıfır yapmaz');

  await inbound(2, null, 10);
  const reportOnly = await movement((await issue(2)).movementId);
  assert.strictEqual(reportOnly.cost_local, null);
  assert.strictEqual(Number(reportOnly.cost_reporting), 20);
  assert.strictEqual(reportOnly.cost_local_known, null);
  assert.strictEqual(Number(reportOnly.cost_complete_reporting), 1);
  assert.strictEqual(Number(reportOnly.cost_complete_local), 0);
  pass('yalnız rapor maliyeti yerel eksik diye kaybolmaz');

  await inbound(1, 0, 0);
  const zero = await movement((await issue(1)).movementId);
  assert.strictEqual(Number(zero.cost_local), 0);
  assert.strictEqual(Number(zero.cost_reporting), 0);
  assert.strictEqual(Number(zero.cost_complete_reporting), 1);
  pass('gerçek sıfır maliyet bilinmeyen maliyetten ayrıdır');

  const summary = await financeSummary({
    status: 'active',
    search: 'FND Maliyet',
    flags: {
      canViewContracts: true,
      canViewPayments: true,
      canViewSupply: true,
      canViewPurchaseCost: true,
      canViewStockCost: true,
      canViewLabor: true
    }
  });
  const costItem = summary.projects.find((item) => item.projectCode === 'PRJ-FND-COST');
  assert.ok(costItem.consumptionUncosted > 0);
  assert.strictEqual(costItem.expenseReporting, null);
  assert.strictEqual(costItem.profitReporting, null);
  assert.ok(costItem.consumptionKnownReporting > 0);
  pass('eksik maliyet gideri ve kârı kesinleşmiş göstermez');

  await query(
    `INSERT INTO stock_products (product_code, warehouse_id, display_name, material_name, unit_code)
     VALUES ('FND-LATE', :warehouse, 'FND Geç', 'FND Geç', 'ADET')`,
    { warehouse }
  );
  const lateProduct = Number((await query("SELECT id FROM stock_products WHERE product_code = 'FND-LATE'"))[0].id);
  const lateIn = await tx((conn) => recordInbound(conn, {
    userId: requester,
    productId: lateProduct,
    warehouseId: warehouse,
    quantity: 2,
    unitCode: 'ADET',
    movementType: 'RECEIPT_IN',
    projectId: costProject
  }));
  const lateOut = await tx((conn) => recordOutbound(conn, {
    userId: requester,
    productId: lateProduct,
    warehouseId: warehouse,
    quantity: 2,
    unitCode: 'ADET',
    movementType: 'PROJECT_ISSUE_OUT',
    projectId: costProject,
    consumerProjectId: costProject
  }));
  const requestNo = `PR-FND-${tag}`;
  const purchase = await query(
    `INSERT INTO purchase_requests (request_no, status, project_id, requested_by)
     VALUES (:requestNo, 'approved', :project, :userId)`,
    { requestNo, project: costProject, userId: requester }
  );
  const requestLine = await query(
    `INSERT INTO purchase_request_lines
      (request_id, line_no, project_id, warehouse_id, product_id, unit_code, requested_qty, approved_qty)
     VALUES (:requestId, 1, :project, :warehouse, :product, 'ADET', 2, 2)`,
    { requestId: purchase.insertId, project: costProject, warehouse, product: lateProduct }
  );
  const order = await query(
    `INSERT INTO purchase_orders (order_no, request_id, status, receipt_status)
     VALUES (:orderNo, :requestId, 'in_processing', 'received')`,
    { orderNo: `PO-FND-${tag}`, requestId: purchase.insertId }
  );
  const orderLine = await query(
    `INSERT INTO purchase_order_lines
      (order_id, request_line_id, line_no, product_id, warehouse_id, unit_code, quantity, received_qty,
       transaction_currency, unit_price_transaction, fx_rate_to_local, fx_rate_to_reporting)
     VALUES (:orderId, :lineId, 1, :product, :warehouse, 'ADET', 2, 2, 'UZS', 50, 1, 0.1)`,
    { orderId: order.insertId, lineId: requestLine.insertId, product: lateProduct, warehouse }
  );
  const receipt = await query(
    `INSERT INTO goods_receipts (receipt_no, purchase_order_id, status, received_by)
     VALUES (:receiptNo, :orderId, 'posted', :userId)`,
    { receiptNo: `GR-FND-${tag}`, orderId: order.insertId, userId: requester }
  );
  await query(
    `INSERT INTO goods_receipt_items (goods_receipt_id, purchase_order_line_id, received_qty, stock_movement_id)
     VALUES (:receiptId, :lineId, 2, :movementId)`,
    { receiptId: receipt.insertId, lineId: orderLine.insertId, movementId: lateIn.movementId }
  );
  await syncPurchaseCostsToStock(order.insertId);
  const firstPriced = await movement(lateOut.movementId);
  assert.strictEqual(firstPriced.cost_local, null);
  assert.strictEqual(Number(firstPriced.cost_stale), 1);
  assert.strictEqual(firstPriced.cost_review, 'first_price');
  await query(
    'UPDATE purchase_order_lines SET unit_price_transaction = 80 WHERE id = :id',
    { id: orderLine.insertId }
  );
  await syncPurchaseCostsToStock(order.insertId);
  const changed = await movement(lateOut.movementId);
  assert.strictEqual(changed.cost_local, null);
  assert.strictEqual(changed.cost_reporting, null);
  assert.strictEqual(Number(changed.cost_stale), 1);
  assert.strictEqual(changed.cost_review, 'price_changed');
  pass('sonraki ilk fiyat ve fiyat değişikliği eski çıkış tutarını yazmaz, çıkışı güncel değil bırakır');

  await query(
    `INSERT INTO projects
      (project_code, project_prefix, project_auto_number, project_month, project_year_short, project_short_code, project_name, status)
     VALUES
      ('PRJ-FND-A', 'PRJ', '0003', '10', '26', 'FNDA', 'FND A', 'active'),
      ('PRJ-FND-B', 'PRJ', '0004', '10', '26', 'FNDB', 'FND B', 'active')`
  );
  const projectA = Number((await query("SELECT id FROM projects WHERE project_code = 'PRJ-FND-A'"))[0].id);
  const projectB = Number((await query("SELECT id FROM projects WHERE project_code = 'PRJ-FND-B'"))[0].id);
  await query(
    `INSERT INTO stock_products (product_code, warehouse_id, display_name, material_name, unit_code)
     VALUES ('FND-LINE', :warehouse, 'FND Satır', 'FND Satır', 'ADET')`,
    { warehouse }
  );
  const lineProduct = Number((await query("SELECT id FROM stock_products WHERE product_code = 'FND-LINE'"))[0].id);
  const created = await requests.createRequest(requester, {
    projectId: projectA,
    title: 'Satır projesi',
    lines: [
      { projectId: projectA, warehouseId: warehouse, productId: lineProduct, unitCode: 'ADET', requestedQty: 4 },
      { projectId: projectB, warehouseId: warehouse, productId: lineProduct, unitCode: 'ADET', requestedQty: 6 }
    ]
  });
  await requests.submitRequest(requester, created.id);
  const approved = await requests.approveRequest(requester, created.id);
  const orderId = approved.order.id;
  const orderLines = await query(
    'SELECT id, request_line_id FROM purchase_order_lines WHERE order_id = :id ORDER BY line_no',
    { id: orderId }
  );
  await orders.startOrderProcessing(requester, orderId);
  await acceptPurchaseReceipt(requester, orderId, {
    lines: [
      { lineId: orderLines[0].id, receivedQty: 2 },
      { lineId: orderLines[1].id, receivedQty: 3 }
    ]
  });
  await acceptPurchaseReceipt(requester, orderId, {
    lines: [
      { lineId: orderLines[0].id, receivedQty: 2 },
      { lineId: orderLines[1].id, receivedQty: 3 }
    ]
  });
  const receiptMoves = await query(
    `SELECT sm.project_id, prl.project_id AS line_project_id, pol.line_no
     FROM stock_movements sm
     INNER JOIN goods_receipt_items gri ON gri.stock_movement_id = sm.id
     INNER JOIN purchase_order_lines pol ON pol.id = gri.purchase_order_line_id
     INNER JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     WHERE pol.order_id = :id
     ORDER BY pol.line_no, sm.id`,
    { id: orderId }
  );
  assert.strictEqual(receiptMoves.length, 4);
  for (const row of receiptMoves) {
    assert.strictEqual(Number(row.project_id), Number(row.line_project_id));
  }
  assert.strictEqual(receiptMoves.filter((row) => Number(row.line_no) === 1).length, 2);
  assert.strictEqual(receiptMoves.filter((row) => Number(row.line_no) === 2).length, 2);
  const stockA = await getProjectPurchasedQty(requester, { projectId: projectA, productId: lineProduct, warehouseId: warehouse });
  const stockB = await getProjectPurchasedQty(requester, { projectId: projectB, productId: lineProduct, warehouseId: warehouse });
  assert.strictEqual(stockA.purchased, 4);
  assert.strictEqual(stockB.purchased, 6);
  const purchaseSummary = await query(
    `SELECT prl.project_id, SUM(pol.received_qty) AS qty
     FROM purchase_order_lines pol
     INNER JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     WHERE pol.order_id = :id
     GROUP BY prl.project_id`,
    { id: orderId }
  );
  const byProject = new Map(purchaseSummary.map((row) => [Number(row.project_id), Number(row.qty)]));
  assert.strictEqual(byProject.get(projectA), stockA.purchased);
  assert.strictEqual(byProject.get(projectB), stockB.purchased);
  pass('kısmi ve tam kabul satır projesini satın alma özeti ve stok dağılımında korur');

  const brokenRequest = await query(
    `INSERT INTO purchase_requests (request_no, status, project_id, requested_by)
     VALUES (:requestNo, 'approved', :project, :userId)`,
    { requestNo: `PR-BROKEN-${tag}`, project: projectA, userId: requester }
  );
  const brokenOrder = await query(
    `INSERT INTO purchase_orders (order_no, request_id, status, receipt_status)
     VALUES (:orderNo, :requestId, 'in_processing', 'waiting_receipt')`,
    { orderNo: `PO-BROKEN-${tag}`, requestId: brokenRequest.insertId }
  );
  const brokenLine = await query(
    `INSERT INTO purchase_order_lines
      (order_id, line_no, product_id, warehouse_id, unit_code, quantity)
     VALUES (:orderId, 1, :product, :warehouse, 'ADET', 1)`,
    { orderId: brokenOrder.insertId, product: lineProduct, warehouse }
  );
  const beforeMoves = Number((await query('SELECT COUNT(*) AS c FROM stock_movements'))[0].c);
  await expectCode(() => acceptPurchaseReceipt(requester, brokenOrder.insertId, {
    lines: [{ lineId: brokenLine.insertId, receivedQty: 1 }]
  }), 'PROJECT_LINE_MISSING');
  const afterMoves = Number((await query('SELECT COUNT(*) AS c FROM stock_movements'))[0].c);
  assert.strictEqual(afterMoves, beforeMoves);
  pass('bozuk satır ilişkisi üst projeye düşmez');

  const mismatch = await query(`
    SELECT sm.id
    FROM stock_movements sm
    INNER JOIN goods_receipt_items gri ON gri.stock_movement_id = sm.id
    INNER JOIN purchase_order_lines pol ON pol.id = gri.purchase_order_line_id
    INNER JOIN purchase_orders po ON po.id = pol.order_id
    INNER JOIN purchase_requests r ON r.id = po.request_id
    LEFT JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
    WHERE sm.movement_type = 'RECEIPT_IN'
      AND (prl.id IS NULL OR prl.project_id IS NULL OR prl.project_id <> sm.project_id)
  `);
  assert.strictEqual(mismatch.length, 0);
  pass('tespit sorgusu bu kurulumda yanlış eşleşme görmez');

  console.log(`FINDINGS_OK ${results.length}`);
  await getPool().end();
}

main().catch(async (err) => {
  console.error(err);
  try { await getPool().end(); } catch { /* ignore */ }
  process.exit(1);
});
