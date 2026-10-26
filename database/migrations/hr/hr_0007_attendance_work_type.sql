-- Günlük puantaj satırı, İK ayarlarındaki çalışma şekline bağlanır.
-- Fazla mesai şekli günde seçilmez; saatler sunucuda saklanır.

ALTER TABLE hr_attendance
  ADD COLUMN work_type_id BIGINT UNSIGNED NULL AFTER work_status,
  ADD KEY idx_hr_attendance_work_type (work_type_id),
  ADD CONSTRAINT fk_hr_attendance_work_type
    FOREIGN KEY (work_type_id) REFERENCES hr_work_types (id) ON DELETE RESTRICT;
