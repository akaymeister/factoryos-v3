'use strict';

const { query } = require('../config/db');
const { getCompanySettings } = require('./companySettingsService');
const { resolveMoneySettings } = require('./moneyService');
const {
  getUserWarehouseScopeIds,
  warehouseScopeSql,
  redactCostFields
} = require('./stockCommon');

const MAX_PAGE = 50;
const MAX_PRINT = 5000;
const MAX_SUGGEST = 15;

const COST_LAYER_AVG_SQL = `
  SELECT product_id, warehouse_id, unit_code,
    SUM(quantity_remaining * unit_cost_local) AS value_local,
    SUM(quantity_remaining * unit_cost_base) AS value_base,
    SUM(quantity_remaining * unit_cost_local)
      / NULLIF(SUM(CASE WHEN unit_cost_local IS NOT NULL THEN quantity_remaining ELSE 0 END), 0) AS avg_unit_local,
    SUM(quantity_remaining * unit_cost_base)
      / NULLIF(SUM(CASE WHEN unit_cost_base IS NOT NULL THEN quantity_remaining ELSE 0 END), 0) AS avg_unit_base,
    SUM(quantity_remaining * unit_cost_transaction)
      / NULLIF(SUM(CASE WHEN unit_cost_transaction IS NOT NULL THEN quantity_remaining ELSE 0 END), 0) AS avg_unit_transaction,
    COUNT(DISTINCT NULLIF(transaction_currency, '')) AS txn_currency_count,
    SUBSTRING_INDEX(GROUP_CONCAT(DISTINCT transaction_currency ORDER BY transaction_currency), ',', 1) AS transaction_currency,
    SUM(quantity_remaining * fx_rate_to_local)
      / NULLIF(SUM(CASE WHEN fx_rate_to_local IS NOT NULL THEN quantity_remaining ELSE 0 END), 0) AS avg_fx_to_local,
    SUM(quantity_remaining * fx_rate_to_base)
      / NULLIF(SUM(CASE WHEN fx_rate_to_base IS NOT NULL THEN quantity_remaining ELSE 0 END), 0) AS avg_fx_to_base
  FROM stock_cost_layers
  WHERE quantity_remaining > 0 AND pending_cost = 0
  GROUP BY product_id, warehouse_id, unit_code
`;

function parseFilters(query = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || MAX_PAGE, 1), MAX_PAGE);
  const offset = Math.max(parseInt(query.offset, 10) || 0, 0);
  return {
    q: String(query.q || query.product || '').trim(),
    productId: query.productId ? Number(query.productId) : null,
    warehouseId: query.warehouseId ? Number(query.warehouseId) : null,
    subcategoryId: query.subcategoryId ? Number(query.subcategoryId) : null,
    unitCode: String(query.unitCode || '').trim(),
    criticalOnly: ['1', 'true', 'yes'].includes(String(query.criticalOnly || '').toLowerCase()),
    activeStatus: String(query.activeStatus || query.status || '').trim().toLowerCase(),
    limit,
    offset
  };
}

function buildWhere(filters, scopeIds, aliasP = 'p', aliasPsb = 'psb', aliasW = 'w') {
  const params = {};
  let sql = `
    AND ${aliasP}.deleted_at IS NULL
    AND ${aliasP}.warehouse_id = ${aliasPsb}.warehouse_id
  `;

  const scope = warehouseScopeSql(aliasPsb, scopeIds);
  sql += scope.sql;
  Object.assign(params, scope.params);

  if (filters.warehouseId) {
    sql += ` AND ${aliasPsb}.warehouse_id = :warehouseId`;
    params.warehouseId = filters.warehouseId;
  }
  if (filters.subcategoryId) {
    sql += ` AND ${aliasP}.subcategory_id = :subcategoryId`;
    params.subcategoryId = filters.subcategoryId;
  }
  if (filters.unitCode) {
    sql += ` AND ${aliasP}.unit_code = :unitCode`;
    params.unitCode = filters.unitCode;
  }
  if (filters.productId) {
    sql += ` AND ${aliasP}.id = :productId`;
    params.productId = filters.productId;
  }
  if (filters.activeStatus === 'active') {
    sql += ` AND ${aliasP}.is_active = 1`;
  } else if (filters.activeStatus === 'inactive') {
    sql += ` AND ${aliasP}.is_active = 0`;
  }
  if (filters.criticalOnly) {
    sql += ` AND ${aliasP}.critical_stock_qty IS NOT NULL AND ${aliasPsb}.quantity <= ${aliasP}.critical_stock_qty`;
  }
  if (filters.q) {
    sql += ` AND (
      ${aliasP}.display_name LIKE :search
      OR ${aliasP}.material_name LIKE :search
      OR ${aliasP}.product_code LIKE :search
    )`;
    params.search = `%${filters.q}%`;
  }

  return { sql, params };
}

