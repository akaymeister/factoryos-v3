-- İK tabloları. Çekirdek employees ve positions tablolarına dokunmaz.
-- hr_employees personel kaydıdır. Çekirdek employees yalnız kullanıcı-pozisyon bağıdır.

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS hr_departments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(32) NULL,
  name VARCHAR(200) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_departments_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_positions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  department_id BIGINT UNSIGNED NOT NULL,
  code VARCHAR(32) NULL,
  name VARCHAR(200) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_positions_code (code),
  KEY idx_hr_positions_department (department_id),
  CONSTRAINT fk_hr_positions_department FOREIGN KEY (department_id) REFERENCES hr_departments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_work_systems (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_shifts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  work_system_id BIGINT UNSIGNED NULL,
  name VARCHAR(120) NOT NULL,
  start_time TIME NULL,
  end_time TIME NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hr_shifts_system (work_system_id),
  CONSTRAINT fk_hr_shifts_system FOREIGN KEY (work_system_id) REFERENCES hr_work_systems (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_employees (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_no VARCHAR(20) NULL,
  full_name VARCHAR(200) NOT NULL,
  email VARCHAR(255) NULL,
  phone VARCHAR(64) NULL,
  identity_type VARCHAR(32) NULL,
  identity_no VARCHAR(64) NULL,
  passport_no VARCHAR(64) NULL,
  birth_date DATE NULL,
  gender VARCHAR(32) NULL,
  marital_status VARCHAR(32) NULL,
  nationality VARCHAR(8) NULL,
  country VARCHAR(80) NULL,
  region_name VARCHAR(80) NULL,
  city VARCHAR(80) NULL,
  address_line TEXT NULL,
  location_name VARCHAR(120) NULL,
  hire_date DATE NOT NULL,
  termination_date DATE NULL,
  employment_status ENUM('active', 'passive') NOT NULL DEFAULT 'active',
  department_id BIGINT UNSIGNED NULL,
  position_id BIGINT UNSIGNED NULL,
  work_system_id BIGINT UNSIGNED NULL,
  shift_id BIGINT UNSIGNED NULL,
  user_id BIGINT UNSIGNED NULL,
  telegram_enabled TINYINT(1) NOT NULL DEFAULT 0,
  telegram_username VARCHAR(64) NULL,
  wage_plan VARCHAR(64) NULL,
  local_currency_code VARCHAR(8) NULL,
  reporting_currency_code VARCHAR(8) NULL,
  official_local_amount DECIMAL(18, 2) NULL,
  unofficial_local_amount DECIMAL(18, 2) NULL,
  unofficial_reporting_amount DECIMAL(18, 2) NULL,
  salary_amount DECIMAL(18, 2) NULL,
  salary_currency VARCHAR(8) NULL,
  fx_local_to_reporting DECIMAL(24, 12) NULL,
  fx_source VARCHAR(32) NULL,
  photo_path VARCHAR(255) NULL,
  photo_x SMALLINT UNSIGNED NOT NULL DEFAULT 50,
  photo_y SMALLINT UNSIGNED NOT NULL DEFAULT 50,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_employees_no (employee_no),
  KEY idx_hr_employees_status (employment_status),
  CONSTRAINT fk_hr_employees_department FOREIGN KEY (department_id) REFERENCES hr_departments (id) ON DELETE SET NULL,
  CONSTRAINT fk_hr_employees_position FOREIGN KEY (position_id) REFERENCES hr_positions (id) ON DELETE SET NULL,
  CONSTRAINT fk_hr_employees_work_system FOREIGN KEY (work_system_id) REFERENCES hr_work_systems (id) ON DELETE SET NULL,
  CONSTRAINT fk_hr_employees_shift FOREIGN KEY (shift_id) REFERENCES hr_shifts (id) ON DELETE SET NULL,
  CONSTRAINT fk_hr_employees_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_compensation_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  effective_from DATE NOT NULL,
  wage_plan VARCHAR(64) NULL,
  local_currency_code VARCHAR(8) NULL,
  reporting_currency_code VARCHAR(8) NULL,
  official_local_amount DECIMAL(18, 2) NULL,
  unofficial_local_amount DECIMAL(18, 2) NULL,
  unofficial_reporting_amount DECIMAL(18, 2) NULL,
  salary_amount DECIMAL(18, 2) NULL,
  salary_currency VARCHAR(8) NULL,
  fx_local_to_reporting DECIMAL(24, 12) NULL,
  reason VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_comp_emp_from (employee_id, effective_from),
  CONSTRAINT fk_hr_comp_employee FOREIGN KEY (employee_id) REFERENCES hr_employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_hr_comp_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_settings (
  setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
  setting_value VARCHAR(500) NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_attendance (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  work_date DATE NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  work_status VARCHAR(32) NOT NULL,
  check_in_time TIME NULL,
  check_out_time TIME NULL,
  total_hours DECIMAL(8, 2) NOT NULL DEFAULT 0.00,
  overtime_hours DECIMAL(8, 2) NOT NULL DEFAULT 0.00,
  note VARCHAR(1000) NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_attendance_day (employee_id, work_date),
  KEY idx_hr_attendance_project (project_id),
  CONSTRAINT fk_hr_attendance_employee FOREIGN KEY (employee_id) REFERENCES hr_employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_hr_attendance_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_hr_attendance_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_payroll_periods (
  month_key CHAR(7) NOT NULL PRIMARY KEY,
  status ENUM('open', 'locked', 'awaiting_payment') NOT NULL DEFAULT 'open',
  local_currency_code VARCHAR(8) NULL,
  reporting_currency_code VARCHAR(8) NULL,
  fx_local_to_reporting DECIMAL(24, 12) NULL,
  fx_source VARCHAR(32) NULL,
  monthly_work_days DECIMAL(8, 2) NULL,
  monthly_work_hours DECIMAL(8, 2) NULL,
  standard_daily_hours DECIMAL(8, 2) NULL,
  locked_at DATETIME NULL,
  locked_by BIGINT UNSIGNED NULL,
  CONSTRAINT fk_hr_period_user FOREIGN KEY (locked_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_payroll_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  month_key CHAR(7) NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  generation INT UNSIGNED NOT NULL DEFAULT 1,
  normal_hours DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  overtime_hours DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  official_normal_local DECIMAL(18, 6) NULL,
  unofficial_normal_local DECIMAL(18, 6) NULL,
  unofficial_normal_reporting DECIMAL(18, 6) NULL,
  overtime_reporting DECIMAL(18, 6) NULL,
  total_reporting DECIMAL(18, 6) NULL,
  reporting_currency_code VARCHAR(8) NULL,
  fx_local_to_reporting DECIMAL(24, 12) NULL,
  breakdown_json JSON NULL,
  UNIQUE KEY uq_hr_payroll_line_gen (month_key, employee_id, generation),
  CONSTRAINT fk_hr_payroll_line_emp FOREIGN KEY (employee_id) REFERENCES hr_employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_payroll_obligations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  month_key CHAR(7) NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  component VARCHAR(32) NOT NULL,
  amount_reporting DECIMAL(18, 6) NOT NULL,
  reporting_currency_code VARCHAR(8) NOT NULL,
  reference_key VARCHAR(80) NOT NULL,
  status ENUM('pending_finance') NOT NULL DEFAULT 'pending_finance',
  cash_movement_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_obligation_ref (reference_key),
  UNIQUE KEY uq_hr_obligation_part (month_key, employee_id, component),
  CONSTRAINT fk_hr_obligation_emp FOREIGN KEY (employee_id) REFERENCES hr_employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
