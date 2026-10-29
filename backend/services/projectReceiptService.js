'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { query, withTransaction } = require('../config/db');
const { ProjectError, getProjectById } = require('./projectService');
const { resolveMoneySettings } = require('./moneyService');
const {
  lockAmounts,
  contractRateAllocation,
  money,
  ProjectFxError
} = require('./projectFx');
const { logActivity } = require('./activityLogService');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');
const { ARCHIVED_MESSAGE } = require('./projectEntryGuard');

const STORAGE_ROOT = path.join(__dirname, '../../storage/project-documents');
const MAX_BYTES = 10 * 1024 * 1024;
const METHODS = new Set(['bank', 'cash', 'card', 'other']);
const ALLOWED_TYPES = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
};

function failFx(err) {
  if (err instanceof ProjectFxError) throw new ProjectError(err.code, err.message, 400);
  throw err;
}

function isoDate(value) {
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value || '').slice(0, 10);
}

async function listReceipts(projectId) {
  const project = await getProjectById(projectId);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  const receipts = await query(
    `SELECT * FROM project_receipts WHERE project_id = :projectId ORDER BY received_on, id`,
    { projectId }
  );
  if (!receipts.length) return { receipts: [] };
  const ids = receipts.map((row) => row.id);
  const allocations = await query(
    `SELECT a.*, l.line_name, l.currency_code AS line_currency, c.contract_no
     FROM project_receipt_allocations a
     INNER JOIN project_contract_lines l ON l.id = a.contract_line_id
     INNER JOIN project_contracts c ON c.id = l.contract_id
     WHERE a.receipt_id IN (${ids.map(() => '?').join(',')})
     ORDER BY a.id`,
    ids
  );
  const files = await query(
    `SELECT id, receipt_id, file_name, mime_type, file_size
     FROM project_receipt_files WHERE receipt_id IN (${ids.map(() => '?').join(',')})`,
    ids
  );
  return {
    receipts: receipts.map((row) => ({
      id: Number(row.id),
      receivedOn: isoDate(row.received_on),
      amount: Number(row.amount),
      currency: row.currency_code,
      paymentMethod: row.payment_method,
      note: row.note || '',
      fxLocalPerReporting: Number(row.fx_local_per_reporting),
      pair: row.fx_pair_base ? { base: row.fx_pair_base, quote: row.fx_pair_quote, rate: Number(row.fx_pair_rate) } : null,
      amountLocalSpot: Number(row.amount_local_spot),
      amountReportingSpot: Number(row.amount_reporting_spot),
      allocations: allocations.filter((item) => item.receipt_id === row.id).map((item) => ({
        id: Number(item.id),
        lineId: Number(item.contract_line_id),
        contractNo: item.contract_no,
        lineName: item.line_name,
        closedAmount: Number(item.closed_amount),
        closedCurrency: item.closed_currency_code,
        pair: item.fx_pair_base ? { base: item.fx_pair_base, quote: item.fx_pair_quote, rate: Number(item.fx_pair_rate) } : null,
        amountLocalContract: Number(item.amount_local_contract),
        amountReportingContract: Number(item.amount_reporting_contract)
      })),
      files: files.filter((file) => file.receipt_id === row.id).map((file) => ({
        id: Number(file.id),
        fileName: file.file_name,
        mimeType: file.mime_type,
        fileSize: Number(file.file_size)
      }))
    }))
  };
}

