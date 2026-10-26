-- core_0004_country_profiles.sql
-- Ülke profili ve sistem ayarları

CREATE TABLE IF NOT EXISTS country_profiles (
  country_code CHAR(2) NOT NULL PRIMARY KEY,
  name_i18n_key VARCHAR(128) NOT NULL,
  local_currency CHAR(3) NOT NULL,
  base_reporting_currency CHAR(3) NOT NULL DEFAULT 'USD',
  default_locale VARCHAR(8) NOT NULL DEFAULT 'tr',
  supported_locales JSON NOT NULL,
  phone_country_code VARCHAR(8) NULL,
  date_format VARCHAR(32) NULL,
  number_locale VARCHAR(16) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  tax_rules_ref VARCHAR(128) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS system_settings (
  setting_key VARCHAR(128) NOT NULL PRIMARY KEY,
  setting_value TEXT NOT NULL,
  value_type ENUM('string','number','boolean','json') NOT NULL DEFAULT 'string',
  description VARCHAR(512) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  updated_by BIGINT UNSIGNED NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS backup_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  file_name VARCHAR(255) NOT NULL,
  file_path VARCHAR(512) NOT NULL,
  file_size_bytes BIGINT UNSIGNED NULL,
  status ENUM('pending','running','success','failed') NOT NULL DEFAULT 'pending',
  triggered_by_user_id BIGINT UNSIGNED NULL,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  error_message TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
