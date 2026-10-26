'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { randomUUID } = require('crypto');
const { getPool } = require('../config/db');

const MIGRATIONS_ROOT = path.join(__dirname, '../../database/migrations');

/** Migration dosyalarından bağımsız; core_0001 ile aynı şema (idempotent). */
const META_BOOTSTRAP_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(128) NOT NULL PRIMARY KEY,
  module VARCHAR(32) NOT NULL,
  checksum CHAR(64) NOT NULL,
  executed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  applied_by VARCHAR(64) NULL,
  duration_ms INT UNSIGNED NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS migration_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  batch_id CHAR(36) NOT NULL,
  version VARCHAR(128) NOT NULL,
  status ENUM('pending','running','success','failed','skipped','rolled_back') NOT NULL DEFAULT 'pending',
  error_message TEXT NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  backup_run_id BIGINT UNSIGNED NULL,
  triggered_by_user_id BIGINT UNSIGNED NULL,
  INDEX idx_migration_runs_batch (batch_id),
  INDEX idx_migration_runs_version (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
];

async function ensureMigrationMetaTables(conn) {
  for (const stmt of META_BOOTSTRAP_STATEMENTS) {
    await conn.query(stmt);
  }
}

function normalizeSql(content) {
  return content.replace(/\r\n/g, '\n');
}

function checksum(content) {
  return crypto.createHash('sha256').update(normalizeSql(content), 'utf8').digest('hex');
}

function discoverMigrationFiles() {
  const files = [];

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.sql')) {
        const match = entry.name.match(/^([a-z]+)_(\d{4})_(.+)\.sql$/i);
        if (!match) {
          throw new Error(`Geçersiz migration adı: ${entry.name}`);
        }
        files.push({
          version: entry.name.replace(/\.sql$/, ''),
          module: match[1],
          seq: Number(match[2]),
          filePath: full,
          fileName: entry.name
        });
      }
    }
  }

  walk(MIGRATIONS_ROOT);

  // finance adlı listededir; dosyaları hr sıra numarasıyla iç içe geçmez.
  // hr listede yoktur. projects_0003, hr_payroll_lines oluştuktan sonra çalışsın diye ertelenir.
  // finance_0002 mal kabul satırına bağlanır. Mal kabul dosyası da ertelendiği için
  // borç tablosu ondan sonra, ikinci fazda kurulur.
  // finance_0003 finance_parties üzerine ortak firma kolonlarını ekler. Aynı fazda,
  // finance_0002'den sonra çalışmalıdır. finance_0004 alacak tabloları bu kolonlara
  // ve finance_parties'e bağlanır; 0003'ten sonra kalır. stock_0012 ertelenmez.
  const moduleOrder = ['core', 'projects', 'stock', 'purchasing', 'finance'];
  const deferred = new Set([
    'stock_0008_goods_receipts',
    'projects_0003_contracts_receipts_labor',
    'finance_0002_payables',
    'finance_0003_shared_companies',
    'finance_0004_customer_receivables',
    'finance_0007_work_areas',
    'finance_0010_project_quotes',
    'finance_0011_employee_advances',
    'finance_0012_advance_settlements'
  ]);

  return files.sort((a, b) => {
    const phaseA = deferred.has(a.version) ? 1 : 0;
    const phaseB = deferred.has(b.version) ? 1 : 0;
    if (phaseA !== phaseB) return phaseA - phaseB;
    const orderA = moduleOrder.indexOf(a.module);
    const orderB = moduleOrder.indexOf(b.module);
    const rankA = orderA === -1 ? moduleOrder.length : orderA;
    const rankB = orderB === -1 ? moduleOrder.length : orderB;
    if (rankA !== rankB) return rankA - rankB;
    return a.seq - b.seq;
  });
}

async function getAppliedMap(conn) {
  try {
    const [rows] = await conn.query('SELECT version, checksum FROM schema_migrations');
    return new Map(rows.map((r) => [r.version, r.checksum]));
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return new Map();
    throw err;
  }
}

