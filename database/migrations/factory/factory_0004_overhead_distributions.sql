-- factory_0004_overhead_distributions.sql
-- Aşama 7 — Fabrika genel giderinin aylık kesin dağıtımı. Ölçüt yalnız proje sözleşme bedelidir (kilitli rapor tutarı).
-- Bir fabrika ve ay için tek aktif (locked) dağıtım olur. Düzeltme eski kaydı silmez; superseded yapar ve yenisini bağlar.
-- Kaynak giderlerin dağıtım anındaki hali sources tablosunda saklanır; eski proje gideri kayıtları değişmez.

CREATE TABLE IF NOT EXISTS factory_overhead_distributions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  factory_id BIGINT UNSIGNED NOT NULL,
  month_key CHAR(7) NOT NULL,
  status ENUM('locked', 'superseded') NOT NULL DEFAULT 'locked',
  reporting_currency_code CHAR(3) NOT NULL,
  pool_reporting DECIMAL(24, 6) NOT NULL,
  contract_base_reporting DECIMAL(24, 6) NOT NULL,
  source_fingerprint CHAR(64) NOT NULL,
  supersedes_id BIGINT UNSIGNED NULL,
  correction_reason VARCHAR(500) NULL,
  locked_by BIGINT UNSIGNED NULL,
  locked_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  superseded_by BIGINT UNSIGNED NULL,
  superseded_at DATETIME NULL,
  active_month_key VARCHAR(40)
    GENERATED ALWAYS AS (CASE WHEN status = 'locked' THEN CONCAT(factory_id, ':', month_key) ELSE NULL END) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fod_active_month (active_month_key),
  KEY idx_fod_month (factory_id, month_key),
  CONSTRAINT fk_fod_factory FOREIGN KEY (factory_id) REFERENCES factories (id),
  CONSTRAINT fk_fod_currency FOREIGN KEY (reporting_currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_fod_supersedes FOREIGN KEY (supersedes_id) REFERENCES factory_overhead_distributions (id),
  CONSTRAINT fk_fod_locked_by FOREIGN KEY (locked_by) REFERENCES users (id),
  CONSTRAINT fk_fod_superseded_by FOREIGN KEY (superseded_by) REFERENCES users (id),
  CONSTRAINT chk_fod_month CHECK (month_key REGEXP '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT chk_fod_amounts CHECK (pool_reporting > 0 AND contract_base_reporting > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS factory_overhead_distribution_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  distribution_id BIGINT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  contract_base_reporting DECIMAL(24, 6) NOT NULL,
  ratio DECIMAL(20, 12) NOT NULL,
  amount_reporting DECIMAL(24, 6) NOT NULL,
  contracts JSON NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fodl_project (distribution_id, project_id),
  KEY idx_fodl_project (project_id),
  CONSTRAINT fk_fodl_distribution FOREIGN KEY (distribution_id) REFERENCES factory_overhead_distributions (id),
  CONSTRAINT fk_fodl_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT chk_fodl_amounts CHECK (contract_base_reporting > 0 AND amount_reporting >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS factory_overhead_distribution_sources (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  distribution_id BIGINT UNSIGNED NOT NULL,
  source_key VARCHAR(80) NOT NULL,
  source_kind VARCHAR(32) NOT NULL,
  source_document_no VARCHAR(64) NULL,
  occurred_on DATE NOT NULL,
  category VARCHAR(32) NULL,
  included TINYINT(1) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  amount_reporting DECIMAL(24, 6) NULL,
  fx_local_per_reporting DECIMAL(24, 12) NULL,
  description VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fods_source (distribution_id, source_key),
  CONSTRAINT fk_fods_distribution FOREIGN KEY (distribution_id) REFERENCES factory_overhead_distributions (id),
  CONSTRAINT chk_fods_included CHECK (included = 0 OR amount_reporting IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
