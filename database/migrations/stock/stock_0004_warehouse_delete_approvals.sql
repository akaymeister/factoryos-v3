-- stock_0004_warehouse_delete_approvals.sql
-- Depo / alt depo silme talepleri yönetici onayı olmadan uygulanmaz.

CREATE TABLE IF NOT EXISTS stock_warehouse_delete_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  target_type ENUM('warehouse', 'subwarehouse') NOT NULL,
  warehouse_id BIGINT UNSIGNED NOT NULL,
  subcategory_id BIGINT UNSIGNED NULL,
  reason TEXT NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  requested_by BIGINT UNSIGNED NOT NULL,
  approved_by BIGINT UNSIGNED NULL,
  requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at DATETIME NULL,
  KEY idx_swdr_status (status),
  KEY idx_swdr_warehouse (warehouse_id),
  KEY idx_swdr_subcategory (subcategory_id),
  CONSTRAINT fk_swdr_warehouse
    FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id) ON DELETE CASCADE,
  CONSTRAINT fk_swdr_subcategory
    FOREIGN KEY (subcategory_id) REFERENCES stock_categories (id) ON DELETE CASCADE,
  CONSTRAINT fk_swdr_requested_by
    FOREIGN KEY (requested_by) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_swdr_approved_by
    FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
