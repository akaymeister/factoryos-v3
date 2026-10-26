'use strict';

const { withTransaction, query } = require('../config/db');
const { logActivity } = require('./activityLogService');
const {
  evaluateRolePermissionMutation,
  evaluatePositionPermissionMutation,
  evaluateUserPermissionMutation,
  validateConfirmation,
  buildMutationAuditPayload
} = require('./mutationSafetyService');
const {
  validatePermissionKeysInput,
  PermissionDryRunError
} = require('./permissionDryRunService');
const { validateDryRunForCommit, consumeDryRunResult } = require('./dryRunResultStore');

class PermissionCommitError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function getRolePermissionKeys(roleId) {
  const rows = await query(
    `SELECT p.perm_key
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = :roleId
     ORDER BY p.perm_key`,
    { roleId }
  );
  return rows.map((r) => r.perm_key);
}

async function getPositionPermissionKeys(positionId) {
  const rows = await query(
    `SELECT p.perm_key
     FROM position_permissions pp
     INNER JOIN permissions p ON p.id = pp.permission_id
     WHERE pp.position_id = :positionId
     ORDER BY p.perm_key`,
    { positionId }
  );
  return rows.map((r) => r.perm_key);
}

async function applyRolePermissions(conn, roleId, permissionKeys) {
  await conn.query('DELETE FROM role_permissions WHERE role_id = ?', [roleId]);
  for (const key of permissionKeys) {
    const [perms] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [key]);
    if (!perms.length) {
      throw new PermissionCommitError('INVALID_PERMISSION_KEYS', `Geçersiz permission key: ${key}`, 400);
    }
    await conn.query('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
      roleId,
      perms[0].id
    ]);
  }
}

async function applyPositionPermissions(conn, positionId, permissionKeys) {
  await conn.query('DELETE FROM position_permissions WHERE position_id = ?', [positionId]);
  for (const key of permissionKeys) {
    const [perms] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [key]);
    if (!perms.length) {
      throw new PermissionCommitError('INVALID_PERMISSION_KEYS', `Geçersiz permission key: ${key}`, 400);
    }
    await conn.query('INSERT INTO position_permissions (position_id, permission_id) VALUES (?, ?)', [
      positionId,
      perms[0].id
    ]);
  }
}

async function logBlockedMutation({
  actorUserId,
  targetType,
  targetId,
  evaluation,
  reason,
  dryRunResultId,
  ipAddress
}) {
  const metadata = buildMutationAuditPayload({
    actorUserId,
    targetType,
    targetId,
    changedFields: ['permissionKeys'],
    reason: reason || null,
    risks: evaluation.risks,
    blocks: evaluation.blocks,
    dryRunResultId: dryRunResultId || null,
    mutationType: 'PERMISSION_MUTATION_BLOCKED'
  });

  await logActivity({
    userId: actorUserId,
    action: 'PERMISSION_MUTATION_BLOCKED',
    entityType: targetType,
    entityId: String(targetId),
    moduleKey: 'admin',
    summary: `Permission mutasyonu engellendi (${targetType} #${targetId})`,
    metadata,
    ipAddress
  });
}

function throwConfirmationErrors(confirmation) {
  const first = confirmation.errors[0];
  throw new PermissionCommitError(first.code, first.message, 400, { errors: confirmation.errors });
}

function assertDryRunBinding(actorUserId, targetType, targetId, permissionKeys, body) {
  const validation = validateDryRunForCommit({
    dryRunResultId: body.dryRunResultId,
    targetType,
    targetId,
    permissionKeys,
    actorUserId
  });
  if (!validation.valid) {
    throw new PermissionCommitError(validation.code, validation.message, 400);
  }
  consumeDryRunResult(body.dryRunResultId);
  return validation.entry;
}

async function applyUserPermissions(conn, userId, permissionKeys, actorUserId, reason) {
  await conn.query('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
  for (const key of permissionKeys) {
    const [perms] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [key]);
    if (!perms.length) {
      throw new PermissionCommitError('INVALID_PERMISSION_KEYS', `Geçersiz permission key: ${key}`, 400);
    }
    await conn.query(
      `INSERT INTO user_permissions (user_id, permission_id, granted_by, reason)
       VALUES (?, ?, ?, ?)`,
      [userId, perms[0].id, actorUserId, reason]
    );
  }
}

async function getUserPermissionKeys(userId) {
  const rows = await query(
    `SELECT p.perm_key
     FROM user_permissions up
     INNER JOIN permissions p ON p.id = up.permission_id
     WHERE up.user_id = :userId
     ORDER BY p.perm_key`,
    { userId }
  );
  return rows.map((r) => r.perm_key);
}

