'use strict';

const { query } = require('../config/db');
const { createNotification } = require('./notificationService');
const { resolveHrReportingRate } = require('./hrFxService');
const { lockAmounts } = require('./projectFx');
const fin = require('./financeService');
const { ARCHIVED_MESSAGE } = require('./projectEntryGuard');

const { FinanceError } = fin;
const {
  postCore,
  requireAmount,
  requireDates,
  cleanText,
  asDate,
  toDb
} = fin.internals;

const REPORT_PERM = 'finance.day_report.view';

function divRound(numer, denom) {
  if (denom <= 0n) throw new FinanceError('RATE_INVALID', 'Kur sıfırdan büyük olmalıdır.');
  return (numer + denom / 2n) / denom;
}

function parseRate(value) {
  if (value == null || String(value).trim() === '') {
    throw new FinanceError('RATE_REQUIRED', 'Kur zorunludur.');
  }
  let raw = String(value).trim().replace(/\s/g, '');
  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) raw = raw.replace(/\./g, '').replace(',', '.');
    else throw new FinanceError('RATE_INVALID', 'Kur biçimi geçersiz.');
  } else if (lastComma >= 0) {
    raw = raw.replace(',', '.');
  }
  if (!/^\d+(\.\d{1,8})?$/.test(raw)) {
    throw new FinanceError('RATE_INVALID', 'Kur biçimi geçersiz.');
  }
  const [whole, frac = ''] = raw.split('.');
  const scale = 10n ** BigInt(frac.length || 0);
  const numer = BigInt(Number(whole)) * scale + BigInt(Number(frac || '0'));
  if (numer <= 0n) throw new FinanceError('RATE_INVALID', 'Kur sıfırdan büyük olmalıdır.');
  const text = frac ? `${whole}.${frac}` : whole;
  return { numer, scale, text };
}

function parseCommissionBps(value) {
  if (value == null || String(value).trim() === '') return null;
  let raw = String(value).trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw new FinanceError('COMMISSION_INVALID', 'Komisyon yüzde olarak, en fazla iki ondalık yazılır.');
  }
  const [whole, frac = ''] = raw.split('.');
  const bps = BigInt(Number(whole)) * 100n + BigInt(Number((frac || '0').padEnd(2, '0')));
  if (bps <= 0n || bps >= 10000n) {
    throw new FinanceError('COMMISSION_INVALID', 'Komisyon 0 ile 100 arasında olmalıdır.');
  }
  return bps;
}

function percentToDb(bps) {
  if (bps == null) return null;
  const whole = bps / 100n;
  const frac = (bps % 100n).toString().padStart(2, '0');
  return `${whole.toString()}.${frac}00`;
}

function quoteFxExchange(body) {
  const source = requireAmount(body.sourceAmount);
  const bps = parseCommissionBps(body.commissionPercent);
  const hasNet = body.targetAmount != null && String(body.targetAmount).trim() !== '';
  let gross;
  let net;
  let commission;
  let rate = null;
  let rateBasis = null;
  if (hasNet) {
    net = requireAmount(body.targetAmount);
    if (bps == null) {
      gross = net;
      commission = 0n;
    } else {
      gross = divRound(net * 10000n, 10000n - bps);
      commission = gross - net;
      if (commission < 0n) {
        gross = net;
        commission = 0n;
      }
    }
  } else {
    const parts = parseRate(body.rate);
    rateBasis = body.rateBasis === 'per_source' || body.rateBasis === 'per_target' ? body.rateBasis : null;
    if (!rateBasis) throw new FinanceError('RATE_BASIS', 'Kur yönü seçilmelidir.');
    gross = rateBasis === 'per_source'
      ? divRound(source * parts.numer, parts.scale)
      : divRound(source * parts.scale, parts.numer);
    if (gross <= 0n) throw new FinanceError('NET_INVALID', 'Kur karşılığı sıfırdan büyük olmalıdır.');
    if (bps == null) {
      net = gross;
      commission = 0n;
    } else {
      net = divRound(gross * (10000n - bps), 10000n);
      commission = gross - net;
    }
    if (net <= 0n) {
      throw new FinanceError('NET_INVALID', 'Komisyon sonrası kasaya giren tutar sıfırdan büyük olmalıdır.');
    }
    rate = parts.text;
  }
  return {
    sourceAmount: toDb(source),
    grossTarget: toDb(gross),
    netTarget: toDb(net),
    commissionAmount: bps == null ? null : toDb(commission),
    commissionPercent: percentToDb(bps),
    rate,
    rateBasis
  };
}

