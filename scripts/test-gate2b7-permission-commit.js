'use strict';

/**
 * Gate 2B.7C — permission commit endpoint, confirmation, audit ve restore testleri.
 */
require('dotenv').config();
const bcrypt = require('bcrypt');
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');
const { CONFIRMATION_TEXT } = require('../backend/services/mutationSafetyService');
const { getAllCriticalPermissionKeys } = require('../backend/services/mutationSafetyService');

const TAG = '[test:gate2b7-permission-commit]';
const TEST_ROLE_SLUG = 'gate2b7c_commit_role';
const TEST_POS_CODE = 'gate2b7c_commit_pos';
const TEST_MANAGER_USER = 'gate2b7c_manager';
const TEST_ACTOR_USER = 'gate2b7c_actor';
const REASON = 'Gate 2B.7C commit test onayı';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function hasSensitiveLeak(obj) {
  const json = JSON.stringify(obj);
  return /password_hash|passwordHash|"password"\s*:/i.test(json);
}

async function snapshotPermissionTables(conn) {
  const [rolePermissions] = await conn.query(
    'SELECT role_id, permission_id FROM role_permissions ORDER BY role_id, permission_id'
  );
  const [positionPermissions] = await conn.query(
    'SELECT position_id, permission_id FROM position_permissions ORDER BY position_id, permission_id'
  );
  return { rolePermissions, positionPermissions };
}

async function restorePermissionTables(conn, snapshot) {
  await conn.query('DELETE FROM role_permissions');
  await conn.query('DELETE FROM position_permissions');
  for (const row of snapshot.rolePermissions) {
    await conn.query('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
      row.role_id,
      row.permission_id
    ]);
  }
  for (const row of snapshot.positionPermissions) {
    await conn.query('INSERT INTO position_permissions (position_id, permission_id) VALUES (?, ?)', [
      row.position_id,
      row.permission_id
    ]);
  }
}

