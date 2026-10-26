'use strict';

const { query } = require('../config/db');
const { gateUser } = require('../middleware/permissionGate');
const { getModuleActive } = require('./adminRegistryService');
const { getFactoryIdentity } = require('./factoryService');
const { PurchasingError, parsePositiveQty, redactPurchasingCostFields } = require('./purchasingCommon');

const TARGET_TYPES = ['project', 'factory'];
const LINE_TYPES = ['stock', 'service', 'fixed_asset'];
const FACTORY_REQUEST_PERMISSION = 'purchasing.requests.factory';

/**
 * Satınalma hedefi: müşteri projesi veya fabrika kimliği (FAB-01).
 * Fabrika projects tablosuna yazılmaz; talep factory_id ile fabrikaya bağlanır.
 * Hizmet ve duran varlık satırları yalnız fabrika hedefinde açılır, stok hareketi ve gider kaydı oluşturmaz.
 */
async function getActiveFactoryTarget() {
  const mod = await getModuleActive('factory');
  if (!mod || !mod.is_active) return null;
  const factory = await getFactoryIdentity();
  if (!factory || !factory.isActive) return null;
  return factory;
}

async function userCanRequestForFactory(userId) {
  return gateUser(userId, [FACTORY_REQUEST_PERMISSION], 'all');
}

async function listPurchasingTargets(userId) {
  const canFactory = await userCanRequestForFactory(userId);
  const factory = canFactory ? await getActiveFactoryTarget() : null;
  return {
    targetTypes: factory ? TARGET_TYPES : ['project'],
    lineTypes: LINE_TYPES,
    factory: factory ? { id: factory.id, code: factory.code, name: factory.name } : null
  };
}

async function resolveRequestTarget(userId, body = {}, existing = null) {
  const targetType = String(body.targetType || existing?.targetType || 'project').trim().toLowerCase();
  if (!TARGET_TYPES.includes(targetType)) {
    throw new PurchasingError('VALIDATION', 'Geçersiz satınalma hedefi', 400);
  }
  if (targetType === 'factory') {
    if (!(await userCanRequestForFactory(userId))) {
      throw new PurchasingError('FORBIDDEN', 'Fabrika adına satınalma talebi yetkiniz yok', 403);
    }
    const factory = await getActiveFactoryTarget();
    if (!factory) {
      throw new PurchasingError('FACTORY_UNAVAILABLE', 'Fabrika kimliği aktif değil', 409);
    }
    if (body.factoryId != null && body.factoryId !== '' && Number(body.factoryId) !== Number(factory.id)) {
      throw new PurchasingError('VALIDATION', 'Geçersiz fabrika', 400);
    }
    return { targetType, projectId: null, factoryId: Number(factory.id) };
  }
  const fallbackProject = existing?.targetType === 'project' ? existing.projectId : null;
  const projectId = Number(body.projectId || fallbackProject);
  if (!projectId) throw new PurchasingError('VALIDATION', 'Proje zorunludur', 400);
  return { targetType, projectId, factoryId: null };
}

function normalizeLineType(value) {
  const lineType = String(value || 'stock').trim().toLowerCase();
  if (!LINE_TYPES.includes(lineType)) {
    throw new PurchasingError('VALIDATION', 'Geçersiz satınalma türü', 400);
  }
  return lineType;
}

function normalizeTargetLines(body = {}, target) {
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length) throw new PurchasingError('VALIDATION', 'En az bir satır gerekli', 400);
  return lines.map((line, idx) => {
    const lineType = normalizeLineType(line.lineType || line.line_type);
    if (lineType !== 'stock' && target.targetType !== 'factory') {
      throw new PurchasingError('VALIDATION', 'Hizmet ve duran varlık satırları yalnız fabrika talebinde kullanılır', 400);
    }
    const base = {
      lineNo: idx + 1,
      lineType,
      projectId: target.targetType === 'project' ? Number(line.projectId || target.projectId) : null,
      factoryId: target.targetType === 'factory' ? target.factoryId : null,
      unitCode: String(line.unitCode || '').trim(),
      requestedQty: parsePositiveQty(line.requestedQty || line.quantity, 'miktar'),
      lineNote: String(line.lineNote || line.line_note || '').trim() || null,
      lineImagePath: line.lineImagePath || line.line_image_path || null,
      linePdfPath: line.linePdfPath || line.line_pdf_path || null
    };
    if (lineType === 'stock') {
      const warehouseId = Number(line.warehouseId);
      const productId = Number(line.productId);
      if (!warehouseId || !productId) {
        throw new PurchasingError('VALIDATION', 'Stok malzemesi satırında depo ve ürün zorunludur', 400);
      }
      return {
        ...base,
        warehouseId,
        productId,
        subcategoryId: line.subcategoryId ? Number(line.subcategoryId) : null,
        itemDescription: null
      };
    }
    const itemDescription = String(line.itemDescription || line.item_description || '').trim();
    if (itemDescription.length < 2 || itemDescription.length > 255) {
      throw new PurchasingError('VALIDATION', 'Hizmet ve duran varlık satırında açıklama 2–255 karakter olmalı', 400);
    }
    if (!base.unitCode) throw new PurchasingError('VALIDATION', 'Birim zorunludur', 400);
    return { ...base, warehouseId: null, productId: null, subcategoryId: null, itemDescription };
  });
}

