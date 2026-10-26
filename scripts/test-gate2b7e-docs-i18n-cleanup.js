'use strict';

/**
 * Gate 2B.7E — README + docs/v3-spec + registry table i18n temizlik doğrulaması.
 */
const fs = require('fs');
const path = require('path');

const TAG = '[test:gate2b7e-docs-i18n-cleanup]';
const ROOT = path.join(__dirname, '..');
const LOCALES = ['tr', 'en', 'ru', 'uz'];
const TABLE_KEYS = [
  'admin.table.id',
  'admin.table.name',
  'admin.table.slug',
  'admin.table.status',
  'admin.table.actions',
  'admin.table.module',
  'admin.table.visible',
  'admin.table.active',
  'admin.table.key',
  'admin.table.time',
  'admin.table.user',
  'admin.table.action',
  'admin.table.summary'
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

function checkReadmeGateStatus(readme) {
  const hasGate2C4 =
    /Gate\s*2C\.4/i.test(readme) && (/PASS/i.test(readme) || readme.includes('registry toggle'));
  const hasGate3A =
    /Gate\s*3A/i.test(readme) ||
    (/Money Foundation/i.test(readme) && /PASS/i.test(readme));

  if (hasGate2C4 || hasGate3A) {
    pass('README güncel gate durumu (Gate 2C.4 veya Gate 3A)');
    return;
  }

  if (readme.includes('Gate 2B.7D')) {
    pass('README Gate 2B.7D (geçmiş faz — güncel 2C.4/3A notu önerilir)');
    return;
  }

  fail('README güncel gate durumu yok (Gate 2C.4 PASS veya Gate 3A PASS bekleniyor)');
}

function checkReadmeForwardGate(readme) {
  if (/Gate\s*3/i.test(readme) || /Gate\s*2C/i.test(readme)) {
    pass('README gate ilerleme notu (Gate 2C / Gate 3)');
    return;
  }
  fail('README gate ilerleme notu yok (Gate 2C veya Gate 3)');
}

function countRefreshNavExports(content) {
  const matches = content.match(/export async function refreshNav/g);
  return matches ? matches.length : 0;
}

function checkRefreshNavGuard(rel) {
  const content = read(rel);
  const count = countRefreshNavExports(content);
  if (count !== 1) {
    fail(`${rel}: export async function refreshNav ${count} kez (beklenen 1)`);
  } else {
    pass(`${rel}: refreshNav tek export`);
  }
}

function main() {
  const readme = read('README.md');

  checkReadmeGateStatus(readme);

  if (!readme.includes('3001')) {
    fail('README port 3001 notu yok');
  } else {
    pass('README port 3001 notu');
  }

  checkReadmeForwardGate(readme);

  const v3specReadme = read('docs/v3-spec/README.md');
  if (!v3specReadme.includes('Full snapshot pending') && !v3specReadme.includes('full snapshot pending')) {
    fail('docs/v3-spec/README full snapshot pending notu yok');
  } else {
    pass('docs/v3-spec README snapshot notu');
  }

  if (!v3specReadme.includes('davranış') && !v3specReadme.includes('Taşınmaz')) {
    fail('docs/v3-spec README V2 referans politikası eksik');
  } else {
    pass('docs/v3-spec README V2 politika');
  }

  const adminHtml = read('frontend/public/admin.html');
  const requiredAdminRefs = [
    'data-i18n="admin.table.key"',
    'data-i18n="admin.table.module"',
    'data-i18n="admin.table.active"',
    'data-i18n="admin.table.slug"',
    'data-i18n="admin.table.actions"',
    'data-i18n="admin.table.time"',
    "t('admin.table.key')"
  ];

  for (const frag of requiredAdminRefs) {
    if (!adminHtml.includes(frag)) {
      fail(`admin.html eksik: ${frag}`);
    }
  }
  pass('admin.html table header i18n referansları');

  for (const locale of LOCALES) {
    const file = `frontend/public/locales/${locale}.json`;
    const json = JSON.parse(read(file));
    const missing = TABLE_KEYS.filter((k) => json[k] == null);
    if (missing.length) {
      fail(`${locale}.json eksik key: ${missing.join(', ')}`);
    } else {
      pass(`${locale}.json admin.table.* keyleri`);
    }
  }

  const audit = read('docs/gate2/spec-alignment-audit-after-gate2b7c.md');
  if (!audit.includes('Gate 2B.7D') || !audit.includes('2B.7E')) {
    fail('spec-alignment-audit Gate 2B.7D/2B.7E notu yok');
  } else {
    pass('spec-alignment-audit Gate 2B.7D/2B.7E notu');
  }

  checkRefreshNavGuard('packages/ui/js/app-shell.js');
  checkRefreshNavGuard('node_modules/@factoryos/ui/js/app-shell.js');

  if (failed > 0) {
    console.error(`${TAG} ${failed} hata`);
    process.exit(1);
  }
  console.log(`${TAG} tüm kontroller PASS`);
}

main();
