-- core_0006_users_must_change_password.sql
-- Kullanıcı şifre değişim zorunluluğu (Gate 2B.1)
-- Tekrar çalıştırma: migration runner schema_migrations ile engellenir.

ALTER TABLE users
  ADD COLUMN must_change_password TINYINT(1) NOT NULL DEFAULT 0
  COMMENT 'Login sonrası şifre değişimi zorunlu'
  AFTER is_active;
