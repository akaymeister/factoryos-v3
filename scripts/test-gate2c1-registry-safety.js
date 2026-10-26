'use strict';

/**
 * Gate 2C.1 — registrySafetyService doğrulaması.
 * DB'ye kalıcı yazım yapmaz; geçici test verisi finally ile geri yüklenir.
 */
require('dotenv').config();
const bcrypt = require('bcrypt');
const { getPool } = require('../backend/config/db');
const {
  getProtectedRegistryKeys,
  evaluateModuleToggle,
  evaluatePageToggle,
  validateRegistryConfirmation,
  buildRegistryAuditPayload,
  CONFIRMATION_TEXT,
  MIN_REASON_LENGTH
} = require('../backend/services/registrySafetyService');

const TAG = '[test:gate2c1-registry-safety]';
const TEST_MODULE = 'gate2c1_test_mod';
const TEST_PAGE = 'gate2c1.test.page';
const TEST_ROLE_SLUG = 'gate2c1_registry_actor';
const TEST_USER = 'gate2c1_registry_actor';
const REASON = 'Gate 2C.1 registry safety test onayı';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function assert(condition, msg) {
  if (!condition) {
    fail(msg);
    return false;
  }
  pass(msg);
  return true;
}

function hasSensitiveLeak(obj) {
  return /password_hash|passwordHash|"password"\s*:/i.test(JSON.stringify(obj));
}

async function snapshotRegistryTables(conn) {
  const [modules] = await conn.query(
    'SELECT module_key, is_active, is_visible FROM erp_modules ORDER BY module_key'
  );
  const [pages] = await conn.query(
    'SELECT page_key, module_key, is_active, is_visible, show_in_nav FROM erp_pages ORDER BY page_key'
  );
  return { modules: JSON.stringify(modules), pages: JSON.stringify(pages) };
}

async function getAdminUserId(conn) {
  const [rows] = await conn.query(
    `SELECT u.id FROM users u INNER JOIN roles r ON r.id = u.role_id WHERE r.slug = 'super_admin' LIMIT 1`
  );
  return rows[0]?.id ?? null;
}

async function ensureTestModule(conn) {
  await conn.query(
    `INSERT INTO erp_modules (module_key, name_i18n_key, sort_order, is_active, is_visible)
     VALUES (?, 'gate2c1.test.module', 999, 1, 1)
     ON DUPLICATE KEY UPDATE is_active = 1, is_visible = 1`,
    [TEST_MODULE]
  );
  await conn.query(
    `INSERT INTO erp_pages
      (page_key, module_key, path, name_i18n_key, required_permissions, is_active, is_visible, show_in_nav, sort_order)
     VALUES (?, ?, 'gate2c1-test.html', 'gate2c1.test.page', '[]', 1, 1, 1, 999)
     ON DUPLICATE KEY UPDATE is_active = 1, is_visible = 1, show_in_nav = 1`,
    [TEST_PAGE, TEST_MODULE]
  );
}

async function ensureLimitedActor(conn) {
  await conn.query(
    `INSERT INTO roles (slug, name, is_system) VALUES (?, 'Gate 2C.1 Registry Actor', 0)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
    [TEST_ROLE_SLUG]
  );
  const [roleRows] = await conn.query('SELECT id FROM roles WHERE slug = ? LIMIT 1', [TEST_ROLE_SLUG]);
  const roleId = roleRows[0].id;

  await conn.query('DELETE FROM role_permissions WHERE role_id = ?', [roleId]);
  for (const key of ['module.core', 'core.home.view', 'module.admin', 'admin.hub.view', 'admin.registry.manage']) {
    const [perm] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [key]);
    if (perm.length) {
      await conn.query('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
        roleId,
        perm[0].id
      ]);
    }
  }

  const passwordHash = await bcrypt.hash('1234', 12);
  await conn.query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active)
     VALUES (?, ?, ?, 'Gate 2C.1 Actor', ?, 'tr', 1)
     ON DUPLICATE KEY UPDATE role_id = VALUES(role_id), is_active = 1`,
    [TEST_USER, `${TEST_USER}@factoryos.local`, passwordHash, roleId]
  );
  const [userRows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [TEST_USER]);
  return userRows[0].id;
}

