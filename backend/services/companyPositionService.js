'use strict';

/**
 * Ortak firma ekranının okuma özeti.
 * Yeni bakiye tablosu yazılmaz. Tutarlar kaynak belgelerden hesaplanır.
 * Dönem şimdilik tüm zamanlardır. document_date, posting_date ve signed_on
 * kolonları durur; yıl kopyası firma açılmaz.
 *
 * Müşteri sözleşmesi: projects.customer_party_id üzerinden project_contract_lines.
 * Sözleşmede taslak/iptal kolonu yoktur. Kayıtlı her kalem girer.
 * documentation_status fatura türüdür, tutarı dışlamaz.
 * Kesinleşmiş alacak varsa hesap tabanı o tutardır. Yoksa imza bedelidir.
 * Alınan ödeme, kaleme bağlanan proje tahsilatıdır.
 * Kalan = taban - alınan. Eksi yazılmaz.
 *
 * Tedarikçi: posted debt finance_supplier_bills, reversed_by boş.
 * Talep, sipariş ve mal kabul eklenmez. Bu tüm tarihsel ticaret değildir.
 * Ödeme: terslenmemiş settlement ve historical_link tahsisleri.
 * Müşteri alacağı ile tedarikçi borcu mahsuplaşmaz.
 */

const { query } = require('../config/db');
const { FinanceError } = require('./financeService');
const { gateUser } = require('../middleware/permissionGate');
const companies = require('./companyService');
const { loadContractBases, toDb } = require('./contractBase');

const INCLUSION = {
  contracts: 'Kesin alacak varsa o tutar, yoksa imza bedeli. Kalem para biriminde toplanır. customer_party_id boş projeler yok.',
  collected: 'Sözleşme kalemine bağlanan proje tahsilatı. Genel kasa girişi, kaleme bağlanmadıkça tahsilat değildir.',
  openReceivable: 'Taban eksi alınan. Eksi yazılmaz. Fazla tahsilat kalana eklenmez.',
  postedBills: 'status=posted, bill_role=debt, reversed_by boş. Talep, sipariş ve mal kabul eklenmez.',
  paid: 'Terslenmemiş settlement ve historical_link tahsisleri. Ödenmemiş sipariş yok.'
};

function denied() {
  return { restricted: true, schemaPending: false, amounts: null };
}

function pending() {
  return { restricted: false, schemaPending: true, amounts: null };
}

function group(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const id = Number(row.party_id);
    if (!map.has(id)) map.set(id, []);
    map.get(id).push({
      currencyCode: row.currency_code,
      amount: row.amount == null ? '0.000000' : String(row.amount)
    });
  }
  return map;
}

function fieldFor(access, map, partyId) {
  if (access === 'restricted') return denied();
  if (access === 'pending') return pending();
  const amounts = map.get(Number(partyId)) || [];
  return { restricted: false, schemaPending: false, amounts };
}

async function safeRows(sql, params) {
  try {
    return { rows: await query(sql, params), pending: false };
  } catch (err) {
    if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) {
      return { rows: [], pending: true };
    }
    throw err;
  }
}

async function accessOf(userId) {
  const [contracts, receivables, bills, payables, projects, purchasing] = await Promise.all([
    gateUser(userId, ['projects.contracts.view']),
    gateUser(userId, ['finance.receivables.view']),
    gateUser(userId, ['finance.bills.view']),
    gateUser(userId, ['finance.payables.view']),
    gateUser(userId, ['projects.view']),
    gateUser(userId, ['purchasing.orders.view', 'module.purchasing'], 'any')
  ]);
  return { contracts, receivables, bills, payables, projects, purchasing };
}

function sideOf(value) {
  const side = String(value || '');
  if (side !== 'customer' && side !== 'supplier') {
    throw new FinanceError('COMPANY_SIDE', 'Sekme müşteri veya tedarikçi olmalıdır.');
  }
  return side;
}

function sumBases(bases, pick) {
  const totals = new Map();
  for (const line of bases) {
    if (!line.partyId) continue;
    const key = `${line.partyId}:${line.currency}`;
    const current = totals.get(key) || { party_id: line.partyId, currency_code: line.currency, amount: 0n };
    current.amount += pick(line);
    totals.set(key, current);
  }
  return [...totals.values()].map((row) => ({
    party_id: row.party_id,
    currency_code: row.currency_code,
    amount: toDb(row.amount)
  }));
}

