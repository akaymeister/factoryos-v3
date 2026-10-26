'use strict';

const { query } = require('../config/db');
const { userHasAnyPermission } = require('./permissionResolver');

class StockError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function userCanViewCost(userId) {
  return userHasAnyPermission(userId, ['stock.cost.view']);
}

function redactCostValue(value, canView) {
  if (canView) return value;
  return null;
}

function redactCostFields(row, canView) {
  if (!row || canView) return row;
  const copy = { ...row };
  const keys = [
    'unitCostTransaction',
    'unit_cost_transaction',
    'unitCostLocal',
    'unit_cost_local',
    'unitCostBase',
    'unit_cost_base',
    'totalValueLocal',
    'total_value_local',
    'totalValueBase',
    'total_value_base',
    'transactionCurrency',
    'transaction_currency',
    'fxRateToLocal',
    'fx_rate_to_local',
    'fxRateToBase',
    'fx_rate_to_base',
    'pendingCost',
    'pending_cost',
    'unitPriceLocal',
    'unitPriceReporting',
    'unitPriceTransaction',
    'transactionCurrencyCode',
    'fxRateToLocal',
    'fxRateToReporting',
    'totalPriceLocal',
    'totalPriceReporting',
    'totalPriceTransaction',
    'totalValueReporting'
  ];
  for (const k of keys) {
    if (k in copy) copy[k] = null;
  }
  return copy;
}

async function getUserWarehouseScopeIds(userId) {
  const rows = await query(
    `SELECT warehouse_id FROM user_warehouse_scopes WHERE user_id = :userId`,
    { userId }
  );
  if (!rows.length) return null;
  return rows.map((r) => r.warehouse_id);
}

function warehouseScopeSql(alias, scopeIds) {
  if (!scopeIds || !scopeIds.length) return { sql: '', params: {} };
  const placeholders = scopeIds.map((_, i) => `:whScope${i}`).join(', ');
  const params = {};
  scopeIds.forEach((id, i) => {
    params[`whScope${i}`] = id;
  });
  return { sql: ` AND ${alias}.warehouse_id IN (${placeholders})`, params };
}

async function nextSequence(conn, table, column, prefix, pad = 4) {
  const [rows] = await conn.query(
    `SELECT ${column} AS val FROM ${table} WHERE ${column} LIKE ? ORDER BY id DESC LIMIT 100`,
    [`${prefix}-%`]
  );
  let max = 0;
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`);
  for (const row of rows) {
    const m = String(row.val).match(re);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${prefix}-${String(max + 1).padStart(pad, '0')}`;
}

function parseQty(value, field = 'quantity') {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new StockError('VALIDATION', `Geçersiz ${field}`, 400);
  }
  return n;
}

function isDuplicateError(err) {
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
}

module.exports = {
  StockError,
  userCanViewCost,
  redactCostValue,
  redactCostFields,
  getUserWarehouseScopeIds,
  warehouseScopeSql,
  nextSequence,
  parseQty,
  isDuplicateError
};
