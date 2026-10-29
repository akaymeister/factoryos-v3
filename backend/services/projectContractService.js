'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { query, withTransaction } = require('../config/db');
const { ProjectError, getProjectById } = require('./projectService');
const { ARCHIVED_MESSAGE } = require('./projectEntryGuard');
const { resolveMoneySettings } = require('./moneyService');
const { lockAmounts, ProjectFxError } = require('./projectFx');
const { logActivity } = require('./activityLogService');
const { recognize, asNumber, postedFinals, closedByLine } = require('./contractBase');

const STORAGE_ROOT = path.join(__dirname, '../../storage/project-documents');
const MAX_BYTES = 10 * 1024 * 1024;
const DOC_STATUS = new Set(['official_invoiced', 'undocumented']);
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

function mapLine(row, base) {
  const view = base || recognize(row, null, null);
  return {
    id: Number(row.id),
    contractId: Number(row.contract_id),
    name: row.line_name,
    amount: asNumber(view.signed),
    currency: row.currency_code,
    documentationStatus: row.documentation_status,
    fxLocalPerReporting: Number(row.fx_local_per_reporting),
    pair: row.fx_pair_base ? {
      base: row.fx_pair_base,
      quote: row.fx_pair_quote,
      rate: Number(row.fx_pair_rate)
    } : null,
    amountLocalLocked: asNumber(view.signedLocal),
    amountReportingLocked: asNumber(view.signedReporting),
    confirmedAmount: view.confirmed == null ? null : asNumber(view.confirmed),
    baseAmount: asNumber(view.base),
    closedAmount: asNumber(view.collected),
    allocatedLocal: asNumber(view.collectedLocal),
    allocatedReporting: asNumber(view.collectedReporting),
    hasReceipts: view.collected > 0n,
    remainingCurrency: asNumber(view.remaining),
    remainingLocal: asNumber(view.remainingLocal),
    remainingReporting: asNumber(view.remainingReporting),
    overpaymentCurrency: asNumber(view.over)
  };
}

async function assertProject(projectId) {
  const project = await getProjectById(projectId);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  return project;
}

async function assertOpenProject(projectId) {
  const project = await assertProject(projectId);
  if (project.status === 'archived' || project.archivedAt) throw new ProjectError('PROJECT_ARCHIVED', ARCHIVED_MESSAGE, 409);
  return project;
}

async function listContracts(projectId) {
  await assertProject(projectId);
  const contracts = await query(
    `SELECT * FROM project_contracts WHERE project_id = :projectId ORDER BY signed_on, id`,
    { projectId }
  );
  if (!contracts.length) return { contracts: [] };
  const ids = contracts.map((row) => row.id);
  const lines = await query(
    `SELECT * FROM project_contract_lines WHERE contract_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
    ids
  );
  const files = await query(
    `SELECT id, contract_id, file_name, mime_type, file_size, created_at
     FROM project_contract_files WHERE contract_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
    ids
  );
  const lineIds = lines.map((row) => Number(row.id));
  const [closed, finals] = await Promise.all([closedByLine(lineIds), postedFinals(lineIds)]);
  const bases = new Map(lines.map((line) => {
    const id = Number(line.id);
    return [id, recognize({ ...line, project_id: projectId }, closed.get(id), finals.get(id))];
  }));
  return {
    contracts: contracts.map((contract) => ({
      id: Number(contract.id),
      projectId: Number(contract.project_id),
      contractNo: contract.contract_no,
      counterparty: contract.counterparty,
      signedOn: contract.signed_on instanceof Date
        ? contract.signed_on.toISOString().slice(0, 10)
        : String(contract.signed_on).slice(0, 10),
      description: contract.description || '',
      lines: lines.filter((line) => line.contract_id === contract.id).map((line) => mapLine(line, bases.get(Number(line.id)))),
      files: files.filter((file) => file.contract_id === contract.id).map((file) => ({
        id: Number(file.id),
        fileName: file.file_name,
        mimeType: file.mime_type,
        fileSize: Number(file.file_size),
        createdAt: file.created_at instanceof Date ? file.created_at.toISOString() : file.created_at
      }))
    }))
  };
}

function readLineInput(raw, money) {
  const name = String(raw.name || '').trim();
  if (!name) throw new ProjectError('LINE_NAME', 'Bedel kaleminin adı yazılmalı.', 400);
  const documentationStatus = String(raw.documentationStatus || 'undocumented');
  if (!DOC_STATUS.has(documentationStatus)) {
    throw new ProjectError('DOC_STATUS', 'Belgelendirme durumu resmî/faturalı ya da henüz belgelendirilmemiş olmalıdır.', 400);
  }
  let locked;
  try {
    locked = lockAmounts({
      amount: raw.amount,
      currency: raw.currency,
      localCurrency: money.localCurrencyCode,
      reportingCurrency: money.reportingCurrencyCode,
      fxLocalPerReporting: raw.fxLocalPerReporting,
      pair: raw.pair || null
    });
  } catch (err) {
    failFx(err);
  }
  return { name, documentationStatus, locked };
}

