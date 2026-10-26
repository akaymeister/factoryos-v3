-- Yapılan iş kalemleri. Puantaj saatinin hangi işe yazıldığını tutar.
-- Ücret katsayısı yoktur. Bordro hesabı bu kolonu okumaz.

CREATE TABLE IF NOT EXISTS hr_work_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hr_work_items_name (name),
  KEY idx_hr_work_items_active (is_active, sort_order),
  CONSTRAINT fk_hr_work_items_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_hr_work_items_updated_by FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE hr_attendance
  ADD COLUMN work_item_id BIGINT UNSIGNED NULL AFTER work_type_id,
  ADD KEY idx_hr_attendance_work_item (work_item_id),
  ADD CONSTRAINT fk_hr_attendance_work_item
    FOREIGN KEY (work_item_id) REFERENCES hr_work_items (id) ON DELETE RESTRICT;
