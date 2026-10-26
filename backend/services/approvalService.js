'use strict';

const { query, getPool } = require('../config/db');
const { createNotification } = require('./notificationService');
const { listUserPermissionKeys } = require('./permissionResolver');

const APPROVER_TYPES = new Set(['permission', 'user', 'position', 'manager']);

class ApprovalError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function parseJson(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
}

async function activeUsers() {
  return query(
    `SELECT u.id, u.full_name, u.username, r.slug AS role_slug
     FROM users u INNER JOIN roles r ON r.id = u.role_id
     WHERE u.is_active = 1 AND u.archived_at IS NULL
     ORDER BY u.full_name`
  );
}

async function userCan(userId, permKey) {
  const { keys, isSuperAdmin } = await listUserPermissionKeys(userId);
  return isSuperAdmin || keys.includes(permKey);
}

async function superAdminIds() {
  const rows = await activeUsers();
  return rows.filter((u) => u.role_slug === 'super_admin').map((u) => Number(u.id));
}

function mapFlow(row, steps) {
  let managerLevel = 0;
  return {
    id: Number(row.id),
    flowKey: row.flow_key,
    nameI18nKey: row.name_i18n_key,
    moduleKey: row.module_key,
    approvePermKey: row.approve_perm_key,
    linkPath: row.link_path,
    allowSelfApprove: Boolean(row.allow_self_approve),
    isActive: Boolean(row.is_active),
    steps: steps.map((s) => ({
      stepOrder: Number(s.step_order),
      approverType: s.approver_type,
      userId: s.user_id != null ? Number(s.user_id) : null,
      userName: s.user_name || null,
      positionId: s.hr_position_id != null ? Number(s.hr_position_id) : null,
      positionName: s.position_name || null,
      managerLevel: s.approver_type === 'manager' ? (managerLevel += 1) : null
    }))
  };
}

async function flowSteps(flowId) {
  return query(
    `SELECT s.*, u.full_name AS user_name,
            CONCAT_WS(' / ', d.name, p.name) AS position_name
     FROM approval_flow_steps s
     LEFT JOIN users u ON u.id = s.user_id
     LEFT JOIN hr_positions p ON p.id = s.hr_position_id
     LEFT JOIN hr_departments d ON d.id = p.department_id
     WHERE s.flow_id = :flowId
     ORDER BY s.step_order`,
    { flowId }
  );
}

async function getFlow(flowKey) {
  const rows = await query('SELECT * FROM approval_flows WHERE flow_key = :flowKey LIMIT 1', { flowKey });
  if (!rows.length) throw new ApprovalError(404, 'FLOW_NOT_FOUND', 'Onay akışı tanımlı değil.');
  return mapFlow(rows[0], await flowSteps(rows[0].id));
}

async function getFlowById(flowId) {
  const rows = await query('SELECT * FROM approval_flows WHERE id = :flowId LIMIT 1', { flowId });
  if (!rows.length) throw new ApprovalError(404, 'FLOW_NOT_FOUND', 'Onay akışı tanımlı değil.');
  return mapFlow(rows[0], await flowSteps(rows[0].id));
}

async function positionUserIds(positionId) {
  const rows = await query(
    `SELECT u.id FROM hr_employees e
     INNER JOIN users u ON u.id = e.user_id
     WHERE e.position_id = :positionId AND e.employment_status = 'active'
       AND u.is_active = 1 AND u.archived_at IS NULL`,
    { positionId }
  );
  return rows.map((r) => Number(r.id));
}

async function filterApprovers(flow, candidates, submittedBy) {
  const approvers = [];
  for (const id of candidates) {
    if (!flow.allowSelfApprove && Number(id) === Number(submittedBy)) continue;
    if (await userCan(id, flow.approvePermKey)) approvers.push(Number(id));
  }
  return [...new Set(approvers)];
}

/**
 * Üst pozisyon adımı: talep sahibinin İK pozisyonundan yukarı çıkılır.
 * Akıştaki N. üst pozisyon adımı, onaylayıcısı olan N. üst pozisyona gider; boş pozisyonlar atlanır.
 */
