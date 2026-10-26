'use strict';

/**
 * İlk finans paketi entegrasyon testi. Senaryolar A–N ve idempotency yaşam döngüsü.
 * FINANCE_TEST_DB zorunludur. Uygulama veritabanında çalışmaz.
 */

require('dotenv').config();

const host = process.env.DB_HOST || '';
const appDb = process.env.DB_NAME || '';
const testDb = process.env.FINANCE_TEST_DB || '';

function refuse(message) {
  console.error(message);
  process.exit(1);
}

if (!['localhost', '127.0.0.1'].includes(host)) {
  refuse('Finans testi durdu: DB_HOST localhost veya 127.0.0.1 değil.');
}
if (!testDb) {
  refuse('Finans testi durdu: FINANCE_TEST_DB yok. Uygulama veritabanında çalıştırılmaz.');
}
if (testDb === appDb || testDb === 'factoryos_v3') {
  refuse(`Finans testi durdu: ${testDb} uygulama veritabanıdır.`);
}
if (!/^factoryos_v3_test_[a-z0-9_]+$/.test(testDb)) {
  refuse('Finans testi durdu: FINANCE_TEST_DB adı factoryos_v3_test_ ile başlamalıdır.');
}
const dbPort = String(process.env.DB_PORT || '3306');
const dbUser = process.env.DB_USER || '';
if (dbPort === '3306' || dbUser === 'factoryos') {
  refuse('Finans testi durdu: bağlantı uygulama MySQL örneğidir. Ayrı test sunucusu gerekir.');
}

process.env.DB_NAME = testDb;

process.env.FINANCE_TEST_HOOKS = '1';

const crypto = require('crypto');
const assert = require('assert');
const { spawn } = require('child_process');
const { query } = require('../backend/config/db');
const { parseExact, toDb, add } = require('../backend/utils/exactMoney');
const fin = require('../backend/services/financeService');
const hr = require('../backend/services/hrPayrollService');

const results = [];

function pass(name) {
  results.push({ name, ok: true });
  console.log(`PASS ${name}`);
}

function eq(actual, expected, label) {
  assert.strictEqual(
    parseExact(actual).toString(),
    parseExact(expected).toString(),
    `${label || ''} ${actual} != ${expected}`
  );
}

function dates(posting, documentDate) {
  return {
    documentDate: documentDate || posting,
    occurredOn: documentDate || posting,
    postingDate: posting
  };
}

function nextDay(iso) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

let seq = 0;
function key() {
  seq += 1;
  return `tstfin-${seq}-${crypto.randomUUID()}`;
}

async function expectCode(fn, code) {
  try {
    await fn();
  } catch (err) {
    assert.strictEqual(err.code, code, err.message);
    return;
  }
  throw new Error(`Beklenen hata gelmedi: ${code}`);
}

async function adminId() {
  const rows = await query("SELECT id FROM users WHERE username = 'admin' LIMIT 1");
  if (!rows.length) throw new Error('admin kullanıcısı yok');
  return Number(rows[0].id);
}

async function currencyCode() {
  const rows = await query(
    "SELECT code FROM currencies WHERE is_active = 1 ORDER BY (code = 'UZS') DESC, code LIMIT 1"
  );
  if (!rows.length) throw new Error('Aktif para birimi yok');
  return rows[0].code;
}

async function balanceOf(id) {
  const accounts = await fin.listAccounts();
  const row = accounts.find((account) => account.id === id);
  if (!row) throw new Error(`Hesap yok: ${id}`);
  return row.balance;
}

