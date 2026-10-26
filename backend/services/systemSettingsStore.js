'use strict';

const { query, withTransaction } = require('../config/db');

async function getSettingValue(key) {
  const rows = await query(
    `SELECT setting_value FROM system_settings WHERE setting_key = :key LIMIT 1`,
    { key }
  );
  return rows[0]?.setting_value ?? null;
}

async function getSettingsMap(keys) {
  if (!keys.length) return {};
  const placeholders = keys.map((_, i) => `:k${i}`).join(', ');
  const params = Object.fromEntries(keys.map((k, i) => [`k${i}`, k]));
  const rows = await query(
    `SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN (${placeholders})`,
    params
  );
  const map = Object.fromEntries(keys.map((k) => [k, '']));
  for (const row of rows) {
    map[row.setting_key] = row.setting_value ?? '';
  }
  return map;
}

async function upsertSetting(conn, key, value, userId, description) {
  await conn.query(
    `INSERT INTO system_settings (setting_key, setting_value, value_type, description, updated_by)
     VALUES (?, ?, 'string', ?, ?)
     ON DUPLICATE KEY UPDATE
       setting_value = VALUES(setting_value),
       updated_by = VALUES(updated_by)`,
    [key, value, description, userId]
  );
}

async function upsertSettings(userId, entries) {
  await withTransaction(async (conn) => {
    for (const entry of entries) {
      await upsertSetting(conn, entry.key, entry.value, userId, entry.description || entry.key);
    }
  });
}

module.exports = {
  getSettingValue,
  getSettingsMap,
  upsertSetting,
  upsertSettings
};