async function resolveManagerApprovers(flow, step, submittedBy) {
  if (!submittedBy) return [];
  const level = flow.steps.filter((s) => s.approverType === 'manager' && s.stepOrder <= step.stepOrder).length;
  const own = await query(
    `SELECT position_id FROM hr_employees
     WHERE user_id = :userId AND employment_status = 'active' AND position_id IS NOT NULL LIMIT 1`,
    { userId: submittedBy }
  );
  if (!own.length) return [];
  const rows = await query('SELECT id, parent_position_id FROM hr_positions');
  const parentOf = new Map(rows.map((r) => [Number(r.id), r.parent_position_id != null ? Number(r.parent_position_id) : null]));
  let cursor = parentOf.get(Number(own[0].position_id)) ?? null;
  let found = 0;
  const seen = new Set();
  while (cursor != null && !seen.has(cursor)) {
    seen.add(cursor);
    const approvers = await filterApprovers(flow, await positionUserIds(cursor), submittedBy);
    if (approvers.length) {
      found += 1;
      if (found === level) return approvers;
    }
    cursor = parentOf.get(cursor) ?? null;
  }
  return [];
}

/** Adımın aday onaylayıcıları: adım türüne göre bulunur, onay yetkisi olmayanlar elenir. */
async function resolveStepApprovers(flow, step, submittedBy) {
  if (step.approverType === 'manager') return resolveManagerApprovers(flow, step, submittedBy);
  let candidates = [];
  if (step.approverType === 'permission') {
    const users = await activeUsers();
    for (const u of users) {
      if (u.role_slug === 'super_admin') continue;
      if (await userCan(u.id, flow.approvePermKey)) candidates.push(Number(u.id));
    }
  } else if (step.approverType === 'user' && step.userId) {
    candidates = [step.userId];
  } else if (step.approverType === 'position' && step.positionId) {
    candidates = await positionUserIds(step.positionId);
  }
  return filterApprovers(flow, candidates, submittedBy);
}

function requestLink(flow) {
  return `/${String(flow.linkPath || '').replace(/^\//, '')}`;
}

async function notifyUsers(userIds, payload) {
  for (const targetUserId of [...new Set(userIds)]) {
    try {
      await createNotification({ ...payload, targetUserId });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[approvals] bildirim yazılamadı', err.message);
    }
  }
}

async function openStepTasks(conn, flow, requestId, stepOrder, submittedBy, titleVars) {
  const step = flow.steps.find((s) => s.stepOrder === stepOrder);
  const approvers = await resolveStepApprovers(flow, step, submittedBy);
  const supers = (await superAdminIds()).filter((id) => flow.allowSelfApprove || id !== Number(submittedBy));
  if (!approvers.length && !supers.length) {
    throw new ApprovalError(
      409,
      'NO_APPROVER',
      `Onay akışının ${stepOrder}. adımında onay verebilecek kullanıcı yok. Admin › Onay akışları ekranından onaylayıcı atayın.`
    );
  }
  const all = [...approvers.map((id) => [id, 0]), ...supers.filter((id) => !approvers.includes(id)).map((id) => [id, 1])];
  for (const [userId, isOverride] of all) {
    await conn.query(
      `INSERT INTO approval_tasks (request_id, step_order, user_id, is_override) VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE status = 'pending', is_override = VALUES(is_override), action = NULL, acted_at = NULL`,
      [requestId, stepOrder, userId, isOverride]
    );
  }
  return {
    notify: all.map(([id]) => id),
    payload: {
      titleI18nKey: 'notifications.approval.requested.title',
      messageI18nKey: `notifications.approval.requested.${flow.flowKey}`,
      messageVars: { ...titleVars, step: stepOrder, steps: flow.steps.length, link: requestLink(flow) },
      notificationType: 'approval_requested',
      moduleKey: flow.moduleKey,
      entityType: 'approval_request',
      entityId: requestId,
      severity: 'warning',
      createdBy: submittedBy
    }
  };
}

async function deliverNotices(notices) {
  for (const notice of notices || []) {
    if (!notice || !notice.notify || !notice.notify.length) continue;
    try {
      await notifyUsers(notice.notify, notice.payload);
    } catch (err) {
      console.error('[approvals] bildirim yazılamadı', err.message);
    }
  }
}

/**
 * external.conn verilirse commit ve bildirim çağırana aittir.
 * Bildirim, transaction commit olduktan sonra gönderilir. Bildirim hatası kaydı geri almaz.
 */
async function runApproval(external, work) {
  const notices = [];
  if (external && external.conn) {
    const result = await work(external.conn, notices);
    if (Array.isArray(external.notices)) external.notices.push(...notices);
    return result;
  }
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn, notices);
    await conn.commit();
    await deliverNotices(notices);
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch { /* rollback */ }
    throw err;
  } finally {
    conn.release();
  }
}

