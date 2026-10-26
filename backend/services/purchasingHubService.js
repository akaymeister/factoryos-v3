'use strict';

const { query } = require('../config/db');
const { getHubCardsForPage } = require('./adminRegistryService');
const { getCompanySettings } = require('./companySettingsService');

async function getHub(userId) {
  const cards = await getHubCardsForPage('purchasing.hub', userId, async (uid, perms) => {
    const { userHasAnyPermission } = require('./permissionResolver');
    return userHasAnyPermission(uid, perms);
  });

  const countsRows = await query(
    `SELECT
      SUM(CASE WHEN status IN ('pending_approval','resubmitted') THEN 1 ELSE 0 END) AS pending_requests,
      SUM(CASE WHEN DATE(created_at) = CURDATE() AND status != 'draft' THEN 1 ELSE 0 END) AS opened_today,
      SUM(CASE WHEN status = 'revision_requested' THEN 1 ELSE 0 END) AS revision_requests
     FROM purchase_requests`
  );

  const orderRows = await query(
    `SELECT
      SUM(CASE WHEN status IN ('po_issued','in_processing') THEN 1 ELSE 0 END) AS orders_in_progress,
      SUM(CASE WHEN status IN ('finance_notified','completed') THEN 1 ELSE 0 END) AS orders_completed,
      SUM(CASE WHEN status = 'finance_notified' THEN 1 ELSE 0 END) AS finance_pending,
      SUM(CASE WHEN receipt_status = 'waiting_receipt' AND status NOT IN ('cancelled') THEN 1 ELSE 0 END) AS receipt_waiting
     FROM purchase_orders`
  );

  let companyBranding = { companyName: '', logoUrl: null };
  try {
    const s = await getCompanySettings();
    companyBranding = { companyName: s.companyName || '', logoUrl: s.logoUrl || null };
  } catch {
    /* ignore */
  }

  const c = countsRows[0] || {};
  const o = orderRows[0] || {};

  return {
    cards,
    counts: {
      pendingRequests: Number(c.pending_requests || 0),
      openedToday: Number(c.opened_today || 0),
      revisionRequests: Number(c.revision_requests || 0),
      ordersInProgress: Number(o.orders_in_progress || 0),
      ordersCompleted: Number(o.orders_completed || 0),
      financePending: Number(o.finance_pending || 0),
      receiptWaiting: Number(o.receipt_waiting || 0)
    },
    companyBranding
  };
}

module.exports = { getHub };
