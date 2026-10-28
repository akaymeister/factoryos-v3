'use strict';

const { query, withTransaction } = require('../config/db');
const { FactoryError, getFactoryIdentity } = require('./factoryService');
const { monthPool } = require('./factoryOverheadService');
const { legacyMonthAllocation } = require('./projectExpenseService');
const { micro, out } = require('./factoryOverheadRules');
const rules = require('./factoryOverheadDistributionRules');
const { assertFiscalOpen } = require('./fiscalPeriodGuard');

/**
 * Fabrika genel giderinin aylık kesin dağıtımı. Yalnız "ready" kaynaklar, ay içinde aktif projelere
 * ay sonuna kadar imzalanmış sözleşme bedeli oranında dağıtılır. Kilitli ay sessizce yeniden hesaplanmaz;
 * kaynak değişirse yalnız gerekçeli düzeltme ile yeni kayıt açılır, eski kayıt superseded olarak kalır.
 */

const STATUS_ACTIONS = ['PROJECT_CREATED', 'PROJECT_STATUS_CHANGED', 'PROJECT_ARCHIVED'];

function schemaPending(err) {
  return err && (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR');
}

function jsonText(value) {
  return value == null || value === 'null' ? null : String(value);
}

function group(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const id = Number(row[key]);
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(row);
  }
  return map;
}

async function projectData() {
  const [projects, lines, logs] = await Promise.all([
    query(
      `SELECT id, project_code, project_name, status,
              DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date,
              DATE_FORMAT(archived_at, '%Y-%m-%d %H:%i:%s') AS archived_at, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM projects ORDER BY id`
    ),
    query(
      `SELECT c.project_id, c.id AS contract_id, c.contract_no, DATE_FORMAT(c.signed_on, '%Y-%m-%d') AS signed_on,
              l.id AS line_id, l.amount, l.currency_code, l.fx_local_per_reporting, l.amount_reporting_locked
       FROM project_contracts c
       INNER JOIN project_contract_lines l ON l.contract_id = c.id
       ORDER BY c.project_id, c.id, l.id`
    ),
    query(
      `SELECT id, entity_id, action, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS at,
              JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.status')) AS status,
              JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.afterStatus')) AS after_status
       FROM activity_logs
       WHERE entity_type = 'project' AND action IN (${STATUS_ACTIONS.map((_, i) => `:a${i}`).join(',')})
       ORDER BY created_at, id`,
      Object.fromEntries(STATUS_ACTIONS.map((action, i) => [`a${i}`, action]))
    )
  ]);
  return { projects, linesByProject: group(lines, 'project_id'), logsByProject: group(logs, 'entity_id') };
}

async function lockedHead(factoryId, monthKey, conn = null) {
  const sql = `SELECT id, status, pool_reporting, contract_base_reporting, source_fingerprint, supersedes_id, correction_reason,
                      locked_by, DATE_FORMAT(locked_at, '%Y-%m-%d %H:%i:%s') AS locked_at
               FROM factory_overhead_distributions
               WHERE factory_id = :factoryId AND month_key = :monthKey AND status = 'locked'
               LIMIT 1`;
  const params = { factoryId, monthKey };
  try {
    const rows = conn ? (await conn.query(`${sql} FOR UPDATE`, params))[0] : await query(sql, params);
    return rows[0] || null;
  } catch (err) {
    if (schemaPending(err)) throw new FactoryError('DISTRIBUTION_SCHEMA_PENDING', 'Genel gider dağıtım tabloları hazır değil.', 503);
    throw err;
  }
}