async function cleanupTestData(conn) {
  await conn.query('DELETE FROM erp_page_cards WHERE page_key = ?', [TEST_PAGE]);
  await conn.query('DELETE FROM erp_page_actions WHERE page_key = ?', [TEST_PAGE]);
  await conn.query('DELETE FROM erp_pages WHERE page_key = ?', [TEST_PAGE]);
  await conn.query('DELETE FROM erp_modules WHERE module_key = ?', [TEST_MODULE]);

  const [userRows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [TEST_USER]);
  if (userRows.length) {
    await conn.query('DELETE FROM employees WHERE user_id = ?', [userRows[0].id]);
    await conn.query('DELETE FROM user_permissions WHERE user_id = ?', [userRows[0].id]);
    await conn.query('DELETE FROM users WHERE id = ?', [userRows[0].id]);
  }
  await conn.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE slug = ?)', [
    TEST_ROLE_SLUG
  ]);
  await conn.query('DELETE FROM roles WHERE slug = ?', [TEST_ROLE_SLUG]);
}

async function main() {
  const pool = getPool();
  const conn = await pool.getConnection();
  let beforeSnapshot = null;

  try {
    beforeSnapshot = await snapshotRegistryTables(conn);
    await ensureTestModule(conn);
    const afterSetupSnapshot = await snapshotRegistryTables(conn);
    const adminUserId = await getAdminUserId(conn);
    const actorUserId = await ensureLimitedActor(conn);

    if (!adminUserId) {
      console.error(`${TAG} super_admin kullanıcı bulunamadı`);
      process.exit(1);
    }

    const protectedKeys = getProtectedRegistryKeys();
    assert(
      protectedKeys.protectedModules.includes('core') &&
        protectedKeys.protectedModules.includes('admin'),
      'getProtectedRegistryKeys protectedModules core/admin'
    );
    assert(
      protectedKeys.protectedPages.includes('core.home') &&
        protectedKeys.protectedPages.includes('admin.hub'),
      'getProtectedRegistryKeys protectedPages core.home/admin.hub'
    );

    const coreBlock = await evaluateModuleToggle({
      actorUserId: adminUserId,
      moduleKey: 'core',
      nextIsActive: false,
      nextIsVisible: true,
      reason: 'test',
      dryRun: true
    });
    assert(coreBlock.allowed === false, 'core module inactive blocked');
    assert(
      (coreBlock.blocks || []).some((b) => b.code === 'REGISTRY_PROTECTED_MODULE_DISABLE'),
      'core block kodu REGISTRY_PROTECTED_MODULE_DISABLE'
    );

    const adminBlock = await evaluateModuleToggle({
      actorUserId: adminUserId,
      moduleKey: 'admin',
      nextIsActive: false,
      nextIsVisible: true,
      reason: 'test',
      dryRun: true
    });
    assert(adminBlock.allowed === false, 'admin module inactive blocked');
    assert(
      (adminBlock.blocks || []).some((b) => b.code === 'REGISTRY_PROTECTED_MODULE_DISABLE'),
      'admin block kodu REGISTRY_PROTECTED_MODULE_DISABLE'
    );

    const adminHubHidden = await evaluatePageToggle({
      actorUserId: adminUserId,
      pageKey: 'admin.hub',
      nextIsActive: true,
      nextIsVisible: false,
      reason: 'test',
      dryRun: true
    });
    assert(adminHubHidden.allowed === false, 'admin.hub hidden blocked');
    assert(
      (adminHubHidden.blocks || []).some((b) => b.code === 'REGISTRY_PROTECTED_PAGE_HIDDEN'),
      'admin.hub hidden block kodu'
    );

    const adminHubInactive = await evaluatePageToggle({
      actorUserId: adminUserId,
      pageKey: 'admin.hub',
      nextIsActive: false,
      nextIsVisible: true,
      reason: 'test',
      dryRun: true
    });
    assert(adminHubInactive.allowed === false, 'admin.hub inactive blocked');

    const coreHomeHidden = await evaluatePageToggle({
      actorUserId: adminUserId,
      pageKey: 'core.home',
      nextIsActive: true,
      nextIsVisible: false,
      reason: 'test',
      dryRun: true
    });
    assert(coreHomeHidden.allowed === false, 'core.home hidden blocked');

    const coreHomeInactive = await evaluatePageToggle({
      actorUserId: adminUserId,
      pageKey: 'core.home',
      nextIsActive: false,
      nextIsVisible: true,
      reason: 'test',
      dryRun: true
    });
    assert(coreHomeInactive.allowed === false, 'core.home inactive blocked');

    const safeModuleToggle = await evaluateModuleToggle({
      actorUserId: adminUserId,
      moduleKey: TEST_MODULE,
      nextIsActive: true,
      nextIsVisible: false,
      reason: 'test',
      dryRun: true
    });
    assert(
      safeModuleToggle.allowed === true || safeModuleToggle.requiresConfirmation === true,
      'güvenli test modülü toggle allowed veya requiresConfirmation'
    );

    const safePageToggle = await evaluatePageToggle({
      actorUserId: adminUserId,
      pageKey: TEST_PAGE,
      nextIsActive: true,
      nextIsVisible: false,
      reason: 'test',
      dryRun: true
    });
    assert(
      safePageToggle.allowed === true,
      'güvenli test page toggle allowed'
    );
    assert(
      safePageToggle.requiresConfirmation === true,
      'güvenli test page toggle requiresConfirmation'
    );

    const actorLockout = await evaluateModuleToggle({
      actorUserId,
      moduleKey: 'admin',
      nextIsActive: false,
      nextIsVisible: true,
      reason: 'test',
      dryRun: true
    });
    assert(actorLockout.allowed === false, 'actor admin module disable blocked (self-lockout)');

    const riskyEval = await evaluatePageToggle({
      actorUserId: adminUserId,
      pageKey: TEST_PAGE,
      nextIsActive: true,
      nextIsVisible: false,
      dryRun: true
    });
    assert(riskyEval.requiresConfirmation === true, 'riskli toggle requiresConfirmation true');

    const noConfirm = validateRegistryConfirmation({
      requiresConfirmation: true,
      confirmText: 'YANLIS',
      reason: REASON
    });
    assert(noConfirm.valid === false, 'confirmation yoksa geçersiz');

    const validConfirm = validateRegistryConfirmation({
      requiresConfirmation: true,
      confirmText: CONFIRMATION_TEXT,
      reason: REASON
    });
    assert(validConfirm.valid === true, `valid ONAYLIYORUM + reason (min ${MIN_REASON_LENGTH})`);

    const audit = buildRegistryAuditPayload({
      actorUserId: adminUserId,
      targetType: 'module',
      targetKey: TEST_MODULE,
      changedFields: ['is_visible'],
      before: { is_visible: true },
      after: { is_visible: false },
      reason: REASON,
      risks: [{ code: 'TEST' }],
      blocks: []
    });
    assert(!hasSensitiveLeak(audit), 'audit payload password/hash yok');

    const afterSnapshot = await snapshotRegistryTables(conn);
    assert(afterSetupSnapshot.modules === afterSnapshot.modules, 'erp_modules servis sonrası değişmedi');
    assert(afterSetupSnapshot.pages === afterSnapshot.pages, 'erp_pages servis sonrası değişmedi');
  } finally {
    await cleanupTestData(conn);
    if (beforeSnapshot) {
      const finalSnapshot = await snapshotRegistryTables(conn);
      if (
        finalSnapshot.modules !== beforeSnapshot.modules ||
        finalSnapshot.pages !== beforeSnapshot.pages
      ) {
        fail('registry tabloları test öncesi duruma dönmedi');
      } else {
        pass('registry tabloları restore doğrulandı');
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
