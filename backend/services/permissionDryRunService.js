'use strict';

const crypto = require('crypto');
const { query } = require('../config/db');
const {
  normalizePermissionKeys,
  evaluateRolePermissionMutation,
  evaluatePositionPermissionMutation
} = require('./mutationSafetyService');

const { saveDryRunResult } = require('./dryRunResultStore');

const DRY_RUN_TTL_MS = 5 * 60 * 1000;
const DRY_RUN_NOTE =
  'Dry-run sonucu commit ile bağlanmalıdır; dryRunResultId süresi dolmadan kullanılmalıdır.';

class PermissionDryRunError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function listKnownPermissionKeys() {
  const rows = await query('SELECT perm_key FROM permissions ORDER BY perm_key');
  return rows.map((r) => r.perm_key);
}

async function validatePermissionKeysInput(permissionKeys) {
  if (!Array.isArray(permissionKeys)) {
    throw new PermissionDryRunError('VALIDATION', 'permissionKeys array gerekli');
  }

  const normalized = normalizePermissionKeys(permissionKeys);
  if (!normalized.length) {
    return normalized;
  }

  const known = await listKnownPermissionKeys();
  const knownSet = new Set(known);
  const invalid = normalized.filter((k) => !knownSet.has(k));
  if (invalid.length) {
    throw new PermissionDryRunError('INVALID_PERMISSION_KEYS', 'Geçersiz permission key', 400, {
      invalidKeys: invalid
    });
  }

  return normalized;
}

function generateDryRunResultId(targetType, targetId, permissionKeys, actorUserId) {
  const payload = JSON.stringify({
    targetType,
    targetId,
    permissionKeys: normalizePermissionKeys(permissionKeys),
    actorUserId,
    nonce: crypto.randomBytes(8).toString('hex')
  });
  const hash = crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
  return `dr_${hash}`;
}

function buildDryRunResponse(targetType, targetId, evaluation, dryRunResultId) {
  const expiresAt = new Date(Date.now() + DRY_RUN_TTL_MS).toISOString();

  return {
    ok: true,
    dryRun: true,
    dryRunResultId,
    expiresAt,
    note: DRY_RUN_NOTE,
    targetType,
    targetId,
    allowed: evaluation.allowed,
    risks: evaluation.risks,
    blocks: evaluation.blocks,
    warnings: evaluation.warnings,
    requiresConfirmation: evaluation.requiresConfirmation,
    criticalPermissionsAffected: evaluation.criticalPermissionsAffected,
    affectedUsersCount: evaluation.affectedUsersCount,
    affectedSuperAdminsCount: evaluation.affectedSuperAdminsCount
  };
}

async function dryRunRolePermissions(actorUserId, roleId, body = {}) {
  if (!Number.isInteger(roleId) || roleId < 1) {
    throw new PermissionDryRunError('VALIDATION', 'Geçersiz rol id', 400);
  }

  const roleRows = await query('SELECT id FROM roles WHERE id = :roleId LIMIT 1', { roleId });
  if (!roleRows.length) {
    throw new PermissionDryRunError('NOT_FOUND', 'Rol bulunamadı', 404);
  }

  const nextPermissionKeys = await validatePermissionKeysInput(body.permissionKeys);

  const evaluation = await evaluateRolePermissionMutation({
    actorUserId,
    targetRoleId: roleId,
    nextPermissionKeys,
    reason: body.reason,
    confirmText: body.confirmText,
    dryRun: true
  });

  const dryRunResultId = generateDryRunResultId('role', roleId, nextPermissionKeys, actorUserId);
  saveDryRunResult({
    dryRunResultId,
    targetType: 'role',
    targetId: roleId,
    permissionKeys: nextPermissionKeys,
    actorUserId,
    evaluation
  });
  return buildDryRunResponse('role', roleId, evaluation, dryRunResultId);
}

async function dryRunPositionPermissions(actorUserId, positionId, body = {}) {
  if (!Number.isInteger(positionId) || positionId < 1) {
    throw new PermissionDryRunError('VALIDATION', 'Geçersiz pozisyon id', 400);
  }

  const positionRows = await query('SELECT id FROM positions WHERE id = :positionId LIMIT 1', {
    positionId
  });
  if (!positionRows.length) {
    throw new PermissionDryRunError('NOT_FOUND', 'Pozisyon bulunamadı', 404);
  }

  const nextPermissionKeys = await validatePermissionKeysInput(body.permissionKeys);

  const evaluation = await evaluatePositionPermissionMutation({
    actorUserId,
    targetPositionId: positionId,
    nextPermissionKeys,
    reason: body.reason,
    confirmText: body.confirmText,
    dryRun: true
  });

  const dryRunResultId = generateDryRunResultId(
    'position',
    positionId,
    nextPermissionKeys,
    actorUserId
  );
  saveDryRunResult({
    dryRunResultId,
    targetType: 'position',
    targetId: positionId,
    permissionKeys: nextPermissionKeys,
    actorUserId,
    evaluation
  });
  return buildDryRunResponse('position', positionId, evaluation, dryRunResultId);
}

async function dryRunUserPermissions(actorUserId, userId, body = {}) {
  if (!Number.isInteger(userId) || userId < 1) {
    throw new PermissionDryRunError('VALIDATION', 'Geçersiz kullanıcı id', 400);
  }

  const userRows = await query('SELECT id FROM users WHERE id = :userId LIMIT 1', { userId });
  if (!userRows.length) {
    throw new PermissionDryRunError('NOT_FOUND', 'Kullanıcı bulunamadı', 404);
  }

  const nextPermissionKeys = await validatePermissionKeysInput(body.permissionKeys);
  const { evaluateUserPermissionMutation } = require('./mutationSafetyService');

  const evaluation = await evaluateUserPermissionMutation({
    actorUserId,
    targetUserId: userId,
    nextPermissionKeys,
    dryRun: true
  });

  const dryRunResultId = generateDryRunResultId('user', userId, nextPermissionKeys, actorUserId);
  saveDryRunResult({
    dryRunResultId,
    targetType: 'user',
    targetId: userId,
    permissionKeys: nextPermissionKeys,
    actorUserId,
    evaluation
  });
  return buildDryRunResponse('user', userId, evaluation, dryRunResultId);
}

module.exports = {
  DRY_RUN_NOTE,
  DRY_RUN_TTL_MS,
  PermissionDryRunError,
  dryRunRolePermissions,
  dryRunPositionPermissions,
  dryRunUserPermissions,
  validatePermissionKeysInput
};