async function postFxExchange(userId, body) {
  const dates = requireDates(body);
  const fromId = Number(body.fromAccountId);
  const toId = Number(body.toAccountId);
  if (!Number.isInteger(fromId) || fromId < 1 || !Number.isInteger(toId) || toId < 1) {
    throw new FinanceError('ACCOUNT_REQUIRED', 'Kaynak ve hedef hesap seçilmelidir.');
  }
  if (fromId === toId) throw new FinanceError('SAME_ACCOUNT', 'Aynı hesaba çevirme yapılamaz.', 409);
  const quote = quoteFxExchange(body);
  const reason = cleanText(body.reason, 500);
  const sourceMinor = requireAmount(quote.sourceAmount);
  const netMinor = requireAmount(quote.netTarget);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'fx_exchange',
    amount: sourceMinor,
    dates,
    accountIds: [fromId, toId],
    reason,
    canonical: {
      docType: 'fx_exchange',
      fromAccountId: fromId,
      toAccountId: toId,
      sourceAmount: quote.sourceAmount,
      netTarget: quote.netTarget,
      commissionPercent: quote.commissionPercent || '',
      rate: quote.rate || '',
      rateBasis: quote.rateBasis || '',
      documentDate: dates.documentDate,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      reason: reason || ''
    },
    async prepare(conn) {
      const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id IN (?,?)', [fromId, toId]);
      const from = rows.find((row) => Number(row.id) === fromId);
      const to = rows.find((row) => Number(row.id) === toId);
      if (!from || !to) throw new FinanceError('ACCOUNT_REQUIRED', 'Hesap bulunamadı.', 404);
      fin.internals.assertActive(from);
      fin.internals.assertActive(to);
      if (!['cash', 'bank'].includes(from.account_type) || !['cash', 'bank'].includes(to.account_type)) {
        throw new FinanceError('ACCOUNT_TYPE', 'Kur çevirme yalnız kasa ve banka hesapları arasındadır.', 422);
      }
      if (from.currency_code === to.currency_code) {
        throw new FinanceError(
          'CURRENCY_MATCH',
          'Aynı para birimi virmandır. Kur çevirme farklı para birimleri arasındadır.',
          409
        );
      }
      this.currency = from.currency_code;
      this.fromAccountId = fromId;
      this.toAccountId = toId;
      this.legs = [
        { accountId: fromId, direction: 'out', amount: sourceMinor, currency: from.currency_code },
        { accountId: toId, direction: 'in', amount: netMinor, currency: to.currency_code }
      ];
      let commissionLock = null;
      let reportingCurrency = null;
      if (to.account_type === 'cash' && Number(quote.commissionAmount || 0) > 0) {
        const fx = await resolveHrReportingRate();
        if (fx && !fx.error) {
          try {
            commissionLock = lockAmounts({
              amount: Number(quote.commissionAmount),
              currency: to.currency_code,
              localCurrency: fx.local,
              reportingCurrency: fx.reporting,
              fxLocalPerReporting: fx.rate
            });
            reportingCurrency = fx.reporting;
          } catch {
            commissionLock = null;
          }
        }
      }
      this.fxDetail = {
        targetAmount: quote.netTarget,
        targetCurrency: to.currency_code,
        commissionPercent: quote.commissionPercent,
        commissionAmount: quote.commissionAmount,
        rate: quote.rate,
        rateBasis: quote.rateBasis,
        commissionReportingLocked: commissionLock?.amountReporting ?? null,
        reportingCurrencyCode: reportingCurrency,
        fxLocalPerReporting: commissionLock?.fxLocalPerReporting ?? null
      };
    },
    async afterInsert(conn, documentId) {
      const detail = this.fxDetail;
      await conn.query(
        `INSERT INTO finance_fx_details
          (document_id, target_amount, target_currency, commission_percent, commission_amount,
           commission_reporting_locked, reporting_currency_code, fx_local_per_reporting, rate, rate_basis)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [
          documentId,
          detail.targetAmount,
          detail.targetCurrency,
          detail.commissionPercent,
          detail.commissionAmount,
          detail.commissionReportingLocked,
          detail.reportingCurrencyCode,
          detail.fxLocalPerReporting,
          detail.rate,
          detail.rateBasis
        ]
      );
    }
  });
}

function nameKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
}

function localToday() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function expenseDates(body) {
  const occurredOn = fin.internals.asDate(body.occurredOn);
  if (!occurredOn) throw new FinanceError('DATE_REQUIRED', 'Gerçekleşme tarihi zorunludur.');
  return {
    documentDate: occurredOn,
    occurredOn,
    postingDate: localToday()
  };
}

async function ensureExpenseCategory(conn, userId, body) {
  const named = cleanText(body.categoryName, 160);
  const categoryId = Number(body.categoryId);
  if (Number.isInteger(categoryId) && categoryId > 0) {
    const [rows] = await conn.query(
      'SELECT id, name FROM finance_expense_categories WHERE id = ? AND is_active = 1',
      [categoryId]
    );
    if (!rows.length) throw new FinanceError('CATEGORY_NOT_FOUND', 'Ödeme türü bulunamadı.', 404);
    if (!named || nameKey(named) === nameKey(rows[0].name)) return rows[0];
  }
  if (!named) throw new FinanceError('CATEGORY_REQUIRED', 'Ödeme türü zorunludur.');
  const key = nameKey(named);
  const [existing] = await conn.query(
    'SELECT id, name, is_active FROM finance_expense_categories WHERE name_key = ?',
    [key]
  );
  if (existing.length) {
    if (!existing[0].is_active) {
      await conn.query('UPDATE finance_expense_categories SET is_active = 1 WHERE id = ?', [existing[0].id]);
    }
    return existing[0];
  }
  try {
    const [inserted] = await conn.query(
      'INSERT INTO finance_expense_categories (name, name_key, created_by) VALUES (?,?,?)',
      [named, key, userId || null]
    );
    return { id: Number(inserted.insertId), name: named };
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') throw err;
    const [again] = await conn.query(
      'SELECT id, name FROM finance_expense_categories WHERE name_key = ?',
      [key]
    );
    if (!again.length) throw err;
    return again[0];
  }
}

async function createExpenseCategory(userId, body) {
  return fin.internals.financeTransaction(async (conn) => {
    const category = await ensureExpenseCategory(conn, userId, body);
    return { id: Number(category.id), name: category.name };
  });
}

async function listExpenseCatalog() {
  const categories = await query(
    `SELECT id, name FROM finance_expense_categories
     WHERE is_active = 1
     ORDER BY name
     LIMIT 300`
  );
  let employees = [];
  try {
    employees = await query(
      `SELECT id, full_name, employee_no
       FROM hr_employees
       WHERE employment_status = 'active'
       ORDER BY full_name
       LIMIT 300`
    );
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
  }
  const pastPayees = await query(
    `SELECT de.payee_name AS name, MAX(d.occurred_on) AS last_on
     FROM finance_daily_expenses de
     INNER JOIN finance_documents d ON d.id = de.document_id
     WHERE de.payee_name IS NOT NULL AND d.reversed_by_id IS NULL
     GROUP BY de.payee_name
     ORDER BY last_on DESC
     LIMIT 100`
  );
  const recent = await query(
    `SELECT d.id, d.occurred_on, d.amount, d.currency_code, d.from_account_id,
            de.expense_name, de.payee_name, de.employee_id, de.project_id, de.category_id,
            c.name AS category_name, p.project_code, p.project_name
     FROM finance_daily_expenses de
     INNER JOIN finance_documents d ON d.id = de.document_id
     LEFT JOIN finance_expense_categories c ON c.id = de.category_id
     LEFT JOIN projects p ON p.id = de.project_id
     INNER JOIN (
       SELECT de2.expense_name AS expense_name, MAX(d2.id) AS document_id
       FROM finance_daily_expenses de2
       INNER JOIN finance_documents d2 ON d2.id = de2.document_id
       WHERE d2.reversed_by_id IS NULL
         AND d2.doc_type = 'daily_expense'
         AND de2.expense_name IS NOT NULL
         AND TRIM(de2.expense_name) <> ''
       GROUP BY de2.expense_name
     ) latest ON latest.document_id = d.id AND latest.expense_name = de.expense_name
     WHERE d.reversed_by_id IS NULL
     ORDER BY d.occurred_on DESC, d.id DESC
     LIMIT 150`
  );
  const people = [];
  const seen = new Set();
  for (const row of employees) {
    const name = String(row.full_name || '').trim();
    if (!name) continue;
    seen.add(nameKey(name));
    people.push({
      id: Number(row.id),
      name,
      code: row.employee_no || null,
      source: 'employee'
    });
  }
  for (const row of pastPayees) {
    const name = String(row.name || '').trim();
    if (!name || seen.has(nameKey(name))) continue;
    seen.add(nameKey(name));
    people.push({ id: null, name, code: null, source: 'payee' });
  }
  return {
    categories: categories.map((row) => ({ id: Number(row.id), name: row.name })),
    people,
    recent: recent.map((row) => ({
      id: Number(row.id),
      occurredOn: fin.internals.asDate(row.occurred_on),
      amount: toDb(fin.internals.parseExact(row.amount)),
      currencyCode: row.currency_code,
      accountId: row.from_account_id ? Number(row.from_account_id) : null,
      expenseName: row.expense_name || '',
      payeeName: row.payee_name || '',
      employeeId: row.employee_id ? Number(row.employee_id) : null,
      projectId: row.project_id ? Number(row.project_id) : null,
      projectCode: row.project_code || null,
      projectName: row.project_name || null,
      categoryId: row.category_id ? Number(row.category_id) : null,
      categoryName: row.category_name || ''
    }))
  };
}

function readDailyLine(body) {
  const amount = requireAmount(body.amount);
  const accountId = Number(body.accountId);
  if (!Number.isInteger(accountId) || accountId < 1) {
    throw new FinanceError('ACCOUNT_REQUIRED', 'Hesap seçilmelidir.');
  }
  const expenseName = cleanText(body.expenseName, 160);
  if (!expenseName) throw new FinanceError('EXPENSE_NAME_REQUIRED', 'Harcama adı zorunludur.');
  const categoryName = cleanText(body.categoryName, 160);
  if (!categoryName) throw new FinanceError('CATEGORY_REQUIRED', 'Ödeme türü zorunludur.');
  const payeeName = cleanText(body.payeeName, 160);
  const employeeId = Number(body.employeeId);
  const projectId = Number(body.projectId);
  const hasProject = Number.isInteger(projectId) && projectId > 0;
  return {
    amount,
    accountId,
    expenseName,
    categoryName,
    categoryId: Number.isInteger(Number(body.categoryId)) ? Number(body.categoryId) : 0,
    payeeName,
    employeeId: Number.isInteger(employeeId) && employeeId > 0 ? employeeId : 0,
    projectId: hasProject ? projectId : 0,
    hasProject,
    scope: hasProject ? 'project' : 'factory'
  };
}

async function writeDailyExpense(conn, userId, body, dates) {
  const line = readDailyLine(body);
  return fin.internals.postDocumentWithin(conn, userId, {
    docType: 'daily_expense',
    amount: line.amount,
    dates,
    accountIds: [line.accountId],
    reason: line.expenseName,
    async prepare(conn) {
      const [rows] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [line.accountId]);
      const account = rows[0];
      fin.internals.assertActive(account);
      if (!['cash', 'bank', 'prepaid_card'].includes(account.account_type)) {
        throw new FinanceError('ACCOUNT_TYPE', 'Günlük harcama için geçerli bir hesap seçilmelidir.', 422);
      }
      if (line.hasProject) {
        const [projects] = await conn.query('SELECT id, status, archived_at FROM projects WHERE id = ?', [line.projectId]);
        if (!projects.length) throw new FinanceError('PROJECT_NOT_FOUND', 'Proje bulunamadı.', 404);
        if (projects[0].status === 'archived' || projects[0].archived_at) {
          throw new FinanceError('PROJECT_ARCHIVED', ARCHIVED_MESSAGE, 409);
        }
      }
      let storedPayee = line.payeeName;
      let storedEmployee = null;
      if (line.payeeName && line.employeeId > 0) {
        const [people] = await conn.query(
          'SELECT id, full_name FROM hr_employees WHERE id = ?',
          [line.employeeId]
        );
        if (people.length && nameKey(people[0].full_name) === nameKey(line.payeeName)) {
          storedEmployee = Number(people[0].id);
          storedPayee = people[0].full_name;
        }
      }
      const category = await ensureExpenseCategory(conn, userId, {
        categoryName: line.categoryName,
        categoryId: line.categoryId
      });
      const fx = await resolveHrReportingRate();
      let reportingLock = null;
      if (fx && !fx.error) {
        try {
          reportingLock = lockAmounts({
            amount: Number(toDb(line.amount)),
            currency: account.currency_code,
            localCurrency: fx.local,
            reportingCurrency: fx.reporting,
            fxLocalPerReporting: fx.rate
          });
        } catch {
          reportingLock = null;
        }
      }
      this.currency = account.currency_code;
      this.fromAccountId = line.accountId;
      this.legs = [{ accountId: line.accountId, direction: 'out', amount: line.amount, currency: account.currency_code }];
      this.expense = {
        categoryId: Number(category.id),
        expenseName: line.expenseName,
        payeeName: storedPayee,
        employeeId: storedEmployee,
        scope: line.scope,
        projectId: line.hasProject ? line.projectId : null,
        amountReportingLocked: reportingLock?.amountReporting ?? null,
        reportingCurrencyCode: reportingLock ? fx.reporting : null,
        fxLocalPerReporting: reportingLock?.fxLocalPerReporting ?? null
      };
    },
    async afterInsert(conn, documentId) {
      await conn.query(
        `INSERT INTO finance_daily_expenses
          (document_id, category_id, expense_name, payee_name, employee_id, scope, project_id,
           amount_reporting_locked, reporting_currency_code, fx_local_per_reporting)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [
          documentId,
          this.expense.categoryId,
          this.expense.expenseName,
          this.expense.payeeName,
          this.expense.employeeId,
          this.expense.scope,
          this.expense.projectId,
          this.expense.amountReportingLocked,
          this.expense.reportingCurrencyCode,
          this.expense.fxLocalPerReporting
        ]
      );
    }
  });
}

