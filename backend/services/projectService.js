'use strict';

const { query, withTransaction } = require('../config/db');
const { logActivity } = require('./activityLogService');
const { getDocumentPrefixes } = require('./documentPrefixesService');
const companies = require('./companyService');

const MIN_REASON_LEN = 10;
const MAX_CODE = 48;
const MAX_PREFIX = 16;
const MAX_SHORT = 16;
const MAX_NAME = 256;
const MAX_CUSTOMER = 256;
const MAX_DESC = 4000;
const MAX_ARCHIVE_REASON = 512;
const MAX_AUTO_NUMBER = 9999;
const CODE_CREATE_RETRIES = 3;
const VALID_STATUSES = ['draft', 'active', 'paused', 'completed', 'archived'];
const TOKEN_RE = /^[A-Z0-9]+$/;

class ProjectError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectCode: row.project_code,
    projectPrefix: row.project_prefix,
    projectAutoNumber: row.project_auto_number,
    projectMonth: row.project_month,
    projectYearShort: row.project_year_short,
    projectShortCode: row.project_short_code,
    projectName: row.project_name,
    customerName: row.customer_name,
    customerPartyId: row.customer_party_id ? Number(row.customer_party_id) : null,
    customerCode: row.customer_party_code || null,
    customerCurrentName: row.customer_current_name || null,
    status: row.status,
    startDate: row.start_date ? String(row.start_date).slice(0, 10) : null,
    endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
    responsibleUserId: row.responsible_user_id,
    responsibleUserName: row.responsible_user_name || null,
    description: row.description,
    isActive: Boolean(row.is_active),
    archivedAt: row.archived_at,
    archivedBy: row.archived_by,
    archivedByName: row.archived_by_name || null,
    archiveReason: row.archive_reason,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

const LIST_SELECT = `
  SELECT p.*,
         ru.full_name AS responsible_user_name,
         au.full_name AS archived_by_name,
         cp.party_code AS customer_party_code,
         cp.name AS customer_current_name
  FROM projects p
  LEFT JOIN users ru ON ru.id = p.responsible_user_id
  LEFT JOIN users au ON au.id = p.archived_by
  LEFT JOIN finance_parties cp ON cp.id = p.customer_party_id
`;

function normalizeName(raw) {
  return String(raw ?? '').trim();
}

function normalizeProjectToken(raw, { required = true, fieldLabel = 'Alan' } = {}) {
  let value = String(raw ?? '').trim().toUpperCase();
  value = value
    .replace(/İ/g, 'I')
    .replace(/Ş/g, 'S')
    .replace(/Ğ/g, 'G')
    .replace(/Ü/g, 'U')
    .replace(/Ö/g, 'O')
    .replace(/Ç/g, 'C')
    .replace(/[^A-Z0-9]/g, '');
  if (!value) {
    if (required) {
      throw new ProjectError('VALIDATION', `${fieldLabel} zorunludur.`, 400);
    }
    return '';
  }
  if (!TOKEN_RE.test(value)) {
    throw new ProjectError('VALIDATION', `${fieldLabel} yalnızca harf ve rakam içerebilir.`, 400);
  }
  return value;
}

function assertReason(reason) {
  const r = String(reason ?? '').trim();
  if (r.length < MIN_REASON_LEN) {
    throw new ProjectError('REASON_REQUIRED', 'Gerekçe en az 10 karakter olmalı', 400);
  }
  return r;
}

function parseOptionalDate(value, fieldName) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new ProjectError('VALIDATION', `Geçersiz tarih: ${fieldName}`, 400);
  }
  return s;
}

function assertStatus(status) {
  const s = String(status ?? '').trim().toLowerCase();
  if (!VALID_STATUSES.includes(s)) {
    throw new ProjectError('VALIDATION', 'Geçersiz proje durumu', 400);
  }
  return s;
}

function dateParts(date = new Date()) {
  return {
    projectMonth: String(date.getMonth() + 1).padStart(2, '0'),
    projectYearShort: String(date.getFullYear()).slice(-2)
  };
}

function formatAutoNumber(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_AUTO_NUMBER) {
    throw new ProjectError('CODE_GEN_FAILED', 'Proje kodu oluşturulamadı.', 409);
  }
  return String(n).padStart(4, '0');
}

function buildProjectCode(prefix, autoNumber, month, yearShort, shortCode) {
  const code = `${prefix}-${autoNumber}${month}${yearShort}-${shortCode}`;
  if (code.length > MAX_CODE) {
    throw new ProjectError('VALIDATION', 'Proje kodu çok uzun', 400);
  }
  return code;
}

