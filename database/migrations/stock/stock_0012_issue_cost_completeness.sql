-- Çıkış maliyetinin tamlığı, bilinen tutardan ayrı tutulur.
-- Eski hareketler varsayılan olarak tam işaretlenmez; yeni kolonlar NULL kalır.
-- Katman–tüketim ilişkisi yalnız bu migration sonrası yazılan çıkışlarda vardır.

ALTER TABLE stock_movements
  ADD COLUMN cost_local_known DECIMAL(24,6) NULL AFTER cost_reporting,
  ADD COLUMN cost_reporting_known DECIMAL(24,6) NULL AFTER cost_local_known,
  ADD COLUMN uncosted_qty_local DECIMAL(18,6) NULL AFTER cost_reporting_known,
  ADD COLUMN uncosted_qty_reporting DECIMAL(18,6) NULL AFTER uncosted_qty_local,
  ADD COLUMN cost_complete_local TINYINT NULL AFTER uncosted_qty_reporting,
  ADD COLUMN cost_complete_reporting TINYINT NULL AFTER cost_complete_local,
  ADD COLUMN cost_stale TINYINT NULL AFTER cost_complete_reporting,
  ADD COLUMN cost_review VARCHAR(32) NULL AFTER cost_stale;

CREATE TABLE stock_cost_consumptions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  movement_id BIGINT UNSIGNED NOT NULL,
  layer_id BIGINT UNSIGNED NOT NULL,
  quantity DECIMAL(18,6) NOT NULL,
  unit_cost_local_snapshot DECIMAL(18,6) NULL,
  unit_cost_reporting_snapshot DECIMAL(18,6) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cost_consumption_movement (movement_id),
  KEY idx_cost_consumption_layer (layer_id),
  CONSTRAINT fk_cost_consumption_movement FOREIGN KEY (movement_id) REFERENCES stock_movements (id),
  CONSTRAINT fk_cost_consumption_layer FOREIGN KEY (layer_id) REFERENCES stock_cost_layers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
