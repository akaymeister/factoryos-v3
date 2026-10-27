'use strict';

const { query } = require('../config/db');
const { getCompanySettings } = require('./companySettingsService');
const { userCanViewPurchasingCost } = require('./purchasingCommon');
const { targetFields } = require('./purchasingTargetService');

const RECEIPT_TARGET_JOIN = `LEFT JOIN projects p ON p.id = r.project_id
     LEFT JOIN factories f ON f.id = r.factory_id`;

/**
 * Mal Kabul read API — onaylı satınalma fişlerini purchase_orders üzerinden listeler.
 * Fiziksel kabul / stok hareketi oluşturmaz.
 */

async function getCompanyBranding() {
  try {
    const settings = await getCompanySettings();
    return {
      companyName: settings.companyName || '',
      logoUrl: settings.logoUrl || null
    };
  } catch {
    return { companyName: '', logoUrl: null };
  }
}

function receiptStatusFromOrder(row) {
  if (row.receipt_status === 'received') return 'completed';
  if (row.receipt_status === 'partial_received') return 'partial';
  if (row.receipt_status === 'cancelled') return 'cancelled';
  return 'awaiting';
}

function mapReceiptOrder(row) {
  return {
    id: row.id,
    orderNo: row.order_no,
    requestNo: row.request_no,
    projectName: row.project_name || null,
    projectCode: row.project_code || null,
    ...targetFields(row),
    requesterName: row.requester_name || null,
    orderDate: row.created_at,
    status: receiptStatusFromOrder(row),
    receiptStatus: row.receipt_status,
    poStatus: row.status
  };
}

function listTypeWhere(listType) {
  switch (String(listType || 'active').toLowerCase()) {
    case 'completed':
      return ` AND (o.receipt_status = 'received'
        OR (o.receipt_status = 'cancelled' AND EXISTS (SELECT 1 FROM goods_receipts gr WHERE gr.purchase_order_id = o.id)))`;
    case 'variances':
      return ` AND o.receipt_status = 'partial_received'`;
    case 'active':
    default:
      return ` AND o.receipt_status IN ('waiting_receipt', 'partial_received') AND o.status NOT IN ('cancelled')`;
  }
}

function buildFilterSql(filters, params) {
  let sql = '';
  if (filters.product) {
    sql += ` AND EXISTS (
      SELECT 1 FROM purchase_order_lines pol
      INNER JOIN stock_products sp ON sp.id = pol.product_id
      WHERE pol.order_id = o.id
        AND (sp.product_code LIKE :product OR sp.display_name LIKE :product OR sp.material_name LIKE :product)
    )`;
    params.product = `%${filters.product}%`;
  }
  if (filters.project) {
    sql += ` AND (p.project_name LIKE :project OR p.project_code LIKE :project
      OR f.name LIKE :project OR f.code LIKE :project)`;
    params.project = `%${filters.project}%`;
  }
  if (filters.requestNo) {
    sql += ' AND r.request_no LIKE :requestNo';
    params.requestNo = `%${filters.requestNo}%`;
  }
  if (filters.orderNo) {
    sql += ' AND o.order_no LIKE :orderNo';
    params.orderNo = `%${filters.orderNo}%`;
  }
  if (filters.dateFrom) {
    sql += ' AND DATE(o.created_at) >= :dateFrom';
    params.dateFrom = filters.dateFrom;
  }
  if (filters.dateTo) {
    sql += ' AND DATE(o.created_at) <= :dateTo';
    params.dateTo = filters.dateTo;
  }
  if (filters.status) {
    const statusMap = {
      awaiting: 'waiting_receipt',
      partial: 'partial_received',
      completed: 'received',
      revision: 'partial_received'
    };
    const mapped = statusMap[filters.status] || filters.status;
    sql += ' AND o.receipt_status = :receiptStatus';
    params.receiptStatus = mapped;
  }
  return sql;
}

async function getReceiptsSummary() {
  const companyBranding = await getCompanyBranding();
  const rows = await query(
    `SELECT
      SUM(CASE WHEN o.receipt_status IN ('waiting_receipt','partial_received') AND o.status NOT IN ('cancelled') THEN 1 ELSE 0 END) AS active_orders,
      SUM(CASE WHEN o.receipt_status = 'received'
        OR (o.receipt_status = 'cancelled' AND EXISTS (SELECT 1 FROM goods_receipts gr WHERE gr.purchase_order_id = o.id))
        THEN 1 ELSE 0 END) AS completed_receipts,
      SUM(CASE WHEN o.receipt_status = 'partial_received' THEN 1 ELSE 0 END) AS pending_variances
     FROM purchase_orders o`
  );
  const c = rows[0] || {};
  return {
    integrationStatus: 'purchasing_linked',
    counts: {
      activeOrders: Number(c.active_orders || 0),
      pendingVariances: Number(c.pending_variances || 0),
      completedReceipts: Number(c.completed_receipts || 0),
      revisionRequests: 0
    },
    companyBranding
  };
}

function parseListQuery(query = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 20, 1), 50);
  const offset = Math.max(parseInt(query.offset, 10) || 0, 0);
  return {
    listType: String(query.listType || 'active').toLowerCase(),
    product: String(query.product || '').trim(),
    project: String(query.project || '').trim(),
    requestNo: String(query.requestNo || '').trim(),
    orderNo: String(query.orderNo || '').trim(),
    dateFrom: String(query.dateFrom || '').trim(),
    dateTo: String(query.dateTo || '').trim(),
    status: String(query.status || '').trim(),
    limit,
    offset
  };
}

