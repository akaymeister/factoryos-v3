-- finance_0009_fx_commission_reporting.sql
-- Nakit hedefli döviz bozdurma komisyonunu fabrika genel gideri dağıtımına bağlar.

ALTER TABLE finance_fx_details
  ADD COLUMN commission_reporting_locked DECIMAL(20,6) NULL AFTER commission_amount,
  ADD COLUMN reporting_currency_code CHAR(3) NULL AFTER commission_reporting_locked,
  ADD COLUMN fx_local_per_reporting DECIMAL(20,8) NULL AFTER reporting_currency_code,
  ADD CONSTRAINT fk_finance_fx_reporting_currency
    FOREIGN KEY (reporting_currency_code) REFERENCES currencies (code);

UPDATE finance_fx_details fx
INNER JOIN finance_documents d ON d.id = fx.document_id
INNER JOIN finance_movements m
  ON m.document_id = d.id AND m.direction = 'in'
INNER JOIN finance_accounts a
  ON a.id = m.account_id AND a.account_type = 'cash'
INNER JOIN system_settings s
  ON s.setting_key = 'reporting_currency_code'
 AND s.setting_value = fx.target_currency
SET fx.commission_reporting_locked = fx.commission_amount,
    fx.reporting_currency_code = fx.target_currency,
    fx.fx_local_per_reporting = 1
WHERE fx.commission_amount > 0
  AND fx.commission_reporting_locked IS NULL;
