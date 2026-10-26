'use strict';

/**
 * Gate 3A.1 — Admin Settings Alignment + Permission Matrix UX Cleanup
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const TAG = '[test:gate3a1-admin-settings-matrix-ux]';
const ROOT = path.join(__dirname, '..');
const ADMIN_HTML = path.join(ROOT, 'frontend', 'public', 'admin.html');
const LOCALES = ['tr', 'en', 'ru', 'uz'];

const SETTINGS_I18N_KEYS = [
  'admin.settings.title',
  'admin.settings.company_info',
  'admin.settings.company_name',
  'admin.settings.company_logo',
  'admin.settings.address',
  'admin.settings.phone',
  'admin.settings.website',
  'admin.settings.country_currency',
  'admin.settings.fx_policy',
  'admin.settings.prefixes',
  'admin.settings.session_ui',
  'admin.settings.readonly_note',
  'admin.settings.edit_later',
  'admin.settings.fx_policy_note',
  'admin.settings.prefix_project',
  'admin.settings.prefix_purchasing',
  'admin.settings.prefix_hr',
  'admin.settings.prefix_accounting',
  'admin.settings.session_timeout',
  'admin.settings.supported_languages',
  'admin.tab.settings'
];

const MATRIX_UX_I18N_KEYS = [
  'admin.permissions.show_technical_matrix',
  'admin.permissions.show_test_roles',
  'admin.permissions.module_filter',
  'admin.permissions.module_filter_all',
  'admin.permissions.only_assigned',
  'admin.permissions.critical_permission',
  'admin.permissions.super_admin_bypass',
  'admin.permissions.matrix_large_screen_note',
  'admin.permissions.tooltip_full_key'
];

const CRITICAL_KEYS = [
  'module.admin',
  'admin.permissions.manage',
  'admin.registry.manage',
  'admin.users.manage',
  'module.core',
  'system.money.manage'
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

  const required = [
    'panel-settings',
    'admin.settings.title',
    'settingsCompanyInfo',
    'settingsCountryCurrency',
    'settingsFxPolicy',
    'settingsPrefixes',
    'settingsSessionUi',
    'moneySettingsPanel',
    'panel-hub',
    'advancedMatrixAccordion',
    'advancedMatrixToggle',
    'advancedMatrixBody',
    'admin.permissions.show_technical_matrix',
    'matrixShowTestRoles',
    'matrixModuleFilter',
    'matrixOnlyAssigned',
    'isTestRoleSlug',
    'CRITICAL_PERMISSION_KEYS',
    'permissionShortLabel',
    'admin.permissions.super_admin_bypass',
    'admin.permissions.tooltip_full_key',
    'fos-matrix-perm-label',
    'fos-matrix-critical-badge',
    'fos-matrix-super-bypass',
    'aria-expanded="false"',
    'advancedMatrixBody" hidden',
    'btnRoleEditMode',
    'matrixConfirmModal',
    'runMatrixDryRun',
    'commitMatrixChanges',
    '!state.dryRun?.result?.allowed'
  ];

  for (const frag of required) {
    if (!html.includes(frag)) {
      fail(`admin.html eksik: ${frag}`);
    }
  }

  const idMatches = html.match(/id="moneySettingsPanel"/g) || [];
  if (idMatches.length !== 1) {
    fail(`moneySettingsPanel id ${idMatches.length} kez (beklenen 1)`);
  } else {
    pass('moneySettingsPanel tek konum (Sistem Ayarları altında)');
  }

  const hubIdx = html.indexOf('panel-hub');
  const settingsIdx = html.indexOf('panel-settings');
  const moneyInHub = html.slice(hubIdx, settingsIdx).includes('moneySettingsPanel');
  if (moneyInHub) {
    fail('moneySettingsPanel hâlâ Genel Bakış (hub) içinde');
  } else {
    pass('Money Settings hub dışında');
  }

  if (!html.includes('settingsCountryCurrency') || !html.includes('admin.settings.country_currency')) {
    fail('Ülke ve Para Ayarları bölümü eksik');
  } else {
    pass('Sistem Ayarları + Ülke ve Para Ayarları yapısı');
  }

  pass('admin.html Gate 3A.1 yapı kontrolleri');
}

function checkLocales() {
  for (const loc of LOCALES) {
    const json = JSON.parse(read(`frontend/public/locales/${loc}.json`));
    const missing = [...SETTINGS_I18N_KEYS, ...MATRIX_UX_I18N_KEYS].filter((k) => !json[k]);
    if (missing.length) {
      fail(`${loc}.json eksik key: ${missing.join(', ')}`);
    } else {
      pass(`${loc}.json Gate 3A.1 keyleri`);
    }
  }
}

function checkCriticalKeysInJs() {
  const html = read('frontend/public/admin.html');
  for (const key of CRITICAL_KEYS) {
    if (!html.includes(`'${key}'`)) {
      fail(`CRITICAL_PERMISSION_KEYS eksik: ${key}`);
    }
  }
  pass('kritik yetki badge keyleri tanımlı');
}

function checkShellCss() {
  const css = read('packages/ui/css/shell.css');
  const required = [
    '.fos-accordion-trigger',
    '.fos-matrix-filters',
    '.fos-matrix-perm-label',
    '.fos-matrix-critical-badge',
    '.fos-matrix-mobile-note',
    '.fos-settings-subsection'
  ];
  for (const sel of required) {
    if (!css.includes(sel)) {
      fail(`shell.css eksik: ${sel}`);
    }
  }
  pass('shell.css Gate 3A.1 stilleri');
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
  checkCriticalKeysInJs();
  checkShellCss();

  runNpmScript('test:gate2b7-matrix-edit-ui');
  runNpmScript('test:gate2c4-registry-toggle-ui');
  runNpmScript('test:gate3a-money-foundation');

  if (failed > 0) {
    console.error(`${TAG} ${failed} hata`);
    process.exit(1);
  }
  console.log(`${TAG} tüm kontroller PASS`);
}

main();
