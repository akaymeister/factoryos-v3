'use strict';

/**
 * Gate 2B.7A — mutationSafetyService permission mutasyon güvenlik testleri.
 * DB'ye kalıcı yazım yapmaz; geçici test verisi finally ile geri yüklenir.
 */
require('dotenv').config();
const bcrypt = require('bcrypt');
const { getPool } = require('../backend/config/db');
const {
  getCriticalPermissionKeys,
  getAllCriticalPermissionKeys,
  evaluateRolePermissionMutation,
  evaluatePositionPermissionMutation,
  validateConfirmation,
  buildMutationAuditPayload,
  CONFIRMATION_TEXT
} = require('../backend/services/mutationSafetyService');

const TAG = '[test:gate2b7-permission-mutation-safety]';
const TEST_ROLE_SLUG = 'gate2b7_test_role';
const TEST_POS_CODE = 'gate2b7_test_pos';
const TEST_USER = 'gate2b7_test_actor';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function assert(condition, msg) {
  if (!condition) {
    fail(msg);
    return false;
  }
  pass(msg);
  return true;
}

async function getRoleId(conn, slug) {
  const [rows] = await conn.query('SELECT id FROM roles WHERE slug = ? LIMIT 1', [slug]);
  return rows[0]?.id ?? null;
}

async function getRolePermKeys(conn, roleId) {
  const [rows] = await conn.query(
    `SELECT p.perm_key FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ? ORDER BY p.perm_key`,
    [roleId]
  );
  return rows.map((r) => r.perm_key);
}

async function setRolePermissions(conn, roleId, permKeys) {
  await conn.query('DELETE FROM role_permissions WHERE role_id = ?', [roleId]);
  for (const key of permKeys) {
    const [rows] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [key]);
    if (!rows.length) throw new Error(`İzin bulunamadı: ${key}`);
    await conn.query('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
      roleId,
      rows[0].id
    ]);
  }
}

async function ensureTestRole(conn) {
  await conn.query(
    `INSERT INTO roles (slug, name, is_system) VALUES (?, 'Gate 2B.7 Test Role', 0)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
    [TEST_ROLE_SLUG]
  );
  return getRoleId(conn, TEST_ROLE_SLUG);
}

async function ensureTestPosition(conn) {
  await conn.query(
    `INSERT INTO positions (code, name, is_active) VALUES (?, 'Gate 2B.7 Test Position', 1)
     ON DUPLICATE KEY UPDATE name = VALUES(name), is_active = 1`,
    [TEST_POS_CODE]
  );
  const [rows] = await conn.query('SELECT id FROM positions WHERE code = ? LIMIT 1', [TEST_POS_CODE]);
  return rows[0].id;
}

async function setPositionPermissions(conn, positionId, permKeys) {
  await conn.query('DELETE FROM position_permissions WHERE position_id = ?', [positionId]);
  for (const key of permKeys) {
    const [rows] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [key]);
    if (!rows.length) throw new Error(`İzin bulunamadı: ${key}`);
    await conn.query(
      'INSERT IGNORE INTO position_permissions (position_id, permission_id) VALUES (?, ?)',
      [positionId, rows[0].id]
    );
  }
}

async function getPositionPermKeys(conn, positionId) {
  const [rows] = await conn.query(
    `SELECT p.perm_key FROM position_permissions pp
     INNER JOIN permissions p ON p.id = pp.permission_id
     WHERE pp.position_id = ? ORDER BY p.perm_key`,
    [positionId]
  );
  return rows.map((r) => r.perm_key);
}

async function ensureTestActor(conn, roleId, positionId) {
  const passwordHash = await bcrypt.hash('1234', 12);
  await conn.query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active)
     VALUES (?, 'gate2b7@factoryos.local', ?, 'Gate 2B.7 Actor', ?, 'tr', 1)
     ON DUPLICATE KEY UPDATE role_id = VALUES(role_id), is_active = 1`,
    [TEST_USER, passwordHash, roleId]
  );
  const [rows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [TEST_USER]);
  const userId = rows[0].id;
  await conn.query(
    `INSERT INTO employees (user_id, position_id, full_name, is_active)
     VALUES (?, ?, 'Gate 2B.7 Actor', 1)
     ON DUPLICATE KEY UPDATE position_id = VALUES(position_id), is_active = 1`,
    [userId, positionId]
  );
  return userId;
}

