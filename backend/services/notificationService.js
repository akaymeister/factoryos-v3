'use strict';

const { getPool, query } = require('../config/db');

const DEFAULT_LIMIT = 20;

function logNotificationError(event, details = {}) {
  // eslint-disable-next-line no-console
  console.error('[notifications]', event, JSON.stringify(details));
}

function userVisibilitySql() {
  return '(n.target_user_id IS NULL OR n.target_user_id = :userId)';
}

function effectiveReadSql() {
  return `(nus.read_at IS NOT NULL OR (n.target_user_id IS NULL AND n.is_read = 1) OR (n.target_user_id = :userId AND n.is_read = 1))`;
}

function listFromSql() {
  return `FROM notifications n
    LEFT JOIN notification_user_states nus
      ON nus.notification_id = n.id AND nus.user_id = :userId
    WHERE ${userVisibilitySql()}
      AND (nus.dismissed_at IS NULL)`;
}

function mapRow(row) {
  if (!row) return null;
  let messageVars = null;
  if (row.message_vars != null) {
    try {
      messageVars =
        typeof row.message_vars === 'object'
          ? row.message_vars
          : JSON.parse(row.message_vars);
    } catch {
      messageVars = null;
    }
  }
  const isRead = row.effective_read != null ? Boolean(row.effective_read) : Boolean(row.is_read);
  return {
    id: row.id,
    titleI18nKey: row.title_i18n_key,
    messageI18nKey: row.message_i18n_key,
    messageVars,
    notificationType: row.notification_type,
    moduleKey: row.module_key,
    entityType: row.entity_type,
    entityId: row.entity_id,
    severity: row.severity,
    isRead,
    targetUserId: row.target_user_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    readAt: row.user_read_at || row.read_at
  };
}

