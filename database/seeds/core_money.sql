-- Gate 3A: countries, currencies, money system settings (idempotent)

INSERT INTO currencies (code, name, symbol, decimal_digits, is_active) VALUES
  ('UZS', 'Uzbekistan Som', 'soʻm', 2, 1),
  ('USD', 'US Dollar', '$', 2, 1),
  ('TRY', 'Turkish Lira', '₺', 2, 1),
  ('EUR', 'Euro', '€', 2, 1),
  ('RUB', 'Russian Ruble', '₽', 2, 1)
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  symbol = VALUES(symbol),
  decimal_digits = VALUES(decimal_digits),
  is_active = VALUES(is_active);

INSERT INTO countries (code, name, default_currency_code, is_active) VALUES
  ('UZ', 'Uzbekistan', 'UZS', 1),
  ('TR', 'Türkiye', 'TRY', 1),
  ('US', 'United States', 'USD', 1)
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  default_currency_code = VALUES(default_currency_code),
  is_active = VALUES(is_active);

INSERT IGNORE INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('company_country_code', 'UZ', 'string', 'Şirket ülke kodu (ISO-3166 alpha-2)'),
  ('local_currency_code', 'UZS', 'string', 'Yerel para birimi (ISO 4217)'),
  ('reporting_currency_code', 'USD', 'string', 'Raporlama para birimi (ISO 4217)');
