'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const { getPool } = require('../backend/config/db');

const SEEDS_DIR = path.join(__dirname, '../database/seeds');

/** Gate 1 lokal test şifresi — üretimde kullanmayın. */
const LOCAL_DEFAULT_ADMIN_PASSWORD = '1234';

async function runSqlFile(conn, filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const statements = raw
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await conn.query(stmt);
  }
}

async function seedAdminUser(conn) {
  const [roles] = await conn.query(
    "SELECT id FROM roles WHERE slug = 'super_admin' LIMIT 1"
  );
  if (!roles.length) throw new Error('super_admin rolü bulunamadı');

  const passwordHash = await bcrypt.hash(LOCAL_DEFAULT_ADMIN_PASSWORD, 12);
  await conn.query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id, preferred_locale, is_active)
     VALUES ('admin', 'admin@factoryos.local', ?, 'SÜPER YÖNETİCİ', ?, 'tr', 1)
     ON DUPLICATE KEY UPDATE
       password_hash = VALUES(password_hash),
       full_name = VALUES(full_name),
       role_id = VALUES(role_id),
       is_active = 1`,
    [passwordHash, roles[0].id]
  );

  const [users] = await conn.query("SELECT id FROM users WHERE username = 'admin' LIMIT 1");
  const [perms] = await conn.query('SELECT id FROM permissions');

  for (const perm of perms) {
    await conn.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
      [roles[0].id, perm.id]
    );
  }

  console.log(`Admin kullanıcı hazır: admin / ${LOCAL_DEFAULT_ADMIN_PASSWORD} (yalnızca lokal test)`);
  return users[0]?.id;
}

(async () => {
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const files = fs
      .readdirSync(SEEDS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      console.log('Seed:', file);
      await runSqlFile(conn, path.join(SEEDS_DIR, file));
    }

    await seedAdminUser(conn);
    await conn.commit();
    console.log('Seed tamamlandı.');
    process.exit(0);
  } catch (err) {
    await conn.rollback();
    console.error('Seed hatası:', err.message);
    process.exit(1);
  } finally {
    conn.release();
    await pool.end();
  }
})();