async function createNotification(payload) {
  const titleKey = String(payload.titleI18nKey || '').trim();
  const messageKey = String(payload.messageI18nKey || '').trim();
  const notificationType = String(payload.notificationType || '').trim();
  if (!titleKey || !messageKey || !notificationType) {
    throw new Error('INVALID_NOTIFICATION_PAYLOAD');
  }

  const messageVars =
    payload.messageVars && typeof payload.messageVars === 'object'
      ? JSON.stringify(payload.messageVars)
      : null;

  const pool = getPool();
  const [insertResult] = await pool.query(
    `INSERT INTO notifications (
      title_i18n_key, message_i18n_key, message_vars,
      notification_type, module_key, entity_type, entity_id,
      severity, target_user_id, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      titleKey,
      messageKey,
      messageVars,
      notificationType,
      payload.moduleKey || null,
      payload.entityType || null,
      payload.entityId ?? null,
      payload.severity || 'info',
      payload.targetUserId ?? null,
      payload.createdBy ?? null
    ]
  );

  const insertId = insertResult.insertId;
  return mapRow(
    (
      await query(`SELECT * FROM notifications WHERE id = :id LIMIT 1`, {
        id: insertId
      })
    )[0]
  );
}

async function notifyProjectCreated(createdByUserId, project) {
  try {
    if (!project?.id) return null;
    return await createNotification({
      titleI18nKey: 'notifications.new_project.title',
      messageI18nKey: 'notifications.new_project.message',
      messageVars: {
        code: project.projectCode || project.project_code || '',
        name: project.projectName || project.project_name || ''
      },
      notificationType: 'project_created',
      moduleKey: 'projects',
      entityType: 'project',
      entityId: project.id,
      severity: 'info',
      targetUserId: null,
      createdBy: createdByUserId
    });
  } catch (err) {
    logNotificationError('notifyProjectCreatedFailed', {
      projectId: project?.id,
      error: err.message
    });
    return null;
  }
}

async function notificationTargetUsers(permKeys = []) {
  const { userHasAnyPermission } = require('./permissionResolver');
  const users = await query(`SELECT id FROM users WHERE is_active = 1 ORDER BY id`);
  const targets = [];
  for (const user of users) {
    if (await userHasAnyPermission(user.id, permKeys)) {
      targets.push(user.id);
    }
  }
  return targets;
}

async function notifyWarehouseCreated(createdByUserId, warehouse) {
  try {
    if (!warehouse?.id) return [];
    const targets = await notificationTargetUsers([
      'stock.warehouses.view',
      'stock.warehouses.create',
      'stock.warehouses.edit',
      'stock.warehouses.delete'
    ]);
    const notifications = [];
    for (const targetUserId of targets) {
      notifications.push(await createNotification({
        titleI18nKey: 'notifications.new_warehouse.title',
        messageI18nKey: 'notifications.new_warehouse.message',
        messageVars: {
          code: warehouse.warehouseCode || warehouse.warehouse_code || '',
          name: warehouse.name || ''
        },
        notificationType: 'warehouse_created',
        moduleKey: 'stock',
        entityType: 'warehouse',
        entityId: warehouse.id,
        severity: 'info',
        targetUserId,
        createdBy: createdByUserId
      }));
    }
    return notifications;
  } catch (err) {
    logNotificationError('notifyWarehouseCreatedFailed', {
      warehouseId: warehouse?.id,
      error: err.message
    });
    return [];
  }
}

async function notifyWarehouseDeleteRequested(createdByUserId, request) {
  try {
    if (!request?.id) return [];
    const targets = await notificationTargetUsers(['stock.warehouses.delete.approve']);
    const notifications = [];
    for (const targetUserId of targets) {
      notifications.push(await createNotification({
        titleI18nKey: 'notifications.warehouse_delete_request.title',
        messageI18nKey: 'notifications.warehouse_delete_request.message',
        messageVars: {
          target: request.targetType === 'warehouse'
            ? request.warehouseName || ''
            : `${request.warehouseName || ''} / ${request.subcategoryName || ''}`,
          reason: request.reason || ''
        },
        notificationType: 'warehouse_delete_requested',
        moduleKey: 'stock',
        entityType: 'warehouse_delete_request',
        entityId: request.id,
        severity: 'warning',
        targetUserId,
        createdBy: createdByUserId
      }));
    }
    return notifications;
  } catch (err) {
    logNotificationError('notifyWarehouseDeleteRequestedFailed', {
      requestId: request?.id,
      error: err.message
    });
    return [];
  }
}

async function listNotificationsForUser(userId, { limit = DEFAULT_LIMIT } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), 50);
  const rows = await query(
    `SELECT n.*, nus.read_at AS user_read_at,
            ${effectiveReadSql()} AS effective_read
     ${listFromSql()}
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT ${safeLimit}`,
    { userId }
  );
  return rows.map(mapRow);
}

async function countUnreadForUser(userId) {
  const rows = await query(
    `SELECT COUNT(*) AS cnt
     ${listFromSql()}
       AND NOT (${effectiveReadSql()})`,
    { userId }
  );
  return Number(rows[0]?.cnt || 0);
}

async function upsertUserRead(userId, notificationId) {
  await query(
    `INSERT INTO notification_user_states (user_id, notification_id, read_at)
     VALUES (:userId, :notificationId, CURRENT_TIMESTAMP)
     ON DUPLICATE KEY UPDATE read_at = COALESCE(read_at, CURRENT_TIMESTAMP)`,
    { userId, notificationId }
  );
  await query(
    `UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
     WHERE id = :notificationId AND target_user_id = :userId`,
    { userId, notificationId }
  );
}

async function markNotificationRead(userId, notificationId) {
  const rows = await query(
    `SELECT n.id FROM notifications n
     WHERE n.id = :notificationId AND ${userVisibilitySql()}
     LIMIT 1`,
    { userId, notificationId }
  );
  if (!rows.length) return null;

  await upsertUserRead(userId, notificationId);

  const refreshed = await query(
    `SELECT n.*, nus.read_at AS user_read_at,
            ${effectiveReadSql()} AS effective_read
     FROM notifications n
     LEFT JOIN notification_user_states nus
       ON nus.notification_id = n.id AND nus.user_id = :userId
     WHERE n.id = :notificationId
     LIMIT 1`,
    { userId, notificationId }
  );
  return mapRow(refreshed[0]);
}

async function markAllNotificationsRead(userId) {
  const unread = await query(
    `SELECT n.id
     ${listFromSql()}
       AND NOT (${effectiveReadSql()})`,
    { userId }
  );
  for (const row of unread) {
    await upsertUserRead(userId, row.id);
  }
  return { updated: unread.length };
}

async function clearAllNotificationsForUser(userId) {
  const visible = await query(
    `SELECT n.id
     ${listFromSql()}`,
    { userId }
  );
  for (const row of visible) {
    await query(
      `INSERT INTO notification_user_states (user_id, notification_id, read_at, dismissed_at)
       VALUES (:userId, :notificationId, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON DUPLICATE KEY UPDATE
         read_at = COALESCE(read_at, CURRENT_TIMESTAMP),
         dismissed_at = CURRENT_TIMESTAMP`,
      { userId, notificationId: row.id }
    );
  }
  return { cleared: visible.length };
}

module.exports = {
  createNotification,
  notifyProjectCreated,
  notifyWarehouseCreated,
  notifyWarehouseDeleteRequested,
  listNotificationsForUser,
  countUnreadForUser,
  markNotificationRead,
  markAllNotificationsRead,
  clearAllNotificationsForUser,
  DEFAULT_LIMIT
};
