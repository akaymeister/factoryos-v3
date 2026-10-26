CREATE TABLE IF NOT EXISTS hr_employee_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  document_name VARCHAR(160) NOT NULL,
  file_name VARCHAR(200) NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  file_size INT UNSIGNED NOT NULL,
  storage_ref VARCHAR(255) NOT NULL,
  uploaded_by BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hr_employee_documents_employee (employee_id, created_at),
  CONSTRAINT fk_hr_employee_documents_employee FOREIGN KEY (employee_id) REFERENCES hr_employees (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
