-- Purchasing module foundation (Gate 3D — no stock/finance writes)

CREATE TABLE IF NOT EXISTS purchase_suppliers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  supplier_code VARCHAR(32) NOT NULL,
  supplier_name VARCHAR(255) NOT NULL,
  contact_name VARCHAR(128) NULL,
  phone VARCHAR(64) NULL,
  email VARCHAR(128) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_purchase_supplier_code (supplier_code),
  KEY idx_purchase_supplier_active (is_active, supplier_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_no VARCHAR(32) NOT NULL,
  status ENUM(
    'draft',
    'submitted',
    'pending_approval',
    'revision_requested',
    'resubmitted',
    'approved',
    'rejected',
    'cancelled'
  ) NOT NULL DEFAULT 'draft',
  project_id BIGINT UNSIGNED NOT NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  notes TEXT NULL,
  revision_note TEXT NULL,
  rejected_reason TEXT NULL,
  submitted_at DATETIME NULL,
  approved_at DATETIME NULL,
  approved_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_purchase_request_no (request_no),
  KEY idx_pr_status (status),
  KEY idx_pr_requested_by (requested_by),
  KEY idx_pr_project (project_id),
  CONSTRAINT fk_pr_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_pr_requested_by FOREIGN KEY (requested_by) REFERENCES users (id),
  CONSTRAINT fk_pr_approved_by FOREIGN KEY (approved_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_request_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  line_no INT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  subcategory_id BIGINT UNSIGNED NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  unit_code VARCHAR(16) NOT NULL,
  requested_qty DECIMAL(18,6) NOT NULL,
  approved_qty DECIMAL(18,6) NULL,
  line_status ENUM('active', 'cancelled_with_reason', 'qty_revised') NOT NULL DEFAULT 'active',
  cancel_reason VARCHAR(512) NULL,
  revision_note VARCHAR(512) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_prl_request_line (request_id, line_no),
  KEY idx_prl_request (request_id),
  CONSTRAINT fk_prl_request FOREIGN KEY (request_id) REFERENCES purchase_requests (id) ON DELETE CASCADE,
  CONSTRAINT fk_prl_project FOREIGN KEY (project_id) REFERENCES projects (id),
  CONSTRAINT fk_prl_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id),
  CONSTRAINT fk_prl_subcategory FOREIGN KEY (subcategory_id) REFERENCES stock_categories (id),
  CONSTRAINT fk_prl_product FOREIGN KEY (product_id) REFERENCES stock_products (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_no VARCHAR(32) NOT NULL,
  request_id BIGINT UNSIGNED NOT NULL,
  status ENUM(
    'po_issued',
    'in_processing',
    'finance_notified',
    'completed',
    'cancelled'
  ) NOT NULL DEFAULT 'po_issued',
  supplier_id BIGINT UNSIGNED NULL,
  payment_source_type ENUM('supplier_account', 'official_cash', 'informal_cash', 'card_bank') NULL,
  transaction_currency VARCHAR(8) NULL,
  fx_rate_to_local DECIMAL(18,8) NULL,
  fx_rate_to_reporting DECIMAL(18,8) NULL,
  receipt_status ENUM('waiting_receipt', 'partial_received', 'received', 'cancelled') NOT NULL DEFAULT 'waiting_receipt',
  processed_by BIGINT UNSIGNED NULL,
  completed_at DATETIME NULL,
  finance_notified_at DATETIME NULL,
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_purchase_order_no (order_no),
  UNIQUE KEY uq_po_request (request_id),
  KEY idx_po_status (status),
  CONSTRAINT fk_po_request FOREIGN KEY (request_id) REFERENCES purchase_requests (id),
  CONSTRAINT fk_po_supplier FOREIGN KEY (supplier_id) REFERENCES purchase_suppliers (id),
  CONSTRAINT fk_po_processed_by FOREIGN KEY (processed_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id BIGINT UNSIGNED NOT NULL,
  request_line_id BIGINT UNSIGNED NULL,
  line_no INT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  unit_code VARCHAR(16) NOT NULL,
  quantity DECIMAL(18,6) NOT NULL,
  unit_price_transaction DECIMAL(18,6) NULL,
  transaction_currency VARCHAR(8) NULL,
  fx_rate_to_local DECIMAL(18,8) NULL,
  fx_rate_to_reporting DECIMAL(18,8) NULL,
  unit_price_local DECIMAL(18,6) NULL,
  unit_price_reporting DECIMAL(18,6) NULL,
  line_total_local DECIMAL(18,6) NULL,
  line_total_reporting DECIMAL(18,6) NULL,
  line_status ENUM('active', 'cancelled_with_reason') NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pol_order_line (order_id, line_no),
  KEY idx_pol_order (order_id),
  CONSTRAINT fk_pol_order FOREIGN KEY (order_id) REFERENCES purchase_orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_pol_request_line FOREIGN KEY (request_line_id) REFERENCES purchase_request_lines (id),
  CONSTRAINT fk_pol_product FOREIGN KEY (product_id) REFERENCES stock_products (id),
  CONSTRAINT fk_pol_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_attachments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  attachment_kind ENUM('image', 'pdf', 'other') NOT NULL DEFAULT 'other',
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(128) NULL,
  file_size INT UNSIGNED NULL,
  storage_ref VARCHAR(512) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_pa_request (request_id),
  CONSTRAINT fk_pa_request FOREIGN KEY (request_id) REFERENCES purchase_requests (id) ON DELETE CASCADE,
  CONSTRAINT fk_pa_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS purchase_audit_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  entity_type ENUM('request', 'request_line', 'order', 'order_line', 'supplier') NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(64) NOT NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  reason TEXT NULL,
  metadata_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_pae_entity (entity_type, entity_id),
  KEY idx_pae_created (created_at),
  CONSTRAINT fk_pae_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
