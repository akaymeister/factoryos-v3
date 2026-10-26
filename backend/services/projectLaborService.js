'use strict';

const { query } = require('../config/db');
const { ProjectError, getProjectById } = require('./projectService');
const { preview } = require('./hrPayrollService');
const { laborShare } = require('./projectLaborMath');
const { money, sumMoney } = require('./projectFx');

function monthBounds(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  const start = `${monthKey}-01`;
  const endDate = new Date(Date.UTC(year, month, 0));
  const end = endDate.toISOString().slice(0, 10);
  return { start, end };
}

async function workItemHours(projectId, monthKey) {
  const { start, end } = monthBounds(monthKey);
  try {
    const rows = await query(
      `SELECT a.employee_id, a.work_item_id, i.name AS work_item_name,
              SUM(a.total_hours) AS normal_hours,
              SUM(a.overtime_hours) AS overtime_hours
       FROM hr_attendance a
       LEFT JOIN hr_work_items i ON i.id = a.work_item_id
       WHERE a.project_id = :projectId
         AND a.work_date >= :start AND a.work_date <= :end
       GROUP BY a.employee_id, a.work_item_id, i.name`,
      { projectId, start, end }
    );
    return rows.map((row) => ({
      employeeId: Number(row.employee_id),
      workItemId: row.work_item_id == null ? null : Number(row.work_item_id),
      name: row.work_item_name || null,
      normalHours: Number(row.normal_hours || 0),
      overtimeHours: Number(row.overtime_hours || 0)
    }));
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR' || err.code === 'ER_NO_SUCH_TABLE') return [];
    throw err;
  }
}

function addWorkSplit(bucket, itemRows, employeeId, normalShare, overtimeShare) {
  const mine = itemRows.filter((row) => row.employeeId === employeeId);
  const normalBasis = mine.reduce((sum, row) => sum + row.normalHours, 0);
  const overtimeBasis = mine.reduce((sum, row) => sum + row.overtimeHours, 0);
  for (const item of mine) {
    const key = item.workItemId == null ? 'none' : String(item.workItemId);
    const current = bucket.get(key) || {
      workItemId: item.workItemId,
      name: item.name,
      normalHours: 0,
      overtimeHours: 0,
      amounts: [],
      incomplete: false
    };
    current.normalHours += item.normalHours;
    current.overtimeHours += item.overtimeHours;
    const normalPart = normalShare == null ? null : laborShare(normalShare, item.normalHours, normalBasis).share;
    const overtimePart = overtimeShare == null ? null : laborShare(overtimeShare, item.overtimeHours, overtimeBasis).share;
    if (normalPart == null || overtimePart == null) current.incomplete = true;
    else current.amounts.push((normalPart || 0) + (overtimePart || 0));
    bucket.set(key, current);
  }
}

function workItemReport(bucket) {
  return [...bucket.values()]
    .map((row) => ({
      workItemId: row.workItemId,
      name: row.name,
      normalHours: money(row.normalHours) || 0,
      overtimeHours: money(row.overtimeHours) || 0,
      amount: row.amounts.length ? sumMoney(row.amounts) : null,
      incomplete: row.incomplete
    }))
    .sort((a, b) => {
      if (a.workItemId == null) return 1;
      if (b.workItemId == null) return -1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'tr');
    });
}

async function hoursByEmployee(monthKey) {
  const { start, end } = monthBounds(monthKey);
  const rows = await query(
    `SELECT employee_id, project_id,
            SUM(total_hours) AS normal_hours,
            SUM(overtime_hours) AS overtime_hours
     FROM hr_attendance
     WHERE work_date >= :start AND work_date <= :end
     GROUP BY employee_id, project_id`,
    { start, end }
  );
  const byEmployee = new Map();
  for (const row of rows) {
    const id = Number(row.employee_id);
    if (!byEmployee.has(id)) byEmployee.set(id, []);
    byEmployee.get(id).push({
      projectId: row.project_id == null ? null : Number(row.project_id),
      normalHours: Number(row.normal_hours || 0),
      overtimeHours: Number(row.overtime_hours || 0)
    });
  }
  return byEmployee;
}

function hoursFor(groups, projectId) {
  let normalBasis = 0;
  let overtimeBasis = 0;
  let normalProject = 0;
  let overtimeProject = 0;
  let projectlessNormal = 0;
  let projectlessOvertime = 0;
  for (const group of groups || []) {
    normalBasis += group.normalHours;
    overtimeBasis += group.overtimeHours;
    if (group.projectId == null) {
      projectlessNormal += group.normalHours;
      projectlessOvertime += group.overtimeHours;
    }
    if (group.projectId === projectId) {
      normalProject += group.normalHours;
      overtimeProject += group.overtimeHours;
    }
  }
  return {
    normalBasis: money(normalBasis) || 0,
    overtimeBasis: money(overtimeBasis) || 0,
    normalProject: money(normalProject) || 0,
    overtimeProject: money(overtimeProject) || 0,
    projectlessNormal: money(projectlessNormal) || 0,
    projectlessOvertime: money(projectlessOvertime) || 0
  };
}

