-- hr_0014_overtime_eligibility.sql
-- overtime_paid: 1 = mesai alır (fazla mesai ücrete dönüşür), 0 = mesai almaz (saat hesaplanır, ücret yazılmaz).
-- Ay bazlı geçerlilik hr_employee_overtime_history'den okunur: ay için effective_month <= ay olan son kayıt.
-- effective_month '0000-00' = başlangıçtan itibaren. Kaydı olmayan personel mesai alır sayılır.

ALTER TABLE hr_employees
  ADD COLUMN overtime_paid TINYINT(1) NOT NULL DEFAULT 1 AFTER shift_id;

CREATE TABLE IF NOT EXISTS hr_employee_overtime_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  overtime_paid TINYINT(1) NOT NULL,
  effective_month CHAR(7) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_ot_history_month (employee_id, effective_month),
  CONSTRAINT fk_hr_ot_history_employee FOREIGN KEY (employee_id) REFERENCES hr_employees (id) ON DELETE CASCADE,
  CONSTRAINT fk_hr_ot_history_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
