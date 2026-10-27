'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate, gateUser } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { userHasPermission } = require('../services/permissionResolver');
const { getHubCardsForPage } = require('../services/adminRegistryService');
const { resolveMoneySettings } = require('../services/moneyService');
const { computeSalaryPlan, componentDaily } = require('../services/hrWageEngine');
const { resolveHrReportingRate } = require('../services/hrFxService');
const {
  HrError,
  listEmployees,
  getEmployee,
  createEmployee,
  updateEmployee,
  deleteDraftEmployee,
  deactivateEmployee
} = require('../services/hrEmployeeService');
const org = require('../services/hrOrgService');
const attendance = require('../services/hrAttendanceService');
const attendanceImport = require('../services/hrAttendanceImportService');
const employeeImport = require('../services/hrEmployeeImportService');
const payroll = require('../services/hrPayrollService');
const labor = require('../services/hrLaborService');
const rules = require('../services/hrRuleService');
const workTypes = require('../services/hrWorkTypeService');
const workItems = require('../services/hrWorkItemService');
const compensation = require('../services/hrCompensationService');
const { ApprovalError } = require('../services/approvalService');
const { query } = require('../config/db');

function todayIso() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const router = express.Router();
router.use(requireAuth);
router.use(moduleRegistryGuard('hr'));

function sendError(err, res) {
  if (err instanceof HrError || err instanceof ApprovalError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  throw err;
}

async function salaryFlags(userId) {
  const [view, manage] = await Promise.all([
    userHasPermission(userId, 'hr.salary.view'),
    userHasPermission(userId, 'hr.salary.manage')
  ]);
  return { canViewSalary: view, canManageSalary: manage };
}

router.get('/hub', permissionGate(['hr.hub.view', 'module.hr']), async (req, res) => {
  const cards = await getHubCardsForPage('hr.hub', req.session.userId, gateUser);
  res.json({ cards });
});

router.get('/meta', permissionGate(['hr.employees.view', 'module.hr']), async (_req, res) => {
  const money = await resolveMoneySettings();
  const [departments, work, factories, projects] = await Promise.all([
    org.listDepartments(),
    org.listWorkModel(),
    query('SELECT id, code, name FROM factories WHERE is_active = 1 ORDER BY code'),
    query(
      `SELECT id, project_code, project_name FROM projects
       WHERE is_active = 1 AND status = 'active' ORDER BY project_name`
    )
  ]);
  res.json({
    localCurrencyCode: money.localCurrencyCode,
    reportingCurrencyCode: money.reportingCurrencyCode,
    currencyMeta: money.currencyMeta,
    ...departments,
    ...work,
    homeUnits: {
      factories: factories.map((f) => ({ id: Number(f.id), code: f.code, name: f.name })),
      projects: projects.map((p) => ({ id: Number(p.id), code: p.project_code, name: p.project_name }))
    }
  });
});

router.get('/employees', permissionGate('hr.employees.view'), async (req, res) => {
  const flags = await salaryFlags(req.session.userId);
  res.json(await listEmployees(flags));
});

const IMPORT_PERMS = permissionGate(['hr.employees.view', 'hr.employees.manage', 'hr.employees.import'], 'all');

router.get('/employees/import/template', IMPORT_PERMS, async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    const file = await employeeImport.buildTemplate({
      locale: String(req.query.locale || 'tr'),
      canManageSalary: flags.canManageSalary
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="personel-sablonu.xlsx"');
    res.send(file);
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/employees/import/parse', IMPORT_PERMS, async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    res.json(await employeeImport.parseFile({
      xlsxBase64: req.body?.xlsxBase64,
      locale: String(req.body?.locale || 'tr'),
      canManageSalary: flags.canManageSalary
    }));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/employees/import/check', IMPORT_PERMS, async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    res.json(await employeeImport.checkRows({ rows: req.body?.rows, canManageSalary: flags.canManageSalary }));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/employees/import/commit', IMPORT_PERMS, async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    res.json(await employeeImport.commitRows({ rows: req.body?.rows, actorId: req.session.userId, flags }));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/employees/:id/pay-advances', permissionGate('hr.payroll.view'), async (req, res) => {
  try {
    res.json(await payroll.employeePayFile(req.params.id));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/employees/:id', permissionGate('hr.employees.view'), async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    res.json(await getEmployee(req.params.id, flags));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/employees', permissionGate('hr.employees.manage'), async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    const created = await createEmployee(req.body || {}, req.session.userId, flags);
    if (!flags.canViewSalary) delete created.salary;
    res.status(201).json(created);
  } catch (err) {
    sendError(err, res);
  }
});

