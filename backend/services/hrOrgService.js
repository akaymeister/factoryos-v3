'use strict';

const { query } = require('../config/db');
const { HrError } = require('./hrEmployeeService');
const { resolveMoneySettings } = require('./moneyService');
const { roundSystemFx } = require('./hrWageEngine');

const FX_KEY = 'fx_local_to_reporting';

async function listDepartments() {
  const departments = await query(
    `SELECT id, code, name, is_active FROM hr_departments ORDER BY is_active DESC, name`
  );
  const positions = await query(
    `SELECT id, department_id, parent_position_id, code, name, is_active FROM hr_positions ORDER BY name`
  );
  return { departments, positions };
}

/** Üst pozisyon geçerli mi: aktif olmalı, kendisi veya alt pozisyonu olamaz. */
async function validateParent(positionId, parentId) {
  if (parentId == null) return null;
  const rows = await query('SELECT id, parent_position_id, is_active FROM hr_positions');
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const parent = byId.get(parentId);
  if (!parent || !parent.is_active) throw new HrError(400, 'PARENT_MISSING', 'Bağlı olduğu pozisyon bulunamadı.');
  if (positionId == null) return parentId;
  let cursor = parentId;
  for (let guard = 0; cursor != null && guard <= rows.length; guard += 1) {
    if (cursor === positionId) {
      throw new HrError(400, 'PARENT_CYCLE', 'Pozisyon kendisine veya kendi alt pozisyonuna bağlanamaz.');
    }
    const row = byId.get(cursor);
    cursor = row && row.parent_position_id != null ? Number(row.parent_position_id) : null;
  }
  return parentId;
}

function parseParentId(value) {
  if (value === null || value === undefined || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HrError(400, 'PARENT_MISSING', 'Bağlı olduğu pozisyon bulunamadı.');
  return id;
}

async function updatePositionParent(id, body) {
  const positionId = Number(id);
  const rows = await query('SELECT id FROM hr_positions WHERE id = :positionId', { positionId });
  if (!rows.length) throw new HrError(404, 'POSITION_MISSING', 'Pozisyon bulunamadı.');
  const parentId = await validateParent(positionId, parseParentId(body.parentPositionId));
  await query('UPDATE hr_positions SET parent_position_id = :parentId WHERE id = :positionId', { parentId, positionId });
  return { id: positionId, parentPositionId: parentId };
}

async function createDepartment(body) {
  const name = String(body.name || '').trim();
  if (!name) throw new HrError(400, 'NAME_REQUIRED', 'Departman adı zorunludur.');
  const same = await query(
    'SELECT id FROM hr_departments WHERE is_active = 1 AND TRIM(name) = :name LIMIT 1',
    { name }
  );
  if (same.length) throw new HrError(409, 'DEPARTMENT_EXISTS', `"${name}" adında bir departman zaten var.`);
  const result = await query(
    'INSERT INTO hr_departments (code, name) VALUES (:code, :name)',
    { code: body.code || null, name }
  );
  return { id: result.insertId, name };
}

async function createPosition(body) {
  const name = String(body.name || '').trim();
  const departmentId = Number(body.departmentId);
  if (!name || !departmentId) throw new HrError(400, 'POSITION_REQUIRED', 'Pozisyon adı ve departman zorunludur.');
  const deps = await query('SELECT id FROM hr_departments WHERE id = :id', { id: departmentId });
  if (!deps.length) throw new HrError(400, 'DEPARTMENT_MISSING', 'Departman bulunamadı.');
  const same = await query(
    'SELECT id FROM hr_positions WHERE department_id = :departmentId AND is_active = 1 AND TRIM(name) = :name LIMIT 1',
    { departmentId, name }
  );
  if (same.length) throw new HrError(409, 'POSITION_EXISTS', `Bu departmanda "${name}" adında bir pozisyon zaten var.`);
  const parentId = await validateParent(null, parseParentId(body.parentPositionId));
  const result = await query(
    `INSERT INTO hr_positions (department_id, parent_position_id, code, name)
     VALUES (:departmentId, :parentId, :code, :name)`,
    { departmentId, parentId, code: body.code || null, name }
  );
  return { id: result.insertId, departmentId, parentPositionId: parentId, name };
}

async function listWorkModel() {
  const systems = await query('SELECT id, name, is_active FROM hr_work_systems ORDER BY name');
  const shifts = await query('SELECT id, work_system_id, name, start_time, end_time, is_active FROM hr_shifts ORDER BY name');
  return { systems, shifts };
}

async function createWorkSystem(body) {
  const name = String(body.name || '').trim();
  if (!name) throw new HrError(400, 'NAME_REQUIRED', 'Çalışma sistemi adı zorunludur.');
  const result = await query('INSERT INTO hr_work_systems (name) VALUES (:name)', { name });
  return { id: result.insertId, name };
}

async function createShift(body) {
  const name = String(body.name || '').trim();
  if (!name) throw new HrError(400, 'NAME_REQUIRED', 'Vardiya adı zorunludur.');
  const result = await query(
    `INSERT INTO hr_shifts (work_system_id, name, start_time, end_time)
     VALUES (:workSystemId, :name, :startTime, :endTime)`,
    {
      workSystemId: body.workSystemId || null,
      name,
      startTime: body.startTime || null,
      endTime: body.endTime || null
    }
  );
  return { id: result.insertId, name };
}

async function getSettings() {
  const rows = await query('SELECT setting_value FROM hr_settings WHERE setting_key = :key', { key: FX_KEY });
  const money = await resolveMoneySettings();
  return {
    settings: { [FX_KEY]: rows.length ? rows[0].setting_value : '' },
    localCurrencyCode: money.localCurrencyCode || null,
    reportingCurrencyCode: money.reportingCurrencyCode || null
  };
}

/** Yalnız İK kuru. Çalışma kuralları dönemli tablolardadır (hrRuleService). */
async function saveSettings(body, actorId) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, FX_KEY)) {
    throw new HrError(400, 'SETTINGS_EMPTY', 'Kaydedilecek İK ayarı yok.');
  }
  const raw = String(body[FX_KEY] ?? '').trim();
  if (!raw) throw new HrError(400, 'FX_REQUIRED', 'Kur boş bırakılamaz. Mevcut kur değiştirilmedi.');
  const rate = roundSystemFx(raw.replace(',', '.'));
  if (rate == null) throw new HrError(400, 'FX_INVALID', 'Kur sıfırdan büyük bir sayı olmalıdır.');
  const before = await getSettings();
  const value = String(rate);
  if (before.settings[FX_KEY] !== value) {
    await query(
      `INSERT INTO hr_settings (setting_key, setting_value) VALUES (:key, :value)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      { key: FX_KEY, value }
    );
    await query(
      `INSERT INTO hr_settings_audit (entity_type, entity_id, action, before_json, after_json, actor_id)
       VALUES ('fx', NULL, 'update', :before, :after, :actorId)`,
      {
        before: JSON.stringify({ [FX_KEY]: before.settings[FX_KEY] || null }),
        after: JSON.stringify({ [FX_KEY]: value }),
        actorId: actorId || null
      }
    );
  }
  return getSettings();
}

module.exports = {
  listDepartments,
  createDepartment,
  createPosition,
  updatePositionParent,
  listWorkModel,
  createWorkSystem,
  createShift,
  getSettings,
  saveSettings
};
