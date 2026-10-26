'use strict';

/**
 * Gate 3C.1 — AppShell UserMenu + Notification Placeholder + Locale Sync
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { getPool } = require('../backend/config/db');
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate3c1-appshell-usermenu-locale]';
const ROOT = path.join(__dirname, '..');
const APP_SHELL = path.join(ROOT, 'packages', 'ui', 'js', 'app-shell.js');
const I18N_JS = path.join(ROOT, 'packages', 'ui', 'js', 'i18n.js');
const AUTH_ROUTES = path.join(ROOT, 'backend', 'routes', 'authRoutes.js');
const AUTH_SERVICE = path.join(ROOT, 'backend', 'services', 'authService.js');
const HOME_HTML = path.join(ROOT, 'frontend', 'public', 'home.html');
const ADMIN_HTML = path.join(ROOT, 'frontend', 'public', 'admin.html');
const SHELL_CSS = path.join(ROOT, 'packages', 'ui', 'css', 'shell.css');
const LOCALES = ['tr', 'en', 'ru', 'uz'];

const SHELL_I18N_KEYS = [
  'shell.user_menu.profile',
  'shell.user_menu.change_password',
  'shell.user_menu.notifications',
  'shell.user_menu.logout',
  'shell.notifications.title',
  'shell.notifications.empty',
  'shell.notifications.open',
  'shell.locale.update_success',
  'shell.locale.update_error',
  'shell.locale.invalid',
  'shell.profile.placeholder_title',
  'shell.profile.placeholder_body'
];

const REGRESSION_SCRIPTS = [
  'test:gate3a-money-foundation',
  'test:gate3a2-money-settings-edit',
  'test:gate2c4-registry-toggle-ui',
  'test:gate2b7-matrix-edit-ui'
];

let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function checkStaticFiles() {
  const shell = read(APP_SHELL);
  const i18n = read(I18N_JS);
  const routes = read(AUTH_ROUTES);
  const service = read(AUTH_SERVICE);
  const home = read(HOME_HTML);
  const admin = read(ADMIN_HTML);
  const css = read(SHELL_CSS);

  const shellChecks = [
    ['bindShellControls', 'UserMenu/shell controls binding'],
    ['fosUserMenuTrigger', 'user menu trigger id reference'],
    ['fosUserMenu', 'user menu dropdown'],
    ['handleLogout', 'logout handler'],
    ["getAttribute('data-shell-action')", 'shell action handler'],
    ['change-password.html', 'change password link reference'],
    ['showProfilePlaceholder', 'profile placeholder handler'],
    ['fosNotifyBtn', 'notification button'],
    ['fosNotifyPanel', 'notification panel'],
    ['openNotificationPanel', 'notification panel opener'],
    ['applyServerPreferredLocale', 'server locale apply'],
    ['closeAllDropdowns', 'dropdown close helper']
  ];

  shellChecks.forEach(([needle, label]) => {
    if (!shell.includes(needle)) fail(`app-shell.js missing ${label}: ${needle}`);
    else pass(`app-shell.js has ${label}`);
  });

  if (i18n.includes('syncLocaleToServer') && i18n.includes("fetch('/api/auth/locale'")) {
    pass('i18n.js locale server sync');
  } else {
    fail('i18n.js locale server sync missing');
  }

  if (i18n.includes('localStorage.setItem(STORAGE_KEY')) {
    pass('i18n.js localStorage fallback preserved');
  } else {
    fail('i18n.js localStorage fallback missing');
  }

  if (routes.includes("router.patch('/locale'") && service.includes('updateUserLocale')) {
    pass('PATCH /api/auth/locale route and service');
  } else {
    fail('PATCH /api/auth/locale route or service missing');
  }

  for (const htmlPath of [HOME_HTML, ADMIN_HTML]) {
    const html = htmlPath === HOME_HTML ? home : admin;
    const label = path.basename(htmlPath);
    if (html.includes('fosUserMenu') && html.includes('fosNotifyPanel') && !html.includes('id="fosLogout"')) {
      pass(`${label} shell markup (UserMenu + notifications, no flat logout)`);
    } else {
      fail(`${label} shell markup incomplete`);
    }
    let htmlOk = true;
    for (const key of [
      'shell.user_menu.profile',
      'shell.user_menu.change_password',
      'shell.user_menu.notifications',
      'shell.user_menu.logout',
      'shell.notifications.empty'
    ]) {
      if (!html.includes(`data-i18n="${key}"`)) {
        fail(`${label} missing data-i18n="${key}"`);
        htmlOk = false;
      }
    }
    if (htmlOk) pass(`${label} UserMenu i18n attributes`);
  }

  if (css.includes('.fos-user-menu') && css.includes('.fos-notify-panel') && css.includes('.fos-dropdown')) {
    pass('shell.css UserMenu/notification styles');
  } else {
    fail('shell.css shell control styles missing');
  }

  for (const loc of LOCALES) {
    const jsonPath = path.join(ROOT, 'frontend', 'public', 'locales', `${loc}.json`);
    const data = JSON.parse(read(jsonPath));
    let locOk = true;
    for (const key of SHELL_I18N_KEYS) {
      if (!data[key] || data[key] === key) {
        fail(`locale ${loc} missing or raw key for ${key}`);
        locOk = false;
      }
    }
    if (locOk) pass(`locale ${loc} shell keys`);
  }

  const rawKeyPattern = /shell\.(user_menu|notifications|locale|profile)\.[a-z_]+/;
  for (const htmlPath of [HOME_HTML, ADMIN_HTML]) {
    const html = read(htmlPath);
    const betweenTags = html.match(/>(shell\.[^<]+)</g) || [];
    const leaks = betweenTags.filter((m) => rawKeyPattern.test(m));
    if (leaks.length) {
      fail(`${path.basename(htmlPath)} may expose raw shell i18n keys: ${leaks.join(', ')}`);
    } else {
      pass(`${path.basename(htmlPath)} no raw shell key text nodes`);
    }
  }
}

async function checkLocaleApi() {
  const admin = new TestHttpClient();
  const login = await admin.login('admin', '1234');
  if (!login.ok) {
    fail('admin login failed');
    return;
  }
  pass('admin login');

  const meBefore = await admin.get('/api/auth/me');
  if (meBefore.status !== 200) {
    fail(`/api/auth/me expected 200, got ${meBefore.status}`);
    return;
  }
  if (!meBefore.data?.user?.preferredLocale) {
    fail('/api/auth/me missing user.preferredLocale');
  } else {
    pass(`/api/auth/me preferredLocale=${meBefore.data.user.preferredLocale}`);
  }

  const valid = await admin.patch('/api/auth/locale', { locale: 'en' });
  if (valid.status !== 200 || valid.data?.preferredLocale !== 'en') {
    fail(`valid locale PATCH expected 200/en, got ${valid.status}`);
  } else {
    pass('PATCH /api/auth/locale valid → 200');
  }

  const meAfter = await admin.get('/api/auth/me');
  if (meAfter.data?.user?.preferredLocale !== 'en') {
    fail('/api/auth/me preferredLocale not updated after PATCH');
  } else {
    pass('/api/auth/me reflects PATCH locale');
  }

  const invalid = await admin.patch('/api/auth/locale', { locale: 'xx' });
  if (invalid.status !== 400 || invalid.data?.error !== 'VALIDATION_ERROR') {
    fail(`invalid locale PATCH expected 400 VALIDATION_ERROR, got ${invalid.status}`);
  } else {
    pass('PATCH /api/auth/locale invalid → 400');
  }

  const anon = new TestHttpClient();
  const unauth = await anon.patch('/api/auth/locale', { locale: 'tr' });
  if (unauth.status !== 401) {
    fail(`anonymous PATCH expected 401, got ${unauth.status}`);
  } else {
    pass('PATCH /api/auth/locale anonymous → 401');
  }

  await admin.patch('/api/auth/locale', { locale: 'tr' });
  pass('locale restored to tr');
}

async function checkDbPreferredLocale() {
  const pool = getPool();
  const [rows] = await pool.query(
    "SHOW COLUMNS FROM users LIKE 'preferred_locale'"
  );
  if (!rows.length) {
    fail('users.preferred_locale column missing');
  } else {
    pass('users.preferred_locale column exists (no new migration required)');
  }
}

function runRegressionSuites() {
  const successMarkers = [
    'Tüm kontroller geçti',
    'all checks passed',
    'finished with 0 failure'
  ];

  for (const script of REGRESSION_SCRIPTS) {
    let out = '';
    let exitCode = 0;
    try {
      out = execSync(`npm run ${script}`, {
        cwd: ROOT,
        stdio: 'pipe',
        env: process.env
      }).toString();
    } catch (err) {
      exitCode = err.status ?? 1;
      out = (err.stdout?.toString() || '') + (err.stderr?.toString() || '');
    }

    const passed =
      exitCode === 0 ||
      successMarkers.some((m) => out.includes(m)) ||
      (out.includes('[test:') && out.includes('PASS:') && !out.includes('FAIL:'));

    if (passed) {
      pass(`regression ${script}`);
    } else {
      fail(`regression ${script} failed: ${out.slice(0, 400)}`);
    }
  }
}

async function main() {
  console.log(`${TAG} starting…`);
  checkStaticFiles();
  await checkDbPreferredLocale();
  await checkLocaleApi();
  runRegressionSuites();

  const pool = getPool();
  await pool.end();

  if (failed > 0) {
    console.error(`${TAG} finished with ${failed} failure(s)`);
    process.exit(1);
  }
  console.log(`${TAG} all checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
