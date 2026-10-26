'use strict';
/**
 * Test kullanıcı / rol / pozisyon envanteri — silme yapmaz, raporlar.
 */
require('dotenv').config();
const { getPool } = require('../backend/config/db');

const TAG = '[report:test-data]';

async function main() {
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    const [users] = await conn.query(
      `SELECT username, full_name, email, is_active, archived_at FROM users ORDER BY username`
    );
    const [roles] = await conn.query(`SELECT slug, name, is_system, is_active FROM roles ORDER BY name`);
    const [positions] = await conn.query(`SELECT code, name, is_active FROM positions ORDER BY name`);

    const testUserPattern = /^(viewer|permission_tester|gate2a_|test_|temp_)/i;
    const testUsers = users.filter((u) => testUserPattern.test(u.username));
    const prodUsers = users.filter((u) => !testUserPattern.test(u.username));

    console.log(`${TAG} === ÜRETİM / GERÇEK KULLANICILAR (${prodUsers.length}) ===`);
    for (const u of prodUsers) {
      console.log(`  ${u.username} — ${u.full_name} — aktif:${u.is_active} arşiv:${u.archived_at ? 'evet' : 'hayır'}`);
    }

    console.log(`${TAG} === TEST KULLANICILAR (${testUsers.length}) — panelde varsayılan gizli ===`);
    for (const u of testUsers) {
      console.log(`  ${u.username} — ${u.full_name}`);
    }

    console.log(`${TAG} === ROLLER ===`);
    for (const r of roles) {
      const flag = /gate2a|test/i.test(r.slug) ? ' [TEST]' : '';
      console.log(`  ${r.name} — sistem:${r.is_system} aktif:${r.is_active}${flag}`);
    }

    console.log(`${TAG} === POZİSYONLAR ===`);
    for (const p of positions) {
      const flag = /gate2a|test/i.test(p.code) ? ' [TEST]' : '';
      console.log(`  ${p.name} — aktif:${p.is_active}${flag}`);
    }

    console.log(`${TAG} Not: Test seed yalnızca npm run seed:gate2a-test-users ile oluşur; normal db:seed içinde değildir.`);
  } finally {
    conn.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
