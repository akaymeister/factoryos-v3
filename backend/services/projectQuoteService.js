'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { query, withTransaction } = require('../config/db');
const companies = require('./companyService');
const { getDocumentPrefixes } = require('./documentPrefixesService');
const { createProject, getProjectById, ProjectError } = require('./projectService');
const { createContract, listContracts } = require('./projectContractService');

const STORAGE_ROOT = path.join(__dirname, '../../storage/project-quote-documents');
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const STATUSES = new Set(['draft', 'sent', 'accepted', 'rejected', 'expired']);

function text(value, max) {
  const result = String(value || '').trim();
  return result ? result.slice(0, max) : '';
}

function calendarDate(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const match = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function date(value, required = false) {
  const result = String(value || '').slice(0, 10);
  if (!result && !required) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) throw new ProjectError('DATE_INVALID', 'Tarih geçersiz.', 400);
  return result;
}

function amount(value) {
  const normalized = String(value ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,6})?$/.test(normalized) || Number(normalized) <= 0) {
    throw new ProjectError('AMOUNT_INVALID', 'Teklif bedeli sıfırdan büyük olmalıdır.', 400);
  }
  return Number(normalized).toFixed(6);
}

function currency(value) {
  const code = String(value || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new ProjectError('CURRENCY_INVALID', 'Para birimi geçersiz.', 400);
  return code;
}

function rate(value) {
  if (value == null || String(value).trim() === '') return null;
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) throw new ProjectError('RATE_INVALID', 'Kur sıfırdan büyük olmalıdır.', 400);
  return n;
}

function mapQuote(row) {
  return {
    id: Number(row.id),
    quoteNo: row.quote_no,
    title: row.title,
    status: row.status,
    customerPartyId: row.customer_party_id ? Number(row.customer_party_id) : null,
    customerCode: row.customer_code || null,
    customerName: row.customer_name || row.prospect_name,
    prospect: !row.customer_party_id,
    prospectCountryCode: row.prospect_country_code || null,
    prospectEmail: row.prospect_email || '',
    prospectPhone: row.prospect_phone || '',
    validUntil: calendarDate(row.valid_until),
    acceptedRevisionId: row.accepted_revision_id ? Number(row.accepted_revision_id) : null,
    convertedProjectId: row.converted_project_id ? Number(row.converted_project_id) : null,
    projectCode: row.project_code || null,
    notes: row.notes || '',
    createdAt: row.created_at
  };
}

async function baseQuote(id) {
  const rows = await query(
    `SELECT q.*, p.party_code AS customer_code, p.name AS customer_name, pr.project_code
     FROM project_quotes q
     LEFT JOIN finance_parties p ON p.id = q.customer_party_id
     LEFT JOIN projects pr ON pr.id = q.converted_project_id
     WHERE q.id = :id`,
    { id: Number(id) }
  );
  return rows[0] || null;
}

async function listQuotes({ status, search } = {}) {
  const params = {};
  let where = ' WHERE 1=1';
  if (status && status !== 'all') {
    where += ' AND q.status = :status';
    params.status = status;
  }
  if (search) {
    where += ` AND (q.quote_no LIKE :search OR q.title LIKE :search
      OR COALESCE(p.name, q.prospect_name) LIKE :search)`;
    params.search = `%${String(search).trim()}%`;
  }
  const rows = await query(
    `SELECT q.*, p.party_code AS customer_code, p.name AS customer_name, pr.project_code,
            r.revision_no, r.amount, r.currency_code
     FROM project_quotes q
     LEFT JOIN finance_parties p ON p.id = q.customer_party_id
     LEFT JOIN projects pr ON pr.id = q.converted_project_id
     LEFT JOIN project_quote_revisions r
       ON r.quote_id = q.id
      AND r.revision_no = (SELECT MAX(x.revision_no) FROM project_quote_revisions x WHERE x.quote_id = q.id)
     ${where}
     ORDER BY q.id DESC`,
    params
  );
  return rows.map((row) => ({
    ...mapQuote(row),
    latestRevisionNo: row.revision_no == null ? null : Number(row.revision_no),
    latestAmount: row.amount == null ? null : Number(row.amount),
    latestCurrency: row.currency_code || null
  }));
}