async function commitRolePermissions(actorUserId, roleId, body = {}, meta = {}) {
  if (!Number.isInteger(roleId) || roleId < 1) {
    throw new PermissionCommitError('VALIDATION', 'Geçersiz rol id', 400);
  }

  const roleRows = await query('SELECT id, slug FROM roles WHERE id = :roleId LIMIT 1', { roleId });
  if (!roleRows.length) {
    throw new PermissionCommitError('NOT_FOUND', 'Rol bulunamadı', 404);
  }

  let nextPermissionKeys;
  try {
    nextPermissionKeys = await validatePermissionKeysInput(body.permissionKeys);
  } catch (err) {
    if (err instanceof PermissionDryRunError) {
      throw new PermissionCommitError(err.code, err.message, err.status, err.details);
    }
    throw err;
  }

  assertDryRunBinding(actorUserId, 'role', roleId, nextPermissionKeys, body);

  const beforePermissionKeys = await getRolePermissionKeys(roleId);

  const evaluation = await evaluateRolePermissionMutation({
    actorUserId,
    targetRoleId: roleId,
    nextPermissionKeys,
    reason: body.reason,
    confirmText: body.confirmText,
    dryRun: false
  });

  if (!evaluation.allowed) {
    await logBlockedMutation({
      actorUserId,
      targetType: 'role',
      targetId: roleId,
      evaluation,
      reason: body.reason,
      dryRunResultId: body.dryRunResultId,
      ipAddress: meta.ipAddress
    });
    throw new PermissionCommitError(
      'PERMISSION_MUTATION_BLOCKED',
      'Permission mutasyonu güvenlik kuralları nedeniyle engellendi',
      403,
      { blocks: evaluation.blocks, risks: evaluation.risks, warnings: evaluation.warnings }
    );
  }

  const confirmation = validateConfirmation({
    requiresConfirmation: evaluation.requiresConfirmation,
    confirmText: body.confirmText,
    reason: body.reason
  });

  if (!confirmation.valid) {
    throwConfirmationErrors(confirmation);
  }

  await withTransaction(async (conn) => {
    await applyRolePermissions(conn, roleId, nextPermissionKeys);
  });

  const auditMetadata = buildMutationAuditPayload({
    actorUserId,
    targetType: 'role',
    targetId: roleId,
    changedFields: ['permissionKeys'],
    before: { permissionKeys: beforePermissionKeys },
    after: { permissionKeys: nextPermissionKeys },
    reason: body.reason,
    risks: evaluation.risks,
    warnings: evaluation.warnings,
    dryRunResultId: body.dryRunResultId || null,
    mutationType: 'ROLE_PERMISSIONS_UPDATED'
  });

  await logActivity({
    userId: actorUserId,
    action: 'ROLE_PERMISSIONS_UPDATED',
    entityType: 'role',
    entityId: String(roleId),
    moduleKey: 'admin',
    summary: `Rol izinleri güncellendi (#${roleId})`,
    metadata: auditMetadata,
    ipAddress: meta.ipAddress
  });

  return {
    ok: true,
    committed: true,
    targetType: 'role',
    targetId: roleId,
    permissionKeys: nextPermissionKeys,
    dryRunResultId: body.dryRunResultId || null,
    beforePermissionKeys,
    afterPermissionKeys: nextPermissionKeys,
    risks: evaluation.risks,
    warnings: evaluation.warnings
  };
}

async function commitPositionPermissions(actorUserId, positionId, body = {}, meta = {}) {
  if (!Number.isInteger(positionId) || positionId < 1) {
    throw new PermissionCommitError('VALIDATION', 'Geçersiz pozisyon id', 400);
  }

  const positionRows = await query('SELECT id FROM positions WHERE id = :positionId LIMIT 1', {
    positionId
  });
  if (!positionRows.length) {
    throw new PermissionCommitError('NOT_FOUND', 'Pozisyon bulunamadı', 404);
  }

  let nextPermissionKeys;
  try {
    nextPermissionKeys = await validatePermissionKeysInput(body.permissionKeys);
  } catch (err) {
    if (err instanceof PermissionDryRunError) {
      throw new PermissionCommitError(err.code, err.message, err.status, err.details);
    }
    throw err;
  }

  assertDryRunBinding(actorUserId, 'position', positionId, nextPermissionKeys, body);

  const beforePermissionKeys = await getPositionPermissionKeys(positionId);

  const evaluation = await evaluatePositionPermissionMutation({
    actorUserId,
    targetPositionId: positionId,
    nextPermissionKeys,
    reason: body.reason,
    confirmText: body.confirmText,
    dryRun: false
  });

  if (!evaluation.allowed) {
    await logBlockedMutation({
      actorUserId,
      targetType: 'position',
      targetId: positionId,
      evaluation,
      reason: body.reason,
      dryRunResultId: body.dryRunResultId,
      ipAddress: meta.ipAddress
    });
    throw new PermissionCommitError(
      'PERMISSION_MUTATION_BLOCKED',
      'Permission mutasyonu güvenlik kuralları nedeniyle engellendi',
      403,
      { blocks: evaluation.blocks, risks: evaluation.risks, warnings: evaluation.warnings }
    );
  }

  const confirmation = validateConfirmation({
    requiresConfirmation: evaluation.requiresConfirmation,
    confirmText: body.confirmText,
    reason: body.reason
  });

  if (!confirmation.valid) {
    throwConfirmationErrors(confirmation);
  }

  await withTransaction(async (conn) => {
    await applyPositionPermissions(conn, positionId, nextPermissionKeys);
  });

  const auditMetadata = buildMutationAuditPayload({
    actorUserId,
    targetType: 'position',
    targetId: positionId,
    changedFields: ['permissionKeys'],
    before: { permissionKeys: beforePermissionKeys },
    after: { permissionKeys: nextPermissionKeys },
    reason: body.reason,
    risks: evaluation.risks,
    warnings: evaluation.warnings,
    dryRunResultId: body.dryRunResultId || null,
    mutationType: 'POSITION_PERMISSIONS_UPDATED'
  });

  await logActivity({
    userId: actorUserId,
    action: 'POSITION_PERMISSIONS_UPDATED',
    entityType: 'position',
    entityId: String(positionId),
    moduleKey: 'admin',
    summary: `Pozisyon izinleri güncellendi (#${positionId})`,
    metadata: auditMetadata,
    ipAddress: meta.ipAddress
  });

  return {
    ok: true,
    committed: true,
    targetType: 'position',
    targetId: positionId,
    permissionKeys: nextPermissionKeys,
    dryRunResultId: body.dryRunResultId || null,
    beforePermissionKeys,
    afterPermissionKeys: nextPermissionKeys,
    risks: evaluation.risks,
    warnings: evaluation.warnings
  };
}

