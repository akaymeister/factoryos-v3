-- Çalışılan günlerden düşülecek gün tamamlama farkı. Elle girilir.
ALTER TABLE hr_rule_periods
  ADD COLUMN day_completion_diff DECIMAL(8, 2) NOT NULL DEFAULT 0 AFTER monthly_work_days;
