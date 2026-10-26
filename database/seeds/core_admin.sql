-- Core admin seed: super_admin rolü, varsayılan admin kullanıcı, ülke profilleri
-- Admin şifresi: 1234 (bcrypt, scripts/run-seed.js tarafından hash'lenir; yalnızca lokal test)

INSERT INTO roles (slug, name, is_system) VALUES
  ('super_admin', 'Süper Yönetim', 1),
  ('viewer', 'İzleyici', 1)
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT INTO country_profiles (
  country_code, name_i18n_key, local_currency, base_reporting_currency,
  default_locale, supported_locales, phone_country_code, date_format, number_locale, is_active
) VALUES
  ('UZ', 'country.uz', 'UZS', 'USD', 'uz', '["uz","ru","en","tr"]', '+998', 'DD.MM.YYYY', 'uz-UZ', 1),
  ('TR', 'country.tr', 'TRY', 'USD', 'tr', '["tr","en"]', '+90', 'DD.MM.YYYY', 'tr-TR', 1)
ON DUPLICATE KEY UPDATE
  local_currency = VALUES(local_currency),
  default_locale = VALUES(default_locale);

INSERT INTO system_settings (setting_key, setting_value, value_type, description) VALUES
  ('active_country_code', 'UZ', 'string', 'Aktif ülke profili'),
  ('maintenance_mode', 'none', 'string', 'Bakım modu: none | migration | restore | full'),
  ('session_timeout_minutes', '480', 'number', 'Oturum zaman aşımı (dakika)')
ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value);
