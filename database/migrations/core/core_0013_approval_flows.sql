-- core_0013_approval_flows.sql
-- Akış bazlı onay: her akışın sıralı adımları vardır. Adım onaylayıcısı yetki, kişi, İK pozisyonu
-- veya (sonraki aşama) talep sahibinin yöneticisi olabilir. Onaya gönderilen her kayıt bir onay talebi
-- açar; o adımın onaylayıcılarına görev ve bildirim düşer.

CREATE TABLE IF NOT EXISTS approval_flows (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  flow_key VARCHAR(64) NOT NULL,
  name_i18n_key VARCHAR(128) NOT NULL,
  module_key VARCHAR(64) NOT NULL,
  approve_perm_key VARCHAR(128) NOT NULL,
  link_path VARCHAR(255) NOT NULL,
  allow_self_approve TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  updated_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_approval_flows_key (flow_key),
  CONSTRAINT fk_approval_flows_updated FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS approval_flow_steps (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  flow_id INT UNSIGNED NOT NULL,
  step_order TINYINT UNSIGNED NOT NULL,
  approver_type ENUM('permission', 'user', 'position', 'manager') NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  hr_position_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_approval_step_order (flow_id, step_order),
  CONSTRAINT fk_approval_step_flow FOREIGN KEY (flow_id) REFERENCES approval_flows (id) ON DELETE CASCADE,
  CONSTRAINT fk_approval_step_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS approval_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  flow_id INT UNSIGNED NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  title_vars JSON NULL,
  submitted_by BIGINT UNSIGNED NULL,
  status ENUM('pending', 'completed', 'returned', 'cancelled') NOT NULL DEFAULT 'pending',
  current_step TINYINT UNSIGNED NOT NULL DEFAULT 1,
  step_count TINYINT UNSIGNED NOT NULL DEFAULT 1,
  result_note VARCHAR(1000) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at DATETIME NULL,
  KEY idx_approval_requests_entity (entity_type, entity_id),
  KEY idx_approval_requests_status (status),
  CONSTRAINT fk_approval_requests_flow FOREIGN KEY (flow_id) REFERENCES approval_flows (id),
  CONSTRAINT fk_approval_requests_user FOREIGN KEY (submitted_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS approval_tasks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  step_order TINYINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  is_override TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('pending', 'done', 'closed') NOT NULL DEFAULT 'pending',
  action VARCHAR(32) NULL,
  acted_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_approval_task (request_id, step_order, user_id),
  KEY idx_approval_tasks_user (user_id, status),
  CONSTRAINT fk_approval_tasks_request FOREIGN KEY (request_id) REFERENCES approval_requests (id) ON DELETE CASCADE,
  CONSTRAINT fk_approval_tasks_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO approval_flows (flow_key, name_i18n_key, module_key, approve_perm_key, link_path, allow_self_approve)
VALUES ('hr.compensation', 'approvals.flow.hr.compensation', 'hr', 'hr.compensation.approve', 'hr.html#compensation', 1)
ON DUPLICATE KEY UPDATE flow_key = flow_key;

INSERT INTO approval_flow_steps (flow_id, step_order, approver_type)
SELECT f.id, 1, 'permission' FROM approval_flows f
WHERE f.flow_key = 'hr.compensation'
  AND NOT EXISTS (SELECT 1 FROM approval_flow_steps s WHERE s.flow_id = f.id);
