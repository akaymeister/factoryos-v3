'use strict';

const { query } = require('../config/db');

function mapAuditRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    productId: row.product_id,
    productCode: row.product_code,
    materialName: row.material_name,
    displayName: row.display_name,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    brandId: row.brand_id,
    brandName: row.brand_name,
    action: row.action,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name,
    metadata: row.metadata_json
      ? (typeof row.metadata_json === 'string' ? JSON.parse(row.metadata_json) : row.metadata_json)
      : null,
    createdAt: row.created_at
  };
}

async function getActorName(userId) {
  if (!userId) return null;
  const rows = await query(
    `SELECT COALESCE(NULLIF(TRIM(full_name), ''), username) AS actor_name
     FROM users WHERE id = :userId LIMIT 1`,
    { userId }
  );
  return rows[0]?.actor_name || null;
}

async function logProductAudit({
  productId,
  productCode,
  materialName,
  displayName,
  warehouseId,
  warehouseName,
  brandId,
  brandName,
  action,
  actorUserId,
  metadata = null
}) {
  const actorName = await getActorName(actorUserId);
  await query(
    `INSERT INTO stock_product_audit (
      product_id, product_code, material_name, display_name,
      warehouse_id, warehouse_name, brand_id, brand_name,
      action, actor_user_id, actor_name, metadata_json
    ) VALUES (
      :productId, :productCode, :materialName, :displayName,
      :warehouseId, :warehouseName, :brandId, :brandName,
      :action, :actorUserId, :actorName, :metadataJson
    )`,
    {
      productId: productId ?? null,
      productCode,
      materialName,
      displayName: displayName ?? null,
      warehouseId: warehouseId ?? null,
      warehouseName: warehouseName ?? null,
      brandId: brandId ?? null,
      brandName: brandName ?? null,
      action,
      actorUserId: actorUserId ?? null,
      actorName,
      metadataJson: metadata ? JSON.stringify(metadata) : null
    }
  );
}

async function listRecentProductActions({
  search = null,
  limit = 10,
  offset = 0
} = {}) {
  let sql = `
    SELECT * FROM stock_product_audit
    WHERE 1=1
  `;
  const params = { limit: Math.min(Math.max(Number(limit) || 10, 1), 50), offset: Math.max(Number(offset) || 0, 0) };
  if (search) {
    sql += ` AND (
      product_code LIKE :search OR material_name LIKE :search OR display_name LIKE :search
      OR warehouse_name LIKE :search OR brand_name LIKE :search OR actor_name LIKE :search
    )`;
    params.search = `%${String(search).trim()}%`;
  }
  sql += ' ORDER BY created_at DESC, id DESC LIMIT :limit OFFSET :offset';
  const rows = await query(sql, params);

  let countSql = `SELECT COUNT(*) AS total FROM stock_product_audit WHERE 1=1`;
  const countParams = {};
  if (search) {
    countSql += ` AND (
      product_code LIKE :search OR material_name LIKE :search OR display_name LIKE :search
      OR warehouse_name LIKE :search OR brand_name LIKE :search OR actor_name LIKE :search
    )`;
    countParams.search = params.search;
  }
  const countRows = await query(countSql, countParams);

  return {
    items: rows.map(mapAuditRow),
    total: Number(countRows[0]?.total || 0),
    limit: params.limit,
    offset: params.offset
  };
}

module.exports = {
  logProductAudit,
  listRecentProductActions
};
