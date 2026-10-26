'use strict';

/**
 * Gate 2A lokal test kullanıcıları — üretim seed akışına dahil değildir.
 * Kullanım: npm run seed:gate2a-test-users
 */
require('dotenv').config();
const bcrypt = require('bcrypt');
const { getPool } = require('../backend/config/db');

const TAG = '[seed:gate2a-test-users]';
const TEST_PASSWORD = '1234';
const GATE2A_STUB_PERM = 'gate2a.test.stub';

async function ensurePermission(conn, permKey, name, moduleKey) {
  await conn.query(
    `INSERT INTO permissions (perm_key, name, description, module_key)
     VALUES (?, ?, 'Gate 2A lokal test izni', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), module_key = VALUES(module_key)`,
    [permKey, name, moduleKey]
  );
  const [rows] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [
    permKey
  ]);
  return rows[0].id;
}

async function ensureRole(conn, slug, name, isSystem = 0) {
  await conn.query(
    `INSERT INTO roles (slug, name, is_system)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
    [slug, name, isSystem]
  );
  const [rows] = await conn.query('SELECT id FROM roles WHERE slug = ? LIMIT 1', [slug]);
  return rows[0];
}

async function setRolePermissions(conn, roleId, permKeys) {
  await conn.query('DELETE FROM role_permissions WHERE role_id = ?', [roleId]);
  for (const key of permKeys) {
    const [rows] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [
      key
    ]);
    if (!rows.length) throw new Error(`İzin bulunamadı: ${key}`);
    await conn.query('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
      roleId,
      rows[0].id
    ]);
  }
}

async function upsertUser(conn, { username, email, fullName, roleId }) {
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 12);
  await conn.query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active)
     VALUES (?, ?, ?, ?, ?, 'tr', 1)
     ON DUPLICATE KEY UPDATE
       password_hash = VALUES(password_hash),
       full_name = VALUES(full_name),
       role_id = VALUES(role_id),
       is_active = 1`,
    [username, email, passwordHash, fullName, roleId]
  );
  const [rows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
  return rows[0].id;
}

async function ensurePosition(conn, code, name) {
  await conn.query(
    `INSERT INTO positions (code, name, is_active)
     VALUES (?, ?, 1)
     ON DUPLICATE KEY UPDATE name = VALUES(name), is_active = 1`,
    [code, name]
  );
  const [rows] = await conn.query('SELECT id FROM positions WHERE code = ? LIMIT 1', [code]);
  return rows[0].id;
}

async function setPositionPermissions(conn, positionId, permKeys) {
  await conn.query('DELETE FROM position_permissions WHERE position_id = ?', [positionId]);
  for (const key of permKeys) {
    const [rows] = await conn.query('SELECT id FROM permissions WHERE perm_key = ? LIMIT 1', [key]);
    if (!rows.length) throw new Error(`İzin bulunamadı: ${key}`);
    await conn.query(
      'INSERT IGNORE INTO position_permissions (position_id, permission_id) VALUES (?, ?)',
      [positionId, rows[0].id]
    );
  }
}

async function linkEmployee(conn, userId, positionId, fullName) {
  await conn.query(
    `INSERT INTO employees (user_id, position_id, full_name, is_active)
     VALUES (?, ?, ?, 1)
     ON DUPLICATE KEY UPDATE position_id = VALUES(position_id), full_name = VALUES(full_name), is_active = 1`,
    [userId, positionId, fullName]
  );
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error(`${TAG} Bu script yalnızca lokal Gate 2A test içindir.`);
    process.exit(1);
  }

  const pool = getPool();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    await ensurePermission(conn, GATE2A_STUB_PERM, 'Gate 2A test stub', 'core');

    const viewerRole = await ensureRole(conn, 'viewer', 'İzleyici', 1);
    await setRolePermissions(conn, viewerRole.id, ['module.core', 'core.home.view']);

    const testRole = await ensureRole(conn, 'gate2a_test_permission', 'Gate 2A Test Permission', 0);
    await setRolePermissions(conn, testRole.id, [GATE2A_STUB_PERM]);

    const viewerId = await upsertUser(conn, {
      username: 'viewer',
      email: 'viewer@factoryos.local',
      fullName: 'Gate2A Viewer',
      roleId: viewerRole.id
    });

    const testerId = await upsertUser(conn, {
      username: 'permission_tester',
      email: 'permission_tester@factoryos.local',
      fullName: 'Gate2A Permission Tester',
      roleId: testRole.id
    });

    const positionId = await ensurePosition(conn, 'gate2a_test_pos', 'Gate 2A Test Position');
    await setPositionPermissions(conn, positionId, ['admin.registry.view']);
    await linkEmployee(conn, testerId, positionId, 'Gate2A Permission Tester');

    await conn.commit();

    console.log(`${TAG} Tamamlandı (lokal test — şifre: ${TEST_PASSWORD})`);
    console.log(`  viewer            → rol: viewer (core.home.view)`);
    console.log(`  permission_tester → rol: gate2a_test_permission + pozisyon: admin.registry.view`);
    console.log(`  admin kullanıcısı değiştirilmedi.`);
    process.exit(0);
  } catch (err) {
    await conn.rollback();
    console.error(`${TAG} Hata:`, err.message);
    process.exit(1);
  } finally {
    conn.release();
    await pool.end();
  }
}

main();