async function distributionDetail(head) {
  const id = Number(head.id);
  const [lines, sources] = await Promise.all([
    query(
      `SELECT l.project_id, p.project_code, p.project_name, l.contract_base_reporting, l.ratio, l.amount_reporting, l.contracts
       FROM factory_overhead_distribution_lines l
       INNER JOIN projects p ON p.id = l.project_id
       WHERE l.distribution_id = :id ORDER BY l.project_id`,
      { id }
    ),
    query(
      `SELECT source_key, source_kind, source_document_no, DATE_FORMAT(occurred_on, '%Y-%m-%d') AS occurred_on, category, included,
              amount, currency_code, amount_reporting, fx_local_per_reporting, description
       FROM factory_overhead_distribution_sources WHERE distribution_id = :id ORDER BY occurred_on, source_key`,
      { id }
    )
  ]);
  return {
    id,
    status: head.status,
    poolReporting: String(head.pool_reporting),
    contractBaseReporting: String(head.contract_base_reporting),
    sourceFingerprint: head.source_fingerprint,
    supersedesId: head.supersedes_id == null ? null : Number(head.supersedes_id),
    correctionReason: head.correction_reason || null,
    lockedBy: head.locked_by == null ? null : Number(head.locked_by),
    lockedAt: head.locked_at,
    lines: lines.map((row) => ({
      projectId: Number(row.project_id),
      projectCode: row.project_code,
      projectName: row.project_name,
      contractBaseReporting: String(row.contract_base_reporting),
      ratio: String(row.ratio),
      amountReporting: String(row.amount_reporting),
      contracts: typeof row.contracts === 'string' ? JSON.parse(row.contracts) : row.contracts
    })),
    sources: sources.map((row) => ({
      sourceKey: row.source_key,
      sourceKind: row.source_kind,
      sourceDocumentNo: row.source_document_no,
      occurredOn: row.occurred_on,
      category: row.category,
      included: Number(row.included) === 1,
      amount: String(row.amount),
      currencyCode: row.currency_code,
      amountReporting: row.amount_reporting == null ? null : String(row.amount_reporting),
      fxLocalPerReporting: row.fx_local_per_reporting == null ? null : String(row.fx_local_per_reporting),
      description: row.description
    }))
  };
}

function blockersFor({ monthKey, today, pending, labor, poolMicro, fxMissingProjects, eligible }) {
  const blockers = [];
  if (today < rules.monthRange(monthKey).endDate) blockers.push({ code: 'MONTH_OPEN' });
  if (pending.length) {
    const byStatus = {};
    for (const entry of pending) byStatus[entry.status] = (byStatus[entry.status] || 0) + 1;
    blockers.push({ code: 'OVERHEAD_PENDING', count: pending.length, byStatus });
  }
  if (Number(labor?.incompleteDays || 0) > 0) blockers.push({ code: 'ATTENDANCE_INCOMPLETE', count: Number(labor.incompleteDays) });
  if (poolMicro <= 0n) blockers.push({ code: 'OVERHEAD_POOL_EMPTY' });
  if (fxMissingProjects.length) blockers.push({ code: 'CONTRACT_FX_MISSING', projects: fxMissingProjects });
  if (!eligible.length) blockers.push({ code: 'NO_ELIGIBLE_PROJECTS' });
  return blockers;
}

/** Önizleme ve kilit aynı hesabı kullanır. today yalnız testte verilir. */
async function buildPreview(factoryId, monthKey, options = {}) {
  return (await compute(factoryId, monthKey, options)).preview;
}