async function postDailyExpense(userId, body) {
  const lines = Array.isArray(body.lines) ? body.lines : [body];
  return postDailyExpenseLines(userId, { ...body, lines });
}

async function postDailyExpenseLines(userId, body) {
  const lines = body.lines;
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 40) {
    throw new FinanceError('LINES_REQUIRED', 'En az bir, en fazla 40 harcama satırı yazılır.');
  }
  const dates = expenseDates(body);
  const prepared = lines.map((line) => readDailyLine(line));
  const key = fin.internals.requireKey(body.idempotencyKey);
  const hash = fin.internals.canonicalHash({
    docType: 'daily_expense_batch',
    occurredOn: dates.occurredOn,
    postingDate: dates.postingDate,
    lines: prepared.map((line) => ({
      accountId: line.accountId,
      amount: toDb(line.amount),
      categoryName: line.categoryName,
      categoryId: line.categoryId,
      expenseName: line.expenseName,
      payeeName: line.payeeName || '',
      employeeId: line.employeeId,
      projectId: line.projectId
    }))
  });
  try {
    return await fin.internals.financeTransaction(async (conn) => {
      await fin.internals.claimIdempotency(conn, key, hash, userId);
      const documents = [];
      for (const line of lines) {
        const posted = await writeDailyExpense(conn, userId, line, dates);
        documents.push(posted.document);
      }
      await fin.internals.completeIdempotency(conn, key, {
        documentId: documents[0].id,
        resultKind: 'document',
        resultId: documents[0].id
      });
      return { replay: false, count: documents.length, document: documents[0] };
    });
  } catch (err) {
    if (err instanceof fin.FinanceReplay) {
      const document = err.documentId ? await fin.getDocument(err.documentId) : null;
      return { replay: true, count: lines.length, document };
    }
    throw err;
  }
}

