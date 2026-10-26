-- Proje tüketim iadesi ve mal kabul işlem anahtarı.
-- PROJECT_RETURN_IN: projeye çıkan malzemenin depoya dönüşü. Orijinal çıkışa bağlıdır,
-- miktarı ve maliyeti çıkışın tükettiği katmanlara geri yazılır. Satınalma veya borç kaydı oluşturmaz.
-- stock_cost_returns: hangi tüketim satırının ne kadar iade edildiği. Çift iadeyi bu satırlar engeller.
-- stock_receipt_requests: aynı mal kabul onayının ikinci kez işlenmesini engelleyen kalıcı anahtar.

ALTER TABLE stock_movements
  MODIFY COLUMN movement_type ENUM(
    'IN', 'OUT', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'VOID', 'REPLACE',
    'MANUAL_REQUEST', 'MANUAL_APPROVED', 'RECEIPT_IN', 'PROJECT_ISSUE_OUT', 'SHIPMENT_OUT',
    'PROJECT_RETURN_IN'
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  ADD COLUMN return_of_movement_id BIGINT UNSIGNED NULL AFTER consumer_project_id,
  ADD KEY idx_sm_return_of (return_of_movement_id),
  ADD CONSTRAINT fk_sm_return_of FOREIGN KEY (return_of_movement_id) REFERENCES stock_movements (id);

CREATE TABLE stock_cost_returns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  return_movement_id BIGINT UNSIGNED NOT NULL,
  consumption_id BIGINT UNSIGNED NOT NULL,
  layer_id BIGINT UNSIGNED NOT NULL,
  quantity DECIMAL(18,6) NOT NULL,
  unit_cost_local_snapshot DECIMAL(18,6) NULL,
  unit_cost_reporting_snapshot DECIMAL(18,6) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_scr_return_movement (return_movement_id),
  KEY idx_scr_consumption (consumption_id),
  CONSTRAINT fk_scr_return_movement FOREIGN KEY (return_movement_id) REFERENCES stock_movements (id),
  CONSTRAINT fk_scr_consumption FOREIGN KEY (consumption_id) REFERENCES stock_cost_consumptions (id),
  CONSTRAINT fk_scr_layer FOREIGN KEY (layer_id) REFERENCES stock_cost_layers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_receipt_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  purchase_order_id BIGINT UNSIGNED NOT NULL,
  request_hash CHAR(64) NOT NULL,
  http_status SMALLINT NOT NULL DEFAULT 0,
  goods_receipt_id BIGINT UNSIGNED NULL,
  response_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_receipt_requests_user_key (user_id, idempotency_key),
  KEY idx_srr_order (purchase_order_id),
  CONSTRAINT fk_srr_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_srr_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders (id),
  CONSTRAINT fk_srr_receipt FOREIGN KEY (goods_receipt_id) REFERENCES goods_receipts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
