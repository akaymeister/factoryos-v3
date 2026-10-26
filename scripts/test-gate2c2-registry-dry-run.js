'use strict';

/**
 * Gate 2C.2 — registry toggle dry-run HTTP endpoint doğrulaması.
 */
require('dotenv').config();
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate2c2-registry-dry-run]';
const TEST_MODULE = 'gate2c2_test_mod';
const TEST_PAGE = 'gate2c2.test.page';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function hasSensitiveLeak(obj) {
  return /password_hash|passwordHash|"password"\s*:/i.test(JSON.stringify(obj));
}

function blockCodes(data) {
  return (data?.blocks || []).map((b) => (typeof b === 'string' ? b : b.code));
}

async function snapshotRegistry(conn) {
  const [modules] = await conn.query(
    'SELECT module_key, is_active, is_visible FROM erp_modules ORDER BY module_key'
  );
  const [pages] = await conn.query(
    'SELECT page_key, module_key, is_active, is_visible, show_in_nav FROM erp_pages ORDER BY page_key'
  );
  return { modules: JSON.stringify(modules), pages: JSON.stringify(pages) };
}

async function ensureTestRegistry(conn) {
  await conn.query(
    `INSERT INTO erp_modules (module_key, name_i18n_key, sort_order, is_active, is_visible)
     VALUES (?, 'gate2c2.test.module', 998, 1, 1)
     ON DUPLICATE KEY UPDATE is_active = 1, is_visible = 1`,
    [TEST_MODULE]
  );
  await conn.query(
    `INSERT INTO erp_pages
      (page_key, module_key, path, name_i18n_key, required_permissions, is_active, is_visible, show_in_nav, sort_order)
     VALUES (?, ?, 'gate2c2-test.html', 'gate2c2.test.page', '[]', 1, 1, 1, 998)
     ON DUPLICATE KEY UPDATE is_active = 1, is_visible = 1, show_in_nav = 1`,
    [TEST_PAGE, TEST_MODULE]
  );
}

async function cleanupTestRegistry(conn) {
  await conn.query('DELETE FROM erp_page_cards WHERE page_key = ?', [TEST_PAGE]);
  await conn.query('DELETE FROM erp_page_actions WHERE page_key = ?', [TEST_PAGE]);
  await conn.query('DELETE FROM erp_pages WHERE page_key = ?', [TEST_PAGE]);
  await conn.query('DELETE FROM erp_modules WHERE module_key = ?', [TEST_MODULE]);
}

function moduleDryRunPath(key) {
  return `/api/admin/registry/modules/${encodeURIComponent(key)}/toggle/dry-run`;
}

function pageDryRunPath(key) {
  return `/api/admin/registry/pages/${encodeURIComponent(key)}/toggle/dry-run`;
}