async function customerMaps(flags) {
  let bases = [];
  let pendingBases = false;
  if (flags.contracts || flags.receivables) {
    try {
      bases = await loadContractBases();
    } catch (err) {
      if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) pendingBases = true;
      else throw err;
    }
  }
  const contractRows = pendingBases ? [] : sumBases(bases, (line) => line.base);
  const collectedRows = pendingBases ? [] : sumBases(bases, (line) => line.collected);
  const openRows = pendingBases ? [] : sumBases(bases, (line) => line.remaining);
  return {
    contracts: flags.contracts ? (pendingBases ? 'pending' : 'ok') : 'restricted',
    receivables: flags.receivables ? (pendingBases ? 'pending' : 'ok') : 'restricted',
    contractMap: group(contractRows),
    collectedMap: group(collectedRows),
    openMap: group(openRows)
  };
}

async function supplierMaps(flags) {
  const canBills = flags.bills || flags.payables;
  const posted = canBills
    ? await safeRows(
      `SELECT party_id, currency_code, SUM(amount) AS amount
       FROM finance_supplier_bills
       WHERE status = 'posted' AND bill_role = 'debt' AND reversed_by_bill_id IS NULL
       GROUP BY party_id, currency_code`
    )
    : { rows: [], pending: false };
  const paid = flags.payables
    ? await safeRows(
      `SELECT b.party_id, b.currency_code, SUM(a.amount) AS amount
       FROM finance_ap_allocations a
       INNER JOIN finance_ap_events e ON e.id = a.event_id
       INNER JOIN finance_supplier_bills b ON b.id = a.bill_id
       WHERE a.reversed_by_allocation_id IS NULL
         AND a.reverses_allocation_id IS NULL
         AND e.event_type IN ('settlement', 'historical_link')
         AND b.status = 'posted'
         AND b.bill_role = 'debt'
         AND b.reversed_by_bill_id IS NULL
       GROUP BY b.party_id, b.currency_code`
    )
    : { rows: [], pending: false };
  const remaining = flags.payables
    ? await safeRows(
      `SELECT b.party_id, b.currency_code, SUM(b.amount - COALESCE(paid.amount, 0)) AS amount
       FROM finance_supplier_bills b
       LEFT JOIN (
         SELECT a.bill_id, SUM(a.amount) AS amount
         FROM finance_ap_allocations a
         INNER JOIN finance_ap_events e ON e.id = a.event_id
         WHERE a.reversed_by_allocation_id IS NULL
           AND a.reverses_allocation_id IS NULL
           AND e.event_type IN ('settlement', 'historical_link')
         GROUP BY a.bill_id
       ) paid ON paid.bill_id = b.id
       WHERE b.status = 'posted' AND b.bill_role = 'debt' AND b.reversed_by_bill_id IS NULL
       GROUP BY b.party_id, b.currency_code`
    )
    : { rows: [], pending: false };
  return {
    bills: canBills ? (posted.pending ? 'pending' : 'ok') : 'restricted',
    payables: flags.payables ? ((paid.pending || remaining.pending) ? 'pending' : 'ok') : 'restricted',
    postedMap: group(posted.rows),
    paidMap: group(paid.rows),
    remainingMap: group(remaining.rows)
  };
}

async function unlinkedCounts(flags, side) {
  const result = { projects: null, suppliers: null };
  if (side === 'customer' && flags.projects) {
    const rows = await safeRows(
      `SELECT COUNT(*) AS n FROM projects WHERE customer_party_id IS NULL`
    );
    result.projects = rows.pending ? null : Number(rows.rows[0]?.n || 0);
    if (rows.pending) result.projectsPending = true;
  }
  if (side === 'supplier' && flags.purchasing) {
    const rows = await safeRows(
      `SELECT COUNT(*) AS n
       FROM purchase_suppliers s
       WHERE NOT EXISTS (
         SELECT 1 FROM finance_party_supplier_links l WHERE l.purchase_supplier_id = s.id
       )`
    );
    result.suppliers = rows.pending ? null : Number(rows.rows[0]?.n || 0);
    if (rows.pending) result.suppliersPending = true;
  }
  return result;
}

