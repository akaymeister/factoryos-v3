ALTER TABLE hr_employees
  MODIFY hire_date DATE NULL,
  MODIFY employment_status ENUM('active', 'passive', 'draft') NOT NULL DEFAULT 'active';
