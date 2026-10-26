-- core_0007_users_status_fields.sql
-- Kullanıcı arşiv/pasifleştirme meta alanları (is_active core_0002'de mevcut)

ALTER TABLE users
  ADD COLUMN archived_at DATETIME NULL COMMENT 'Pasifleştirme zamanı'
  AFTER updated_at;

ALTER TABLE users
  ADD COLUMN archived_by BIGINT UNSIGNED NULL COMMENT 'Pasifleştiren kullanıcı'
  AFTER archived_at;

ALTER TABLE users
  ADD COLUMN archive_reason VARCHAR(255) NULL COMMENT 'Pasifleştirme nedeni'
  AFTER archived_by;

ALTER TABLE users
  ADD CONSTRAINT fk_users_archived_by
  FOREIGN KEY (archived_by) REFERENCES users(id) ON DELETE SET NULL;