async function listSummaries(userId, role) {
  const side = sideOf(role);
  const flags = await accessOf(userId);
  await companies.listCompanies({ role: 'all', active: 'all', q: '' });
  const idRows = await query(
    side === 'customer'
      ? 'SELECT id FROM finance_parties WHERE is_customer = 1'
      : 'SELECT id FROM finance_parties WHERE is_supplier = 1'
  );
  const customer = side === 'customer' ? await customerMaps(flags) : null;
  const supplier = side === 'supplier' ? await supplierMaps(flags) : null;
  const rows = {};
  for (const company of idRows) {
    if (side === 'customer') {
      rows[company.id] = {
        contracts: fieldFor(customer.contracts, customer.contractMap, company.id),
        collected: fieldFor(customer.receivables, customer.collectedMap, company.id),
        openReceivable: fieldFor(customer.receivables, customer.openMap, company.id)
      };
    } else {
      rows[company.id] = {
        postedBills: fieldFor(supplier.bills, supplier.postedMap, company.id),
        paid: fieldFor(supplier.payables, supplier.paidMap, company.id),
        remaining: fieldFor(supplier.payables, supplier.remainingMap, company.id)
      };
    }
  }
  return {
    period: 'all_time',
    side,
    inclusion: side === 'customer'
      ? { contracts: INCLUSION.contracts, collected: INCLUSION.collected, openReceivable: INCLUSION.openReceivable }
      : { postedBills: INCLUSION.postedBills, paid: INCLUSION.paid },
    unlinked: await unlinkedCounts(flags, side),
    rows
  };
}

function moneyRows(rows, mapRow) {
  return (rows || []).map(mapRow);
}

