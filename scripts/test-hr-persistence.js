'use strict';

const { TestHttpClient } = require('./lib/gate2a-http');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

(async () => {
  const admin = new TestHttpClient();
  const viewer = new TestHttpClient();
  const adminLogin = await admin.login('admin', '1234');
  assert(adminLogin.status === 200, 'admin login ' + adminLogin.status);
  const viewerLogin = await viewer.login('viewer', '1234');
  assert(viewerLogin.status === 200, 'viewer login ' + viewerLogin.status);

  const denied = await viewer.get('/api/hr/employees');
  assert(denied.status === 403, 'viewer employees expected 403 got ' + denied.status);
  console.log('OK viewer-denied', denied.status, denied.data && denied.data.error);

  const wageDenied = await viewer.post('/api/hr/wage/preview', { wagePlan: 'official-local', officialLocal: 1 });
  assert(wageDenied.status === 403, 'viewer wage expected 403 got ' + wageDenied.status);
  console.log('OK viewer-wage-denied');

  const dept = await admin.post('/api/hr/departments', { name: 'IK Test Departman' });
  assert(dept.status === 201, 'department ' + JSON.stringify(dept.data));
  const pos = await admin.post('/api/hr/positions', { departmentId: dept.data.id, name: 'IK Test Pozisyon' });
  assert(pos.status === 201, 'position ' + JSON.stringify(pos.data));

  const created = await admin.post('/api/hr/employees', {
    fullName: 'IK Kalici Test',
    email: 'ik-test@example.com',
    departmentId: dept.data.id,
    positionId: pos.data.id,
    hireDate: '2026-09-01',
    telegramOn: false,
    nationality: 'UZ'
  });
  assert(created.status === 201, 'create ' + JSON.stringify(created.data));
  const id = created.data.id;
  assert(created.data.telegramOn === false, 'telegram default off');
  console.log('OK employee-created', id, created.data.employeeNo);

  const again = await admin.get('/api/hr/employees/' + id);
  assert(again.status === 200 && again.data.fullName === 'IK Kalici Test', 'reload mismatch');
  assert(again.data.email === 'ik-test@example.com', 'email not persisted');
  console.log('OK employee-reloaded');

  const badMail = await admin.patch('/api/hr/employees/' + id, { email: 'hatali' });
  assert(badMail.status === 400, 'bad email ' + badMail.status);
  console.log('OK email-format-rejected');

  const noExit = await admin.post('/api/hr/employees/' + id + '/deactivate', {});
  assert(noExit.status === 400, 'exit required ' + noExit.status);
  const early = await admin.post('/api/hr/employees/' + id + '/deactivate', { terminationDate: '2026-01-01' });
  assert(early.status === 400, 'exit before hire ' + early.status);
  const still = await admin.get('/api/hr/employees/' + id);
  assert(still.data.employmentStatus === 'active', 'cancel-or-reject changed status');
  console.log('OK exit-validation-keeps-active');

  const projects = await admin.get('/api/projects?status=all');
  const projectId = projects.data && projects.data.projects && projects.data.projects[0] && projects.data.projects[0].id;
  if (!projectId) {
    console.log('BLOCKED attendance-project: no project row');
  } else {
    const missingProject = await admin.post('/api/hr/attendance', {
      employeeId: id, workDate: '2026-09-15', workStatus: 'absent'
    });
    assert(missingProject.status === 400, 'project required ' + missingProject.status);
    const beforeExit = await admin.post('/api/hr/attendance', {
      employeeId: id, workDate: '2026-09-15', projectId, workStatus: 'absent'
    });
    assert(beforeExit.status === 201, 'before exit should save ' + JSON.stringify(beforeExit.data));
    console.log('OK attendance-before-exit', beforeExit.data);
  }

  const deactivated = await admin.post('/api/hr/employees/' + id + '/deactivate', { terminationDate: '2026-10-01' });
  assert(deactivated.status === 200 && deactivated.data.employmentStatus === 'passive', 'deactivate ' + JSON.stringify(deactivated.data));
  console.log('OK deactivated');

  if (projectId) {
    const onExit = await admin.post('/api/hr/attendance', {
      employeeId: id, workDate: '2026-10-01', projectId, workStatus: 'absent'
    });
    assert(onExit.status === 400 && onExit.data.error === 'attendance_on_or_after_exit', JSON.stringify(onExit.data));
    const prior = await admin.get('/api/hr/attendance/monthly?month=2026-09');
    const row = (prior.data.rows || []).find((r) => Number(r.employee_id) === Number(id));
    assert(row, 'prior monthly accrual missing');
    console.log('OK exit-blocks-new-day-keeps-september', row.normal_hours);
  }

  const scope = await admin.get('/api/hr/wage/scope');
  console.log('WAGE_SCOPE', JSON.stringify(scope.data));
  const preview = await admin.post('/api/hr/wage/preview', {
    wagePlan: 'official-local',
    officialLocal: 1000
  });
  if (preview.status === 409 && preview.data.error === 'HR_SYSTEM_FX_MISSING') {
    console.log('BLOCKED cross-currency-preview: system fx missing');
  } else {
    assert(preview.status === 200, 'preview ' + JSON.stringify(preview.data));
    console.log('OK wage-preview', preview.data.plan && preview.data.plan.totalReporting, preview.data.plan && preview.data.plan.reportingCurrency);
  }

  const paid = await admin.post('/api/hr/payroll/2026-09/confirm-paid', {});
  assert(paid.status === 409 && paid.data.error === 'FINANCE_MODULE_MISSING', JSON.stringify(paid.data));
  const adv = await admin.post('/api/hr/payroll/advances/apply', {});
  assert(adv.status === 409 && adv.data.error === 'FINANCE_ADVANCE_SOURCE_MISSING', JSON.stringify(adv.data));
  console.log('OK finance-blocked-no-fake-success');

  console.log('hr persistence checks finished');
})().catch((err) => {
  console.error('FAIL', err.message);
  process.exit(1);
});
