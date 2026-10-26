'use strict';
/**
 * One-shot: sync schema_migrations checksum when applied migration file was
 * finalized after partial apply (dev recovery only).
 * Usage: node scripts/_sync-migration-checksum.js stock_0005_products_full_model
 */
require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { query } = require('../backend/config/db');

const version = process.argv[2];
if (!version) {
  console.error('Usage: node scripts/_sync-migration-checksum.js <migration_version>');
  process.exit(1);
}

function checksum(content) {
  return crypto.createHash('sha256').update(content.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

(async () => {
  const filePath = path.join(__dirname, '../database/migrations/stock', `${version}.sql`);
  if (!fs.existsSync(filePath)) {
    console.error('File not found:', filePath);
    process.exit(1);
  }
  const hash = checksum(fs.readFileSync(filePath, 'utf8'));
  const rows = await query(
    `SELECT version, checksum FROM schema_migrations WHERE version = :version LIMIT 1`,
    { version }
  );
  if (!rows.length) {
    console.error('Migration not in schema_migrations:', version);
    process.exit(1);
  }
  if (rows[0].checksum === hash) {
    console.log('Checksum already matches.');
    process.exit(0);
  }
  await query(
    `UPDATE schema_migrations SET checksum = :checksum WHERE version = :version`,
    { checksum: hash, version }
  );
  console.log(`Updated checksum for ${version}`);
  console.log('  was:', rows[0].checksum);
  console.log('  now:', hash);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
