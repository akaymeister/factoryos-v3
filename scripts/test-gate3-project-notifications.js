'use strict';

/**
 * Gate 3 — Proje oluşturma bildirimi testleri.
 * Önkoşul: npm run dev + db:migrate (core_0011_notifications)
 */
require('dotenv').config();
const { TestHttpClient } = require('./lib/gate2a-http');
const { notifyProjectCreated } = require('../backend/services/notificationService');

const TAG = '[test:gate3-project-notifications]';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

async function main() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const create = await admin.post('/api/projects', {
    projectShortCode: `N${Date.now().toString().slice(-5)}`,
    projectName: 'Bildirim Test Projesi',
    status: 'draft'
  });
  if (!create.ok) {
    fail(`Proje oluşturulamadı: ${create.status}`);
  } else {
    pass('Proje oluşturma başarılı');
  }

  const projectId = create.data?.project?.id;
  const list = await admin.get('/api/notifications');
  if (!list.ok) {
    fail('GET /api/notifications başarısız');
  } else {
    const match = (list.data.notifications || []).find(
      (n) =>
        n.entityType === 'project' &&
        String(n.entityId) === String(projectId) &&
        n.titleI18nKey === 'notifications.new_project.title'
    );
    if (!match) fail('Yeni proje bildirimi listede yok');
    else pass('Proje oluşturulunca bildirim kaydı oluştu');
    if (list.data.unreadCount < 1) fail('Okunmamış sayısı 0');
    else pass(`Badge unreadCount: ${list.data.unreadCount}`);
  }

  const notifications = list.data?.notifications || [];
  const target = notifications.find((n) => String(n.entityId) === String(projectId));
  if (target) {
    const mark = await admin.post(`/api/notifications/${target.id}/read`, {});
    if (!mark.ok) fail('Bildirim okundu işaretlenemedi');
    else if (!mark.data.notification?.isRead) fail('Bildirim isRead güncellenmedi');
    else pass('Tek bildirim okundu yapıldı');
  }

  const create2 = await admin.post('/api/projects', {
    projectShortCode: `B${Date.now().toString().slice(-5)}`,
    projectName: 'İkinci Bildirim Test',
    status: 'draft'
  });
  if (!create2.ok) fail('İkinci proje oluşturulamadı');

  const beforeAll = await admin.get('/api/notifications');
  const markAll = await admin.post('/api/notifications/read-all', {});
  if (!markAll.ok) fail('read-all başarısız');
  else if (markAll.data.unreadCount !== 0) fail('read-all sonrası unreadCount 0 değil');
  else pass('Tümünü okundu işaretle çalışıyor');

  const notifyFail = await notifyProjectCreated(null, null);
  if (notifyFail !== null) fail('notifyProjectCreated null project null dönmeli');
  else pass('Bildirim hatası proje akışını bozmaz (null project)');

  const anon = new TestHttpClient();
  const anonList = await anon.get('/api/notifications');
  if (anonList.status !== 401) fail('Oturumsuz bildirim listesi 401 değil');
  else pass('Oturumsuz 401');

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
