/**
 * Müşteri alacağı ve tahsilat. Yalnız factoryos_v3_test_* ve 3306 dışı.
 * Çalıştırmadan önce migrate, seed ve modules:register test veritabanına uygulanmış olmalı.
 */
const path = require('path');
const bcrypt = require('bcrypt');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const appDb = process.env.DB_NAME || '';
const testDb = process.env.FINANCE_TEST_DB || '';
if (!/^factoryos_v3_test_[a-z0-9_]+$/.test(testDb) || testDb === appDb || testDb === 'factoryos_v3') {
  throw new Error('FINANCE_TEST_DB izole bir factoryos_v3_test_* adı olmalıdır.');
}
if (String(process.env.DB_PORT || '') === '3306' || process.env.DB_USER === 'factoryos') {
  throw new Error('Alacak testi 3306 veya factoryos kullanıcısına bağlanamaz.');
}
process.env.DB_NAME = testDb;

const { query, getPool } = require('../backend/config/db');
const companies = require('../backend/services/companyService');
const projects = require('../backend/services/projectService');
const fin = require('../backend/services/financeService');
const rec = require('../backend/services/financeReceivablesService');
const { TestHttpClient } = require('./lib/gate2a-http');

const tag = Date.now().toString(36);
const day = '2026-10-16';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectCode(fn, code) {
  try {
    await fn();
  } catch (error) {
    assert(error.code === code, `${code} bekleniyordu, gelen: ${error.code || error.message}`);
    return;
  }
  throw new Error(`${code} bekleniyordu, hata oluşmadı`);
}

async function userId(username) {
  const rows = await query('SELECT id FROM users WHERE username = :username LIMIT 1', { username });
  if (!rows.length) throw new Error(`Kullanıcı yok: ${username}`);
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
  return userId(username);
}

async function moneyCount(table) {
  const rows = await query(`SELECT COUNT(*) AS c FROM ${table}`);
  return Number(rows[0].c);
}

