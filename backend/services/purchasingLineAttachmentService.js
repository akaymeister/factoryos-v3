'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { PurchasingError } = require('./purchasingCommon');

const UPLOAD_ROOT = path.join(__dirname, '../../frontend/public/uploads/purchasing');
const PUBLIC_PREFIX = '/uploads/purchasing/';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;

function sanitizeFileName(name) {
  return String(name || 'file')
    .replace(/[^\w.\-() ]+/g, '_')
    .slice(0, 120) || 'file';
}

async function uploadLineAttachment(file, kind) {
  const type = String(kind || '').toLowerCase();
  if (!['image', 'pdf'].includes(type)) {
    throw new PurchasingError('VALIDATION', 'Ek türü image veya pdf olmalıdır', 400);
  }
  if (!file || !file.buffer || !file.buffer.length) {
    throw new PurchasingError('VALIDATION', 'Dosya boş', 400);
  }
  const maxBytes = type === 'pdf' ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  if (file.buffer.length > maxBytes) {
    throw new PurchasingError('VALIDATION', 'Dosya boyutu sınırı aşıldı', 400);
  }
  const mime = String(file.mimeType || '').toLowerCase();
  if (type === 'image' && mime && !mime.startsWith('image/')) {
    throw new PurchasingError('VALIDATION', 'Geçersiz görsel formatı', 400);
  }
  const pdfName = /\.pdf$/i.test(String(file.originalName || ''));
  const pdfMimeOk = !mime || mime === 'application/pdf' || mime === 'application/x-pdf' || (pdfName && mime === 'application/octet-stream');
  if (type === 'pdf' && !pdfMimeOk) {
    throw new PurchasingError('VALIDATION', 'Geçersiz PDF formatı', 400);
  }

  const storageRef = `tmp/${randomUUID()}-${sanitizeFileName(file.originalName)}`;
  const dir = path.join(UPLOAD_ROOT, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_ROOT, storageRef), file.buffer);

  return {
    ok: true,
    relPath: `${PUBLIC_PREFIX}${storageRef}`,
    fileName: file.originalName || sanitizeFileName(file.originalName)
  };
}

async function uploadLineAttachmentFromBody(body = {}) {
  const kind = String(body.kind || '').toLowerCase();
  const fileName = sanitizeFileName(body.fileName);
  const mimeType = String(body.mimeType || '').toLowerCase();
  const dataBase64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!dataBase64) throw new PurchasingError('VALIDATION', 'Dosya verisi boş', 400);
  const buffer = Buffer.from(dataBase64, 'base64');
  return uploadLineAttachment({ buffer, mimeType, originalName: fileName }, kind);
}

module.exports = { uploadLineAttachment, uploadLineAttachmentFromBody };
