-- Ücretsiz izinde proje boş kalabilir. Diğer puantaj satırlarında proje zorunluluğu sürer.

ALTER TABLE hr_attendance
  DROP FOREIGN KEY fk_hr_attendance_project;

ALTER TABLE hr_attendance
  MODIFY project_id BIGINT UNSIGNED NULL;

ALTER TABLE hr_attendance
  ADD CONSTRAINT fk_hr_attendance_project
    FOREIGN KEY (project_id) REFERENCES projects (id);