async function accountBalance(accountId) {
  const rows = await query(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS balance
     FROM finance_movements WHERE account_id = :id`,
    { id: accountId }
  );
  return String(rows[0].balance);
}

async function openOf(projectId, currency) {
  const summary = await rec.projectSummary(projectId);
  const row = (summary.byCurrency || []).find((item) => item.currencyCode === currency);
  return row ? row.open : '0.000000';
}

async function main() {
  const admin = await userId('admin');
  const customer = await companies.createCompany(admin, {
    name: `Alacak müşteri ${tag}`,
    isCustomer: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `A${tag}`.slice(0, 32)
  });
  const other = await companies.createCompany(admin, {
    name: `Başka müşteri ${tag}`,
    isCustomer: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `B${tag}`.slice(0, 32)
  });
  const project = await projects.createProject(admin, {
    projectShortCode: tag.slice(0, 8).toUpperCase(),
    projectName: `Alacak proje ${tag}`,
    customerPartyId: customer.id
  });
  const otherProject = await projects.createProject(admin, {
    projectShortCode: `X${tag}`.slice(0, 8).toUpperCase(),
    projectName: `Diğer proje ${tag}`,
    customerPartyId: other.id
  });
  const cash = await fin.createAccount(admin, {
    name: `Tahsilat kasa ${tag}`,
    accountType: 'cash',
    currencyCode: 'UZS'
  });
  const bank = await fin.createAccount(admin, {
    name: `Tahsilat banka ${tag}`,
    accountType: 'bank',
    currencyCode: 'UZS'
  });
  const card = await fin.createAccount(admin, {
    name: `Kart ${tag}`,
    accountType: 'prepaid_card',
    currencyCode: 'UZS',
    cardLastFour: '4242',
    fundingBankAccountId: bank.id
  });

  const beforeMovements = await moneyCount('finance_movements');
  const beforeReceipts = await moneyCount('project_receipts');
  const draft = await rec.createReceivable(admin, {
    projectId: project.id,
    currencyCode: 'UZS',
    amount: '100000',
    documentDate: day,
    postingDate: day,
    dueDate: '2026-11-16',
    description: 'Kesinleşmemiş'
  });
  assert(await openOf(project.id, 'UZS') === '0.000000', 'Taslak alacağı artırmadı');
  assert(await moneyCount('finance_movements') === beforeMovements, 'Taslak kasa hareketi yazmadı');

  const posted = await rec.postReceivable(admin, draft.id);
  assert(posted.status === 'posted', 'Alacak kesinleşti');
  assert(await openOf(project.id, 'UZS') === '100000.000000', 'Kesinleşmiş alacak 100000');
  assert(await moneyCount('finance_movements') === beforeMovements, 'Kesinleştirme kasa girişi yazmadı');
  assert(await moneyCount('project_receipts') === beforeReceipts, 'Sözleşme tahsilatı oluşturulmadı');

  const key = `collect-${tag}-30`;
  const collected = await rec.collect(admin, {
    idempotencyKey: key,
    accountId: cash.id,
    amount: '30000',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Kısmi tahsilat',
    allocations: [{ receivableId: posted.id, amount: '30000' }]
  });
  assert(await openOf(project.id, 'UZS') === '70000.000000', 'Kalan alacak 70000');
  assert(await accountBalance(cash.id) === '30000.000000', 'Kasa yalnız 30000 arttı');
  const replay = await rec.collect(admin, {
    idempotencyKey: key,
    accountId: cash.id,
    amount: '30000',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Kısmi tahsilat',
    allocations: [{ receivableId: posted.id, amount: '30000' }]
  });
  assert(replay.replay === true, 'Aynı istek tekrarlandı');
  assert(await accountBalance(cash.id) === '30000.000000', 'Tekrar ikinci para hareketi yazmadı');

  const movementsBeforeLink = await moneyCount('finance_movements');
  const existing = await fin.postCashIn(admin, {
    accountId: cash.id,
    amount: '10000',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Bağlanmamış giriş',
    idempotencyKey: `plain-${tag}`
  });
  assert(await openOf(project.id, 'UZS') === '70000.000000', 'Genel para girişi alacağı azaltmadı');
  const linked = await rec.linkHistorical(admin, {
    idempotencyKey: `link-${tag}`,
    documentId: existing.document.id,
    reason: 'Eski giriş alacağa bağlandı',
    allocations: [{ receivableId: posted.id, amount: '10000' }]
  });
  assert(linked.replay !== true, 'Bağlantı ilk kez yazıldı');
  assert(await moneyCount('finance_movements') === movementsBeforeLink + 1, 'Bağlantı ikinci para girişi yazmadı');
  assert(await accountBalance(cash.id) === '40000.000000', 'Bağlantı bakiyeyi tekrar artırmadı');
  assert(await openOf(project.id, 'UZS') === '60000.000000', 'Bağlanan 10000 alacağı kapattı');
  await expectCode(() => rec.linkHistorical(admin, {
    idempotencyKey: `link-again-${tag}`,
    documentId: existing.document.id,
    reason: 'Aynı tutar tekrar',
    allocations: [{ receivableId: posted.id, amount: '10000' }]
  }), 'HISTORICAL_EXCEEDS');

  await expectCode(() => rec.collect(admin, {
    idempotencyKey: `wrong-party-${tag}`,
    partyId: other.id,
    accountId: cash.id,
    amount: '1',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Yanlış müşteri',
    allocations: [{ receivableId: posted.id, amount: '1' }]
  }), 'PARTY_MISMATCH');
  await expectCode(() => rec.collect(admin, {
    idempotencyKey: `wrong-project-${tag}`,
    projectId: otherProject.id,
    accountId: cash.id,
    amount: '1',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Yanlış proje',
    allocations: [{ receivableId: posted.id, amount: '1' }]
  }), 'PROJECT_MISMATCH');
  const usd = await fin.createAccount(admin, {
    name: `Dolar ${tag}`,
    accountType: 'bank',
    currencyCode: 'USD'
  });
  await expectCode(() => rec.collect(admin, {
    idempotencyKey: `wrong-ccy-${tag}`,
    accountId: usd.id,
    amount: '1',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Yanlış para birimi',
    allocations: [{ receivableId: posted.id, amount: '1' }]
  }), 'CURRENCY_MISMATCH');
  await expectCode(() => rec.collect(admin, {
    idempotencyKey: `excess-${tag}`,
    accountId: cash.id,
    amount: '60000.000001',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Alacağı aşan',
    allocations: [{ receivableId: posted.id, amount: '60000.000001' }]
  }), 'ALLOCATION_EXCEEDS');
  await expectCode(() => rec.collect(admin, {
    idempotencyKey: `card-${tag}`,
    accountId: card.id,
    amount: '1',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Kart tahsilatı',
    allocations: [{ receivableId: posted.id, amount: '1' }]
  }), 'ACCOUNT_TYPE');

  const sideA = await rec.postReceivable(admin, (await rec.createReceivable(admin, {
    projectId: otherProject.id, currencyCode: 'UZS', amount: '40000', documentDate: day, postingDate: day
  })).id);
  const sideB = await rec.postReceivable(admin, (await rec.createReceivable(admin, {
    projectId: otherProject.id, currencyCode: 'UZS', amount: '60000', documentDate: day, postingDate: day
  })).id);
  await rec.collect(admin, {
    idempotencyKey: `split-${tag}`,
    accountId: bank.id,
    amount: '50000',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'İki alacağa dağıtım',
    allocations: [
      { receivableId: sideA.id, amount: '20000' },
      { receivableId: sideB.id, amount: '30000' }
    ]
  });
  assert(await openOf(otherProject.id, 'UZS') === '50000.000000', 'Dağıtılan tahsilat iki alacağı da kapattı');
  await expectCode(() => rec.collect(admin, {
    idempotencyKey: `mixed-${tag}`,
    accountId: cash.id,
    amount: '2',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    reason: 'Farklı müşteri',
    allocations: [
      { receivableId: posted.id, amount: '1' },
      { receivableId: sideA.id, amount: '1' }
    ]
  }), 'COLLECTION_SCOPE');

  const sleepy = await companies.createCompany(admin, {
    name: `Pasif müşteri ${tag}`,
    isCustomer: true,
    countryCode: 'UZ',
    taxIdType: 'tax_number',
    taxId: `C${tag}`.slice(0, 32)
  });
  const sleepyProject = await projects.createProject(admin, {
    projectShortCode: `P${tag}`.slice(0, 8).toUpperCase(),
    projectName: `Pasif proje ${tag}`,
    customerPartyId: sleepy.id
  });
  await companies.updateCompany(admin, sleepy.id, { isActive: false });
  await expectCode(() => rec.createReceivable(admin, {
    projectId: sleepyProject.id,
    currencyCode: 'UZS',
    amount: '1',
    documentDate: day,
    postingDate: day
  }), 'PARTY_INACTIVE');

  const beforeRace = await moneyCount('finance_movements');
  const race = await Promise.allSettled([
    rec.collect(admin, {
      idempotencyKey: `race-a-${tag}`,
      accountId: cash.id,
      amount: '40000',
      documentDate: day,
      occurredOn: day,
      postingDate: day,
      reason: 'Eşzamanlı A',
      allocations: [{ receivableId: posted.id, amount: '40000' }]
    }),
    rec.collect(admin, {
      idempotencyKey: `race-b-${tag}`,
      accountId: bank.id,
      amount: '40000',
      documentDate: day,
      occurredOn: day,
      postingDate: day,
      reason: 'Eşzamanlı B',
      allocations: [{ receivableId: posted.id, amount: '40000' }]
    })
  ]);
  const won = race.filter((item) => item.status === 'fulfilled').length;
  const lost = race.filter((item) => item.status === 'rejected' && item.reason.code === 'ALLOCATION_EXCEEDS').length;
  assert(won === 1 && lost === 1, `Eşzamanlı fazla tahsilattan biri reddedilmeliydi: ${race.map((item) => item.status === 'rejected' ? item.reason.code : 'ok').join(',')}`);
  assert(await moneyCount('finance_movements') === beforeRace + 1, 'Eşzamanlı istek tek para hareketi yazdı');
  assert(await openOf(project.id, 'UZS') === '20000.000000', 'Eşzamanlı tahsilat alacağı aşmadı');

  const openBeforeReverse = await openOf(project.id, 'UZS');
  const cashBeforeReverse = await accountBalance(cash.id);
  await fin.postReversal(admin, {
    sourceDocumentId: collected.document.id,
    reason: 'Tahsilat ters kaydı',
    documentDate: day,
    occurredOn: day,
    postingDate: day,
    idempotencyKey: `reverse-${tag}`
  });
  assert(await openOf(project.id, 'UZS') === '50000.000000', 'Ters kayıt alacağı geri açtı');
  const cashAfter = Number(await accountBalance(cash.id));
  assert(cashAfter === Number(cashBeforeReverse) - 30000, 'Ters kayıt kasayı da düzeltti');
  assert(openBeforeReverse === '20000.000000', 'Ters kayıttan önce kalan 20000 idi');

  const linkEvent = (await query(
    'SELECT id FROM finance_collection_events WHERE payment_document_id = :id AND event_type = \'historical_link\'',
    { id: existing.document.id }
  ))[0];
  const balanceBeforeCorrect = await accountBalance(cash.id);
  const movementsBeforeCorrect = await moneyCount('finance_movements');
  await rec.correctAllocation(admin, {
    idempotencyKey: `correct-${tag}`,
    eventId: linkEvent.id,
    reason: 'Yanlış tahsis'
  });
  assert(await moneyCount('finance_movements') === movementsBeforeCorrect, 'Tahsis düzeltmesi nakdi terslemedi');
  assert(await accountBalance(cash.id) === balanceBeforeCorrect, 'Tahsis düzeltmesi bakiyeyi değiştirmedi');
  assert(await openOf(project.id, 'UZS') === '60000.000000', 'Çözülen tahsis alacağı geri açtı');

  const code = `PRJ-OLD-${tag.slice(0, 6)}`;
  await query(
    `INSERT INTO projects
      (project_code, project_prefix, project_auto_number, project_month, project_year_short, project_short_code, project_name, customer_name, status)
     VALUES (:code, 'PRJ', '0088', '10', '26', 'OLD', 'Eski proje', 'Eski metin', 'active')`,
    { code }
  );
  const oldProject = Number((await query('SELECT id FROM projects WHERE project_code = :code', { code }))[0].id);
  const oldSummary = await rec.projectSummary(oldProject);
  assert(oldSummary.customerLinked === false, 'Eski proje müşterisiz görünür');
  await expectCode(() => rec.createReceivable(admin, {
    projectId: oldProject,
    currencyCode: 'UZS',
    amount: '1',
    documentDate: day,
    postingDate: day
  }), 'CUSTOMER_UNLINKED');

  const contract = await query(
    `INSERT INTO project_contracts
      (project_id, contract_no, counterparty, signed_on, created_by, updated_by)
     VALUES (:projectId, :contractNo, 'Tarihsel sözleşme tarafı', :day, :admin, :admin)`,
    { projectId: project.id, contractNo: `SOZ-${tag}`, day, admin }
  );
  const summaryAfterContract = await rec.projectSummary(project.id);
  assert(summaryAfterContract.byCurrency[0].receivable === '100000.000000', 'Sözleşme bedeli alacağı artırmadı');

  await fin.setLock(admin, { lockedThroughDate: day, reason: 'Alacak test kilidi' });
  await expectCode(() => rec.collect(admin, {
      idempotencyKey: `locked-${tag}`,
      accountId: cash.id,
      amount: '1',
      documentDate: day,
      occurredOn: day,
      postingDate: day,
      reason: 'Kilitli gün',
      allocations: [{ receivableId: posted.id, amount: '1' }]
    }), 'POSTING_LOCKED');

  const transferBefore = await openOf(project.id, 'UZS');
  await fin.postTransfer(admin, {
    fromAccountId: cash.id,
    toAccountId: bank.id,
    amount: '1',
    documentDate: '2026-10-17',
    occurredOn: '2026-10-17',
    postingDate: '2026-10-17',
    reason: 'Hesaplar arası',
    idempotencyKey: `transfer-${tag}`
  });
  assert(await openOf(project.id, 'UZS') === transferBefore, 'Transfer alacağı azaltmadı');

  const viewRole = await ensureRole(`rec-view-${tag}`, ['module.finance', 'finance.receivables.view']);
  const viewUser = await ensureUser(`recview${tag}`, viewRole);
  const client = new TestHttpClient();
  const viewLogin = await client.login(`recview${tag}`, '1234');
  assert(viewLogin.status === 200, 'Görüntüleme kullanıcısı girdi');
  const deniedWrite = await client.request('POST', '/api/finance/collections', {
    idempotencyKey: `http-${tag}-denied`,
    accountId: cash.id,
    amount: '1',
    documentDate: '2026-10-17',
    occurredOn: '2026-10-17',
    postingDate: '2026-10-17',
    reason: 'Yetkisiz',
    allocations: [{ receivableId: posted.id, amount: '1' }]
  }, { 'Idempotency-Key': `http-${tag}-denied` });
  assert(deniedWrite.status === 403, `Tahsilat yazma 403 olmalıydı: ${deniedWrite.status}`);
  const deniedAccounts = await client.request('GET', '/api/finance/accounts');
  assert(deniedAccounts.status === 403, 'Modül ve alacak görme bakiye listesini açmadı');

  const projectRole = await ensureRole(`rec-project-${tag}`, ['module.projects', 'projects.view', 'projects.payments.view']);
  await ensureUser(`recproj${tag}`, projectRole);
  const projectClient = new TestHttpClient();
  await projectClient.login(`recproj${tag}`, '1234');
  const projectView = await projectClient.request('GET', `/api/projects/${project.id}/customer-receivables`);
  assert(projectView.status === 200 && projectView.data.customer.code === customer.code, 'Proje ekranı ortak müşteriyi görür');
  assert(projectView.data.byCurrency[0].receivable === '100000.000000', 'Proje alacağı sözleşme bedeli değil');
  const noFinance = await projectClient.request('POST', '/api/finance/customer-receivables', {
    projectId: project.id, currencyCode: 'UZS', amount: '1', documentDate: '2026-10-17', postingDate: '2026-10-17'
  });
  assert(noFinance.status === 403, 'Proje görme alacak yazma hakkı vermedi');

  const first = await companies.linkProjectCustomer(admin, {
    projectId: oldProject,
    partyId: customer.id,
    reason: 'İlk gerekçeli eşleştirme'
  });
  assert(first.partyId === customer.id, 'Müşterisiz eski proje ilk kez bağlandı');
  const preserved = (await query('SELECT customer_name FROM projects WHERE id = :id', { id: oldProject }))[0];
  assert(preserved.customer_name === 'Eski metin', 'İlk bağlama tarihsel müşteri metnini değiştirmedi');
  const line = (await query(
    'SELECT counterparty FROM project_contracts WHERE id = :id',
    { id: contract.insertId }
  ))[0];
  assert(line.counterparty === 'Tarihsel sözleşme tarafı', 'Bağlama sözleşme tarafını değiştirmedi');
  void viewUser;

  console.log('RECEIVABLES_OK');
  await getPool().end();
}

main().catch(async (error) => {
  console.error(error);
  try { await getPool().end(); } catch { /* ignore */ }
  process.exit(1);
});