/**
 * @param {{ appliedBy?: string, only?: string[] }} options
 * only verilirse yalnız listedeki bekleyen migration'lar uygulanır; diğer bekleyenler atlanır.
 */
async function runMigrations({ appliedBy = 'cli', only = null } = {}) {
  const files = discoverMigrationFiles();
  const selected = Array.isArray(only) && only.length ? new Set(only) : null;
  if (selected) {
    const known = new Set(files.map((f) => f.version));
    const missing = [...selected].filter((v) => !known.has(v));
    if (missing.length) throw new Error(`MIGRATION_NOT_FOUND: ${missing.join(', ')}`);
  }

  const pool = getPool();
  const conn = await pool.getConnection();
  const batchId = randomUUID();

  try {
    await ensureMigrationMetaTables(conn);
    const applied = await getAppliedMap(conn);
    const results = [];

    for (const file of files) {
      const raw = fs.readFileSync(file.filePath, 'utf8');
      const hash = checksum(raw);

      if (applied.has(file.version)) {
        const prev = applied.get(file.version);
        if (prev !== hash) {
          throw new Error(`CHECKSUM_DRIFT: ${file.version} — dosya değiştirilmiş`);
        }
        results.push({ version: file.version, status: 'skipped' });
        continue;
      }

      if (selected && !selected.has(file.version)) {
        results.push({ version: file.version, status: 'not_selected' });
        continue;
      }

      const started = Date.now();
      await conn.query(
        `INSERT INTO migration_runs (batch_id, version, status, started_at)
         VALUES (:batchId, :version, 'running', UTC_TIMESTAMP())`,
        { batchId, version: file.version }
      );

      try {
        const statements = raw
          .split(/;\s*\n/)
          .map((s) => s.trim())
          .filter(Boolean);

        for (const stmt of statements) {
          await conn.query(stmt);
        }

        const durationMs = Date.now() - started;
        await conn.query(
          `INSERT INTO schema_migrations (version, module, checksum, applied_by, duration_ms)
           VALUES (:version, :module, :checksum, :appliedBy, :durationMs)`,
          {
            version: file.version,
            module: file.module,
            checksum: hash,
            appliedBy,
            durationMs
          }
        );

        await conn.query(
          `UPDATE migration_runs
           SET status = 'success', finished_at = UTC_TIMESTAMP(), error_message = NULL
           WHERE batch_id = :batchId AND version = :version`,
          { batchId, version: file.version }
        );

        results.push({ version: file.version, status: 'success', durationMs });
      } catch (err) {
        await conn.query(
          `UPDATE migration_runs
           SET status = 'failed', finished_at = UTC_TIMESTAMP(), error_message = :msg
           WHERE batch_id = :batchId AND version = :version`,
          { batchId, version: file.version, msg: String(err.message) }
        );
        throw err;
      }
    }

    return { batchId, results };
  } finally {
    conn.release();
  }
}

async function getMigrationStatus() {
  const pool = getPool();
  const conn = await pool.getConnection();
  let appliedRows;
  try {
    await ensureMigrationMetaTables(conn);
    [appliedRows] = await conn.query(
      'SELECT version, module, checksum, executed_at, applied_by, duration_ms FROM schema_migrations ORDER BY executed_at'
    );
  } finally {
    conn.release();
  }
  const files = discoverMigrationFiles();
  const appliedMap = new Map(appliedRows.map((r) => [r.version, r]));

  return files.map((f) => {
    const applied = appliedMap.get(f.version);
    return {
      version: f.version,
      module: f.module,
      status: applied ? 'applied' : 'pending',
      executedAt: applied?.executed_at || null,
      appliedBy: applied?.applied_by || null,
      durationMs: applied?.duration_ms || null,
      checksum: applied?.checksum || null
    };
  });
}

module.exports = {
  runMigrations,
  getMigrationStatus,
  discoverMigrationFiles,
  ensureMigrationMetaTables
};
