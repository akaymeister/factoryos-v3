'use strict';

const { query } = require('../config/db');
const { createNotification } = require('./notificationService');
const { userHasAnyPermission } = require('./permissionResolver');

async function targetUsers(permKeys = []) {
  const users = await query(`SELECT id FROM users WHERE is_active = 1 ORDER BY id`);
  const targets = [];
  for (const user of users) {
    if (await userHasAnyPermission(user.id, permKeys)) {
      targets.push(user.id);
    }
  }
  return targets;
}

async function notifyMany(userIds, payload) {
  const unique = [...new Set(userIds.filter(Boolean))];
  const results = [];
  for (const targetUserId of unique) {
    results.push(await createNotification({ ...payload, targetUserId }));
  }
  return results;
}

async function notifyRequestSubmitted(request) {
  const approvers = await targetUsers(['purchasing.requests.approve', 'purchasing.requests.view']);
  return notifyMany(approvers, {
    titleI18nKey: 'notifications.purchasing.request_submitted.title',
    messageI18nKey: 'notifications.purchasing.request_submitted.message',
    messageVars: { requestNo: request.requestNo || request.request_no },
    notificationType: 'purchasing_request_submitted',
    moduleKey: 'purchasing',
    entityType: 'purchase_request',
    entityId: request.id,
    severity: 'info',
    createdBy: request.requestedBy || request.requested_by
  });
}

async function notifyRequestApproved(request, order) {
  const requesterId = request.requestedBy || request.requested_by;
  const processors = await targetUsers(['purchasing.orders.process', 'purchasing.orders.view']);
  await notifyMany([requesterId], {
    titleI18nKey: 'notifications.purchasing.request_approved.title',
    messageI18nKey: 'notifications.purchasing.request_approved.message',
    messageVars: { requestNo: request.requestNo || request.request_no },
    notificationType: 'purchasing_request_approved',
    moduleKey: 'purchasing',
    entityType: 'purchase_request',
    entityId: request.id,
    severity: 'success',
    createdBy: request.approvedBy || request.approved_by
  });
  return notifyMany(processors, {
    titleI18nKey: 'notifications.purchasing.order_issued.title',
    messageI18nKey: 'notifications.purchasing.order_issued.message',
    messageVars: { orderNo: order.orderNo || order.order_no },
    notificationType: 'purchasing_order_issued',
    moduleKey: 'purchasing',
    entityType: 'purchase_order',
    entityId: order.id,
    severity: 'info',
    createdBy: request.approvedBy || request.approved_by
  });
}

async function notifyRevisionRequested(request) {
  return notifyMany([request.requestedBy || request.requested_by], {
    titleI18nKey: 'notifications.purchasing.revision_requested.title',
    messageI18nKey: 'notifications.purchasing.revision_requested.message',
    messageVars: { requestNo: request.requestNo || request.request_no },
    notificationType: 'purchasing_revision_requested',
    moduleKey: 'purchasing',
    entityType: 'purchase_request',
    entityId: request.id,
    severity: 'warning',
    createdBy: null
  });
}

async function notifyRequestRejected(request) {
  return notifyMany([request.requestedBy || request.requested_by], {
    titleI18nKey: 'notifications.purchasing.request_rejected.title',
    messageI18nKey: 'notifications.purchasing.request_rejected.message',
    messageVars: { requestNo: request.requestNo || request.request_no },
    notificationType: 'purchasing_request_rejected',
    moduleKey: 'purchasing',
    entityType: 'purchase_request',
    entityId: request.id,
    severity: 'error',
    createdBy: null
  });
}

async function notifyOrderCompleted(order) {
  const financeTargets = await targetUsers(['module.purchasing']);
  return notifyMany(financeTargets, {
    titleI18nKey: 'notifications.purchasing.finance_pending.title',
    messageI18nKey: 'notifications.purchasing.finance_pending.message',
    messageVars: { orderNo: order.orderNo || order.order_no },
    notificationType: 'purchasing_finance_pending',
    moduleKey: 'purchasing',
    entityType: 'purchase_order',
    entityId: order.id,
    severity: 'info',
    createdBy: order.processedBy || order.processed_by
  });
}

module.exports = {
  notifyRequestSubmitted,
  notifyRequestApproved,
  notifyRevisionRequested,
  notifyRequestRejected,
  notifyOrderCompleted
};
