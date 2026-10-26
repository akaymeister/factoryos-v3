-- finance_0011_employee_advances.sql
-- Personel avansı kasa veya bankadan çıkar. Gider değildir.
-- hr_employees hazır olduktan sonra çalışır (ertelenmiş faz).

ALTER TABLE finance_documents
  MODIFY COLUMN doc_type ENUM(
    'opening',
    'cash_in',
    'cash_out',
    'transfer',
    'card_load',
    'card_spend',
    'card_refund',
    'reversal',
    'fx_exchange',
    'daily_expense',
    'employee_advance'
  ) NOT NULL;

CREATE TABLE IF NOT EXISTS finance_employee_advances (
  document_id BIGINT UNSIGNED NOT NULL,
  employee_id BIGINT UNSIGNED NOT NULL,
  employee_name VARCHAR(200) NOT NULL,
  note VARCHAR(500) NULL,
  PRIMARY KEY (document_id),
  KEY idx_finance_employee_advances_employee (employee_id),
  CONSTRAINT fk_finance_advance_document FOREIGN KEY (document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_finance_advance_employee FOREIGN KEY (employee_id) REFERENCES hr_employees (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