async function main() {
  const pool = getPool();
  const conn = await pool.getConnection();
  let beforeSnapshot = null;

  try {
    beforeSnapshot = await snapshotRegistry(conn);
    await ensureTestRegistry(conn);
    const afterSetupSnapshot = await snapshotRegistry(conn);

    const admin = new TestHttpClient();
    const loginAdmin = await admin.login('admin', '1234');
    if (loginAdmin.status !== 200) {
      console.error(`${TAG} admin login başarısız`);
      process.exit(1);
    }
    pass('admin login 200');

    if (hasSensitiveLeak(loginAdmin.data)) {
      fail('admin login password/hash sızıntısı');
    }

    const mods = await admin.get('/api/admin/registry/modules');
    if (mods.status !== 200 || !mods.data?.modules?.length) {
      fail(`GET /api/admin/registry/modules beklenen 200, alınan ${mods.status}`);
      process.exit(1);
    }
    pass('GET /api/admin/registry/modules 200');

    const pages = await admin.get('/api/admin/registry/pages');
    if (pages.status !== 200 || !pages.data?.pages?.length) {
      fail(`GET /api/admin/registry/pages beklenen 200, alınan ${pages.status}`);
      process.exit(1);
    }
    pass('GET /api/admin/registry/pages 200');

    const coreBlock = await admin.post(moduleDryRunPath('core'), {
      isActive: false,
      reason: 'Gate 2C.2 core dry-run testi'
    });
    if (coreBlock.status === 200 && coreBlock.data?.dryRun === true && coreBlock.data?.allowed === false) {
      pass('core module isActive=false dry-run 200 allowed=false');
    } else {
      fail(`core dry-run beklenen 200 allowed=false, alınan ${coreBlock.status}`);
    }
    if (blockCodes(coreBlock.data).includes('REGISTRY_PROTECTED_MODULE_DISABLE')) {
      pass('core block REGISTRY_PROTECTED_MODULE_DISABLE');
    } else {
      fail(`core block kodu eksik: ${blockCodes(coreBlock.data).join(',')}`);
    }

    const adminBlock = await admin.post(moduleDryRunPath('admin'), {
      isActive: false,
      reason: 'Gate 2C.2 admin dry-run testi'
    });
    if (adminBlock.status === 200 && adminBlock.data?.allowed === false) {
      pass('admin module isActive=false dry-run allowed=false');
    } else {
      fail(`admin dry-run beklenen allowed=false, alınan ${adminBlock.status}`);
    }

    const safeMod = await admin.post(moduleDryRunPath(TEST_MODULE), {
      isVisible: false,
      reason: 'Gate 2C.2 güvenli modül dry-run'
    });
    if (safeMod.status === 200 && safeMod.data?.dryRun === true && safeMod.data?.allowed === true) {
      pass('güvenli test module visibility dry-run allowed=true');
    } else {
      fail(`güvenli module dry-run beklenen allowed=true, alınan ${safeMod.status}`);
    }
    if (safeMod.data?.dryRunResultId?.startsWith('dr_reg_')) {
      pass('module dryRunResultId dr_reg_ prefix');
    } else {
      fail('module dryRunResultId eksik veya hatalı');
    }
    if (safeMod.data?.expiresAt) {
      pass('module expiresAt mevcut');
    } else {
      fail('module expiresAt eksik');
    }

    const adminHubHidden = await admin.post(pageDryRunPath('admin.hub'), {
      isVisible: false,
      reason: 'Gate 2C.2 admin.hub dry-run'
    });
    if (adminHubHidden.status === 200 && adminHubHidden.data?.allowed === false) {
      pass('admin.hub hidden dry-run allowed=false');
    } else {
      fail(`admin.hub dry-run beklenen allowed=false, alınan ${adminHubHidden.status}`);
    }
    if (
      blockCodes(adminHubHidden.data).some((c) =>
        ['REGISTRY_PROTECTED_PAGE_HIDDEN', 'REGISTRY_PROTECTED_PAGE_DISABLE'].includes(c)
      )
    ) {
      pass('admin.hub protected page block');
    } else {
      fail('admin.hub protected block kodu eksik');
    }

    const adminHubInactive = await admin.post(pageDryRunPath('admin.hub'), {
      isActive: false,
      reason: 'Gate 2C.2 admin.hub inactive dry-run'
    });
    if (adminHubInactive.status === 200 && adminHubInactive.data?.allowed === false) {
      pass('admin.hub inactive dry-run allowed=false');
    } else {
      fail('admin.hub inactive dry-run başarısız');
    }

    for (const pageKey of ['core.home', 'home.hub']) {
      const hidden = await admin.post(pageDryRunPath(pageKey), {
        isVisible: false,
        reason: 'Gate 2C.2 core home dry-run'
      });
      if (hidden.status === 200 && hidden.data?.allowed === false) {
        pass(`${pageKey} hidden dry-run allowed=false`);
      } else {
        fail(`${pageKey} hidden dry-run başarısız`);
      }
    }

    const safePage = await admin.post(pageDryRunPath(TEST_PAGE), {
      isVisible: false,
      reason: 'Gate 2C.2 güvenli sayfa dry-run'
    });
    if (safePage.status === 200 && safePage.data?.dryRun === true && safePage.data?.allowed === true) {
      pass('güvenli test page visibility dry-run allowed=true');
    } else {
      fail(`güvenli page dry-run beklenen allowed=true, alınan ${safePage.status}`);
    }
    if (safePage.data?.targetType === 'page') {
      pass('page dry-run targetType=page');
    } else {
      fail('page dry-run targetType hatalı');
    }

    const invalidMod = await admin.post(moduleDryRunPath('not_a_real_module_key'), {
      isActive: false,
      reason: 'test'
    });
    if (invalidMod.status === 404 && invalidMod.data?.error === 'NOT_FOUND') {
      pass('invalid module key → 404');
    } else {
      fail(`invalid module beklenen 404, alınan ${invalidMod.status}`);
    }

    const invalidPage = await admin.post(pageDryRunPath('not.a.real.page'), {
      isVisible: false,
      reason: 'test'
    });
    if (invalidPage.status === 404 && invalidPage.data?.error === 'NOT_FOUND') {
      pass('invalid page key → 404');
    } else {
      fail(`invalid page beklenen 404, alınan ${invalidPage.status}`);
    }

    const invalidBody = await admin.post(moduleDryRunPath(TEST_MODULE), {
      isActive: 'yes',
      reason: 'test'
    });
    if (invalidBody.status === 400 && invalidBody.data?.error === 'VALIDATION_ERROR') {
      pass('invalid boolean body → 400');
    } else {
      fail(`invalid boolean beklenen 400, alınan ${invalidBody.status}`);
    }

    const viewer = new TestHttpClient();
    await viewer.login('viewer', '1234');
    const viewerDryRun = await viewer.post(moduleDryRunPath(TEST_MODULE), {
      isVisible: false,
      reason: 'test'
    });
    if (viewerDryRun.status === 403) {
      pass('viewer module dry-run 403');
    } else {
      fail(`viewer dry-run beklenen 403, alınan ${viewerDryRun.status}`);
    }

    const anon = new TestHttpClient();
    const anonDryRun = await anon.post(moduleDryRunPath(TEST_MODULE), {
      isVisible: false,
      reason: 'test'
    });
    if (anonDryRun.status === 401) {
      pass('oturumsuz module dry-run 401');
    } else {
      fail(`oturumsuz dry-run beklenen 401, alınan ${anonDryRun.status}`);
    }

    if (hasSensitiveLeak(safeMod.data) || hasSensitiveLeak(safePage.data)) {
      fail('dry-run response password/hash sızıntısı');
    } else {
      pass('dry-run response hash yok');
    }

    const afterSnapshot = await snapshotRegistry(conn);
    if (afterSetupSnapshot.modules === afterSnapshot.modules) {
      pass('dry-run sonrası erp_modules değişmedi');
    } else {
      fail('erp_modules dry-run sonrası değişti');
    }
    if (afterSetupSnapshot.pages === afterSnapshot.pages) {
      pass('dry-run sonrası erp_pages değişmedi');
    } else {
      fail('erp_pages dry-run sonrası değişti');
    }
  } finally {
    await cleanupTestRegistry(conn);
    if (beforeSnapshot) {
      const finalSnapshot = await snapshotRegistry(conn);
      if (
        finalSnapshot.modules === beforeSnapshot.modules &&
        finalSnapshot.pages === beforeSnapshot.pages
      ) {
        pass('registry snapshot restore doğrulandı');
      } else {
        fail('registry snapshot restore başarısız');
      }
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