async function compute(factoryId, monthKey, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const pool = await monthPool(factoryId, monthKey);
  const reporting = pool.reportingCurrency;
  const included = pool.entries.filter((entry) => entry.status !== 'excluded');
  const ready = included.filter((entry) => entry.status === 'ready');
  const pending = included.filter((entry) => entry.status !== 'ready');
  const poolMicro = ready.reduce((sum, entry) => sum + micro(entry.amountReporting), 0n);

  const data = await projectData();
  const projects = data.projects.map((row) => {
    const project = {
      status: row.status,
      startDate: row.start_date,
      endDate: row.end_date,
      archivedAt: row.archived_at,
      createdAt: row.created_at
    };
    const logs = (data.logsByProject.get(Number(row.id)) || []).map((log) => ({
      id: Number(log.id),
      action: log.action,
      at: log.at,
      status: jsonText(log.status),
      afterStatus: jsonText(log.after_status)
    }));
    const activity = rules.activeInMonth(project, logs, monthKey);
    const base = rules.contractBase((data.linesByProject.get(Number(row.id)) || []).map((line) => ({
      contractId: Number(line.contract_id),
      contractNo: line.contract_no,
      signedOn: line.signed_on,
      lineId: Number(line.line_id),
      amount: String(line.amount),
      currencyCode: line.currency_code,
      fxLocalPerReporting: line.fx_local_per_reporting == null ? null : String(line.fx_local_per_reporting),
      amountReporting: String(line.amount_reporting_locked)
    })), monthKey, reporting);
    let reason = activity.reason;
    if (!reason && base.fxMissing.length) reason = 'CONTRACT_FX_MISSING';
    if (!reason && base.baseMicro <= 0n) reason = 'NO_CONTRACT';
    return {
      projectId: Number(row.id),
      projectCode: row.project_code,
      projectName: row.project_name,
      historyBasis: activity.basis,
      eligible: !reason,
      reason,
      baseMicro: base.baseMicro,
      contracts: base.contracts,
      fxMissing: base.fxMissing
    };
  });
  const eligible = projects.filter((project) => project.eligible);
  const split = new Map(rules.splitByWeights(poolMicro, eligible.map((project) => ({ key: project.projectId, weightMicro: project.baseMicro })))
    .map((row) => [row.key, row]));
  const contractBaseMicro = eligible.reduce((sum, project) => sum + project.baseMicro, 0n);
  const distributedMicro = [...split.values()].reduce((sum, row) => sum + row.amountMicro, 0n);
  const fxMissingProjects = projects
    .filter((project) => project.reason === 'CONTRACT_FX_MISSING')
    .map((project) => ({ projectId: project.projectId, projectCode: project.projectCode, lines: project.fxMissing }));
  const blockers = blockersFor({ monthKey, today, pending, labor: pool.labor, poolMicro, fxMissingProjects, eligible });

  const identity = await getFactoryIdentity();
  const replacesLegacy = Number(identity?.id) === pool.factory.id;
  const legacyMonth = replacesLegacy ? await legacyMonthAllocation(monthKey, reporting) : null;
  const fingerprint = rules.fingerprint(pool.entries);

  const head = await lockedHead(pool.factory.id, monthKey);
  const distribution = head ? await distributionDetail(head) : null;
  const sourceChanged = Boolean(distribution && distribution.sourceFingerprint !== fingerprint);
  let state = blockers.length ? 'blocked' : 'ready';
  if (distribution) state = sourceChanged ? 'locked_source_changed' : 'locked';

  const preview = {
    factory: pool.factory,
    monthKey,
    reportingCurrency: reporting,
    state,
    fingerprint,
    pool: {
      readyReporting: out(poolMicro),
      pendingReporting: pool.totals.pendingReporting,
      readyCount: ready.length,
      pendingCount: pending.length,
      excludedCount: pool.entries.length - included.length,
      byStatus: pool.totals.byStatus,
      labor: pool.labor
    },
    contractBaseReporting: out(contractBaseMicro),
    distributedReporting: out(distributedMicro),
    projects: projects.map(({ baseMicro, fxMissing, ...project }) => {
      const share = split.get(project.projectId);
      return {
        ...project,
        contractBaseReporting: out(baseMicro),
        ratio: share ? share.ratio : null,
        amountReporting: share ? out(share.amountMicro) : null
      };
    }),
    legacy: {
      replacedOnLock: replacesLegacy,
      totalReporting: legacyMonth ? String(legacyMonth.totalReporting) : '0',
      allocations: legacyMonth ? legacyMonth.allocations.map((item) => ({ projectId: item.projectId, amountReporting: String(item.amount) })) : []
    },
    blockers,
    canDistribute: !distribution && !blockers.length,
    canCorrect: Boolean(distribution && sourceChanged && !blockers.length),
    distribution,
    sourceDiff: distribution && sourceChanged ? rules.sourceDiff(distribution.sources, pool.entries) : null
  };
  return { preview, entries: pool.entries };
}

