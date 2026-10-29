'use strict';

const { query, getPool } = require('../config/db');
const { getDocumentPrefixes } = require('./documentPrefixesService');
const {
  PurchasingError,
  parsePositiveQty,
  requireReason,
  nextDocumentNo,
  redactLines,
  userCanViewPurchasingCost
} = require('./purchasingCommon');
const { logPurchaseAudit } = require('./purchasingAuditService');
const {
  notifyRequestSubmitted,
  notifyRequestApproved,
  notifyRevisionRequested,
  notifyRequestRejected
} = require('./purchasingNotificationService');
const { createPurchaseOrderFromRequest } = require('./purchasingOrderService');
const { listAttachments } = require('./purchasingAttachmentService');
const { formatStockDisplay } = require('./purchasingProductService');
const { assertProjectsOpen } = require('./projectEntryGuard');
const {
  resolveRequestTarget,
  normalizeTargetLines,
  targetFields,
  targetFilterSql
} = require('./purchasingTargetService');

const REQUEST_PREFIX = 'PRQ';

const REQUEST_TARGET_SELECT = `p.project_name AS project_name, p.project_code,
            f.code AS factory_code, f.name AS factory_name`;
const REQUEST_TARGET_JOIN = `LEFT JOIN projects p ON p.id = r.project_id
     LEFT JOIN factories f ON f.id = r.factory_id`;

function mapRequestRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    requestNo: row.request_no,
    status: row.status,
    projectId: row.project_id,
    projectName: row.project_name || null,
    projectCode: row.project_code || null,
    ...targetFields(row),
    requestedBy: row.requested_by,
    requestedByName: row.requested_by_name || null,
    notes: row.notes,
    title: row.title || null,
    revisionNote: row.revision_note,
    rejectedReason: row.rejected_reason,
    submittedAt: row.submitted_at,
    approvedAt: row.approved_at,
    approvedBy: row.approved_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapLineRow(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    lineNo: row.line_no,
    projectId: row.project_id,
    factoryId: row.factory_id != null ? Number(row.factory_id) : null,
    lineType: row.line_type || 'stock',
    itemDescription: row.item_description || null,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name || null,
    subcategoryId: row.subcategory_id,
    subcategoryName: row.subcategory_name || null,
    productId: row.product_id,
    productCode: row.product_code || null,
    displayName: row.display_name || row.item_description || null,
    unitCode: row.unit_code,
    requestedQty: Number(row.requested_qty),
    approvedQty: row.approved_qty != null ? Number(row.approved_qty) : null,
    lineStatus: row.line_status,
    cancelReason: row.cancel_reason,
    revisionNote: row.revision_note,
    lineNote: row.line_note || null,
    lineImagePath: row.line_image_path || null,
    linePdfPath: row.line_pdf_path || null
  };
}

async function loadRequestLines(requestId) {
  const rows = await query(
    `SELECT l.*, w.name AS warehouse_name, sc.category_name AS subcategory_name,
            p.product_code, p.display_name,
            COALESCE(psb.quantity, 0) AS stock_qty
     FROM purchase_request_lines l
     LEFT JOIN stock_warehouses w ON w.id = l.warehouse_id
     LEFT JOIN stock_categories sc ON sc.id = l.subcategory_id
     LEFT JOIN stock_products p ON p.id = l.product_id
     LEFT JOIN product_stock_balances psb
       ON psb.product_id = l.product_id AND psb.warehouse_id = l.warehouse_id
     WHERE l.request_id = :requestId
     ORDER BY l.line_no`,
    { requestId }
  );
  return rows.map((row) => ({
    ...mapLineRow(row),
    stockDisplay: row.product_id != null ? formatStockDisplay(row.stock_qty, row.unit_code) : null
  }));
}

