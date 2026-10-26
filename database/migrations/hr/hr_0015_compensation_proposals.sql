-- hr_0015_compensation_proposals.sql
-- Ücret değerlendirme zam talepleri: taslak -> onay bekliyor -> (satır bazlı onay/ret) -> kapandı.
-- Tutarlar planın toplam maaş biriminde (yerel planlarda yerel, rapor planlarında rapor) 6 hane saklanır.
-- Onaylanan satır hr_compensation_history'e effective_month-01 tarihiyle yazılır.

CREATE TABLE IF NOT EXISTS hr_comp_proposals (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  status ENUM('draft', 'submitted', 'closed') NOT NULL DEFAULT 'draft',
  note VARCHAR(1000) NULL,
  created_by BIGINT UNSIGNED NULL,
  submitted_by BIGINT UNSIGNED NULL,
  submitted_at DATETIME NULL,
  closed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_hr_comp_proposals_status (status),
  CONSTRAINT fk_hr_comp_prop_created FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_hr_comp_prop_submitted FOREIGN KEY (submitted_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hr_comp_proposal_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  proposal_id BIGINT UNSIGNED NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  wage_plan VARCHAR(64) NOT NULL,
  currency_code VARCHAR(8) NOT NULL,
  current_total DECIMAL(24, 6) NOT NULL,
  increase_percent DECIMAL(12, 6) NOT NULL,
  increase_amount DECIMAL(24, 6) NOT NULL,
  new_total DECIMAL(24, 6) NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  effective_month CHAR(7) NULL,
  decision_note VARCHAR(1000) NULL,
  decided_by BIGINT UNSIGNED NULL,
  decided_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_comp_line_emp (proposal_id, employee_id),
  KEY idx_hr_comp_line_status (status),
  CONSTRAINT fk_hr_comp_line_proposal FOREIGN KEY (proposal_id) REFERENCES hr_comp_proposals (id) ON DELETE CASCADE,
  CONSTRAINT fk_hr_comp_line_employee FOREIGN KEY (employee_id) REFERENCES hr_employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_hr_comp_line_decider FOREIGN KEY (decided_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
