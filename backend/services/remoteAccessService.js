'use strict';

const { logActivity } = require('./activityLogService');
const { getSettingsMap, upsertSettings } = require('./systemSettingsStore');

const MIN_REASON_LEN = 10;
const MAX_NOTE = 512;

const SETTING_KEYS = {
  note: 'remote_access_note'
};

class RemoteAccessError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Yalnızca manuel not — asıl erişim runtime tunnel üzerinden yönetilir */
async function getRemoteAccessSettings() {
  const map = await getSettingsMap([SETTING_KEYS.note]);
  return {
    note: map[SETTING_KEYS.note] || ''
  };
}

async function updateRemoteAccessSettings(userId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new RemoteAccessError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const before = await getRemoteAccessSettings();
  const note = String(body.note ?? '').trim();

  if (note.length > MAX_NOTE) {
    throw new RemoteAccessError('VALIDATION', 'Not çok uzun', 400);
  }

  await upsertSettings(userId, [
    { key: SETTING_KEYS.note, value: note, description: 'Uzaktan erişim manuel notu' }
  ]);

  const after = { note };

  await logActivity({
    userId,
    action: 'SYSTEM_REMOTE_ACCESS_NOTE_UPDATED',
    entityType: 'system_settings',
    moduleKey: 'admin',
    summary: 'Uzaktan erişim notu güncellendi',
    metadata: { actorUserId: userId, before, after, reason },
    ipAddress
  });

  return after;
}

module.exports = {
  RemoteAccessError,
  getRemoteAccessSettings,
  updateRemoteAccessSettings,
  MIN_REASON_LEN
};
