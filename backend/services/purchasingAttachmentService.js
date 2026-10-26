'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { query } = require('../config/db');
const { PurchasingError } = require('./purchasingCommon');
const { logPurchaseAudit } = require('./purchasingAuditService');

const UPLOAD_ROOT = path.join(__dirname, '../../frontend/public/uploads/purchasing');
const PUBLIC_PREFIX = '/uploads/purchasing/';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const PDF_MIMES = new Set(['application/pdf']);

function mapAttachment(row) {
  if (!row) return null;
  return {
    id: row.id,
    requestId: row.request_id,
    attachmentKind: row.attachment_kind,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    url: row.storage_ref ? `${PUBLIC_PREFIX}${row.storage_ref}` : null,
    createdAt: row.created_at
  };
}

function sanitizeFileName(name) {
  return String(name || 'file')
    .replace(/[^\w.\-() ]+/g, '_')
    .slice(0, 120) || 'file';
}

async function assertRequestWritable(requestId, userId) {
  const rows = await query(
    `SELECT id, status, requested_by FROM purchase_requests WHERE id = :requestId`,
    { requestId }
  );
  if (!rows.length) throw new PurchasingError('NOT_FOUND', 'Talep bulunamadı', 404);
  const row = rows[0];
  if (row.requested_by !== userId) {
    throw new PurchasingError('FORBIDDEN', 'Yalnızca kendi talebinize ek ekleyebilirsiniz', 403);
  }
  if (!['draft', 'revision_requested'].includes(row.status)) {
    throw new PurchasingError('VALIDATION', 'Bu aşamada ek eklenemez', 400);
  }
  return row;
}

async function listAttachments(requestId) {
  const rows = await query(
    `SELECT * FROM purchase_attachments WHERE request_id = :requestId ORDER BY created_at`,
    { requestId }
  );
  return { attachments: rows.map(mapAttachment) };
}

async function addAttachment(userId, requestId, body = {}) {
  await assertRequestWritable(requestId, userId);
  const kind = String(body.kind || body.attachmentKind || '').toLowerCase();
  if (!['image', 'pdf'].includes(kind)) {
    throw new PurchasingError('VALIDATION', 'Ek türü image veya pdf olmalıdır', 400);
  }
  const mimeType = String(body.mimeType || '').toLowerCase();
  const fileName = sanitizeFileName(body.fileName);
  const dataBase64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!dataBase64) throw new PurchasingError('VALIDATION', 'Dosya verisi boş', 400);

  const buffer = Buffer.from(dataBase64, 'base64');
  const maxBytes = kind === 'pdf' ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  if (buffer.length > maxBytes) {
    throw new PurchasingError('VALIDATION', 'Dosya boyutu sınırı aşıldı', 400);
  }
  if (kind === 'image' && mimeType && !IMAGE_MIMES.has(mimeType)) {
    throw new PurchasingError('VALIDATION', 'Geçersiz görsel formatı', 400);
  }
  if (kind === 'pdf' && mimeType && !PDF_MIMES.has(mimeType)) {
    throw new PurchasingError('VALIDATION', 'Geçersiz PDF formatı', 400);
  }

  const storageRef = `${requestId}/${randomUUID()}-${fileName}`;
  const dir = path.join(UPLOAD_ROOT, String(requestId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_ROOT, storageRef), buffer);

  const [result] = await require('../config/db').getPool().query(
    `INSERT INTO purchase_attachments
     (request_id, attachment_kind, file_name, mime_type, file_size, storage_ref, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [requestId, kind, fileName, mimeType || null, buffer.length, storageRef, userId]
  );

  await logPurchaseAudit({
    entityType: 'request',
    entityId: requestId,
    action: 'attachment_add',
    actorUserId: userId,
    metadata: { attachmentId: result.insertId, kind, fileName }
  });

  const rows = await query(`SELECT * FROM purchase_attachments WHERE id = :id`, { id: result.insertId });
  return mapAttachment(rows[0]);
}

async function deleteAttachment(userId, requestId, attachmentId) {
  await assertRequestWritable(requestId, userId);
  const rows = await query(
    `SELECT * FROM purchase_attachments WHERE id = :attachmentId AND request_id = :requestId`,
    { attachmentId, requestId }
  );
  if (!rows.length) throw new PurchasingError('NOT_FOUND', 'Ek bulunamadı', 404);
  const row = rows[0];
  if (row.storage_ref) {
    const filePath = path.join(UPLOAD_ROOT, row.storage_ref);
    try {
      fs.unlinkSync(filePath);
    } catch {
      /* ignore missing file */
    }
  }
  await query(`DELETE FROM purchase_attachments WHERE id = :attachmentId`, { attachmentId });
  await logPurchaseAudit({
    entityType: 'request',
    entityId: requestId,
    action: 'attachment_delete',
    actorUserId: userId,
    metadata: { attachmentId }
  });
  return { ok: true };
}

module.exports = {
  listAttachments,
  addAttachment,
  deleteAttachment,
  mapAttachment
};