function allocateReceipt({ lines, prior, allocations, spot, moneySettings }) {
  const lineMap = new Map(lines.map((line) => [Number(line.id), line]));
  const priorMap = new Map(prior.map((row) => [Number(row.contract_line_id), row]));
  const prepared = [];
  const seen = new Set();
  const portions = [];
  for (const raw of allocations) {
    const lineId = Number(raw.lineId);
    if (seen.has(lineId)) throw new ProjectError('ALLOCATION_DUP', 'Aynı tahsilatta bir kalem bir kez bağlanır.', 400);
    seen.add(lineId);
    const line = lineMap.get(lineId);
    if (!line) throw new ProjectError('LINE_NOT_FOUND', 'Bedel kalemi bulunamadı.', 404);
    const portion = allocations.length === 1 && (raw.portion == null || raw.portion === '')
      ? spot.amount
      : money(raw.portion);
    if (portion == null || portion <= 0) {
      throw new ProjectError('PORTION', 'Kaleme ayrılan tutar yazılmalı.', 400);
    }
    portions.push(portion);
    const lineCurrency = line.currency_code;
    let closedAmount;
    let pair = null;
    if (lineCurrency === spot.currency) {
      closedAmount = portion;
    } else if (lineCurrency === moneySettings.localCurrencyCode || lineCurrency === moneySettings.reportingCurrencyCode) {
      const lockedWhole = lineCurrency === moneySettings.localCurrencyCode ? spot.amountLocal : spot.amountReporting;
      closedAmount = money(portion * lockedWhole / spot.amount);
      pair = { base: spot.currency, quote: lineCurrency, rate: Math.round((lockedWhole / spot.amount) * 1e12) / 1e12 };
    } else {
      const rate = Number(raw.pair && raw.pair.rate);
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new ProjectError('CLOSE_FX', `${spot.currency} → ${lineCurrency} dönüşüm kuru yazılmalı.`, 400);
      }
      closedAmount = money(portion * rate);
      pair = { base: spot.currency, quote: lineCurrency, rate: Math.round(rate * 1e12) / 1e12 };
    }
    if (closedAmount == null || closedAmount <= 0) throw new ProjectError('CLOSED_AMOUNT', 'Kapatılan tutar hesaplanamadı.', 400);
    const previous = priorMap.get(lineId) || {};
    let localShare;
    let reportingShare;
    try {
      localShare = contractRateAllocation(
        line.amount, line.amount_local_locked,
        previous.closed_amount || 0, previous.allocated_local || 0, closedAmount
      );
      reportingShare = contractRateAllocation(
        line.amount, line.amount_reporting_locked,
        previous.closed_amount || 0, previous.allocated_reporting || 0, closedAmount
      );
    } catch (err) {
      failFx(err);
    }
    prepared.push({
      lineId,
      closedAmount,
      closedCurrency: line.currency_code,
      pair,
      localShare,
      reportingShare
    });
    priorMap.set(lineId, {
      closed_amount: Number(previous.closed_amount || 0) + closedAmount,
      allocated_local: Number(previous.allocated_local || 0) + localShare,
      allocated_reporting: Number(previous.allocated_reporting || 0) + reportingShare
    });
  }

  const portionSum = money(portions.reduce((sum, part) => sum + part, 0));
  if (portionSum == null || Math.abs(portionSum - spot.amount) > 0.000001) {
    throw new ProjectError('ALLOCATION_SUM', 'Kalemlere ayrılan tutarların toplamı alınan tutara eşit olmalıdır. Ödeme iki kez sayılmaz.', 400);
  }
  return prepared;
}

async function writeReceiptRows(conn, { projectId, receivedOn, paymentMethod, note, spot, prepared, userId }) {
  const pair = spot.pair;
  await assertFiscalOpen([receivedOn], { conn, entity: 'project_receipt', entityRef: projectId });
  const [header] = await conn.query(
    `INSERT INTO project_receipts
      (project_id, received_on, amount, currency_code, payment_method, note,
       fx_local_per_reporting, fx_pair_base, fx_pair_quote, fx_pair_rate,
       amount_local_spot, amount_reporting_spot, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      projectId, receivedOn, spot.amount, spot.currency, paymentMethod, note || null,
      spot.fxLocalPerReporting, pair ? pair.base : null, pair ? pair.quote : null, pair ? pair.rate : null,
      spot.amountLocal, spot.amountReporting, userId
    ]
  );
  for (const item of prepared) {
    await conn.query(
      `INSERT INTO project_receipt_allocations
        (receipt_id, contract_line_id, closed_amount, closed_currency_code,
         fx_pair_base, fx_pair_quote, fx_pair_rate, amount_local_contract, amount_reporting_contract)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        header.insertId, item.lineId, item.closedAmount, item.closedCurrency,
        item.pair ? item.pair.base : null, item.pair ? item.pair.quote : null, item.pair ? item.pair.rate : null,
        item.localShare, item.reportingShare
      ]
    );
  }
  return Number(header.insertId);
}

