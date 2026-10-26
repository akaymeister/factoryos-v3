-- core_0009_admin_panel_cleanup.sql
-- Admin panel final cleanup: role/position metadata

ALTER TABLE roles
  ADD COLUMN description VARCHAR(512) NULL AFTER name,
  ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1 AFTER is_system;

ALTER TABLE positions
  ADD COLUMN description VARCHAR(512) NULL AFTER name,
  ADD COLUMN updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at;