async function getQuote(id) {
  const row = await baseQuote(id);
  if (!row) throw new ProjectError('QUOTE_NOT_FOUND', 'Teklif bulunamadı.', 404);
  const revisions = await query(
    `SELECT r.*, COUNT(f.id) AS file_count
     FROM project_quote_revisions r
     LEFT JOIN project_quote_files f ON f.revision_id = r.id
     WHERE r.quote_id = :id
     GROUP BY r.id
     ORDER BY r.revision_no DESC`,
    { id: Number(id) }
  );
  const files = await query(
    `SELECT f.id, f.revision_id, f.file_name, f.mime_type, f.file_size, f.created_at
     FROM project_quote_files f
     INNER JOIN project_quote_revisions r ON r.id = f.revision_id
     WHERE r.quote_id = :id ORDER BY f.id`,
    { id: Number(id) }
  );
  return {
    quote: mapQuote(row),
    revisions: revisions.map((revision) => ({
      id: Number(revision.id),
      revisionNo: Number(revision.revision_no),
      amount: Number(revision.amount),
      currency: revision.currency_code,
      fxLocalPerReporting: revision.fx_local_per_reporting == null ? null : Number(revision.fx_local_per_reporting),
      description: revision.description || '',
      preparedOn: calendarDate(revision.prepared_on),
      fileCount: Number(revision.file_count),
      files: files.filter((file) => Number(file.revision_id) === Number(revision.id)).map((file) => ({
        id: Number(file.id),
        fileName: file.file_name,
        mimeType: file.mime_type,
        fileSize: Number(file.file_size),
        createdAt: file.created_at
      }))
    }))
  };
}

async function nextQuoteNo(conn, prefix) {
  const [rows] = await conn.query('SELECT next_number FROM project_quote_sequences WHERE id = 1 FOR UPDATE');
  const next = Number(rows[0]?.next_number || 1);
  await conn.query('UPDATE project_quote_sequences SET next_number = ? WHERE id = 1', [next + 1]);
  const token = String(prefix || 'QTE').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16) || 'QTE';
  return `${token}-${String(next).padStart(6, '0')}`;
}

function customerInput(body) {
  const partyId = Number(body.customerPartyId);
  if (Number.isInteger(partyId) && partyId > 0) {
    return { partyId, prospectName: null, country: null, email: null, phone: null };
  }
  const prospectName = text(body.prospectName, 200);
  if (!prospectName) throw new ProjectError('CUSTOMER_REQUIRED', 'Ortak firma veya aday firma adı zorunludur.', 400);
  const country = text(body.prospectCountryCode, 2).toUpperCase() || null;
  if (country && !/^[A-Z]{2}$/.test(country)) throw new ProjectError('COUNTRY_INVALID', 'Ülke kodu geçersiz.', 400);
  return {
    partyId: null,
    prospectName,
    country,
    email: text(body.prospectEmail, 255) || null,
    phone: text(body.prospectPhone, 64) || null
  };
}