async function readRequest(conn, requestId) {
  const [rows] = await conn.query(
    `SELECT r.*, u.full_name AS submitted_by_name
     FROM approval_requests r
     LEFT JOIN users u ON u.id = r.submitted_by
     WHERE r.id = ?`,
    [requestId]
  );
  if (!rows.length) return null;
  return mapRequest(rows[0], await getFlowById(rows[0].flow_id));
}

async function lockApproval(conn, requestId) {
  const [rows] = await conn.query(
    `SELECT r.*, u.full_name AS submitted_by_name
     FROM approval_requests r
     LEFT JOIN users u ON u.id = r.submitted_by
     WHERE r.id = ?
     FOR UPDATE`,
    [requestId]
  );
  if (!rows.length) throw new ApprovalError(404, 'REQUEST_NOT_FOUND', 'Onay kaydı bulunamadı.');
  return mapRequest(rows[0], await getFlowById(rows[0].flow_id));
}

async function assertActorOn(conn, request, userId) {
  if (!request || request.status !== 'pending') {
    throw new ApprovalError(403, 'NOT_APPROVER', 'Bu talebin şu anki adımında onay görevi size atanmamış.');
  }
  const [rows] = await conn.query(
    `SELECT id FROM approval_tasks
     WHERE request_id = ? AND step_order = ? AND user_id = ? AND status = 'pending'
     LIMIT 1 FOR UPDATE`,
    [request.id, request.currentStep, userId]
  );
  if (!rows.length) {
    throw new ApprovalError(403, 'NOT_APPROVER', 'Bu talebin şu anki adımında onay görevi size atanmamış.');
  }
  return { canAct: true, isFinal: request.currentStep >= request.stepCount };
}

function sameStep(expected, current) {
  return expected == null || Number(expected) === Number(current);
}

/** Kaydı onaya gönderir: onay talebi açar, 1. adım görevlerini yazar ve bildirim gönderir. */
async function startRequest({ flowKey, entityType, entityId, submittedBy, titleVars = {} }, external = null) {
  const flow = await getFlow(flowKey);
  if (!flow.isActive) throw new ApprovalError(409, 'FLOW_INACTIVE', 'Onay akışı pasif.');
  if (!flow.steps.length) {
    throw new ApprovalError(409, 'FLOW_NO_STEPS', 'Onay akışında adım yok. Admin › Onay akışları ekranından adım ekleyin.');
  }
  return runApproval(external, async (conn, notices) => {
    await conn.query(
      `SELECT id FROM approval_requests
       WHERE entity_type = ? AND entity_id = ? AND status = 'pending'
       FOR UPDATE`,
      [entityType, entityId]
    );
    await conn.query(
      `UPDATE approval_requests SET status = 'cancelled', closed_at = NOW()
       WHERE entity_type = ? AND entity_id = ? AND status = 'pending'`,
      [entityType, entityId]
    );
    const [res] = await conn.query(
      `INSERT INTO approval_requests (flow_id, entity_type, entity_id, title_vars, submitted_by, current_step, step_count)
       VALUES (?,?,?,?,?,1,?)`,
      [flow.id, entityType, entityId, JSON.stringify(titleVars), submittedBy, flow.steps.length]
    );
    const notice = await openStepTasks(conn, flow, res.insertId, 1, submittedBy, titleVars);
    notices.push(notice);
    return readRequest(conn, res.insertId);
  });
}

function mapRequest(row, flow) {
  return {
    id: Number(row.id),
    flowKey: flow.flowKey,
    entityType: row.entity_type,
    entityId: Number(row.entity_id),
    titleVars: parseJson(row.title_vars) || {},
    submittedBy: row.submitted_by != null ? Number(row.submitted_by) : null,
    submittedByName: row.submitted_by_name || null,
    status: row.status,
    currentStep: Number(row.current_step),
    stepCount: Number(row.step_count),
    createdAt: row.created_at,
    step: flow.steps.find((s) => s.stepOrder === Number(row.current_step)) || null,
    linkPath: requestLink(flow)
  };
}

async function getRequest(requestId) {
  const rows = await query(
    `SELECT r.*, u.full_name AS submitted_by_name FROM approval_requests r
     LEFT JOIN users u ON u.id = r.submitted_by WHERE r.id = :requestId`,
    { requestId }
  );
  if (!rows.length) return null;
  const request = mapRequest(rows[0], await getFlowById(rows[0].flow_id));
  const assignees = request.status === 'pending'
    ? await query(
      `SELECT u.full_name FROM approval_tasks t INNER JOIN users u ON u.id = t.user_id
       WHERE t.request_id = :requestId AND t.step_order = :step AND t.status = 'pending' AND t.is_override = 0
       ORDER BY u.full_name`,
      { requestId, step: request.currentStep }
    )
    : [];
  request.assignees = assignees.map((a) => a.full_name);
  return request;
}