function mapRow(row, canViewCost, currencies = {}) {
  const qty = Number(row.quantity) || 0;
  const avgLocal = row.avg_unit_local != null ? Number(row.avg_unit_local) : null;
  const avgBase = row.avg_unit_base != null ? Number(row.avg_unit_base) : null;
  const valueLocal = row.value_local != null ? Number(row.value_local) : null;
  const valueBase = row.value_base != null ? Number(row.value_base) : null;
  const txnCurrencyCount = Number(row.txn_currency_count) || 0;
  const transactionCurrency = txnCurrencyCount === 1 ? (row.transaction_currency || null) : null;
  const avgTransaction = txnCurrencyCount === 1 && row.avg_unit_transaction != null
    ? Number(row.avg_unit_transaction)
    : null;
  const fxToLocal = row.avg_fx_to_local != null ? Number(row.avg_fx_to_local) : null;
  const fxToReporting = row.avg_fx_to_base != null ? Number(row.avg_fx_to_base) : null;
  const critical = row.critical_stock_qty != null ? Number(row.critical_stock_qty) : null;
  const isCritical = critical != null && qty <= critical;

  const item = {
    id: row.balance_id,
    productId: row.product_id,
    productCode: row.product_code,
    displayName: row.display_name,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    warehouseCode: row.warehouse_code,
    subcategoryId: row.subcategory_id,
    subcategoryName: row.subcategory_name || null,
    unitCode: row.unit_code,
    quantity: qty,
    criticalStockQty: critical,
    isCritical,
    isActive: Boolean(row.is_active),
    unitPriceTransaction: avgTransaction,
    transactionCurrencyCode: transactionCurrency,
    fxRateToLocal: fxToLocal,
    fxRateToReporting: fxToReporting,
    unitPriceLocal: avgLocal,
    unitPriceReporting: avgBase,
    totalPriceTransaction: avgTransaction != null ? qty * avgTransaction : null,
    totalPriceLocal: valueLocal,
    totalPriceReporting: valueBase,
    localCurrencyCode: currencies.localCurrencyCode || null,
    reportingCurrencyCode: currencies.reportingCurrencyCode || null
  };

  return redactCostFields(item, canViewCost);
}

async function getCurrencies() {
  try {
    const money = await resolveMoneySettings();
    return {
      localCurrencyCode: money.localCurrencyCode || null,
      reportingCurrencyCode: money.reportingCurrencyCode || null
    };
  } catch {
    return { localCurrencyCode: null, reportingCurrencyCode: null };
  }
}

async function listBalanceRows(userId, filters, { limit, offset, forCount = false } = {}) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  const { sql: whereSql, params } = buildWhere(filters, scopeIds);

  const selectSql = forCount
    ? `SELECT COUNT(*) AS total`
    : `SELECT
        psb.id AS balance_id,
        psb.product_id,
        psb.warehouse_id,
        psb.unit_code,
        psb.quantity,
        p.product_code,
        p.display_name,
        p.subcategory_id,
        p.critical_stock_qty,
        p.is_active,
        w.name AS warehouse_name,
        w.warehouse_code,
        sc.category_name AS subcategory_name,
        cost.value_local,
        cost.value_base,
        cost.avg_unit_local,
        cost.avg_unit_base,
        cost.avg_unit_transaction,
        cost.txn_currency_count,
        cost.transaction_currency,
        cost.avg_fx_to_local,
        cost.avg_fx_to_base`;

  const baseSql = `
    ${selectSql}
    FROM product_stock_balances psb
    INNER JOIN stock_products p ON p.id = psb.product_id
    INNER JOIN stock_warehouses w ON w.id = psb.warehouse_id AND w.deleted_at IS NULL
    LEFT JOIN stock_categories sc ON sc.id = p.subcategory_id AND sc.deleted_at IS NULL
    LEFT JOIN (${COST_LAYER_AVG_SQL}) cost
      ON cost.product_id = psb.product_id AND cost.warehouse_id = psb.warehouse_id AND cost.unit_code = psb.unit_code
    WHERE 1=1
    ${whereSql}
  `;

  if (forCount) {
    const rows = await query(baseSql, params);
    return Number(rows[0]?.total || 0);
  }

  const rows = await query(
    `${baseSql} ORDER BY w.name, p.display_name, p.product_code LIMIT :limit OFFSET :offset`,
    { ...params, limit, offset }
  );
  return rows;
}

