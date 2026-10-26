'use strict';

const { query } = require('../config/db');

/** Sistem kritik izinler — tamamen kaldırılması engellenir (super_admin rolü). */
const CORE_CRITICAL_PERMISSION_KEYS = Object.freeze([
  'module.core',
  'core.home.view',
  'module.admin',
  'admin.users.view',
  'admin.users.manage',
  'admin.permissions.view',
  'admin.registry.view',
  'admin.migrations.view'
]);

/** super_admin rolü için ek zorunlu izinler. */
const EXTENDED_CRITICAL_PERMISSION_KEYS = Object.freeze([
  'admin.permissions.manage',
  'admin.registry.manage',
  'admin.hub.view'
]);

/** Admin panel erişimi için izlenen izinler (self-lockout). */
const ADMIN_ACCESS_PERMISSION_KEYS = Object.freeze([
  'module.admin',
  'admin.hub.view',
  'admin.permissions.manage',
  'admin.registry.manage'
]);

const CONFIRMATION_TEXT = 'ONAYLIYORUM';
const MIN_REASON_LENGTH = 10;

function getCriticalPermissionKeys() {
  return [...CORE_CRITICAL_PERMISSION_KEYS];
}

function getExtendedCriticalPermissionKeys() {
  return [...EXTENDED_CRITICAL_PERMISSION_KEYS];
}

function getAllCriticalPermissionKeys() {
  return [...CORE_CRITICAL_PERMISSION_KEYS, ...EXTENDED_CRITICAL_PERMISSION_KEYS];
}

function normalizePermissionKeys(keys) {
  if (!Array.isArray(keys)) return [];
  return [...new Set(keys.map((k) => String(k).trim()).filter(Boolean))].sort();
}

function hasAdminAccess(keys, isSuperAdmin = false) {
  if (isSuperAdmin) return true;
  const set = new Set(keys);
  return ADMIN_ACCESS_PERMISSION_KEYS.some((k) => set.has(k));
}

function missingKeys(required, provided) {
  const providedSet = new Set(provided);
  return required.filter((k) => !providedSet.has(k));
}

async function getRoleById(roleId) {
  const rows = await query('SELECT id, slug, name, is_system FROM roles WHERE id = :roleId LIMIT 1', {
    roleId
  });
  return rows[0] || null;
}

