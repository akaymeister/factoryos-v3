'use strict';

/**
 * Gate 2A — yetkisiz kullanıcı 403 + pozisyon bazlı izin doğrulaması.
 * Önkoşul: npm run seed:gate2a-test-users && dev sunucu çalışıyor olmalı.
 */
require('dotenv').config();
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate2a-permissions]';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

async function main() {
  const viewer = new TestHttpClient();
  const loginViewer = await viewer.login('viewer', '1234');
  if (loginViewer.status !== 200 || !loginViewer.data?.ok) {
    fail(`viewer login — beklenen 200, alınan ${loginViewer.status} (seed:gate2a-test-users çalıştırıldı mı?)`);
    process.exit(1);
  }
  pass('viewer login 200');

  const viewerUsers = await viewer.get('/api/admin/users');
  if (viewerUsers.status === 403) {
    pass('viewer → /api/admin/users 403 FORBIDDEN');
  } else {
    fail(`viewer → /api/admin/users beklenen 403, alınan ${viewerUsers.status}`);
  }

  const viewerNav = await viewer.get('/api/nav');
  if (viewerNav.status === 200) {
    const adminPages = (viewerNav.data?.items || []).filter((i) => i.moduleKey === 'admin');
    if (adminPages.length === 0) {
      pass('viewer → /api/nav admin sayfası yok');
    } else {
      fail(`viewer → /api/nav admin sayfaları görünüyor: ${JSON.stringify(adminPages)}`);
    }
    const homePages = (viewerNav.data?.items || []).filter((i) => i.pageKey === 'home.hub');
    if (homePages.length >= 1) {
      pass('viewer → /api/nav home.hub görünüyor');
    } else {
      fail('viewer → /api/nav home.hub bekleniyordu');
    }
  } else {
    fail(`viewer → /api/nav beklenen 200, alınan ${viewerNav.status}`);
  }

  const tester = new TestHttpClient();
  const loginTester = await tester.login('permission_tester', '1234');
  if (loginTester.status !== 200 || !loginTester.data?.ok) {
    fail(`permission_tester login — beklenen 200, alınan ${loginTester.status}`);
  } else {
    pass('permission_tester login 200');

    const testerUsers = await tester.get('/api/admin/users');
    if (testerUsers.status === 403) {
      pass('permission_tester → /api/admin/users 403 (rol izni yok)');
    } else {
      fail(`permission_tester → /api/admin/users beklenen 403, alınan ${testerUsers.status}`);
    }

    const testerRegistry = await tester.get('/api/admin/registry/modules');
    if (testerRegistry.status === 200 && Array.isArray(testerRegistry.data?.modules)) {
      pass(
        `permission_tester → /api/admin/registry/modules 200 (pozisyon: admin.registry.view, ${testerRegistry.data.modules.length} modül)`
      );
    } else if (testerRegistry.status === 403) {
      fail(
        `permission_tester → /api/admin/registry/modules beklenen 200 (pozisyon izni), alınan 403 ${JSON.stringify(testerRegistry.data)}`
      );
    } else {
      fail(`permission_tester → /api/admin/registry/modules beklenen 200, alınan ${testerRegistry.status}`);
    }
  }

  const admin = new TestHttpClient();
  const loginAdmin = await admin.login('admin', '1234');
  if (loginAdmin.status !== 200 || !loginAdmin.data?.ok) {
    fail(`admin login — beklenen 200, alınan ${loginAdmin.status}`);
  } else {
    pass('admin login 200');
    const adminUsers = await admin.get('/api/admin/users');
    if (adminUsers.status === 200 && Array.isArray(adminUsers.data?.users)) {
      pass(`admin → /api/admin/users 200 (${adminUsers.data.users.length} kayıt)`);
    } else {
      fail(`admin → /api/admin/users beklenen 200, alınan ${adminUsers.status}`);
    }
  }

  const anon = new TestHttpClient();
  const anonUsers = await anon.get('/api/admin/users');
  if (anonUsers.status === 401) {
    pass('oturumsuz → /api/admin/users 401');
  } else {
    fail(`oturumsuz → /api/admin/users beklenen 401, alınan ${anonUsers.status}`);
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