async function createQuote(userId, body) {
  const title = text(body.title, 200);
  if (!title) throw new ProjectError('TITLE_REQUIRED', 'Teklif başlığı zorunludur.', 400);
  const customer = customerInput(body);
  if (customer.partyId) await companies.requireActiveRole(customer.partyId, 'customer');
  const revision = {
    amount: amount(body.amount),
    currency: currency(body.currency),
    rate: rate(body.fxLocalPerReporting),
    description: text(body.description, 4000) || null,
    preparedOn: date(body.preparedOn, true)
  };
  const prefixes = await getDocumentPrefixes();
  const id = await withTransaction(async (conn) => {
    const quoteNo = await nextQuoteNo(conn, prefixes.quotePrefix);
    const [created] = await conn.query(
      `INSERT INTO project_quotes
        (quote_no, title, customer_party_id, prospect_name, prospect_country_code,
         prospect_email, prospect_phone, valid_until, notes, created_by, updated_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [quoteNo, title, customer.partyId, customer.prospectName, customer.country,
        customer.email, customer.phone, date(body.validUntil), text(body.notes, 4000) || null, userId, userId]
    );
    await conn.query(
      `INSERT INTO project_quote_revisions
        (quote_id, revision_no, amount, currency_code, fx_local_per_reporting, description, prepared_on, created_by)
       VALUES (?,1,?,?,?,?,?,?)`,
      [created.insertId, revision.amount, revision.currency, revision.rate, revision.description, revision.preparedOn, userId]
    );
    return Number(created.insertId);
  });
  return getQuote(id);
}

async function addRevision(quoteId, userId, body) {
  const id = Number(quoteId);
  const quote = await baseQuote(id);
  if (!quote) throw new ProjectError('QUOTE_NOT_FOUND', 'Teklif bulunamadı.', 404);
  if (quote.status === 'converted') throw new ProjectError('QUOTE_CONVERTED', 'Projeye dönüşen teklif revize edilemez.', 409);
  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      'SELECT COALESCE(MAX(revision_no),0) + 1 AS next_revision FROM project_quote_revisions WHERE quote_id = ? FOR UPDATE',
      [id]
    );
    await conn.query(
      `INSERT INTO project_quote_revisions
        (quote_id, revision_no, amount, currency_code, fx_local_per_reporting, description, prepared_on, created_by)
       VALUES (?,?,?,?,?,?,?,?)`,
      [id, Number(rows[0].next_revision), amount(body.amount), currency(body.currency),
        rate(body.fxLocalPerReporting), text(body.description, 4000) || null, date(body.preparedOn, true), userId]
    );
    await conn.query(
      `UPDATE project_quotes
       SET status = 'draft', accepted_revision_id = NULL, updated_by = ?
       WHERE id = ?`,
      [userId, id]
    );
  });
  return getQuote(id);
}

async function setStatus(quoteId, userId, body) {
  const id = Number(quoteId);
  const status = String(body.status || '').trim();
  if (!STATUSES.has(status)) throw new ProjectError('STATUS_INVALID', 'Teklif durumu geçersiz.', 400);
  const quote = await baseQuote(id);
  if (!quote) throw new ProjectError('QUOTE_NOT_FOUND', 'Teklif bulunamadı.', 404);
  if (quote.status === 'converted') throw new ProjectError('QUOTE_CONVERTED', 'Projeye dönüşen teklif değiştirilemez.', 409);
  let acceptedRevisionId = null;
  if (status === 'accepted') {
    acceptedRevisionId = Number(body.revisionId);
    const rows = await query(
      'SELECT id FROM project_quote_revisions WHERE id = :revisionId AND quote_id = :quoteId',
      { revisionId: acceptedRevisionId, quoteId: id }
    );
    if (!rows.length) throw new ProjectError('REVISION_REQUIRED', 'Kabul edilen revizyon seçilmelidir.', 400);
  }
  await query(
    'UPDATE project_quotes SET status = :status, accepted_revision_id = :revisionId, updated_by = :userId WHERE id = :id',
    { status, revisionId: acceptedRevisionId, userId, id }
  );
  return getQuote(id);
}

async function convertQuote(quoteId, userId, body) {
  const id = Number(quoteId);
  const detail = await getQuote(id);
  const quote = detail.quote;
  if (quote.status === 'converted' && quote.convertedProjectId) return detail;
  if (quote.status !== 'accepted' || !quote.acceptedRevisionId) {
    throw new ProjectError('QUOTE_NOT_ACCEPTED', 'Yalnız kabul edilmiş teklif projeye dönüştürülür.', 409);
  }
  const revision = detail.revisions.find((row) => row.id === quote.acceptedRevisionId);
  let partyId = quote.customerPartyId;
  if (!partyId) {
    const company = await companies.createCompany(userId, {
      name: quote.customerName,
      countryCode: quote.prospectCountryCode,
      email: quote.prospectEmail,
      phone: quote.prospectPhone,
      isCustomer: true,
      isSupplier: false
    });
    partyId = company.id;
    await query('UPDATE project_quotes SET customer_party_id = :partyId, prospect_name = NULL WHERE id = :id', { partyId, id });
  }
  const project = quote.convertedProjectId
    ? await getProjectById(quote.convertedProjectId)
    : await createProject(userId, {
      projectShortCode: body.projectShortCode,
      projectName: text(body.projectName, 160) || quote.title,
      customerPartyId: partyId,
      status: body.projectStatus || 'active',
      startDate: body.startDate || null,
      description: text(body.projectDescription, 4000) || quote.notes
    });
  await query('UPDATE project_quotes SET converted_project_id = :projectId WHERE id = :id', { projectId: project.id, id });
  if (body.createContract) {
    const contractNo = text(body.contractNo, 80);
    const existing = await listContracts(project.id);
    if (!(existing.contracts || []).some((contract) => contract.contractNo === contractNo)) {
      await createContract(project.id, {
        contractNo,
        signedOn: body.signedOn,
        description: text(body.contractDescription, 4000) || `${quote.quoteNo} / Rev.${revision.revisionNo}`,
        lines: [{
          name: text(body.contractLineName, 160) || quote.title,
          amount: body.contractAmount || revision.amount,
          currency: body.contractCurrency || revision.currency,
          documentationStatus: body.documentationStatus || 'undocumented',
          fxLocalPerReporting: body.fxLocalPerReporting || revision.fxLocalPerReporting
        }]
      }, userId);
    }
  }
  await query(
    `UPDATE project_quotes
     SET status = 'converted', converted_project_id = :projectId, updated_by = :userId
     WHERE id = :id`,
    { projectId: project.id, userId, id }
  );
  return getQuote(id);
}

function safeFileName(name) {
  return path.basename(String(name || 'belge')).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 180) || 'belge';
}

async function saveRevisionFile(revisionId, input) {
  const id = Number(revisionId);
  const rows = await query('SELECT id FROM project_quote_revisions WHERE id = :id', { id });
  if (!rows.length) throw new ProjectError('REVISION_NOT_FOUND', 'Teklif revizyonu bulunamadı.', 404);
  if (!Buffer.isBuffer(input.buffer) || !input.buffer.length) throw new ProjectError('FILE_REQUIRED', 'Belge seçilmelidir.', 400);
  if (input.buffer.length > MAX_BYTES) throw new ProjectError('FILE_TOO_LARGE', 'Belge en fazla 10 MB olabilir.', 413);
  const mimeType = String(input.mimeType || '').split(';')[0].toLowerCase();
  if (!ALLOWED_TYPES.has(mimeType)) throw new ProjectError('FILE_TYPE', 'Yalnız PDF veya görsel yüklenebilir.', 400);
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  const fileName = safeFileName(input.fileName);
  const storageName = `${Date.now()}-${crypto.randomUUID()}-${fileName}`;
  fs.writeFileSync(path.join(STORAGE_ROOT, storageName), input.buffer);
  const result = await query(
    `INSERT INTO project_quote_files
      (revision_id, file_name, mime_type, file_size, storage_ref, uploaded_by)
     VALUES (:revisionId,:fileName,:mimeType,:fileSize,:storageRef,:userId)`,
    { revisionId: id, fileName, mimeType, fileSize: input.buffer.length, storageRef: storageName, userId: input.userId }
  );
  return { id: Number(result.insertId), fileName, mimeType, fileSize: input.buffer.length };
}

async function readRevisionFile(fileId) {
  const rows = await query('SELECT * FROM project_quote_files WHERE id = :id', { id: Number(fileId) });
  if (!rows.length) throw new ProjectError('FILE_NOT_FOUND', 'Belge bulunamadı.', 404);
  const row = rows[0];
  return { fileName: row.file_name, mimeType: row.mime_type, buffer: fs.readFileSync(path.join(STORAGE_ROOT, row.storage_ref)) };
}

module.exports = {
  MAX_BYTES,
  listQuotes,
  getQuote,
  createQuote,
  addRevision,
  setStatus,
  convertQuote,
  saveRevisionFile,
  readRevisionFile
};