function customerSnapshot(project) {
  if (!project.customerPartyId || !project.customerCurrentName) {
    throw new ProjectError(
      'CUSTOMER_REQUIRED',
      'Projeye kayıtlı müşteri bağlı değil. Sözleşme elle müşteri adı ile açılmaz.',
      409
    );
  }
  return [project.customerCode, project.customerCurrentName].filter(Boolean).join(' ');
}

function readHeader(body) {
  const header = {
    contractNo: String(body.contractNo || '').trim(),
    signedOn: String(body.signedOn || '').slice(0, 10),
    description: String(body.description || '').trim(),
    lines: Array.isArray(body.lines) ? body.lines : []
  };
  if (!header.contractNo) throw new ProjectError('CONTRACT_NO', 'Sözleşme numarası zorunludur.', 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(header.signedOn)) throw new ProjectError('SIGNED_ON', 'İmza tarihi zorunludur.', 400);
  if (!header.lines.length) throw new ProjectError('LINES_REQUIRED', 'En az bir bedel kalemi gerekir.', 400);
  return header;
}

async function moneySettings() {
  const money = await resolveMoneySettings();
  if (!money.localCurrencyCode || !money.reportingCurrencyCode) {
    throw new ProjectError('CURRENCY_SETTINGS', 'Para birimi ayarı yok.', 409);
  }
  return money;
}

function duplicateNo(err) {
  if (err && err.code === 'ER_DUP_ENTRY') {
    throw new ProjectError('CONTRACT_NO_DUPLICATE', 'Bu projede aynı sözleşme numarası var.', 409);
  }
  throw err;
}

async function insertLine(conn, contractId, line) {
  const pair = line.locked.pair;
  await conn.query(
    `INSERT INTO project_contract_lines
      (contract_id, line_name, amount, currency_code, documentation_status,
       fx_local_per_reporting, fx_pair_base, fx_pair_quote, fx_pair_rate,
       amount_local_locked, amount_reporting_locked)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      contractId, line.name, line.locked.amount, line.locked.currency, line.documentationStatus,
      line.locked.fxLocalPerReporting, pair ? pair.base : null, pair ? pair.quote : null, pair ? pair.rate : null,
      line.locked.amountLocal, line.locked.amountReporting
    ]
  );
}

async function createContract(projectId, body, userId) {
  const project = await assertOpenProject(projectId);
  const counterparty = customerSnapshot(project);
  const { contractNo, signedOn, description, lines } = readHeader(body);
  const money = await moneySettings();
  const prepared = lines.map((line) => readLineInput(line, money));

  const created = await withTransaction(async (conn) => {
    const [header] = await conn.query(
      `INSERT INTO project_contracts
        (project_id, contract_no, counterparty, signed_on, description, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [projectId, contractNo, counterparty, signedOn, description || null, userId, userId]
    );
    const contractId = header.insertId;
    for (const line of prepared) await insertLine(conn, contractId, line);
    return contractId;
  }).catch(duplicateNo);

  await logActivity({
    userId,
    action: 'PROJECT_CONTRACT_CREATE',
    entityType: 'project_contract',
    entityId: created,
    moduleKey: 'projects',
    summary: `${project.projectCode} sözleşmesi ${contractNo}`
  });
  const listed = await listContracts(projectId);
  return listed.contracts.find((item) => item.id === Number(created));
}

function sameNumber(left, right) {
  if (left == null && right == null) return true;
  if (left == null || right == null) return false;
  return Math.abs(Number(left) - Number(right)) < 0.000001;
}

function sameLockedValues(stored, locked) {
  const pair = locked.pair;
  return sameNumber(stored.amount, locked.amount)
    && stored.currency_code === locked.currency
    && sameNumber(stored.fx_local_per_reporting, locked.fxLocalPerReporting)
    && (stored.fx_pair_base || null) === (pair ? pair.base : null)
    && (stored.fx_pair_quote || null) === (pair ? pair.quote : null)
    && sameNumber(stored.fx_pair_rate, pair ? pair.rate : null);
}

