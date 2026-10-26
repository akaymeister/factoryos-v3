-- finance_0008_project_expense_reporting.sql
-- Günlük harcamayı proje kârlılığı ve aylık fabrika gideri dağıtımı için
-- kayıt anındaki rapor para birimi karşılığıyla kilitler.

ALTER TABLE finance_daily_expenses
  ADD COLUMN amount_reporting_locked DECIMAL(20,6) NULL AFTER project_id,
  ADD COLUMN reporting_currency_code CHAR(3) NULL AFTER amount_reporting_locked,
  ADD COLUMN fx_local_per_reporting DECIMAL(20,8) NULL AFTER reporting_currency_code,
  ADD KEY idx_finance_daily_scope_project (scope, project_id),
  ADD CONSTRAINT fk_finance_daily_reporting_currency
    FOREIGN KEY (reporting_currency_code) REFERENCES currencies (code);

UPDATE finance_daily_expenses e
INNER JOIN finance_documents d ON d.id = e.document_id
INNER JOIN system_settings s
  ON s.setting_key = 'reporting_currency_code'
 AND s.setting_value = d.currency_code
SET e.amount_reporting_locked = d.amount,
    e.reporting_currency_code = d.currency_code,
    e.fx_local_per_reporting = 1
WHERE e.amount_reporting_locked IS NULL;