async function commitUserPermissions(actorUserId, userId, body = {}, meta = {}) {
  if (!Number.isInteger(userId) || userId < 1) {
    throw new PermissionCommitError('VALIDATION', 'Geçersiz kullanıcı id', 400);
  }

  const userRows = await query(
    `SELECT u.id, u.username, r.slug AS role_slug
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.id = :userId LIMIT 1`,
    { userId }
  );
  if (!userRows.length) {
    throw new PermissionCommitError('NOT_FOUND', 'Kullanıcı bulunamadı', 404);
  }

  const reason = String(body.reason || '').trim();
  if (!reason || reason.length < 10) {
    throw new PermissionCommitError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  let nextPermissionKeys;
  try {
    nextPermissionKeys = await validatePermissionKeysInput(body.permissionKeys);
  } catch (err) {
    if (err instanceof PermissionDryRunError) {
      throw new PermissionCommitError(err.code, err.message, err.status, err.details);
    }
    throw err;
  }

  assertDryRunBinding(actorUserId, 'user', userId, nextPermissionKeys, body);

  const beforePermissionKeys = await getUserPermissionKeys(userId);

  const evaluation = await evaluateUserPermissionMutation({
    actorUserId,
    targetUserId: userId,
    nextPermissionKeys,
    dryRun: false
  });

  if (!evaluation.allowed) {
    await logBlockedMutation({
      actorUserId,
      targetType: 'user',
      targetId: userId,
      evaluation,
      reason: body.reason,
      dryRunResultId: body.dryRunResultId,
      ipAddress: meta.ipAddress
    });
    throw new PermissionCommitError(
      'PERMISSION_MUTATION_BLOCKED',
      'Kullanıcı istisna yetkisi güvenlik kuralları nedeniyle engellendi',
      403,
      { blocks: evaluation.blocks, risks: evaluation.risks, warnings: evaluation.warnings }
    );
  }

  const confirmation = validateConfirmation({
    requiresConfirmation: evaluation.requiresConfirmation,
    confirmText: body.confirmText,
    reason: body.reason
  });

  if (!confirmation.valid) {
    throwConfirmationErrors(confirmation);
  }

  await withTransaction(async (conn) => {
    await applyUserPermissions(conn, userId, nextPermissionKeys, actorUserId, reason);
  });

  const auditMetadata = buildMutationAuditPayload({
    actorUserId,
    targetType: 'user',
    targetId: userId,
    changedFields: ['permissionKeys'],
    before: { permissionKeys: beforePermissionKeys },
    after: { permissionKeys: nextPermissionKeys },
    reason: body.reason,
    risks: evaluation.risks,
    warnings: evaluation.warnings,
    dryRunResultId: body.dryRunResultId || null,
    mutationType: 'USER_PERMISSIONS_UPDATED'
  });

  await logActivity({
    userId: actorUserId,
    action: 'USER_PERMISSIONS_UPDATED',
    entityType: 'user',
    entityId: String(userId),
    moduleKey: 'admin',
    summary: `Kullanıcı istisna izinleri güncellendi (#${userId})`,
    metadata: auditMetadata,
    ipAddress: meta.ipAddress
  });

  return {
    ok: true,
    committed: true,
    targetType: 'user',
    targetId: userId,
    permissionKeys: nextPermissionKeys,
    dryRunResultId: body.dryRunResultId || null,
    beforePermissionKeys,
    afterPermissionKeys: nextPermissionKeys,
    risks: evaluation.risks,
    warnings: evaluation.warnings
  };
}

module.exports = {
  PermissionCommitError,
  commitRolePermissions,
  commitPositionPermissions,
  commitUserPermissions,
  getRolePermissionKeys,
  getPositionPermissionKeys,
  getUserPermissionKeys
};
