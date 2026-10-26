-- factory_0001_factories.sql
-- Aşama 2 — Fabrika kimliği. Müşteri projesi değildir; projects tablosuna bağlanmaz.
-- Mali yıllardan bağımsız, kalıcı kayıttır. Başlangıç kaydı yalnız tablo boşken eklenir.

CREATE TABLE IF NOT EXISTS factories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(256) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_factories_code (code),
  KEY idx_factories_is_active (is_active),
  CONSTRAINT fk_factories_updated_by
    FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO factories (code, name, is_active)
SELECT 'FAB-01', 'Ana Fabrika', 1
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM factories);