async function findPendingRequest(entityType, entityId) {
  const rows = await query(
    `SELECT id FROM approval_requests WHERE entity_type = :entityType AND entity_id = :entityId AND status = 'pending'
     ORDER BY id DESC LIMIT 1`,
    { entityType, entityId }
  );
  return rows.length ? getRequest(rows[0].id) : null;
}

/** Kullanıcı bu talebin şu anki adımında karar verebilir mi? */
async function actorState(request, userId) {
  if (!request || request.status !== 'pending') return { canAct: false, isFinal: false };
  const rows = await query(
    `SELECT id FROM approval_tasks WHERE request_id = :requestId AND step_order = :step
       AND user_id = :userId AND status = 'pending' LIMIT 1`,
    { requestId: request.id, step: request.currentStep, userId }
  );
  return { canAct: rows.length > 0, isFinal: request.currentStep >= request.stepCount };
}

async function assertActor(request, userId) {
  const state = await actorState(request, userId);
  if (!state.canAct) {
    throw new ApprovalError(403, 'NOT_APPROVER', 'Bu talebin şu anki adımında onay görevi size atanmamış.');
  }
  return state;
}

async function closeStepTasks(conn, requestId, stepOrder, actorId, action) {
  await conn.query(
    `UPDATE approval_tasks SET status = IF(user_id = ?, 'done', 'closed'), action = IF(user_id = ?, ?, NULL), acted_at = NOW()
     WHERE request_id = ? AND step_order = ? AND status = 'pending'`,
    [actorId, actorId, action, requestId, stepOrder]
  );
}

/** Ara adım onayı: talebi bir sonraki adıma iletir. Aynı adım ikinci kez ilerlemez. */
async function forwardRequest(requestId, actorId, external = null) {
  return runApproval(external, async (conn, notices) => {
    const request = await lockApproval(conn, requestId);
    if (request.status !== 'pending') return { request, replay: true };
    if (!sameStep(external && external.expectedStep, request.currentStep)) return { request, replay: true };
    const state = await assertActorOn(conn, request, actorId);
    if (state.isFinal) throw new ApprovalError(409, 'FINAL_STEP', 'Son adımda talep iletilmez; satır kararları verilir.');
    const flow = await getFlow(request.flowKey);
    const next = request.currentStep + 1;
    const [moved] = await conn.query(
      'UPDATE approval_requests SET current_step = ? WHERE id = ? AND status = \'pending\' AND current_step = ?',
      [next, requestId, request.currentStep]
    );
    if (!moved.affectedRows) throw new ApprovalError(409, 'STEP_MOVED', 'Onay adımı bu arada değişti.');
    await closeStepTasks(conn, requestId, request.currentStep, actorId, 'forward');
    notices.push(await openStepTasks(conn, flow, requestId, next, request.submittedBy, request.titleVars));
    return { request: await readRequest(conn, requestId), replay: false };
  });
}

async function finish(requestId, actorId, status, action, note, messageKey, vars, external = null) {
  return runApproval(external, async (conn, notices) => {
    const request = await lockApproval(conn, requestId);
    if (request.status !== 'pending') return { request, replay: true };
    if (!sameStep(external && external.expectedStep, request.currentStep)) return { request, replay: true };
    await assertActorOn(conn, request, actorId);
    const flow = await getFlow(request.flowKey);
    const [closed] = await conn.query(
      'UPDATE approval_requests SET status = ?, result_note = ?, closed_at = NOW() WHERE id = ? AND status = \'pending\' AND current_step = ?',
      [status, note || null, requestId, request.currentStep]
    );
    if (!closed.affectedRows) throw new ApprovalError(409, 'STEP_MOVED', 'Onay adımı bu arada değişti.');
    await closeStepTasks(conn, requestId, request.currentStep, actorId, action);
    if (request.submittedBy) {
      notices.push({
        notify: [request.submittedBy],
        payload: {
          titleI18nKey: `notifications.approval.${status}.title`,
          messageI18nKey: messageKey,
          messageVars: { ...request.titleVars, ...vars, note: note || '', link: requestLink(flow) },
          notificationType: `approval_${status}`,
          moduleKey: flow.moduleKey,
          entityType: 'approval_request',
          entityId: requestId,
          severity: status === 'completed' ? 'success' : 'error',
          createdBy: actorId
        }
      });
    }
    return { request: await readRequest(conn, requestId), replay: false };
  });
}