async function projectLabor(projectId) {
  const project = await getProjectById(projectId);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  const months = await query(
    `SELECT DISTINCT DATE_FORMAT(work_date, '%Y-%m') AS month_key
     FROM hr_attendance
     WHERE project_id = :projectId
     ORDER BY month_key`,
    { projectId }
  );
  const confirmed = [];
  const estimated = [];
  const blocked = [];
  const workItemBucket = new Map();
  let reportingCurrency = null;

  for (const month of months) {
    const monthKey = month.month_key;
    const attendance = await hoursByEmployee(monthKey);
    const itemRows = await workItemHours(projectId, monthKey);
    let payroll;
    try {
      payroll = await preview(monthKey);
    } catch (err) {
      blocked.push({ monthKey, message: err.message || 'Bordro önizlemesi yok' });
      continue;
    }
    reportingCurrency = payroll.reportingCurrency || reportingCurrency;
    const locked = payroll.status !== 'open';
    if (locked) {
      const snaps = await query(
        `SELECT s.*, e.full_name
         FROM project_labor_snapshots s
         INNER JOIN hr_employees e ON e.id = s.employee_id
         WHERE s.project_id = :projectId AND s.month_key = :monthKey AND s.generation = (
           SELECT MAX(generation) FROM project_labor_snapshots
           WHERE project_id = :projectId AND month_key = :monthKey
         )`,
        { projectId, monthKey }
      );
      if (snaps.length) {
        confirmed.push(...snaps.map((row) => ({
          monthKey,
          employeeId: Number(row.employee_id),
          employeeName: row.full_name,
          normalHoursProject: Number(row.normal_hours_project),
          overtimeHoursProject: Number(row.overtime_hours_project),
          normalShare: Number(row.normal_reporting_share),
          overtimeShare: Number(row.overtime_reporting_share),
          currency: row.reporting_currency_code,
          stored: true
        })));
        for (const row of snaps) {
          addWorkSplit(
            workItemBucket,
            itemRows,
            Number(row.employee_id),
            Number(row.normal_reporting_share),
            Number(row.overtime_reporting_share)
          );
        }
        continue;
      }
    }

    const lines = [];
    for (const line of payroll.lines) {
      const groups = attendance.get(Number(line.employeeId)) || [];
      const hours = hoursFor(groups, Number(projectId));
      if (hours.normalProject <= 0 && hours.overtimeProject <= 0) continue;
      const normal = laborShare(line.normalReporting, hours.normalProject, hours.normalBasis);
      const overtime = laborShare(line.overtimeReporting, hours.overtimeProject, hours.overtimeBasis);
      lines.push({
        monthKey,
        employeeId: Number(line.employeeId),
        employeeName: line.fullName || '',
        normalHoursProject: hours.normalProject,
        overtimeHoursProject: hours.overtimeProject,
        normalHoursBasis: hours.normalBasis,
        overtimeHoursBasis: hours.overtimeBasis,
        projectlessNormal: hours.projectlessNormal,
        projectlessOvertime: hours.projectlessOvertime,
        normalShare: normal.share,
        overtimeShare: overtime.share,
        normalReason: normal.reason,
        overtimeReason: overtime.reason,
        currency: line.reportingCurrency || payroll.reportingCurrency,
        payrollLineId: line.payrollLineId || null,
        generation: line.generation || null
      });
    }

    if (locked) {
      for (const line of lines) {
        if (!line.payrollLineId) continue;
        await query(
          `INSERT IGNORE INTO project_labor_snapshots
            (project_id, payroll_line_id, month_key, employee_id, generation,
             normal_hours_project, overtime_hours_project, normal_hours_basis, overtime_hours_basis,
             normal_reporting_share, overtime_reporting_share, reporting_currency_code)
           VALUES
            (:projectId, :payrollLineId, :monthKey, :employeeId, :generation,
             :normalHoursProject, :overtimeHoursProject, :normalHoursBasis, :overtimeHoursBasis,
             :normalShare, :overtimeShare, :currency)`,
          { projectId, ...line, generation: line.generation || 1 }
        );
      }
      confirmed.push(...lines.map((line) => ({ ...line, stored: true })));
    } else {
      estimated.push(...lines.map((line) => ({ ...line, stored: false })));
    }
    for (const line of lines) {
      addWorkSplit(workItemBucket, itemRows, line.employeeId, line.normalShare, line.overtimeShare);
    }
  }

  return {
    confirmed,
    estimated,
    confirmedReporting: sumMoney(confirmed.flatMap((line) => [line.normalShare, line.overtimeShare])),
    estimatedReporting: sumMoney(estimated.filter((line) => line.normalShare != null).flatMap((line) => [line.normalShare, line.overtimeShare])),
    blocked,
    workItems: workItemReport(workItemBucket),
    reportingCurrency,
    rules: {
      sameRecordOnce: true,
      projectlessHoursStayInBasis: true,
      zeroBasisNotAllocated: true,
      employerPremiumNotInPayroll: true,
      normalIncludesStoredDayAdjustment: true
    }
  };
}

module.exports = { projectLabor, hoursFor };
