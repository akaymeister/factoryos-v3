'use strict';

/**
 * Ortak firma kayıtları. Uygulama veritabanında çalışmaz.
 * Yalnız factoryos_v3_test_* ve izole MySQL.
 */

require('dotenv').config();

const host = process.env.DB_HOST || '';
const appDb = process.env.DB_NAME || '';
const testDb = process.env.FINANCE_TEST_DB || '';

function refuse(message) {
  console.error(message);
  process.exit(1);
}

if (!['localhost', '127.0.0.1'].includes(host)) refuse('Firma testi durdu: DB_HOST localhost değil.');
if (!testDb || testDb === appDb || testDb === 'factoryos_v3' || !/^factoryos_v3_test_[a-z0-9_]+$/.test(testDb)) {
  refuse('Firma testi durdu: FINANCE_TEST_DB geçersiz.');
}
if (String(process.env.DB_PORT || '3306') === '3306' || (process.env.DB_USER || '') === 'factoryos') {
  refuse('Firma testi durdu: bağlantı uygulama MySQL örneğidir.');
}

process.env.DB_NAME = testDb;

const crypto = require('crypto');
const assert = require('assert');
const bcrypt = require('bcrypt');
const { spawn } = require('child_process');
const { query } = require('../backend/config/db');
const companies = require('../backend/services/companyService');
const pay = require('../backend/services/financePayablesService');
const projects = require('../backend/services/projectService');
const purchasing = require('../backend/services/purchasingSupplierService');

const results = [];