async function getPositionById(positionId) {
  const rows = await query(
    'SELECT id, code, name, is_active FROM positions WHERE id = :positionId LIMIT 1',
    { positionId }
  );
  return rows[0] || null;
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

async function getUserContext(userId) {
  const rows = await query(
    `SELECT u.id, u.username, u.is_active,
            r.id AS role_id, r.slug AS role_slug,
            e.position_id
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN employees e ON e.user_id = u.id AND e.is_active = 1
     WHERE u.id = :userId
     LIMIT 1`,
    { userId }
  );
  return rows[0] || null;
}

async function countActiveSuperAdmins(excludeUserId = null) {
  let sql = `
    SELECT COUNT(*) AS c
    FROM users u
    INNER JOIN roles r ON r.id = u.role_id
    WHERE r.slug = 'super_admin' AND u.is_active = 1
  `;
  const params = {};
  if (excludeUserId) {
    sql += ' AND u.id != :excludeUserId';
    params.excludeUserId = excludeUserId;
  }
  const rows = await query(sql, params);
  return Number(rows[0]?.c || 0);
}

async function countUsersByRoleId(roleId, activeOnly = true) {
  let sql = 'SELECT COUNT(*) AS c FROM users WHERE role_id = :roleId';
  if (activeOnly) sql += ' AND is_active = 1';
  const rows = await query(sql, { roleId });
  return Number(rows[0]?.c || 0);
}

async function countActiveSuperAdminsOnRole(roleId) {
  const rows = await query(
    `SELECT COUNT(*) AS c
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     WHERE u.role_id = :roleId AND u.is_active = 1 AND r.slug = 'super_admin'`,
    { roleId }
  );
  return Number(rows[0]?.c || 0);
}

async function listActiveUsersByPositionId(positionId) {
  return query(
    `SELECT u.id, u.username, u.is_active, r.id AS role_id, r.slug AS role_slug, e.position_id
     FROM employees e
     INNER JOIN users u ON u.id = e.user_id
     INNER JOIN roles r ON r.id = u.role_id
     WHERE e.position_id = :positionId AND e.is_active = 1 AND u.is_active = 1`,
    { positionId }
  );
}

/**
 * Etkin izin kümesi (permissionResolver sırası):
 * super_admin bypass → role → position → user
 */
async function computeEffectivePermissionKeys(userId, overrides = {}) {
  const ctx = await getUserContext(userId);
  if (!ctx || !ctx.is_active) {
    return { keys: [], isSuperAdmin: false, context: ctx };
  }

  if (ctx.role_slug === 'super_admin' && overrides.rolePermissionKeys === undefined) {
    const all = await query('SELECT perm_key FROM permissions ORDER BY perm_key');
    return {
      keys: all.map((r) => r.perm_key),
      isSuperAdmin: true,
      context: ctx
    };
  }

  const keys = new Set();

  const roleKeys =
    overrides.rolePermissionKeys !== undefined
      ? overrides.rolePermissionKeys
      : await getRolePermissionKeys(ctx.role_id);
  roleKeys.forEach((k) => keys.add(k));

  let positionKeys = [];
  if (overrides.positionPermissionKeys !== undefined) {
    positionKeys = overrides.positionPermissionKeys;
  } else if (ctx.position_id) {
    positionKeys = await getPositionPermissionKeys(ctx.position_id);
  }
  positionKeys.forEach((k) => keys.add(k));

  const userKeys =
    overrides.userPermissionKeys !== undefined
      ? overrides.userPermissionKeys
      : await getUserPermissionKeys(userId);
  userKeys.forEach((k) => keys.add(k));

  return {
    keys: [...keys].sort(),
    isSuperAdmin: false,
    context: ctx
  };
}

function buildEvaluationResult(base) {
  const allowed = !base.blocks.length;
  const requiresConfirmation =
    allowed &&
    (base.risks.length > 0 ||
      base.warnings.length > 0 ||
      base.criticalPermissionsAffected.length > 0 ||
      !base.dryRun);

  return {
    allowed,
    risks: base.risks,
    blocks: base.blocks,
    warnings: base.warnings,
    requiresConfirmation,
    criticalPermissionsAffected: base.criticalPermissionsAffected,
    affectedUsersCount: base.affectedUsersCount,
    affectedSuperAdminsCount: base.affectedSuperAdminsCount,
    dryRun: Boolean(base.dryRun)
  };
}

async function evaluateRolePermissionMutation(input = {}) {
  const actorUserId = input.actorUserId != null ? Number(input.actorUserId) : null;
  const targetRoleId = Number(input.targetRoleId);
  const nextPermissionKeys = normalizePermissionKeys(input.nextPermissionKeys);
  const dryRun = input.dryRun !== false;

  const blocks = [];
  const risks = [];
  const warnings = [];
  let criticalPermissionsAffected = [];

  if (!Number.isInteger(targetRoleId) || targetRoleId < 1) {
    blocks.push({ code: 'INVALID_TARGET', message: 'Geçersiz hedef rol' });
    return buildEvaluationResult({
      blocks,
      risks,
      warnings,
      criticalPermissionsAffected,
      affectedUsersCount: 0,
      affectedSuperAdminsCount: 0,
      dryRun
    });
  }

  const role = await getRoleById(targetRoleId);
  if (!role) {
    blocks.push({ code: 'INVALID_TARGET', message: 'Rol bulunamadı' });
    return buildEvaluationResult({
      blocks,
      risks,
      warnings,
      criticalPermissionsAffected,
      affectedUsersCount: 0,
      affectedSuperAdminsCount: 0,
      dryRun
    });
  }

  const currentPermissionKeys = await getRolePermissionKeys(targetRoleId);
  const removedKeys = currentPermissionKeys.filter((k) => !nextPermissionKeys.includes(k));
  criticalPermissionsAffected = removedKeys.filter((k) =>
    getAllCriticalPermissionKeys().includes(k)
  );

  const affectedUsersCount = await countUsersByRoleId(targetRoleId, true);
  const affectedSuperAdminsCount = await countActiveSuperAdminsOnRole(targetRoleId);

  if (role.slug === 'super_admin') {
    const requiredForSuperAdminRole = getAllCriticalPermissionKeys();
    const missingCritical = missingKeys(requiredForSuperAdminRole, nextPermissionKeys);
    if (missingCritical.length) {
      blocks.push({
        code: 'SUPER_ADMIN_CRITICAL_PERMISSIONS',
        message: 'super_admin rolünden kritik izinler kaldırılamaz',
        missingPermissions: missingCritical
      });
    }

    const activeSuperAdminCount = await countActiveSuperAdmins();
    if (activeSuperAdminCount < 1) {
      blocks.push({
        code: 'NO_ACTIVE_SUPER_ADMIN',
        message: 'Sistemde aktif super_admin kullanıcısı yok'
      });
    } else if (activeSuperAdminCount === 1 && missingCritical.length) {
      blocks.push({
        code: 'LAST_SUPER_ADMIN_LOCKOUT',
        message: 'Son aktif super_admin rolünün kritik izinleri kaldırılamaz'
      });
    } else if (missingCritical.length) {
      risks.push({
        code: 'SUPER_ADMIN_ROLE_CRITICAL_REMOVAL',
        message: 'super_admin rol izinleri değişiyor; kullanıcılar bypass ile etkilenmeyebilir'
      });
    }
  } else {
    const removedCritical = removedKeys.filter((k) => CORE_CRITICAL_PERMISSION_KEYS.includes(k));
    if (removedCritical.length) {
      warnings.push({
        code: 'CRITICAL_PERMISSION_REMOVED_FROM_ROLE',
        message: 'Rolden kritik izin kaldırılıyor',
        permissions: removedCritical
      });
    }
  }

  if (actorUserId) {
    const actorCtx = await getUserContext(actorUserId);
    if (actorCtx && actorCtx.role_id === targetRoleId && actorCtx.role_slug !== 'super_admin') {
      const before = await computeEffectivePermissionKeys(actorUserId);
      const after = await computeEffectivePermissionKeys(actorUserId, {
        rolePermissionKeys: nextPermissionKeys
      });

      const hadAdmin = hasAdminAccess(before.keys, before.isSuperAdmin);
      const hasAdminAfter = hasAdminAccess(after.keys, after.isSuperAdmin);

      if (hadAdmin && !hasAdminAfter) {
        blocks.push({
          code: 'ACTOR_SELF_LOCKOUT',
          message: 'İşlemi yapan kullanıcı kendi admin erişimini kaybedecek'
        });
      } else if (removedKeys.some((k) => ADMIN_ACCESS_PERMISSION_KEYS.includes(k))) {
        risks.push({
          code: 'ACTOR_PERMISSION_REDUCTION',
          message: 'İşlemi yapan kullanıcının rol izinleri azalıyor'
        });
      }
    }
  }

  const activeSuperAdminCount = await countActiveSuperAdmins();
  if (activeSuperAdminCount < 1) {
    const allCriticalCovered = await verifyGlobalCriticalCoverage({ roleId: targetRoleId, nextPermissionKeys });
    if (!allCriticalCovered.ok) {
      blocks.push({
        code: 'GLOBAL_CRITICAL_COVERAGE',
        message: 'Kritik izinler tüm sistemde en az bir aktif kullanıcıda kalmalı',
        missingPermissions: allCriticalCovered.missing
      });
    }
  }

  return buildEvaluationResult({
    blocks,
    risks,
    warnings,
    criticalPermissionsAffected,
    affectedUsersCount,
    affectedSuperAdminsCount,
    dryRun
  });
}

async function verifyGlobalCriticalCoverage({ roleId, nextPermissionKeys }) {
  const users = await query(
    `SELECT u.id
     FROM users u
     WHERE u.is_active = 1`
  );

  const held = new Set();
  for (const user of users) {
    const ctx = await getUserContext(user.id);
    if (!ctx) continue;

    let roleKeys;
    if (ctx.role_id === roleId) {
      roleKeys = nextPermissionKeys;
    } else {
      roleKeys = await getRolePermissionKeys(ctx.role_id);
    }

    const effective = await computeEffectivePermissionKeys(user.id, {
      rolePermissionKeys: ctx.role_id === roleId ? nextPermissionKeys : undefined
    });

    if (effective.isSuperAdmin) {
      getAllCriticalPermissionKeys().forEach((k) => held.add(k));
      continue;
    }

    effective.keys.forEach((k) => held.add(k));
  }

  const missing = CORE_CRITICAL_PERMISSION_KEYS.filter((k) => !held.has(k));
  return { ok: missing.length === 0, missing };
}

async function evaluatePositionPermissionMutation(input = {}) {
  const actorUserId = input.actorUserId != null ? Number(input.actorUserId) : null;
  const targetPositionId = Number(input.targetPositionId);
  const nextPermissionKeys = normalizePermissionKeys(input.nextPermissionKeys);
  const dryRun = input.dryRun !== false;

  const blocks = [];
  const risks = [];
  const warnings = [];
  let criticalPermissionsAffected = [];

  if (!Number.isInteger(targetPositionId) || targetPositionId < 1) {
    blocks.push({ code: 'INVALID_TARGET', message: 'Geçersiz hedef pozisyon' });
    return buildEvaluationResult({
      blocks,
      risks,
      warnings,
      criticalPermissionsAffected,
      affectedUsersCount: 0,
      affectedSuperAdminsCount: 0,
      dryRun
    });
  }

  const position = await getPositionById(targetPositionId);
  if (!position) {
    blocks.push({ code: 'INVALID_TARGET', message: 'Pozisyon bulunamadı' });
    return buildEvaluationResult({
      blocks,
      risks,
      warnings,
      criticalPermissionsAffected,
      affectedUsersCount: 0,
      affectedSuperAdminsCount: 0,
      dryRun
    });
  }

  const currentPermissionKeys = await getPositionPermissionKeys(targetPositionId);
  const removedKeys = currentPermissionKeys.filter((k) => !nextPermissionKeys.includes(k));
  criticalPermissionsAffected = removedKeys.filter((k) =>
    getAllCriticalPermissionKeys().includes(k)
  );

  const affectedUsers = await listActiveUsersByPositionId(targetPositionId);
  const affectedUsersCount = affectedUsers.length;
  const affectedSuperAdminsCount = affectedUsers.filter((u) => u.role_slug === 'super_admin').length;

  let lockoutUserCount = 0;

  for (const user of affectedUsers) {
    if (user.role_slug === 'super_admin') continue;

    const roleKeys = await getRolePermissionKeys(user.role_id);
    const before = await computeEffectivePermissionKeys(user.id);
    const after = await computeEffectivePermissionKeys(user.id, {
      positionPermissionKeys: nextPermissionKeys
    });

    const positionOnlyRemovals = removedKeys.filter((k) => !roleKeys.includes(k));
    if (!positionOnlyRemovals.length) {
      if (removedKeys.length) {
        warnings.push({
          code: 'POSITION_REMOVAL_COVERED_BY_ROLE',
          message: `Kullanıcı ${user.username}: kaldırılan pozisyon izinleri rolde mevcut`,
          userId: user.id
        });
      }
      continue;
    }

    const lostAdminAccess =
      hasAdminAccess(before.keys, before.isSuperAdmin) &&
      !hasAdminAccess(after.keys, after.isSuperAdmin);

    if (lostAdminAccess) {
      lockoutUserCount += 1;
      if (actorUserId && user.id === actorUserId) {
        blocks.push({
          code: 'ACTOR_SELF_LOCKOUT',
          message: 'İşlemi yapan kullanıcı pozisyon izni değişikliği ile admin erişimini kaybedecek'
        });
      } else {
        risks.push({
          code: 'USER_ADMIN_ACCESS_LOSS',
          message: `Kullanıcı ${user.username} admin erişimini kaybedebilir`,
          userId: user.id
        });
      }
    } else if (positionOnlyRemovals.length) {
      warnings.push({
        code: 'POSITION_PERMISSION_REDUCED',
        message: `Kullanıcı ${user.username}: pozisyon izinleri azalıyor (rol yedeklemesi yok)`,
        userId: user.id,
        permissions: positionOnlyRemovals
      });
    }
  }

  if (lockoutUserCount > 0 && !blocks.some((b) => b.code === 'ACTOR_SELF_LOCKOUT')) {
    risks.push({
      code: 'POSITION_MUTATION_LOCKOUT_RISK',
      message: `${lockoutUserCount} kullanıcı admin erişimi kaybı riski taşıyor`
    });
  }

  if (criticalPermissionsAffected.length) {
    warnings.push({
      code: 'CRITICAL_POSITION_PERMISSION_REMOVED',
      message: 'Pozisyondan kritik izin kaldırılıyor',
      permissions: criticalPermissionsAffected
    });
  }

  return buildEvaluationResult({
    blocks,
    risks,
    warnings,
    criticalPermissionsAffected,
    affectedUsersCount,
    affectedSuperAdminsCount,
    dryRun
  });
}

const MODULE_WIDE_PREFIX = /^module\./;

async function evaluateUserPermissionMutation(input = {}) {
  const actorUserId = input.actorUserId != null ? Number(input.actorUserId) : null;
  const targetUserId = Number(input.targetUserId);
  const nextPermissionKeys = normalizePermissionKeys(input.nextPermissionKeys);
  const dryRun = input.dryRun !== false;

  const blocks = [];
  const risks = [];
  const warnings = [];
  const criticalPermissionsAffected = [];

  if (!Number.isInteger(targetUserId) || targetUserId < 1) {
    blocks.push({ code: 'INVALID_TARGET', message: 'Geçersiz hedef kullanıcı' });
    return buildEvaluationResult({
      blocks,
      risks,
      warnings,
      criticalPermissionsAffected,
      affectedUsersCount: 0,
      affectedSuperAdminsCount: 0,
      dryRun
    });
  }

  const targetCtx = await getUserContext(targetUserId);
  if (!targetCtx) {
    blocks.push({ code: 'INVALID_TARGET', message: 'Kullanıcı bulunamadı' });
    return buildEvaluationResult({
      blocks,
      risks,
      warnings,
      criticalPermissionsAffected,
      affectedUsersCount: 0,
      affectedSuperAdminsCount: 0,
      dryRun
    });
  }

  if (targetCtx.role_slug === 'super_admin') {
    warnings.push({
      code: 'SUPER_ADMIN_USER_EXCEPTION',
      message: 'super_admin kullanıcıları bypass eder; istisna izinler etkisizdir'
    });
  }

  const currentPermissionKeys = await getUserPermissionKeys(targetUserId);
  const addedKeys = nextPermissionKeys.filter((k) => !currentPermissionKeys.includes(k));
  criticalPermissionsAffected.push(
    ...addedKeys.filter((k) => getAllCriticalPermissionKeys().includes(k))
  );

  for (const key of addedKeys) {
    if (MODULE_WIDE_PREFIX.test(key)) {
      warnings.push({
        code: 'MODULE_WIDE_USER_EXCEPTION',
        message: `Geniş modül yetkisi kullanıcı istisnası olarak veriliyor: ${key}`
      });
    }
  }

  if (actorUserId) {
    const actorEffective = await computeEffectivePermissionKeys(actorUserId);
    const actorKeySet = new Set(actorEffective.keys);

    if (!actorEffective.isSuperAdmin) {
      const unauthorizedGrants = addedKeys.filter((k) => !actorKeySet.has(k));
      if (unauthorizedGrants.length) {
        if (targetUserId === actorUserId) {
          blocks.push({
            code: 'SELF_ESCALATION',
            message: 'Kendi kullanıcı istisna yetkilerinizi yükseltemezsiniz',
            permissions: unauthorizedGrants
          });
        } else {
          blocks.push({
            code: 'ACTOR_ESCALATION',
            message: 'Sahip olmadığınız yetkileri kullanıcıya veremezsiniz',
            permissions: unauthorizedGrants
          });
        }
      }
    }

    if (targetUserId === actorUserId && targetCtx.role_slug !== 'super_admin') {
      const before = await computeEffectivePermissionKeys(actorUserId);
      const after = await computeEffectivePermissionKeys(actorUserId, {
        userPermissionKeys: nextPermissionKeys
      });
      const hadAdmin = hasAdminAccess(before.keys, before.isSuperAdmin);
      const hasAdminAfter = hasAdminAccess(after.keys, after.isSuperAdmin);
      if (hadAdmin && !hasAdminAfter) {
        blocks.push({
          code: 'ACTOR_SELF_LOCKOUT',
          message: 'Kendi kullanıcı istisna değişikliği admin erişiminizi kaldırabilir'
        });
      }
    }
  }

  if (criticalPermissionsAffected.length) {
    risks.push({
      code: 'CRITICAL_USER_EXCEPTION',
      message: 'Kullanıcı istisnasına kritik izin ekleniyor',
      permissions: criticalPermissionsAffected
    });
  }

  warnings.push({
    code: 'USER_EXCEPTION_PREFERRED_ROLE',
    message: 'Tercih edilen yöntem rol/pozisyondur; kullanıcı yetkisi yalnızca istisna içindir'
  });

  return buildEvaluationResult({
    blocks,
    risks,
    warnings,
    criticalPermissionsAffected,
    affectedUsersCount: 1,
    affectedSuperAdminsCount: targetCtx.role_slug === 'super_admin' ? 1 : 0,
    dryRun
  });
}

/**
 * Riskli mutasyonlarda onay doğrulaması.
 * dryRunResultId eşleşmesi Gate 2B.7B commit aşamasında zorunlu olacak.
 */
function validateConfirmation(input = {}) {
  const errors = [];
  const requiresConfirmation = Boolean(input.requiresConfirmation);

  if (!requiresConfirmation) {
    return { valid: true, errors: [] };
  }

  const confirmText = String(input.confirmText || '').trim();
  const reason = String(input.reason || '').trim();

  if (confirmText !== CONFIRMATION_TEXT) {
    errors.push({ code: 'CONFIRMATION_REQUIRED', message: `confirmText "${CONFIRMATION_TEXT}" olmalı` });
  }

  if (!reason || reason.length < MIN_REASON_LENGTH) {
    errors.push({ code: 'REASON_REQUIRED', message: `reason en az ${MIN_REASON_LENGTH} karakter olmalı` });
  }

  if (input.dryRunResultId != null && input.expectedDryRunResultId != null) {
    if (String(input.dryRunResultId) !== String(input.expectedDryRunResultId)) {
      errors.push({ code: 'DRY_RUN_MISMATCH', message: 'dryRunResultId eşleşmiyor' });
    }
  }

  return { valid: errors.length === 0, errors };
}

const SENSITIVE_AUDIT_KEYS = /password|password_hash|passwordHash/i;

function stripSensitiveFields(value) {
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stripSensitiveFields);

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_AUDIT_KEYS.test(key)) continue;
    out[key] = stripSensitiveFields(val);
  }
  return out;
}

function buildMutationAuditPayload(input = {}) {
  const payload = stripSensitiveFields({
    actorUserId: input.actorUserId ?? null,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    changedFields: input.changedFields ?? [],
    before: input.before ?? null,
    after: input.after ?? null,
    reason: input.reason ?? null,
    risks: input.risks ?? [],
    blocks: input.blocks ?? [],
    dryRunResultId: input.dryRunResultId ?? null,
    mutationType: input.mutationType ?? null
  });

  return payload;
}

module.exports = {
  CORE_CRITICAL_PERMISSION_KEYS,
  EXTENDED_CRITICAL_PERMISSION_KEYS,
  ADMIN_ACCESS_PERMISSION_KEYS,
  CONFIRMATION_TEXT,
  MIN_REASON_LENGTH,
  getCriticalPermissionKeys,
  getExtendedCriticalPermissionKeys,
  getAllCriticalPermissionKeys,
  normalizePermissionKeys,
  hasAdminAccess,
  evaluateRolePermissionMutation,
  evaluatePositionPermissionMutation,
  evaluateUserPermissionMutation,
  validateConfirmation,
  buildMutationAuditPayload,
  computeEffectivePermissionKeys,
  countActiveSuperAdmins
};
