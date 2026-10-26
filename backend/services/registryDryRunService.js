'use strict';

const crypto = require('crypto');
const { query } = require('../config/db');
const {
  evaluateModuleToggle,
  evaluatePageToggle,
  resolvePageKey
} = require('./registrySafetyService');

const DRY_RUN_TTL_MS = 5 * 60 * 1000;
const DRY_RUN_NOTE =
  'Registry dry-run sonucu commit için bilgilendirme amaçlıdır; Gate 2C.3\'te güvenlik tekrar çalıştırılacaktır. Kalıcı audit log yazılmaz.';

class RegistryDryRunError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function normalizeBool(value) {
  if (typeof value === 'boolean') return value;
  return Boolean(Number(value));
}

function parseToggleFields(body = {}, current = {}) {
  const hasActive = Object.prototype.hasOwnProperty.call(body, 'isActive');
  const hasVisible = Object.prototype.hasOwnProperty.call(body, 'isVisible');

  if (!hasActive && !hasVisible) {
    throw new RegistryDryRunError(
      'VALIDATION_ERROR',
      'En az bir alan gerekli: isActive veya isVisible',
      400
    );
  }

  if (hasActive && typeof body.isActive !== 'boolean') {
    throw new RegistryDryRunError('VALIDATION_ERROR', 'isActive boolean olmalı', 400);
  }

  if (hasVisible && typeof body.isVisible !== 'boolean') {
    throw new RegistryDryRunError('VALIDATION_ERROR', 'isVisible boolean olmalı', 400);
  }

  const currentActive =
    current.is_active !== undefined ? normalizeBool(current.is_active) : true;
  const currentVisible =
    current.is_visible !== undefined ? normalizeBool(current.is_visible) : true;

  return {
    nextIsActive: hasActive ? body.isActive : currentActive,
    nextIsVisible: hasVisible ? body.isVisible : currentVisible
  };
}

function generateDryRunResultId(targetType, targetKey, nextIsActive, nextIsVisible, actorUserId) {
  const payload = JSON.stringify({
    targetType,
    targetKey,
    nextIsActive,
    nextIsVisible,
    actorUserId,
    nonce: crypto.randomBytes(8).toString('hex')
  });
  const hash = crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
  return `dr_reg_${hash}`;
}

function buildDryRunResponse(targetType, targetKey, evaluation, dryRunResultId) {
  const expiresAt = new Date(Date.now() + DRY_RUN_TTL_MS).toISOString();

  return {
    ok: true,
    dryRun: true,
    dryRunResultId,
    expiresAt,
    note: DRY_RUN_NOTE,
    targetType,
    targetKey,
    allowed: evaluation.allowed,
    risks: evaluation.risks,
    blocks: evaluation.blocks,
    warnings: evaluation.warnings,
    requiresConfirmation: evaluation.requiresConfirmation,
    affectedPagesCount: evaluation.affectedPagesCount ?? 0,
    affectedCardsCount: evaluation.affectedCardsCount ?? 0,
    affectedActionsCount: evaluation.affectedActionsCount ?? 0,
    navImpact: evaluation.navImpact,
    apiImpact: evaluation.apiImpact
  };
}

async function getModuleRow(moduleKey) {
  const rows = await query(
    `SELECT module_key, is_active, is_visible FROM erp_modules WHERE module_key = :moduleKey LIMIT 1`,
    { moduleKey }
  );
  return rows[0] || null;
}

async function getPageRow(pageKey) {
  const resolved = resolvePageKey(pageKey);
  const rows = await query(
    `SELECT page_key, module_key, is_active, is_visible FROM erp_pages WHERE page_key = :pageKey LIMIT 1`,
    { pageKey: resolved }
  );
  return rows[0] || null;
}

async function dryRunModuleToggle(actorUserId, moduleKey, body = {}) {
  const key = String(moduleKey || '').trim();
  if (!key) {
    throw new RegistryDryRunError('VALIDATION_ERROR', 'module key gerekli', 400);
  }

  const moduleRow = await getModuleRow(key);
  if (!moduleRow) {
    throw new RegistryDryRunError('NOT_FOUND', 'Modül bulunamadı', 404, { moduleKey: key });
  }

  const { nextIsActive, nextIsVisible } = parseToggleFields(body, moduleRow);

  const evaluation = await evaluateModuleToggle({
    actorUserId,
    moduleKey: key,
    nextIsActive,
    nextIsVisible,
    reason: body.reason,
    dryRun: true
  });

  const dryRunResultId = generateDryRunResultId(
    'module',
    key,
    nextIsActive,
    nextIsVisible,
    actorUserId
  );

  return buildDryRunResponse('module', key, evaluation, dryRunResultId);
}

async function dryRunPageToggle(actorUserId, pageKey, body = {}) {
  const key = String(pageKey || '').trim();
  if (!key) {
    throw new RegistryDryRunError('VALIDATION_ERROR', 'page key gerekli', 400);
  }

  const pageRow = await getPageRow(key);
  if (!pageRow) {
    throw new RegistryDryRunError('NOT_FOUND', 'Sayfa bulunamadı', 404, { pageKey: key });
  }

  const { nextIsActive, nextIsVisible } = parseToggleFields(body, pageRow);

  const evaluation = await evaluatePageToggle({
    actorUserId,
    pageKey: key,
    nextIsActive,
    nextIsVisible,
    reason: body.reason,
    dryRun: true
  });

  const responseKey = key === 'core.home' ? 'core.home' : pageRow.page_key;
  const dryRunResultId = generateDryRunResultId(
    'page',
    responseKey,
    nextIsActive,
    nextIsVisible,
    actorUserId
  );

  return buildDryRunResponse('page', responseKey, evaluation, dryRunResultId);
}

module.exports = {
  DRY_RUN_NOTE,
  DRY_RUN_TTL_MS,
  RegistryDryRunError,
  dryRunModuleToggle,
  dryRunPageToggle,
  parseToggleFields,
  generateDryRunResultId
};
