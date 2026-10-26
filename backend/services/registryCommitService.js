'use strict';

const { withTransaction, query } = require('../config/db');
const { logActivity } = require('./activityLogService');
const {
  evaluateModuleToggle,
  evaluatePageToggle,
  validateRegistryConfirmation,
  buildRegistryAuditPayload,
  resolvePageKey
} = require('./registrySafetyService');
const {
  parseToggleFields,
  RegistryDryRunError
} = require('./registryDryRunService');

class RegistryCommitError extends Error {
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

function throwConfirmationErrors(confirmation) {
  const first = confirmation.errors[0];
  throw new RegistryCommitError(first.code, first.message, 400, { errors: confirmation.errors });
}

function mapDryRunError(err) {
  if (err instanceof RegistryDryRunError) {
    throw new RegistryCommitError(err.code, err.message, err.status, err.details);
  }
  throw err;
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
    `SELECT page_key, module_key, is_active, is_visible, show_in_nav
     FROM erp_pages WHERE page_key = :pageKey LIMIT 1`,
    { pageKey: resolved }
  );
  return rows[0] || null;
}

function buildChangedFields(before, after) {
  const fields = [];
  if (before.is_active !== after.is_active) fields.push('is_active');
  if (before.is_visible !== after.is_visible) fields.push('is_visible');
  return fields;
}

async function logBlockedRegistryToggle({
  actorUserId,
  targetType,
  targetKey,
  evaluation,
  reason,
  dryRunResultId,
  ipAddress
}) {
  const metadata = buildRegistryAuditPayload({
    actorUserId,
    targetType,
    targetKey,
    changedFields: ['is_active', 'is_visible'],
    reason: reason || null,
    risks: evaluation.risks,
    warnings: evaluation.warnings,
    blocks: evaluation.blocks,
    dryRunResultId: dryRunResultId || null
  });

  await logActivity({
    userId: actorUserId,
    action: 'REGISTRY_TOGGLE_BLOCKED',
    entityType: targetType,
    entityId: targetKey,
    moduleKey: 'admin',
    summary: `Registry toggle engellendi (${targetType}: ${targetKey})`,
    metadata,
    ipAddress
  });
}

async function commitModuleToggle(actorUserId, moduleKey, body = {}, meta = {}) {
  const key = String(moduleKey || '').trim();
  if (!key) {
    throw new RegistryCommitError('VALIDATION_ERROR', 'module key gerekli', 400);
  }

  const moduleRow = await getModuleRow(key);
  if (!moduleRow) {
    throw new RegistryCommitError('NOT_FOUND', 'Modül bulunamadı', 404, { moduleKey: key });
  }

  let toggle;
  try {
    toggle = parseToggleFields(body, moduleRow);
  } catch (err) {
    mapDryRunError(err);
  }

  const before = {
    is_active: normalizeBool(moduleRow.is_active),
    is_visible: normalizeBool(moduleRow.is_visible)
  };
  const after = {
    is_active: toggle.nextIsActive,
    is_visible: toggle.nextIsVisible
  };

  const evaluation = await evaluateModuleToggle({
    actorUserId,
    moduleKey: key,
    nextIsActive: after.is_active,
    nextIsVisible: after.is_visible,
    reason: body.reason,
    dryRun: false
  });

  if (!evaluation.allowed) {
    await logBlockedRegistryToggle({
      actorUserId,
      targetType: 'module',
      targetKey: key,
      evaluation,
      reason: body.reason,
      dryRunResultId: body.dryRunResultId,
      ipAddress: meta.ipAddress
    });
    throw new RegistryCommitError(
      'REGISTRY_TOGGLE_BLOCKED',
      'Registry değişikliği güvenlik kuralları nedeniyle engellendi',
      403,
      { blocks: evaluation.blocks, risks: evaluation.risks, warnings: evaluation.warnings }
    );
  }

  const confirmation = validateRegistryConfirmation({
    requiresConfirmation: true,
    confirmText: body.confirmText,
    reason: body.reason
  });

  if (!confirmation.valid) {
    throwConfirmationErrors(confirmation);
  }

  await withTransaction(async (conn) => {
    const [result] = await conn.query(
      `UPDATE erp_modules SET is_active = ?, is_visible = ? WHERE module_key = ?`,
      [after.is_active ? 1 : 0, after.is_visible ? 1 : 0, key]
    );
    if (result.affectedRows !== 1) {
      throw new RegistryCommitError('NOT_FOUND', 'Modül bulunamadı', 404, { moduleKey: key });
    }
  });

  const changedFields = buildChangedFields(before, after);
  const auditMetadata = buildRegistryAuditPayload({
    actorUserId,
    targetType: 'module',
    targetKey: key,
    changedFields,
    before,
    after,
    reason: body.reason,
    risks: evaluation.risks,
    warnings: evaluation.warnings,
    blocks: evaluation.blocks,
    dryRunResultId: body.dryRunResultId || null,
    navImpact: evaluation.navImpact,
    apiImpact: evaluation.apiImpact
  });

  await logActivity({
    userId: actorUserId,
    action: 'MODULE_STATUS_CHANGED',
    entityType: 'module',
    entityId: key,
    moduleKey: 'admin',
    summary: `Modül durumu güncellendi (${key})`,
    metadata: auditMetadata,
    ipAddress: meta.ipAddress
  });

  return {
    ok: true,
    committed: true,
    targetType: 'module',
    targetKey: key,
    isActive: after.is_active,
    isVisible: after.is_visible,
    dryRunResultId: body.dryRunResultId || null,
    before,
    after,
    changedFields,
    risks: evaluation.risks,
    warnings: evaluation.warnings
  };
}