router.delete('/employees/:id', permissionGate('hr.employees.manage'), async (req, res) => {
  try {
    res.json(await deleteDraftEmployee(req.params.id));
  } catch (err) {
    sendError(err, res);
  }
});

router.patch('/employees/:id', permissionGate('hr.employees.manage'), async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    const updated = await updateEmployee(req.params.id, req.body || {}, req.session.userId, flags);
    if (!flags.canViewSalary) {
      delete updated.salary;
      delete updated.wageHistory;
    }
    res.json(updated);
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/employees/:id/deactivate', permissionGate('hr.employees.manage'), async (req, res) => {
  try {
    const flags = await salaryFlags(req.session.userId);
    const updated = await deactivateEmployee(req.params.id, req.body?.terminationDate);
    if (!flags.canViewSalary) {
      delete updated.salary;
      delete updated.wageHistory;
    }
    res.json(updated);
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/departments', permissionGate('hr.departments.view'), async (_req, res) => {
  res.json(await org.listDepartments());
});

router.post('/departments', permissionGate('hr.departments.manage'), async (req, res) => {
  try {
    res.status(201).json(await org.createDepartment(req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/positions', permissionGate('hr.departments.manage'), async (req, res) => {
  try {
    res.status(201).json(await org.createPosition(req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.patch('/positions/:id/parent', permissionGate('hr.departments.manage'), async (req, res) => {
  try {
    res.json(await org.updatePositionParent(req.params.id, req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/work-model', permissionGate('hr.settings.view'), async (_req, res) => {
  res.json(await org.listWorkModel());
});

router.post('/work-systems', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.status(201).json(await org.createWorkSystem(req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/shifts', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.status(201).json(await org.createShift(req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/settings', permissionGate('hr.settings.view'), async (_req, res) => {
  res.json(await org.getSettings());
});

router.put('/settings', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await org.saveSettings(req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/rules/periods', permissionGate('hr.settings.view'), async (_req, res) => {
  res.json(await rules.listPeriods());
});

router.post('/rules/periods/preview', permissionGate('hr.settings.view'), async (req, res) => {
  try {
    res.json(rules.previewPeriod(req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/rules/resolve', permissionGate('hr.settings.view'), async (req, res) => {
  try {
    res.json(await rules.resolveRulesForDate(req.query.date || todayIso()));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/rules/periods', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.status(201).json(await rules.createPeriod(req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/rules/periods/:id/activate', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await rules.activatePeriod(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.patch('/rules/periods/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await rules.updatePeriod(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.delete('/rules/periods/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await rules.deletePeriod(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/work-types', permissionGate('hr.settings.view'), async (_req, res) => {
  res.json(await workTypes.listWorkTypes());
});

router.post('/work-types', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.status(201).json(await workTypes.createWorkType(req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.patch('/work-types/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await workTypes.updateWorkType(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.delete('/work-types/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await workTypes.deleteWorkType(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/work-items', permissionGate('hr.settings.view'), async (_req, res) => {
  try {
    res.json(await workItems.listWorkItems());
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/work-items', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.status(201).json(await workItems.createWorkItem(req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.patch('/work-items/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await workItems.updateWorkItem(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.delete('/work-items/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await workItems.deleteWorkItem(Number(req.params.id), req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/overtime-periods', permissionGate('hr.settings.view'), async (_req, res) => {
  res.json(await workTypes.listOvertimePeriods());
});

router.post('/overtime-periods', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.status(201).json(await workTypes.createOvertimePeriod(req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.patch('/overtime-periods/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await workTypes.updateOvertimePeriod(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.delete('/overtime-periods/:id', permissionGate('hr.settings.manage'), async (req, res) => {
  try {
    res.json(await workTypes.deleteOvertimePeriod(Number(req.params.id), req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/wage/scope', permissionGate('hr.salary.view'), async (_req, res) => {
  const fx = await resolveHrReportingRate();
  const money = await resolveMoneySettings();
  res.json({
    localCurrencyCode: money.localCurrencyCode,
    reportingCurrencyCode: money.reportingCurrencyCode,
    sameCurrency: fx.sameCurrency === true,
    rate: fx.rate || null,
    source: fx.source || null,
    direction: 'reporting_to_local',
    error: fx.error || null,
    message: fx.message || null
  });
});

router.post('/wage/preview', permissionGate('hr.salary.view'), async (req, res) => {
  try {
    const fx = await resolveHrReportingRate();
    if (fx.error) {
      return res.status(409).json({ error: fx.error, message: fx.message || 'Kur yok. Tutar üretilmedi.' });
    }
    const body = req.body || {};
    const plan = computeSalaryPlan({
      wagePlan: body.wagePlan,
      totalAmount: body.totalAmount,
      officialAmount: body.officialAmount,
      officialLocal: body.officialLocal,
      localCurrency: fx.local,
      reportingCurrency: fx.reporting,
      fxRate: fx.rate
    });
    if (!plan.isValid) {
      const messages = {
        salary_amount_invalid: 'Toplam maaş yazılmalıdır.',
        official_salary_invalid: 'Resmi tutar 0 veya daha büyük olmalıdır.',
        salary_unofficial_negative: 'Resmi tutar toplamı aşıyor. Gayri resmi tutar üretilmedi.',
        salary_fx_required: 'Kur yok. Tutar üretilmedi.',
        currency_missing: 'Para birimi ayarı yok. Tutar üretilmedi.',
        salary_plan_unknown: 'Maaş kombinasyonu geçersiz. Tutar üretilmedi.'
      };
      const code = plan.errors[0].code;
      return res.status(400).json({ error: code, message: messages[code] || 'Maaş planı geçersiz. Tutar üretilmedi.', plan });
    }
    const resolved = await rules.tryResolveRulesForDate(todayIso());
    const days = resolved.error ? 0 : resolved.rules.monthlyWorkDays;
    const standard = resolved.error ? 0 : resolved.derived.standardDailyHours;
    res.json({
      plan,
      daily: {
        officialLocal: componentDaily(plan.officialLocal, days, standard),
        unofficialLocal: componentDaily(plan.unofficialLocal, days, standard),
        unofficialReporting: componentDaily(plan.unofficialReporting, days, standard)
      },
      dailyReason: resolved.error ? resolved.message : null
    });
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/annual-leave', permissionGate('hr.attendance.view'), async (req, res) => {
  try {
    res.json(await attendance.listAnnualLeave(req.query.year));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/attendance/import/employees', permissionGate('hr.attendance.view'), async (req, res) => {
  try {
    res.json(await attendanceImport.listImportEmployees(req.query.month));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/attendance/import/template', permissionGate('hr.attendance.view'), async (req, res) => {
  try {
    const file = await attendanceImport.buildImportTemplate(req.query.employeeId, req.query.month);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.buffer);
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/attendance/import/preview', permissionGate('hr.attendance.view'), async (req, res) => {
  try {
    res.json(await attendanceImport.inspectImport(req.body?.employeeId, req.body?.month, req.body?.xlsxBase64));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/attendance/import', permissionGate('hr.attendance.manage'), async (req, res) => {
  try {
    const result = await attendanceImport.commitImport(
      req.body?.employeeId,
      req.body?.month,
      req.body?.xlsxBase64,
      req.session.userId
    );
    res.status(result.ok ? 201 : 200).json(result);
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/attendance', permissionGate('hr.attendance.view'), async (req, res) => {
  try {
    res.json(await attendance.listDaily(req.query.date || todayIso()));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/attendance/preview', permissionGate('hr.attendance.view'), async (req, res) => {
  try {
    res.json(await attendance.previewAttendance(req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/attendance', permissionGate('hr.attendance.manage'), async (req, res) => {
  try {
    res.status(201).json(await attendance.saveAttendance(req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/attendance/batch', permissionGate('hr.attendance.manage'), async (req, res) => {
  try {
    res.status(201).json(await attendance.saveAttendanceBatch(req.body || {}, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/attendance/monthly/:month/employees/:employeeId', permissionGate(['hr.attendance.view', 'hr.payroll.view']), async (req, res) => {
  try {
    res.json(await attendance.listEmployeeMonth(req.params.month, req.params.employeeId));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/attendance/monthly', permissionGate('hr.attendance.view'), async (req, res) => {
  try {
    const includePay = await gateUser(req.session.userId, ['hr.payroll.view']);
    res.json(await attendance.listMonthly(req.query.month, { includePay }));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/labor/:month/reconciliation', permissionGate('hr.payroll.view'), async (req, res) => {
  try {
    res.json(await labor.reconciliation(req.params.month));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/labor/:month/factories/:factoryId', permissionGate('hr.payroll.view'), async (req, res) => {
  try {
    res.json(await labor.factoryLabor(req.params.factoryId, req.params.month));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/payroll/periods', permissionGate('hr.payroll.view'), async (_req, res) => {
  res.json(await payroll.listPeriods());
});

router.put('/payroll/:month/advance-deduction', permissionGate('hr.payroll.manage'), async (req, res) => {
  try {
    res.json(await payroll.saveAdvanceDeduction(req.params.month, req.body || {}));
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/payroll/:month', permissionGate('hr.payroll.view'), async (req, res) => {
  try {
    res.json(await payroll.preview(req.params.month));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/payroll/:month/lock', permissionGate('hr.payroll.manage'), async (req, res) => {
  try {
    res.json(await payroll.lockMonth(req.params.month, req.session.userId));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/payroll/:month/unlock', permissionGate('hr.payroll.unlock'), async (req, res) => {
  try {
    res.json(await payroll.unlockMonth(req.params.month));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/payroll/:month/payment-request', permissionGate('hr.payroll.manage'), async (req, res) => {
  try {
    const result = await payroll.requestPayment(req.params.month);
    res.status(202).json(result);
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/payroll/:month/confirm-paid', permissionGate('hr.payroll.manage'), async (req, res) => {
  try {
    await payroll.confirmPaid();
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/payroll/advances/apply', permissionGate('hr.payroll.manage'), async (req, res) => {
  try {
    await payroll.applyAdvance();
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/compensation', permissionGate(['hr.compensation.view', 'hr.salary.view'], 'all'), async (req, res) => {
  try {
    const canManage = await gateUser(req.session.userId, ['hr.compensation.manage', 'hr.salary.manage'], 'all');
    res.json(await compensation.overview({ canManage, userId: req.session.userId }));
  } catch (err) {
    sendError(err, res);
  }
});

router.put(
  '/compensation/draft',
  permissionGate(['hr.compensation.view', 'hr.compensation.manage', 'hr.salary.manage'], 'all'),
  async (req, res) => {
    try {
      res.json(await compensation.saveDraft(req.body || {}, req.session.userId));
    } catch (err) {
      sendError(err, res);
    }
  }
);

router.post(
  '/compensation/proposals/:id/submit',
  permissionGate(['hr.compensation.view', 'hr.compensation.manage', 'hr.salary.manage'], 'all'),
  async (req, res) => {
    try {
      res.json(await compensation.submitProposal(Number(req.params.id), req.session.userId));
    } catch (err) {
      sendError(err, res);
    }
  }
);

router.post(
  '/compensation/proposals/:id/decide',
  permissionGate(['hr.compensation.view', 'hr.compensation.approve'], 'all'),
  async (req, res) => {
    try {
      res.json(await compensation.decideProposal(Number(req.params.id), req.body || {}, req.session.userId));
    } catch (err) {
      sendError(err, res);
    }
  }
);

router.post(
  '/compensation/proposals/:id/forward',
  permissionGate(['hr.compensation.view', 'hr.compensation.approve'], 'all'),
  async (req, res) => {
    try {
      res.json(await compensation.forwardProposal(Number(req.params.id), req.session.userId));
    } catch (err) {
      sendError(err, res);
    }
  }
);

router.post(
  '/compensation/proposals/:id/return',
  permissionGate(['hr.compensation.view', 'hr.compensation.approve'], 'all'),
  async (req, res) => {
    try {
      res.json(await compensation.returnProposal(Number(req.params.id), req.body?.note, req.session.userId));
    } catch (err) {
      sendError(err, res);
    }
  }
);

module.exports = router;