async function getControlSummary(userId, canViewCost) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  const scope = warehouseScopeSql('psb', scopeIds);
  const params = { ...scope.params };

  const countRows = await query(
    `SELECT
      COUNT(DISTINCT CASE WHEN psb.quantity > 0 THEN psb.product_id END) AS stocked_products,
      COUNT(DISTINCT CASE
        WHEN p.critical_stock_qty IS NOT NULL AND psb.quantity <= p.critical_stock_qty THEN psb.product_id
      END) AS critical_products,
      COUNT(DISTINCT psb.warehouse_id) AS warehouse_count
     FROM product_stock_balances psb
     INNER JOIN stock_products p ON p.id = psb.product_id AND p.deleted_at IS NULL
     WHERE p.warehouse_id = psb.warehouse_id
     ${scope.sql}`,
    params
  );

  const stockedProducts = Number(countRows[0]?.stocked_products || 0);
  const criticalProducts = Number(countRows[0]?.critical_products || 0);
  const warehouseCount = Number(countRows[0]?.warehouse_count || 0);

  let totalValueReporting = null;
  if (canViewCost) {
    const valueRows = await query(
      `SELECT SUM(cost.value_base) AS total_value
       FROM product_stock_balances psb
       INNER JOIN stock_products p ON p.id = psb.product_id AND p.deleted_at IS NULL
       LEFT JOIN (${COST_LAYER_AVG_SQL}) cost
         ON cost.product_id = psb.product_id AND cost.warehouse_id = psb.warehouse_id AND cost.unit_code = psb.unit_code
       WHERE psb.quantity > 0 AND p.warehouse_id = psb.warehouse_id
       ${scope.sql}`,
      params
    );
    const raw = valueRows[0]?.total_value;
    totalValueReporting = raw != null ? Number(raw) : null;
  }

  const currencies = await getCurrencies();
  const companyBranding = await getCompanyBranding();

  return {
    stockedProducts,
    criticalProducts,
    warehouseCount,
    totalValueReporting: canViewCost ? totalValueReporting : null,
    reportingCurrencyCode: canViewCost ? currencies.reportingCurrencyCode : null,
    localCurrencyCode: currencies.localCurrencyCode,
    companyBranding
  };
}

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

async function listControlItems(userId, canViewCost, queryParams = {}) {
  const filters = parseFilters(queryParams);
  const total = await listBalanceRows(userId, filters, { forCount: true });
  const rows = total
    ? await listBalanceRows(userId, filters, {
      limit: filters.limit,
      offset: filters.offset
    })
    : [];
  const currencies = await getCurrencies();

  return {
    items: rows.map((row) => mapRow(row, canViewCost, currencies)),
    total,
    limit: filters.limit,
    offset: filters.offset,
    filters
  };
}

async function listCriticalItems(userId, canViewCost, queryParams = {}) {
  const filters = parseFilters({ ...queryParams, criticalOnly: '1', limit: MAX_PRINT, offset: 0 });
  const rows = await listBalanceRows(userId, filters, {
    limit: filters.limit,
    offset: 0
  });
  const currencies = await getCurrencies();
  return {
    items: rows.map((row) => mapRow(row, canViewCost, currencies)),
    total: rows.length
  };
}