async function insertCollectionReceipt(conn, spec) {
  const [lineRows] = await conn.query(
    `SELECT l.*, c.project_id, c.id AS contract_id
     FROM project_contract_lines l
     INNER JOIN project_contracts c ON c.id = l.contract_id
     WHERE l.id = ?
     FOR UPDATE`,
    [spec.lineId]
  );
  if (lineRows.length !== 1) throw new ProjectError('LINE_NOT_FOUND', 'Bedel kalemi bulunamadı.', 404);
  const line = lineRows[0];
  if (Number(line.project_id) !== Number(spec.projectId)) {
    throw new ProjectError('LINE_PROJECT', 'Bedel kalemi bu projeye ait değil.', 400);
  }
  if (Number(line.contract_id) !== Number(spec.contractId)) {
    throw new ProjectError('LINE_CONTRACT', 'Bedel kalemi seçilen sözleşmeye ait değil.', 400);
  }
  await conn.query(
    'SELECT id FROM project_receipt_allocations WHERE contract_line_id = ? FOR UPDATE',
    [spec.lineId]
  );
  const [prior] = await conn.query(
    `SELECT contract_line_id,
            SUM(closed_amount) AS closed_amount,
            SUM(amount_local_contract) AS allocated_local,
            SUM(amount_reporting_contract) AS allocated_reporting
     FROM project_receipt_allocations
     WHERE contract_line_id = ?
     GROUP BY contract_line_id`,
    [spec.lineId]
  );
  const prepared = allocateReceipt({
    lines: [line],
    prior,
    allocations: [{ lineId: spec.lineId, portion: spec.spot.amount, pair: spec.linePair || null }],
    spot: spec.spot,
    moneySettings: spec.moneySettings
  });
  return writeReceiptRows(conn, {
    projectId: spec.projectId,
    receivedOn: spec.receivedOn,
    paymentMethod: spec.paymentMethod,
    note: spec.note,
    spot: spec.spot,
    prepared,
    userId: spec.userId
  });
}

async function reverseCollectionReceipts(conn, financeDocumentId) {
  const [logs] = await conn.query(
    `SELECT entity_id
     FROM activity_logs
     WHERE action = 'PROJECT_COLLECTION_POST'
       AND CAST(JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.financeDocumentId')) AS UNSIGNED) = ?`,
    [financeDocumentId]
  );
  const ids = [...new Set(logs.map((row) => Number(row.entity_id)).filter((id) => id > 0))];
  for (const id of ids) {
    await conn.query('DELETE FROM project_receipts WHERE id = ?', [id]);
  }
  return ids;
}

