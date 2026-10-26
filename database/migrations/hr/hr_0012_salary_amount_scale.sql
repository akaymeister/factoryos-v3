-- Maaş tutarları 6 hane saklanır. Ekranda 2 hane gösterilir.
ALTER TABLE hr_employees
  MODIFY official_local_amount DECIMAL(24, 6) NULL,
  MODIFY unofficial_local_amount DECIMAL(24, 6) NULL,
  MODIFY unofficial_reporting_amount DECIMAL(24, 6) NULL,
  MODIFY salary_amount DECIMAL(24, 6) NULL;

ALTER TABLE hr_compensation_history
  MODIFY official_local_amount DECIMAL(24, 6) NULL,
  MODIFY unofficial_local_amount DECIMAL(24, 6) NULL,
  MODIFY unofficial_reporting_amount DECIMAL(24, 6) NULL,
  MODIFY salary_amount DECIMAL(24, 6) NULL;