async function insertDistribution(conn, preview, { userId, supersedesId = null, reason = null }) {
  const [head] = await conn.query(
    `INSERT INTO factory_overhead_distributions
       (factory_id, month_key, status, reporting_currency_code, pool_reporting, contract_base_reporting, source_fingerprint,
        supersedes_id, correction_reason, locked_by)
     VALUES (:factoryId, :monthKey, 'locked', :reporting, :pool, :base, :fingerprint, :supersedesId, :reason, :userId)`,
    {
      factoryId: preview.factory.id,
      monthKey: preview.monthKey,
      reporting: preview.reportingCurrency,
      pool: preview.pool.readyReporting,
      base: preview.contractBaseReporting,
      fingerprint: preview.fingerprint,
      supersedesId,
      reason,
      userId: userId || null
    }
  );
  const id = head.insertId;
  for (const project of preview.projects.filter((item) => item.eligible)) {
    await conn.query(
      `INSERT INTO factory_overhead_distribution_lines (distribution_id, project_id, contract_base_reporting, ratio, amount_reporting, contracts)
       VALUES (:id, :projectId, :base, :ratio, :amount, :contracts)`,
      { id, projectId: project.projectId, base: project.contractBaseReporting, ratio: project.ratio, amount: project.amountReporting, contracts: JSON.stringify(project.contracts) }
    );
  }
  return id;
}

async function insertSources(conn, id, entries) {
  for (const entry of entries) {
    await conn.query(
      `INSERT INTO factory_overhead_distribution_sources
         (distribution_id, source_key, source_kind, source_document_no, occurred_on, category, included,
          amount, currency_code, amount_reporting, fx_local_per_reporting, description)
       VALUES (:id, :key, :kind, :docNo, :occurredOn, :category, :included, :amount, :currency, :reporting, :fx, :description)`,
      {
        id,
        key: entry.sourceKey,
        kind: entry.sourceKind,
        docNo: entry.sourceDocumentNo || null,
        occurredOn: entry.occurredOn,
        category: entry.category || null,
        included: entry.status === 'ready' ? 1 : 0,
        amount: entry.amount,
        currency: entry.currencyCode,
        reporting: entry.amountReporting,
        fx: entry.fxLocalPerReporting || null,
        description: entry.description ? String(entry.description).slice(0, 255) : null
      }
    );
  }
}

async function logInTransaction(conn, { userId, action, entityId, summary, metadata, ipAddress }) {
  await conn.query(
    `INSERT INTO activity_logs (user_id, action, entity_type, entity_id, module_key, summary, metadata, ip_address)
     VALUES (:userId, :action, 'factory_overhead_distribution', :entityId, 'factory', :summary, :metadata, :ipAddress)`,
    { userId: userId || null, action, entityId, summary, metadata: JSON.stringify(metadata), ipAddress }
  );
}

function assertFingerprint(preview, expected) {
  if (!expected || String(expected) !== preview.fingerprint) {
    throw Object.assign(new FactoryError('OVERHEAD_SOURCE_CHANGED', 'Önizlemeden sonra kaynak giderler değişti. Önizlemeyi yenileyin.', 409), { fingerprint: preview.fingerprint });
  }
}

function assertNoBlockers(preview) {
  if (preview.blockers.length) {
    throw Object.assign(new FactoryError('OVERHEAD_DISTRIBUTION_BLOCKED', 'Dağıtım için koşullar sağlanmadı.', 409), { blockers: preview.blockers });
  }
}