/** Herhangi bir adımda talep geri gönderilir; talep sahibine bildirim gider. */
async function returnRequest(requestId, actorId, note, external = null) {
  if (!String(note || '').trim()) throw new ApprovalError(400, 'NOTE_REQUIRED', 'Geri gönderme gerekçesi yazılmalıdır.');
  return runApproval(external, async (conn, notices) => {
    const request = await lockApproval(conn, requestId);
    if (request.status !== 'pending') return { request, replay: true };
    if (!sameStep(external && external.expectedStep, request.currentStep)) return { request, replay: true };
    await assertActorOn(conn, request, actorId);
    const nested = { conn, notices };
    return finish(requestId, actorId, 'returned', 'return', String(note).trim().slice(0, 1000),
      `notifications.approval.returned.${request.flowKey}`, {}, nested);
  });
}

/** Son adımdaki karar sonrası: tüm satırlar karara bağlandıysa talep tamamlanır. */
async function recordFinalDecision(requestId, actorId, { completed, vars }, external = null) {
  return runApproval(external, async (conn, notices) => {
    const request = await lockApproval(conn, requestId);
    if (!completed) {
      if (request.status !== 'pending') return { request, replay: true };
      await conn.query(
        `UPDATE approval_tasks SET action = 'partial', acted_at = NOW()
         WHERE request_id = ? AND step_order = ? AND user_id = ? AND status = 'pending'`,
        [requestId, request.currentStep, actorId]
      );
      return { request, replay: false };
    }
    if (request.status !== 'pending') return { request, replay: true };
    if (!sameStep(external && external.expectedStep, request.currentStep)) return { request, replay: true };
    if (request.currentStep < request.stepCount) {
      throw new ApprovalError(409, 'NOT_FINAL', 'Son adım tamamlanmadan nihai karar yazılmaz.');
    }
    const nested = { conn, notices };
    return finish(requestId, actorId, 'completed', 'decide', null,
      `notifications.approval.completed.${request.flowKey}`, vars || {}, nested);
  });
}

async function cancelRequest(requestId, external = null) {
  return runApproval(external, async (conn) => {
    await lockApproval(conn, requestId);
    const [closed] = await conn.query(
      `UPDATE approval_requests SET status = 'cancelled', closed_at = NOW() WHERE id = ? AND status = 'pending'`,
      [requestId]
    );
    if (!closed.affectedRows) {
      return { request: await readRequest(conn, requestId), replay: true };
    }
    await conn.query(
      `UPDATE approval_tasks SET status = 'closed' WHERE request_id = ? AND status = 'pending'`,
      [requestId]
    );
    return { request: await readRequest(conn, requestId), replay: false };
  });
}

/** Ana sayfa: kullanıcının bekleyen onay görevleri. Hiçbir akışta onaylayıcı değilse null döner. */
async function inbox(userId) {
  const flows = await query('SELECT * FROM approval_flows WHERE is_active = 1');
  const { keys, isSuperAdmin } = await listUserPermissionKeys(userId);
  const isApprover = isSuperAdmin || flows.some((f) => keys.includes(f.approve_perm_key));
  if (!isApprover) return null;
  const rows = await query(
    `SELECT r.*, f.flow_key, f.name_i18n_key, f.link_path, u.full_name AS submitted_by_name, t.is_override
     FROM approval_tasks t
     INNER JOIN approval_requests r ON r.id = t.request_id AND r.current_step = t.step_order
     INNER JOIN approval_flows f ON f.id = r.flow_id
     LEFT JOIN users u ON u.id = r.submitted_by
     WHERE t.user_id = :userId AND t.status = 'pending' AND r.status = 'pending'
     ORDER BY r.created_at`,
    { userId }
  );
  return rows.map((row) => ({
    requestId: Number(row.id),
    flowKey: row.flow_key,
    flowNameI18nKey: row.name_i18n_key,
    titleVars: parseJson(row.title_vars) || {},
    submittedByName: row.submitted_by_name || null,
    currentStep: Number(row.current_step),
    stepCount: Number(row.step_count),
    createdAt: row.created_at,
    isOverride: Boolean(row.is_override),
    linkPath: `/${String(row.link_path || '').replace(/^\//, '')}`
  }));
}

