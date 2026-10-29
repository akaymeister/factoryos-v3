'use strict';

const { query } = require('../config/db');

/**
 * Arşivlenmiş projeye yeni işlem (talep, stok çıkışı, gider, sözleşme, tahsilat, alacak, puantaj) girilmez.
 * Geçmiş kayıtlar okunur ve raporlarda kalır; iade ve iptal gibi geri alma işlemleri bu kontrolden geçmez.
 */
const ARCHIVED_MESSAGE = 'Arşivlenmiş projeye yeni işlem girilemez.';

async function archivedProjectIds(projectIds) {
  const ids = [...new Set((projectIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return [];
  const rows = await query(
    `SELECT id FROM projects WHERE id IN (:ids) AND (status = 'archived' OR archived_at IS NOT NULL)`,
    { ids }
  );
  return rows.map((row) => Number(row.id));
}

async function assertProjectsOpen(projectIds, makeError) {
  const archived = await archivedProjectIds(projectIds);
  if (archived.length) {
    const err = makeError(ARCHIVED_MESSAGE);
    err.projectIds = archived;
    throw err;
  }
}

module.exports = { ARCHIVED_MESSAGE, archivedProjectIds, assertProjectsOpen };
