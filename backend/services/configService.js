'use strict';

const { query } = require('../config/db');

async function getActiveCountryCode() {
  const rows = await query(
    `SELECT setting_value FROM system_settings WHERE setting_key = 'active_country_code' LIMIT 1`
  );
  return rows[0]?.setting_value || 'UZ';
}

async function getPublicConfig() {
  const countryCode = await getActiveCountryCode();
  const profiles = await query(
    `SELECT country_code, name_i18n_key, local_currency, base_reporting_currency,
            default_locale, supported_locales, phone_country_code, date_format, number_locale
     FROM country_profiles
     WHERE is_active = 1`
  );

  const active = profiles.find((p) => p.country_code === countryCode) || profiles[0];

  const settingsRows = await query(
    `SELECT setting_key, setting_value, value_type FROM system_settings
     WHERE setting_key IN ('session_timeout_minutes', 'maintenance_mode')`
  );
  const settings = Object.fromEntries(
    settingsRows.map((r) => [r.setting_key, r.setting_value])
  );

  return {
    activeCountryCode: countryCode,
    countryProfile: active
      ? {
          ...active,
          supported_locales: parseJson(active.supported_locales, [])
        }
      : null,
    countries: profiles.map((p) => ({
      ...p,
      supported_locales: parseJson(p.supported_locales, [])
    })),
    settings,
    moneyFormat: {
      storageDecimals: 6,
      displayDecimals: 2,
      rounding: 'half-up'
    }
  };
}

function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

module.exports = { getPublicConfig, getActiveCountryCode };
