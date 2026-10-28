'use strict';

const { AsyncLocalStorage } = require('async_hooks');
const { query } = require('../config/db');
const { checkPermissions } = require('../middleware/permissionGate');

/**
 * Kapanmış mali yıla yazma koruması. Kapalı yıla düşen tarihli kayıt yalnız factory.fiscal.correct yetkisi ve
 * en az 10 karakterlik gerekçe ile (X-Fiscal-Correction-Reason başlığı) geçer; her geçiş fiscal_year_corrections'a yazılır.
 * Bağlam yoksa (betik, zamanlanmış iş) kapalı yıla yazılamaz. Tablo yoksa (migration uygulanmamış) koruma devre dışıdır.
 */

const store = new AsyncLocalStorage();
const CORRECT_PERMS = ['module.factory', 'factory.fiscal.correct'];
const MIN_REASON = 10;

class FiscalError extends Error {
  constructor(code, message, status = 423, extra = {}) {
    super(message);
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }

  body() {
    return { error: this.code, message: this.message, years: this.years, canCorrect: this.canCorrect };
  }
}

function fiscalContext(req, _res, next) {
  let reason = null;
  const raw = req.get('x-fiscal-correction-reason');
  if (raw) {
    try {
      reason = decodeURIComponent(raw).trim().slice(0, 500) || null;
    } catch (_err) {
      reason = null;
    }
  }
  store.run({ userId: req.session?.userId || null, reason, path: String(req.originalUrl || '').slice(0, 255) }, next);
}

function yearsOf(dates) {
  const years = new Set();
  for (const value of dates) {
    if (!value) continue;
    const text = value instanceof Date ? value.toISOString() : String(value);
    const year = Number(text.slice(0, 4));
    if (Number.isInteger(year) && year >= 2000 && year <= 2100) years.add(year);
  }
  return [...years].sort();
}

async function run(conn, sql, params) {
  if (conn) return (await conn.query(sql, params))[0];
  return query(sql, params);
}

async function closedYears(years, conn = null) {
  if (!years.length) return [];
  try {
    const rows = await run(conn, `SELECT fiscal_year FROM fiscal_years WHERE fiscal_year IN (${years.map(() => '?').join(',')})`, years);
    return rows.map((row) => Number(row.fiscal_year));
  } catch (err) {
    if (err && err.code === 'ER_NO_SUCH_TABLE') return [];
    throw err;
  }
}

async function assertFiscalOpen(dates, { conn = null, entity, entityRef = null } = {}) {
  const closed = await closedYears(yearsOf(Array.isArray(dates) ? dates : [dates]), conn);
  if (!closed.length) return { corrected: [] };
  const ctx = store.getStore() || {};
  const canCorrect = Boolean(ctx.userId) && await checkPermissions(ctx.userId, CORRECT_PERMS, 'all');
  if (canCorrect && ctx.reason && ctx.reason.length >= MIN_REASON) {
    const affected = JSON.stringify((Array.isArray(dates) ? dates : [dates]).filter(Boolean).map((d) => String(d instanceof Date ? d.toISOString().slice(0, 10) : d).slice(0, 10)));
    for (const year of closed) {
      await run(
        conn,
        `INSERT INTO fiscal_year_corrections (fiscal_year, entity, entity_ref, affected_dates, reason, user_id, request_path)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [year, entity, entityRef == null ? null : String(entityRef).slice(0, 128), affected, ctx.reason, ctx.userId, ctx.path || null]
      );
    }
    return { corrected: closed };
  }
  const label = closed.join(', ');
  throw new FiscalError(
    'FISCAL_YEAR_CLOSED',
    canCorrect
      ? `${label} mali yılı kapalı. Düzeltme için en az ${MIN_REASON} karakterlik gerekçe gerekir.`
      : `${label} mali yılı kapalı. Kapalı döneme kayıt yazılamaz.`,
    423,
    { years: closed, canCorrect }
  );
}

module.exports = { fiscalContext, assertFiscalOpen, closedYears, yearsOf, FiscalError, MIN_REASON };
