CREATE TABLE IF NOT EXISTS finance_work_areas (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(160) NOT NULL,
  name_key VARCHAR(160) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_finance_work_area_name (name_key),
  CONSTRAINT fk_finance_work_area_user FOREIGN KEY (created_by) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS finance_party_work_areas (
  party_id BIGINT UNSIGNED NOT NULL,
  work_area_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (party_id, work_area_id),
  KEY idx_fpwa_area (work_area_id),
  CONSTRAINT fk_fpwa_party FOREIGN KEY (party_id) REFERENCES finance_parties (id),
  CONSTRAINT fk_fpwa_area FOREIGN KEY (work_area_id) REFERENCES finance_work_areas (id)
);

INSERT INTO finance_work_areas (name, name_key)
SELECT seed.name, seed.name_key
FROM (
  SELECT 'Aksesuar' AS name, 'aksesuar' AS name_key
  UNION ALL SELECT 'Hammadde tedarikçisi', 'hammadde tedarikçisi'
  UNION ALL SELECT 'Taşeron', 'taşeron'
  UNION ALL SELECT 'Montajcı', 'montajcı'
  UNION ALL SELECT 'Boyacı', 'boyacı'
) AS seed
WHERE NOT EXISTS (
  SELECT 1 FROM finance_work_areas existing WHERE existing.name_key = seed.name_key
);