async function listExpenseProjects() {
  const rows = await query(
    `SELECT id, project_code, project_name
     FROM projects
     WHERE archived_at IS NULL AND status <> 'archived'
     ORDER BY project_code
     LIMIT 500`
  );
  return rows.map((row) => ({
    id: Number(row.id),
    code: row.project_code,
    name: row.project_name
  }));
}

async function movementNet(accountId, day, comparison, direction) {
  const sql = direction
    ? `SELECT COALESCE(SUM(m.amount), 0) AS total
       FROM finance_movements m
       INNER JOIN finance_documents d ON d.id = m.document_id
       WHERE m.account_id = :accountId AND d.occurred_on ${comparison} :day AND m.direction = :direction`
    : `SELECT COALESCE(SUM(CASE WHEN m.direction = 'in' THEN m.amount ELSE -m.amount END), 0) AS total
       FROM finance_movements m
       INNER JOIN finance_documents d ON d.id = m.document_id
       WHERE m.account_id = :accountId AND d.occurred_on ${comparison} :day`;
  const params = { accountId, day };
  if (direction) params.direction = direction;
  const rows = await query(sql, params);
  return fin.internals.parseExact(rows[0].total);
}

function mapLine(row) {
  const line = {
    documentId: Number(row.id),
    documentNo: row.document_no,
    docType: row.doc_type,
    direction: row.direction,
    amount: toDb(fin.internals.parseExact(row.amount)),
    currencyCode: row.currency_code,
    reason: row.reason || null,
    reversed: Boolean(row.reversed_by_id),
    category: row.category || null,
    categoryName: row.category_name || null,
    expenseName: row.expense_name || null,
    payeeName: row.payee_name || row.advance_employee_name || null,
    scope: row.scope || null,
    projectCode: row.project_code || null,
    projectName: row.project_name || null,
    commissionAmount: row.commission_amount != null ? toDb(fin.internals.parseExact(row.commission_amount)) : null,
    commissionPercent: row.commission_percent != null ? String(row.commission_percent) : null,
    targetAmount: row.target_amount != null ? toDb(fin.internals.parseExact(row.target_amount)) : null,
    targetCurrency: row.target_currency || null,
    countsInTotal: true
  };
  return line;
}

