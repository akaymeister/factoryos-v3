'use strict';

const DRY_RUN_TTL_MS = 5 * 60 * 1000;

/** @type {Map<string, object>} */
const store = new Map();

function pruneExpired() {
  const now = Date.now();
  for (const [id, entry] of store.entries()) {
    if (entry.expiresAt <= now) store.delete(id);
  }
}

function saveDryRunResult(record) {
  pruneExpired();
  const expiresAt = Date.now() + DRY_RUN_TTL_MS;
  store.set(record.dryRunResultId, { ...record, expiresAt });
  return { ...record, expiresAt: new Date(expiresAt).toISOString() };
}

function getDryRunResult(dryRunResultId) {
  pruneExpired();
  const entry = store.get(String(dryRunResultId || ''));
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    store.delete(String(dryRunResultId));
    return null;
  }
  return entry;
}

function consumeDryRunResult(dryRunResultId) {
  const entry = getDryRunResult(dryRunResultId);
  if (!entry) return null;
  store.delete(String(dryRunResultId));
  return entry;
}

function validateDryRunForCommit({ dryRunResultId, targetType, targetId, permissionKeys, actorUserId }) {
  if (!dryRunResultId || String(dryRunResultId).trim() === '') {
    return { valid: false, code: 'DRY_RUN_RESULT_ID_REQUIRED', message: 'dryRunResultId zorunludur' };
  }

  const entry = getDryRunResult(dryRunResultId);
  if (!entry) {
    return { valid: false, code: 'DRY_RUN_EXPIRED', message: 'dryRunResultId geçersiz veya süresi dolmuş' };
  }

  if (entry.targetType !== targetType || Number(entry.targetId) !== Number(targetId)) {
    return { valid: false, code: 'DRY_RUN_TARGET_MISMATCH', message: 'dryRunResultId hedef ile eşleşmiyor' };
  }

  if (Number(entry.actorUserId) !== Number(actorUserId)) {
    return { valid: false, code: 'DRY_RUN_ACTOR_MISMATCH', message: 'dryRunResultId işlemi yapan kullanıcı ile eşleşmiyor' };
  }

  const storedKeys = [...entry.permissionKeys].sort().join('\0');
  const commitKeys = [...permissionKeys].sort().join('\0');
  if (storedKeys !== commitKeys) {
    return {
      valid: false,
      code: 'DRY_RUN_STALE',
      message: 'İzin seti dry-run sonrası değişti; yeniden önizleme gerekli'
    };
  }

  return { valid: true, entry };
}

module.exports = {
  saveDryRunResult,
  getDryRunResult,
  consumeDryRunResult,
  validateDryRunForCommit,
  DRY_RUN_TTL_MS
};