async function cleanup() {
  await query(
    `UPDATE finance_documents d
     LEFT JOIN finance_accounts a1 ON a1.id = d.from_account_id
     LEFT JOIN finance_accounts a2 ON a2.id = d.to_account_id
     SET d.reversed_by_id = NULL, d.source_document_id = NULL
     WHERE a1.name LIKE 'TST-FIN-%' OR a2.name LIKE 'TST-FIN-%'`
  );
  await query(
    `DELETE m FROM finance_movements m
     INNER JOIN finance_accounts a ON a.id = m.account_id
     WHERE a.name LIKE 'TST-FIN-%'`
  );
  await query(
    `DELETE i FROM finance_idempotency i
     LEFT JOIN finance_documents d ON d.id = i.document_id
     LEFT JOIN finance_accounts a1 ON a1.id = d.from_account_id
     LEFT JOIN finance_accounts a2 ON a2.id = d.to_account_id
     WHERE i.idempotency_key LIKE 'tstfin%'
        OR a1.name LIKE 'TST-FIN-%'
        OR a2.name LIKE 'TST-FIN-%'`
  );
  await query(
    `DELETE d FROM finance_documents d
     LEFT JOIN finance_accounts a1 ON a1.id = d.from_account_id
     LEFT JOIN finance_accounts a2 ON a2.id = d.to_account_id
     WHERE a1.name LIKE 'TST-FIN-%' OR a2.name LIKE 'TST-FIN-%'`
  );
  await query("DELETE FROM finance_accounts WHERE name LIKE 'TST-FIN-%' AND account_type = 'prepaid_card'");
  await query("DELETE FROM finance_accounts WHERE name LIKE 'TST-FIN-%'");
}

function unitMoney() {
  eq(toDb(add(parseExact('0.10'), parseExact('0.20'))), '0.300000', '0.1+0.2');
  let total = 0n;
  for (let i = 0; i < 100000; i += 1) total += parseExact('0.000001');
  eq(toDb(total), '0.100000', '100000 x 0.000001');
  assert.throws(() => parseExact('1.2345678'), (err) => err.code === 'AMOUNT_SCALE');
  assert.strictEqual(parseExact('0'), 0n);
  pass('N-unit 6 ondalık BigInt');
}

async function makeAccount(userId, body) {
  return fin.createAccount(userId, body);
}

async function keyRow(idemKey) {
  return query(
    'SELECT document_id FROM finance_idempotency WHERE idempotency_key = :key',
    { key: idemKey }
  );
}

async function movementCount(documentId) {
  const rows = await query(
    'SELECT COUNT(*) AS c FROM finance_movements WHERE document_id = :id',
    { id: documentId }
  );
  return Number(rows[0].c);
}

