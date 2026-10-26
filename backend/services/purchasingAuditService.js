'use strict';

const { query } = require('../config/db');

async function logPurchaseAudit({ entityType, entityId, action, actorUserId, reason = null, metadata = null }) {
  await query(
    `INSERT INTO purchase_audit_events (entity_type, entity_id, action, actor_user_id, reason, metadata_json)
     VALUES (:entityType, :entityId, :action, :actorUserId, :reason, :metadataJson)`,
    {
      entityType,
      entityId,
      action,
      actorUserId: actorUserId ?? null,
      reason,
      metadataJson: metadata ? JSON.stringify(metadata) : null
    }
  );
}

module.exports = { logPurchaseAudit };