async function getSystemProjectPrefix() {
  const { projectPrefix } = await getDocumentPrefixes();
  const prefix = normalizeProjectToken(projectPrefix, { fieldLabel: 'Proje ön eki' });
  if (prefix.length > MAX_PREFIX) {
    throw new ProjectError('VALIDATION', 'Sistem proje ön eki çok uzun', 400);
  }
  return prefix;
}

function assertNoManualPrefixInBody(body) {
  if (body?.projectPrefix !== undefined || body?.project_prefix !== undefined) {
    throw new ProjectError(
      'VALIDATION',
      'Proje ön eki manuel girilemez. Admin paneli → Belge Ön Ekleri ayarını kullanın.',
      400
    );
  }
}

async function previewProjectCode(projectShortCode, date = new Date()) {
  const prefix = await getSystemProjectPrefix();
  const shortCode = normalizeProjectToken(projectShortCode, {
    required: false,
    fieldLabel: 'Proje kısa kodu'
  }) || '?';
  const { projectMonth, projectYearShort } = dateParts(date);
  return {
    preview: `${prefix}-000?${projectMonth}${projectYearShort}-${shortCode}`,
    projectPrefix: prefix,
    projectShortCode: shortCode,
    projectMonth,
    projectYearShort
  };
}

async function nextAutoNumberForPrefix(conn, prefix) {
  const [rows] = await conn.query(
    `SELECT MAX(CAST(project_auto_number AS UNSIGNED)) AS maxNum
     FROM projects
     WHERE project_prefix = ?
     FOR UPDATE`,
    [prefix]
  );
  return (Number(rows[0]?.maxNum) || 0) + 1;
}

function isDuplicateError(err) {
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
}

async function assertResponsibleUser(userId) {
  if (userId == null || userId === '') return null;
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ProjectError('VALIDATION', 'Geçersiz sorumlu kullanıcı', 400);
  }
  const rows = await query(
    `SELECT id FROM users WHERE id = :id AND is_active = 1 LIMIT 1`,
    { id }
  );
  if (!rows.length) {
    throw new ProjectError('VALIDATION', 'Sorumlu kullanıcı bulunamadı', 400);
  }
  return id;
}

function buildStatusFilter(statusFilter) {
  const f = String(statusFilter || 'active').toLowerCase();
  if (f === 'all') return { sql: '', params: {} };
  if (f === 'archived') {
    return { sql: ` AND (p.status = 'archived' OR p.archived_at IS NOT NULL)`, params: {} };
  }
  if (f === 'inactive') {
    return {
      sql: ` AND p.is_active = 0 AND (p.status != 'archived' AND p.archived_at IS NULL)`,
      params: {}
    };
  }
  return {
    sql: ` AND p.is_active = 1 AND p.status != 'archived' AND p.archived_at IS NULL`,
    params: {}
  };
}

async function listProjects({ status = 'active', search = null } = {}) {
  const filter = buildStatusFilter(status);
  let sql = `${LIST_SELECT} WHERE 1=1${filter.sql}`;
  const params = { ...filter.params };
  if (search) {
    sql += ` AND (p.project_code LIKE :search OR p.project_name LIKE :search OR p.customer_name LIKE :search OR cp.name LIKE :search OR cp.party_code LIKE :search OR p.project_prefix LIKE :search OR p.project_short_code LIKE :search)`;
    params.search = `%${String(search).trim()}%`;
  }
  sql += ' ORDER BY p.updated_at DESC, p.id DESC';
  const rows = await query(sql, params);
  return rows.map(mapRow);
}

async function assertCustomerChangeAllowed(projectId) {
  const rows = await query(
    `SELECT
       (SELECT COUNT(*) FROM project_contracts WHERE project_id = :id) AS contracts,
       (SELECT COUNT(*) FROM project_receipts WHERE project_id = :id) AS receipts`,
    { id: projectId }
  );
  if (Number(rows[0].contracts) || Number(rows[0].receipts)) {
    throw new ProjectError(
      'CUSTOMER_CHANGE_BLOCKED',
      'Bu projede sözleşme veya tahsilat kaydı var. Müşteri bu ekrandan değiştirilemez. Eski kayıtlar başka firmaya taşınmaz. İleride ayrı bir müşteri değişikliği süreci gerekir.',
      409
    );
  }
}

