'use strict';

/**
 * Gate 2B.5 — rol/pozisyon görüntüleme ve gruplu permission katalog.
 * Önkoşul: dev sunucu çalışıyor, npm run seed:gate2a-test-users
 */
require('dotenv').config();
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate2b-role-position-permissions]';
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

async function main() {
  const admin = new TestHttpClient();
  const loginAdmin = await admin.login('admin', '1234');
  if (loginAdmin.status !== 200 || !loginAdmin.data?.user) {
    console.error(`${TAG} admin login başarısız (${loginAdmin.status})`);
    process.exit(1);
  }
  pass('admin login 200');

  const rolesList = await admin.get('/api/admin/roles');
  if (rolesList.status !== 200 || !Array.isArray(rolesList.data?.roles) || !rolesList.data.roles.length) {
    fail(`GET /api/admin/roles beklenen 200, alınan ${rolesList.status}`);
    process.exit(1);
  }
  pass(`GET /api/admin/roles 200 (${rolesList.data.roles.length} kayıt)`);

  const firstRole = rolesList.data.roles[0];
  if (typeof firstRole.permissionCount !== 'number' || !firstRole.slug) {
    fail('roles list camelCase alanları eksik');
  } else {
    pass('roles list camelCase alanları mevcut');
  }

  const roleDetail = await admin.get(`/api/admin/roles/${firstRole.id}`);
  if (roleDetail.status !== 200 || !roleDetail.data?.role) {
    fail(`GET /api/admin/roles/:id beklenen 200, alınan ${roleDetail.status}`);
  } else {
    pass('GET /api/admin/roles/:id 200');
  }

  const role = roleDetail.data?.role;
  if (!role) {
    process.exit(1);
  }

  if (hasSensitiveLeak(roleDetail.data)) {
    fail('role detail password/hash sızıntısı');
  } else {
    pass('role detail hash yok');
  }

  if (!Array.isArray(role.permissions)) {
    fail('role detail permissions listesi eksik');
  } else {
    pass(`role detail permissions (${role.permissions.length} kayıt)`);
  }

  const perms = await admin.get('/api/admin/permissions');
  if (perms.status !== 200 || !Array.isArray(perms.data?.permissions) || !perms.data.permissions.length) {
    fail(`GET /api/admin/permissions beklenen 200, alınan ${perms.status}`);
  } else {
    pass(`GET /api/admin/permissions 200 (${perms.data.permissions.length} kayıt)`);
  }

  if (!Array.isArray(perms.data?.groups) || !perms.data.groups.length) {
    fail('permissions groups eksik');
  } else {
    pass(`permissions groups (${perms.data.groups.length} modül)`);
  }

  const positionsList = await admin.get('/api/admin/positions');
  if (positionsList.status !== 200 || !Array.isArray(positionsList.data?.positions)) {
    fail(`GET /api/admin/positions beklenen 200, alınan ${positionsList.status}`);
  } else {
    pass(`GET /api/admin/positions 200 (${positionsList.data.positions.length} kayıt)`);
  }

  if (positionsList.data.positions.length) {
    const pos = positionsList.data.positions[0];
    const posDetail = await admin.get(`/api/admin/positions/${pos.id}`);
    if (posDetail.status !== 200 || !posDetail.data?.position) {
      fail(`GET /api/admin/positions/:id beklenen 200, alınan ${posDetail.status}`);
    } else if (!Array.isArray(posDetail.data.position.permissions)) {
      fail('position detail permissions eksik');
    } else if (hasSensitiveLeak(posDetail.data)) {
      fail('position detail hash sızıntısı');
    } else {
      pass('GET /api/admin/positions/:id 200');
    }
  } else {
    pass('pozisyon yok — detail atlandı');
  }

  const viewer = new TestHttpClient();
  await viewer.login('viewer', '1234');
  const viewerRoles = await viewer.get('/api/admin/roles');
  const viewerPerms = await viewer.get('/api/admin/permissions');
  const viewerPositions = await viewer.get('/api/admin/positions');
  if (viewerRoles.status === 403 && viewerPerms.status === 403 && viewerPositions.status === 403) {
    pass('viewer → roles/permissions/positions 403');
  } else {
    fail(`viewer 403 bekleniyordu: roles=${viewerRoles.status}, perms=${viewerPerms.status}, pos=${viewerPositions.status}`);
  }

  const anon = new TestHttpClient();
  const anonRoles = await anon.get('/api/admin/roles');
  const anonPerms = await anon.get('/api/admin/permissions');
  const anonPositions = await anon.get('/api/admin/positions');
  if (anonRoles.status === 401 && anonPerms.status === 401 && anonPositions.status === 401) {
    pass('oturumsuz → roles/permissions/positions 401');
  } else {
    fail(`oturumsuz 401 bekleniyordu: roles=${anonRoles.status}, perms=${anonPerms.status}, pos=${anonPositions.status}`);
  }

  if (failed > 0) {
    console.error(`${TAG} ${failed} kontrol başarısız.`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti.`);
  process.exit(0);
}

main().catch((err) => {
  console.error(`${TAG} Hata:`, err.message);
  process.exit(1);
});