async function deleteTestActor(conn) {
  const [rows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [TEST_USER]);
  if (!rows.length) return;
  const userId = rows[0].id;
  await conn.query('DELETE FROM employees WHERE user_id = ?', [userId]);
  await conn.query('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
  await conn.query('DELETE FROM users WHERE id = ?', [userId]);
}

function hasSensitiveLeak(obj) {
  const json = JSON.stringify(obj);
  return /password_hash|passwordHash|"password"\s*:/i.test(json);
}

async function main() {
  const pool = getPool();
  const conn = await pool.getConnection();

  const backups = {
    testRolePerms: null,
    testPosPerms: null,
    superAdminPerms: null,
    testRoleId: null,
    testPosId: null,
    testActorId: null,
    superAdminRoleId: null
  };

  try {
    const critical = getCriticalPermissionKeys();
    const allCritical = getAllCriticalPermissionKeys();
    if (
      assert(critical.length === 8, 'kritik permission listesi 8 anahtar döndürüyor') &&
      assert(critical.includes('module.admin'), 'module.admin kritik listede') &&
      assert(critical.includes('admin.users.manage'), 'admin.users.manage kritik listede')
    ) {
      pass(`kritik liste: ${critical.join(', ')}`);
    }

    backups.superAdminRoleId = await getRoleId(conn, 'super_admin');
    if (!backups.superAdminRoleId) {
      fail('super_admin rolü bulunamadı');
      process.exit(1);
    }

    backups.superAdminPerms = await getRolePermKeys(conn, backups.superAdminRoleId);

    backups.testRoleId = await ensureTestRole(conn);
    backups.testPosId = await ensureTestPosition(conn);
    backups.testRolePerms = await getRolePermKeys(conn, backups.testRoleId);
    backups.testPosPerms = await getPositionPermKeys(conn, backups.testPosId);

    const superAdminCurrent = await getRolePermKeys(conn, backups.superAdminRoleId);
    const stripAllCritical = superAdminCurrent.filter((k) => !allCritical.includes(k));

    const superAdminBlock = await evaluateRolePermissionMutation({
      actorUserId: null,
      targetRoleId: backups.superAdminRoleId,
      nextPermissionKeys: stripAllCritical,
      dryRun: true
    });

    if (
      assert(!superAdminBlock.allowed, 'super_admin kritik izin kaldırma blocked') &&
      assert(
        superAdminBlock.blocks.some((b) => b.code === 'SUPER_ADMIN_CRITICAL_PERMISSIONS'),
        'SUPER_ADMIN_CRITICAL_PERMISSIONS block kodu'
      )
    ) {
      pass('super_admin role mutation safety');
    }

    const lastSaBlock = await evaluateRolePermissionMutation({
      actorUserId: null,
      targetRoleId: backups.superAdminRoleId,
      nextPermissionKeys: superAdminCurrent.filter((k) => k !== 'admin.users.manage'),
      dryRun: true
    });

    assert(
      !lastSaBlock.allowed &&
        (lastSaBlock.blocks.some((b) => b.code === 'LAST_SUPER_ADMIN_LOCKOUT') ||
          lastSaBlock.blocks.some((b) => b.code === 'SUPER_ADMIN_CRITICAL_PERMISSIONS')),
      'son aktif super_admin kritik izin kaldırma blocked'
    );

    const actorAdminPerms = [
      'module.core',
      'core.home.view',
      'module.admin',
      'admin.hub.view',
      'admin.permissions.manage',
      'admin.permissions.view'
    ];
    await setRolePermissions(conn, backups.testRoleId, actorAdminPerms);
    await setPositionPermissions(conn, backups.testPosId, []);
    backups.testActorId = await ensureTestActor(conn, backups.testRoleId, backups.testPosId);

    const selfLockout = await evaluateRolePermissionMutation({
      actorUserId: backups.testActorId,
      targetRoleId: backups.testRoleId,
      nextPermissionKeys: ['module.core', 'core.home.view'],
      dryRun: true
    });

    assert(
      !selfLockout.allowed && selfLockout.blocks.some((b) => b.code === 'ACTOR_SELF_LOCKOUT'),
      'actor kendi admin erişimini kaybettiren rol mutasyonu blocked'
    );

    const safeRoleChange = await evaluateRolePermissionMutation({
      actorUserId: backups.testActorId,
      targetRoleId: backups.testRoleId,
      nextPermissionKeys: [...actorAdminPerms, 'admin.registry.view'],
      dryRun: true
    });

    assert(safeRoleChange.allowed, 'güvenli rol permission ekleme allowed');

    await setRolePermissions(conn, backups.testRoleId, ['module.core', 'core.home.view']);
    await setPositionPermissions(conn, backups.testPosId, [
      'admin.registry.view',
      'module.admin',
      'admin.hub.view',
      'admin.permissions.manage'
    ]);

    const posRoleCovered = await evaluatePositionPermissionMutation({
      actorUserId: null,
      targetPositionId: backups.testPosId,
      nextPermissionKeys: ['module.admin', 'admin.hub.view', 'admin.permissions.manage'],
      dryRun: true
    });

    assert(
      posRoleCovered.allowed &&
        !posRoleCovered.blocks.some((b) => b.code === 'ACTOR_SELF_LOCKOUT'),
      'pozisyon izni kaldırma (rol yedeklemesi yok ama admin erişimi korunuyor) — registry.view kaldırıldı'
    );

    await setRolePermissions(conn, backups.testRoleId, ['module.core', 'core.home.view']);
    await setPositionPermissions(conn, backups.testPosId, [
      'module.admin',
      'admin.hub.view',
      'admin.permissions.manage'
    ]);

    const posActorLockout = await evaluatePositionPermissionMutation({
      actorUserId: backups.testActorId,
      targetPositionId: backups.testPosId,
      nextPermissionKeys: ['module.core'],
      dryRun: true
    });

    assert(
      !posActorLockout.allowed &&
        posActorLockout.blocks.some((b) => b.code === 'ACTOR_SELF_LOCKOUT'),
      'pozisyon mutasyonu actor admin erişim kaybı blocked'
    );

    const roleWithRegistry = ['module.core', 'core.home.view', 'admin.registry.view'];
    await setRolePermissions(conn, backups.testRoleId, roleWithRegistry);
    await setPositionPermissions(conn, backups.testPosId, ['admin.registry.view', 'module.admin']);

    const posCoveredByRole = await evaluatePositionPermissionMutation({
      actorUserId: backups.testActorId,
      targetPositionId: backups.testPosId,
      nextPermissionKeys: ['module.admin'],
      dryRun: true
    });

    assert(
      posCoveredByRole.allowed &&
        !posCoveredByRole.blocks.some((b) => b.code === 'ACTOR_SELF_LOCKOUT'),
      'pozisyon admin.registry.view kaldırıldı; rol yedeklemesi var — lockout yok'
    );

    const riskyEval = await evaluateRolePermissionMutation({
      actorUserId: backups.testActorId,
      targetRoleId: backups.testRoleId,
      nextPermissionKeys: [...roleWithRegistry, 'admin.users.view'],
      dryRun: false
    });

    assert(riskyEval.requiresConfirmation, 'riskli işlem requiresConfirmation döndürüyor');

    const noConfirm = validateConfirmation({
      requiresConfirmation: true,
      confirmText: 'yanlis',
      reason: 'kisa'
    });
    assert(!noConfirm.valid, 'confirmation olmadan geçersiz');

    const okConfirm = validateConfirmation({
      requiresConfirmation: true,
      confirmText: CONFIRMATION_TEXT,
      reason: 'Gate 2B.7A test onayı'
    });
    assert(okConfirm.valid, 'geçerli confirmation kabul');

    const audit = buildMutationAuditPayload({
      actorUserId: backups.testActorId,
      targetType: 'role',
      targetId: backups.testRoleId,
      changedFields: ['permissionKeys'],
      before: { permissionKeys: ['a'], password: 'secret', password_hash: 'x' },
      after: { permissionKeys: ['b'] },
      reason: 'test',
      risks: [],
      blocks: []
    });

    if (hasSensitiveLeak(audit)) {
      fail('audit payload password/hash sızıntısı');
    } else {
      pass('audit payload şifre/hash içermiyor');
    }
  } catch (err) {
    console.error(`${TAG} Hata:`, err.message);
    failed += 1;
  } finally {
    try {
      if (backups.testRoleId != null && backups.testRolePerms != null) {
        await setRolePermissions(conn, backups.testRoleId, backups.testRolePerms);
      }
      if (backups.testPosId != null && backups.testPosPerms != null) {
        await setPositionPermissions(conn, backups.testPosId, backups.testPosPerms);
      }
      if (backups.superAdminRoleId != null && backups.superAdminPerms != null) {
        await setRolePermissions(conn, backups.superAdminRoleId, backups.superAdminPerms);
      }
      await deleteTestActor(conn);
      console.log(`${TAG} Yedekler geri yüklendi, test actor silindi`);
    } catch (restoreErr) {
      console.error(`${TAG} GERİ YÜKLEME HATASI:`, restoreErr.message);
      failed += 1;
    }

    conn.release();
    await pool.end();
  }

  if (failed > 0) {
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti.`);
  process.exit(0);
}

main();
