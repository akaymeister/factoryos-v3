-- Pozisyon hiyerarşisi: her pozisyonun bağlı olduğu üst pozisyon (onay akışında "üst pozisyon" adımı).

SET NAMES utf8mb4;

ALTER TABLE hr_positions
  ADD COLUMN parent_position_id BIGINT UNSIGNED NULL AFTER department_id,
  ADD KEY idx_hr_positions_parent (parent_position_id),
  ADD CONSTRAINT fk_hr_positions_parent FOREIGN KEY (parent_position_id) REFERENCES hr_positions (id) ON DELETE SET NULL;
