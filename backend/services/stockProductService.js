'use strict';

const { query, withTransaction } = require('../config/db');
const { getDocumentPrefixes } = require('./documentPrefixesService');
const {
  StockError,
  nextSequence,
  isDuplicateError,
  getUserWarehouseScopeIds,
  warehouseScopeSql
} = require('./stockCommon');
const {
  toUpperProductName,
  buildProductIdentityKey,
  buildDisplayName,
  computeM2M3,
  formatMeasureLabel,
  parseOptionalDecimal,
  parseOptionalPositiveDecimal
} = require('./stockProductHelpers');
const { logProductAudit } = require('./stockProductAuditService');

const SELECT = `
  SELECT p.*,
    b.brand_name,
    w.name AS warehouse_name,
    w.warehouse_code,
    sc.category_name AS subcategory_name,
    psb.quantity AS stock_on_hand
  FROM stock_products p
  LEFT JOIN stock_brands b ON b.id = p.brand_id AND b.deleted_at IS NULL
  LEFT JOIN stock_warehouses w ON w.id = p.warehouse_id AND w.deleted_at IS NULL
  LEFT JOIN stock_categories sc ON sc.id = p.subcategory_id AND sc.deleted_at IS NULL
  LEFT JOIN product_stock_balances psb
    ON psb.product_id = p.id
   AND psb.warehouse_id = p.warehouse_id
   AND psb.unit_code = p.unit_code
  WHERE p.deleted_at IS NULL
`;

