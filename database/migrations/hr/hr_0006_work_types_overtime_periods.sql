CREATE TABLE IF NOT EXISTS hr_work_types (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(50) NOT NULL,
  name_tr VARCHAR(100) NOT NULL,
  name_en VARCHAR(100) NULL,
  name_ru VARCHAR(100) NULL,
  name_uz VARCHAR(100) NULL,
  work_type ENUM('normal', 'overtime', 'leave') NOT NULL,
  hour_source ENUM('clock', 'fixed', 'standard_day', 'zero') NOT NULL,
  fixed_minutes INT UNSIGNED NULL,
  pay_multiplier DECIMAL(10, 4) NOT NULL DEFAULT 1.0000,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_work_types_code (code),
  KEY idx_hr_work_types_active (is_active, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_overtime_rule_periods (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  valid_from DATE NOT NULL,
  valid_to DATE NULL,
  overtime_work_type_id BIGINT UNSIGNED NOT NULL,
  sunday_overtime_work_type_id BIGINT UNSIGNED NOT NULL,
  note VARCHAR(255) NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_overtime_period_start (valid_from),
  KEY idx_hr_overtime_period_lookup (valid_from, valid_to),
  CONSTRAINT fk_hr_ot_period_normal_type
    FOREIGN KEY (overtime_work_type_id) REFERENCES hr_work_types (id),
  CONSTRAINT fk_hr_ot_period_sunday_type
    FOREIGN KEY (sunday_overtime_work_type_id) REFERENCES hr_work_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