function duplicateMonth(err) {
  if (err && err.code === 'ER_DUP_ENTRY') {
    return new FactoryError('OVERHEAD_ALREADY_DISTRIBUTED', 'Bu ay için kesin dağıtım zaten kayıtlı.', 409);
  }
  return err;
}

function lineSummary(preview) {
  return preview.projects.filter((item) => item.eligible)
    .map((item) => ({ projectId: item.projectId, ratio: item.ratio, amountReporting: item.amountReporting }));
}

/** Kesin dağıtım. Aynı fabrika-ay için ikinci kayıt şema anahtarıyla da engellenir. */
async function distribute(userId, factoryId, monthKey, body = {}, ipAddress = null, options = {}) {
  try {
    return await withTransaction(async (conn) => {
      const { preview, entries } = await compute(factoryId, monthKey, options);
      await conn.query('SELECT id FROM factories WHERE id = :id FOR UPDATE', { id: preview.factory.id });
      if (await lockedHead(preview.factory.id, monthKey, conn)) {
        throw new FactoryError('OVERHEAD_ALREADY_DISTRIBUTED', 'Bu ay için kesin dağıtım zaten kayıtlı.', 409);
      }
      assertNoBlockers(preview);
      assertFingerprint(preview, body.expectedFingerprint);
      await assertFiscalOpen([`${monthKey}-01`], { conn, entity: 'overhead_distribution', entityRef: monthKey });
      const id = await insertDistribution(conn, preview, { userId });
      await insertSources(conn, id, entries);
      await logInTransaction(conn, {
        userId,
        action: 'FACTORY_OVERHEAD_DISTRIBUTED',
        entityId: id,
        summary: `Fabrika genel gider dağıtımı ${preview.factory.code} ${monthKey}: ${preview.pool.readyReporting} ${preview.reportingCurrency}`,
        metadata: { factoryId: preview.factory.id, monthKey, poolReporting: preview.pool.readyReporting, fingerprint: preview.fingerprint, lines: lineSummary(preview), legacyReplaced: preview.legacy.replacedOnLock ? preview.legacy.totalReporting : null },
        ipAddress
      });
      return { id, monthKey, poolReporting: preview.pool.readyReporting, distributedReporting: preview.distributedReporting };
    });
  } catch (err) {
    throw duplicateMonth(err);
  }
}

/** Kilitli ayın kaynakları değiştiyse gerekçeli düzeltme: eski kayıt superseded, yeni kayıt ona bağlı. */
async function correct(userId, factoryId, monthKey, body = {}, ipAddress = null, options = {}) {
  const reason = String(body.reason || '').trim();
  if (reason.length < 10) throw new FactoryError('VALIDATION', 'Düzeltme gerekçesi en az 10 karakter olmalıdır.', 400);
  try {
    return await withTransaction(async (conn) => {
      const { preview, entries } = await compute(factoryId, monthKey, options);
      await conn.query('SELECT id FROM factories WHERE id = :id FOR UPDATE', { id: preview.factory.id });
      const head = await lockedHead(preview.factory.id, monthKey, conn);
      if (!head) throw new FactoryError('OVERHEAD_NOT_DISTRIBUTED', 'Bu ay için kesin dağıtım yok.', 404);
      await assertFiscalOpen([`${monthKey}-01`], { conn, entity: 'overhead_distribution_correction', entityRef: monthKey });
      if (head.source_fingerprint === preview.fingerprint) {
        throw new FactoryError('OVERHEAD_SOURCE_UNCHANGED', 'Kaynak giderler değişmedi; düzeltme gerekmez.', 409);
      }
      assertNoBlockers(preview);
      assertFingerprint(preview, body.expectedFingerprint);
      await conn.query(
        `UPDATE factory_overhead_distributions SET status = 'superseded', superseded_by = :userId, superseded_at = CURRENT_TIMESTAMP
         WHERE id = :id AND status = 'locked'`,
        { id: head.id, userId: userId || null }
      );
      const id = await insertDistribution(conn, preview, { userId, supersedesId: Number(head.id), reason });
      await insertSources(conn, id, entries);
      await logInTransaction(conn, {
        userId,
        action: 'FACTORY_OVERHEAD_CORRECTED',
        entityId: id,
        summary: `Fabrika genel gider dağıtımı düzeltildi ${preview.factory.code} ${monthKey}: ${head.pool_reporting} → ${preview.pool.readyReporting}`,
        metadata: { factoryId: preview.factory.id, monthKey, supersedesId: Number(head.id), reason, beforePoolReporting: String(head.pool_reporting), afterPoolReporting: preview.pool.readyReporting, sourceDiff: preview.sourceDiff, lines: lineSummary(preview) },
        ipAddress
      });
      return { id, supersedesId: Number(head.id), monthKey, poolReporting: preview.pool.readyReporting };
    });
  } catch (err) {
    throw duplicateMonth(err);
  }
}