async function getProjectById(projectId) {
  const rows = await query(`${LIST_SELECT} WHERE p.id = :projectId LIMIT 1`, { projectId });
  return mapRow(rows[0]);
}

async function listResponsibleUserOptions() {
  const rows = await query(
    `SELECT id, full_name FROM users WHERE is_active = 1 ORDER BY full_name LIMIT 500`
  );
  return rows.map((r) => ({ id: r.id, displayName: r.full_name }));
}

async function createProject(userId, body, ipAddress = null) {
  assertNoManualPrefixInBody(body);

  const projectPrefix = await getSystemProjectPrefix();

  const projectShortCode = normalizeProjectToken(
    body?.projectShortCode ?? body?.project_short_code,
    { fieldLabel: 'Proje kısa kodu' }
  );
  if (projectShortCode.length > MAX_SHORT) {
    throw new ProjectError('VALIDATION', 'Proje kısa kodu çok uzun', 400);
  }

  if (body?.projectCode != null || body?.project_code != null) {
    const manual = String(body?.projectCode ?? body?.project_code ?? '').trim();
    if (manual) {
      throw new ProjectError('VALIDATION', 'Proje kodu manuel girilemez.', 400);
    }
  }

  const projectName = normalizeName(body?.projectName ?? body?.project_name);
  if (!projectName) throw new ProjectError('VALIDATION', 'Proje adı zorunludur', 400);
  if (projectName.length > MAX_NAME) throw new ProjectError('VALIDATION', 'Proje adı çok uzun', 400);

  const customerPartyRaw = body?.customerPartyId ?? body?.customer_party_id;
  const customerPartyId = Number(customerPartyRaw);
  if (!Number.isInteger(customerPartyId) || customerPartyId < 1) {
    throw new ProjectError(
      'CUSTOMER_REQUIRED',
      'Yeni proje ortak müşteri kaydı ister. Serbest metinle bağlantısız müşteri açılmaz.',
      400
    );
  }
  let customer;
  try {
    customer = await companies.requireActiveRole(customerPartyId, 'customer');
  } catch (err) {
    if (err.code) throw new ProjectError(err.code, err.message, err.status || 409);
    throw err;
  }
  const customerName = customer.name.slice(0, MAX_CUSTOMER);

  const status = assertStatus(body?.status || 'draft');
  if (status === 'archived') {
    throw new ProjectError('VALIDATION', 'Yeni proje arşiv durumunda oluşturulamaz', 400);
  }

  const startDate = parseOptionalDate(body?.startDate ?? body?.start_date, 'startDate');
  const endDate = parseOptionalDate(body?.endDate ?? body?.end_date, 'endDate');
  const description = String(body?.description ?? '').trim() || null;
  if (description && description.length > MAX_DESC) {
    throw new ProjectError('VALIDATION', 'Açıklama çok uzun', 400);
  }

  const responsibleUserId = await assertResponsibleUser(
    body?.responsibleUserId ?? body?.responsible_user_id
  );

  const isActive = body?.isActive !== undefined ? Boolean(body.isActive) : true;
  const { projectMonth, projectYearShort } = dateParts();

  let lastError = null;
  for (let attempt = 0; attempt < CODE_CREATE_RETRIES; attempt += 1) {
    try {
      const insertId = await withTransaction(async (conn) => {
        const nextNum = await nextAutoNumberForPrefix(conn, projectPrefix);
        const projectAutoNumber = formatAutoNumber(nextNum);
        const projectCode = buildProjectCode(
          projectPrefix,
          projectAutoNumber,
          projectMonth,
          projectYearShort,
          projectShortCode
        );

        const [result] = await conn.query(
          `INSERT INTO projects (
            project_code, project_prefix, project_auto_number, project_month,
            project_year_short, project_short_code,
            project_name, customer_name, customer_party_id, status,
            start_date, end_date, responsible_user_id, description,
            is_active, created_by, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            projectCode,
            projectPrefix,
            projectAutoNumber,
            projectMonth,
            projectYearShort,
            projectShortCode,
            projectName,
            customerName,
            customerPartyId,
            status,
            startDate,
            endDate,
            responsibleUserId,
            description,
            isActive ? 1 : 0,
            userId,
            userId
          ]
        );
        return result.insertId;
      });

      await logActivity({
        userId,
        action: 'PROJECT_CREATED',
        entityType: 'project',
        entityId: insertId,
        moduleKey: 'projects',
        summary: `Proje oluşturuldu: ${projectName}`,
        metadata: {
          actorUserId: userId,
          projectId: insertId,
          projectPrefix,
          projectShortCode,
          projectName,
          status
        },
        ipAddress
      });

      const project = await getProjectById(insertId);
      const { notifyProjectCreated } = require('./notificationService');
      await notifyProjectCreated(userId, project);

      return project;
    } catch (err) {
      if (isDuplicateError(err)) {
        lastError = new ProjectError('DUPLICATE_CODE', 'Proje kodu zaten kullanılıyor.', 409);
        continue;
      }
      if (err instanceof ProjectError) throw err;
      throw err;
    }
  }

  if (lastError) throw lastError;
  throw new ProjectError('CODE_GEN_FAILED', 'Proje kodu oluşturulamadı.', 409);
}

async function updateProject(userId, projectId, body, ipAddress = null) {
  const reason = assertReason(body?.reason);

  const existing = await getProjectById(projectId);
  if (!existing) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  if (existing.status === 'archived' || existing.archivedAt) {
    throw new ProjectError('FORBIDDEN', 'Arşivlenmiş proje düzenlenemez', 403);
  }

  const immutableChecks = [
    ['projectCode', 'project_code', existing.projectCode],
    ['projectPrefix', 'project_prefix', existing.projectPrefix],
    ['projectAutoNumber', 'project_auto_number', existing.projectAutoNumber],
    ['projectMonth', 'project_month', existing.projectMonth],
    ['projectYearShort', 'project_year_short', existing.projectYearShort],
    ['projectShortCode', 'project_short_code', existing.projectShortCode]
  ];
  for (const [camel, snake, current] of immutableChecks) {
    const incoming = body?.[camel] ?? body?.[snake];
    if (incoming !== undefined && incoming !== null && String(incoming).trim() !== '') {
      if (String(incoming).trim().toUpperCase() !== String(current ?? '').trim().toUpperCase()) {
        throw new ProjectError('VALIDATION', 'Proje kodu oluşturulduktan sonra değiştirilemez.', 400);
      }
    }
  }

  const projectName = normalizeName(body?.projectName ?? body?.project_name ?? existing.projectName);
  if (!projectName) throw new ProjectError('VALIDATION', 'Proje adı zorunludur', 400);

  let customerPartyId = existing.customerPartyId;
  let customerName = existing.customerName;
  const incomingParty = body?.customerPartyId ?? body?.customer_party_id;
  if (incomingParty !== undefined && incomingParty !== null && String(incomingParty).trim() !== '') {
    const nextId = Number(incomingParty);
    if (!Number.isInteger(nextId) || nextId < 1) {
      throw new ProjectError('CUSTOMER_REQUIRED', 'Müşteri kaydı seçilmedi.', 400);
    }
    if (Number(existing.customerPartyId || 0) !== nextId) {
      await assertCustomerChangeAllowed(projectId);
      let customer;
      try {
        customer = await companies.requireActiveRole(nextId, 'customer');
      } catch (err) {
        if (err.code) throw new ProjectError(err.code, err.message, err.status || 409);
        throw err;
      }
      customerPartyId = customer.id;
      if (!customerName) customerName = customer.name.slice(0, MAX_CUSTOMER);
    }
  }

  const startDate =
    body?.startDate !== undefined || body?.start_date !== undefined
      ? parseOptionalDate(body?.startDate ?? body?.start_date, 'startDate')
      : existing.startDate;

  const endDate =
    body?.endDate !== undefined || body?.end_date !== undefined
      ? parseOptionalDate(body?.endDate ?? body?.end_date, 'endDate')
      : existing.endDate;

  const description =
    body?.description !== undefined
      ? String(body.description ?? '').trim() || null
      : existing.description;

  const responsibleUserId =
    body?.responsibleUserId !== undefined || body?.responsible_user_id !== undefined
      ? await assertResponsibleUser(body?.responsibleUserId ?? body?.responsible_user_id)
      : existing.responsibleUserId;

  const isActive =
    body?.isActive !== undefined ? Boolean(body.isActive) : existing.isActive;

  const before = {
    projectName: existing.projectName,
    customerName: existing.customerName,
    customerPartyId: existing.customerPartyId,
    startDate: existing.startDate,
    endDate: existing.endDate,
    responsibleUserId: existing.responsibleUserId,
    description: existing.description,
    isActive: existing.isActive
  };

  const after = {
    projectName,
    customerName,
    customerPartyId,
    startDate,
    endDate,
    responsibleUserId,
    description,
    isActive
  };

  await query(
    `UPDATE projects SET
      project_name = :projectName,
      customer_name = :customerName,
      customer_party_id = :customerPartyId,
      start_date = :startDate,
      end_date = :endDate,
      responsible_user_id = :responsibleUserId,
      description = :description,
      is_active = :isActive,
      updated_by = :userId
     WHERE id = :projectId`,
    {
      projectName,
      customerName,
      customerPartyId,
      startDate,
      endDate,
      responsibleUserId,
      description,
      isActive: isActive ? 1 : 0,
      userId,
      projectId
    }
  );

  await logActivity({
    userId,
    action: 'PROJECT_UPDATED',
    entityType: 'project',
    entityId: projectId,
    moduleKey: 'projects',
    summary: `Proje güncellendi: ${projectName}`,
    metadata: { actorUserId: userId, projectId, before, after, reason },
    ipAddress
  });

  return getProjectById(projectId);
}

async function changeProjectStatus(userId, projectId, body, ipAddress = null) {
  const reason = assertReason(body?.reason);
  const status = assertStatus(body?.status);
  if (status === 'archived') {
    throw new ProjectError('VALIDATION', 'Arşiv için kaldır işlemini kullanın', 400);
  }

  const existing = await getProjectById(projectId);
  if (!existing) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  if (existing.status === 'archived' || existing.archivedAt) {
    throw new ProjectError('FORBIDDEN', 'Arşivlenmiş projenin durumu değiştirilemez', 403);
  }

  const beforeStatus = existing.status;
  if (beforeStatus === status) {
    return existing;
  }

  const isActive = status === 'paused' && body?.isActive === false ? 0 : 1;

  await query(
    `UPDATE projects SET status = :status, is_active = :isActive, updated_by = :userId WHERE id = :projectId`,
    { status, isActive, userId, projectId }
  );

  await logActivity({
    userId,
    action: 'PROJECT_STATUS_CHANGED',
    entityType: 'project',
    entityId: projectId,
    moduleKey: 'projects',
    summary: `Proje durumu değişti: ${beforeStatus} → ${status}`,
    metadata: {
      actorUserId: userId,
      projectId,
      beforeStatus,
      afterStatus: status,
      reason
    },
    ipAddress
  });

  return getProjectById(projectId);
}

async function archiveProject(userId, projectId, body, ipAddress = null) {
  const reason = assertReason(body?.reason);

  const existing = await getProjectById(projectId);
  if (!existing) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  if (existing.status === 'archived' || existing.archivedAt) {
    throw new ProjectError('ALREADY_ARCHIVED', 'Proje zaten arşivlenmiş', 409);
  }
  const held = await query(
    `SELECT COALESCE(SUM(l.quantity_remaining), 0) AS quantity
     FROM stock_cost_layers l
     INNER JOIN stock_movements sm ON sm.id = l.source_movement_id
     WHERE sm.project_id = :projectId AND l.quantity_remaining > 0`,
    { projectId }
  );
  if (Number(held[0].quantity) > 0) {
    throw new ProjectError('PROJECT_HOLDS_STOCK', 'Projeye ait kalan stok var; arşivden önce stok fabrikaya veya başka projeye aktarılmalıdır', 409);
  }

  await query(
    `UPDATE projects SET
      status = 'archived',
      is_active = 0,
      archived_at = CURRENT_TIMESTAMP,
      archived_by = :userId,
      archive_reason = :reason,
      updated_by = :userId
     WHERE id = :projectId`,
    { userId, reason, projectId }
  );

  await logActivity({
    userId,
    action: 'PROJECT_ARCHIVED',
    entityType: 'project',
    entityId: projectId,
    moduleKey: 'projects',
    summary: `Proje arşivlendi: ${existing.projectName}`,
    metadata: {
      actorUserId: userId,
      projectId,
      projectCode: existing.projectCode,
      projectName: existing.projectName,
      reason
    },
    ipAddress
  });

  return getProjectById(projectId);
}

module.exports = {
  ProjectError,
  listProjects,
  getProjectById,
  getSystemProjectPrefix,
  previewProjectCode,
  buildProjectCode,
  formatAutoNumber,
  listResponsibleUserOptions,
  createProject,
  updateProject,
  changeProjectStatus,
  archiveProject,
  VALID_STATUSES
};
