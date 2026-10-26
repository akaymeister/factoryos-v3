'use strict';

const { query, getPool } = require('../config/db');
const { HrError, salaryView, buildSalary, insertHistory } = require('./hrEmployeeService');
const { monthOf, monthAfter } = require('./hrOvertimeEligibilityService');
const {
  PROPOSAL_REASON_PREFIX,
  applyMonthSalary,
  historyByEmployee,
  todayIso,
  syncDueCompensation
} = require('./hrSalaryMonthService');
const { logActivity } = require('./activityLogService');
const { resolveMoneySettings } = require('./moneyService');
const { resolveHrReportingRate } = require('./hrFxService');
const approvals = require('./approvalService');

const FLOW_KEY = 'hr.compensation';
const ENTITY_TYPE = 'hr_comp_proposal';

const CLOSED_PAYROLL = new Set(['locked', 'awaiting_payment']);
const MONTH_RE = /^\d{4}-\d{2}$/;
const LOCAL_PLANS = new Set(['official-local', 'both-local']);
const MONTH_WINDOW_BACK = 3;
const MONTH_WINDOW_AHEAD = 12;

function round6(n) {
  return Math.round(Number(n) * 1e6) / 1e6;
}

function num(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function wageText(n) {
  return round6(n).toFixed(6).replace('.', ',');
}

function monthBefore(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function totalOf(row) {
  const view = salaryView(row, null);
  return {
    plan: view.wagePlan,
    total: view.enteredTotal != null ? round6(view.enteredTotal) : null,
    currency: view.enteredCurrency || '',
    official: round6(view.enteredOfficial || 0)
  };
}

async function closedMonths(runner) {
  const rows = runner
    ? (await runner.query('SELECT month_key, status FROM hr_payroll_periods'))[0]
    : await query('SELECT month_key, status FROM hr_payroll_periods');
  return new Set(rows.filter((r) => CLOSED_PAYROLL.has(r.status)).map((r) => r.month_key));
}

async function monthOptions() {
  const closed = await closedMonths();
  const current = monthOf();
  let month = current;
  for (let i = 0; i < MONTH_WINDOW_BACK; i += 1) month = monthBefore(month);
  const months = [];
  for (let i = 0; i <= MONTH_WINDOW_BACK + MONTH_WINDOW_AHEAD; i += 1) {
    if (!closed.has(month)) months.push(month);
    month = monthAfter(month);
  }
  let defaultMonth = current;
  while (closed.has(defaultMonth)) defaultMonth = monthAfter(defaultMonth);
  return { months, defaultMonth };
}

async function activeEmployees() {
  return query(
    `SELECT e.id, e.full_name, e.employee_no, e.photo_path, e.photo_x, e.photo_y, e.nationality,
            e.wage_plan, e.official_local_amount, e.unofficial_local_amount, e.unofficial_reporting_amount,
            e.salary_amount, e.salary_currency, e.local_currency_code, e.reporting_currency_code,
            e.fx_local_to_reporting, e.fx_source, d.name AS department_name
     FROM hr_employees e
     LEFT JOIN hr_departments d ON d.id = e.department_id
     WHERE e.employment_status = 'active'
     ORDER BY e.full_name`
  );
}

function mapLine(row) {
  return {
    id: Number(row.id),
    employeeId: Number(row.employee_id),
    fullName: row.full_name || '',
    wagePlan: row.wage_plan,
    currency: row.currency_code,
    currentTotal: Number(row.current_total),
    increasePercent: Number(row.increase_percent),
    increaseAmount: Number(row.increase_amount),
    newTotal: Number(row.new_total),
    status: row.status,
    effectiveMonth: row.effective_month || null,
    decisionNote: row.decision_note || '',
    decidedBy: row.decided_by_name || null,
    decidedAt: row.decided_at || null
  };
}

async function proposalLines(proposalId) {
  const rows = await query(
    `SELECT l.*, e.full_name, u.full_name AS decided_by_name
     FROM hr_comp_proposal_lines l
     INNER JOIN hr_employees e ON e.id = l.employee_id
     LEFT JOIN users u ON u.id = l.decided_by
     WHERE l.proposal_id = :proposalId
     ORDER BY e.full_name`,
    { proposalId }
  );
  return rows.map(mapLine);
}

async function openProposal() {
  const rows = await query(
    `SELECT p.*, cu.full_name AS created_by_name, su.full_name AS submitted_by_name
     FROM hr_comp_proposals p
     LEFT JOIN users cu ON cu.id = p.created_by
     LEFT JOIN users su ON su.id = p.submitted_by
     WHERE p.status IN ('draft', 'submitted')
     ORDER BY p.id DESC LIMIT 1`
  );
  if (!rows.length) return null;
  const p = rows[0];
  return {
    id: Number(p.id),
    status: p.status,
    note: p.note || '',
    createdBy: p.created_by_name || null,
    submittedBy: p.submitted_by_name || null,
    submittedAt: p.submitted_at || null,
    updatedAt: p.updated_at || null,
    lines: await proposalLines(p.id)
  };
}

async function recentDecisions() {
  const rows = await query(
    `SELECT l.*, e.full_name, u.full_name AS decided_by_name
     FROM hr_comp_proposal_lines l
     INNER JOIN hr_employees e ON e.id = l.employee_id
     LEFT JOIN users u ON u.id = l.decided_by
     WHERE l.status IN ('approved', 'rejected')
     ORDER BY l.decided_at DESC, l.id DESC
     LIMIT 20`
  );
  return rows.map(mapLine);
}

async function upcomingRaises(ids) {
  const byEmp = await historyByEmployee(ids);
  const today = todayIso();
  const result = new Map();
  for (const [id, rows] of byEmp) {
    const next = rows.find((row) => row.effective_from > today);
    if (!next) continue;
    const view = totalOf(next);
    result.set(id, { effectiveFrom: next.effective_from, total: view.total, currency: view.currency });
  }
  return result;
}

async function lastReturn(proposalId) {
  const rows = await query(
    `SELECT r.result_note, r.closed_at FROM approval_requests r
     WHERE r.entity_type = :entityType AND r.entity_id = :proposalId AND r.status = 'returned'
     ORDER BY r.id DESC LIMIT 1`,
    { entityType: ENTITY_TYPE, proposalId }
  );
  if (!rows.length) return null;
  const by = await query(
    `SELECT u.full_name FROM approval_tasks t
     INNER JOIN approval_requests r ON r.id = t.request_id
     INNER JOIN users u ON u.id = t.user_id
     WHERE r.entity_type = :entityType AND r.entity_id = :proposalId AND t.action = 'return'
     ORDER BY t.acted_at DESC LIMIT 1`,
    { entityType: ENTITY_TYPE, proposalId }
  );
  return { note: rows[0].result_note || '', by: by[0]?.full_name || null };
}

async function approvalView(proposal, userId) {
  if (!proposal) return { approval: null, canAct: false };
  if (proposal.status === 'draft') {
    return { approval: { returned: await lastReturn(proposal.id) }, canAct: false };
  }
  const request = await approvals.findPendingRequest(ENTITY_TYPE, proposal.id);
  if (!request) return { approval: null, canAct: false };
  const state = await approvals.actorState(request, userId);
  return {
    approval: {
      requestId: request.id,
      currentStep: request.currentStep,
      stepCount: request.stepCount,
      step: request.step,
      assignees: request.assignees,
      isFinal: state.isFinal
    },
    canAct: state.canAct
  };
}

async function overview({ canManage, userId }) {
  await syncDueCompensation();
  const rows = await activeEmployees();
  const upcoming = await upcomingRaises(rows.map((r) => r.id));
  const employees = rows.map((row) => {
    const salary = totalOf(row);
    return {
      id: Number(row.id),
      fullName: row.full_name,
      employeeNo: row.employee_no || '',
      department: row.department_name || '',
      photoPath: row.photo_path || '',
      photoX: row.photo_x != null ? Number(row.photo_x) : null,
      photoY: row.photo_y != null ? Number(row.photo_y) : null,
      wagePlan: salary.plan || null,
      total: salary.total,
      currency: salary.currency,
      upcoming: upcoming.get(Number(row.id)) || null
    };
  });

  const sumBy = (list) => round6(list.reduce((s, r) => s + Number(r.salary_amount || 0), 0));
  const money = await resolveMoneySettings();
  const fx = await resolveHrReportingRate();
  const reportingCurrency = money.reportingCurrencyCode || null;
  const localCurrency = money.localCurrencyCode || null;
  const localPlanTotal = round6(employees
    .filter((e) => LOCAL_PLANS.has(e.wagePlan) && e.total != null)
    .reduce((s, e) => s + e.total, 0));
  const reportingPlanTotal = round6(employees
    .filter((e) => e.wagePlan && !LOCAL_PLANS.has(e.wagePlan) && e.total != null)
    .reduce((s, e) => s + e.total, 0));

  const proposal = await openProposal();
  const months = await monthOptions();
  const { approval, canAct } = await approvalView(proposal, userId);
  if (proposal) proposal.approval = approval;
  return {
    kpis: {
      activeCount: rows.length,
      reportingCurrency,
      localCurrency,
      fxRate: fx.error ? null : Number(fx.rate),
      fxMessage: fx.error ? fx.message || null : null,
      totalReporting: sumBy(rows),
      localPlanTotal,
      reportingPlanTotal,
      byNationality: {
        TR: sumBy(rows.filter((r) => r.nationality === 'TR')),
        UZ: sumBy(rows.filter((r) => r.nationality === 'UZ'))
      }
    },
    employees,
    proposal,
    recentDecisions: await recentDecisions(),
    monthOptions: months.months,
    defaultMonth: months.defaultMonth,
    permissions: { canManage: Boolean(canManage), canApprove: Boolean(canAct) }
  };
}

function lineFromInput(input, employee) {
  const salary = totalOf(employee);
  if (!salary.plan || salary.total == null || salary.total <= 0) {
    throw new HrError(400, 'COMP_NO_SALARY', `${employee.full_name}: kayıtlı maaş yok. Zam yazılmadı.`);
  }
  const amount = num(input.amount);
  const percent = num(input.percent);
  let increase = null;
  if (amount != null) increase = round6(amount);
  else if (percent != null) increase = round6(salary.total * percent / 100);
  if (increase == null || increase === 0) return null;
  const newTotal = round6(salary.total + increase);
  if (newTotal <= 0) {
    throw new HrError(400, 'COMP_NEW_TOTAL', `${employee.full_name}: yeni maaş 0'dan büyük olmalıdır.`);
  }
  return {
    employeeId: Number(employee.id),
    wagePlan: salary.plan,
    currency: salary.currency,
    currentTotal: salary.total,
    increaseAmount: increase,
    increasePercent: round6(increase / salary.total * 100),
    newTotal
  };
}

async function saveDraft({ lines, note }, actorId) {
  if (!Array.isArray(lines)) throw new HrError(400, 'COMP_LINES', 'Satır listesi gönderilmedi.');
  const open = await openProposal();
  if (open && open.status === 'submitted') {
    throw new HrError(409, 'COMP_SUBMITTED', 'Onay bekleyen zam talebi var. Karar verilmeden yeni taslak kaydedilmez.');
  }
  const ids = [...new Set(lines.map((l) => Number(l.employeeId)).filter(Boolean))];
  const employees = ids.length
    ? await query(
      `SELECT * FROM hr_employees WHERE employment_status = 'active' AND id IN (${ids.map(() => '?').join(',')})`,
      ids
    )
    : [];
  const byId = new Map(employees.map((e) => [Number(e.id), e]));
  const prepared = [];
  for (const input of lines) {
    const employee = byId.get(Number(input.employeeId));
    if (!employee) throw new HrError(400, 'COMP_EMPLOYEE', 'Aktif olmayan personele zam yazılmaz.');
    const line = lineFromInput(input, employee);
    if (line) prepared.push(line);
  }

  const conn = await getPool().getConnection();
  let proposalId = open ? open.id : null;
  try {
    await conn.beginTransaction();
    if (!prepared.length) {
      if (proposalId) await conn.query('DELETE FROM hr_comp_proposals WHERE id = ? AND status = \'draft\'', [proposalId]);
      proposalId = null;
    } else {
      if (!proposalId) {
        const [res] = await conn.query(
          'INSERT INTO hr_comp_proposals (status, note, created_by) VALUES (\'draft\', ?, ?)',
          [note ? String(note).slice(0, 1000) : null, actorId]
        );
        proposalId = res.insertId;
      } else {
        await conn.query('UPDATE hr_comp_proposals SET note = ? WHERE id = ?', [note ? String(note).slice(0, 1000) : null, proposalId]);
        await conn.query('DELETE FROM hr_comp_proposal_lines WHERE proposal_id = ?', [proposalId]);
      }
      for (const l of prepared) {
        await conn.query(
          `INSERT INTO hr_comp_proposal_lines
            (proposal_id, employee_id, wage_plan, currency_code, current_total, increase_percent, increase_amount, new_total)
           VALUES (?,?,?,?,?,?,?,?)`,
          [proposalId, l.employeeId, l.wagePlan, l.currency, l.currentTotal, l.increasePercent, l.increaseAmount, l.newTotal]
        );
      }
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  await logActivity({
    userId: actorId,
    action: proposalId ? 'hr.compensation.draft_saved' : 'hr.compensation.draft_cleared',
    entityType: 'hr_comp_proposal',
    entityId: proposalId || (open ? open.id : null),
    moduleKey: 'hr',
    summary: proposalId ? `Zam taslağı kaydedildi (${prepared.length} kişi)` : 'Zam taslağı boşaltıldı',
    metadata: { lines: prepared.length }
  });
  return { proposal: await openProposal() };
}

async function submitProposal(id, actorId) {
  const notices = [];
  const conn = await getPool().getConnection();
  let count = 0;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT id, status FROM hr_comp_proposals WHERE id = ? FOR UPDATE', [id]);
    if (!rows.length) throw new HrError(404, 'COMP_NOT_FOUND', 'Zam talebi bulunamadı.');
    if (rows[0].status !== 'draft') throw new HrError(409, 'COMP_NOT_DRAFT', 'Yalnız taslak onaya gönderilir.');
    const [counted] = await conn.query('SELECT COUNT(*) AS n FROM hr_comp_proposal_lines WHERE proposal_id = ?', [id]);
    count = Number(counted[0].n);
    if (!count) throw new HrError(400, 'COMP_EMPTY', 'Zam satırı yok. Onaya gönderilmedi.');
    await approvals.startRequest({
      flowKey: FLOW_KEY,
      entityType: ENTITY_TYPE,
      entityId: Number(id),
      submittedBy: actorId,
      titleVars: { no: Number(id), count }
    }, { conn, notices });
    await conn.query(
      `UPDATE hr_comp_proposals SET status = 'submitted', submitted_by = ?, submitted_at = NOW() WHERE id = ? AND status = 'draft'`,
      [actorId, id]
    );
    await conn.commit();
  } catch (err) {
    try { await conn.rollback(); } catch { /* rollback */ }
    throw err;
  } finally {
    conn.release();
  }
  await approvals.deliverNotices(notices);
  await logActivity({
    userId: actorId,
    action: 'hr.compensation.submitted',
    entityType: 'hr_comp_proposal',
    entityId: Number(id),
    moduleKey: 'hr',
    summary: `Zam talebi #${id} yönetici onayına gönderildi (${count} kişi)`
  });
  return { proposal: await openProposal() };
}

async function decideProposal(id, { effectiveMonth, decisions }, actorId) {
  if (!Array.isArray(decisions) || !decisions.length) {
    throw new HrError(400, 'COMP_DECISIONS', 'Karar verilen satır yok.');
  }
  const rows = await query('SELECT id, status FROM hr_comp_proposals WHERE id = :id', { id });
  if (!rows.length) throw new HrError(404, 'COMP_NOT_FOUND', 'Zam talebi bulunamadı.');
  if (rows[0].status !== 'submitted') throw new HrError(409, 'COMP_NOT_SUBMITTED', 'Talep onay beklemiyor.');
  const request = await approvals.findPendingRequest(ENTITY_TYPE, Number(id));
  if (!request) throw new HrError(409, 'COMP_NO_REQUEST', 'Talebin açık onay kaydı yok.');
  const state = await approvals.assertActor(request, actorId);
  if (!state.isFinal) {
    throw new HrError(409, 'COMP_NOT_FINAL', 'Bu adımda satır kararı verilmez. Talebi bir sonraki adıma iletin veya geri gönderin.');
  }

  const lineRows = await query(
    `SELECT l.*, e.full_name FROM hr_comp_proposal_lines l
     INNER JOIN hr_employees e ON e.id = l.employee_id
     WHERE l.proposal_id = :id`,
    { id }
  );
  const byLine = new Map(lineRows.map((l) => [Number(l.id), l]));
  const approveInputs = [];
  const rejections = [];
  for (const d of decisions) {
    const line = byLine.get(Number(d.lineId));
    if (!line) throw new HrError(400, 'COMP_LINE', 'Satır bu talebe ait değil.');
    if (line.status !== 'pending') throw new HrError(409, 'COMP_LINE_DECIDED', `${line.full_name}: satır zaten karara bağlandı.`);
    const note = d.note ? String(d.note).trim().slice(0, 1000) : '';
    if (d.decision === 'approve') approveInputs.push({ line, note });
    else if (d.decision === 'reject') {
      if (!note) throw new HrError(400, 'COMP_REJECT_NOTE', `${line.full_name}: ret gerekçesi yazılmalıdır.`);
      rejections.push({ line, note });
    } else {
      throw new HrError(400, 'COMP_DECISION', 'Karar onay veya ret olmalıdır.');
    }
  }

  let month = null;
  const prepared = [];
  if (approveInputs.length) {
    month = String(effectiveMonth || '').slice(0, 7);
    if (!MONTH_RE.test(month)) throw new HrError(400, 'COMP_MONTH', 'Geçerlilik ayı seçilmelidir.');
    if ((await closedMonths()).has(month)) {
      throw new HrError(409, 'COMP_MONTH_CLOSED', 'Seçilen ayın bordrosu kilitli veya ödeme bekliyor. Başka ay seçin.');
    }
    const empIds = approveInputs.map((a) => Number(a.line.employee_id));
    const employees = await query(
      `SELECT * FROM hr_employees WHERE id IN (${empIds.map(() => '?').join(',')})`,
      empIds
    );
    const monthRows = await applyMonthSalary(employees, month);
    const byEmp = new Map(monthRows.map((e) => [Number(e.id), e]));
    for (const { line, note } of approveInputs) {
      const base = byEmp.get(Number(line.employee_id));
      const salary = totalOf(base);
      if (salary.plan !== line.wage_plan || salary.currency !== line.currency_code
        || round6(salary.total) !== round6(line.current_total)) {
        throw new HrError(409, 'COMP_BASE_CHANGED', `${line.full_name}: ${month} maaşı taslaktan sonra değişmiş. Satır reddedilip yeniden hazırlanmalıdır.`);
      }
      const built = await buildSalary({
        wagePlan: salary.plan,
        totalAmount: wageText(line.new_total),
        officialAmount: wageText(salary.official)
      });
      prepared.push({ line, note, built });
    }
  }

  const conn = await getPool().getConnection();
  let closed = false;
  try {
    await conn.beginTransaction();
    for (const { line, note, built } of prepared) {
      await insertHistory(
        conn,
        Number(line.employee_id),
        built.plan,
        built.fx,
        `${PROPOSAL_REASON_PREFIX}${id} (+${round6(line.increase_percent)}%)${note ? ` — ${note}` : ''}`.slice(0, 255),
        actorId,
        `${month}-01`
      );
      await conn.query(
        `UPDATE hr_comp_proposal_lines SET status = 'approved', effective_month = ?, decision_note = ?,
           decided_by = ?, decided_at = NOW() WHERE id = ?`,
        [month, note || null, actorId, line.id]
      );
    }
    for (const { line, note } of rejections) {
      await conn.query(
        `UPDATE hr_comp_proposal_lines SET status = 'rejected', decision_note = ?, decided_by = ?, decided_at = NOW()
         WHERE id = ?`,
        [note, actorId, line.id]
      );
    }
    const [pending] = await conn.query(
      'SELECT COUNT(*) AS n FROM hr_comp_proposal_lines WHERE proposal_id = ? AND status = \'pending\'',
      [id]
    );
    if (!Number(pending[0].n)) {
      await conn.query('UPDATE hr_comp_proposals SET status = \'closed\', closed_at = NOW() WHERE id = ?', [id]);
      closed = true;
    }
    const [totals] = await conn.query(
      `SELECT SUM(status = 'approved') AS approved, SUM(status = 'rejected') AS rejected
       FROM hr_comp_proposal_lines WHERE proposal_id = ?`,
      [id]
    );
    const notices = [];
    await approvals.recordFinalDecision(request.id, actorId, {
      completed: closed,
      vars: { approved: Number(totals[0].approved || 0), rejected: Number(totals[0].rejected || 0) }
    }, { conn, notices });
    await conn.commit();
    await approvals.deliverNotices(notices);
  } catch (err) {
    try { await conn.rollback(); } catch { /* rollback */ }
    throw err;
  } finally {
    conn.release();
  }
  await syncDueCompensation();
  await logActivity({
    userId: actorId,
    action: 'hr.compensation.decided',
    entityType: 'hr_comp_proposal',
    entityId: Number(id),
    moduleKey: 'hr',
    summary: `Zam talebi #${id}: ${prepared.length} onay, ${rejections.length} ret${month ? `, geçerlilik ${month}` : ''}`,
    metadata: {
      effectiveMonth: month,
      approved: prepared.map((p) => Number(p.line.employee_id)),
      rejected: rejections.map((r) => Number(r.line.employee_id)),
      closed
    }
  });
  return { approved: prepared.length, rejected: rejections.length, closed };
}

async function submittedRequest(id) {
  const rows = await query('SELECT id, status FROM hr_comp_proposals WHERE id = :id', { id });
  if (!rows.length) throw new HrError(404, 'COMP_NOT_FOUND', 'Zam talebi bulunamadı.');
  if (rows[0].status !== 'submitted') throw new HrError(409, 'COMP_NOT_SUBMITTED', 'Talep onay beklemiyor.');
  const request = await approvals.findPendingRequest(ENTITY_TYPE, Number(id));
  if (!request) throw new HrError(409, 'COMP_NO_REQUEST', 'Talebin açık onay kaydı yok.');
  return request;
}

async function forwardProposal(id, actorId) {
  const request = await submittedRequest(id);
  const next = await approvals.forwardRequest(request.id, actorId);
  const currentStep = next.request.currentStep;
  const stepCount = next.request.stepCount;
  await logActivity({
    userId: actorId,
    action: 'hr.compensation.forwarded',
    entityType: ENTITY_TYPE,
    entityId: Number(id),
    moduleKey: 'hr',
    summary: `Zam talebi #${id} ${request.currentStep}. adımda onaylandı, ${currentStep}. adıma iletildi`
  });
  return { currentStep, stepCount };
}

async function returnProposal(id, note, actorId) {
  const request = await submittedRequest(id);
  const notices = [];
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [locked] = await conn.query('SELECT id, status FROM hr_comp_proposals WHERE id = ? FOR UPDATE', [id]);
    if (!locked.length || locked[0].status !== 'submitted') {
      throw new HrError(409, 'COMP_NOT_SUBMITTED', 'Talep onay beklemiyor.');
    }
    const [decided] = await conn.query(
      'SELECT COUNT(*) AS n FROM hr_comp_proposal_lines WHERE proposal_id = ? AND status <> \'pending\'',
      [id]
    );
    if (Number(decided[0].n)) {
      throw new HrError(409, 'COMP_PARTIAL', 'Karara bağlanmış satır var. Talep geri gönderilmez; kalan satırlara karar verin.');
    }
    const returned = await approvals.returnRequest(request.id, actorId, note, { conn, notices });
    if (returned.replay && returned.request && returned.request.status === 'pending') {
      throw new HrError(409, 'COMP_STEP_MOVED', 'Onay adımı bu arada değişti.');
    }
    const [updated] = await conn.query(
      `UPDATE hr_comp_proposals SET status = 'draft', submitted_by = NULL, submitted_at = NULL
       WHERE id = ? AND status = 'submitted'`,
      [id]
    );
    if (!updated.affectedRows) throw new HrError(409, 'COMP_NOT_SUBMITTED', 'Talep onay beklemiyor.');
    await conn.commit();
  } catch (err) {
    try { await conn.rollback(); } catch { /* rollback */ }
    throw err;
  } finally {
    conn.release();
  }
  await approvals.deliverNotices(notices);
  await logActivity({
    userId: actorId,
    action: 'hr.compensation.returned',
    entityType: ENTITY_TYPE,
    entityId: Number(id),
    moduleKey: 'hr',
    summary: `Zam talebi #${id} hazırlayana geri gönderildi`,
    metadata: { note: String(note || '').slice(0, 500) }
  });
  return { returned: true };
}

module.exports = {
  overview,
  saveDraft,
  submitProposal,
  decideProposal,
  forwardProposal,
  returnProposal
};
