'use strict';

/**
 * Gate 3E — Uzaktan erişim runtime (Cloudflare quick tunnel) testleri.
 * Önkoşul: npm run dev (port 3001)
 * Mock için: REMOTE_ACCESS_MOCK=1 ile sunucuyu başlatın.
 */
require('dotenv').config();
const {
  parseTryCloudflareUrl,
  resetStateForTests
} = require('../backend/services/remoteAccessRuntimeService');
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate3e-remote-access]';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

async function main() {
  const url = parseTryCloudflareUrl('INF | https://abc-test.trycloudflare.com\n');
  if (url !== 'https://abc-test.trycloudflare.com') {
    fail('parseTryCloudflareUrl URL yakalayamadı');
  } else {
    pass('trycloudflare.com URL regex çalışıyor');
  }

  const admin = new TestHttpClient();
  const viewer = new TestHttpClient();

  await admin.login('admin', '1234');
  await viewer.login('viewer', '1234');

  const statusClosed = await admin.get('/api/admin/remote-access/status');
  if (statusClosed.status !== 200) {
    fail(`GET status HTTP ${statusClosed.status}`);
  } else if (!['closed', 'error'].includes(statusClosed.data?.status)) {
    fail(`Beklenen kapalı durum, gelen: ${statusClosed.data?.status}`);
  } else {
    pass('GET status kapalı/hazır dönüyor');
  }

  const viewerStart = await viewer.post('/api/admin/remote-access/start', {});
  if (viewerStart.status !== 403) {
    fail(`viewer start beklenen 403, gelen ${viewerStart.status}`);
  } else {
    pass('Yetkisiz kullanıcı start yapamıyor (403)');
  }

  const mockEnabled = process.env.REMOTE_ACCESS_MOCK === '1' || process.env.REMOTE_ACCESS_MOCK === 'true';

  if (mockEnabled) {
    const start = await admin.post('/api/admin/remote-access/start', {});
    if (start.status !== 200 || start.data?.status !== 'active') {
      fail(`mock start başarısız: ${start.status} ${JSON.stringify(start.data)}`);
    } else if (!String(start.data?.url || '').includes('trycloudflare.com')) {
      fail('mock start URL trycloudflare içermiyor');
    } else if (start.data?.tunnelHealthOk !== true || start.data?.localHealthOk !== true) {
      fail('mock start health doğrulanmadan active oldu');
    } else {
      pass('mock start active + health doğrulandı');
    }

    const test = await admin.post('/api/admin/remote-access/test', {});
    if (test.status !== 200 || !test.data?.testOk) {
      fail('test endpoint başarısız');
    } else {
      pass('Bağlantıyı Test Et endpoint çalışıyor');
    }

    const dup = await admin.post('/api/admin/remote-access/start', {});
    if (dup.status !== 409) {
      fail(`ikinci start beklenen 409, gelen ${dup.status}`);
    } else {
      pass('Aktifken ikinci start engelleniyor (409)');
    }

    const stop = await admin.post('/api/admin/remote-access/stop', {});
    if (stop.status !== 200) {
      fail(`stop başarısız: ${stop.status}`);
    } else {
      pass('stop sonrası kapatma çalışıyor');
    }

    const stopAgain = await admin.post('/api/admin/remote-access/stop', {});
    if (stopAgain.status !== 200) {
      fail(`kapalıyken stop beklenen 200, gelen ${stopAgain.status}`);
    } else {
      pass('Kapalıyken stop no-op (200)');
    }

    const logs = await admin.get('/api/admin/activity-logs?limit=10');
    const actions = (logs.data?.logs || []).map((l) => l.action);
    if (!actions.includes('REMOTE_ACCESS_STARTED') || !actions.includes('REMOTE_ACCESS_STOPPED')) {
      fail('audit REMOTE_ACCESS_STARTED/STOPPED eksik');
    } else {
      pass('Audit kayıtları oluştu');
    }
  } else {
    const start = await admin.post('/api/admin/remote-access/start', {});
    if (start.status === 503 && String(start.data?.message || '').toLowerCase().includes('cloudflared')) {
      pass('cloudflared yoksa kullanıcı dostu hata (503)');
    } else if (start.status === 200 && start.data?.status === 'active') {
      if (start.data?.tunnelHealthOk !== true) {
        fail('tunnel health doğrulanmadan active oldu');
      } else {
        pass('Gerçek cloudflared ile start + tunnel health başarılı');
      }
      const loginPage = await fetch(start.data.url + '/login.html');
      if (!loginPage.ok) {
        fail(`tunnel login.html HTTP ${loginPage.status}`);
      } else {
        pass('Tunnel linkinden login sayfası açılıyor');
      }
      await admin.post('/api/admin/remote-access/stop', {});
    } else {
      fail(`start beklenmeyen yanıt: ${start.status} ${start.data?.message || ''}`);
    }
  }

  resetStateForTests();

  if (failed > 0) {
    console.error(`${TAG} ${failed} hata`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti`);
}

main().catch((err) => {
  console.error(TAG, err);
  process.exit(1);
});
