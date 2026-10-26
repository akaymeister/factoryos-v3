'use strict';

/**
 * Gate 3 — Proje çekirdeği foundation testleri.
 * Önkoşul: npm run db:migrate && npm run modules:register -- --module=projects && npm run dev
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { TestHttpClient } = require('./lib/gate2a-http');
const {
  buildProjectCode,
  formatAutoNumber,
  previewProjectCode,
  getSystemProjectPrefix
} = require('../backend/services/projectService');

const TAG = '[test:gate3-projects-foundation]';
const PROJECTS_HTML = path.join(__dirname, '..', 'frontend', 'public', 'projects.html');
const LOCALES = ['tr', 'en', 'ru', 'uz'];
const PROJECT_I18N_KEYS = [
  'module.projects.name',
  'page.projects.list',
  'projects.new',
  'projects.remove',
  'projects.field.code',
  'projects.field.prefix',
  'projects.field.short_code',
  'projects.field.name',
  'projects.status.draft',
  'projects.status.active',
  'projects.code.preview',
  'projects.prefix.system_hint'
];
let failed = 0;
const createdIds = [];
let systemPrefix = 'PRJ';

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function nowParts() {
  const d = new Date();
  return {
    mm: String(d.getMonth() + 1).padStart(2, '0'),
    yy: String(d.getFullYear()).slice(-2)
  };
}

function expectCodeFormat(code, { prefix, auto, short }) {
  const { mm, yy } = nowParts();
  const expected = `${prefix}-${auto}${mm}${yy}-${short}`;
  if (code !== expected) {
    fail(`Beklenen kod ${expected}, alınan ${code}`);
    return false;
  }
  return true;
}

function maxAutoForPrefix(projects, prefix) {
  const nums = (projects || [])
    .filter((p) => p.projectPrefix === prefix)
    .map((p) => Number(p.projectAutoNumber) || 0);
  return nums.length ? Math.max(...nums) : 0;
}

function checkLocales() {
  for (const loc of LOCALES) {
    const json = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'frontend', 'public', 'locales', `${loc}.json`), 'utf8')
    );
    for (const key of PROJECT_I18N_KEYS) {
      if (!json[key]) {
        fail(`${loc}.json eksik key: ${key}`);
        return;
      }
    }
  }
  pass('TR/UZ/RU/EN proje i18n keyleri mevcut');
}

function checkProjectsHtml() {
  const html = fs.readFileSync(PROJECTS_HTML, 'utf8');
  const required = [
    'panel-list',
    '/api/projects',
    'btnNewProject',
    'entityEditModal',
    'projectStatusFilter',
    'data-project-archive',
    'projPrefixSystem',
    'projShortCode',
    'projCodePreview',
    'projCodeReadonly',
    '/api/projects/meta/code-prefix'
  ];
  for (const frag of required) {
    if (!html.includes(frag)) {
      fail(`projects.html eksik: ${frag}`);
      return;
    }
  }
  if (html.includes('id="projPrefix"')) {
    fail('projects.html hâlâ manuel proje ön eki alanı içeriyor');
    return;
  }
  pass('projects.html sistem ön eki + kısa kod formu');
}

async function checkCodeHelpers() {
  systemPrefix = await getSystemProjectPrefix();
  const preview = await previewProjectCode('mr');
  const { mm, yy } = nowParts();
  if (preview.preview !== `${systemPrefix}-000?${mm}${yy}-MR`) {
    fail(`previewProjectCode beklenmeyen: ${preview.preview}`);
  } else {
    pass('previewProjectCode sistem ön eki ile çalışıyor');
  }

  const code = buildProjectCode(systemPrefix, formatAutoNumber(1), mm, yy, 'MR');
  if (code !== `${systemPrefix}-0001${mm}${yy}-MR`) {
    fail(`buildProjectCode beklenmeyen: ${code}`);
  } else {
    pass('buildProjectCode çalışıyor');
  }
}

async function main() {
  checkLocales();
  checkProjectsHtml();
  await checkCodeHelpers();

  const admin = new TestHttpClient();
  const viewer = new TestHttpClient();
  await admin.login('admin', '1234');
  await viewer.login('viewer', '1234');

  const navAdmin = await admin.get('/api/nav');
  if (!navAdmin.ok) fail('admin nav alınamadı');
  else {
    const hasProjects = (navAdmin.data.items || []).some((i) => i.path === 'projects.html');
    if (!hasProjects) fail('Nav içinde projects.html yok (modules:register gerekli)');
    else pass('Nav projects modülünü gösteriyor');
  }

  const metaPrefix = await admin.get('/api/projects/meta/code-prefix');
  if (!metaPrefix.ok || !metaPrefix.data.projectPrefix) fail('meta/code-prefix başarısız');
  else {
    systemPrefix = metaPrefix.data.projectPrefix.toUpperCase();
    pass(`Sistem proje ön eki: ${systemPrefix}`);
  }

  const previewApi = await admin.get('/api/projects/preview-code?projectShortCode=mr');
  if (!previewApi.ok || !previewApi.data.preview) fail('preview-code başarısız');
  else pass(`preview-code: ${previewApi.data.preview}`);

  const manualPrefixReject = await admin.post('/api/projects', {
    projectPrefix: 'BTK',
    projectShortCode: 'X',
    projectName: 'Manuel Prefix Denemesi',
    status: 'draft'
  });
  if (manualPrefixReject.status !== 400) {
    fail('Manuel projectPrefix gönderimi engellenmedi');
  } else {
    pass('Manuel projectPrefix engellendi');
  }

  const manualCodeReject = await admin.post('/api/projects', {
    projectCode: 'PRJ-MANUAL-001',
    projectShortCode: 'X',
    projectName: 'Manuel Kod Denemesi',
    status: 'draft'
  });
  if (manualCodeReject.status !== 400) {
    fail('Manuel project_code gönderimi engellenmedi');
  } else {
    pass('Manuel project_code engellendi');
  }

  const missingShort = await admin.post('/api/projects', {
    projectName: 'Eksik Kısa Kod',
    status: 'draft'
  });
  if (missingShort.status !== 400) fail('Boş kısa kod engellenmedi');
  else pass('Boş kısa kod engellendi');

  const allBefore = await admin.get('/api/projects?status=all');
  const existing = allBefore.data?.projects || [];
  const base = maxAutoForPrefix(existing, systemPrefix);

  const sharedCustomer = await admin.post('/api/companies', {
    name: 'Gate3 Müşteri',
    isCustomer: true
  });
  const customerPartyId = sharedCustomer.data?.company?.id;
  if (!customerPartyId) fail(`Ortak müşteri oluşturulamadı: ${sharedCustomer.status}`);
  else pass('Ortak müşteri kaydı açıldı');

  const create1 = await admin.post('/api/projects', {
    projectShortCode: 'mr',
    projectName: 'Format Test MR',
    customerPartyId,
    status: 'draft'
  });
  if (!create1.ok) {
    fail(`Proje 1 oluşturulamadı: ${create1.status} ${create1.data?.message || ''}`);
  } else {
    createdIds.push(create1.data.project.id);
  }

  const p1 = create1.data?.project;
  if (p1) {
    const auto1 = formatAutoNumber(base + 1);
    if (!expectCodeFormat(p1.projectCode, { prefix: systemPrefix, auto: auto1, short: 'MR' })) {
      /* fail logged */
    } else {
      pass(`Kod formatı 1: ${p1.projectCode}`);
    }
    if (p1.projectPrefix !== systemPrefix || p1.projectShortCode !== 'MR' || p1.projectAutoNumber !== auto1) {
      fail('Proje 1 kod bileşenleri eksik/yanlış');
    } else {
      pass('Proje 1 sistem ön eki + bileşenler doğru');
    }
  }

  const create2 = await admin.post('/api/projects', {
    projectShortCode: 'hotel',
    projectName: 'Format Test Hotel',
    customerPartyId,
    status: 'draft'
  });
  if (!create2.ok) fail(`Proje 2 oluşturulamadı: ${create2.status}`);
  else {
    createdIds.push(create2.data.project.id);
    const p2 = create2.data.project;
    const auto2 = formatAutoNumber(base + 2);
    if (expectCodeFormat(p2.projectCode, { prefix: systemPrefix, auto: auto2, short: 'HOTEL' })) {
      pass(`Kod formatı 2: ${p2.projectCode}`);
    }
    if (p2.projectPrefix !== systemPrefix) fail('Proje 2 sistem ön eki kullanmadı');
    else pass('Tüm yeni projeler sistem ön ekini kullanıyor');
  }

  if (createdIds[0]) {
    const dupShort = await admin.post('/api/projects', {
      projectShortCode: 'mr',
      projectName: 'Tekrar MR',
      customerPartyId,
      status: 'draft'
    });
    if (!dupShort.ok) fail('Aynı prefix ile farklı sıra üretilemedi');
    else if (dupShort.data.project.projectAutoNumber !== formatAutoNumber(base + 3)) {
      fail(`Beklenen sıra ${formatAutoNumber(base + 3)}, alınan ${dupShort.data.project.projectAutoNumber}`);
    } else {
      pass('Sistem ön eki bazlı sıra artışı çalışıyor');
      createdIds.push(dupShort.data.project.id);
    }
  }

  if (createdIds[0]) {
    const patch = await admin.patch(`/api/projects/${createdIds[0]}`, {
      projectName: 'Format Test Güncellendi',
      reason: 'Gate3 proje kod formatı test güncellemesi'
    });
    if (!patch.ok) fail('Proje düzenlenemedi');
    else pass('Proje düzenlendi');

    const codeChange = await admin.patch(`/api/projects/${createdIds[0]}`, {
      projectCode: 'PRJ-99999999-ZZZ',
      projectName: 'Kod Değiştirme',
      reason: 'Gate3 proje kodu değiştirme denemesi'
    });
    if (codeChange.status !== 400) fail('Proje kodu değişikliği engellenmedi');
    else pass('Proje kodu readonly (update)');

    const archiveNoReason = await admin.post(`/api/projects/${createdIds[0]}/archive`, {});
    if (archiveNoReason.status !== 400) fail('Gerekçesiz arşiv engellenmedi');
    else pass('Gerekçesiz kaldırma engellendi');

    const archive = await admin.post(`/api/projects/${createdIds[0]}/archive`, {
      reason: 'Gate3 proje kod formatı test arşivi'
    });
    if (!archive.ok) fail('Proje arşivlenemedi');
    else pass('Proje arşivlendi (soft archive)');

    const reuseArchived = await admin.post('/api/projects', {
      projectShortCode: 'mr',
      projectName: 'Arşiv Sonrası MR',
      customerPartyId,
      status: 'draft'
    });
    if (!reuseArchived.ok) fail('Arşiv sonrası yeni proje oluşturulamadı');
    else if (reuseArchived.data.project.projectAutoNumber === p1?.projectAutoNumber) {
      fail('Arşiv sonrası sıra tekrarlanmadı / yanlış');
    } else {
      pass('Arşiv sonrası prefix sırası devam ediyor');
      createdIds.push(reuseArchived.data.project.id);
    }
  }

  const filterArchived = await admin.get('/api/projects?status=archived');
  if (!filterArchived.ok) fail('Arşiv filtresi başarısız');
  else {
    const found = (filterArchived.data.projects || []).some((p) => p.id === createdIds[0]);
    if (createdIds[0] && !found) fail('Arşivlenen proje filtrede görünmüyor');
    else pass('Arşiv filtresi çalışıyor');
  }

  const viewerCreate = await viewer.post('/api/projects', {
    projectShortCode: 'X',
    projectName: 'Yetkisiz',
    status: 'draft'
  });
  if (viewerCreate.status !== 403) fail('Yetkisiz kullanıcı create yapabildi');
  else pass('Yetkisiz kullanıcı create yapamıyor');

  const stockLeak = fs.readFileSync(
    path.join(__dirname, '..', 'backend', 'services', 'projectService.js'),
    'utf8'
  );
  if (/stock_movements|stock_module/i.test(stockLeak)) {
    fail('projectService stok modülü kodu içeriyor');
  } else {
    pass('Stok modülü kodu yazılmadı');
  }

  if (failed) {
    console.error(`${TAG} ${failed} kontrol başarısız`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