async function companyPosition(userId, partyId, role) {
  const side = sideOf(role);
  const company = await companies.getCompany(partyId);
  if (!company) return null;
  const flags = await accessOf(userId);
  const base = {
    company: {
      id: company.id,
      code: company.code,
      name: company.name,
      isCustomer: company.isCustomer,
      isSupplier: company.isSupplier
    },
    side,
    period: 'all_time'
  };
  if (side === 'customer') {
    const projects = flags.projects
      ? await safeRows(
        `SELECT id, project_code, project_name, status
         FROM projects
         WHERE customer_party_id = ?
         ORDER BY project_code
         LIMIT 200`,
        [partyId]
      )
      : { rows: [], pending: false };
    let bases = [];
    let basePending = false;
    if (flags.contracts || flags.receivables) {
      try {
        bases = await loadContractBases({ partyId });
      } catch (err) {
        if (err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR')) basePending = true;
        else throw err;
      }
    }
    const byLine = new Map(bases.map((line) => [line.lineId, line]));
    const collections = flags.receivables
      ? await safeRows(
        `SELECT r.received_on, a.closed_amount, a.closed_currency_code,
                p.id AS project_id, p.project_code, c.contract_no, l.line_name
         FROM project_receipt_allocations a
         INNER JOIN project_receipts r ON r.id = a.receipt_id
         INNER JOIN project_contract_lines l ON l.id = a.contract_line_id
         INNER JOIN project_contracts c ON c.id = l.contract_id
         INNER JOIN projects p ON p.id = c.project_id
         WHERE p.customer_party_id = ?
           AND a.closed_currency_code = l.currency_code
         ORDER BY r.received_on DESC, a.id DESC
         LIMIT 200`,
        [partyId]
      )
      : { rows: [], pending: false };
    const receivables = flags.receivables
      ? await safeRows(
        `SELECT r.id, r.document_no, r.posting_date, r.currency_code, r.amount, r.source_contract_line_id,
                p.id AS project_id, p.project_code
         FROM finance_customer_receivables r
         INNER JOIN projects p ON p.id = r.project_id
         WHERE r.party_id = ?
           AND r.status = 'posted'
           AND r.receivable_role = 'debt'
           AND r.reversed_by_receivable_id IS NULL
         ORDER BY r.posting_date DESC, r.id DESC
         LIMIT 200`,
        [partyId]
      )
      : { rows: [], pending: false };
    return {
      ...base,
      projects: flags.projects
        ? {
          restricted: false,
          schemaPending: projects.pending,
          rows: moneyRows(projects.rows, (row) => ({
            id: Number(row.id),
            code: row.project_code,
            name: row.project_name,
            status: row.status
          }))
        }
        : { restricted: true, schemaPending: false, rows: null },
      contracts: flags.contracts
        ? {
          restricted: false,
          schemaPending: basePending,
          rows: bases.slice(0, 200).map((line) => ({
            projectId: line.projectId,
            projectCode: line.projectCode,
            contractNo: line.contractNo,
            signedOn: line.signedOn,
            lineName: line.lineName,
            currencyCode: line.currency,
            amount: toDb(line.signed),
            confirmedAmount: line.confirmed == null ? null : toDb(line.confirmed),
            collected: toDb(line.collected),
            remaining: toDb(line.remaining),
            overpayment: toDb(line.over)
          }))
        }
        : { restricted: true, schemaPending: false, rows: null },
      collections: flags.receivables
        ? {
          restricted: false,
          schemaPending: collections.pending,
          rows: moneyRows(collections.rows, (row) => ({
            receivedOn: row.received_on,
            amount: String(row.closed_amount),
            currencyCode: row.closed_currency_code,
            contractNo: row.contract_no,
            lineName: row.line_name,
            projectId: Number(row.project_id),
            projectCode: row.project_code
          }))
        }
        : { restricted: true, schemaPending: false, rows: null },
      receivables: flags.receivables
        ? {
          restricted: false,
          schemaPending: receivables.pending || basePending,
          rows: moneyRows(receivables.rows, (row) => {
            const line = byLine.get(Number(row.source_contract_line_id));
            const winner = line && line.finalId === Number(row.id);
            return {
              documentNo: row.document_no,
              postingDate: row.posting_date,
              currencyCode: row.currency_code,
              amount: winner ? toDb(line.confirmed) : String(row.amount),
              collected: winner ? toDb(line.collected) : toDb(0n),
              openAmount: winner ? toDb(line.remaining) : toDb(0n),
              projectId: Number(row.project_id),
              projectCode: row.project_code
            };
          })
        }
        : { restricted: true, schemaPending: false, rows: null }
    };
  }

  const canBills = flags.bills || flags.payables;
  const bills = canBills
    ? await safeRows(
      `SELECT b.document_no, b.description, b.document_date, b.posting_date, b.due_date, b.currency_code, b.amount,
              COALESCE(paid.amount, 0) AS paid,
              (b.amount - COALESCE(paid.amount, 0)) AS open_amount
       FROM finance_supplier_bills b
       LEFT JOIN (
         SELECT a.bill_id, SUM(a.amount) AS amount
         FROM finance_ap_allocations a
         INNER JOIN finance_ap_events e ON e.id = a.event_id
         WHERE a.reversed_by_allocation_id IS NULL
           AND a.reverses_allocation_id IS NULL
           AND e.event_type IN ('settlement', 'historical_link')
         GROUP BY a.bill_id
       ) paid ON paid.bill_id = b.id
       WHERE b.party_id = ?
         AND b.status = 'posted'
         AND b.bill_role = 'debt'
         AND b.reversed_by_bill_id IS NULL
       ORDER BY b.posting_date DESC, b.id DESC
       LIMIT 200`,
      [partyId]
    )
    : { rows: [], pending: false };
  const payments = flags.payables
    ? await safeRows(
      `SELECT e.event_no, e.created_at, a.amount, b.currency_code, b.document_no AS bill_no,
              b.description AS bill_description, d.document_no AS payment_no
       FROM finance_ap_allocations a
       INNER JOIN finance_ap_events e ON e.id = a.event_id
       INNER JOIN finance_supplier_bills b ON b.id = a.bill_id
       LEFT JOIN finance_documents d ON d.id = e.payment_document_id
       WHERE b.party_id = ?
         AND a.reversed_by_allocation_id IS NULL
         AND a.reverses_allocation_id IS NULL
         AND e.event_type IN ('settlement', 'historical_link')
         AND b.status = 'posted'
         AND b.bill_role = 'debt'
         AND b.reversed_by_bill_id IS NULL
       ORDER BY e.id DESC
       LIMIT 200`,
      [partyId]
    )
    : { rows: [], pending: false };
  return {
    ...base,
    bills: canBills
      ? {
        restricted: false,
        schemaPending: bills.pending,
        rows: moneyRows(bills.rows, (row) => ({
          documentNo: row.document_no,
          description: row.description || null,
          documentDate: row.document_date,
          postingDate: row.posting_date,
          dueDate: row.due_date,
          currencyCode: row.currency_code,
          amount: String(row.amount),
          paid: String(row.paid),
          openAmount: String(row.open_amount)
        }))
      }
      : { restricted: true, schemaPending: false, rows: null },
    payments: flags.payables
      ? {
        restricted: false,
        schemaPending: payments.pending,
        rows: moneyRows(payments.rows, (row) => ({
          eventNo: row.event_no,
          createdAt: row.created_at,
          amount: String(row.amount),
          currencyCode: row.currency_code,
          billNo: row.bill_no,
          billDescription: row.bill_description || null,
          paymentNo: row.payment_no || null
        }))
      }
      : { restricted: true, schemaPending: false, rows: null }
  };
}

module.exports = {
  INCLUSION,
  listSummaries,
  companyPosition
};