function pass(name) {
  results.push(name);
  console.log(`PASS ${name}`);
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

async function userId(username) {
  const rows = await query('SELECT id FROM users WHERE username = :username', { username });
  return Number(rows[0].id);
}

async function moneyCounts() {
  const tables = [
    'finance_documents',
    'finance_movements',
    'finance_supplier_bills',
    'finance_payment_requests',
    'finance_ap_events'
  ];
  const out = {};
  for (const table of tables) {
    const rows = await query(`SELECT COUNT(*) AS c FROM \`${table}\``);
    out[table] = Number(rows[0].c);
  }
  return out;
}

function sameCounts(left, right) {
  for (const key of Object.keys(left)) assert.strictEqual(right[key], left[key], key);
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

async function receiptFor(admin, supplierId, tag) {
  await query(
    `INSERT INTO stock_units (unit_code, unit_name) VALUES ('ad', 'adet')
     ON DUPLICATE KEY UPDATE unit_name = VALUES(unit_name)`
  );
  const code = `PRJ-CO-${tag}`;
  await query(
    `INSERT INTO projects
      (project_code, project_prefix, project_auto_number, project_month, project_year_short, project_short_code, project_name, customer_name, status)
     VALUES (:code, 'PRJ', '0099', '10', '26', :short, 'Firma test', 'Eski metin', 'active')`,
    { code, short: tag.slice(0, 8).toUpperCase() }
  );
  const project = (await query('SELECT id FROM projects WHERE project_code = :code', { code }))[0].id;
  await query(
    `INSERT INTO stock_warehouses (warehouse_code, name) VALUES (:code, 'Firma test')
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
    { code: `WH-${tag}` }
  );
  const warehouse = (await query('SELECT id FROM stock_warehouses WHERE warehouse_code = :code', { code: `WH-${tag}` }))[0].id;
  await query(
    `INSERT INTO stock_products (product_code, warehouse_id, display_name, material_name, unit_code)
     VALUES (:code, :warehouse, 'Firma', 'Firma', 'ad')`,
    { code: `P-${tag}`, warehouse }
  );
  const product = (await query('SELECT id FROM stock_products WHERE product_code = :code', { code: `P-${tag}` }))[0].id;
  const request = await query(
    `INSERT INTO purchase_requests (request_no, status, project_id, requested_by)
     VALUES (:requestNo, 'approved', :project, :admin)`,
    { requestNo: `PR-${tag}`, project, admin }
  );
  await query(
    `INSERT INTO purchase_request_lines
      (request_id, line_no, project_id, warehouse_id, product_id, unit_code, requested_qty)
     VALUES (:requestId, 1, :project, :warehouse, :product, 'ad', 4)`,
    { requestId: request.insertId, project, warehouse, product }
  );
  const line = (await query('SELECT id FROM purchase_request_lines WHERE request_id = :id', { id: request.insertId }))[0];
  const order = await query(
    `INSERT INTO purchase_orders (order_no, request_id, status, supplier_id, receipt_status)
     VALUES (:orderNo, :requestId, 'po_issued', :supplierId, 'partial_received')`,
    { orderNo: `PO-${tag}`, requestId: request.insertId, supplierId }
  );
  await query(
    `INSERT INTO purchase_order_lines
      (order_id, request_line_id, line_no, product_id, warehouse_id, unit_code, quantity)
     VALUES (:orderId, :lineId, 1, :product, :warehouse, 'ad', 4)`,
    { orderId: order.insertId, lineId: line.id, product, warehouse }
  );
  const orderLine = (await query('SELECT id FROM purchase_order_lines WHERE order_id = :id', { id: order.insertId }))[0];
  const receipt = await query(
    `INSERT INTO goods_receipts (receipt_no, purchase_order_id, status, received_by)
     VALUES (:receiptNo, :orderId, 'posted', :admin)`,
    { receiptNo: `GR-${tag}`, orderId: order.insertId, admin }
  );
  const item = await query(
    `INSERT INTO goods_receipt_items (goods_receipt_id, purchase_order_line_id, received_qty)
     VALUES (:receiptId, :lineId, 4)`,
    { receiptId: receipt.insertId, lineId: orderLine.id }
  );
  return { projectId: Number(project), orderId: Number(order.insertId), itemId: Number(item.insertId) };
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['backend/server.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DB_NAME: testDb,
        FINANCE_TEST_DB: testDb,
        PORT: '3096',
        REMOTE_ACCESS_ENABLED: 'false'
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

async function run() {
  const admin = await userId('admin');
  const tag = crypto.randomBytes(3).toString('hex');
  const before = await moneyCounts();

  const fromPurchase = await purchasing.createSupplier(admin, { supplierName: `Satın alma ${tag}`, contactName: 'Ayşe' });
  const financeView = await pay.getParty(fromPurchase.companyId);
  assert.strictEqual(financeView.id, fromPurchase.companyId);
  assert.strictEqual(financeView.code, fromPurchase.supplierCode);
  assert.strictEqual(financeView.isSupplier, true);
  pass('satın almadan tedarikçi oluşturunca finansta aynı kimlik ve kod');

  const fromFinance = await pay.createParty(admin, { name: `Finans tedarikçi ${tag}`, isSupplier: true, contactName: 'Kemal' });
  const purchaseList = await purchasing.listSuppliers();
  const picked = purchaseList.suppliers.find((row) => row.companyId === fromFinance.id);
  assert.ok(picked);
  assert.strictEqual(picked.supplierCode, fromFinance.code);
  assert.strictEqual(picked.supplierName, fromFinance.name);
  pass('finanstan tedarikçi oluşturunca satın almada aynı firma seçilir');

  const fromProject = await companies.createCompany(admin, { name: `Proje müşteri ${tag}`, isCustomer: true });
  const visible = await pay.getParty(fromProject.id);
  assert.strictEqual(visible.code, fromProject.code);
  assert.strictEqual(visible.isCustomer, true);
  pass('projeden müşteri oluşturunca finansta aynı müşteri görünür');

  const fromFinanceCustomer = await pay.createParty(admin, { name: `Finans müşteri ${tag}`, isCustomer: true });
  const selectable = await companies.listCompanies({ role: 'customer', active: '1', q: fromFinanceCustomer.code });
  assert.ok(selectable.some((row) => row.id === fromFinanceCustomer.id && row.isCustomer));
  pass('finanstan müşteri oluşturunca projede seçilir');

  const both = await companies.updateCompany(admin, fromPurchase.companyId, { isCustomer: true });
  assert.strictEqual(both.id, fromPurchase.companyId);
  assert.strictEqual(both.isCustomer && both.isSupplier, true);
  const partyRows = await query('SELECT COUNT(*) AS c FROM finance_parties WHERE id = :id', { id: both.id });
  assert.strictEqual(Number(partyRows[0].c), 1);
  pass('tedarikçiye müşteri rolü eklenince tek firma kalır');

  const namedA = await companies.createCompany(admin, {
    name: `Aynı ad ${tag}`,
    isCustomer: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `A-${tag}`
  });
  const namedB = await companies.createCompany(admin, {
    name: `Aynı ad ${tag}`,
    isSupplier: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `B-${tag}`
  });
  assert.notStrictEqual(namedA.id, namedB.id);
  pass('aynı isim ve farklı kimlik yanlış birleşmez');

  const identity = `C-${tag}`;
  const raced = await Promise.allSettled([
    companies.createCompany(admin, { name: `Yarış 1 ${tag}`, isSupplier: true, countryCode: 'UZ', taxIdType: 'tax_number', taxId: identity }),
    companies.createCompany(admin, { name: `Yarış 2 ${tag}`, isSupplier: true, countryCode: 'UZ', taxIdType: 'tax_number', taxId: ` ${identity.toLowerCase()} ` })
  ]);
  const okRace = raced.filter((row) => row.status === 'fulfilled');
  const deniedRace = raced.filter((row) => row.status === 'rejected');
  assert.strictEqual(okRace.length, 1);
  assert.strictEqual(deniedRace.length, 1);
  assert.strictEqual(deniedRace[0].reason.code, 'PARTY_IDENTITY_EXISTS');
  const dupRows = await query(
    `SELECT COUNT(*) AS c FROM finance_parties
     WHERE country_code = 'UZ' AND tax_id_type = 'tax_number' AND tax_id_normalized = :id`,
    { id: identity }
  );
  assert.strictEqual(Number(dupRows[0].c), 1);
  pass('aynı kimlikle eş zamanlı kayıt mükerrer firma açmaz');

  const nameless = await companies.createCompany(admin, { name: `Kimliksiz ${tag}`, isCustomer: true });
  assert.strictEqual(nameless.taxId, null);
  pass('kimliksiz firma oluşturulur');

  const legacy = await query(
    `INSERT INTO purchase_suppliers (supplier_code, supplier_name, contact_name)
     VALUES (:code, :name, 'Eski kişi')`,
    { code: `LEG-${tag}`, name: `Eski tedarikçi ${tag}` }
  );
  const legacyId = Number(legacy.insertId);
  const chain = await receiptFor(admin, legacyId, tag);
  const orderBefore = (await query('SELECT supplier_id FROM purchase_orders WHERE id = :id', { id: chain.orderId }))[0];
  const preview = await companies.previewMatches();
  assert.ok(preview.unlinkedSuppliers.some((row) => row.purchaseSupplierId === legacyId));
  assert.ok(preview.nameSuggestions.every((row) => row.suggestionOnly === true));
  assert.ok(!preview.identityCandidates.some((row) => row.purchaseSupplierId === legacyId));
  const linked = await companies.linkLegacySupplier(admin, {
    partyId: fromFinance.id,
    purchaseSupplierId: legacyId,
    reason: 'Sözleşmedeki eski tedarikçi kaydı'
  });
  assert.strictEqual(linked.supplierCode, `LEG-${tag}`);
  const orderAfter = (await query('SELECT supplier_id FROM purchase_orders WHERE id = :id', { id: chain.orderId }))[0];
  assert.strictEqual(Number(orderAfter.supplier_id), Number(orderBefore.supplier_id));
  sameCounts(before, await moneyCounts());
  const bill = await pay.createBill(admin, {
    partyId: fromFinance.id,
    currencyCode: 'UZS',
    documentDate: '2026-10-16',
    postingDate: '2026-10-16',
    dueDate: '2026-11-16',
    lines: [{ description: 'Teslim', amount: '40', quantity: '4' }]
  });
  const posted = await pay.postBill(admin, bill.id);
  const matched = await pay.matchDeliveries(admin, {
    billId: posted.id,
    lines: [{ goodsReceiptItemId: chain.itemId, quantity: '4', amount: '40' }]
  });
  assert.strictEqual(Number(matched.partyId), fromFinance.id);
  const afterBill = await moneyCounts();
  pass('eski satın alma tedarikçisi bağlanınca sipariş ve finans eşleştirmesi korunur');

  const other = await companies.createCompany(admin, { name: `Başka ${tag}`, isSupplier: true });
  await query('DELETE FROM finance_party_supplier_links WHERE purchase_supplier_id = :id', { id: legacyId });
  await expectCode(() => companies.linkLegacySupplier(admin, {
    partyId: other.id,
    purchaseSupplierId: legacyId,
    reason: 'Yanlış firmaya bağlama denemesi'
  }), 'MATCH_CONFLICT');
  await companies.linkLegacySupplier(admin, {
    partyId: fromFinance.id,
    purchaseSupplierId: legacyId,
    reason: 'Doğru firmaya geri bağlama'
  });
  pass('çelişkili eşleştirme reddedilir');

  const oldProjectId = chain.projectId;
  const oldName = (await query('SELECT customer_name FROM projects WHERE id = :id', { id: oldProjectId }))[0].customer_name;
  await companies.linkProjectCustomer(admin, {
    projectId: oldProjectId,
    partyId: fromProject.id,
    reason: 'Eski müşteri metnini ortak kayda bağlama'
  });
  const kept = (await query('SELECT customer_name, customer_party_id FROM projects WHERE id = :id', { id: oldProjectId }))[0];
  assert.strictEqual(kept.customer_name, oldName);
  assert.strictEqual(Number(kept.customer_party_id), fromProject.id);
  pass('eski proje müşteri metni bağlanınca geçmiş metin korunur');

  const first = await projects.createProject(admin, {
    projectShortCode: `C${tag.slice(0, 4)}`,
    projectName: `Bağlı proje ${tag}`,
    customerPartyId: fromFinanceCustomer.id,
    status: 'draft'
  });
  const second = await projects.createProject(admin, {
    projectShortCode: `D${tag.slice(0, 4)}`,
    projectName: `İkinci proje ${tag}`,
    customerPartyId: fromFinanceCustomer.id,
    status: 'draft'
  });
  assert.notStrictEqual(first.id, second.id);
  assert.strictEqual(first.customerPartyId, fromFinanceCustomer.id);
  assert.strictEqual(second.customerPartyId, fromFinanceCustomer.id);
  await query(
    `INSERT INTO project_contracts (project_id, contract_no, counterparty, signed_on)
     VALUES (:id, :no, 'Eski müşteri', '2026-10-01')`,
    { id: first.id, no: `SOZ-${tag}` }
  );
  await expectCode(() => projects.updateProject(admin, first.id, {
    customerPartyId: fromProject.id,
    reason: 'Müşteriyi kontrolsüz değiştirme denemesi'
  }), 'CUSTOMER_CHANGE_BLOCKED');
  const unchanged = await projects.getProjectById(first.id);
  assert.strictEqual(unchanged.customerPartyId, fromFinanceCustomer.id);
  pass('sözleşmesi bulunan projenin müşterisi kontrolsüz değişmez');

  await companies.updateCompany(admin, fromFinance.id, { name: `Yeni ad ${tag}` });
  const billAfter = await pay.getBill(posted.id);
  assert.strictEqual(billAfter.partyName, fromFinance.name);
  const shadow = await query('SELECT supplier_name FROM purchase_suppliers WHERE id = :id', { id: fromFinance.purchaseSupplierId || picked.id });
  const purchaseAfter = await purchasing.listSuppliers({ activeOnly: false });
  const renamed = purchaseAfter.suppliers.find((row) => row.companyId === fromFinance.id && row.id === picked.id);
  assert.strictEqual(renamed.supplierName, `Yeni ad ${tag}`);
  assert.notStrictEqual(shadow[0].supplier_name, `Yeni ad ${tag}`);
  pass('firma adı belgedeki kimliği ve eski tedarikçi satırını sessizce değiştirmez');

  await companies.updateCompany(admin, fromFinance.id, { isActive: false });
  const history = await companies.listCompanies({ role: 'all', active: 'all', q: fromFinance.code });
  assert.ok(history.some((row) => row.id === fromFinance.id && row.isActive === false));
  const activeOnly = await companies.listCompanies({ role: 'supplier', active: '1', q: fromFinance.code });
  assert.ok(!activeOnly.some((row) => row.id === fromFinance.id));
  const stillThere = await pay.getBill(posted.id);
  assert.strictEqual(stillThere.partyId, fromFinance.id);
  pass('pasif firma geçmişte görünür ve yeni seçimden çıkar');

  const uncertain = await query(
    `INSERT INTO purchase_suppliers (supplier_code, supplier_name) VALUES (:code, 'Belirsiz')`,
    { code: `UNC-${tag}` }
  );
  await companies.leaveUnmatched(admin, {
    subjectType: 'purchase_supplier',
    subjectId: Number(uncertain.insertId),
    reason: 'Kimlik belirsiz, eşleştirilmeden bırakıldı'
  });
  const left = await companies.previewMatches();
  assert.ok(left.leftUnmatched.some((row) => row.subjectId === Number(uncertain.insertId)));
  assert.ok(left.unlinkedSuppliers.some((row) => row.purchaseSupplierId === Number(uncertain.insertId)));
  pass('belirsiz kayıt eşleştirilmeden bırakılır ve karar tutulur');

  sameCounts(afterBill, await moneyCounts());
  pass('firma işlemleri para veya borç hareketi oluşturmaz');

  await expectCode(() => projects.createProject(admin, {
    projectShortCode: `E${tag.slice(0, 4)}`,
    projectName: `Metinsiz ${tag}`,
    customerName: 'Serbest metin',
    status: 'draft'
  }), 'CUSTOMER_REQUIRED');
  pass('serbest metinle bağlantısız müşteri açılmaz');

  const buyerRole = await ensureRole('tst_co_buyer', [
    'module.purchasing', 'purchasing.orders.view', 'purchasing.orders.process', 'companies.create', 'companies.view'
  ]);
  const projectRole = await ensureRole('tst_co_project', [
    'module.projects', 'projects.view', 'projects.create', 'companies.create', 'companies.view'
  ]);
  const deniedRole = await ensureRole('tst_co_denied', ['module.projects', 'projects.view']);
  await ensureUser('tst_co_buyer', buyerRole);
  await ensureUser('tst_co_project', projectRole);
  await ensureUser('tst_co_denied', deniedRole);

  process.env.PORT = '3096';
  const { TestHttpClient } = require('./lib/gate2a-http');
  const child = await startServer();
  try {
    const buyer = new TestHttpClient();
    assert.strictEqual((await buyer.login('tst_co_buyer', '1234')).ok, true);
    const created = await buyer.post('/api/purchasing/suppliers', { supplierName: `Alıcı ${tag}` });
    assert.strictEqual(created.status, 201, created.data?.message);
    const financeDenied = await buyer.get('/api/finance/accounts');
    assert.strictEqual(financeDenied.status, 403);
    const basic = await buyer.get(`/api/companies?role=supplier&q=${encodeURIComponent(created.data.supplier.supplierCode)}`);
    assert.strictEqual(basic.status, 200);
    const row = (basic.data.companies || []).find((item) => item.id === created.data.supplier.companyId);
    assert.ok(row);
    for (const secret of ['balance', 'open', 'paid', 'statement', 'movements']) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(row, secret), false);
    }
    pass('satın almacı finans bakiyesini görmeden firma oluşturur');

    const maker = new TestHttpClient();
    assert.strictEqual((await maker.login('tst_co_project', '1234')).ok, true);
    const customer = await maker.post('/api/companies', { name: `Proje kullanıcısı ${tag}`, isCustomer: true });
    assert.strictEqual(customer.status, 201, customer.data?.message);
    const financeDenied2 = await maker.get('/api/finance/accounts');
    assert.strictEqual(financeDenied2.status, 403);
    const adminClient = new TestHttpClient();
    assert.strictEqual((await adminClient.login('admin', '1234')).ok, true);
    const parties = await adminClient.get('/api/finance/parties');
    assert.ok((parties.data.parties || []).some((item) => item.id === customer.data.company.id));
    pass('proje kullanıcısı müşteri oluşturur ve finansta aynı kayıt görünür');

    const denied = new TestHttpClient();
    assert.strictEqual((await denied.login('tst_co_denied', '1234')).ok, true);
    const forbiddenCreate = await denied.post('/api/companies', { name: 'Yok', isCustomer: true });
    assert.strictEqual(forbiddenCreate.status, 403);
    const forbiddenMatch = await denied.post('/api/companies/match/leave', {
      subjectType: 'project',
      subjectId: oldProjectId,
      reason: 'Yetkisiz eşleştirme denemesi'
    });
    assert.strictEqual(forbiddenMatch.status, 403);
    pass('yetkisiz firma oluşturma ve eşleştirme reddedilir');

    const page = await adminClient.get('/companies.html');
    assert.strictEqual(page.status, 200);
    const html = page.data?.raw || '';
    assert.ok(html.includes('data-company-tab="match"'));
    assert.ok(html.includes('id="companySearch"'));
    pass('ortak firma ekranı kod ve ad araması ile eşleştirme sekmesini taşır');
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

  console.log(`COMPANIES_OK ${results.length}`);
  await require('../backend/config/db').getPool().end();
}

run().catch(async (err) => {
  console.error('FAIL', err);
  try { await require('../backend/config/db').getPool().end(); } catch { /* yoksay */ }
  process.exit(1);
});
