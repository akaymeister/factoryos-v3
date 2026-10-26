'use strict';

/**
 * Gate 2C.4 — Registry toggle UI (admin.html) + dry-run/commit API doğrulaması.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');
const { CONFIRMATION_TEXT } = require('../backend/services/registrySafetyService');

const TAG = '[test:gate2c4-registry-toggle-ui]';
const TEST_MODULE = 'gate2c2_test_mod';
const TEST_PAGE = 'gate2c2.test.page';
const REASON = 'Gate 2C.4 registry toggle UI test onayı';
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
  return /password_hash|passwordHash|"password"\s*:/i.test(JSON.stringify(obj));
}

function commitBody(overrides = {}) {
  return {
    reason: REASON,
    confirmText: CONFIRMATION_TEXT,
    ...overrides
  };
}

function moduleDryRunPath(key) {
  return `/api/admin/registry/modules/${encodeURIComponent(key)}/toggle/dry-run`;
}

function pageDryRunPath(key) {
  return `/api/admin/registry/pages/${encodeURIComponent(key)}/toggle/dry-run`;
}

function moduleCommitPath(key) {
  return `/api/admin/registry/modules/${encodeURIComponent(key)}/toggle`;
}

function pageCommitPath(key) {
  return `/api/admin/registry/pages/${encodeURIComponent(key)}/toggle`;
}

async function snapshotRegistry(conn) {
  const [modules] = await conn.query(
    'SELECT module_key, is_active, is_visible FROM erp_modules ORDER BY module_key'
  );
  const [pages] = await conn.query(
    'SELECT page_key, module_key, is_active, is_visible, show_in_nav FROM erp_pages ORDER BY page_key'
  );
  return { modules, pages };
}

async function restoreRegistry(conn, snapshot) {
  for (const row of snapshot.modules) {
    await conn.query(
      'UPDATE erp_modules SET is_active = ?, is_visible = ? WHERE module_key = ?',
      [row.is_active, row.is_visible, row.module_key]
    );
  }
  for (const row of snapshot.pages) {
    await conn.query(
      'UPDATE erp_pages SET is_active = ?, is_visible = ?, show_in_nav = ? WHERE page_key = ?',
      [row.is_active, row.is_visible, row.show_in_nav, row.page_key]
    );
  }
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

function checkAdminHtml() {
  const html = fs.readFileSync(ADMIN_HTML, 'utf8');

  const requiredFragments = [
    'fos-registry-toggle',
    'fos-registry-toggle-input',
    'fos-registry-protected-badge',
    'registryDryRunPanel',
    'registryConfirmModal',
    'registryConfirmReason',
    'registryConfirmText',
    'registryConfirmSubmit',
    'data-action="registry-commit"',
    'ONAYLIYORUM',
    'runRegistryDryRun',
    'commitRegistryToggle',
    'handleRegistryToggleChange',
    'openRegistryConfirmModal',
    'refreshNav',
    'admin.registry.confirm_title',
    'admin.registry.protected_item',
    'admin.registry.preview_result',
    'isProtectedModuleKey',
    'isProtectedPageKey',
    'PROTECTED_MODULES',
    'PROTECTED_PAGES',
    '!pending?.dryRun?.allowed',
    '!dryRun.allowed',
    'disabled'
  ];

  for (const frag of requiredFragments) {
    if (!html.includes(frag)) {
      fail(`admin.html eksik: ${frag}`);
      return;
    }
  }
  pass('admin.html toggle UI / modal / dry-run / commit elementleri');

  if (!html.includes("new Set(['core', 'admin'])")) {
    fail('admin.html core/admin protected module disable mantığı yok');
  } else {
    pass('admin.html core/admin protected disable mantığı');
  }

  if (!html.includes("new Set(['admin.hub', 'core.home', 'home.hub'])")) {
    fail('admin.html protected page disable mantığı yok');
  } else {
    pass('admin.html admin.hub/core.home/home.hub protected disable mantığı');
  }

  if (!html.includes('fos-registry-protected-badge')) {
    fail('admin.html protected item badge yok');
  } else {
    pass('admin.html protected item badge');
  }

  if (!html.includes('fos-registry-table-wrap')) {
    fail('admin.html registry table overflow wrapper yok');
  } else {
    pass('admin.html responsive registry table wrap');
  }
}

async function main() {
  checkAdminHtml();

  const pool = getPool();
  const conn = await pool.getConnection();
  let snapshot = null;

  try {
    snapshot = await snapshotRegistry(conn);
    await ensureTestRegistry(conn);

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
    if (mods.status !== 200) {
      fail(`GET registry modules beklenen 200, alınan ${mods.status}`);
    } else {
      pass('GET /api/admin/registry/modules 200');
    }

    const pages = await admin.get('/api/admin/registry/pages');
    if (pages.status !== 200) {
      fail(`GET registry pages beklenen 200, alınan ${pages.status}`);
    } else {
      pass('GET /api/admin/registry/pages 200');
    }

    const modDry = await admin.post(moduleDryRunPath(TEST_MODULE), { isVisible: false });
    if (modDry.status === 200 && modDry.data?.dryRun === true && modDry.data?.allowed === true) {
      pass('test module dry-run 200 allowed=true');
    } else {
      fail(`test module dry-run beklenen 200 allowed=true, alınan ${modDry.status}`);
    }

    const pageDry = await admin.post(pageDryRunPath(TEST_PAGE), { isVisible: false });
    if (pageDry.status === 200 && pageDry.data?.dryRun === true && pageDry.data?.allowed === true) {
      pass('test page dry-run 200 allowed=true');
    } else {
      fail(`test page dry-run beklenen 200, alınan ${pageDry.status}`);
    }

    const modCommit = await admin.put(
      moduleCommitPath(TEST_MODULE),
      commitBody({ isVisible: false, dryRunResultId: modDry.data?.dryRunResultId })
    );
    if (modCommit.status === 200 && modCommit.data?.committed === true) {
      pass('safe module commit 200');
    } else {
      fail(`safe module commit beklenen 200, alınan ${modCommit.status}`);
    }

    if (hasSensitiveLeak(modCommit.data)) {
      fail('module commit response password/hash sızıntısı');
    }

    await conn.query('UPDATE erp_modules SET is_visible = 1 WHERE module_key = ?', [TEST_MODULE]);

    const pageCommit = await admin.put(
      pageCommitPath(TEST_PAGE),
      commitBody({ isVisible: false, dryRunResultId: pageDry.data?.dryRunResultId })
    );
    if (pageCommit.status === 200 && pageCommit.data?.committed === true) {
      pass('safe page commit 200');
    } else {
      fail(`safe page commit beklenen 200, alınan ${pageCommit.status}`);
    }

    const coreBlock = await admin.put(moduleCommitPath('core'), commitBody({ isActive: false }));
    if (coreBlock.status === 403 && coreBlock.data?.error === 'REGISTRY_TOGGLE_BLOCKED') {
      pass('core protected module commit blocked');
    } else {
      fail(`core blocked beklenen 403, alınan ${coreBlock.status}`);
    }

    const adminBlock = await admin.put(moduleCommitPath('admin'), commitBody({ isActive: false }));
    if (adminBlock.status === 403 && adminBlock.data?.error === 'REGISTRY_TOGGLE_BLOCKED') {
      pass('admin protected module commit blocked');
    } else {
      fail(`admin blocked beklenen 403, alınan ${adminBlock.status}`);
    }

    const hubBlock = await admin.put(pageCommitPath('admin.hub'), commitBody({ isVisible: false }));
    if (hubBlock.status === 403 && hubBlock.data?.error === 'REGISTRY_TOGGLE_BLOCKED') {
      pass('admin.hub protected page commit blocked');
    } else {
      fail(`admin.hub blocked beklenen 403, alınan ${hubBlock.status}`);
    }

    const homeBlock = await admin.put(pageCommitPath('core.home'), commitBody({ isVisible: false }));
    if (homeBlock.status === 403 && homeBlock.data?.error === 'REGISTRY_TOGGLE_BLOCKED') {
      pass('core.home protected page commit blocked');
    } else {
      fail(`core.home blocked beklenen 403, alınan ${homeBlock.status}`);
    }

    const viewer = new TestHttpClient();
    await viewer.login('viewer', '1234');
    const viewerDry = await viewer.post(moduleDryRunPath(TEST_MODULE), { isVisible: false });
    if (viewerDry.status === 403) {
      pass('viewer dry-run 403');
    } else {
      fail(`viewer dry-run beklenen 403, alınan ${viewerDry.status}`);
    }

    const viewerCommit = await viewer.put(moduleCommitPath(TEST_MODULE), commitBody({ isVisible: false }));
    if (viewerCommit.status === 403) {
      pass('viewer commit 403');
    } else {
      fail(`viewer commit beklenen 403, alınan ${viewerCommit.status}`);
    }

    const anon = new TestHttpClient();
    const anonDry = await anon.post(pageDryRunPath(TEST_PAGE), { isVisible: false });
    if (anonDry.status === 401) {
      pass('oturumsuz dry-run 401');
    } else {
      fail(`oturumsuz dry-run beklenen 401, alınan ${anonDry.status}`);
    }

    const anonCommit = await anon.put(pageCommitPath(TEST_PAGE), commitBody({ isVisible: true }));
    if (anonCommit.status === 401) {
      pass('oturumsuz commit 401');
    } else {
      fail(`oturumsuz commit beklenen 401, alınan ${anonCommit.status}`);
    }
  } catch (err) {
    console.error(`${TAG} Hata:`, err.message);
    failed += 1;
  } finally {
    try {
      if (snapshot) {
        await restoreRegistry(conn, snapshot);
        pass('registry rollback/restore tamamlandı');
      }
      await cleanupTestRegistry(conn);
    } catch (restoreErr) {
      console.error(`${TAG} GERİ YÜKLEME HATASI:`, restoreErr.message);
      failed += 1;
    }
    conn.release();
    await pool.end();
  }

  if (failed > 0) {
    console.error(`${TAG} ${failed} kontrol başarısız.`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti.`);
  process.exit(0);
}

main();