function mapProduct(row) {
  if (!row) return null;
  return {
    id: row.id,
    productCode: row.product_code,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name || null,
    warehouseCode: row.warehouse_code || null,
    subcategoryId: row.subcategory_id,
    subcategoryName: row.subcategory_name || null,
    materialName: row.material_name,
    displayName: row.display_name,
    brandId: row.brand_id,
    brandName: row.brand_name || null,
    unitCode: row.unit_code,
    widthMm: row.width_mm != null ? Number(row.width_mm) : null,
    depthMm: row.depth_mm != null ? Number(row.depth_mm) : null,
    heightMm: row.height_mm != null ? Number(row.height_mm) : null,
    thicknessMm: row.thickness_mm != null ? Number(row.thickness_mm) : null,
    measureLabel: formatMeasureLabel(row.width_mm, row.depth_mm, row.height_mm, row.thickness_mm),
    m2PerPiece: row.m2_per_piece != null ? Number(row.m2_per_piece) : null,
    m3PerPiece: row.m3_per_piece != null ? Number(row.m3_per_piece) : null,
    criticalStockQty: row.critical_stock_qty != null ? Number(row.critical_stock_qty) : null,
    stockOnHand: row.stock_on_hand != null ? Number(row.stock_on_hand) : 0,
    description: row.description || null,
    isActive: Boolean(row.is_active),
    hasActivity: Boolean(row.has_activity),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function getStockProductPrefix() {
  const prefixes = await getDocumentPrefixes();
  return prefixes.stockPrefix || 'STK';
}

async function assertWarehouseAccess(userId, warehouseId) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  if (scopeIds && scopeIds.length && !scopeIds.includes(Number(warehouseId))) {
    throw new StockError('FORBIDDEN', 'Bu depo için yetkiniz yok', 403);
  }
  const rows = await query(
    `SELECT id, name, warehouse_code FROM stock_warehouses
     WHERE id = :id AND deleted_at IS NULL AND is_active = 1 LIMIT 1`,
    { id: warehouseId }
  );
  if (!rows.length) throw new StockError('VALIDATION', 'Geçersiz depo', 400);
  return rows[0];
}

async function assertSubcategoryForWarehouse(warehouseId, subcategoryId) {
  if (subcategoryId == null || subcategoryId === '') return null;
  const rows = await query(
    `SELECT id, category_name FROM stock_categories
     WHERE id = :id AND warehouse_id = :warehouseId AND deleted_at IS NULL AND is_active = 1 LIMIT 1`,
    { id: subcategoryId, warehouseId }
  );
  if (!rows.length) throw new StockError('VALIDATION', 'Alt kategori seçilen depoya ait değil', 400);
  return rows[0];
}

async function assertBrandId(brandId) {
  if (brandId == null || brandId === '') return null;
  const rows = await query(
    `SELECT id, brand_name FROM stock_brands WHERE id = :id AND deleted_at IS NULL AND is_active = 1 LIMIT 1`,
    { id: brandId }
  );
  if (!rows.length) throw new StockError('VALIDATION', 'Geçersiz marka', 400);
  return rows[0];
}

async function assertUnitCode(unitCode) {
  const code = String(unitCode ?? '').trim().toUpperCase();
  const rows = await query(
    `SELECT unit_code FROM stock_units WHERE unit_code = :code AND is_active = 1 LIMIT 1`,
    { code }
  );
  if (!rows.length) throw new StockError('VALIDATION', 'Geçersiz birim kodu', 400);
  return code;
}

const DUPLICATE_PRODUCT_MESSAGE = 'Aynı ürün adı, marka ve ölçü zaten kayıtlı';

function isProductIdentityDuplicate(err) {
  const msg = String(err?.sqlMessage || err?.message || '');
  return msg.includes('uq_stock_products_identity') || msg.includes('identity_key');
}

async function assertUniqueProductIdentity(identity, excludeId = null) {
  let sql = `SELECT id FROM stock_products
    WHERE deleted_at IS NULL
      AND material_name = :materialName
      AND brand_id <=> :brandId
      AND width_mm <=> :widthMm
      AND depth_mm <=> :depthMm
      AND thickness_mm <=> :thicknessMm`;
  const params = {
    materialName: identity.materialName,
    brandId: identity.brandId ?? null,
    widthMm: identity.widthMm ?? null,
    depthMm: identity.depthMm ?? null,
    thicknessMm: identity.thicknessMm ?? null
  };
  if (excludeId) {
    sql += ' AND id <> :excludeId';
    params.excludeId = excludeId;
  }
  sql += ' LIMIT 1';
  const rows = await query(sql, params);
  if (rows.length) {
    throw new StockError('DUPLICATE_NAME', DUPLICATE_PRODUCT_MESSAGE, 409);
  }
}

async function productHasActivity(productId) {
  const [movementRows, balanceRows, requestRows] = await Promise.all([
    query(`SELECT id FROM stock_movements WHERE product_id = :productId LIMIT 1`, { productId }),
    query(
      `SELECT id FROM product_stock_balances WHERE product_id = :productId AND quantity > 0 LIMIT 1`,
      { productId }
    ),
    query(
      `SELECT id FROM manual_stock_requests
       WHERE product_id = :productId AND status IN ('pending', 'approved', 'posted') LIMIT 1`,
      { productId }
    )
  ]);
  return Boolean(movementRows.length || balanceRows.length || requestRows.length);
}

async function listProducts(userId, filters = {}) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  const scope = warehouseScopeSql('p', scopeIds);
  let sql = `${SELECT.replace('WHERE p.deleted_at IS NULL', `WHERE p.deleted_at IS NULL${scope.sql}`)}`;
  const params = { ...scope.params };

  const active = filters.active ?? filters.activeOnly;
  if (active === true || active === 'active' || active === '1') sql += ' AND p.is_active = 1';
  else if (active === false || active === 'inactive' || active === '0') sql += ' AND p.is_active = 0';

  if (filters.search) {
    sql += ` AND (
      p.product_code LIKE :search OR p.material_name LIKE :search OR p.display_name LIKE :search
    )`;
    params.search = `%${String(filters.search).trim()}%`;
  }
  if (filters.warehouseId) {
    sql += ' AND p.warehouse_id = :warehouseId';
    params.warehouseId = filters.warehouseId;
  }
  if (filters.subcategoryId) {
    sql += ' AND p.subcategory_id = :subcategoryId';
    params.subcategoryId = filters.subcategoryId;
  }
  if (filters.brandId) {
    sql += ' AND p.brand_id = :brandId';
    params.brandId = filters.brandId;
  }
  if (filters.unitCode) {
    sql += ' AND p.unit_code = :unitCode';
    params.unitCode = String(filters.unitCode).trim().toUpperCase();
  }

  sql += ' ORDER BY p.updated_at DESC, p.id DESC';
  const rows = await query(sql, params);
  const products = rows.map(mapProduct);

  if (products.length) {
    const ids = products.map((p) => p.id);
    const placeholders = ids.map((_, i) => `:pid${i}`).join(', ');
    const actParams = {};
    ids.forEach((id, i) => { actParams[`pid${i}`] = id; });
    const activityRows = await query(
      `SELECT DISTINCT product_id FROM (
        SELECT product_id FROM stock_movements WHERE product_id IN (${placeholders})
        UNION
        SELECT product_id FROM product_stock_balances WHERE product_id IN (${placeholders}) AND quantity > 0
        UNION
        SELECT product_id FROM manual_stock_requests
          WHERE product_id IN (${placeholders}) AND status IN ('pending', 'approved', 'posted')
      ) x`,
      actParams
    );
    const activeSet = new Set(activityRows.map((r) => r.product_id));
    products.forEach((p) => { p.hasActivity = activeSet.has(p.id); });
  }

  return products;
}