/** Dağıtım geçmişi: kilitli ve superseded kayıtlar, kullanıcı ve düzeltme zinciriyle. */
async function history(factoryId, monthKey = null) {
  const identity = await getFactoryIdentity();
  const id = factoryId == null || factoryId === '' ? Number(identity?.id) : Number(factoryId);
  if (monthKey != null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(monthKey))) {
    throw new FactoryError('MONTH_INVALID', 'Dönem yıl ve ay olarak seçilmelidir.', 400);
  }
  try {
    const rows = await query(
      `SELECT d.id, d.month_key, d.status, d.reporting_currency_code, d.pool_reporting, d.contract_base_reporting,
              d.supersedes_id, d.correction_reason, d.locked_by, lu.full_name AS locked_by_name,
              DATE_FORMAT(d.locked_at, '%Y-%m-%d %H:%i:%s') AS locked_at, d.superseded_by, su.full_name AS superseded_by_name,
              DATE_FORMAT(d.superseded_at, '%Y-%m-%d %H:%i:%s') AS superseded_at,
              (SELECT COUNT(*) FROM factory_overhead_distribution_lines l WHERE l.distribution_id = d.id) AS project_count,
              (SELECT COUNT(*) FROM factory_overhead_distribution_sources s WHERE s.distribution_id = d.id AND s.included = 1) AS source_count
       FROM factory_overhead_distributions d
       LEFT JOIN users lu ON lu.id = d.locked_by
       LEFT JOIN users su ON su.id = d.superseded_by
       WHERE d.factory_id = :id AND (:monthKey IS NULL OR d.month_key = :monthKey)
       ORDER BY d.month_key DESC, d.id DESC`,
      { id, monthKey }
    );
    return rows.map((row) => ({
      id: Number(row.id),
      monthKey: row.month_key,
      status: row.status,
      reportingCurrency: row.reporting_currency_code,
      poolReporting: String(row.pool_reporting),
      contractBaseReporting: String(row.contract_base_reporting),
      supersedesId: row.supersedes_id == null ? null : Number(row.supersedes_id),
      correctionReason: row.correction_reason || null,
      lockedBy: row.locked_by == null ? null : { id: Number(row.locked_by), name: row.locked_by_name },
      lockedAt: row.locked_at,
      supersededBy: row.superseded_by == null ? null : { id: Number(row.superseded_by), name: row.superseded_by_name },
      supersededAt: row.superseded_at,
      projectCount: Number(row.project_count),
      sourceCount: Number(row.source_count)
    }));
  } catch (err) {
    if (schemaPending(err)) throw new FactoryError('DISTRIBUTION_SCHEMA_PENDING', 'Genel gider dağıtım tabloları hazır değil.', 503);
    throw err;
  }
}

module.exports = { buildPreview, distribute, correct, history };
