-- hr_0020_labor_classes.sql
-- Aşama 5 — Personelin ana bağlı birimi, puantaj sınıfı (A–F), günlük fabrika hedefi
-- ve bordro kuşağına bağlı işçilik dağıtımı.
-- Eski kayıtlar dönüştürülmez: yeni kolonlar NULL kalır, sınıfsız puantaj eski kuralla okunur.

ALTER TABLE hr_employees
  ADD COLUMN home_unit_type ENUM('factory', 'project') NULL AFTER shift_id,
  ADD COLUMN home_factory_id BIGINT UNSIGNED NULL AFTER home_unit_type,
  ADD COLUMN home_project_id BIGINT UNSIGNED NULL AFTER home_factory_id,
  ADD CONSTRAINT fk_hr_employees_home_factory FOREIGN KEY (home_factory_id) REFERENCES factories (id),
  ADD CONSTRAINT fk_hr_employees_home_project FOREIGN KEY (home_project_id) REFERENCES projects (id),
  ADD CONSTRAINT chk_hr_employees_home_unit CHECK (
    (home_unit_type IS NULL AND home_factory_id IS NULL AND home_project_id IS NULL)
    OR (home_unit_type = 'factory' AND home_factory_id IS NOT NULL AND home_project_id IS NULL)
    OR (home_unit_type = 'project' AND home_project_id IS NOT NULL AND home_factory_id IS NULL)
  );

ALTER TABLE hr_attendance
  ADD COLUMN factory_id BIGINT UNSIGNED NULL AFTER project_id,
  ADD COLUMN labor_class CHAR(1) NULL AFTER work_status,
  ADD KEY idx_hr_attendance_factory (factory_id),
  ADD KEY idx_hr_attendance_labor_class (labor_class),
  ADD CONSTRAINT fk_hr_attendance_factory FOREIGN KEY (factory_id) REFERENCES factories (id),
  ADD CONSTRAINT chk_hr_attendance_labor_class CHECK (
    labor_class IS NULL
    OR (labor_class = 'A' AND project_id IS NOT NULL AND factory_id IS NULL)
    OR (labor_class IN ('B', 'C', 'D') AND factory_id IS NOT NULL AND project_id IS NULL)
    OR (labor_class = 'E' AND project_id IS NULL AND factory_id IS NULL AND total_hours = 0 AND overtime_hours = 0)
    OR (labor_class = 'F' AND (project_id IS NULL OR factory_id IS NULL))
  );

ALTER TABLE hr_payroll_periods
  ADD COLUMN labor_allocation_generation INT UNSIGNED NULL AFTER locked_by;

CREATE TABLE IF NOT EXISTS hr_labor_allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  month_key CHAR(7) NOT NULL,
  generation INT UNSIGNED NOT NULL,
  payroll_line_id BIGINT UNSIGNED NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  target_key VARCHAR(48) NOT NULL,
  target_type ENUM('project', 'factory', 'unassigned') NOT NULL,
  project_id BIGINT UNSIGNED NULL,
  factory_id BIGINT UNSIGNED NULL,
  labor_class CHAR(1) NULL,
  normal_hours DECIMAL(10, 2) NOT NULL,
  overtime_hours DECIMAL(10, 2) NOT NULL,
  normal_hours_basis DECIMAL(10, 2) NOT NULL,
  overtime_hours_basis DECIMAL(10, 2) NOT NULL,
  normal_reporting_share DECIMAL(24, 6) NOT NULL,
  overtime_reporting_share DECIMAL(24, 6) NOT NULL,
  reporting_currency_code VARCHAR(8) NULL,
  reason VARCHAR(32) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_labor_alloc_line_target (payroll_line_id, target_key),
  KEY idx_hr_labor_alloc_month (month_key, generation),
  KEY idx_hr_labor_alloc_project (project_id, month_key),
  KEY idx_hr_labor_alloc_factory (factory_id, month_key),
  CONSTRAINT fk_hr_labor_alloc_line FOREIGN KEY (payroll_line_id) REFERENCES hr_payroll_lines (id),
  CONSTRAINT fk_hr_labor_alloc_employee FOREIGN KEY (employee_id) REFERENCES hr_employees (id),
  CONSTRAINT fk_hr_labor_alloc_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_hr_labor_alloc_factory FOREIGN KEY (factory_id) REFERENCES factories (id),
  CONSTRAINT chk_hr_labor_alloc_target CHECK (
    (target_type = 'project' AND project_id IS NOT NULL AND factory_id IS NULL)
    OR (target_type = 'factory' AND factory_id IS NOT NULL AND project_id IS NULL)
    OR (target_type = 'unassigned' AND project_id IS NULL AND factory_id IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