async function getRequestById(id, userId, { canViewCost = false } = {}) {
  const rows = await query(
    `SELECT r.*, ${REQUEST_TARGET_SELECT},
            u.full_name AS requested_by_name
     FROM purchase_requests r
     ${REQUEST_TARGET_JOIN}
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.id = :id`,
    { id }
  );
  if (!rows.length) throw new PurchasingError('NOT_FOUND', 'Talep bulunamadı', 404);
  const request = mapRequestRow(rows[0]);
  request.lines = await loadRequestLines(id);
  const { attachments } = await listAttachments(id);
  request.attachments = attachments;
  return request;
}

function parseListFilter(query = {}) {
  const bucket = String(query.bucket || query.listType || 'all').toLowerCase();
  return { bucket, limit: Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 50), offset: Math.max(parseInt(query.offset, 10) || 0, 0) };
}

function bucketWhere(bucket, alias = 'r') {
  switch (bucket) {
    case 'pending':
      return ` AND ${alias}.status IN ('pending_approval','resubmitted')`;
    case 'approved':
      return ` AND ${alias}.status = 'approved'`;
    case 'rejected':
      return ` AND ${alias}.status = 'rejected'`;
    case 'revision':
      return ` AND ${alias}.status = 'revision_requested'`;
    case 'drafts':
      return ` AND ${alias}.status = 'draft'`;
    case 'my_revision':
      return ` AND ${alias}.status = 'revision_requested'`;
    default:
      return '';
  }
}

async function listRequests(userId, queryParams = {}) {
  const { bucket, limit, offset } = parseListFilter(queryParams);
  let extra = bucketWhere(bucket) + targetFilterSql(queryParams.target);
  const params = { limit, offset };

  if (bucket === 'drafts' || bucket === 'my_revision') {
    extra += ' AND r.requested_by = :userId';
    params.userId = userId;
  }

  const totalRows = await query(
    `SELECT COUNT(*) AS total FROM purchase_requests r WHERE 1=1 ${extra}`,
    params
  );
  const rows = await query(
    `SELECT r.*, ${REQUEST_TARGET_SELECT}, u.full_name AS requested_by_name
     FROM purchase_requests r
     ${REQUEST_TARGET_JOIN}
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE 1=1 ${extra}
     ORDER BY r.updated_at DESC
     LIMIT :limit OFFSET :offset`,
    params
  );

  return {
    items: rows.map(mapRequestRow),
    total: Number(totalRows[0]?.total || 0),
    limit,
    offset,
    bucket
  };
}

