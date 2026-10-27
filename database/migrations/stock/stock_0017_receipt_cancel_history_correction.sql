-- Mal kabul iptali ve tarihsel FIFO düzeltmesi. stock_0016'dan sonra uygulanır (enum PROJECT_RETURN_IN içerir).
-- RECEIPT_REVERSAL_OUT: iptal edilen mal kabul hareketinin ters kaydı. return_of_movement_id orijinal RECEIPT_IN'dir.
-- OWNERSHIP_CORRECTION_OUT / _IN: tarihsel FIFO düzeltmesinde katman sahipliğini taşıyan eş hareketler. Net bakiye 0.
-- goods_receipts iptal bilgisi: fiş silinmez, durum cancelled olur, gerekçe ve iptal eden saklanır.
-- stock_corrections: düzeltme anahtarı tekrar çalıştırmayı engeller; önce/sonra görüntüsü saklanır.
-- stock_cost_consumptions.correction_id: düzeltmenin eklediği tüketim satırları (yeniden kurulan eski çıkış detayı dahil).
-- stock_cost_adjustments: tarihsel maliyet farkı. Çıkış hareketinin kayıtlı maliyeti değişmez; fark ayrı satırdır.

-- Ön koşul: stock_0016 kurulu değilse ilk ifade hata verir ve hiçbir şema değişikliği yapılmaz.
SELECT return_of_movement_id FROM stock_movements LIMIT 0;

SELECT id FROM stock_cost_returns LIMIT 0;

ALTER TABLE stock_movements
  MODIFY COLUMN movement_type ENUM(
    'IN', 'OUT', 'TRANSFER_IN', 'TRANSFER_OUT', 'ADJUSTMENT', 'VOID', 'REPLACE',
    'MANUAL_REQUEST', 'MANUAL_APPROVED', 'RECEIPT_IN', 'PROJECT_ISSUE_OUT', 'SHIPMENT_OUT',
    'PROJECT_RETURN_IN', 'RECEIPT_REVERSAL_OUT', 'OWNERSHIP_CORRECTION_OUT', 'OWNERSHIP_CORRECTION_IN'
  ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE goods_receipts
  ADD COLUMN cancel_reason VARCHAR(500) NULL AFTER notes,
  ADD COLUMN cancelled_by BIGINT UNSIGNED NULL AFTER cancel_reason,
  ADD COLUMN cancelled_at DATETIME NULL AFTER cancelled_by,
  ADD CONSTRAINT fk_gr_cancelled_by FOREIGN KEY (cancelled_by) REFERENCES users (id);

CREATE TABLE stock_corrections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  correction_key VARCHAR(64) NOT NULL,
  correction_type VARCHAR(32) NOT NULL,
  status ENUM('applied', 'rolled_back') NOT NULL DEFAULT 'applied',
  plan_hash CHAR(64) NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  before_json JSON NOT NULL,
  after_json JSON NULL,
  applied_by BIGINT UNSIGNED NULL,
  applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  rolled_back_by BIGINT UNSIGNED NULL,
  rolled_back_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_corrections_key (correction_key),
  CONSTRAINT fk_stock_corrections_applied_by FOREIGN KEY (applied_by) REFERENCES users (id),
  CONSTRAINT fk_stock_corrections_rolled_back_by FOREIGN KEY (rolled_back_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE stock_cost_consumptions
  ADD COLUMN correction_id BIGINT UNSIGNED NULL AFTER unit_cost_reporting_snapshot,
  ADD KEY idx_scc_correction (correction_id),
  ADD CONSTRAINT fk_scc_correction FOREIGN KEY (correction_id) REFERENCES stock_corrections (id);

CREATE TABLE stock_cost_adjustments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  correction_id BIGINT UNSIGNED NOT NULL,
  movement_id BIGINT UNSIGNED NOT NULL,
  consumer_project_id BIGINT UNSIGNED NOT NULL,
  recorded_cost_local DECIMAL(24,6) NULL,
  recorded_cost_reporting DECIMAL(24,6) NULL,
  corrected_cost_local DECIMAL(24,6) NULL,
  corrected_cost_reporting DECIMAL(24,6) NULL,
  delta_local DECIMAL(24,6) NOT NULL,
  delta_reporting DECIMAL(24,6) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sca_correction_movement (correction_id, movement_id),
  KEY idx_sca_project (consumer_project_id),
  CONSTRAINT fk_sca_correction FOREIGN KEY (correction_id) REFERENCES stock_corrections (id),
  CONSTRAINT fk_sca_movement FOREIGN KEY (movement_id) REFERENCES stock_movements (id),
  CONSTRAINT fk_sca_project FOREIGN KEY (consumer_project_id) REFERENCES projects (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
