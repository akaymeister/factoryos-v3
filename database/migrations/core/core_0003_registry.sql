-- core_0003_registry.sql
-- Modül / sayfa / kart / aksiyon registry tabloları

CREATE TABLE IF NOT EXISTS erp_modules (
  module_key VARCHAR(64) NOT NULL PRIMARY KEY,
  name_i18n_key VARCHAR(128) NOT NULL,
  icon VARCHAR(64) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_visible TINYINT(1) NOT NULL DEFAULT 1,
  manifest_version VARCHAR(32) NULL,
  depends_on JSON NULL,
  company_id INT UNSIGNED NULL DEFAULT 1,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS erp_pages (
  page_key VARCHAR(128) NOT NULL PRIMARY KEY,
  module_key VARCHAR(64) NOT NULL,
  path VARCHAR(255) NOT NULL,
  name_i18n_key VARCHAR(128) NOT NULL,
  icon VARCHAR(64) NULL,
  required_permissions JSON NOT NULL,
  permission_mode ENUM('any','all') NOT NULL DEFAULT 'any',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_visible TINYINT(1) NOT NULL DEFAULT 1,
  show_in_nav TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  company_id INT UNSIGNED NULL DEFAULT 1,
  CONSTRAINT fk_pages_module FOREIGN KEY (module_key) REFERENCES erp_modules(module_key) ON DELETE CASCADE,
  INDEX idx_pages_module (module_key),
  INDEX idx_pages_path (path)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS erp_page_cards (
  card_key VARCHAR(128) NOT NULL PRIMARY KEY,
  page_key VARCHAR(128) NOT NULL,
  module_key VARCHAR(64) NOT NULL,
  title_i18n_key VARCHAR(128) NOT NULL,
  description_i18n_key VARCHAR(255) NULL,
  icon VARCHAR(64) NULL,
  target_path VARCHAR(255) NULL,
  required_permissions JSON NOT NULL,
  permission_mode ENUM('any','all') NOT NULL DEFAULT 'any',
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_visible TINYINT(1) NOT NULL DEFAULT 1,
  CONSTRAINT fk_cards_page FOREIGN KEY (page_key) REFERENCES erp_pages(page_key) ON DELETE CASCADE,
  INDEX idx_cards_page (page_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS erp_page_actions (
  action_key VARCHAR(128) NOT NULL PRIMARY KEY,
  page_key VARCHAR(128) NOT NULL,
  module_key VARCHAR(64) NOT NULL,
  label_i18n_key VARCHAR(128) NOT NULL,
  action_type VARCHAR(32) NOT NULL DEFAULT 'button',
  api_method VARCHAR(16) NULL,
  api_path VARCHAR(255) NULL,
  required_permissions JSON NOT NULL,
  permission_mode ENUM('any','all') NOT NULL DEFAULT 'any',
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  CONSTRAINT fk_actions_page FOREIGN KEY (page_key) REFERENCES erp_pages(page_key) ON DELETE CASCADE,
  INDEX idx_actions_page (page_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
