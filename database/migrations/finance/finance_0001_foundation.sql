-- finance_0001_foundation.sql
-- İlk finans paketi: kasa, banka, bakiye yüklenen banka kartı.
-- Bakiye kaynağı finance_movements satırlarıdır. Ayrı bir güncel bakiye kolonu yoktur.
-- Gerçek hesap, geçiş tarihi ve açılış bakiyesi eklenmez.
-- Kartın funding_bank_account_id alanı ilk sürümde tek yükleme bankasını gösterir.
-- Bu kalıcı bir iş kuralı değildir. İleride çok bankalı ilişki tablosu eklenebilir;
-- bu kolonun tekilliği yoktur ve kartın birden fazla bankaya bağlanmasını şema düzeyinde yasaklamaz.

CREATE TABLE IF NOT EXISTS finance_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_code VARCHAR(32) NOT NULL,
  name VARCHAR(160) NOT NULL,
  account_type ENUM('cash', 'bank', 'prepaid_card') NOT NULL,
  currency_code CHAR(3) NOT NULL,
  classification ENUM('official', 'informal') NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  responsible_user_id BIGINT UNSIGNED NULL,
  funding_bank_account_id BIGINT UNSIGNED NULL,
  card_last_four CHAR(4) NULL,
  description VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_accounts_code (account_code),
  KEY idx_finance_accounts_type (account_type, currency_code),
  KEY idx_finance_accounts_funding (funding_bank_account_id),
  CONSTRAINT fk_finance_accounts_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_finance_accounts_responsible FOREIGN KEY (responsible_user_id) REFERENCES users (id),
  CONSTRAINT fk_finance_accounts_funding_bank FOREIGN KEY (funding_bank_account_id) REFERENCES finance_accounts (id),
  CONSTRAINT fk_finance_accounts_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_counters (
  counter_key VARCHAR(32) NOT NULL,
  next_value BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (counter_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_lock (
  id TINYINT UNSIGNED NOT NULL,
  locked_through_date DATE NULL,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT fk_finance_lock_user FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_lock_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  previous_date DATE NULL,
  new_date DATE NOT NULL,
  reason VARCHAR(500) NOT NULL,
  changed_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT fk_finance_lock_events_user FOREIGN KEY (changed_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_no VARCHAR(32) NOT NULL,
  doc_type ENUM(
    'opening',
    'cash_in',
    'cash_out',
    'transfer',
    'card_load',
    'card_spend',
    'card_refund',
    'reversal'
  ) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  document_date DATE NOT NULL,
  occurred_on DATE NOT NULL,
  posting_date DATE NOT NULL,
  from_account_id BIGINT UNSIGNED NULL,
  to_account_id BIGINT UNSIGNED NULL,
  source_document_id BIGINT UNSIGNED NULL,
  reversed_by_id BIGINT UNSIGNED NULL,
  reason VARCHAR(500) NULL,
  reconciliation_note VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  active_opening_account_id BIGINT UNSIGNED
    GENERATED ALWAYS AS (
      CASE
        WHEN doc_type = 'opening' AND reversed_by_id IS NULL THEN to_account_id
        ELSE NULL
      END
    ) STORED,
  active_reversal_source_id BIGINT UNSIGNED
    GENERATED ALWAYS AS (
      CASE
        WHEN doc_type = 'reversal' AND reversed_by_id IS NULL THEN source_document_id
        ELSE NULL
      END
    ) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_documents_no (document_no),
  UNIQUE KEY uq_finance_active_opening (active_opening_account_id),
  UNIQUE KEY uq_finance_active_reversal (active_reversal_source_id),
  KEY idx_finance_documents_posting (posting_date),
  KEY idx_finance_documents_source (source_document_id),
  KEY idx_finance_documents_type (doc_type),
  CONSTRAINT fk_finance_documents_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_finance_documents_from FOREIGN KEY (from_account_id) REFERENCES finance_accounts (id),
  CONSTRAINT fk_finance_documents_to FOREIGN KEY (to_account_id) REFERENCES finance_accounts (id),
  CONSTRAINT fk_finance_documents_source FOREIGN KEY (source_document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_finance_documents_reversed_by FOREIGN KEY (reversed_by_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_finance_documents_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_finance_documents_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_movements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id BIGINT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  direction ENUM('in', 'out') NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  currency_code CHAR(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_finance_movements_account (account_id, id),
  KEY idx_finance_movements_document (document_id),
  CONSTRAINT fk_finance_movements_document FOREIGN KEY (document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_finance_movements_account FOREIGN KEY (account_id) REFERENCES finance_accounts (id),
  CONSTRAINT fk_finance_movements_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT chk_finance_movements_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_idempotency (
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  document_id BIGINT UNSIGNED NULL,
  user_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (idempotency_key),
  CONSTRAINT fk_finance_idempotency_document FOREIGN KEY (document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_finance_idempotency_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO finance_lock (id, locked_through_date)
VALUES (1, NULL)
ON DUPLICATE KEY UPDATE id = id;

INSERT INTO finance_counters (counter_key, next_value) VALUES
  ('document', 1),
  ('cash', 1),
  ('bank', 1),
  ('prepaid_card', 1)
ON DUPLICATE KEY UPDATE counter_key = counter_key;
