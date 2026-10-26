-- finance_0002_payables.sql
-- İkinci finans paketi: cari kart, tedarikçi borç kabulü, ödeme talebi ve tahsis.
-- Nakit bakiye finance_movements satırlarında kalır. Cari borç ayrı belgelerden hesaplanır.
-- Haricî belge tekilliği: cari + belge türü + normalize edilmiş numara.
-- Yıl ayrı bir tekillik alanı değildir. Bu ilk sürüm kuralıdır.
-- Satın alma fişi ve mal kabul otomatik borca dönüşmez.
-- Gerçek cari, borç, ödeme ve rol yetkisi eklenmez.

CREATE TABLE IF NOT EXISTS finance_parties (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  party_code VARCHAR(32) NOT NULL,
  name VARCHAR(255) NOT NULL,
  is_customer TINYINT(1) NOT NULL DEFAULT 0,
  is_supplier TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  country_code CHAR(2) NULL,
  tax_id_type VARCHAR(32) NULL,
  tax_id VARCHAR(64) NULL,
  tax_id_normalized VARCHAR(64) NULL,
  contact_name VARCHAR(128) NULL,
  phone VARCHAR(64) NULL,
  email VARCHAR(128) NULL,
  default_term_days INT UNSIGNED NULL,
  description VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_parties_code (party_code),
  UNIQUE KEY uq_finance_parties_identity (country_code, tax_id_type, tax_id_normalized),
  KEY idx_finance_parties_name (name),
  CONSTRAINT fk_finance_parties_country FOREIGN KEY (country_code) REFERENCES countries (code),
  CONSTRAINT fk_finance_parties_created FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_finance_parties_role CHECK (is_customer = 1 OR is_supplier = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_party_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  party_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(64) NOT NULL,
  summary VARCHAR(500) NOT NULL,
  metadata JSON NULL,
  changed_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_finance_party_events (party_id, id),
  CONSTRAINT fk_finance_party_events_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_finance_party_events_user FOREIGN KEY (changed_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_party_supplier_links (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  party_id BIGINT UNSIGNED NOT NULL,
  purchase_supplier_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(500) NOT NULL,
  linked_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_party_supplier (purchase_supplier_id),
  KEY idx_finance_party_supplier_party (party_id),
  CONSTRAINT fk_fpsl_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_fpsl_supplier FOREIGN KEY (purchase_supplier_id) REFERENCES purchase_suppliers (id),
  CONSTRAINT fk_fpsl_user FOREIGN KEY (linked_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_supplier_bills (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_no VARCHAR(32) NOT NULL,
  party_id BIGINT UNSIGNED NOT NULL,
  external_doc_type VARCHAR(32) NULL,
  external_doc_no VARCHAR(64) NULL,
  external_doc_no_normalized VARCHAR(64) NULL,
  document_date DATE NOT NULL,
  posting_date DATE NOT NULL,
  due_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  description VARCHAR(500) NULL,
  status ENUM('draft', 'posted', 'reversed') NOT NULL DEFAULT 'draft',
  bill_role ENUM('debt', 'reversal') NOT NULL DEFAULT 'debt',
  reversed_by_bill_id BIGINT UNSIGNED NULL,
  reversal_of_bill_id BIGINT UNSIGNED NULL,
  posted_by BIGINT UNSIGNED NULL,
  posted_at DATETIME NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  active_external_key VARCHAR(180)
    GENERATED ALWAYS AS (
      CASE
        WHEN status = 'posted'
          AND external_doc_no_normalized IS NOT NULL
          AND external_doc_type IS NOT NULL
        THEN CONCAT(party_id, '|', external_doc_type, '|', external_doc_no_normalized)
        ELSE NULL
      END
    ) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_supplier_bills_no (document_no),
  UNIQUE KEY uq_finance_supplier_bills_external (active_external_key),
  KEY idx_finance_bills_party (party_id, currency_code, status),
  KEY idx_finance_bills_due (due_date, status),
  CONSTRAINT fk_fsb_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_fsb_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_fsb_reversed FOREIGN KEY (reversed_by_bill_id) REFERENCES finance_supplier_bills (id),
  CONSTRAINT fk_fsb_reversal_of FOREIGN KEY (reversal_of_bill_id) REFERENCES finance_supplier_bills (id),
  CONSTRAINT fk_fsb_posted_by FOREIGN KEY (posted_by) REFERENCES users (id),
  CONSTRAINT fk_fsb_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_fsb_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_supplier_bill_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  bill_id BIGINT UNSIGNED NOT NULL,
  line_no INT UNSIGNED NOT NULL,
  description VARCHAR(255) NOT NULL,
  quantity DECIMAL(18, 6) NULL,
  amount DECIMAL(24, 6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fsbl_line (bill_id, line_no),
  CONSTRAINT fk_fsbl_bill FOREIGN KEY (bill_id) REFERENCES finance_supplier_bills (id),
  CONSTRAINT chk_fsbl_amount CHECK (amount > 0),
  CONSTRAINT chk_fsbl_qty CHECK (quantity IS NULL OR quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_bill_attachments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  bill_id BIGINT UNSIGNED NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(128) NULL,
  file_size INT UNSIGNED NULL,
  storage_ref VARCHAR(512) NOT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_fba_bill (bill_id),
  CONSTRAINT fk_fba_bill FOREIGN KEY (bill_id) REFERENCES finance_supplier_bills (id),
  CONSTRAINT fk_fba_user FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_bill_matches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  bill_id BIGINT UNSIGNED NOT NULL,
  bill_line_id BIGINT UNSIGNED NULL,
  goods_receipt_item_id BIGINT UNSIGNED NOT NULL,
  purchase_order_id BIGINT UNSIGNED NOT NULL,
  quantity DECIMAL(18, 6) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  released_at DATETIME NULL,
  release_reason VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_fbm_item (goods_receipt_item_id, released_at),
  KEY idx_fbm_bill (bill_id),
  CONSTRAINT fk_fbm_bill FOREIGN KEY (bill_id) REFERENCES finance_supplier_bills (id),
  CONSTRAINT fk_fbm_line FOREIGN KEY (bill_line_id) REFERENCES finance_supplier_bill_lines (id),
  CONSTRAINT fk_fbm_item FOREIGN KEY (goods_receipt_item_id) REFERENCES goods_receipt_items (id),
  CONSTRAINT fk_fbm_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders (id),
  CONSTRAINT fk_fbm_user FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_fbm_qty CHECK (quantity > 0),
  CONSTRAINT chk_fbm_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_payment_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  request_no VARCHAR(32) NOT NULL,
  party_id BIGINT UNSIGNED NOT NULL,
  currency_code CHAR(3) NOT NULL,
  requested_amount DECIMAL(24, 6) NOT NULL,
  approved_amount DECIMAL(24, 6) NULL,
  planned_date DATE NOT NULL,
  description VARCHAR(500) NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('draft', 'pending_approval', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'draft',
  content_hash CHAR(64) NOT NULL,
  approved_hash CHAR(64) NULL,
  approval_request_id BIGINT UNSIGNED NULL,
  requested_by BIGINT UNSIGNED NULL,
  decided_by BIGINT UNSIGNED NULL,
  decided_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fpr_no (request_no),
  KEY idx_fpr_party (party_id, currency_code, status),
  CONSTRAINT fk_fpr_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_fpr_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_fpr_approval FOREIGN KEY (approval_request_id) REFERENCES approval_requests (id),
  CONSTRAINT fk_fpr_requested FOREIGN KEY (requested_by) REFERENCES users (id),
  CONSTRAINT fk_fpr_decided FOREIGN KEY (decided_by) REFERENCES users (id),
  CONSTRAINT chk_fpr_amount CHECK (requested_amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_payment_request_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  request_id BIGINT UNSIGNED NOT NULL,
  bill_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fprl (request_id, bill_id),
  CONSTRAINT fk_fprl_request FOREIGN KEY (request_id) REFERENCES finance_payment_requests (id),
  CONSTRAINT fk_fprl_bill FOREIGN KEY (bill_id) REFERENCES finance_supplier_bills (id),
  CONSTRAINT chk_fprl_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_ap_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_no VARCHAR(32) NOT NULL,
  event_type ENUM('settlement', 'historical_link', 'allocation_reversal', 'bill_reversal') NOT NULL,
  party_id BIGINT UNSIGNED NOT NULL,
  currency_code CHAR(3) NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  payment_document_id BIGINT UNSIGNED NULL,
  payment_request_id BIGINT UNSIGNED NULL,
  source_event_id BIGINT UNSIGNED NULL,
  reason VARCHAR(500) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fae_no (event_no),
  KEY idx_fae_document (payment_document_id),
  KEY idx_fae_request (payment_request_id),
  KEY idx_fae_source (source_event_id),
  CONSTRAINT fk_fae_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_fae_currency FOREIGN KEY (currency_code) REFERENCES currencies (code),
  CONSTRAINT fk_fae_document FOREIGN KEY (payment_document_id) REFERENCES finance_documents (id),
  CONSTRAINT fk_fae_request FOREIGN KEY (payment_request_id) REFERENCES finance_payment_requests (id),
  CONSTRAINT fk_fae_source FOREIGN KEY (source_event_id) REFERENCES finance_ap_events (id),
  CONSTRAINT fk_fae_user FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT chk_fae_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_ap_allocations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id BIGINT UNSIGNED NOT NULL,
  bill_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(24, 6) NOT NULL,
  reverses_allocation_id BIGINT UNSIGNED NULL,
  reversed_by_allocation_id BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_faa_bill (bill_id, reversed_by_allocation_id),
  KEY idx_faa_event (event_id),
  CONSTRAINT fk_faa_event FOREIGN KEY (event_id) REFERENCES finance_ap_events (id),
  CONSTRAINT fk_faa_bill FOREIGN KEY (bill_id) REFERENCES finance_supplier_bills (id),
  CONSTRAINT fk_faa_reverses FOREIGN KEY (reverses_allocation_id) REFERENCES finance_ap_allocations (id),
  CONSTRAINT fk_faa_reversed FOREIGN KEY (reversed_by_allocation_id) REFERENCES finance_ap_allocations (id),
  CONSTRAINT chk_faa_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE finance_idempotency
  ADD COLUMN result_kind VARCHAR(32) NULL AFTER document_id,
  ADD COLUMN result_id BIGINT UNSIGNED NULL AFTER result_kind;

INSERT INTO finance_counters (counter_key, next_value) VALUES
  ('party', 1),
  ('supplier_bill', 1),
  ('payment_request', 1),
  ('ap_event', 1)
ON DUPLICATE KEY UPDATE counter_key = counter_key;

INSERT INTO approval_flows (flow_key, name_i18n_key, module_key, approve_perm_key, link_path, allow_self_approve)
VALUES (
  'finance.payment',
  'approvals.flow.finance.payment',
  'finance',
  'finance.payment.approve',
  'finance.html#pay-requests',
  0
)
ON DUPLICATE KEY UPDATE flow_key = flow_key;
