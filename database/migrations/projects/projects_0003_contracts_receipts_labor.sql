-- Proje sözleşmesi, bedel kalemi, tahsilat ve kilitli işçilik payı.
-- Kur: 1 rapor para birimi = fx_local_per_reporting yerel. Rapor = yerel / kur.
-- Kilitli tutarlar kayıt gününden sonra üst bar kuruyla yeniden yazılmaz.

CREATE TABLE IF NOT EXISTS project_contracts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  contract_no VARCHAR(64) NOT NULL,
  counterparty VARCHAR(256) NOT NULL,
  signed_on DATE NOT NULL,
  description TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_project_contract_no (project_id, contract_no),
  KEY idx_project_contract_project (project_id),
  CONSTRAINT fk_project_contract_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_project_contract_created FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_project_contract_updated FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_contract_files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  contract_id BIGINT UNSIGNED NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(128) NULL,
  file_size INT UNSIGNED NOT NULL,
  storage_ref VARCHAR(512) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_project_contract_file (contract_id),
  CONSTRAINT fk_project_contract_file FOREIGN KEY (contract_id) REFERENCES project_contracts (id) ON DELETE CASCADE,
  CONSTRAINT fk_project_contract_file_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_contract_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  contract_id BIGINT UNSIGNED NOT NULL,
  line_name VARCHAR(256) NOT NULL,
  amount DECIMAL(24,6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  documentation_status ENUM('official_invoiced', 'undocumented') NOT NULL DEFAULT 'undocumented',
  fx_local_per_reporting DECIMAL(24,12) NOT NULL,
  fx_pair_base CHAR(3) NULL,
  fx_pair_quote CHAR(3) NULL,
  fx_pair_rate DECIMAL(24,12) NULL,
  amount_local_locked DECIMAL(24,6) NOT NULL,
  amount_reporting_locked DECIMAL(24,6) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_project_contract_line (contract_id),
  CONSTRAINT fk_project_contract_line FOREIGN KEY (contract_id) REFERENCES project_contracts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_receipts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  received_on DATE NOT NULL,
  amount DECIMAL(24,6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  payment_method ENUM('bank', 'cash', 'card', 'other') NOT NULL,
  note VARCHAR(1000) NULL,
  fx_local_per_reporting DECIMAL(24,12) NOT NULL,
  fx_pair_base CHAR(3) NULL,
  fx_pair_quote CHAR(3) NULL,
  fx_pair_rate DECIMAL(24,12) NULL,
  amount_local_spot DECIMAL(24,6) NOT NULL,
  amount_reporting_spot DECIMAL(24,6) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_project_receipt_project (project_id),
  CONSTRAINT fk_project_receipt_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_project_receipt_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_receipt_files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  receipt_id BIGINT UNSIGNED NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(128) NULL,
  file_size INT UNSIGNED NOT NULL,
  storage_ref VARCHAR(512) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_project_receipt_file (receipt_id),
  CONSTRAINT fk_project_receipt_file FOREIGN KEY (receipt_id) REFERENCES project_receipts (id) ON DELETE CASCADE,
  CONSTRAINT fk_project_receipt_file_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_receipt_allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  receipt_id BIGINT UNSIGNED NOT NULL,
  contract_line_id BIGINT UNSIGNED NOT NULL,
  closed_amount DECIMAL(24,6) NOT NULL,
  closed_currency_code CHAR(3) NOT NULL,
  fx_pair_base CHAR(3) NULL,
  fx_pair_quote CHAR(3) NULL,
  fx_pair_rate DECIMAL(24,12) NULL,
  amount_local_contract DECIMAL(24,6) NOT NULL,
  amount_reporting_contract DECIMAL(24,6) NOT NULL,
  KEY idx_project_alloc_receipt (receipt_id),
  KEY idx_project_alloc_line (contract_line_id),
  CONSTRAINT fk_project_alloc_receipt FOREIGN KEY (receipt_id) REFERENCES project_receipts (id) ON DELETE CASCADE,
  CONSTRAINT fk_project_alloc_line FOREIGN KEY (contract_line_id) REFERENCES project_contract_lines (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_labor_snapshots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  payroll_line_id BIGINT UNSIGNED NOT NULL,
  month_key CHAR(7) NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  generation INT UNSIGNED NOT NULL,
  normal_hours_project DECIMAL(10,2) NOT NULL,
  overtime_hours_project DECIMAL(10,2) NOT NULL,
  normal_hours_basis DECIMAL(10,2) NOT NULL,
  overtime_hours_basis DECIMAL(10,2) NOT NULL,
  normal_reporting_share DECIMAL(24,6) NOT NULL,
  overtime_reporting_share DECIMAL(24,6) NOT NULL,
  reporting_currency_code VARCHAR(8) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_project_labor_snap (payroll_line_id, project_id),
  KEY idx_project_labor_project (project_id, month_key),
  CONSTRAINT fk_project_labor_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_project_labor_line FOREIGN KEY (payroll_line_id) REFERENCES hr_payroll_lines (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