async function idempotencyLifecycle(userId, currency, openDate) {
  const source = await makeAccount(userId, {
    name: 'TST-FIN-idem-src',
    accountType: 'cash',
    currencyCode: currency
  });
  const target = await makeAccount(userId, {
    name: 'TST-FIN-idem-dst',
    accountType: 'cash',
    currencyCode: currency
  });
  await fin.postCashIn(userId, {
    accountId: source.id,
    amount: '10',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  const failKey = key();
  const transfer = {
    fromAccountId: source.id,
    toAccountId: target.id,
    amount: '3',
    reason: 'TST-FIN idem yaşam',
    idempotencyKey: failKey,
    ...dates(openDate)
  };
  await expectCode(
    () => fin.postTransfer(userId, transfer, { failAfterLeg: 1 }),
    'TEST_LEG_FAILED'
  );
  assert.strictEqual((await keyRow(failKey)).length, 0);
  eq(await balanceOf(source.id), '10');
  eq(await balanceOf(target.id), '0');
  pass('idempotency commit öncesi hata anahtarı ve hareket bırakmaz');

  const saved = await fin.postTransfer(userId, transfer);
  assert.strictEqual(saved.replay, false);
  assert.strictEqual(await movementCount(saved.document.id), 2);
  const lostResponse = await fin.postTransfer(userId, transfer);
  assert.strictEqual(lostResponse.replay, true);
  assert.strictEqual(lostResponse.document.id, saved.document.id);
  assert.strictEqual(await movementCount(saved.document.id), 2);
  eq(await balanceOf(source.id), '7');
  eq(await balanceOf(target.id), '3');
  pass('idempotency kayıp yanıt ikinci hareket üretmez');

  await expectCode(
    () => fin.postTransfer(userId, { ...transfer, amount: '4' }),
    'IDEMPOTENCY_CONFLICT'
  );
  assert.strictEqual(await movementCount(saved.document.id), 2);
  eq(await balanceOf(source.id), '7');
  pass('idempotency farklı içerik çakışır');

  const empty = await makeAccount(userId, {
    name: 'TST-FIN-idem-empty',
    accountType: 'cash',
    currencyCode: currency
  });
  const poorKey = key();
  const cashOut = {
    accountId: empty.id,
    amount: '1',
    reason: 'TST-FIN yetersiz sonra',
    idempotencyKey: poorKey,
    ...dates(openDate)
  };
  await expectCode(() => fin.postCashOut(userId, cashOut), 'INSUFFICIENT_BALANCE');
  assert.strictEqual((await keyRow(poorKey)).length, 0);
  eq(await balanceOf(empty.id), '0');
  await fin.postCashIn(userId, {
    accountId: empty.id,
    amount: '1',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  const paid = await fin.postCashOut(userId, cashOut);
  assert.strictEqual(paid.replay, false);
  const paidAgain = await fin.postCashOut(userId, cashOut);
  assert.strictEqual(paidAgain.replay, true);
  assert.strictEqual(paidAgain.document.id, paid.document.id);
  assert.strictEqual(await movementCount(paid.document.id), 1);
  eq(await balanceOf(empty.id), '0');
  pass('idempotency yetersiz bakiye sonrası aynı anahtar bir kez işler');
}

async function run() {
  unitMoney();
  const current = await query('SELECT DATABASE() AS db');
  assert.strictEqual(current[0].db, testDb);
  assert.notStrictEqual(current[0].db, 'factoryos_v3');
  await cleanup();
  const userId = await adminId();
  const currency = await currencyCode();
  const lock = await fin.getLock();
  let locked = lock.lockedThroughDate;
  if (!locked) {
    const set = await fin.setLock(userId, {
      lockedThroughDate: '1999-12-31',
      reason: 'TST-FIN test kilidi. Canlı geçiş tarihi değildir.'
    });
    locked = set.lockedThroughDate;
  }
  const openDate = locked && locked >= today() ? nextDay(locked) : today();
  await expectCode(
    () => fin.postCashIn(userId, { accountId: 1, amount: '0', idempotencyKey: key(), ...dates(openDate) }),
    'AMOUNT_NOT_POSITIVE'
  );
  await expectCode(
    () => fin.postCashIn(userId, { accountId: 1, amount: '-5', idempotencyKey: key(), ...dates(openDate) }),
    'AMOUNT_NOT_POSITIVE'
  );

  await expectCode(
    () => makeAccount(userId, { name: 'TST-FIN-credit', accountType: 'credit_card', currencyCode: currency }),
    'CREDIT_CARD_UNSUPPORTED'
  );
  pass('kredi kartı reddedildi');

  const bank = await makeAccount(userId, {
    name: 'TST-FIN-bank',
    accountType: 'bank',
    currencyCode: currency,
    classification: 'official'
  });
  const otherBank = await makeAccount(userId, {
    name: 'TST-FIN-bank-2',
    accountType: 'bank',
    currencyCode: currency,
    classification: 'informal'
  });
  const cardA = await makeAccount(userId, {
    name: 'TST-FIN-card-A',
    accountType: 'prepaid_card',
    currencyCode: currency,
    fundingBankAccountId: bank.id,
    cardLastFour: '4242'
  });
  const cardB = await makeAccount(userId, {
    name: 'TST-FIN-card-B',
    accountType: 'prepaid_card',
    currencyCode: currency,
    fundingBankAccountId: bank.id,
    cardLastFour: '1111'
  });
  const cash = await makeAccount(userId, {
    name: 'TST-FIN-cash',
    accountType: 'cash',
    currencyCode: currency,
    classification: 'informal'
  });

  await expectCode(
    () => makeAccount(userId, {
      name: 'TST-FIN-pan',
      accountType: 'prepaid_card',
      currencyCode: currency,
      fundingBankAccountId: bank.id,
      cardLastFour: '4242424242424242'
    }),
    'CARD_NUMBER_REJECTED'
  );

  await fin.postOpening(userId, {
    accountId: bank.id,
    amount: '100000',
    reconciliationNote: 'TST-FIN sayım banka',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  eq(await balanceOf(bank.id), '100000');
  eq(await balanceOf(cardA.id), '0');
  eq(await balanceOf(cardB.id), '0');

  await fin.postCardLoad(userId, {
    bankAccountId: bank.id,
    cardAccountId: cardA.id,
    amount: '10000',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  await fin.postCardLoad(userId, {
    bankAccountId: bank.id,
    cardAccountId: cardB.id,
    amount: '5000',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  eq(await balanceOf(bank.id), '85000', 'A banka');
  eq(await balanceOf(cardA.id), '10000', 'A kart');
  eq(await balanceOf(cardB.id), '5000', 'A kart B');
  eq(toDb(parseExact(await balanceOf(bank.id)) + parseExact(await balanceOf(cardA.id)) + parseExact(await balanceOf(cardB.id))), '100000', 'A toplam');
  pass('A yükleme toplamı korur');

  const spend = await fin.postCardSpend(userId, {
    cardAccountId: cardA.id,
    amount: '3000',
    reason: 'TST-FIN harcama',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  eq(await balanceOf(bank.id), '85000', 'B banka');
  eq(await balanceOf(cardA.id), '7000', 'B kart');
  eq(await balanceOf(cardB.id), '5000', 'B kart B');
  eq(toDb(parseExact(await balanceOf(bank.id)) + parseExact(await balanceOf(cardA.id)) + parseExact(await balanceOf(cardB.id))), '97000', 'B toplam');
  const bankMoves = await fin.listMovements(bank.id);
  assert.ok(!bankMoves.some((row) => row.documentId === spend.document.id));
  pass('B harcama yalnız kartı azaltır');

  const beforeC = [await balanceOf(bank.id), await balanceOf(cardA.id), await balanceOf(cardB.id)];
  await expectCode(
    () => fin.postCardSpend(userId, {
      cardAccountId: cardB.id,
      amount: '6000',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    'INSUFFICIENT_BALANCE'
  );
  eq(await balanceOf(bank.id), beforeC[0]);
  eq(await balanceOf(cardA.id), beforeC[1]);
  eq(await balanceOf(cardB.id), beforeC[2]);
  pass('C yetersiz kart harcaması reddedildi');

  await expectCode(
    () => fin.postCashIn(userId, {
      accountId: cardA.id,
      amount: '1',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    'ACCOUNT_TYPE'
  );

  const beforeOther = await balanceOf(bank.id);
  await expectCode(
    () => fin.postCardLoad(userId, {
      bankAccountId: otherBank.id,
      cardAccountId: cardA.id,
      amount: '1',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    'CARD_BANK_MISMATCH'
  );
  eq(await balanceOf(bank.id), beforeOther);
  pass('başka bankadan yükleme reddedildi');

  const raceBank = await makeAccount(userId, {
    name: 'TST-FIN-race-bank',
    accountType: 'bank',
    currencyCode: currency
  });
  const raceCard = await makeAccount(userId, {
    name: 'TST-FIN-race-card',
    accountType: 'prepaid_card',
    currencyCode: currency,
    fundingBankAccountId: raceBank.id
  });
  await fin.postOpening(userId, {
    accountId: raceBank.id,
    amount: '12000',
    reconciliationNote: 'TST-FIN yarış bankası',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  const race = await Promise.allSettled([
    fin.postCardLoad(userId, {
      bankAccountId: raceBank.id,
      cardAccountId: raceCard.id,
      amount: '10000',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    fin.postCardLoad(userId, {
      bankAccountId: raceBank.id,
      cardAccountId: raceCard.id,
      amount: '5000',
      idempotencyKey: key(),
      ...dates(openDate)
    })
  ]);
  const raceOk = race.filter((item) => item.status === 'fulfilled');
  assert.strictEqual(raceOk.length, 1, JSON.stringify(race.map((item) => item.reason && item.reason.code)));
  const raceBankBal = await balanceOf(raceBank.id);
  const raceCardBal = await balanceOf(raceCard.id);
  const valid = (
    (parseExact(raceBankBal) === parseExact('2000') && parseExact(raceCardBal) === parseExact('10000'))
    || (parseExact(raceBankBal) === parseExact('7000') && parseExact(raceCardBal) === parseExact('5000'))
  );
  assert.ok(valid, `D beklenmeyen dağılım ${raceBankBal} / ${raceCardBal}`);
  eq(toDb(parseExact(raceBankBal) + parseExact(raceCardBal)), '12000', 'D toplam');
  pass('D eşzamanlı yükleme tek başarılı');

  const reversalsBefore = await query(
    'SELECT COUNT(*) AS c FROM finance_documents WHERE source_document_id = :id',
    { id: spend.document.id ? null : null }
  );
  const loadDocs = await query(
    `SELECT id, amount FROM finance_documents
     WHERE doc_type = 'card_load' AND to_account_id = :id AND reversed_by_id IS NULL`,
    { id: cardA.id }
  );
  const load = loadDocs.find((row) => parseExact(row.amount) === parseExact('10000'));
  const revCountBefore = await query(
    'SELECT COUNT(*) AS c FROM finance_documents WHERE source_document_id = :id',
    { id: load.id }
  );
  await expectCode(
    () => fin.postReversal(userId, {
      sourceDocumentId: load.id,
      reason: 'TST-FIN eksik bakiyeli ters kayıt',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    'INSUFFICIENT_BALANCE'
  );
  const revCountAfter = await query(
    'SELECT COUNT(*) AS c FROM finance_documents WHERE source_document_id = :id',
    { id: load.id }
  );
  assert.strictEqual(Number(revCountBefore[0].c), Number(revCountAfter[0].c));
  eq(await balanceOf(cardA.id), '7000');
  eq(await balanceOf(bank.id), '85000');
  pass('E tam ters kayıt kısmi üretilmeden reddedildi');
  void reversalsBefore;

  const bankBeforeRefund = await balanceOf(bank.id);
  await fin.postCardRefund(userId, {
    sourceDocumentId: spend.document.id,
    amount: '3000',
    reason: 'TST-FIN iade',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  eq(await balanceOf(cardA.id), '10000', 'F kart');
  eq(await balanceOf(bank.id), bankBeforeRefund, 'F banka');
  await expectCode(
    () => fin.postCardRefund(userId, {
      sourceDocumentId: spend.document.id,
      amount: '0.000001',
      reason: 'TST-FIN fazla iade',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    'REFUND_EXCEEDS'
  );
  pass('F iade kartı artırır, fazlası reddedilir');

  const refundCard = await makeAccount(userId, {
    name: 'TST-FIN-refund-card',
    accountType: 'prepaid_card',
    currencyCode: currency,
    fundingBankAccountId: bank.id
  });
  await fin.postCardLoad(userId, {
    bankAccountId: bank.id,
    cardAccountId: refundCard.id,
    amount: '3000',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  const refundSpend = await fin.postCardSpend(userId, {
    cardAccountId: refundCard.id,
    amount: '3000',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  const refundRace = await Promise.allSettled([
    fin.postCardRefund(userId, {
      sourceDocumentId: refundSpend.document.id,
      amount: '2000',
      reason: 'TST-FIN yarış iade 1',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    fin.postCardRefund(userId, {
      sourceDocumentId: refundSpend.document.id,
      amount: '2000',
      reason: 'TST-FIN yarış iade 2',
      idempotencyKey: key(),
      ...dates(openDate)
    })
  ]);
  assert.strictEqual(refundRace.filter((item) => item.status === 'fulfilled').length, 1);
  eq(await balanceOf(refundCard.id), '2000', 'eşzamanlı iade sınırı');
  pass('F eşzamanlı fazla iade reddedildi');

  const idemBody = {
    accountId: cash.id,
    amount: '1.250000',
    reason: 'TST-FIN idem',
    ...dates(openDate, '1990-01-01')
  };
  const idemKey = key();
  const first = await fin.postCashIn(userId, { ...idemBody, idempotencyKey: idemKey });
  const again = await fin.postCashIn(userId, { ...idemBody, idempotencyKey: idemKey });
  assert.strictEqual(again.document.id, first.document.id);
  assert.strictEqual(again.replay, true);
  const parallelKey = key();
  const parallelBody = {
    accountId: cash.id,
    amount: '0.000001',
    reason: 'TST-FIN paralel',
    ...dates(openDate)
  };
  const parallel = await Promise.all([
    fin.postCashIn(userId, { ...parallelBody, idempotencyKey: parallelKey }),
    fin.postCashIn(userId, { ...parallelBody, idempotencyKey: parallelKey })
  ]);
  assert.strictEqual(parallel[0].document.id, parallel[1].document.id);
  const dupRows = await query(
    'SELECT COUNT(*) AS c FROM finance_idempotency WHERE idempotency_key = :key',
    { key: parallelKey }
  );
  assert.strictEqual(Number(dupRows[0].c), 1);
  await expectCode(
    () => fin.postCashIn(userId, { ...parallelBody, amount: '0.000002', idempotencyKey: parallelKey }),
    'IDEMPOTENCY_CONFLICT'
  );
  pass('G idempotency tek belge ve çakışma');

  const fromBefore = await balanceOf(bank.id);
  const toBefore = await balanceOf(otherBank.id);
  await expectCode(
    () => fin.postTransfer(userId, {
      fromAccountId: bank.id,
      toAccountId: otherBank.id,
      amount: '1',
      idempotencyKey: key(),
      ...dates(openDate)
    }, { failAfterLeg: 1 }),
    'TEST_LEG_FAILED'
  );
  eq(await balanceOf(bank.id), fromBefore, 'H kaynak');
  eq(await balanceOf(otherBank.id), toBefore, 'H hedef');
  pass('H ikinci bacak hatası geri alındı');

  const openBank = await makeAccount(userId, {
    name: 'TST-FIN-open-bank',
    accountType: 'bank',
    currencyCode: currency
  });
  const openA = await makeAccount(userId, {
    name: 'TST-FIN-open-A',
    accountType: 'prepaid_card',
    currencyCode: currency,
    fundingBankAccountId: openBank.id
  });
  const openB = await makeAccount(userId, {
    name: 'TST-FIN-open-B',
    accountType: 'prepaid_card',
    currencyCode: currency,
    fundingBankAccountId: openBank.id
  });
  await fin.postOpening(userId, {
    accountId: openBank.id,
    amount: '85000',
    reconciliationNote: 'TST-FIN açılış banka',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  await fin.postOpening(userId, {
    accountId: openA.id,
    amount: '10000',
    reconciliationNote: 'TST-FIN açılış A',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  await fin.postOpening(userId, {
    accountId: openB.id,
    amount: '5000',
    reconciliationNote: 'TST-FIN açılış B',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  const loadsAfterOpen = await query(
    `SELECT COUNT(*) AS c FROM finance_documents
     WHERE doc_type = 'card_load' AND (from_account_id = :id OR to_account_id = :a OR to_account_id = :b)`,
    { id: openBank.id, a: openA.id, b: openB.id }
  );
  assert.strictEqual(Number(loadsAfterOpen[0].c), 0);
  eq(toDb(parseExact(await balanceOf(openBank.id)) + parseExact(await balanceOf(openA.id)) + parseExact(await balanceOf(openB.id))), '100000');
  pass('I açılış geçmiş yüklemeyi yazmaz');

  await fin.postCardLoad(userId, {
    bankAccountId: openBank.id,
    cardAccountId: openA.id,
    amount: '10000',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  await fin.postCardLoad(userId, {
    bankAccountId: openBank.id,
    cardAccountId: openB.id,
    amount: '5000',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  const expected = [
    { id: openBank.id, balance: '85000' },
    { id: openA.id, balance: '10000' },
    { id: openB.id, balance: '5000' }
  ];
  const actual = [
    { id: openBank.id, balance: await balanceOf(openBank.id) },
    { id: openA.id, balance: await balanceOf(openA.id) },
    { id: openB.id, balance: await balanceOf(openB.id) }
  ];
  const totalActual = actual.reduce((sum, row) => sum + parseExact(row.balance), 0n);
  const totalExpected = expected.reduce((sum, row) => sum + parseExact(row.balance), 0n);
  assert.strictEqual(totalActual, totalExpected);
  const mismatches = actual.filter((row, index) => parseExact(row.balance) !== parseExact(expected[index].balance));
  assert.ok(mismatches.length === 3, 'J hesap bazında fark görünmeli');
  eq(actual[0].balance, '70000');
  eq(actual[1].balance, '20000');
  eq(actual[2].balance, '10000');
  pass('J toplam aynı, hesap dağılımı yanlış');

  await expectCode(
    () => fin.postCashIn(userId, {
      accountId: cash.id,
      amount: '1',
      idempotencyKey: key(),
      documentDate: openDate,
      occurredOn: openDate,
      postingDate: locked
    }),
    'POSTING_LOCKED'
  );
  const accepted = await fin.postCashIn(userId, {
    accountId: cash.id,
    amount: '1',
    reason: 'TST-FIN açık tarih',
    idempotencyKey: key(),
    documentDate: '1990-01-01',
    occurredOn: '1990-01-02',
    postingDate: openDate
  });
  assert.strictEqual(accepted.document.postingDate, openDate);
  assert.notStrictEqual(accepted.document.documentDate, accepted.document.postingDate);
  pass('K kilit kayıt tarihine bakar');

  const groups = await fin.getSummary();
  const group = groups.find((item) => item.currencyCode === currency);
  const classed = group.accounts.filter((row) => row.name === 'TST-FIN-bank' || row.name === 'TST-FIN-cash');
  assert.strictEqual(classed.length, 2);
  const withClass = classed.reduce((sum, row) => sum + parseExact(row.balance), 0n);
  assert.ok(withClass > 0n);
  pass('resmî/gayri resmî toplamdan düşülmez');

  await fin.updateAccount(userId, cash.id, { isActive: false });
  const inactiveBalance = await balanceOf(cash.id);
  await expectCode(
    () => fin.postCashIn(userId, {
      accountId: cash.id,
      amount: '1',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    'ACCOUNT_INACTIVE'
  );
  eq(await balanceOf(cash.id), inactiveBalance);
  const stillListed = (await fin.getSummary()).find((item) => item.currencyCode === currency);
  assert.ok(stillListed.accounts.some((row) => row.id === cash.id));
  pass('pasif hesap bakiyede kalır, yeni işleme kapanır');

  await expectCode(
    () => fin.postReversal(userId, {
      sourceDocumentId: spend.document.id,
      reason: 'TST-FIN iadeli harcama terslenemez',
      idempotencyKey: key(),
      ...dates(openDate)
    }),
    'DEPENDENTS_EXIST'
  );
  const refunds = await query(
    `SELECT id FROM finance_documents
     WHERE doc_type = 'card_refund' AND source_document_id = :id AND reversed_by_id IS NULL`,
    { id: spend.document.id }
  );
  const cardBeforeChain = await balanceOf(cardA.id);
  const bankBeforeChain = await balanceOf(bank.id);
  await fin.postReversal(userId, {
    sourceDocumentId: refunds[0].id,
    reason: 'TST-FIN iade ters',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  eq(await balanceOf(cardA.id), toDb(parseExact(cardBeforeChain) - parseExact('3000')));
  eq(await balanceOf(bank.id), bankBeforeChain);
  await fin.postReversal(userId, {
    sourceDocumentId: spend.document.id,
    reason: 'TST-FIN harcama ters',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  eq(await balanceOf(cardA.id), cardBeforeChain);
  eq(await balanceOf(bank.id), bankBeforeChain);
  pass('M iade ve ters kayıt fazladan para üretmez');

  const penny = await makeAccount(userId, {
    name: 'TST-FIN-penny',
    accountType: 'cash',
    currencyCode: currency
  });
  for (let i = 0; i < 40; i += 1) {
    await fin.postCashIn(userId, {
      accountId: penny.id,
      amount: '0.000001',
      idempotencyKey: key(),
      ...dates(openDate)
    });
  }
  eq(await balanceOf(penny.id), '0.000040');
  await fin.postCashOut(userId, {
    accountId: penny.id,
    amount: '0.000040',
    idempotencyKey: key(),
    ...dates(openDate)
  });
  eq(await balanceOf(penny.id), '0');
  pass('N tekrarlanan küçük tutar sapmaz');

  await expectCode(() => hr.confirmPaid(), 'FINANCE_MODULE_MISSING');
  await expectCode(() => hr.applyAdvance(), 'FINANCE_ADVANCE_SOURCE_MISSING');
  pass('bordro ödeme ve avans mahsubu hâlâ reddedilir');

  await idempotencyLifecycle(userId, currency, openDate);
  await httpChecks(currency, openDate);
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['backend/server.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DB_NAME: testDb,
        FINANCE_TEST_DB: testDb,
        PORT: '3099',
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
    const onData = (chunk) => {
      log += chunk.toString();
      if (log.includes('FactoryOS V3 API')) {
        clearTimeout(timer);
        resolve(child);
      }
      if (log.includes('EADDRINUSE')) {
        clearTimeout(timer);
        reject(new Error('3099 dolu'));
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      if (code) reject(new Error(`Sunucu çıktı ${code}: ${log.slice(-500)}`));
    });
  });
}

async function httpChecks(currency, openDate) {
  process.env.PORT = '3099';
  const { TestHttpClient } = require('./lib/gate2a-http');
  const child = await startServer();
  try {
    const admin = new TestHttpClient();
    const login = await admin.login('admin', '1234');
    assert.strictEqual(login.data.ok, true, 'admin girişi');
    const denied = new TestHttpClient();
    let viewer = await denied.login('viewer', '1234');
    if (!viewer.data?.ok) {
      const bcrypt = require('bcrypt');
      const roles = await query("SELECT id FROM roles WHERE slug <> 'super_admin' LIMIT 1");
      if (!roles.length) throw new Error('super_admin dışında rol yok');
      const hash = await bcrypt.hash('1234', 10);
      await query(
        `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active)
         VALUES ('tst_fin_denied', 'tst-fin-denied@localhost', :hash, 'TST-FIN denied', :roleId, 'tr', 1)
         ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), is_active = 1`,
        { hash, roleId: roles[0].id }
      );
      viewer = await denied.login('tst_fin_denied', '1234');
    }
    assert.strictEqual(viewer.data.ok, true, 'yetkisiz kullanıcı girişi');
    const hidden = await denied.get('/api/finance/summary');
    assert.strictEqual(hidden.status, 403);
    const hiddenWrite = await denied.post('/api/finance/cash-in', {
      accountId: 1,
      amount: '1',
      idempotencyKey: key(),
      ...dates(openDate)
    });
    assert.strictEqual(hiddenWrite.status, 403);
    pass('L yetkisiz API erişemez');

    const accounts = await admin.get('/api/finance/accounts');
    const penny = (accounts.data.accounts || []).find((row) => row.name === 'TST-FIN-penny');
    const idem = key();
    const body = {
      accountId: penny.id,
      amount: '0.000003',
      idempotencyKey: idem,
      reason: 'TST-FIN http',
      ...dates(openDate)
    };
    const created = await admin.post('/api/finance/cash-in', body);
    const replay = await admin.post('/api/finance/cash-in', body);
    assert.strictEqual(created.status, 201);
    assert.strictEqual(replay.status, 201);
    assert.strictEqual(replay.data.document.id, created.data.document.id);
    assert.strictEqual(replay.data.replay, true);
    pass('HTTP idempotency');
    void currency;
  } finally {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  }
}

run()
  .catch((err) => {
    console.error('FAIL', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await cleanup();
    } catch (err) {
      console.error('Temizlik hatası', err.message);
    }
    const failed = results.filter((item) => !item.ok).length;
    console.log(`Sonuç: ${results.length} geçti, çıkış ${process.exitCode || 0}`);
    void failed;
    process.exit(process.exitCode || 0);
  });
