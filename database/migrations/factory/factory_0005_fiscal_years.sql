-- factory_0005_fiscal_years.sql
-- Aşama 9 — Mali yıl (1 Ocak–31 Aralık) kapanışı. Açık yıl için kayıt tutulmaz; yalnız yetkili onayla kapanan yıl yazılır.
-- Kapanış hiçbir bakiye, stok, alacak, borç veya maliyet kaydını değiştirmez; yalnız o anki yıl sonucunu ve parmak izini saklar.
-- Kapalı yıla yazan işlem yalnız düzeltme yetkisi ve gerekçeyle geçer; her geçiş fiscal_year_corrections tablosuna yazılır.

CREATE TABLE IF NOT EXISTS fiscal_years (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  fiscal_year SMALLINT UNSIGNED NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status ENUM('closed') NOT NULL DEFAULT 'closed',
  reporting_currency_code CHAR(3) NOT NULL,
  fingerprint CHAR(64) NOT NULL,
  summary_json JSON NOT NULL,
  note VARCHAR(500) NULL,
  closed_by BIGINT UNSIGNED NULL,
  closed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fiscal_years_year (fiscal_year),
  CONSTRAINT fk_fiscal_years_currency FOREIGN KEY (reporting_currency_code) REFERENCES currencies (code),
  CONSTRAINT chk_fiscal_years_range CHECK (start_date = MAKEDATE(fiscal_year, 1) AND end_date = DATE_ADD(MAKEDATE(fiscal_year + 1, 1), INTERVAL -1 DAY))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fiscal_year_corrections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  fiscal_year SMALLINT UNSIGNED NOT NULL,
  entity VARCHAR(64) NOT NULL,
  entity_ref VARCHAR(128) NULL,
  affected_dates JSON NOT NULL,
  reason VARCHAR(500) NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  request_path VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_fyc_year (fiscal_year, created_at),
  CONSTRAINT fk_fyc_year FOREIGN KEY (fiscal_year) REFERENCES fiscal_years (fiscal_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
