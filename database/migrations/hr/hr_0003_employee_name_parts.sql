ALTER TABLE hr_employees
  ADD COLUMN first_name VARCHAR(100) NULL AFTER full_name,
  ADD COLUMN middle_name VARCHAR(100) NULL AFTER first_name,
  ADD COLUMN last_name VARCHAR(100) NULL AFTER middle_name,
  ADD INDEX idx_hr_employees_last_name (last_name),
  ADD INDEX idx_hr_employees_first_name (first_name);

UPDATE hr_employees
SET
  first_name = SUBSTRING_INDEX(TRIM(full_name), ' ', 1),
  last_name = IF(LOCATE(' ', TRIM(full_name)) > 0, SUBSTRING_INDEX(TRIM(full_name), ' ', -1), NULL),
  middle_name = NULLIF(TRIM(SUBSTRING(
    TRIM(full_name),
    CHAR_LENGTH(SUBSTRING_INDEX(TRIM(full_name), ' ', 1)) + 2,
    CHAR_LENGTH(TRIM(full_name))
      - CHAR_LENGTH(SUBSTRING_INDEX(TRIM(full_name), ' ', 1))
      - CHAR_LENGTH(SUBSTRING_INDEX(TRIM(full_name), ' ', -1))
      - 2
  )), '')
WHERE first_name IS NULL
  AND NOT (employment_status = 'draft' AND full_name = 'Taslak');