async function suggestProducts(userId, q) {
  const term = String(q || '').trim();
  if (term.length < 2) {
    return { items: [] };
  }

  const scopeIds = await getUserWarehouseScopeIds(userId);
  const scope = warehouseScopeSql('p', scopeIds);
  const params = { ...scope.params, search: `%${term}%`, limit: MAX_SUGGEST };

  const rows = await query(
    `SELECT p.id, p.product_code, p.display_name, p.material_name, w.name AS warehouse_name
     FROM stock_products p
     LEFT JOIN stock_warehouses w ON w.id = p.warehouse_id AND w.deleted_at IS NULL
     WHERE p.deleted_at IS NULL
     AND (
       p.display_name LIKE :search
       OR p.material_name LIKE :search
       OR p.product_code LIKE :search
     )
     ${scope.sql}
     ORDER BY p.display_name
     LIMIT :limit`,
    params
  );

  return {
    items: rows.map((row) => ({
      id: row.id,
      productCode: row.product_code,
      displayName: row.display_name,
      materialName: row.material_name,
      warehouseName: row.warehouse_name || null,
      label: `${row.product_code} — ${row.display_name}`
    }))
  };
}

async function getPrintData(userId, canViewCost, queryParams = {}) {
  const scope = String(queryParams.scope || 'filtered').toLowerCase();
  const filters = parseFilters(queryParams);

  let limit = filters.limit;
  let offset = filters.offset;
  let selectedIds = [];

  if (scope === 'page') {
    limit = Math.min(filters.limit, MAX_PAGE);
    offset = filters.offset;
  } else if (scope === 'selected') {
    selectedIds = String(queryParams.selectedIds || '')
      .split(',')
      .map((id) => Number(id.trim()))
      .filter((id) => Number.isFinite(id) && id > 0);
    limit = MAX_PRINT;
    offset = 0;
  } else {
    limit = MAX_PRINT;
    offset = 0;
  }

  let rows;
  if (scope === 'selected' && selectedIds.length) {
    const scopeIds = await getUserWarehouseScopeIds(userId);
    const { sql: whereSql, params } = buildWhere(filters, scopeIds);
    const placeholders = selectedIds.map((_, i) => `:sel${i}`).join(', ');
    selectedIds.forEach((id, i) => {
      params[`sel${i}`] = id;
    });
    rows = await query(
      `SELECT
        psb.id AS balance_id,
        psb.product_id,
        psb.warehouse_id,
        psb.unit_code,
        psb.quantity,
        p.product_code,
        p.display_name,
        p.subcategory_id,
        p.critical_stock_qty,
        p.is_active,
        w.name AS warehouse_name,
        w.warehouse_code,
        sc.category_name AS subcategory_name,
        cost.value_local,
        cost.value_base,
        cost.avg_unit_local,
        cost.avg_unit_base,
        cost.avg_unit_transaction,
        cost.txn_currency_count,
        cost.transaction_currency,
        cost.avg_fx_to_local,
        cost.avg_fx_to_base
       FROM product_stock_balances psb
       INNER JOIN stock_products p ON p.id = psb.product_id
       INNER JOIN stock_warehouses w ON w.id = psb.warehouse_id AND w.deleted_at IS NULL
       LEFT JOIN stock_categories sc ON sc.id = p.subcategory_id AND sc.deleted_at IS NULL
       LEFT JOIN (${COST_LAYER_AVG_SQL}) cost
         ON cost.product_id = psb.product_id AND cost.warehouse_id = psb.warehouse_id AND cost.unit_code = psb.unit_code
       WHERE psb.id IN (${placeholders})
       ${whereSql}
       ORDER BY w.name, p.display_name`,
      params
    );
  } else {
    rows = await listBalanceRows(userId, filters, { limit, offset });
  }

  const currencies = await getCurrencies();
  const companyBranding = await getCompanyBranding();

  return {
    scope,
    filters,
    printedAt: new Date().toISOString(),
    companyBranding,
    currencies,
    items: rows.map((row) => mapRow(row, canViewCost, currencies))
  };
}

module.exports = {
  getControlSummary,
  listControlItems,
  listCriticalItems,
  suggestProducts,
  getPrintData,
  MAX_PAGE
};