async function updateContract(projectId, contractId, body, userId) {
  const project = await assertOpenProject(projectId);
  const found = await query(
    'SELECT * FROM project_contracts WHERE id = :contractId AND project_id = :projectId LIMIT 1',
    { contractId, projectId }
  );
  if (!found.length) throw new ProjectError('NOT_FOUND', 'Sözleşme bulunamadı', 404);
  const counterparty = found[0].counterparty;
  const { contractNo, signedOn, description, lines } = readHeader(body);
  const money = await moneySettings();

  const storedLines = await query(
    'SELECT * FROM project_contract_lines WHERE contract_id = :contractId ORDER BY id',
    { contractId }
  );
  const closed = await closedByLine(storedLines.map((row) => row.id));
  const storedById = new Map(storedLines.map((row) => [Number(row.id), row]));
  const hasReceipts = (lineId) => closed.has(Number(lineId));

  const keepIds = new Set();
  const updates = [];
  const inserts = [];
  for (const raw of lines) {
    const prepared = readLineInput(raw, money);
    const lineId = raw.id == null || raw.id === '' ? null : Number(raw.id);
    if (lineId == null) {
      inserts.push(prepared);
      continue;
    }
    const stored = storedById.get(lineId);
    if (!stored) throw new ProjectError('LINE_NOT_FOUND', 'Bedel kalemi bu sözleşmeye ait değil.', 400);
    if (keepIds.has(lineId)) throw new ProjectError('LINE_DUPLICATE', 'Aynı bedel kalemi iki kez gönderildi.', 400);
    keepIds.add(lineId);
    if (hasReceipts(lineId) && !sameLockedValues(stored, prepared.locked)) {
      throw new ProjectError(
        'LINE_HAS_RECEIPTS',
        `"${stored.line_name}" kalemine tahsilat bağlı. Tutar, para birimi ve kur değiştirilemez.`,
        409
      );
    }
    updates.push({ lineId, stored, prepared, amountsLocked: hasReceipts(lineId) });
  }
  const removed = storedLines.filter((row) => !keepIds.has(Number(row.id)));
  for (const row of removed) {
    if (hasReceipts(Number(row.id))) {
      throw new ProjectError('LINE_HAS_RECEIPTS', `"${row.line_name}" kalemine tahsilat bağlı. Kalem silinemez.`, 409);
    }
  }

  const before = await listContracts(projectId);
  await withTransaction(async (conn) => {
    await conn.query(
      `UPDATE project_contracts
       SET contract_no = ?, counterparty = ?, signed_on = ?, description = ?, updated_by = ?
       WHERE id = ?`,
      [contractNo, counterparty, signedOn, description || null, userId, contractId]
    );
    for (const item of updates) {
      if (item.amountsLocked) {
        await conn.query(
          'UPDATE project_contract_lines SET line_name = ?, documentation_status = ? WHERE id = ?',
          [item.prepared.name, item.prepared.documentationStatus, item.lineId]
        );
        continue;
      }
      const { locked } = item.prepared;
      const pair = locked.pair;
      await conn.query(
        `UPDATE project_contract_lines
         SET line_name = ?, amount = ?, currency_code = ?, documentation_status = ?,
             fx_local_per_reporting = ?, fx_pair_base = ?, fx_pair_quote = ?, fx_pair_rate = ?,
             amount_local_locked = ?, amount_reporting_locked = ?
         WHERE id = ?`,
        [
          item.prepared.name, locked.amount, locked.currency, item.prepared.documentationStatus,
          locked.fxLocalPerReporting, pair ? pair.base : null, pair ? pair.quote : null, pair ? pair.rate : null,
          locked.amountLocal, locked.amountReporting, item.lineId
        ]
      );
    }
    for (const row of removed) {
      await conn.query('DELETE FROM project_contract_lines WHERE id = ?', [row.id]);
    }
    for (const line of inserts) await insertLine(conn, contractId, line);
  }).catch(duplicateNo);

  const after = await listContracts(projectId);
  const pick = (list) => list.contracts.find((item) => item.id === Number(contractId));
  await logActivity({
    userId,
    action: 'PROJECT_CONTRACT_UPDATE',
    entityType: 'project_contract',
    entityId: contractId,
    moduleKey: 'projects',
    summary: `${project.projectCode} sözleşmesi güncellendi ${contractNo}`,
    metadata: { before: pick(before), after: pick(after) }
  });
  return pick(after);
}

async function saveContractFile(contractId, { fileName, mimeType, buffer, userId }) {
  const rows = await query('SELECT id, project_id, contract_no FROM project_contracts WHERE id = :id LIMIT 1', { id: contractId });
  if (!rows.length) throw new ProjectError('NOT_FOUND', 'Sözleşme bulunamadı', 404);
  const ext = ALLOWED_TYPES[mimeType];
  if (!ext) throw new ProjectError('FILE_TYPE', 'Belge PDF veya görsel olmalıdır.', 400);
  if (!buffer || !buffer.length) throw new ProjectError('FILE_EMPTY', 'Belge boş.', 400);
  if (buffer.length > MAX_BYTES) throw new ProjectError('FILE_TOO_LARGE', 'Belge en fazla 10 MB olabilir.', 413);
  const stored = `${randomUUID()}.${ext}`;
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  fs.writeFileSync(path.join(STORAGE_ROOT, stored), buffer);
  const safeName = String(fileName || `belge.${ext}`).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 180);
  const result = await query(
    `INSERT INTO project_contract_files (contract_id, file_name, mime_type, file_size, storage_ref, created_by)
     VALUES (:contractId, :fileName, :mimeType, :fileSize, :storageRef, :userId)`,
    { contractId, fileName: safeName, mimeType, fileSize: buffer.length, storageRef: stored, userId }
  );
  return { id: Number(result.insertId), fileName: safeName, contractNo: rows[0].contract_no };
}

async function readContractFile(fileId) {
  const rows = await query(
    'SELECT * FROM project_contract_files WHERE id = :id LIMIT 1',
    { id: fileId }
  );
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
  listContracts,
  createContract,
  updateContract,
  saveContractFile,
  readContractFile,
  MAX_BYTES
};
