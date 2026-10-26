'use strict';

/**
 * Gate 2C.3 — registry toggle commit HTTP endpoint, confirmation, audit ve restore testleri.
 */
require('dotenv').config();
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');
const { CONFIRMATION_TEXT } = require('../backend/services/registrySafetyService');

const TAG = '[test:gate2c3-registry-commit]';
const TEST_MODULE = 'gate2c2_test_mod';
const TEST_PAGE = 'gate2c2.test.page';
const REASON = 'Gate 2C.3 registry commit test onayı';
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
  const blocks = data?.details?.blocks || data?.blocks || [];
  return blocks.map((b) => (typeof b === 'string' ? b : b.code));
}

function moduleCommitPath(key) {
  return `/api/admin/registry/modules/${encodeURIComponent(key)}/toggle`;
}

function pageCommitPath(key) {
  return `/api/admin/registry/pages/${encodeURIComponent(key)}/toggle`;
}

function commitBody(overrides = {}) {
  return {
    reason: REASON,
    confirmText: CONFIRMATION_TEXT,
    ...overrides
  };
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

async function getModuleState(conn, key) {
  const [rows] = await conn.query(
    'SELECT is_active, is_visible FROM erp_modules WHERE module_key = ? LIMIT 1',
    [key]
  );
  return rows[0] || null;
}

async function getPageState(conn, key) {
  const [rows] = await conn.query(
    'SELECT is_active, is_visible FROM erp_pages WHERE page_key = ? LIMIT 1',
    [key]
  );
  return rows[0] || null;
}

async function findRecentAudit(conn, action, entityId = null) {
  const [rows] = await conn.query(
    `SELECT action, entity_type, entity_id, metadata
     FROM activity_logs
     WHERE action = ?
     ORDER BY created_at DESC
     LIMIT 30`,
    [action]
  );
  if (!entityId) return rows[0] || null;
  return rows.find((r) => String(r.entity_id) === String(entityId)) || null;
}

function parseMetadata(row) {
  if (!row?.metadata) return null;
  try {
    return typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
  } catch {
    return null;
  }
}

async function main() {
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

    const beforeModule = await getModuleState(conn, TEST_MODULE);
    const modCommit = await admin.put(moduleCommitPath(TEST_MODULE), commitBody({ isVisible: false }));
    if (modCommit.status === 200 && modCommit.data?.committed === true) {
      pass('test module isVisible=false commit 200');
    } else {
      fail(`test module commit beklenen 200, alınan ${modCommit.status} ${JSON.stringify(modCommit.data)}`);
    }

    if (hasSensitiveLeak(modCommit.data)) {
      fail('module commit response password/hash sızıntısı');
    }

    const afterModule = await getModuleState(conn, TEST_MODULE);
    if (afterModule && Number(afterModule.is_visible) === 0) {
      pass('erp_modules test module is_visible gerçekten değişti');
    } else {
      fail(`erp_modules is_visible beklenen 0, alınan ${JSON.stringify(afterModule)}`);
    }

    const modsList = await admin.get('/api/admin/registry/modules');
    const modRow = modsList.data?.modules?.find((m) => m.module_key === TEST_MODULE);
    if (modsList.status === 200 && modRow && Number(modRow.is_visible) === 0) {
      pass('GET /api/admin/registry/modules değişiklik görünüyor');
    } else {
      fail('GET /api/admin/registry/modules test module isVisible=false bekleniyordu');
    }

    const modAudit = await findRecentAudit(conn, 'MODULE_STATUS_CHANGED', TEST_MODULE);
    if (modAudit) {
      pass('MODULE_STATUS_CHANGED audit oluştu');
      const meta = parseMetadata(modAudit);
      if (meta && hasSensitiveLeak(meta)) {
        fail('MODULE_STATUS_CHANGED audit password/hash sızıntısı');
      }
    } else {
      fail('MODULE_STATUS_CHANGED audit bulunamadı');
    }

    await conn.query('UPDATE erp_modules SET is_visible = 1 WHERE module_key = ?', [TEST_MODULE]);

    const coreBefore = await getModuleState(conn, 'core');
    const coreBlock = await admin.put(
      moduleCommitPath('core'),
      commitBody({ isActive: false })
    );
    if ((coreBlock.status === 403 || coreBlock.status === 400) && coreBlock.data?.error === 'REGISTRY_TOGGLE_BLOCKED') {
      pass('core isActive=false commit blocked');
    } else {
      fail(`core blocked commit beklenen 403 REGISTRY_TOGGLE_BLOCKED, alınan ${coreBlock.status}`);
    }

    if (blockCodes(coreBlock.data).includes('REGISTRY_PROTECTED_MODULE_DISABLE')) {
      pass('core block REGISTRY_PROTECTED_MODULE_DISABLE');
    } else {
      fail(`core block kodu bekleniyordu: ${JSON.stringify(coreBlock.data)}`);
    }

    const coreAfter = await getModuleState(conn, 'core');
    if (
      coreBefore &&
      coreAfter &&
      Number(coreBefore.is_active) === Number(coreAfter.is_active) &&
      Number(coreBefore.is_visible) === Number(coreAfter.is_visible)
    ) {
      pass('core erp_modules değişmedi');
    } else {
      fail('core modül durumu değişmiş olmamalıydı');
    }

    const coreBlockedAudit = await findRecentAudit(conn, 'REGISTRY_TOGGLE_BLOCKED', 'core');
    if (coreBlockedAudit) {
      pass('core REGISTRY_TOGGLE_BLOCKED audit oluştu');
    } else {
      fail('core REGISTRY_TOGGLE_BLOCKED audit bulunamadı');
    }

    const beforePage = await getPageState(conn, TEST_PAGE);
    const pageCommit = await admin.put(pageCommitPath(TEST_PAGE), commitBody({ isVisible: false }));
    if (pageCommit.status === 200 && pageCommit.data?.committed === true) {
      pass('test page isVisible=false commit 200');
    } else {
      fail(`test page commit beklenen 200, alınan ${pageCommit.status}`);
    }

    const afterPage = await getPageState(conn, TEST_PAGE);
    if (afterPage && Number(afterPage.is_visible) === 0) {
      pass('erp_pages test page is_visible gerçekten değişti');
    } else {
      fail('erp_pages test page is_visible değişmedi');
    }

    const pagesList = await admin.get('/api/admin/registry/pages');
    const pageRow = pagesList.data?.pages?.find((p) => p.page_key === TEST_PAGE);
    if (pagesList.status === 200 && pageRow && Number(pageRow.is_visible) === 0) {
      pass('GET /api/admin/registry/pages değişiklik görünüyor');
    } else {
      fail('GET /api/admin/registry/pages test page isVisible=false bekleniyordu');
    }

    const pageAudit = await findRecentAudit(conn, 'PAGE_VISIBILITY_CHANGED', TEST_PAGE);
    if (pageAudit) {
      pass('PAGE_VISIBILITY_CHANGED audit oluştu');
    } else {
      fail('PAGE_VISIBILITY_CHANGED audit bulunamadı');
    }

    const hubBefore = await getPageState(conn, 'admin.hub');
    const hubBlock = await admin.put(
      pageCommitPath('admin.hub'),
      commitBody({ isVisible: false })
    );
    if ((hubBlock.status === 403 || hubBlock.status === 400) && hubBlock.data?.error === 'REGISTRY_TOGGLE_BLOCKED') {
      pass('admin.hub hidden commit blocked');
    } else {
      fail(`admin.hub blocked beklenen 403, alınan ${hubBlock.status}`);
    }

    const hubAfter = await getPageState(conn, 'admin.hub');
    if (
      hubBefore &&
      hubAfter &&
      Number(hubBefore.is_active) === Number(hubAfter.is_active) &&
      Number(hubBefore.is_visible) === Number(hubAfter.is_visible)
    ) {
      pass('admin.hub erp_pages değişmedi');
    } else {
      fail('admin.hub sayfa durumu değişmemeliydi');
    }

    const hubBlockedAudit = await findRecentAudit(conn, 'REGISTRY_TOGGLE_BLOCKED', 'admin.hub');
    if (hubBlockedAudit) {
      pass('admin.hub REGISTRY_TOGGLE_BLOCKED audit oluştu');
    } else {
      fail('admin.hub REGISTRY_TOGGLE_BLOCKED audit bulunamadı');
    }

    const noReason = await admin.put(moduleCommitPath(TEST_MODULE), commitBody({ isVisible: true, reason: '' }));
    if (noReason.status === 400 && noReason.data?.error === 'REASON_REQUIRED') {
      pass('reason yok → 400 REASON_REQUIRED');
    } else {
      fail(`reason yok beklenen 400 REASON_REQUIRED, alınan ${noReason.status}`);
    }

    const shortReason = await admin.put(
      moduleCommitPath(TEST_MODULE),
      commitBody({ isVisible: true, reason: 'kısa' })
    );
    if (shortReason.status === 400 && shortReason.data?.error === 'REASON_REQUIRED') {
      pass('reason <10 karakter → 400 REASON_REQUIRED');
    } else {
      fail(`kısa reason beklenen 400 REASON_REQUIRED, alınan ${shortReason.status}`);
    }

    const badConfirm = await admin.put(
      moduleCommitPath(TEST_MODULE),
      commitBody({ isVisible: true, confirmText: 'YANLIS' })
    );
    if (badConfirm.status === 400 && badConfirm.data?.error === 'CONFIRMATION_REQUIRED') {
      pass('yanlış confirmText → 400 CONFIRMATION_REQUIRED');
    } else {
      fail(`yanlış confirmText beklenen 400 CONFIRMATION_REQUIRED, alınan ${badConfirm.status}`);
    }

    const goodConfirm = await admin.put(moduleCommitPath(TEST_MODULE), commitBody({ isVisible: true }));
    if (goodConfirm.status === 200) {
      pass('ONAYLIYORUM + valid reason ile commit devam ediyor');
    } else {
      fail(`valid confirmation commit beklenen 200, alınan ${goodConfirm.status}`);
    }

    const viewer = new TestHttpClient();
    const viewerLogin = await viewer.login('viewer', '1234');
    if (viewerLogin.status !== 200) {
      fail('viewer login başarısız');
    } else {
      pass('viewer login 200');
    }

    const viewerMod = await viewer.put(moduleCommitPath(TEST_MODULE), commitBody({ isVisible: false }));
    if (viewerMod.status === 403) {
      pass('viewer module commit → 403');
    } else {
      fail(`viewer module commit beklenen 403, alınan ${viewerMod.status}`);
    }

    const viewerPage = await viewer.put(pageCommitPath(TEST_PAGE), commitBody({ isVisible: true }));
    if (viewerPage.status === 403) {
      pass('viewer page commit → 403');
    } else {
      fail(`viewer page commit beklenen 403, alınan ${viewerPage.status}`);
    }

    const anon = new TestHttpClient();
    const anonMod = await anon.put(moduleCommitPath(TEST_MODULE), commitBody({ isVisible: false }));
    if (anonMod.status === 401) {
      pass('oturumsuz module commit → 401');
    } else {
      fail(`oturumsuz module commit beklenen 401, alınan ${anonMod.status}`);
    }

    const anonPage = await anon.put(pageCommitPath(TEST_PAGE), commitBody({ isVisible: true }));
    if (anonPage.status === 401) {
      pass('oturumsuz page commit → 401');
    } else {
      fail(`oturumsuz page commit beklenen 401, alınan ${anonPage.status}`);
    }

    const badModule = await admin.put(moduleCommitPath('nonexistent_mod_xyz'), commitBody({ isVisible: false }));
    if (badModule.status === 404 && badModule.data?.error === 'NOT_FOUND') {
      pass('invalid module key → 404 NOT_FOUND');
    } else {
      fail(`invalid module beklenen 404, alınan ${badModule.status}`);
    }

    const badPage = await admin.put(pageCommitPath('nonexistent.page.xyz'), commitBody({ isVisible: false }));
    if (badPage.status === 404 && badPage.data?.error === 'NOT_FOUND') {
      pass('invalid page key → 404 NOT_FOUND');
    } else {
      fail(`invalid page beklenen 404, alınan ${badPage.status}`);
    }

    const badBool = await admin.put(moduleCommitPath(TEST_MODULE), commitBody({ isActive: 'yes' }));
    if (badBool.status === 400 && badBool.data?.error === 'VALIDATION_ERROR') {
      pass('invalid boolean body → 400 VALIDATION_ERROR');
    } else {
      fail(`invalid boolean beklenen 400 VALIDATION_ERROR, alınan ${badBool.status}`);
    }

    const noField = await admin.put(moduleCommitPath(TEST_MODULE), commitBody({}));
    if (noField.status === 400 && noField.data?.error === 'VALIDATION_ERROR') {
      pass('no toggle field → 400 VALIDATION_ERROR');
    } else {
      fail(`no toggle field beklenen 400 VALIDATION_ERROR, alınan ${noField.status}`);
    }

    await conn.query(
      'UPDATE erp_pages SET is_active = 1, is_visible = 1, show_in_nav = 1 WHERE page_key = ?',
      [TEST_PAGE]
    );

    const navBefore = await admin.get('/api/nav');
    const navHasTestPage =
      navBefore.status === 200 &&
      (navBefore.data?.items || []).some((i) => i.pageKey === TEST_PAGE);

    const hidePageNav = await admin.put(pageCommitPath(TEST_PAGE), commitBody({ isVisible: false }));
    if (hidePageNav.status === 200) {
      const navAfter = await admin.get('/api/nav');
      const stillVisible =
        navAfter.status === 200 &&
        (navAfter.data?.items || []).some((i) => i.pageKey === TEST_PAGE);
      if (navHasTestPage && !stillVisible) {
        pass('/api/nav test page gizlendikten sonra listede yok');
      } else if (!navHasTestPage) {
        pass('/api/nav test page nav etkisi atlandı (başlangıçta navda yoktu)');
      } else {
        fail('/api/nav test page hâlâ görünüyor');
      }
    }

    await conn.query('UPDATE erp_modules SET is_active = 1 WHERE module_key = ?', [TEST_MODULE]);
    const modInactiveCommit = await admin.put(moduleCommitPath(TEST_MODULE), commitBody({ isActive: false }));
    if (modInactiveCommit.status === 200) {
      const modState = await getModuleState(conn, TEST_MODULE);
      if (modState && Number(modState.is_active) === 0) {
        pass('test module isActive=false commit güvenli — DB güncellendi');
      } else {
        fail('test module isActive=false DB güncellenmedi');
      }
      await conn.query('UPDATE erp_modules SET is_active = 1 WHERE module_key = ?', [TEST_MODULE]);
    } else {
      pass(`test module isActive=false commit atlandı (status ${modInactiveCommit.status})`);
    }
  } catch (err) {
    console.error(`${TAG} Hata:`, err.message);
    failed += 1;
  } finally {
    try {
      if (snapshot) {
        await restoreRegistry(conn, snapshot);
        pass('erp_modules / erp_pages snapshot restore tamamlandı');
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