async function ensureRole(conn, slug, name) {
  await conn.query(
    `INSERT INTO roles (slug, name, is_system) VALUES (?, ?, 0)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
    [slug, name]
  );
  const [rows] = await conn.query('SELECT id FROM roles WHERE slug = ? LIMIT 1', [slug]);
  return rows[0].id;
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

async function ensurePosition(conn, code, name) {
  await conn.query(
    `INSERT INTO positions (code, name, is_active) VALUES (?, ?, 1)
     ON DUPLICATE KEY UPDATE name = VALUES(name), is_active = 1`,
    [code, name]
  );
  const [rows] = await conn.query('SELECT id FROM positions WHERE code = ? LIMIT 1', [code]);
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

async function upsertUser(conn, username, roleId, fullName) {
  const passwordHash = await bcrypt.hash('1234', 12);
  await conn.query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active)
     VALUES (?, ?, ?, ?, ?, 'tr', 1)
     ON DUPLICATE KEY UPDATE role_id = VALUES(role_id), is_active = 1`,
    [username, `${username}@factoryos.local`, passwordHash, fullName, roleId]
  );
  const [rows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
  return rows[0].id;
}

async function linkEmployee(conn, userId, positionId, fullName) {
  await conn.query(
    `INSERT INTO employees (user_id, position_id, full_name, is_active)
     VALUES (?, ?, ?, 1)
     ON DUPLICATE KEY UPDATE position_id = VALUES(position_id), is_active = 1`,
    [userId, positionId, fullName]
  );
}

async function deleteTestUsers(conn) {
  for (const username of [TEST_MANAGER_USER, TEST_ACTOR_USER]) {
    const [rows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
    if (!rows.length) continue;
    await conn.query('DELETE FROM employees WHERE user_id = ?', [rows[0].id]);
    await conn.query('DELETE FROM user_permissions WHERE user_id = ?', [rows[0].id]);
    await conn.query('DELETE FROM users WHERE id = ?', [rows[0].id]);
  }
}

function commitBody(permissionKeys, extra = {}) {
  return {
    permissionKeys,
    reason: REASON,
    confirmText: CONFIRMATION_TEXT,
    ...extra
  };
}

async function main() {
  const pool = getPool();
  const conn = await pool.getConnection();
  let snapshot = null;

  try {
    snapshot = await snapshotPermissionTables(conn);

    const testRoleId = await ensureRole(conn, TEST_ROLE_SLUG, 'Gate 2B.7C Commit Role');
    const testPosId = await ensurePosition(conn, TEST_POS_CODE, 'Gate 2B.7C Commit Position');
    await setRolePermissions(conn, testRoleId, ['module.core', 'core.home.view']);
    await setPositionPermissions(conn, testPosId, ['admin.registry.view']);

    const managerRoleId = await ensureRole(conn, 'gate2b7c_manager_role', 'Gate 2B.7C Manager');
    await setRolePermissions(conn, managerRoleId, [
      'module.core',
      'core.home.view',
      'module.admin',
      'admin.hub.view',
      'admin.permissions.view',
      'admin.permissions.manage'
    ]);
    await upsertUser(conn, TEST_MANAGER_USER, managerRoleId, 'Gate 2B.7C Manager');

    const actorRoleId = await ensureRole(conn, 'gate2b7c_actor_role', 'Gate 2B.7C Actor Role');
    await setRolePermissions(conn, actorRoleId, ['module.core', 'core.home.view']);
    const actorPosId = await ensurePosition(conn, 'gate2b7c_actor_pos', 'Gate 2B.7C Actor Pos');
    await setPositionPermissions(conn, actorPosId, [
      'module.admin',
      'admin.hub.view',
      'admin.permissions.manage',
      'admin.permissions.view'
    ]);
    const actorUserId = await upsertUser(conn, TEST_ACTOR_USER, actorRoleId, 'Gate 2B.7C Actor');
    await linkEmployee(conn, actorUserId, actorPosId, 'Gate 2B.7C Actor');

    const admin = new TestHttpClient();
    const loginAdmin = await admin.login('admin', '1234');
    if (loginAdmin.status !== 200) {
      console.error(`${TAG} admin login başarısız`);
      process.exit(1);
    }
    pass('admin login 200');

    const matrixBefore = await admin.get('/api/admin/permissions/matrix');
    const superAdminRole = matrixBefore.data?.roles?.find((r) => r.slug === 'super_admin');

    const safeKeys = ['module.core', 'core.home.view', 'admin.registry.view'];
    const safeCommit = await admin.put(
      `/api/admin/roles/${testRoleId}/permissions`,
      commitBody(safeKeys)
    );

    if (safeCommit.status === 200 && safeCommit.data?.committed === true) {
      pass('güvenli role commit 200');
    } else {
      fail(`güvenli role commit beklenen 200, alınan ${safeCommit.status}`);
    }

    if (hasSensitiveLeak(safeCommit.data)) {
      fail('role commit response password/hash sızıntısı');
    } else {
      pass('role commit response hash yok');
    }

    const matrixAfterRole = await admin.get('/api/admin/permissions/matrix');
    const testRoleInMatrix = matrixAfterRole.data?.roles?.find((r) => r.id === testRoleId);
    if (
      testRoleInMatrix &&
      JSON.stringify([...(testRoleInMatrix.permissionKeys || [])].sort()) ===
        JSON.stringify(safeKeys.sort())
    ) {
      pass('matrix role permissionKeys güncellendi');
    } else {
      fail('matrix içinde role permission değişikliği görünmüyor');
    }

    const logsAfterRole = await admin.get('/api/admin/activity-logs?limit=100');
    const roleLog = (logsAfterRole.data?.logs || []).find((l) => l.action === 'ROLE_PERMISSIONS_UPDATED');
    if (roleLog) {
      pass('ROLE_PERMISSIONS_UPDATED audit log');
      if (hasSensitiveLeak(roleLog)) fail('ROLE_PERMISSIONS_UPDATED log hash sızıntısı');
    } else {
      fail('ROLE_PERMISSIONS_UPDATED audit log bulunamadı');
    }

    const stripCritical = (superAdminRole?.permissionKeys || []).filter(
      (k) => !getAllCriticalPermissionKeys().includes(k)
    );
    const blockedRole = await admin.put(
      `/api/admin/roles/${superAdminRole.id}/permissions`,
      commitBody(stripCritical)
    );

    if (blockedRole.status === 403 && blockedRole.data?.error === 'PERMISSION_MUTATION_BLOCKED') {
      pass('super_admin blocked commit 403');
      const blockCodes = (blockedRole.data?.details?.blocks || []).map((b) => b.code);
      if (
        blockCodes.includes('SUPER_ADMIN_CRITICAL_PERMISSIONS') ||
        blockCodes.includes('LAST_SUPER_ADMIN_LOCKOUT')
      ) {
        pass('SUPER_ADMIN_CRITICAL / LAST_SUPER_ADMIN block kodu');
      } else {
        fail(`beklenen block kodları yok: ${blockCodes.join(',')}`);
      }
    } else {
      fail(`super_admin blocked commit beklenen 403, alınan ${blockedRole.status}`);
    }

    const blockedLogs = await admin.get('/api/admin/activity-logs?limit=100');
    if ((blockedLogs.data?.logs || []).some((l) => l.action === 'PERMISSION_MUTATION_BLOCKED')) {
      pass('PERMISSION_MUTATION_BLOCKED audit log');
    } else {
      fail('PERMISSION_MUTATION_BLOCKED audit log bulunamadı');
    }

    const posSafeKeys = ['admin.registry.view', 'core.home.view'];
    const safePosCommit = await admin.put(
      `/api/admin/positions/${testPosId}/permissions`,
      commitBody(posSafeKeys)
    );

    if (safePosCommit.status === 200 && safePosCommit.data?.committed === true) {
      pass('güvenli position commit 200');
    } else {
      fail(`güvenli position commit beklenen 200, alınan ${safePosCommit.status}`);
    }

    const matrixAfterPos = await admin.get('/api/admin/permissions/matrix');
    const testPosInMatrix = matrixAfterPos.data?.positions?.find((p) => p.id === testPosId);
    if (
      testPosInMatrix &&
      JSON.stringify([...(testPosInMatrix.permissionKeys || [])].sort()) ===
        JSON.stringify(posSafeKeys.sort())
    ) {
      pass('matrix position permissionKeys güncellendi');
    } else {
      fail('matrix içinde position permission değişikliği görünmüyor');
    }

    if ((await admin.get('/api/admin/activity-logs?limit=100')).data?.logs?.some(
      (l) => l.action === 'POSITION_PERMISSIONS_UPDATED'
    )) {
      pass('POSITION_PERMISSIONS_UPDATED audit log');
    } else {
      fail('POSITION_PERMISSIONS_UPDATED audit log bulunamadı');
    }

    const actorClient = new TestHttpClient();
    await actorClient.login(TEST_ACTOR_USER, '1234');
    const actorBlocked = await actorClient.put(
      `/api/admin/positions/${actorPosId}/permissions`,
      commitBody(['module.core'])
    );

    if (
      actorBlocked.status === 403 &&
      actorBlocked.data?.error === 'PERMISSION_MUTATION_BLOCKED'
    ) {
      pass('actor position self-lockout blocked 403');
    } else {
      fail(`actor position blocked beklenen 403, alınan ${actorBlocked.status}`);
    }

    const noReason = await admin.put(`/api/admin/roles/${testRoleId}/permissions`, {
      permissionKeys: safeKeys,
      confirmText: CONFIRMATION_TEXT
    });
    if (noReason.status === 400 && noReason.data?.error === 'REASON_REQUIRED') {
      pass('reason yok → 400 REASON_REQUIRED');
    } else {
      fail(`reason yok beklenen 400, alınan ${noReason.status}`);
    }

    const badConfirm = await admin.put(`/api/admin/roles/${testRoleId}/permissions`, {
      permissionKeys: safeKeys,
      reason: REASON,
      confirmText: 'YANLIS'
    });
    if (badConfirm.status === 400 && badConfirm.data?.error === 'CONFIRMATION_REQUIRED') {
      pass('yanlış confirmText → 400 CONFIRMATION_REQUIRED');
    } else {
      fail(`yanlış confirmText beklenen 400, alınan ${badConfirm.status}`);
    }

    const invalidKey = await admin.put(
      `/api/admin/roles/${testRoleId}/permissions`,
      commitBody(['not.real.permission'])
    );
    if (invalidKey.status === 400 && invalidKey.data?.error === 'INVALID_PERMISSION_KEYS') {
      pass('invalid permission key → 400');
    } else {
      fail(`invalid key beklenen 400, alınan ${invalidKey.status}`);
    }

    const invalidRole = await admin.put('/api/admin/roles/999999/permissions', commitBody(['module.core']));
    if (invalidRole.status === 404) {
      pass('invalid role id → 404');
    } else {
      fail(`invalid role beklenen 404, alınan ${invalidRole.status}`);
    }

    const invalidPos = await admin.put(
      '/api/admin/positions/999999/permissions',
      commitBody(['module.core'])
    );
    if (invalidPos.status === 404) {
      pass('invalid position id → 404');
    } else {
      fail(`invalid position beklenen 404, alınan ${invalidPos.status}`);
    }

    const viewer = new TestHttpClient();
    await viewer.login('viewer', '1234');
    const viewerRole = await viewer.put(
      `/api/admin/roles/${testRoleId}/permissions`,
      commitBody(safeKeys)
    );
    const viewerPos = await viewer.put(
      `/api/admin/positions/${testPosId}/permissions`,
      commitBody(posSafeKeys)
    );
    if (viewerRole.status === 403 && viewerPos.status === 403) {
      pass('viewer role/position commit → 403');
    } else {
      fail(`viewer commit beklenen 403, role=${viewerRole.status} pos=${viewerPos.status}`);
    }

    const anon = new TestHttpClient();
    const anonRole = await anon.put(`/api/admin/roles/${testRoleId}/permissions`, commitBody(safeKeys));
    const anonPos = await anon.put(
      `/api/admin/positions/${testPosId}/permissions`,
      commitBody(posSafeKeys)
    );
    if (anonRole.status === 401 && anonPos.status === 401) {
      pass('oturumsuz role/position commit → 401');
    } else {
      fail(`oturumsuz commit beklenen 401, role=${anonRole.status} pos=${anonPos.status}`);
    }
  } catch (err) {
    console.error(`${TAG} Hata:`, err.message);
    failed += 1;
  } finally {
    try {
      if (snapshot) {
        await restorePermissionTables(conn, snapshot);
        pass('role_permissions / position_permissions restore edildi');
      }
      await deleteTestUsers(conn);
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
