-- factory_0003_overhead_classifications.sql
-- Aşama 6 — Fabrika genel gider havuzu. Havuz kaynak kayıtlardan okunur; ayrı tutar tablosu yoktur.
-- Bu tablo yalnız kullanıcının verdiği sınıflandırma kararını tutar. Mevcut gider, fatura ve bordro kayıtları değişmez.
-- subject_type: 'expense_category' (finans harcama türü), 'daily_expense' (tek harcama belgesi), 'purchase_line' (hizmet satırı).
-- 'excluded' kararı kaydı genel giderden çıkarır; kayıt silinmez.

CREATE TABLE IF NOT EXISTS factory_overhead_classifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  subject_type ENUM('expense_category', 'daily_expense', 'purchase_line') NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  overhead_category ENUM('rent', 'fuel', 'electricity', 'maintenance', 'security', 'management', 'other', 'excluded') NOT NULL,
  note VARCHAR(500) NULL,
  decided_by BIGINT UNSIGNED NULL,
  decided_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_factory_overhead_subject (subject_type, subject_id),
  CONSTRAINT fk_factory_overhead_decided_by FOREIGN KEY (decided_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
