'use strict';

const { query } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { logActivity } = require('./activityLogService');

function nameOf(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  if (!name) throw new HrError(400, 'WORK_ITEM_NAME_REQUIRED', 'İş kalemi adı zorunludur.');
  return name;
}

function mapItem(row) {
  return {
    id: Number(row.id),
    name: row.name,
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order || 0)
  };
}

function duplicateError(err) {
  if (err?.code === 'ER_DUP_ENTRY') {
    return new HrError(409, 'WORK_ITEM_EXISTS', 'Bu iş kalemi zaten var.');
  }
  if (err?.code === 'ER_NO_SUCH_TABLE') {
    return new HrError(503, 'HR_SCHEMA_PENDING', 'Yapılan iş tablosu henüz yok.');
  }
  return err;
}

async function logChange(actorId, action, entityId, before, after) {
  await logActivity({
    userId: actorId || null,
    action,
    entityType: 'hr_work_item',
    entityId: entityId == null ? null : String(entityId),
    moduleKey: 'hr',
    summary: action,
    metadata: { before: before || null, after: after || null }
  });
}

async function listWorkItems({ includeInactive = true } = {}) {
  try {
    const rows = await query(
      `SELECT id, name, is_active, sort_order
       FROM hr_work_items
       ${includeInactive ? '' : 'WHERE is_active = 1'}
       ORDER BY is_active DESC, sort_order, name`
    );
    return { workItems: rows.map(mapItem) };
  } catch (err) {
    throw duplicateError(err);
  }
}

async function getWorkItem(id) {
  const rows = await query('SELECT id, name, is_active, sort_order FROM hr_work_items WHERE id = :id LIMIT 1', { id });
  if (!rows.length) throw new HrError(404, 'WORK_ITEM_NOT_FOUND', 'İş kalemi bulunamadı.');
  return mapItem(rows[0]);
}

async function createWorkItem(body, actorId) {
  const name = nameOf(body.name);
  const sortOrder = Number.isInteger(Number(body.sortOrder)) ? Number(body.sortOrder) : 0;
  const isActive = body.isActive !== false;
  try {
    const result = await query(
      `INSERT INTO hr_work_items (name, sort_order, is_active, created_by, updated_by)
       VALUES (:name, :sortOrder, :isActive, :actorId, :actorId)`,
      { name, sortOrder, isActive: isActive ? 1 : 0, actorId: actorId || null }
    );
    const created = await getWorkItem(result.insertId);
    await logChange(actorId, 'HR_WORK_ITEM_CREATE', created.id, null, created);
    return created;
  } catch (err) {
    throw duplicateError(err);
  }
}

async function updateWorkItem(id, body, actorId) {
  const before = await getWorkItem(id);
  const name = nameOf(body.name);
  const sortOrder = Number.isInteger(Number(body.sortOrder)) ? Number(body.sortOrder) : before.sortOrder;
  const isActive = body.isActive !== false;
  try {
    await query(
      `UPDATE hr_work_items
       SET name = :name, sort_order = :sortOrder, is_active = :isActive, updated_by = :actorId
       WHERE id = :id`,
      { id, name, sortOrder, isActive: isActive ? 1 : 0, actorId: actorId || null }
    );
  } catch (err) {
    throw duplicateError(err);
  }
  const after = await getWorkItem(id);
  await logChange(actorId, 'HR_WORK_ITEM_UPDATE', id, before, after);
  return after;
}

async function deleteWorkItem(id, actorId) {
  const before = await getWorkItem(id);
  const used = await query(
    'SELECT id FROM hr_attendance WHERE work_item_id = :id LIMIT 1',
    { id }
  );
  if (used.length) {
    throw new HrError(409, 'WORK_ITEM_IN_USE', 'Bu iş kalemi puantajda var. Silinmez; kapatılır.');
  }
  await query('DELETE FROM hr_work_items WHERE id = :id', { id });
  await logChange(actorId, 'HR_WORK_ITEM_DELETE', id, before, null);
  return { deleted: true };
}

module.exports = {
  listWorkItems,
  createWorkItem,
  updateWorkItem,
  deleteWorkItem
};
