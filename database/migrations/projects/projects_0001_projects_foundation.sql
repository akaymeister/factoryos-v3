-- projects_0001_projects_foundation.sql
-- Gate 3 — Proje çekirdeği (stok modülü öncesi minimum proje tanımı)

CREATE TABLE IF NOT EXISTS projects (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_code VARCHAR(32) NOT NULL,
  project_name VARCHAR(256) NOT NULL,
  customer_name VARCHAR(256) NULL,
  status ENUM('draft', 'active', 'paused', 'completed', 'archived') NOT NULL DEFAULT 'draft',
  start_date DATE NULL,
  end_date DATE NULL,
  responsible_user_id BIGINT UNSIGNED NULL,
  description TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  archived_at DATETIME NULL,
  archived_by BIGINT UNSIGNED NULL,
  archive_reason VARCHAR(512) NULL,
  created_by BIGINT UNSIGNED NULL,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_projects_project_code (project_code),
  KEY idx_projects_status (status),
  KEY idx_projects_is_active (is_active),
  KEY idx_projects_archived_at (archived_at),
  KEY idx_projects_responsible_user (responsible_user_id),
  KEY idx_projects_created_at (created_at),
  CONSTRAINT fk_projects_responsible_user
    FOREIGN KEY (responsible_user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_projects_archived_by
    FOREIGN KEY (archived_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_projects_created_by
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_projects_updated_by
    FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
