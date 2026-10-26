-- Müşteri alacağı ve tahsilat tahsisi.
-- Sözleşme bedeli ve proje tahsilatı (project_receipts) bu dosyada değiştirilmez.
-- Kesinleşmiş alacak, sözleşme tutarının kopyası değildir.
-- Eski belgelere kimlik veya tutar doldurulmaz. İsimle firma birleştirilmez.
-- Genel para girişi bu tablolara kendiliğinden tahsilat yazmaz.

CREATE TABLE IF NOT EXISTS finance_customer_receivables (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_no VARCHAR(32) NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  party_id BIGINT UNSIGNED NOT NULL,
  source_contract_line_id BIGINT UNSIGNED NULL,
  party_code_snapshot VARCHAR(32) NULL,
  party_name_snapshot VARCHAR(255) NULL,
  document_date DATE NOT NULL,
  posting_date DATE NOT NULL,
  due_date DATE NULL,
  currency_code CHAR(3) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  description VARCHAR(500) NULL,
  status ENUM('draft', 'posted', 'reversed', 'void') NOT NULL DEFAULT 'draft',
  receivable_role ENUM('debt', 'reversal') NOT NULL DEFAULT 'debt',
  reversed_by_receivable_id BIGINT UNSIGNED NULL,
  reversal_of_receivable_id BIGINT UNSIGNED NULL,
  posted_by BIGINT UNSIGNED NULL,
  posted_at DATETIME NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fcr_no (document_no),
  KEY idx_fcr_project (project_id, currency_code, status),
  KEY idx_fcr_party (party_id, currency_code, status),
  CONSTRAINT fk_fcr_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_fcr_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_fcr_line FOREIGN KEY (source_contract_line_id) REFERENCES project_contract_lines (id),
  CONSTRAINT fk_fcr_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_fcr_reversed FOREIGN KEY (reversed_by_receivable_id) REFERENCES finance_customer_receivables (id),
  CONSTRAINT fk_fcr_reversal_of FOREIGN KEY (reversal_of_receivable_id) REFERENCES finance_customer_receivables (id),
  CONSTRAINT fk_fcr_posted_by FOREIGN KEY (posted_by) REFERENCES users (id),
  CONSTRAINT fk_fcr_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_fcr_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_collection_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_no VARCHAR(32) NOT NULL,
  event_type ENUM('collection', 'historical_link', 'allocation_reversal') NOT NULL,
  party_id BIGINT UNSIGNED NOT NULL,
  currency_code CHAR(3) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  payment_document_id BIGINT UNSIGNED NULL,
  source_event_id BIGINT UNSIGNED NULL,
  reason VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fce_no (event_no),
  KEY idx_fce_document (payment_document_id),
  KEY idx_fce_source (source_event_id),
  CONSTRAINT fk_fce_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_fce_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_fce_document FOREIGN KEY (payment_document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_fce_source FOREIGN KEY (source_event_id) REFERENCES finance_collection_events (id),
  CONSTRAINT fk_fce_user FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_fce_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_collection_allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id BIGINT UNSIGNED NOT NULL,
  receivable_id BIGINT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  reverses_allocation_id BIGINT UNSIGNED NULL,
  reversed_by_allocation_id BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_fca_receivable (receivable_id, reversed_by_allocation_id),
  KEY idx_fca_event (event_id),
  KEY idx_fca_project (project_id),
  CONSTRAINT fk_fca_event FOREIGN KEY (event_id) REFERENCES finance_collection_events (id),
  CONSTRAINT fk_fca_receivable FOREIGN KEY (receivable_id) REFERENCES finance_customer_receivables (id),
  CONSTRAINT fk_fca_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_fca_reverses FOREIGN KEY (reverses_allocation_id) REFERENCES finance_collection_allocations (id),
  CONSTRAINT fk_fca_reversed FOREIGN KEY (reversed_by_allocation_id) REFERENCES finance_collection_allocations (id),
  CONSTRAINT chk_fca_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO finance_counters (counter_key, next_value) VALUES
  ('customer_receivable', 1),
  ('collection_event', 1)
ON DUPLICATE KEY UPDATE counter_key = counter_key;
