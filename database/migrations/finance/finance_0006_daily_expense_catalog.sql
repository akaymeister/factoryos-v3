-- finance_0006_daily_expense_catalog.sql
-- Günlük harcama türü bir liste olarak eklenir.
-- Eski sabit tür sütunu boş kalabilir. Belge tarihi bu ekranda sorulmaz.

CREATE TABLE IF NOT EXISTS finance_expense_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(160) NOT NULL,
  name_key VARCHAR(160) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_expense_category_name (name_key),
  CONSTRAINT fk_finance_expense_category_user FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE finance_daily_expenses
  MODIFY COLUMN category ENUM('electricity', 'water', 'tax', 'other') NULL,
  ADD COLUMN category_id BIGINT UNSIGNED NULL AFTER document_id,
  ADD COLUMN expense_name VARCHAR(160) NULL AFTER category,
  ADD COLUMN payee_name VARCHAR(160) NULL AFTER expense_name,
  ADD COLUMN employee_id BIGINT UNSIGNED NULL AFTER payee_name,
  ADD CONSTRAINT fk_finance_daily_category FOREIGN KEY (category_id) REFERENCES finance_expense_categories (id);