async function getProductById(id, userId = null) {
  const rows = await query(`${SELECT} AND p.id = :id LIMIT 1`, { id });
  const product = mapProduct(rows[0]);
  if (!product) return null;
  if (userId) await assertWarehouseAccess(userId, product.warehouseId);
  product.hasActivity = await productHasActivity(id);
  return product;
}

function normalizeProductBody(body, existing = null) {
  const materialName = toUpperProductName(
    body?.materialName ?? body?.material_name ?? body?.name ?? existing?.materialName
  );
  if (!materialName) throw new StockError('VALIDATION', 'Ürün adı zorunludur', 400);

  const widthMm = body?.widthMm !== undefined || body?.width_mm !== undefined
    ? parseOptionalPositiveDecimal(body?.widthMm ?? body?.width_mm)
    : existing?.widthMm ?? null;
  const depthMm = body?.depthMm !== undefined || body?.depth_mm !== undefined
    ? parseOptionalPositiveDecimal(body?.depthMm ?? body?.depth_mm)
    : existing?.depthMm ?? null;
  const thicknessMm = body?.thicknessMm !== undefined || body?.thickness_mm !== undefined
    ? parseOptionalPositiveDecimal(body?.thicknessMm ?? body?.thickness_mm)
    : existing?.thicknessMm ?? null;

  const criticalRaw = body?.criticalStockQty ?? body?.critical_stock_qty;
  const criticalStockQty = criticalRaw !== undefined
    ? parseOptionalDecimal(criticalRaw)
    : existing?.criticalStockQty ?? null;

  return {
    materialName,
    widthMm,
    depthMm,
    heightMm: null,
    thicknessMm,
    criticalStockQty,
    description: body?.description !== undefined
      ? (String(body.description || '').trim() || null)
      : existing?.description ?? null
  };
}

