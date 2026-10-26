CREATE TABLE IF NOT EXISTS hr_rule_periods (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  scope ENUM('general', 'shift') NOT NULL DEFAULT 'general',
  shift_id BIGINT UNSIGNED NULL,
  scope_key VARCHAR(40) GENERATED ALWAYS AS (CONCAT(scope, ':', COALESCE(shift_id, 0))) STORED,
  valid_from DATE NOT NULL,
  valid_to DATE NULL,
  standard_start_time TIME NOT NULL,
  standard_end_time TIME NOT NULL,
  time_deduction_minutes INT UNSIGNED NOT NULL DEFAULT 0,
  working_days VARCHAR(40) NOT NULL,
  sunday_workable TINYINT(1) NOT NULL DEFAULT 0,
  sunday_paid TINYINT(1) NOT NULL DEFAULT 0,
  monthly_work_days DECIMAL(8, 2) NOT NULL,
  standard_daily_minutes INT UNSIGNED NOT NULL,
  monthly_work_hours DECIMAL(10, 2) NOT NULL,
  note VARCHAR(255) NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_rule_periods_start (scope_key, valid_from),
  KEY idx_hr_rule_periods_lookup (scope, shift_id, valid_from),
  CONSTRAINT fk_hr_rule_periods_shift FOREIGN KEY (shift_id) REFERENCES hr_shifts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_rule_breaks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  period_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  break_kind ENUM('normal', 'overtime') NOT NULL DEFAULT 'normal',
  sort_order INT NOT NULL DEFAULT 0,
  KEY idx_hr_rule_breaks_period (period_id, sort_order),
  CONSTRAINT fk_hr_rule_breaks_period FOREIGN KEY (period_id) REFERENCES hr_rule_periods (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_settings_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  entity_type VARCHAR(40) NOT NULL,
  entity_id BIGINT UNSIGNED NULL,
  action VARCHAR(20) NOT NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  reason VARCHAR(500) NULL,
  actor_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hr_settings_audit_entity (entity_type, entity_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE hr_attendance
  ADD COLUMN rule_period_id BIGINT UNSIGNED NULL AFTER overtime_hours,
  ADD COLUMN rule_snapshot_json JSON NULL AFTER rule_period_id;
