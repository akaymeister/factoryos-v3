-- core_0001_migration_infra.sql
-- Migration altyapısı: schema_migrations + migration_runs

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(128) NOT NULL PRIMARY KEY,
  module VARCHAR(32) NOT NULL,
  checksum CHAR(64) NOT NULL,
  executed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  applied_by VARCHAR(64) NULL,
  duration_ms INT UNSIGNED NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS migration_runs (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
