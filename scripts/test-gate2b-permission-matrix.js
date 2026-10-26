'use strict';

/**
 * Gate 2B.6 — salt okunur permission matrix endpoint ve yapı doğrulaması.
 * Önkoşul: dev sunucu çalışıyor, npm run seed:gate2a-test-users
 */
require('dotenv').config();
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate2b-permission-matrix]';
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

  const matrix = await admin.get('/api/admin/permissions/matrix');
  if (matrix.status !== 200 || !matrix.data) {
    fail(`GET /api/admin/permissions/matrix beklenen 200, alınan ${matrix.status}`);
    process.exit(1);
  }
  pass('GET /api/admin/permissions/matrix 200');

  const data = matrix.data;

  if (!Array.isArray(data.permissions) || !data.permissions.length) {
    fail('permissions listesi eksik');
  } else {
    pass(`permissions listesi (${data.permissions.length} kayıt)`);
  }

  if (!Array.isArray(data.roles) || !data.roles.length) {
    fail('roles listesi eksik');
  } else {
    pass(`roles listesi (${data.roles.length} kayıt)`);
  }

  if (!Array.isArray(data.positions)) {
    fail('positions listesi eksik');
  } else {
    pass(`positions listesi (${data.positions.length} kayıt)`);
  }

  const role = data.roles[0];
  if (!Array.isArray(role.permissionKeys)) {
    fail('role permissionKeys array eksik');
  } else {
    pass(`role permissionKeys array (${role.permissionKeys.length} key)`);
  }

  if (data.positions.length) {
    const pos = data.positions[0];
    if (!Array.isArray(pos.permissionKeys)) {
      fail('position permissionKeys array eksik');
    } else {
      pass(`position permissionKeys array (${pos.permissionKeys.length} key)`);
    }
  } else {
    pass('pozisyon yok — permissionKeys atlandı');
  }

  if (!Array.isArray(data.groups) || !data.groups.length) {
    fail('groups yapısı eksik');
  } else {
    pass(`groups (${data.groups.length} modül)`);
  }

  if (hasSensitiveLeak(data)) {
    fail('matrix response password/hash sızıntısı');
  } else {
    pass('matrix response hash yok');
  }

  const viewer = new TestHttpClient();
  await viewer.login('viewer', '1234');
  const viewerMatrix = await viewer.get('/api/admin/permissions/matrix');
  if (viewerMatrix.status === 403) {
    pass('viewer → matrix 403');
  } else {
    fail(`viewer → matrix beklenen 403, alınan ${viewerMatrix.status}`);
  }

  const anon = new TestHttpClient();
  const anonMatrix = await anon.get('/api/admin/permissions/matrix');
  if (anonMatrix.status === 401) {
    pass('oturumsuz → matrix 401');
  } else {
    fail(`oturumsuz → matrix beklenen 401, alınan ${anonMatrix.status}`);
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
