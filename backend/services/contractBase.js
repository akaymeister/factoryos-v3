'use strict';

/**
 * Sözleşme kaleminin hesap tabanı.
 * Kesinleşmiş alacak yoksa taban imza bedelidir.
 * Kaleme bağlı tek kesinleşmiş alacak varsa taban o tutardır; imza bedeli silinmez.
 * Alınan ödeme, kaleme bağlanan proje tahsilatıdır.
 * Kalan eksi yazılmaz. Fazlası fazla tahsilattır.
 * Farklı para birimi düşülmez. Rapor tutarı imza kuruyla ölçeklenir.
 */

const { query } = require('../config/db');
const { parseExact, toDb } = require('../utils/exactMoney');

function minor(value) {
  if (value == null || value === '') return 0n;
  return parseExact(value);
}

function scale(base, numerator, denominator) {
  if (denominator <= 0n) return base;
  return (base * numerator + denominator / 2n) / denominator;
}

function nonNeg(value) {
  return value > 0n ? value : 0n;
}

function asNumber(value) {
  return Number(toDb(value));
}

function isoDay(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function recognize(line, closed, final) {
  const signed = minor(line.amount);
  const signedLocal = minor(line.amount_local_locked);
  const signedReporting = minor(line.amount_reporting_locked);
  const collected = minor(closed && closed.closed_amount);
  const collectedLocal = minor(closed && closed.allocated_local);
  const collectedReporting = minor(closed && closed.allocated_reporting);
  let confirmed = null;
  let base = signed;
  let baseLocal = signedLocal;
  let baseReporting = signedReporting;
  if (final && final.currency_code === line.currency_code) {
    confirmed = minor(final.amount);
    base = confirmed;
    baseLocal = scale(signedLocal, confirmed, signed);
    baseReporting = scale(signedReporting, confirmed, signed);
  }
  return {
    lineId: Number(line.id),
    projectId: Number(line.project_id),
    partyId: line.customer_party_id ? Number(line.customer_party_id) : null,
    currency: line.currency_code,
    contractNo: line.contract_no || null,
    lineName: line.line_name || null,
    projectCode: line.project_code || null,
    signedOn: isoDay(line.signed_on),
    finalId: final ? Number(final.id) : null,
    signed,
    signedLocal,
    signedReporting,
    confirmed,
    base,
    baseLocal,
    baseReporting,
    collected,
    collectedLocal,
    collectedReporting,
    remaining: nonNeg(base - collected),
    remainingLocal: nonNeg(baseLocal - collectedLocal),
    remainingReporting: nonNeg(baseReporting - collectedReporting),
    over: nonNeg(collected - base),
    overLocal: nonNeg(collectedLocal - baseLocal),
    overReporting: nonNeg(collectedReporting - baseReporting)
  };
}

async function postedFinals(lineIds) {
  const map = new Map();
  const ids = [...new Set(lineIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return map;
  try {
    const rows = await query(
      `SELECT r.id, r.source_contract_line_id, r.amount, r.currency_code, DATE_FORMAT(r.posting_date, '%Y-%m-%d') AS posting_date
       FROM finance_customer_receivables r
       INNER JOIN (
         SELECT source_contract_line_id, MAX(id) AS id
         FROM finance_customer_receivables
         WHERE status = 'posted'
           AND receivable_role = 'debt'
           AND reversed_by_receivable_id IS NULL
           AND source_contract_line_id IN (${ids.map(() => '?').join(',')})
         GROUP BY source_contract_line_id
       ) pick ON pick.id = r.id`,
      ids
    );
    for (const row of rows) map.set(Number(row.source_contract_line_id), row);
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_FIELD_ERROR') throw err;
  }
  return map;
}

async function closedByLine(lineIds) {
  const map = new Map();
  const ids = [...new Set(lineIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return map;
  const rows = await query(
    `SELECT a.contract_line_id,
            SUM(CASE WHEN a.closed_currency_code = l.currency_code THEN a.closed_amount ELSE 0 END) AS closed_amount,
            SUM(CASE WHEN a.closed_currency_code = l.currency_code THEN a.amount_local_contract ELSE 0 END) AS allocated_local,
            SUM(CASE WHEN a.closed_currency_code = l.currency_code THEN a.amount_reporting_contract ELSE 0 END) AS allocated_reporting
     FROM project_receipt_allocations a
     INNER JOIN project_contract_lines l ON l.id = a.contract_line_id
     WHERE a.contract_line_id IN (${ids.map(() => '?').join(',')})
     GROUP BY a.contract_line_id`,
    ids
  );
  for (const row of rows) map.set(Number(row.contract_line_id), row);
  return map;
}

async function loadContractBases({ projectIds = null, partyId = null } = {}) {
  const params = [];
  const where = [];
  if (Array.isArray(projectIds)) {
    if (!projectIds.length) return [];
    where.push(`c.project_id IN (${projectIds.map(() => '?').join(',')})`);
    params.push(...projectIds.map(Number));
  }
  if (partyId != null) {
    where.push('p.customer_party_id = ?');
    params.push(Number(partyId));
  }
  const lines = await query(
    `SELECT l.id, l.line_name, l.amount, l.currency_code, l.amount_local_locked, l.amount_reporting_locked,
            c.project_id, c.contract_no, c.signed_on, p.customer_party_id, p.project_code
     FROM project_contract_lines l
     INNER JOIN project_contracts c ON c.id = l.contract_id
     INNER JOIN projects p ON p.id = c.project_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY c.signed_on DESC, l.id DESC`,
    params
  );
  if (!lines.length) return [];
  const ids = lines.map((line) => Number(line.id));
  const [closed, finals] = await Promise.all([closedByLine(ids), postedFinals(ids)]);
  return lines.map((line) => recognize(line, closed.get(Number(line.id)), finals.get(Number(line.id))));
}

/** closedByLine ile aynı tahsilat kuralı; rapor tutarı tahsilat tarihinin ayına yazılır. */
async function collectedByMonth(projectIds) {
  const ids = [...new Set((projectIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return [];
  const rows = await query(
    `SELECT c.project_id, DATE_FORMAT(r.received_on, '%Y-%m') AS month_key,
            SUM(CASE WHEN a.closed_currency_code = l.currency_code THEN a.amount_reporting_contract ELSE 0 END) AS collected_reporting
     FROM project_receipt_allocations a
     INNER JOIN project_receipts r ON r.id = a.receipt_id
     INNER JOIN project_contract_lines l ON l.id = a.contract_line_id
     INNER JOIN project_contracts c ON c.id = l.contract_id
     WHERE c.project_id IN (${ids.map(() => '?').join(',')})
     GROUP BY c.project_id, month_key`,
    ids
  );
  return rows.map((row) => ({
    projectId: Number(row.project_id),
    month: row.month_key,
    collectedReporting: asNumber(minor(row.collected_reporting))
  }));
}

/**
 * Dönem geliri yalnız kalemin kesinleşmiş alacağıyla tarihlenir (alacak kayıt tarihi, kalem tabanı).
 * Kesin alacağı olmayan kalemin geliri hangi döneme ait olduğu bilinmediğinden tahmin edilmez; eksik sayılır.
 */
async function revenueByMonth(projectIds) {
  const ids = [...new Set((projectIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return { rows: [], unrecognized: new Map() };
  const lines = await loadContractBases({ projectIds: ids });
  const finals = await postedFinals(lines.map((line) => line.lineId));
  const rows = [];
  const unrecognized = new Map();
  for (const line of lines) {
    const final = finals.get(line.lineId);
    if (line.confirmed == null || !final || !final.posting_date) {
      unrecognized.set(line.projectId, (unrecognized.get(line.projectId) || 0) + 1);
      continue;
    }
    rows.push({ projectId: line.projectId, month: String(final.posting_date).slice(0, 7), revenueReporting: asNumber(line.baseReporting) });
  }
  return { rows, unrecognized };
}

module.exports = {
  recognize,
  collectedByMonth,
  revenueByMonth,
  asNumber,
  toDb,
  postedFinals,
  closedByLine,
  loadContractBases
};
