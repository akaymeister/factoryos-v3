-- finance_0003_shared_companies.sql
-- Ortak firma kaynağı mevcut finance_parties tablosudur. Yeni firma tablosu açılmaz.
-- Bu dosya kayıt birleştirmez, isim eşitlemez ve mevcut satırları güncellemez.
-- Eski satın alma tedarikçisi ve proje müşteri metni yerinde kalır.
-- Yeni belgeler kimlik anlık görüntüsünü kendisi yazar. Eski belgeler boş kalır.

ALTER TABLE projects
  ADD COLUMN customer_party_id BIGINT UNSIGNED NULL AFTER customer_name,
  ADD KEY idx_projects_customer_party (customer_party_id),
  ADD CONSTRAINT fk_projects_customer_party
    FOREIGN KEY (customer_party_id) REFERENCES finance_parties (id);

ALTER TABLE finance_supplier_bills
  ADD COLUMN party_code_snapshot VARCHAR(32) NULL AFTER party_id,
  ADD COLUMN party_name_snapshot VARCHAR(255) NULL AFTER party_code_snapshot;

ALTER TABLE finance_payment_requests
  ADD COLUMN party_code_snapshot VARCHAR(32) NULL AFTER party_id,
  ADD COLUMN party_name_snapshot VARCHAR(255) NULL AFTER party_code_snapshot;

CREATE TABLE IF NOT EXISTS company_match_decisions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  subject_type VARCHAR(32) NOT NULL,
  subject_id BIGINT UNSIGNED NOT NULL,
  decision VARCHAR(16) NOT NULL,
  party_id BIGINT UNSIGNED NULL,
  reason VARCHAR(500) NOT NULL,
  decided_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_company_match_subject (subject_type, subject_id, id),
  CONSTRAINT fk_company_match_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_company_match_user FOREIGN KEY (decided_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
