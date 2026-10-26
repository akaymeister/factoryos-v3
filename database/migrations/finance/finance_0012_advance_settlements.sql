-- finance_0012_advance_settlements.sql
-- Bordro kesintisi ay kilitlenince avansa yazılır. Ay açılınca o dönemin kesintisi kalkar.
-- hr_employees ve finance_documents hazır olduktan sonra çalışır (ertelenmiş faz).

CREATE TABLE IF NOT EXISTS hr_payroll_advance_deductions (
  month_key CHAR(7) NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (month_key, employee_id),
  CONSTRAINT fk_hr_adv_ded_emp FOREIGN KEY (employee_id) REFERENCES hr_employees (id),
  CONSTRAINT fk_hr_adv_ded_ccy FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT chk_hr_adv_ded_amount CHECK (amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_employee_advance_settlements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id BIGINT UNSIGNED NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  month_key CHAR(7) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fin_adv_settle_doc_month (document_id, month_key),
  KEY idx_fin_adv_settle_emp_month (employee_id, month_key),
  CONSTRAINT fk_fin_adv_settle_doc FOREIGN KEY (document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_fin_adv_settle_emp FOREIGN KEY (employee_id) REFERENCES hr_employees (id),
  CONSTRAINT fk_fin_adv_settle_ccy FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT chk_fin_adv_settle_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