/* ---- Admin: akış ayarları ---- */

async function listFlows() {
  const rows = await query('SELECT * FROM approval_flows ORDER BY module_key, flow_key');
  const flows = [];
  for (const row of rows) flows.push(mapFlow(row, await flowSteps(row.id)));
  return flows;
}

async function flowOptions() {
  const users = await activeUsers();
  const positions = await query(
    `SELECT p.id, p.name, d.name AS department_name,
            (SELECT COUNT(*) FROM hr_employees e WHERE e.position_id = p.id AND e.employment_status = 'active' AND e.user_id IS NOT NULL) AS linked_count
     FROM hr_positions p LEFT JOIN hr_departments d ON d.id = p.department_id
     WHERE p.is_active = 1 ORDER BY d.name, p.name`
  );
  return {
    users: users.map((u) => ({ id: Number(u.id), name: u.full_name, username: u.username })),
    positions: positions.map((p) => ({
      id: Number(p.id),
      name: [p.department_name, p.name].filter(Boolean).join(' / '),
      linkedCount: Number(p.linked_count)
    }))
  };
}

/** Her adım için şu an kime gideceğini gösterir (Admin önizleme). */
async function previewFlow(flow) {
  const result = [];
  for (const step of flow.steps) {
    if (step.approverType === 'manager') {
      result.push({ stepOrder: step.stepOrder, dynamic: true, approvers: [] });
      continue;
    }
    const ids = await resolveStepApprovers({ ...flow, allowSelfApprove: true }, step, null);
    const users = ids.length
      ? await query(`SELECT id, full_name FROM users WHERE id IN (${ids.map(() => '?').join(',')})`, ids)
      : [];
    result.push({ stepOrder: step.stepOrder, approvers: users.map((u) => u.full_name) });
  }
  return result;
}

async function updateFlow(flowKey, body, actorId) {
  const flow = await getFlow(flowKey);
  const steps = Array.isArray(body.steps) ? body.steps : [];
  if (!steps.length) throw new ApprovalError(400, 'STEPS_REQUIRED', 'En az bir onay adımı olmalıdır.');
  if (steps.length > 5) throw new ApprovalError(400, 'STEPS_MAX', 'En fazla 5 onay adımı tanımlanır.');
  const clean = steps.map((s, i) => {
    const type = String(s.approverType || '');
    if (!APPROVER_TYPES.has(type)) throw new ApprovalError(400, 'STEP_TYPE', `${i + 1}. adımın türü geçersiz.`);
    const userId = type === 'user' ? Number(s.userId) || null : null;
    const positionId = type === 'position' ? Number(s.positionId) || null : null;
    if (type === 'user' && !userId) throw new ApprovalError(400, 'STEP_USER', `${i + 1}. adım için kişi seçilmelidir.`);
    if (type === 'position' && !positionId) throw new ApprovalError(400, 'STEP_POSITION', `${i + 1}. adım için pozisyon seçilmelidir.`);
    return { order: i + 1, type, userId, positionId };
  });
  const pending = await query(
    'SELECT COUNT(*) AS n FROM approval_requests WHERE flow_id = :flowId AND status = \'pending\'',
    { flowId: flow.id }
  );
  if (Number(pending[0].n)) {
    throw new ApprovalError(409, 'FLOW_BUSY', 'Bu akışta onay bekleyen talep var. Talep sonuçlanınca adımlar değiştirilebilir.');
  }
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      'UPDATE approval_flows SET allow_self_approve = ?, updated_by = ? WHERE id = ?',
      [body.allowSelfApprove ? 1 : 0, actorId, flow.id]
    );
    await conn.query('DELETE FROM approval_flow_steps WHERE flow_id = ?', [flow.id]);
    for (const s of clean) {
      await conn.query(
        'INSERT INTO approval_flow_steps (flow_id, step_order, approver_type, user_id, hr_position_id) VALUES (?,?,?,?,?)',
        [flow.id, s.order, s.type, s.userId, s.positionId]
      );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  return getFlow(flowKey);
}

module.exports = {
  ApprovalError,
  deliverNotices,
  getFlow,
  startRequest,
  getRequest,
  findPendingRequest,
  actorState,
  assertActor,
  forwardRequest,
  returnRequest,
  recordFinalDecision,
  cancelRequest,
  inbox,
  listFlows,
  flowOptions,
  previewFlow,
  updateFlow
};
