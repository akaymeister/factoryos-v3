-- Mesai saati kartına görünen isim.

ALTER TABLE hr_rule_periods
  ADD COLUMN name VARCHAR(80) NULL AFTER valid_to;
