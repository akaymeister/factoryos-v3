-- finance_0005_cash_desk.sql
-- Kur çevirme, günlük nakit harcama ve gün kapanışı.
-- Virman aynı para biriminde kalır. Komisyon kasaya girmez.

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
    'daily_expense'
  ) NOT NULL;

CREATE TABLE IF NOT EXISTS finance_fx_details (
  document_id BIGINT UNSIGNED NOT NULL,
  target_amount DECIMAL(24, 6) NOT NULL,
  target_currency CHAR(3) NOT NULL,
  commission_percent DECIMAL(8, 4) NULL,
  commission_amount DECIMAL(24, 6) NULL,
  rate DECIMAL(24, 8) NULL,
  rate_basis ENUM('per_source', 'per_target') NULL,
  PRIMARY KEY (document_id),
  CONSTRAINT fk_finance_fx_document FOREIGN KEY (document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_finance_fx_currency FOREIGN KEY (target_currency) REFERENCES currencies (code),
  CONSTRAINT chk_finance_fx_target CHECK (target_amount > 0),
  CONSTRAINT chk_finance_fx_commission CHECK (commission_amount IS NULL OR commission_amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_daily_expenses (
  document_id BIGINT UNSIGNED NOT NULL,
  category ENUM('electricity', 'water', 'tax', 'other') NOT NULL,
  scope ENUM('project', 'factory') NOT NULL,
  project_id BIGINT UNSIGNED NULL,
  PRIMARY KEY (document_id),
  CONSTRAINT fk_finance_daily_document FOREIGN KEY (document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_finance_daily_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT chk_finance_daily_project CHECK (
    (scope = 'factory' AND project_id IS NULL)
    OR (scope = 'project' AND project_id IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_day_closes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  business_date DATE NOT NULL,
  closed_by BIGINT UNSIGNED NULL,
  closed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notified_count INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_day_close (business_date),
  CONSTRAINT fk_finance_day_close_user FOREIGN KEY (closed_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
