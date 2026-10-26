-- finance_0010_project_quotes.sql
-- Proje oluşmadan önceki fiyat teklifi, aday firma, revizyon ve belge akışı.
-- finance_parties sonrasında çalışması için migration runner deferred listesinde tutulur.

CREATE TABLE IF NOT EXISTS project_quote_sequences (
  id TINYINT UNSIGNED NOT NULL,
  next_number BIGINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO project_quote_sequences (id, next_number)
VALUES (1, 1)
ON DUPLICATE KEY UPDATE next_number = next_number;

CREATE TABLE IF NOT EXISTS project_quotes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  quote_no VARCHAR(32) NOT NULL,
  title VARCHAR(200) NOT NULL,
  customer_party_id BIGINT UNSIGNED NULL,
  prospect_name VARCHAR(200) NULL,
  prospect_country_code CHAR(2) NULL,
  prospect_email VARCHAR(255) NULL,
  prospect_phone VARCHAR(64) NULL,
  status ENUM('draft','sent','accepted','rejected','expired','converted') NOT NULL DEFAULT 'draft',
  valid_until DATE NULL,
  accepted_revision_id BIGINT UNSIGNED NULL,
  converted_project_id BIGINT UNSIGNED NULL,
  notes TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_project_quotes_no (quote_no),
  KEY idx_project_quotes_status (status),
  KEY idx_project_quotes_party (customer_party_id),
  CONSTRAINT fk_project_quotes_party FOREIGN KEY (customer_party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_project_quotes_project FOREIGN KEY (converted_project_id) REFERENCES projects (id),
  CONSTRAINT fk_project_quotes_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_project_quotes_updated_by FOREIGN KEY (updated_by) REFERENCES users (id),
  CONSTRAINT chk_project_quotes_customer CHECK (
    (customer_party_id IS NOT NULL AND prospect_name IS NULL)
    OR (customer_party_id IS NULL AND prospect_name IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_quote_revisions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  quote_id BIGINT UNSIGNED NOT NULL,
  revision_no INT UNSIGNED NOT NULL,
  amount DECIMAL(20,6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  fx_local_per_reporting DECIMAL(20,8) NULL,
  description TEXT NULL,
  prepared_on DATE NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_project_quote_revision (quote_id, revision_no),
  CONSTRAINT fk_project_quote_revision_quote FOREIGN KEY (quote_id) REFERENCES project_quotes (id) ON DELETE CASCADE,
  CONSTRAINT fk_project_quote_revision_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_project_quote_revision_user FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_project_quote_revision_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE project_quotes
  ADD CONSTRAINT fk_project_quotes_accepted_revision
    FOREIGN KEY (accepted_revision_id) REFERENCES project_quote_revisions (id);

CREATE TABLE IF NOT EXISTS project_quote_files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  revision_id BIGINT UNSIGNED NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_size BIGINT UNSIGNED NOT NULL,
  storage_ref VARCHAR(500) NOT NULL,
  uploaded_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_project_quote_files_revision (revision_id),
  CONSTRAINT fk_project_quote_file_revision FOREIGN KEY (revision_id) REFERENCES project_quote_revisions (id) ON DELETE CASCADE,
  CONSTRAINT fk_project_quote_file_user FOREIGN KEY (uploaded_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