async function getDayReport(date) {
  const day = asDate(date);
  if (!day) throw new FinanceError('DATE_REQUIRED', 'Rapor günü zorunludur.');
  const accounts = await query(
    `SELECT id, account_code, name, account_type, currency_code
     FROM finance_accounts
     WHERE account_type IN ('cash', 'bank') AND is_active = 1
     ORDER BY currency_code, account_type, account_code`
  );
  const closed = await query(
    `SELECT id, closed_at, notified_count
     FROM finance_day_closes
     WHERE business_date = :day`,
    { day }
  );
  const sections = [];
  for (const account of accounts) {
    const opening = await movementNet(account.id, day, '<');
    const inbound = await movementNet(account.id, day, '=', 'in');
    const outbound = await movementNet(account.id, day, '=', 'out');
    const closing = opening + inbound - outbound;
    const rows = await query(
      `SELECT d.id, d.document_no, d.doc_type, d.reason, d.reversed_by_id,
              m.direction, m.amount, m.currency_code,
              fx.target_amount, fx.target_currency, fx.commission_percent, fx.commission_amount,
              de.category, de.scope, de.expense_name, de.payee_name, ec.name AS category_name,
              p.project_code, p.project_name, ea.employee_name AS advance_employee_name
       FROM finance_movements m
       INNER JOIN finance_documents d ON d.id = m.document_id
       LEFT JOIN finance_fx_details fx ON fx.document_id = d.id
       LEFT JOIN finance_daily_expenses de ON de.document_id = d.id
       LEFT JOIN finance_expense_categories ec ON ec.id = de.category_id
       LEFT JOIN projects p ON p.id = de.project_id
       LEFT JOIN finance_employee_advances ea ON ea.document_id = d.id
       WHERE m.account_id = :accountId AND d.occurred_on = :day
       ORDER BY d.id, m.id`,
      { accountId: account.id, day }
    );
    const lines = [];
    for (const row of rows) {
      const line = mapLine(row);
      lines.push(line);
      const showCommission = row.direction === 'in'
        && row.commission_amount != null
        && fin.internals.parseExact(row.commission_amount) > 0n
        && row.target_currency === row.currency_code;
      if (showCommission) {
        lines.push({
          documentId: Number(row.id),
          documentNo: row.document_no,
          docType: 'fx_commission',
          direction: 'commission',
          amount: toDb(fin.internals.parseExact(row.commission_amount)),
          currencyCode: row.target_currency,
          reason: null,
          reversed: false,
          category: null,
          scope: null,
          projectCode: null,
          projectName: null,
          commissionAmount: null,
          commissionPercent: row.commission_percent != null ? String(row.commission_percent) : null,
          targetAmount: null,
          targetCurrency: null,
          countsInTotal: false
        });
      }
    }
    const empty = opening === 0n && inbound === 0n && outbound === 0n;
    if (account.account_type === 'bank' && empty) continue;
    sections.push({
      id: Number(account.id),
      code: account.account_code,
      name: account.name,
      accountType: account.account_type,
      currencyCode: account.currency_code,
      opening: toDb(opening),
      inbound: toDb(inbound),
      outbound: toDb(outbound),
      closing: toDb(closing),
      lines
    });
  }
  return {
    date: day,
    closed: Boolean(closed.length),
    closedAt: closed[0] ? closed[0].closed_at : null,
    notifiedCount: closed[0] ? Number(closed[0].notified_count) : 0,
    accounts: sections
  };
}