async function listReceiptOrders(queryParams = {}) {
  const filters = parseListQuery(queryParams);
  const params = { limit: filters.limit, offset: filters.offset };
  const typeWhere = listTypeWhere(filters.listType);
  const filterWhere = buildFilterSql(filters, params);

  const totalRows = await query(
    `SELECT COUNT(*) AS total
     FROM purchase_orders o
     INNER JOIN purchase_requests r ON r.id = o.request_id
     ${RECEIPT_TARGET_JOIN}
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE 1=1 ${typeWhere} ${filterWhere}`,
    params
  );

  const rows = await query(
    `SELECT o.id, o.order_no, o.status, o.receipt_status, o.created_at,
            r.request_no, p.project_name, p.project_code,
            r.target_type, r.factory_id, f.code AS factory_code, f.name AS factory_name,
            u.full_name AS requester_name
     FROM purchase_orders o
     INNER JOIN purchase_requests r ON r.id = o.request_id
     ${RECEIPT_TARGET_JOIN}
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE 1=1 ${typeWhere} ${filterWhere}
     ORDER BY o.created_at DESC
     LIMIT :limit OFFSET :offset`,
    params
  );

  return {
    integrationStatus: 'purchasing_linked',
    filters,
    items: rows.map(mapReceiptOrder),
    total: Number(totalRows[0]?.total || 0),
    limit: filters.limit,
    offset: filters.offset
  };
}

async function getReceiptOrderDetail(orderId, userId) {
  const rows = await query(
    `SELECT o.*, r.request_no, r.notes AS request_notes, p.project_name, p.project_code,
            r.target_type, r.factory_id, f.code AS factory_code, f.name AS factory_name,
            u.full_name AS requester_name, COALESCE(fp.name, s.supplier_name) AS supplier_name
     FROM purchase_orders o
     INNER JOIN purchase_requests r ON r.id = o.request_id
     ${RECEIPT_TARGET_JOIN}
     LEFT JOIN users u ON u.id = r.requested_by
     LEFT JOIN purchase_suppliers s ON s.id = o.supplier_id
     LEFT JOIN finance_party_supplier_links psl ON psl.purchase_supplier_id = s.id
     LEFT JOIN finance_parties fp ON fp.id = psl.party_id
     WHERE o.id = :orderId`,
    { orderId }
  );
  if (!rows.length) return null;

  const lineRows = await query(
    `SELECT pol.*, sp.product_code, sp.display_name, sp.material_name, w.name AS warehouse_name,
            sc.category_name AS subcategory_name
     FROM purchase_order_lines pol
     LEFT JOIN stock_products sp ON sp.id = pol.product_id
     LEFT JOIN stock_warehouses w ON w.id = pol.warehouse_id
     LEFT JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     LEFT JOIN stock_categories sc ON sc.id = prl.subcategory_id
     WHERE pol.order_id = :orderId AND pol.line_status = 'active'
     ORDER BY pol.line_no`,
    { orderId }
  );

  const canViewCost = userId ? await userCanViewPurchasingCost(userId) : false;
  const order = mapReceiptOrder(rows[0]);
  order.canViewCost = canViewCost;
  order.canAccept = ['finance_notified', 'completed', 'in_processing'].includes(rows[0].status)
    && rows[0].receipt_status !== 'received';
  const { receiptActionsForOrder } = require('./stockReceiptCancelService');
  const actions = await receiptActionsForOrder(orderId);
  order.receipts = actions.receipts;
  const closable = ['in_processing', 'finance_notified', 'completed'].includes(rows[0].status);
  order.lines = lineRows.map((line) => {
    const ordered = Number(line.quantity);
    const received = Number(line.received_qty || 0);
    const variance = received - ordered;
    let status = 'awaiting';
    if (received >= ordered - 0.000001 && ordered > 0) status = 'completed';
    else if (received > 0) status = 'partial';
    return {
      id: line.id,
      lineType: line.line_type || 'stock',
      itemDescription: line.item_description || null,
      productCode: line.product_code,
      productName: line.display_name || line.material_name || line.item_description,
      warehouseName: line.warehouse_name || '—',
      subcategoryName: line.subcategory_name || '—',
      orderedQty: ordered,
      receivedQty: received,
      acceptQty: Math.max(0, ordered - received),
      varianceQty: variance,
      note: '—',
      status,
      unitCode: line.unit_code,
      canCloseRemainder: closable && ordered - received > 0.000001 && !actions.blockedLines.has(Number(line.id)),
      financeLinked: actions.blockedLines.has(Number(line.id))
    };
  });
  const closedRows = await query(
    `SELECT pol.id, pol.quantity, pol.unit_code, pol.cancel_reason,
            COALESCE(sp.display_name, sp.material_name, pol.item_description) AS product_name
     FROM purchase_order_lines pol
     LEFT JOIN stock_products sp ON sp.id = pol.product_id
     WHERE pol.order_id = :orderId AND pol.line_status = 'cancelled_with_reason'
     ORDER BY pol.line_no`,
    { orderId }
  );
  order.closedLines = closedRows.map((line) => ({
    id: Number(line.id),
    productName: line.product_name,
    quantity: Number(line.quantity),
    unitCode: line.unit_code,
    reason: line.cancel_reason || null
  }));
  order.companyBranding = await getCompanyBranding();
  return order;
}

module.exports = {
  getReceiptsSummary,
  listReceiptOrders,
  getReceiptOrderDetail
};