async function commitPageToggle(actorUserId, pageKey, body = {}, meta = {}) {
  const key = String(pageKey || '').trim();
  if (!key) {
    throw new RegistryCommitError('VALIDATION_ERROR', 'page key gerekli', 400);
  }

  const pageRow = await getPageRow(key);
  if (!pageRow) {
    throw new RegistryCommitError('NOT_FOUND', 'Sayfa bulunamadı', 404, { pageKey: key });
  }

  let toggle;
  try {
    toggle = parseToggleFields(body, pageRow);
  } catch (err) {
    mapDryRunError(err);
  }

  const resolvedKey = pageRow.page_key;
  const before = {
    is_active: normalizeBool(pageRow.is_active),
    is_visible: normalizeBool(pageRow.is_visible)
  };
  const after = {
    is_active: toggle.nextIsActive,
    is_visible: toggle.nextIsVisible
  };

  const evaluation = await evaluatePageToggle({
    actorUserId,
    pageKey: key,
    nextIsActive: after.is_active,
    nextIsVisible: after.is_visible,
    reason: body.reason,
    dryRun: false
  });

  if (!evaluation.allowed) {
    await logBlockedRegistryToggle({
      actorUserId,
      targetType: 'page',
      targetKey: key === 'core.home' ? 'core.home' : resolvedKey,
      evaluation,
      reason: body.reason,
      dryRunResultId: body.dryRunResultId,
      ipAddress: meta.ipAddress
    });
    throw new RegistryCommitError(
      'REGISTRY_TOGGLE_BLOCKED',
      'Registry değişikliği güvenlik kuralları nedeniyle engellendi',
      403,
      { blocks: evaluation.blocks, risks: evaluation.risks, warnings: evaluation.warnings }
    );
  }

  const confirmation = validateRegistryConfirmation({
    requiresConfirmation: true,
    confirmText: body.confirmText,
    reason: body.reason
  });

  if (!confirmation.valid) {
    throwConfirmationErrors(confirmation);
  }

  await withTransaction(async (conn) => {
    const [result] = await conn.query(
      `UPDATE erp_pages SET is_active = ?, is_visible = ? WHERE page_key = ?`,
      [after.is_active ? 1 : 0, after.is_visible ? 1 : 0, resolvedKey]
    );
    if (result.affectedRows !== 1) {
      throw new RegistryCommitError('NOT_FOUND', 'Sayfa bulunamadı', 404, { pageKey: key });
    }
  });

  const changedFields = buildChangedFields(before, after);
  const responseKey = key === 'core.home' ? 'core.home' : resolvedKey;
  const auditMetadata = buildRegistryAuditPayload({
    actorUserId,
    targetType: 'page',
    targetKey: responseKey,
    changedFields,
    before,
    after,
    reason: body.reason,
    risks: evaluation.risks,
    warnings: evaluation.warnings,
    blocks: evaluation.blocks,
    dryRunResultId: body.dryRunResultId || null,
    navImpact: evaluation.navImpact,
    apiImpact: evaluation.apiImpact
  });

  await logActivity({
    userId: actorUserId,
    action: 'PAGE_VISIBILITY_CHANGED',
    entityType: 'page',
    entityId: responseKey,
    moduleKey: 'admin',
    summary: `Sayfa görünürlüğü güncellendi (${responseKey})`,
    metadata: auditMetadata,
    ipAddress: meta.ipAddress
  });

  return {
    ok: true,
    committed: true,
    targetType: 'page',
    targetKey: responseKey,
    isActive: after.is_active,
    isVisible: after.is_visible,
    dryRunResultId: body.dryRunResultId || null,
    before,
    after,
    changedFields,
    risks: evaluation.risks,
    warnings: evaluation.warnings
  };
}

module.exports = {
  RegistryCommitError,
  commitModuleToggle,
  commitPageToggle
};
