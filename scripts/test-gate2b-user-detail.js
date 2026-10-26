'use strict';

/**
 * Gate 2B.1 — kullanıcı detay endpoint ve password hash sızıntısı doğrulaması.
 * Önkoşul: dev sunucu çalışıyor, npm run seed:gate2a-test-users
 */
require('dotenv').config();
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate2b-user-detail]';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function hasPasswordLeak(obj) {
  const json = JSON.stringify(obj);
  return /password_hash|passwordHash|"password"\s*:/i.test(json);
}

async function main() {
  const admin = new TestHttpClient();
  const loginAdmin = await admin.login('admin', '1234');
  if (loginAdmin.status !== 200 || !loginAdmin.data?.ok) {
    console.error(`${TAG} admin login başarısız (${loginAdmin.status})`);
    process.exit(1);
  }
  pass('admin login 200');

  const me = await admin.get('/api/auth/me');
  if (me.data?.user && typeof me.data.user.mustChangePassword === 'boolean') {
    pass(`auth/me mustChangePassword=${me.data.user.mustChangePassword}`);
  } else {
    fail('auth/me mustChangePassword alanı eksik');
  }

  const list = await admin.get('/api/admin/users');
  if (list.status !== 200 || !Array.isArray(list.data?.users) || !list.data.users.length) {
    fail('admin users listesi alınamadı');
    process.exit(1);
  }
  if (hasPasswordLeak(list.data)) {
    fail('users listesinde password hash sızıntısı');
  } else {
    pass(`users list 200 (${list.data.users.length} kayıt, hash yok)`);
  }

  const first = list.data.users[0];
  if (typeof first.mustChangePassword !== 'boolean') {
    fail('users listesinde mustChangePassword eksik');
  } else {
    pass(`users list mustChangePassword=${first.mustChangePassword}`);
  }

  const detail = await admin.get(`/api/admin/users/${first.id}`);
  if (detail.status !== 200 || !detail.data?.user) {
    fail(`users/:id beklenen 200, alınan ${detail.status}`);
  } else {
    const u = detail.data.user;
    if (hasPasswordLeak(detail.data)) {
      fail('users/:id password hash sızıntısı');
    } else {
      pass('users/:id 200, hash yok');
    }
    if (typeof u.mustChangePassword !== 'boolean') {
      fail('users/:id mustChangePassword eksik');
    } else {
      pass(`users/:id mustChangePassword=${u.mustChangePassword}`);
    }
    const required = [
      'id',
      'username',
      'displayName',
      'roleId',
      'roleSlug',
      'roleName',
      'isActive',
      'mustChangePassword'
    ];
    const missing = required.filter((k) => u[k] === undefined);
    if (missing.length) {
      fail(`users/:id eksik alanlar: ${missing.join(', ')}`);
    } else {
      pass('users/:id zorunlu alanlar mevcut');
    }
  }

  const viewer = new TestHttpClient();
  await viewer.login('viewer', '1234');
  const viewerDetail = await viewer.get(`/api/admin/users/${first.id}`);
  if (viewerDetail.status === 403) {
    pass('viewer → users/:id 403');
  } else {
    fail(`viewer → users/:id beklenen 403, alınan ${viewerDetail.status}`);
  }

  const anon = new TestHttpClient();
  const anonDetail = await anon.get(`/api/admin/users/${first.id}`);
  if (anonDetail.status === 401) {
    pass('oturumsuz → users/:id 401');
  } else {
    fail(`oturumsuz → users/:id beklenen 401, alınan ${anonDetail.status}`);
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