async function createProduct(userId, body, options = {}) {
  if (body?.productCode != null || body?.product_code != null) {
    throw new StockError('VALIDATION', 'Ürün kodu manuel girilemez', 400);
  }

  const warehouseId = body?.warehouseId ?? body?.warehouse_id;
  if (!warehouseId) throw new StockError('VALIDATION', 'Depo seçimi zorunludur', 400);

  const warehouse = await assertWarehouseAccess(userId, warehouseId);
  const subcategoryId = body?.subcategoryId ?? body?.subcategory_id ?? null;
  await assertSubcategoryForWarehouse(warehouseId, subcategoryId);

  const normalized = normalizeProductBody(body);
  const unitCode = await assertUnitCode(body?.unitCode ?? body?.unit_code);
  const brand = await assertBrandId(body?.brandId ?? body?.brand_id ?? null);
  await assertUniqueProductIdentity({
    materialName: normalized.materialName,
    brandId: brand?.id ?? null,
    widthMm: normalized.widthMm,
    depthMm: normalized.depthMm,
    thicknessMm: normalized.thicknessMm
  });
  const { m2PerPiece, m3PerPiece } = computeM2M3(normalized.widthMm, normalized.depthMm, normalized.thicknessMm);
  const displayName = buildDisplayName({
    brandName: brand?.brand_name,
    materialName: normalized.materialName,
    widthMm: normalized.widthMm,
    depthMm: normalized.depthMm,
    heightMm: normalized.heightMm,
    thicknessMm: normalized.thicknessMm
  });

  const identityKey = buildProductIdentityKey({
    materialName: normalized.materialName,
    brandId: brand?.id ?? null,
    widthMm: normalized.widthMm,
    depthMm: normalized.depthMm,
    thicknessMm: normalized.thicknessMm
  });
  const prefix = await getStockProductPrefix();
  const insertId = await withTransaction(async (conn) => {
    let lastErr;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const productCode = await nextSequence(conn, 'stock_products', 'product_code', prefix, 4);
        const [result] = await conn.query(
          `INSERT INTO stock_products (
            product_code, warehouse_id, material_name, display_name,
            brand_id, subcategory_id, unit_code,
            width_mm, depth_mm, height_mm, thickness_mm,
            m2_per_piece, m3_per_piece, critical_stock_qty, description,
            identity_key, is_active, created_by, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [
            productCode,
            warehouseId,
            normalized.materialName,
            displayName,
            brand?.id ?? null,
            subcategoryId || null,
            unitCode,
            normalized.widthMm,
            normalized.depthMm,
            normalized.heightMm,
            normalized.thicknessMm,
            m2PerPiece,
            m3PerPiece,
            normalized.criticalStockQty,
            normalized.description,
            identityKey,
            userId,
            userId
          ]
        );
        const refPrice = body?.referenceUnitPrice ?? body?.reference_unit_price ?? null;
        if (refPrice != null) {
          await conn.query(
            `UPDATE stock_products SET reference_unit_price = ? WHERE id = ?`,
            [refPrice, result.insertId]
          );
        }
        return { insertId: result.insertId, productCode };
      } catch (err) {
        lastErr = err;
        if (!isDuplicateError(err)) throw err;
        if (isProductIdentityDuplicate(err)) {
          throw new StockError('DUPLICATE_NAME', DUPLICATE_PRODUCT_MESSAGE, 409);
        }
      }
    }
    throw lastErr;
  }).catch((err) => {
    if (err instanceof StockError) throw err;
    if (isDuplicateError(err)) {
      if (isProductIdentityDuplicate(err)) {
        throw new StockError('DUPLICATE_NAME', DUPLICATE_PRODUCT_MESSAGE, 409);
      }
      throw new StockError('DUPLICATE_CODE', 'Ürün kodu çakışması', 409);
    }
    throw err;
  });

  const product = await getProductById(insertId.insertId, userId);
  if (!options.skipAudit) {
    await logProductAudit({
      productId: product.id,
      productCode: product.productCode,
      materialName: product.materialName,
      displayName: product.displayName,
      warehouseId: product.warehouseId,
      warehouseName: warehouse.name,
      brandId: product.brandId,
      brandName: product.brandName,
      action: 'create',
      actorUserId: userId
    });
  }
  return product;
}

async function updateProduct(userId, id, body) {
  const existing = await getProductById(id, userId);
  if (!existing) throw new StockError('NOT_FOUND', 'Ürün bulunamadı', 404);

  const hasActivity = existing.hasActivity;
  let warehouseId = body?.warehouseId ?? body?.warehouse_id ?? existing.warehouseId;
  let subcategoryId = body?.subcategoryId !== undefined || body?.subcategory_id !== undefined
    ? (body?.subcategoryId ?? body?.subcategory_id ?? null)
    : existing.subcategoryId;
  let unitCode = existing.unitCode;

  if (hasActivity) {
    if (body?.warehouseId != null && Number(body.warehouseId) !== Number(existing.warehouseId)) {
      throw new StockError('LOCKED', 'İşlem görmüş üründe depo değiştirilemez', 409);
    }
    if (body?.unitCode != null || body?.unit_code != null) {
      const nextUnit = String(body?.unitCode ?? body?.unit_code).trim().toUpperCase();
      if (nextUnit !== existing.unitCode) {
        throw new StockError('LOCKED', 'İşlem görmüş üründe birim değiştirilemez', 409);
      }
    }
    warehouseId = existing.warehouseId;
    unitCode = existing.unitCode;
  } else {
    const warehouse = await assertWarehouseAccess(userId, warehouseId);
    await assertSubcategoryForWarehouse(warehouseId, subcategoryId);
    unitCode = body?.unitCode !== undefined || body?.unit_code !== undefined
      ? await assertUnitCode(body?.unitCode ?? body?.unit_code)
      : existing.unitCode;
    void warehouse;
  }

  const normalized = normalizeProductBody(body, existing);
  const brandId = body?.brandId !== undefined || body?.brand_id !== undefined
    ? (body?.brandId ?? body?.brand_id ?? null)
    : existing.brandId;
  const brand = await assertBrandId(brandId);
  await assertUniqueProductIdentity({
    materialName: normalized.materialName,
    brandId: brand?.id ?? null,
    widthMm: normalized.widthMm,
    depthMm: normalized.depthMm,
    thicknessMm: normalized.thicknessMm
  }, id);

  const { m2PerPiece, m3PerPiece } = computeM2M3(
    normalized.widthMm,
    normalized.depthMm,
    normalized.thicknessMm
  );
  const displayName = buildDisplayName({
    brandName: brand?.brand_name,
    materialName: normalized.materialName,
    widthMm: normalized.widthMm,
    depthMm: normalized.depthMm,
    heightMm: normalized.heightMm,
    thicknessMm: normalized.thicknessMm
  });
  const identityKey = buildProductIdentityKey({
    materialName: normalized.materialName,
    brandId: brand?.id ?? null,
    widthMm: normalized.widthMm,
    depthMm: normalized.depthMm,
    thicknessMm: normalized.thicknessMm
  });

  try {
    await query(
      `UPDATE stock_products SET
        warehouse_id = :warehouseId,
        material_name = :materialName,
        display_name = :displayName,
        brand_id = :brandId,
        subcategory_id = :subcategoryId,
        unit_code = :unitCode,
        width_mm = :widthMm,
        depth_mm = :depthMm,
        height_mm = :heightMm,
        thickness_mm = :thicknessMm,
        m2_per_piece = :m2PerPiece,
        m3_per_piece = :m3PerPiece,
        critical_stock_qty = :criticalStockQty,
        description = :description,
        identity_key = :identityKey,
        updated_by = :userId
       WHERE id = :id AND deleted_at IS NULL`,
      {
        id,
        warehouseId,
        materialName: normalized.materialName,
        displayName,
        brandId: brand?.id ?? null,
        subcategoryId: subcategoryId || null,
        unitCode,
        widthMm: normalized.widthMm,
        depthMm: normalized.depthMm,
        heightMm: normalized.heightMm,
        thicknessMm: normalized.thicknessMm,
        m2PerPiece,
        m3PerPiece,
        criticalStockQty: normalized.criticalStockQty,
        description: normalized.description,
        identityKey,
        userId
      }
    );
  } catch (err) {
    if (isDuplicateError(err) && isProductIdentityDuplicate(err)) {
      throw new StockError('DUPLICATE_NAME', DUPLICATE_PRODUCT_MESSAGE, 409);
    }
    throw err;
  }

  const product = await getProductById(id, userId);
  const warehouseRow = await query(`SELECT name FROM stock_warehouses WHERE id = :id LIMIT 1`, { id: warehouseId });
  await logProductAudit({
    productId: product.id,
    productCode: product.productCode,
    materialName: product.materialName,
    displayName: product.displayName,
    warehouseId: product.warehouseId,
    warehouseName: warehouseRow[0]?.name || null,
    brandId: product.brandId,
    brandName: product.brandName,
    action: 'update',
    actorUserId: userId
  });
  return product;
}

async function disableProduct(userId, id) {
  const existing = await getProductById(id, userId);
  if (!existing) throw new StockError('NOT_FOUND', 'Ürün bulunamadı', 404);
  if (!existing.isActive) return existing;

  await query(
    `UPDATE stock_products SET is_active = 0, updated_by = :userId WHERE id = :id AND deleted_at IS NULL`,
    { userId, id }
  );

  const product = await getProductById(id, userId);
  await logProductAudit({
    productId: product.id,
    productCode: product.productCode,
    materialName: product.materialName,
    displayName: product.displayName,
    warehouseId: product.warehouseId,
    warehouseName: product.warehouseName,
    brandId: product.brandId,
    brandName: product.brandName,
    action: 'disable',
    actorUserId: userId
  });
  return product;
}

async function deleteProduct(userId, id) {
  const existing = await getProductById(id, userId);
  if (!existing) throw new StockError('NOT_FOUND', 'Ürün bulunamadı', 404);

  const hasActivity = await productHasActivity(id);
  if (hasActivity) {
    throw new StockError(
      'HAS_ACTIVITY',
      'Stok veya satınalma işlemi görmüş ürün silinemez',
      409
    );
  }

  const freedName = `${existing.materialName}-SIL-${id}`;
  const freedKey = buildProductIdentityKey({
    materialName: freedName,
    brandId: existing.brandId,
    widthMm: existing.widthMm,
    depthMm: existing.depthMm,
    thicknessMm: existing.thicknessMm
  });
  await query(
    `UPDATE stock_products SET
      deleted_at = UTC_TIMESTAMP(),
      is_active = 0,
      material_name = :freedName,
      identity_key = :freedKey,
      updated_by = :userId
     WHERE id = :id AND deleted_at IS NULL`,
    { userId, id, freedName, freedKey }
  );

  await logProductAudit({
    productId: id,
    productCode: existing.productCode,
    materialName: existing.materialName,
    displayName: existing.displayName,
    warehouseId: existing.warehouseId,
    warehouseName: existing.warehouseName,
    brandId: existing.brandId,
    brandName: existing.brandName,
    action: 'delete',
    actorUserId: userId
  });

  return { id: Number(id), deleted: true };
}

module.exports = {
  listProducts,
  getProductById,
  createProduct,
  updateProduct,
  disableProduct,
  deleteProduct,
  getStockProductPrefix,
  assertWarehouseAccess,
  assertSubcategoryForWarehouse,
  assertBrandId,
  assertUnitCode,
  assertUniqueProductIdentity,
  productHasActivity,
  normalizeProductBody,
  buildDisplayName,
  computeM2M3
};
