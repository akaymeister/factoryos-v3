'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { query, getPool } = require('../config/db');
const { HrError } = require('./hrEmployeeService');

const STORAGE_ROOT = path.join(__dirname, '../../storage/hr-documents');
const MAX_BYTES = 10 * 1024 * 1024;

const ALLOWED_TYPES = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx'
};

function sanitizeFileName(name) {
  return String(name || 'belge')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .trim()
    .slice(0, 150) || 'belge';
}

function mapDocument(row) {
  return {
    id: Number(row.id),
    employeeId: Number(row.employee_id),
    name: row.document_name,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSize: Number(row.file_size),
    uploadedBy: row.uploaded_by_name || '',
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || '')
  };
}

async function assertEmployee(employeeId) {
  const rows = await query('SELECT id FROM hr_employees WHERE id = :id LIMIT 1', { id: employeeId });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Personel bulunamadı');
}

async function listDocuments(employeeId) {
  await assertEmployee(employeeId);
  const rows = await query(
    `SELECT d.*, COALESCE(u.full_name, u.username) AS uploaded_by_name
     FROM hr_employee_documents d
     LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE d.employee_id = :employeeId
     ORDER BY d.created_at DESC, d.id DESC`,
    { employeeId }
  );
  return { documents: rows.map(mapDocument) };
}

async function addDocument(employeeId, { buffer, contentType, fileName, documentName }, actorId) {
  await assertEmployee(employeeId);
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = ALLOWED_TYPES[mime];
  if (!ext) {
    throw new HrError(400, 'DOC_TYPE', 'Belge PDF, görsel (png, jpg, webp), Word veya Excel olmalıdır.');
  }
  if (!buffer || !buffer.length) throw new HrError(400, 'DOC_EMPTY', 'Belge dosyası boş.');
  if (buffer.length > MAX_BYTES) throw new HrError(400, 'DOC_TOO_LARGE', 'Belge en fazla 10 MB olabilir.');
  const name = String(documentName || '').trim().replace(/\s+/g, ' ').slice(0, 160);
  if (!name) throw new HrError(400, 'DOC_NAME_REQUIRED', 'Belge adı zorunludur.');
  const safeFile = sanitizeFileName(fileName);

  const storageRef = `${employeeId}/${randomUUID()}.${ext}`;
  fs.mkdirSync(path.join(STORAGE_ROOT, String(employeeId)), { recursive: true });
  fs.writeFileSync(path.join(STORAGE_ROOT, storageRef), buffer);

  try {
    const [result] = await getPool().query(
      `INSERT INTO hr_employee_documents
        (employee_id, document_name, file_name, mime_type, file_size, storage_ref, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [employeeId, name, safeFile, mime, buffer.length, storageRef, actorId || null]
    );
    const rows = await query(
      `SELECT d.*, COALESCE(u.full_name, u.username) AS uploaded_by_name
       FROM hr_employee_documents d LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.id = :id`,
      { id: result.insertId }
    );
    return mapDocument(rows[0]);
  } catch (err) {
    fs.rmSync(path.join(STORAGE_ROOT, storageRef), { force: true });
    throw err;
  }
}

async function getDocumentFile(documentId) {
  const rows = await query('SELECT * FROM hr_employee_documents WHERE id = :id LIMIT 1', { id: documentId });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Belge bulunamadı');
  const row = rows[0];
  const full = path.join(STORAGE_ROOT, row.storage_ref);
  if (!full.startsWith(STORAGE_ROOT) || !fs.existsSync(full)) {
    throw new HrError(404, 'DOC_FILE_MISSING', 'Belge dosyası sunucuda bulunamadı.');
  }
  return { path: full, fileName: row.file_name, mimeType: row.mime_type };
}

async function deleteDocument(documentId) {
  const rows = await query('SELECT * FROM hr_employee_documents WHERE id = :id LIMIT 1', { id: documentId });
  if (!rows.length) throw new HrError(404, 'NOT_FOUND', 'Belge bulunamadı');
  await query('DELETE FROM hr_employee_documents WHERE id = :id', { id: documentId });
  const full = path.join(STORAGE_ROOT, rows[0].storage_ref);
  if (full.startsWith(STORAGE_ROOT)) fs.rmSync(full, { force: true });
  return { deleted: true, id: Number(documentId) };
}

module.exports = {
  MAX_BYTES,
  ALLOWED_TYPES,
  listDocuments,
  addDocument,
  getDocumentFile,
  deleteDocument
};
