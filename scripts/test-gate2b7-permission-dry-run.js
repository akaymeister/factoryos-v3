'use strict';

/**
 * Gate 2B.7B — permission dry-run endpoint doğrulaması.
 * Önkoşul: dev sunucu çalışıyor, npm run seed:gate2a-test-users
 */
require('dotenv').config();
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');
const { getAllCriticalPermissionKeys } = require('../backend/services/mutationSafetyService');

const TAG = '[test:gate2b7-permission-dry-run]';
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
  return {
    rolePermissions: JSON.stringify(rolePermissions),
    positionPermissions: JSON.stringify(positionPermissions)
  };
}

async function main() {
  const pool = getPool();
  const conn = await pool.getConnection();
  let beforeSnapshot = null;

  try {
    beforeSnapshot = await snapshotPermissionTables(conn);
  } catch (err) {
    console.error(`${TAG} snapshot hatası:`, err.message);
    conn.release();
    await pool.end();
    process.exit(1);
  }

  try {
    const admin = new TestHttpClient();
    const loginAdmin = await admin.login('admin', '1234');
    if (loginAdmin.status !== 200 || !loginAdmin.data?.user) {
      console.error(`${TAG} admin login başarısız (${loginAdmin.status})`);
      process.exit(1);
    }
    pass('admin login 200');

    const matrix = await admin.get('/api/admin/permissions/matrix');
    if (matrix.status !== 200 || !matrix.data?.roles?.length) {
      fail(`GET /api/admin/permissions/matrix beklenen 200, alınan ${matrix.status}`);
      process.exit(1);
    }
    pass('GET /api/admin/permissions/matrix 200');

    const viewerRole = matrix.data.roles.find((r) => r.slug === 'viewer');
    const superAdminRole = matrix.data.roles.find((r) => r.slug === 'super_admin');
    const testPosition = (matrix.data.positions || []).find((p) => p.slug === 'gate2a_test_pos');

    if (!viewerRole || !superAdminRole) {
      fail('matrix içinde viewer veya super_admin rolü yok');
      process.exit(1);
    }

    const safeRoleKeys = [...new Set([...(viewerRole.permissionKeys || []), 'admin.registry.view'])].sort();

    const safeRoleDryRun = await admin.post(`/api/admin/roles/${viewerRole.id}/permissions/dry-run`, {
      permissionKeys: safeRoleKeys,
      reason: 'Gate 2B.7B güvenli dry-run testi'
    });

    if (safeRoleDryRun.status !== 200) {
      fail(`güvenli role dry-run beklenen 200, alınan ${safeRoleDryRun.status}`);
    } else if (safeRoleDryRun.data?.dryRun !== true) {
      fail('güvenli role dry-run dryRun=true değil');
    } else if (!safeRoleDryRun.data?.dryRunResultId) {
      fail('güvenli role dry-run dryRunResultId eksik');
    } else if (safeRoleDryRun.data?.targetType !== 'role' || safeRoleDryRun.data?.targetId !== viewerRole.id) {
      fail('güvenli role dry-run targetType/targetId hatalı');
    } else {
      pass(`güvenli role dry-run 200 (allowed=${safeRoleDryRun.data.allowed})`);
    }

    if (hasSensitiveLeak(safeRoleDryRun.data)) {
      fail('güvenli role dry-run password/hash sızıntısı');
    }

    const stripCritical = (superAdminRole.permissionKeys || []).filter(
      (k) => !getAllCriticalPermissionKeys().includes(k)
    );

    const riskyRoleDryRun = await admin.post(
      `/api/admin/roles/${superAdminRole.id}/permissions/dry-run`,
      {
        permissionKeys: stripCritical,
        reason: 'Gate 2B.7B riskli super_admin dry-run testi'
      }
    );

    if (riskyRoleDryRun.status !== 200) {
      fail(`riskli role dry-run beklenen 200, alınan ${riskyRoleDryRun.status}`);
    } else if (riskyRoleDryRun.data?.dryRun !== true) {
      fail('riskli role dry-run dryRun=true değil');
    } else if (riskyRoleDryRun.data?.allowed !== false) {
      fail('riskli super_admin dry-run allowed=false bekleniyordu');
    } else if (!Array.isArray(riskyRoleDryRun.data?.blocks) || !riskyRoleDryRun.data.blocks.length) {
      fail('riskli super_admin dry-run blocks boş');
    } else {
      pass('riskli super_admin role dry-run blocked');
    }

    const invalidKey = await admin.post(`/api/admin/roles/${viewerRole.id}/permissions/dry-run`, {
      permissionKeys: ['not.a.real.permission.key'],
      reason: 'geçersiz key testi'
    });

    if (invalidKey.status === 400 && invalidKey.data?.error === 'INVALID_PERMISSION_KEYS') {
      pass('geçersiz permission key → 400');
    } else {
      fail(`geçersiz permission key beklenen 400, alınan ${invalidKey.status}`);
    }

    const invalidRole = await admin.post('/api/admin/roles/999999/permissions/dry-run', {
      permissionKeys: ['module.core'],
      reason: 'geçersiz rol testi'
    });

    if (invalidRole.status === 404 && invalidRole.data?.error === 'NOT_FOUND') {
      pass('geçersiz role id → 404');
    } else {
      fail(`geçersiz role id beklenen 404, alınan ${invalidRole.status}`);
    }

    if (testPosition) {
      const safePosKeys = [...new Set([...(testPosition.permissionKeys || []), 'core.home.view'])].sort();
      const safePosDryRun = await admin.post(
        `/api/admin/positions/${testPosition.id}/permissions/dry-run`,
        {
          permissionKeys: safePosKeys,
          reason: 'Gate 2B.7B güvenli pozisyon dry-run'
        }
      );

      if (safePosDryRun.status === 200 && safePosDryRun.data?.dryRun === true) {
        pass(`güvenli position dry-run 200 (allowed=${safePosDryRun.data.allowed})`);
      } else {
        fail(`güvenli position dry-run beklenen 200, alınan ${safePosDryRun.status}`);
      }

      const riskyPosDryRun = await admin.post(
        `/api/admin/positions/${testPosition.id}/permissions/dry-run`,
        {
          permissionKeys: [],
          reason: 'Gate 2B.7B riskli pozisyon dry-run'
        }
      );

      if (riskyPosDryRun.status === 200 && riskyPosDryRun.data?.dryRun === true) {
        if (
          riskyPosDryRun.data.allowed === false ||
          (riskyPosDryRun.data.risks?.length || riskyPosDryRun.data.warnings?.length)
        ) {
          pass('riskli position dry-run risks/warnings veya blocked');
        } else {
          pass('riskli position dry-run 200 (etki düşük — boş küme)');
        }
      } else {
        fail(`riskli position dry-run beklenen 200, alınan ${riskyPosDryRun.status}`);
      }
    } else {
      pass('gate2a_test_pos yok — position dry-run atlandı');
    }

    const invalidPosition = await admin.post('/api/admin/positions/999999/permissions/dry-run', {
      permissionKeys: ['module.core'],
      reason: 'geçersiz pozisyon testi'
    });

    if (invalidPosition.status === 404) {
      pass('geçersiz position id → 404');
    } else {
      fail(`geçersiz position id beklenen 404, alınan ${invalidPosition.status}`);
    }

    const viewer = new TestHttpClient();
    await viewer.login('viewer', '1234');
    const viewerDryRun = await viewer.post(`/api/admin/roles/${viewerRole.id}/permissions/dry-run`, {
      permissionKeys: safeRoleKeys,
      reason: 'viewer testi'
    });

    if (viewerDryRun.status === 403) {
      pass('viewer → role dry-run 403');
    } else {
      fail(`viewer dry-run beklenen 403, alınan ${viewerDryRun.status}`);
    }

    const anon = new TestHttpClient();
    const anonDryRun = await anon.post(`/api/admin/roles/${viewerRole.id}/permissions/dry-run`, {
      permissionKeys: safeRoleKeys
    });

    if (anonDryRun.status === 401) {
      pass('oturumsuz → role dry-run 401');
    } else {
      fail(`oturumsuz dry-run beklenen 401, alınan ${anonDryRun.status}`);
    }
  } catch (err) {
    console.error(`${TAG} Hata:`, err.message);
    failed += 1;
  } finally {
    try {
      const afterSnapshot = await snapshotPermissionTables(conn);
      if (beforeSnapshot && afterSnapshot) {
        if (
          beforeSnapshot.rolePermissions === afterSnapshot.rolePermissions &&
          beforeSnapshot.positionPermissions === afterSnapshot.positionPermissions
        ) {
          pass('role_permissions / position_permissions değişmedi');
        } else {
          fail('permission tabloları dry-run sonrası değişti');
        }
      }
    } catch (snapErr) {
      console.error(`${TAG} snapshot karşılaştırma hatası:`, snapErr.message);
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
