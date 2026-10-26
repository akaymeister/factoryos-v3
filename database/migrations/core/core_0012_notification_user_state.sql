-- core_0012_notification_user_state.sql
-- Kullanıcı bazlı bildirim okundu / temizleme durumu (genel bildirimler için)

CREATE TABLE IF NOT EXISTS notification_user_states (
  user_id BIGINT UNSIGNED NOT NULL,
  notification_id BIGINT UNSIGNED NOT NULL,
  read_at DATETIME NULL,
  dismissed_at DATETIME NULL,
  PRIMARY KEY (user_id, notification_id),
  KEY idx_nus_user_dismissed (user_id, dismissed_at),
  CONSTRAINT fk_nus_user
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_nus_notification
    FOREIGN KEY (notification_id) REFERENCES notifications (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
