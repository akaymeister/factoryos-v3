'use strict';

/**
 * Gate 2B.7D — Matrix Edit UI backend + admin.html doğrulaması.
 * Önkoşul: dev sunucu çalışıyor, npm run seed:gate2a-test-users
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');
const { CONFIRMATION_TEXT } = require('../backend/services/mutationSafetyService');
const { getAllCriticalPermissionKeys } = require('../backend/services/mutationSafetyService');

const TAG = '[test:gate2b7-matrix-edit-ui]';
const TEST_ROLE_SLUG = 'gate2b7d_matrix_role';
const REASON = 'Gate 2B.7D matrix edit UI test onayı';
const ADMIN_HTML = path.join(__dirname, '..', 'frontend', 'public', 'admin.html');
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

function checkAdminHtml() {
  const html = fs.readFileSync(ADMIN_HTML, 'utf8');

  const requiredFragments = [
    'btnRoleEditMode',
    'btnRolePreview',
    'btnRoleSave',
    'btnPositionEditMode',
    'matrixConfirmModal',
    'matrixConfirmReason',
    'ONAYLIYORUM',
    'admin.permissions.edit_mode',
    'admin.permissions.preview_changes',
    'admin.permissions.confirm_title',
    'admin.permissions.commit_success',
    'runMatrixDryRun',
    'openConfirmModal',
    'commitMatrixChanges',
    'dryRunResultId',
    '!dryRun?.result?.allowed',
    '!state.dryRun?.result?.allowed',
    'disabled'
  ];

  for (const frag of requiredFragments) {
    if (!html.includes(frag)) {
      fail(`admin.html eksik: ${frag}`);
    }
  }
  pass('admin.html edit mode / preview / confirmation / commit elementleri');

  if (!/editActive\s*\?\s*''\s*:\s*'\s*disabled'/.test(html) && !html.includes("disabled = editActive ? '' : ' disabled'")) {
    if (!html.includes('const disabled = editActive ?')) {
      fail('admin.html checkbox default disabled mantığı bulunamadı');
    }
  }
  pass('admin.html checkbox default disabled mantığı');

  if (!html.includes('!allowed') && !html.includes('!dryRun?.result?.allowed')) {
    fail('admin.html allowed=false commit engelleme kodu bulunamadı');
  } else {
    pass('admin.html allowed=false commit engelleme kodu');
  }
}

async function main() {
  checkAdminHtml();

  const pool = getPool();
  const conn = await pool.getConnection();
  let snapshot = null;

  try {
    snapshot = await snapshotPermissionTables(conn);

    const testRoleId = await ensureRole(conn, TEST_ROLE_SLUG, 'Gate 2B.7D Matrix Role');
    await setRolePermissions(conn, testRoleId, ['module.core', 'core.home.view']);

    const admin = new TestHttpClient();
    const loginAdmin = await admin.login('admin', '1234');
    if (loginAdmin.status !== 200) {
      console.error(`${TAG} admin login başarısız`);
      process.exit(1);
    }
    pass('admin login 200');

    if (hasSensitiveLeak(loginAdmin.data)) {
      fail('admin login response password/hash sızıntısı');
    } else {
      pass('admin login response hash yok');
    }

    const matrix = await admin.get('/api/admin/permissions/matrix');
    if (matrix.status !== 200 || !matrix.data?.roles?.length) {
      fail(`GET /api/admin/permissions/matrix beklenen 200, alınan ${matrix.status}`);
      process.exit(1);
    }
    pass('GET /api/admin/permissions/matrix 200');

    const testRole = matrix.data.roles.find((r) => r.id === testRoleId);
    const superAdminRole = matrix.data.roles.find((r) => r.slug === 'super_admin');
    if (!testRole) {
      fail('matrix içinde test rolü yok');
      process.exit(1);
    }

    const safeKeys = ['module.core', 'core.home.view', 'admin.registry.view'];
    const dryRun = await admin.post(`/api/admin/roles/${testRoleId}/permissions/dry-run`, {
      permissionKeys: safeKeys,
      reason: 'UI dry-run preview'
    });

    if (dryRun.status !== 200 || !dryRun.data?.dryRunResultId) {
      fail(`role dry-run beklenen 200 + dryRunResultId, alınan ${dryRun.status}`);
    } else {
      pass('role dry-run endpoint 200');
    }

    if (hasSensitiveLeak(dryRun.data)) {
      fail('dry-run response password/hash sızıntısı');
    }

    const commit = await admin.put(`/api/admin/roles/${testRoleId}/permissions`, {
      permissionKeys: safeKeys,
      reason: REASON,
      confirmText: CONFIRMATION_TEXT,
      dryRunResultId: dryRun.data.dryRunResultId
    });

    if (commit.status === 200 && commit.data?.committed === true) {
      pass('güvenli role commit 200 (dry-run → commit akışı)');
    } else {
      fail(`güvenli role commit beklenen 200, alınan ${commit.status}`);
    }

    const matrixAfter = await admin.get('/api/admin/permissions/matrix');
    const roleAfter = matrixAfter.data?.roles?.find((r) => r.id === testRoleId);
    if (
      roleAfter &&
      JSON.stringify([...(roleAfter.permissionKeys || [])].sort()) === JSON.stringify(safeKeys.sort())
    ) {
      pass('commit sonrası matrix güncellendi');
    } else {
      fail('commit sonrası matrix permissionKeys eşleşmiyor');
    }

    if (superAdminRole) {
      const stripCritical = (superAdminRole.permissionKeys || []).filter(
        (k) => !getAllCriticalPermissionKeys().includes(k)
      );
      const blockedDryRun = await admin.post(`/api/admin/roles/${superAdminRole.id}/permissions/dry-run`, {
        permissionKeys: stripCritical,
        reason: 'UI dry-run preview'
      });

      if (blockedDryRun.status === 200 && blockedDryRun.data?.allowed === false) {
        pass('allowed=false dry-run (super_admin kritik)');
      } else {
        fail('allowed=false dry-run bekleniyordu');
      }

      const blockedCommit = await admin.put(`/api/admin/roles/${superAdminRole.id}/permissions`, {
        permissionKeys: stripCritical,
        reason: REASON,
        confirmText: CONFIRMATION_TEXT,
        dryRunResultId: blockedDryRun.data?.dryRunResultId
      });

      if (blockedCommit.status === 403) {
        pass('allowed=false dry-run sonrası commit engellendi 403');
      } else {
        fail(`allowed=false commit beklenen 403, alınan ${blockedCommit.status}`);
      }
    }

    const viewer = new TestHttpClient();
    await viewer.login('viewer', '1234');
    const viewerDryRun = await viewer.post(`/api/admin/roles/${testRoleId}/permissions/dry-run`, {
      permissionKeys: safeKeys,
      reason: 'UI dry-run preview'
    });
    if (viewerDryRun.status === 403) {
      pass('viewer dry-run 403');
    } else {
      fail(`viewer dry-run beklenen 403, alınan ${viewerDryRun.status}`);
    }

    const viewerCommit = await viewer.put(`/api/admin/roles/${testRoleId}/permissions`, {
      permissionKeys: safeKeys,
      reason: REASON,
      confirmText: CONFIRMATION_TEXT,
      dryRunResultId: 'fake-id'
    });
    if (viewerCommit.status === 403) {
      pass('viewer commit 403');
    } else {
      fail(`viewer commit beklenen 403, alınan ${viewerCommit.status}`);
    }

    const anon = new TestHttpClient();
    const anonDryRun = await anon.post(`/api/admin/roles/${testRoleId}/permissions/dry-run`, {
      permissionKeys: safeKeys,
      reason: 'UI dry-run preview'
    });
    if (anonDryRun.status === 401) {
      pass('oturumsuz dry-run 401');
    } else {
      fail(`oturumsuz dry-run beklenen 401, alınan ${anonDryRun.status}`);
    }

    const anonCommit = await anon.put(`/api/admin/roles/${testRoleId}/permissions`, {
      permissionKeys: safeKeys,
      reason: REASON,
      confirmText: CONFIRMATION_TEXT,
      dryRunResultId: 'fake-id'
    });
    if (anonCommit.status === 401) {
      pass('oturumsuz commit 401');
    } else {
      fail(`oturumsuz commit beklenen 401, alınan ${anonCommit.status}`);
    }
  } finally {
    if (snapshot) {
      await restorePermissionTables(conn, snapshot);
      pass('permission tabloları restore edildi');
    }
    conn.release();
    await pool.end();
  }

  if (failed > 0) {
    console.error(`${TAG} ${failed} hata`);
    process.exit(1);
  }
  console.log(`${TAG} tüm kontroller PASS`);
}

main().catch((err) => {
  console.error(`${TAG} beklenmeyen hata:`, err);
  process.exit(1);
});
