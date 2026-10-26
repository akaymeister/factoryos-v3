'use strict';

/**
 * Gate 3A.1B — Permission Assignment UX Redesign
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const TAG = '[test:gate3a1b-permission-assignment-ux]';
const ROOT = path.join(__dirname, '..');
const LOCALES = ['tr', 'en', 'ru', 'uz'];

const ASSIGNMENT_I18N_KEYS = [
  'admin.permissions.assignment_title',
  'admin.permissions.target_type',
  'admin.permissions.target_role',
  'admin.permissions.target_position',
  'admin.permissions.select_role',
  'admin.permissions.select_position',
  'admin.permissions.search_target',
  'admin.permissions.permission_groups',
  'admin.permissions.technical_key',
  'admin.permissions.show_technical_matrix',
  'admin.permissions.hide_technical_matrix',
  'admin.permissions.user_exceptions_later',
  'admin.permissions.daily_assignment_view',
  'admin.permissions.critical',
  'admin.permissions.admin_access',
  'admin.permissions.system_risk',
  'admin.permissions.no_target_selected',
  'admin.permissions.select_target_hint',
  'admin.permissions.group_admin_panel',
  'admin.permissions.group_user_management',
  'admin.permissions.group_permission_management',
  'admin.permissions.group_registry',
  'admin.permissions.group_system_settings',
  'admin.permissions.group_backup',
  'admin.permissions.group_migration',
  'admin.permissions.group_core',
  'admin.permissions.group_money',
  'admin.perm_label.admin_backup_manage',
  'admin.perm_label.admin_permissions_manage',
  'admin.perm_label.system_money_view'
];

let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function checkAdminHtml() {
  const html = read('frontend/public/admin.html');
  const labelsJs = read('packages/ui/js/permission-labels.js');

  const required = [
    'permissionAssignmentPanel',
    'assignmentTargetType',
    'assignmentTargetSelect',
    'assignmentTargetSearch',
    'assignmentChecklist',
    'assignmentShowTestRoles',
    'assignmentDetail',
    'admin.permissions.user_exceptions_later',
    'fos-perm-check-tech',
    'fos-perm-check-label',
    'admin.permissions.daily_assignment_view',
    'admin.permissions.show_technical_matrix',
    'advancedMatrixAccordion',
    'advancedMatrixBody" hidden',
    'runAssignmentDryRun',
    'commitMatrixChanges',
    '/permissions/dry-run',
    'PERMISSION_LABEL_KEYS',
    'admin.perm_label.admin_backup_manage',
    'getPermissionLabel',
    'buildChecklistGroups',
    'fos-perm-check-badge'
  ];

  for (const frag of required) {
    if (frag === 'PERMISSION_LABEL_KEYS') {
      if (!labelsJs.includes('PERMISSION_LABEL_KEYS')) fail('permission-labels.js eksik: PERMISSION_LABEL_KEYS');
      continue;
    }
    if (!html.includes(frag) && !labelsJs.includes(frag)) {
      fail(`eksik: ${frag}`);
    }
  }

  if (labelsJs.includes("'admin.backup.manage': 'admin.perm_label.admin_backup_manage'")) {
    pass('admin.backup.manage label map tanımlı');
  } else {
    fail('admin.backup.manage label map eksik');
  }

  const checklistRender = html.includes('fos-perm-check-label') && html.includes('fos-perm-check-tech');
  if (!checklistRender) {
    fail('checklist label + technical key yapısı eksik');
  } else {
    pass('dikey checklist label / technical key yapısı');
  }

  if (html.includes('>backup.manage<') && html.includes('fos-perm-check-label">${p.key}')) {
    fail('backup.manage ham başlık olarak checklist label içinde');
  } else {
    pass('backup.manage ham ana label değil');
  }

  pass('admin.html assignment UX yapısı');
}

function checkLocales() {
  for (const loc of LOCALES) {
    const json = JSON.parse(read(`frontend/public/locales/${loc}.json`));
    const missing = ASSIGNMENT_I18N_KEYS.filter((k) => !json[k]);
    if (missing.length) {
      fail(`${loc}.json eksik key: ${missing.join(', ')}`);
    } else {
      pass(`${loc}.json Gate 3A.1B keyleri`);
    }
  }
}

function checkCss() {
  const css = read('packages/ui/css/shell.css');
  for (const sel of ['.fos-perm-checklist', '.fos-perm-check-tech', '.fos-assignment-toolbar']) {
    if (!css.includes(sel)) fail(`shell.css eksik: ${sel}`);
  }
  pass('shell.css assignment stilleri');
}

function runNpmScript(name) {
  const result = spawnSync('npm', ['run', name], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: 'pipe',
    shell: true,
    env: process.env
  });
  const out = `${result.stdout || ''}${result.stderr || ''}`;
  const successMarkers = ['Tüm kontroller geçti', 'tüm kontroller PASS', 'Tüm kontroller geçti.'];
  const hasSuccess = successMarkers.some((m) => out.includes(m));
  const hasFail = /\bFAIL:/.test(out);
  if ((result.status === 0 || hasSuccess) && !hasFail) {
    pass(`${name} regresyon PASS`);
    return true;
  }
  fail(`${name} exit ${result.status ?? 'unknown'}`);
  if (out.trim()) console.error(out.trim().slice(-2000));
  return false;
}

function main() {
  checkAdminHtml();
  checkLocales();
  checkCss();

  runNpmScript('test:gate2b7-matrix-edit-ui');
  runNpmScript('test:gate3a1-admin-settings-matrix-ux');
  runNpmScript('test:gate3a-money-foundation');
  runNpmScript('test:gate2c4-registry-toggle-ui');

  if (failed > 0) {
    console.error(`${TAG} ${failed} hata`);
    process.exit(1);
  }
  console.log(`${TAG} tüm kontroller PASS`);
}

main();