async function createReceipt(projectId, body, userId) {
  const project = await getProjectById(projectId);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  if (project.status === 'archived' || project.archivedAt) throw new ProjectError('PROJECT_ARCHIVED', ARCHIVED_MESSAGE, 409);
  const receivedOn = String(body.receivedOn || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) throw new ProjectError('RECEIVED_ON', 'Tahsilat tarihi zorunludur.', 400);
  const paymentMethod = String(body.paymentMethod || '');
  if (!METHODS.has(paymentMethod)) throw new ProjectError('PAYMENT_METHOD', 'Ödeme yöntemi banka, nakit, kart veya diğer olmalıdır.', 400);
  const allocations = Array.isArray(body.allocations) ? body.allocations : [];
  if (!allocations.length) throw new ProjectError('ALLOCATION_REQUIRED', 'Tahsilat bir bedel kalemine bağlanmalıdır.', 400);

  const moneySettings = await resolveMoneySettings();
  if (!moneySettings.localCurrencyCode || !moneySettings.reportingCurrencyCode) {
    throw new ProjectError('CURRENCY_SETTINGS', 'Para birimi ayarı yok.', 409);
  }
  let spot;
  try {
    spot = lockAmounts({
      amount: body.amount,
      currency: body.currency,
      localCurrency: moneySettings.localCurrencyCode,
      reportingCurrency: moneySettings.reportingCurrencyCode,
      fxLocalPerReporting: body.fxLocalPerReporting,
      pair: body.pair || null
    });
  } catch (err) {
    failFx(err);
  }

  const lineIds = [...new Set(allocations.map((item) => Number(item.lineId)).filter(Boolean))];
  const lines = await query(
    `SELECT l.*, c.project_id
     FROM project_contract_lines l
     INNER JOIN project_contracts c ON c.id = l.contract_id
     WHERE l.id IN (${lineIds.map(() => '?').join(',')})`,
    lineIds
  );
  if (lines.length !== lineIds.length) throw new ProjectError('LINE_NOT_FOUND', 'Bedel kalemi bulunamadı.', 404);
  if (lines.some((line) => Number(line.project_id) !== Number(projectId))) {
    throw new ProjectError('LINE_PROJECT', 'Bedel kalemi bu projeye ait değil.', 400);
  }
  const prior = await query(
    `SELECT contract_line_id,
            SUM(closed_amount) AS closed_amount,
            SUM(amount_local_contract) AS allocated_local,
            SUM(amount_reporting_contract) AS allocated_reporting
     FROM project_receipt_allocations
     WHERE contract_line_id IN (${lineIds.map(() => '?').join(',')})
     GROUP BY contract_line_id`,
    lineIds
  );
  const prepared = allocateReceipt({ lines, prior, allocations, spot, moneySettings });

  const receiptId = await withTransaction(async (conn) => writeReceiptRows(conn, {
    projectId,
    receivedOn,
    paymentMethod,
    note: String(body.note || '').trim() || null,
    spot,
    prepared,
    userId
  }));

  await logActivity({
    userId,
    action: 'PROJECT_RECEIPT_CREATE',
    entityType: 'project_receipt',
    entityId: receiptId,
    moduleKey: 'projects',
    summary: `${project.projectCode} tahsilatı ${spot.amount} ${spot.currency}`
  });
  const listed = await listReceipts(projectId);
  return listed.receipts.find((item) => item.id === Number(receiptId));
}

async function saveReceiptFile(receiptId, { fileName, mimeType, buffer, userId }) {
  const rows = await query('SELECT id FROM project_receipts WHERE id = :id LIMIT 1', { id: receiptId });
  if (!rows.length) throw new ProjectError('NOT_FOUND', 'Tahsilat bulunamadı', 404);
  const ext = ALLOWED_TYPES[mimeType];
  if (!ext) throw new ProjectError('FILE_TYPE', 'Belge PDF veya görsel olmalıdır.', 400);
  if (!buffer || !buffer.length || buffer.length > MAX_BYTES) {
    throw new ProjectError('FILE_TOO_LARGE', 'Belge boş ya da 10 MB üzerinde.', 413);
  }
  const stored = `${randomUUID()}.${ext}`;
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  fs.writeFileSync(path.join(STORAGE_ROOT, stored), buffer);
  const safeName = String(fileName || `belge.${ext}`).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 180);
  const result = await query(
    `INSERT INTO project_receipt_files (receipt_id, file_name, mime_type, file_size, storage_ref, created_by)
     VALUES (:receiptId, :fileName, :mimeType, :fileSize, :storageRef, :userId)`,
    { receiptId, fileName: safeName, mimeType, fileSize: buffer.length, storageRef: stored, userId }
  );
  return { id: Number(result.insertId), fileName: safeName };
}

async function readReceiptFile(fileId) {
  const rows = await query('SELECT * FROM project_receipt_files WHERE id = :id LIMIT 1', { id: fileId });
  if (!rows.length) throw new ProjectError('NOT_FOUND', 'Belge bulunamadı', 404);
  const full = path.join(STORAGE_ROOT, rows[0].storage_ref);
  if (!fs.existsSync(full)) throw new ProjectError('NOT_FOUND', 'Belge dosyası yok', 404);
  return {
    fileName: rows[0].file_name,
    mimeType: rows[0].mime_type || 'application/octet-stream',
    buffer: fs.readFileSync(full)
  };
}

module.exports = {
  listReceipts,
  createReceipt,
  insertCollectionReceipt,
  reverseCollectionReceipts,
  saveReceiptFile,
  readReceiptFile,
  MAX_BYTES
};
