-- stock_0001_foundation.sql
-- Gate 3 — Stok modülü temel şema (blueprint uyumlu)

CREATE TABLE IF NOT EXISTS stock_units (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  unit_code VARCHAR(16) NOT NULL,
  unit_name VARCHAR(64) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_stock_units_code (unit_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_brands (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  brand_name VARCHAR(128) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_stock_brands_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category_name VARCHAR(128) NOT NULL,
  parent_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  KEY idx_stock_categories_parent (parent_id),
  CONSTRAINT fk_stock_categories_parent
    FOREIGN KEY (parent_id) REFERENCES stock_categories (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_products (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_code VARCHAR(32) NOT NULL,
  name VARCHAR(256) NOT NULL,
  brand_id BIGINT UNSIGNED NULL,
  category_id BIGINT UNSIGNED NULL,
  subcategory_id BIGINT UNSIGNED NULL,
  unit_code VARCHAR(16) NOT NULL,
  size VARCHAR(64) NULL,
  width_mm DECIMAL(12,3) NULL,
  height_mm DECIMAL(12,3) NULL,
  depth_mm DECIMAL(12,3) NULL,
  thickness_mm DECIMAL(12,3) NULL,
  color VARCHAR(64) NULL,
  material_type VARCHAR(64) NULL,
  m2_per_piece DECIMAL(14,6) NULL COMMENT 'helper only — not FIFO primary',
  m3_per_piece DECIMAL(14,6) NULL COMMENT 'helper only — not FIFO primary',
  image_url VARCHAR(512) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  UNIQUE KEY uq_stock_products_code (product_code),
  KEY idx_stock_products_brand (brand_id),
  KEY idx_stock_products_category (category_id),
  KEY idx_stock_products_unit (unit_code),
  KEY idx_stock_products_active (is_active),
  CONSTRAINT fk_stock_products_brand
    FOREIGN KEY (brand_id) REFERENCES stock_brands (id) ON DELETE SET NULL,
  CONSTRAINT fk_stock_products_category
    FOREIGN KEY (category_id) REFERENCES stock_categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_stock_products_subcategory
    FOREIGN KEY (subcategory_id) REFERENCES stock_categories (id) ON DELETE SET NULL,
  CONSTRAINT fk_stock_products_created_by
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_stock_products_updated_by
    FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_warehouses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  warehouse_code VARCHAR(32) NOT NULL,
  name VARCHAR(128) NOT NULL,
  warehouse_type ENUM(
    'physical', 'receiving', 'project_reserve',
    'shipment_staging', 'inventory', 'quarantine'
  ) NOT NULL DEFAULT 'physical',
  location VARCHAR(256) NULL,
  responsible_person_id BIGINT UNSIGNED NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  UNIQUE KEY uq_stock_warehouses_code (warehouse_code),
  KEY idx_stock_warehouses_type (warehouse_type),
  CONSTRAINT fk_stock_warehouses_responsible
    FOREIGN KEY (responsible_person_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_warehouse_scopes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  scope_type ENUM('view', 'operate') NOT NULL DEFAULT 'view',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_warehouse_scope (user_id, warehouse_id),
  KEY idx_uws_warehouse (warehouse_id),
  CONSTRAINT fk_uws_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_uws_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS product_stock_balances (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT UNSIGNED NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  unit_code VARCHAR(16) NOT NULL,
  quantity DECIMAL(18,6) NOT NULL DEFAULT 0,
  min_stock_level DECIMAL(18,6) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_psb_product_wh_unit (product_id, warehouse_id, unit_code),
  KEY idx_psb_warehouse (warehouse_id),
  CONSTRAINT fk_psb_product FOREIGN KEY (product_id) REFERENCES stock_products (id),
  CONSTRAINT fk_psb_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_movements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  movement_no VARCHAR(32) NOT NULL,
  movement_type ENUM(
    'IN', 'OUT', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'VOID', 'REPLACE',
    'MANUAL_REQUEST', 'MANUAL_APPROVED', 'RECEIPT_IN', 'PROJECT_ISSUE_OUT', 'SHIPMENT_OUT'
  ) NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  quantity DECIMAL(18,6) NOT NULL,
  unit_code VARCHAR(16) NOT NULL,
  project_id BIGINT UNSIGNED NULL,
  source_type VARCHAR(32) NULL,
  source_id BIGINT UNSIGNED NULL,
  movement_date DATE NOT NULL,
  notes TEXT NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_stock_movements_no (movement_no),
  KEY idx_sm_product (product_id),
  KEY idx_sm_warehouse (warehouse_id),
  KEY idx_sm_project (project_id),
  KEY idx_sm_type_date (movement_type, movement_date),
  CONSTRAINT fk_sm_product FOREIGN KEY (product_id) REFERENCES stock_products (id),
  CONSTRAINT fk_sm_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id),
  CONSTRAINT fk_sm_project FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE SET NULL,
  CONSTRAINT fk_sm_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_cost_layers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT UNSIGNED NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  source_movement_id BIGINT UNSIGNED NOT NULL,
  quantity_original DECIMAL(18,6) NOT NULL,
  quantity_remaining DECIMAL(18,6) NOT NULL,
  unit_code VARCHAR(16) NOT NULL,
  unit_cost_transaction DECIMAL(18,6) NULL,
  transaction_currency VARCHAR(8) NULL,
  unit_cost_local DECIMAL(18,6) NULL,
  unit_cost_base DECIMAL(18,6) NULL,
  fx_rate_to_local DECIMAL(18,8) NULL,
  fx_rate_to_base DECIMAL(18,8) NULL,
  pending_cost TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_scl_product_wh (product_id, warehouse_id, created_at),
  KEY idx_scl_source (source_movement_id),
  CONSTRAINT fk_scl_product FOREIGN KEY (product_id) REFERENCES stock_products (id),
  CONSTRAINT fk_scl_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id),
  CONSTRAINT fk_scl_movement FOREIGN KEY (source_movement_id) REFERENCES stock_movements (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS manual_stock_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_no VARCHAR(32) NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  quantity DECIMAL(18,6) NOT NULL,
  unit_code VARCHAR(16) NOT NULL,
  reason VARCHAR(512) NOT NULL,
  status ENUM('draft', 'pending', 'approved', 'posted', 'rejected') NOT NULL DEFAULT 'pending',
  requested_by BIGINT UNSIGNED NOT NULL,
  approved_by BIGINT UNSIGNED NULL,
  approved_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_manual_stock_requests_no (request_no),
  KEY idx_msr_status (status),
  CONSTRAINT fk_msr_product FOREIGN KEY (product_id) REFERENCES stock_products (id),
  CONSTRAINT fk_msr_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id),
  CONSTRAINT fk_msr_requested_by FOREIGN KEY (requested_by) REFERENCES users (id),
  CONSTRAINT fk_msr_approved_by FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO stock_units (unit_code, unit_name, is_active) VALUES
  ('ADET', 'Adet', 1),
  ('PLK', 'Plaka', 1),
  ('M2', 'Metrekare', 1),
  ('M3', 'Metreküp', 1),
  ('KG', 'Kilogram', 1),
  ('MT', 'Metre', 1),
  ('SET', 'Set', 1),
  ('KOLI', 'Koli', 1),
  ('PAKET', 'Paket', 1)
ON DUPLICATE KEY UPDATE unit_name = VALUES(unit_name), is_active = VALUES(is_active);

INSERT INTO stock_warehouses (warehouse_code, name, warehouse_type, is_active) VALUES
  ('MAIN', 'Ana Depo', 'physical', 1),
  ('RECEIVING', 'Satınalma Depo', 'receiving', 1)
ON DUPLICATE KEY UPDATE name = VALUES(name), warehouse_type = VALUES(warehouse_type), is_active = VALUES(is_active);