function targetFields(row) {
  const targetType = row.target_type || 'project';
  const isFactory = targetType === 'factory';
  return {
    targetType,
    factoryId: row.factory_id != null ? Number(row.factory_id) : null,
    factoryCode: row.factory_code || null,
    factoryName: row.factory_name || null,
    targetCode: isFactory ? (row.factory_code || null) : (row.project_code || null),
    targetName: isFactory ? (row.factory_name || null) : (row.project_name || null)
  };
}

function targetFilterSql(value, alias = 'r') {
  const targetType = String(value || '').trim().toLowerCase();
  if (!TARGET_TYPES.includes(targetType)) return '';
  return ` AND ${alias}.target_type = '${targetType}'`;
}

/** Fabrika dosyası satınalma bölümü için veri temeli: FAB-01 adına açılan talepler ve siparişler. */
async function listFactoryPurchasing(factoryId, { canViewCost = false, limit = 50 } = {}) {
  const max = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const rows = await query(
    `SELECT r.id AS request_id, r.request_no, r.status AS request_status, r.title, r.created_at,
            o.id AS order_id, o.order_no, o.status AS order_status, o.receipt_status,
            SUM(CASE WHEN pol.line_status = 'active' THEN 1 ELSE 0 END) AS line_count,
            SUM(CASE WHEN pol.line_status = 'active' AND pol.line_type = 'stock' THEN 1 ELSE 0 END) AS stock_lines,
            SUM(CASE WHEN pol.line_status = 'active' AND pol.line_type = 'service' THEN 1 ELSE 0 END) AS service_lines,
            SUM(CASE WHEN pol.line_status = 'active' AND pol.line_type = 'fixed_asset' THEN 1 ELSE 0 END) AS fixed_asset_lines,
            SUM(CASE WHEN pol.id IS NOT NULL AND pol.line_status <> 'active' THEN 1 ELSE 0 END) AS cancelled_lines,
            SUM(CASE WHEN pol.line_status = 'active' THEN pol.line_total_local ELSE 0 END) AS total_local,
            SUM(CASE WHEN pol.line_status = 'active' AND pol.line_total_local IS NULL THEN 1 ELSE 0 END) AS unpriced_lines
     FROM purchase_requests r
     LEFT JOIN purchase_orders o ON o.request_id = r.id
     LEFT JOIN purchase_order_lines pol ON pol.order_id = o.id
     WHERE r.target_type = 'factory' AND r.factory_id = :factoryId
     GROUP BY r.id, r.request_no, r.status, r.title, r.created_at, o.id, o.order_no, o.status, o.receipt_status
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT ${max}`,
    { factoryId }
  );
  const items = rows.map((row) => redactPurchasingCostFields({
    requestId: Number(row.request_id),
    requestNo: row.request_no,
    requestStatus: row.request_status,
    title: row.title || null,
    createdAt: row.created_at,
    orderId: row.order_id != null ? Number(row.order_id) : null,
    orderNo: row.order_no || null,
    orderStatus: row.order_status || null,
    receiptStatus: row.receipt_status || null,
    lineCount: Number(row.line_count || 0),
    stockLines: Number(row.stock_lines || 0),
    serviceLines: Number(row.service_lines || 0),
    fixedAssetLines: Number(row.fixed_asset_lines || 0),
    cancelledLines: Number(row.cancelled_lines || 0),
    lineTotalLocal: row.order_id != null && Number(row.unpriced_lines || 0) === 0 && row.total_local != null
      ? String(row.total_local)
      : null
  }, canViewCost));
  return { items, limit: max };
}

module.exports = {
  TARGET_TYPES,
  LINE_TYPES,
  FACTORY_REQUEST_PERMISSION,
  getActiveFactoryTarget,
  userCanRequestForFactory,
  listPurchasingTargets,
  resolveRequestTarget,
  normalizeTargetLines,
  targetFields,
  targetFilterSql,
  listFactoryPurchasing
};