async function insertRequestLines(conn, requestId, lines) {
  for (const line of lines) {
    await conn.query(
      `INSERT INTO purchase_request_lines
       (request_id, line_no, project_id, factory_id, line_type, warehouse_id, subcategory_id, product_id, item_description,
        unit_code, requested_qty, line_status, line_note, line_image_path, line_pdf_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      [
        requestId, line.lineNo, line.projectId, line.factoryId, line.lineType, line.warehouseId, line.subcategoryId,
        line.productId, line.itemDescription, line.unitCode, line.requestedQty, line.lineNote, line.lineImagePath, line.linePdfPath
      ]
    );
  }
}

async function createRequest(userId, body = {}) {
  const target = await resolveRequestTarget(userId, body);
  const lines = normalizeTargetLines(body, target);
  await assertProjectsOpen([target.projectId, ...lines.map((line) => line.projectId)],
    (message) => new PurchasingError('PROJECT_ARCHIVED', message, 409));
  const requestNo = await nextDocumentNo('purchase_requests', 'request_no', REQUEST_PREFIX);
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [ins] = await conn.query(
      `INSERT INTO purchase_requests (request_no, status, target_type, project_id, factory_id, requested_by, title, notes)
       VALUES (?, 'draft', ?, ?, ?, ?, ?, ?)`,
      [requestNo, target.targetType, target.projectId, target.factoryId, userId, body.title || null, body.notes || null]
    );
    const requestId = ins.insertId;
    await insertRequestLines(conn, requestId, lines);
    await conn.commit();
    await logPurchaseAudit({
      entityType: 'request',
      entityId: requestId,
      action: 'create',
      actorUserId: userId,
      metadata: { targetType: target.targetType, factoryId: target.factoryId }
    });
    return getRequestById(requestId, userId);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function updateRequest(userId, id, body = {}) {
  const existing = await getRequestById(id, userId);
  if (!['draft', 'revision_requested'].includes(existing.status)) {
    throw new PurchasingError('VALIDATION', 'Yalnızca taslak veya revize talepleri düzenlenebilir', 400);
  }
  if (existing.requestedBy !== userId) {
    throw new PurchasingError('FORBIDDEN', 'Yalnızca kendi talebinizi düzenleyebilirsiniz', 403);
  }
  const target = await resolveRequestTarget(userId, body, existing);
  const targetChanged = target.targetType !== existing.targetType
    || Number(target.projectId || 0) !== Number(existing.projectId || 0)
    || Number(target.factoryId || 0) !== Number(existing.factoryId || 0);
  if (targetChanged && !body.lines) {
    throw new PurchasingError('VALIDATION', 'Hedef değişince satırlar yeniden gönderilmelidir', 400);
  }
  const lines = body.lines ? normalizeTargetLines(body, target) : null;
  await assertProjectsOpen([target.projectId, ...(lines || []).map((line) => line.projectId)],
    (message) => new PurchasingError('PROJECT_ARCHIVED', message, 409));
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (lines) await conn.query(`DELETE FROM purchase_request_lines WHERE request_id = ?`, [id]);
    await conn.query(
      `UPDATE purchase_requests
       SET target_type = ?, project_id = ?, factory_id = ?, title = ?, notes = ?, updated_at = NOW()
       WHERE id = ?`,
      [target.targetType, target.projectId, target.factoryId, body.title ?? existing.title, body.notes ?? existing.notes, id]
    );
    if (lines) await insertRequestLines(conn, id, lines);
    await conn.commit();
    await logPurchaseAudit({ entityType: 'request', entityId: id, action: 'update', actorUserId: userId });
    return getRequestById(id, userId);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function submitRequest(userId, id) {
  const existing = await getRequestById(id, userId);
  if (!['draft', 'revision_requested'].includes(existing.status)) {
    throw new PurchasingError('VALIDATION', 'Talep gönderilemez', 400);
  }
  if (existing.requestedBy !== userId) {
    throw new PurchasingError('FORBIDDEN', 'Yalnızca kendi talebinizi gönderebilirsiniz', 403);
  }
  const status = existing.status === 'revision_requested' ? 'resubmitted' : 'pending_approval';
  await query(
    `UPDATE purchase_requests SET status = :status, submitted_at = NOW(), revision_note = NULL WHERE id = :id`,
    { id, status }
  );
  const updated = await getRequestById(id, userId);
  await logPurchaseAudit({ entityType: 'request', entityId: id, action: 'submit', actorUserId: userId });
  await notifyRequestSubmitted(updated);
  return getRequestById(id, userId);
}

async function approveRequest(userId, id) {
  const existing = await getRequestById(id, userId);
  if (!['submitted', 'pending_approval', 'resubmitted'].includes(existing.status)) {
    throw new PurchasingError('VALIDATION', 'Talep onaylanamaz', 400);
  }
  const activeLines = existing.lines.filter((l) => l.lineStatus === 'active');
  if (!activeLines.length) throw new PurchasingError('VALIDATION', 'Aktif satır yok', 400);

  await query(
    `UPDATE purchase_requests SET status = 'approved', approved_at = NOW(), approved_by = :userId WHERE id = :id`,
    { id, userId }
  );
  for (const line of activeLines) {
    if (line.approvedQty == null) {
      await query(
        `UPDATE purchase_request_lines SET approved_qty = requested_qty WHERE id = :id`,
        { id: line.id }
      );
    }
  }
  const order = await createPurchaseOrderFromRequest(userId, id);
  const updated = await getRequestById(id, userId);
  await logPurchaseAudit({ entityType: 'request', entityId: id, action: 'approve', actorUserId: userId });
  await notifyRequestApproved(updated, order);
  return { request: updated, order };
}

async function rejectRequest(userId, id, body = {}) {
  const reason = requireReason(body.reason, 'Red gerekçesi');
  const existing = await getRequestById(id, userId);
  if (existing.status === 'rejected') {
    await query(
      `UPDATE purchase_requests SET rejected_reason = :reason WHERE id = :id`,
      { id, reason }
    );
    const updated = await getRequestById(id, userId);
    await notifyRequestRejected(updated);
    return updated;
  }
  if (!['submitted', 'pending_approval', 'resubmitted'].includes(existing.status)) {
    const blocked = {
      approved: 'Talep onaylandığı için reddedilemez',
      draft: 'Taslak talep reddedilemez',
      revision_requested: 'Revizyondaki talep reddedilemez',
      cancelled: 'İptal edilmiş talep reddedilemez'
    };
    throw new PurchasingError('VALIDATION', blocked[existing.status] || 'Talep reddedilemez', 400);
  }
  await query(
    `UPDATE purchase_requests SET status = 'rejected', rejected_reason = :reason WHERE id = :id`,
    { id, reason }
  );
  await logPurchaseAudit({ entityType: 'request', entityId: id, action: 'reject', actorUserId: userId, reason });
  const updated = await getRequestById(id, userId);
  await notifyRequestRejected(updated);
  return updated;
}

async function sendRevision(userId, id, body = {}) {
  const reason = requireReason(body.reason, 'Revizyon gerekçesi');
  const existing = await getRequestById(id, userId);
  if (!['submitted', 'pending_approval', 'resubmitted'].includes(existing.status)) {
    throw new PurchasingError('VALIDATION', 'Revizyona gönderilemez', 400);
  }
  await query(
    `UPDATE purchase_requests SET status = 'revision_requested', revision_note = :reason WHERE id = :id`,
    { id, reason }
  );
  await logPurchaseAudit({ entityType: 'request', entityId: id, action: 'revision', actorUserId: userId, reason });
  const updated = await getRequestById(id, userId);
  await notifyRevisionRequested(updated);
  return updated;
}

async function cancelLine(userId, requestId, lineId, body = {}) {
  const reason = requireReason(body.reason, 'İptal gerekçesi');
  const request = await getRequestById(requestId, userId);
  if (!['submitted', 'pending_approval', 'resubmitted'].includes(request.status)) {
    throw new PurchasingError('VALIDATION', 'Bu aşamada satır iptal edilemez', 400);
  }
  await query(
    `UPDATE purchase_request_lines SET line_status = 'cancelled_with_reason', cancel_reason = :reason WHERE id = :lineId AND request_id = :requestId`,
    { lineId, requestId, reason }
  );
  await logPurchaseAudit({
    entityType: 'request_line',
    entityId: lineId,
    action: 'line_cancel',
    actorUserId: userId,
    reason,
    metadata: { requestId }
  });
  return getRequestById(requestId, userId);
}

async function reviseLineQty(userId, requestId, lineId, body = {}) {
  const qty = parsePositiveQty(body.approvedQty ?? body.quantity, 'miktar');
  const request = await getRequestById(requestId, userId);
  if (!['submitted', 'pending_approval', 'resubmitted'].includes(request.status)) {
    throw new PurchasingError('VALIDATION', 'Bu aşamada miktar revizyonu yapılamaz', 400);
  }
  await query(
    `UPDATE purchase_request_lines SET approved_qty = :qty, line_status = 'qty_revised' WHERE id = :lineId AND request_id = :requestId`,
    { lineId, requestId, qty }
  );
  await logPurchaseAudit({
    entityType: 'request_line',
    entityId: lineId,
    action: 'qty_revise',
    actorUserId: userId,
    metadata: { requestId, qty }
  });
  return getRequestById(requestId, userId);
}

module.exports = {
  listRequests,
  getRequestById,
  createRequest,
  updateRequest,
  submitRequest,
  approveRequest,
  rejectRequest,
  sendRevision,
  cancelLine,
  reviseLineQty
};