async function reportRecipients(conn) {
  const [rows] = await conn.query(
    `SELECT DISTINCT u.id
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN employees e ON e.user_id = u.id AND e.is_active = 1
     WHERE u.is_active = 1
       AND (
         r.slug = 'super_admin'
         OR EXISTS (
           SELECT 1 FROM role_permissions rp
           INNER JOIN permissions p ON p.id = rp.permission_id
           WHERE rp.role_id = r.id AND p.perm_key = ?
         )
         OR EXISTS (
           SELECT 1 FROM user_permissions up
           INNER JOIN permissions p ON p.id = up.permission_id
           WHERE up.user_id = u.id AND p.perm_key = ?
         )
         OR EXISTS (
           SELECT 1 FROM position_permissions pp
           INNER JOIN permissions p ON p.id = pp.permission_id
           WHERE pp.position_id = e.position_id AND p.perm_key = ?
         )
       )`,
    [REPORT_PERM, REPORT_PERM, REPORT_PERM]
  );
  return rows.map((row) => Number(row.id));
}

async function closeDay(userId, body) {
  const day = asDate(body.date || body.occurredOn);
  if (!day) throw new FinanceError('DATE_REQUIRED', 'Kapanacak gün zorunludur.');
  const report = await getDayReport(day);
  if (report.closed) throw new FinanceError('DAY_ALREADY_CLOSED', 'Bu gün zaten kapatılmış.', 409);
  const closeId = await fin.internals.financeTransaction(async (conn) => {
    const recipients = await reportRecipients(conn);
    let inserted;
    try {
      [inserted] = await conn.query(
        `INSERT INTO finance_day_closes (business_date, closed_by, notified_count)
         VALUES (?,?,?)`,
        [day, userId || null, recipients.length]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        throw new FinanceError('DAY_ALREADY_CLOSED', 'Bu gün zaten kapatılmış.', 409);
      }
      throw err;
    }
    return { id: Number(inserted.insertId), recipients };
  });
  let notified = 0;
  for (const targetUserId of closeId.recipients) {
    try {
      await createNotification({
        titleI18nKey: 'notifications.finance.day_report.title',
        messageI18nKey: 'notifications.finance.day_report.message',
        messageVars: { date: day },
        notificationType: 'finance_day_report',
        moduleKey: 'finance',
        entityType: 'finance_day_close',
        entityId: closeId.id,
        severity: 'info',
        targetUserId,
        createdBy: userId || null
      });
      notified += 1;
    } catch (err) {
      // Gün kapanışı durur. Bildirim hatası kapanışı geri almaz.
    }
  }
  if (notified !== closeId.recipients.length) {
    await query(
      'UPDATE finance_day_closes SET notified_count = :notified WHERE id = :id',
      { notified, id: closeId.id }
    );
  }
  return {
    date: day,
    closed: true,
    notifiedCount: notified,
    report: await getDayReport(day)
  };
}

