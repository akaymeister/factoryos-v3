-- Mal kabul kayıtları (satınalma fişi bağlantılı stok girişi)

CREATE TABLE IF NOT EXISTS goods_receipts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  receipt_no VARCHAR(32) NOT NULL,
  purchase_order_id BIGINT UNSIGNED NOT NULL,
  status ENUM('posted', 'variance_pending', 'cancelled') NOT NULL DEFAULT 'posted',
  notes TEXT NULL,
  received_by BIGINT UNSIGNED NULL,
  received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_goods_receipt_no (receipt_no),
  KEY idx_gr_po (purchase_order_id),
  CONSTRAINT fk_gr_po FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders (id),
  CONSTRAINT fk_gr_received_by FOREIGN KEY (received_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS goods_receipt_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  goods_receipt_id BIGINT UNSIGNED NOT NULL,
  purchase_order_line_id BIGINT UNSIGNED NOT NULL,
  received_qty DECIMAL(18,6) NOT NULL,
  variance_qty DECIMAL(18,6) NOT NULL DEFAULT 0,
  line_note VARCHAR(1000) NULL,
  stock_movement_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_gri_receipt (goods_receipt_id),
  KEY idx_gri_pol (purchase_order_line_id),
  CONSTRAINT fk_gri_receipt FOREIGN KEY (goods_receipt_id) REFERENCES goods_receipts (id) ON DELETE CASCADE,
  CONSTRAINT fk_gri_pol FOREIGN KEY (purchase_order_line_id) REFERENCES purchase_order_lines (id),
  CONSTRAINT fk_gri_movement FOREIGN KEY (stock_movement_id) REFERENCES stock_movements (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
