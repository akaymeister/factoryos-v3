'use strict';

const { query } = require('../config/db');

function schemaPending(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR');
}

/**
 * Proje maliyetine giren kilitli dağıtımlar. Fabrika kimliğinin dağıtımı olan ayda eski canlı paylaştırma kullanılmaz
 * (aynı günlük harcama ve kur komisyonu iki kez yazılmaz). Tablo yoksa eski davranış aynen sürer.
 */
async function lockedDistributions(reportingCurrency) {
  try {
    const heads = await query(
      `SELECT d.id, d.factory_id, d.month_key, d.pool_reporting,
              d.factory_id = (SELECT MIN(f.id) FROM factories f) AS is_identity
       FROM factory_overhead_distributions d
       WHERE d.status = 'locked' AND d.reporting_currency_code = :reporting
       ORDER BY d.month_key, d.factory_id`,
      { reporting: reportingCurrency }
    );
    if (!heads.length) return [];
    const lines = await query(
      `SELECT l.distribution_id, l.project_id, l.amount_reporting
       FROM factory_overhead_distribution_lines l
       INNER JOIN factory_overhead_distributions d ON d.id = l.distribution_id
       WHERE d.status = 'locked' AND d.reporting_currency_code = :reporting
       ORDER BY l.distribution_id, l.project_id`,
      { reporting: reportingCurrency }
    );
    const byHead = new Map(heads.map((row) => [Number(row.id), {
      distributionId: Number(row.id),
      factoryId: Number(row.factory_id),
      month: row.month_key,
      poolReporting: String(row.pool_reporting),
      replacesLegacy: Number(row.is_identity) === 1,
      lines: []
    }]));
    for (const line of lines) {
      byHead.get(Number(line.distribution_id))?.lines.push({
        projectId: Number(line.project_id),
        amountReporting: String(line.amount_reporting)
      });
    }
    return [...byHead.values()];
  } catch (err) {
    if (schemaPending(err)) return [];
    throw err;
  }
}

async function distributionSources(distributionIds) {
  if (!distributionIds.length) return [];
  const params = Object.fromEntries(distributionIds.map((id, i) => [`d${i}`, id]));
  return query(
    `SELECT distribution_id, source_key, source_kind, source_document_no, DATE_FORMAT(occurred_on, '%Y-%m-%d') AS occurred_on,
            category, amount, currency_code, amount_reporting, description
     FROM factory_overhead_distribution_sources
     WHERE included = 1 AND distribution_id IN (${distributionIds.map((_, i) => `:d${i}`).join(',')})
     ORDER BY distribution_id, occurred_on, source_key`,
    params
  );
}

module.exports = { lockedDistributions, distributionSources };