async function postEmployeeAdvance(userId, body) {
  const dates = expenseDates(body);
  const amount = requireAmount(body.amount);
  const accountId = Number(body.accountId);
  const employeeId = Number(body.employeeId);
  if (!Number.isInteger(accountId) || accountId < 1) {
    throw new FinanceError('ACCOUNT_REQUIRED', 'Hesap seçilmelidir.');
  }
  if (!Number.isInteger(employeeId) || employeeId < 1) {
    throw new FinanceError('EMPLOYEE_REQUIRED', 'Personel seçilmelidir.');
  }
  const note = cleanText(body.note, 500);
  return postCore(userId, {
    idempotencyKey: body.idempotencyKey,
    docType: 'employee_advance',
    amount,
    dates,
    accountIds: [accountId],
    reason: note,
    canonical: {
      docType: 'employee_advance',
      amount: toDb(amount),
      accountId,
      employeeId,
      occurredOn: dates.occurredOn,
      postingDate: dates.postingDate,
      note: note || ''
    },
    async prepare(conn) {
      const [accounts] = await conn.query('SELECT * FROM finance_accounts WHERE id = ?', [accountId]);
      const account = accounts[0];
      if (!account) throw new FinanceError('ACCOUNT_NOT_FOUND', 'Hesap bulunamadı.', 404);
      fin.internals.assertActive(account);
      if (!['cash', 'bank'].includes(account.account_type)) {
        throw new FinanceError('ACCOUNT_TYPE', 'Avans kasa veya banka hesabından ödenir.', 422);
      }
      const [lockedPeople] = await conn.query(
        'SELECT id, full_name, employment_status FROM hr_employees WHERE id = ? FOR UPDATE',
        [employeeId]
      );
      if (!lockedPeople.length || lockedPeople[0].employment_status !== 'active') {
        throw new FinanceError('EMPLOYEE_NOT_FOUND', 'Aktif personel bulunamadı.', 404);
      }
      this.currency = account.currency_code;
      this.fromAccountId = accountId;
      this.legs = [{ accountId, direction: 'out', amount, currency: account.currency_code }];
      this.advance = {
        employeeId: Number(lockedPeople[0].id),
        employeeName: String(lockedPeople[0].full_name || '').trim()
      };
    },
    async afterInsert(conn, documentId) {
      await conn.query(
        `INSERT INTO finance_employee_advances (document_id, employee_id, employee_name, note)
         VALUES (?,?,?,?)`,
        [documentId, this.advance.employeeId, this.advance.employeeName, note || null]
      );
    }
  });
}

async function listEmployeeAdvances() {
  const rows = await query(
    `SELECT d.id, d.document_no, d.amount, d.currency_code, d.occurred_on, d.reversed_by_id,
            a.account_code, a.name AS account_name,
            ea.employee_id, ea.employee_name, ea.note, e.employee_no
     FROM finance_employee_advances ea
     INNER JOIN finance_documents d ON d.id = ea.document_id
     INNER JOIN finance_accounts a ON a.id = d.from_account_id
     LEFT JOIN hr_employees e ON e.id = ea.employee_id
     ORDER BY d.occurred_on DESC, d.id DESC
     LIMIT 50`
  );
  const partsByDoc = new Map();
  if (rows.length) {
    const params = {};
    const names = rows.map((row, index) => {
      params[`doc${index}`] = Number(row.id);
      return `:doc${index}`;
    });
    const parts = await query(
      `SELECT document_id, month_key, amount, currency_code
       FROM finance_employee_advance_settlements
       WHERE document_id IN (${names.join(',')})
       ORDER BY month_key`,
      params
    );
    for (const part of parts) {
      const key = Number(part.document_id);
      if (!partsByDoc.has(key)) partsByDoc.set(key, []);
      partsByDoc.get(key).push(part);
    }
  }
  return rows.map((row) => {
    const parts = partsByDoc.get(Number(row.id)) || [];
    const deducted = parts.reduce((sum, part) => sum + fin.internals.parseExact(part.amount), 0n);
    const original = fin.internals.parseExact(row.amount);
    const reversed = Boolean(row.reversed_by_id);
    const remaining = reversed || original <= deducted ? 0n : original - deducted;
    return {
      documentId: Number(row.id),
      documentNo: row.document_no,
      amount: toDb(original),
      deducted: toDb(deducted),
      remaining: toDb(remaining),
      currencyCode: row.currency_code,
      occurredOn: asDate(row.occurred_on),
      reversed,
      accountCode: row.account_code,
      accountName: row.account_name,
      employeeId: Number(row.employee_id),
      employeeName: row.employee_name,
      employeeNo: row.employee_no || null,
      note: row.note || null,
      periods: parts.map((part) => ({
        monthKey: part.month_key,
        amount: toDb(fin.internals.parseExact(part.amount)),
        currencyCode: part.currency_code
      }))
    };
  });
}

module.exports = {
  quoteFxExchange,
  postFxExchange,
  postDailyExpense,
  listExpenseProjects,
  listExpenseCatalog,
  createExpenseCategory,
  getDayReport,
  closeDay,
  postEmployeeAdvance,
  listEmployeeAdvances
};
