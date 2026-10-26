'use strict';

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const https = require('https');
const { Resolver } = require('dns').promises;
const env = require('../config/env');
const { logActivity } = require('./activityLogService');

const URL_REGEX = /(https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com)/;
const START_TIMEOUT_MS = 60_000;
const TUNNEL_HEALTH_TOTAL_MS = 60_000;
const TUNNEL_HEALTH_INTERVAL_MS = 1_000;
const HEALTH_FETCH_TIMEOUT_MS = 10_000;
const TUNNEL_REGISTER_WAIT_MS = 15_000;
const TUNNEL_POST_REGISTER_DELAY_MS = 3_000;
const DNS_RESOLVE_TIMEOUT_MS = 30_000;
const PUBLIC_DNS = ['8.8.8.8', '1.1.1.1', '8.8.4.4'];

/** @type {typeof spawn | null} */
let spawnImpl = spawn;

const state = {
  status: 'closed',
  proc: null,
  url: null,
  targetUrl: null,
  cloudflaredPath: null,
  startedAt: null,
  expiresAt: null,
  startedByUserId: null,
  startedByName: null,
  lastCheckedAt: null,
  error: null,
  localHealthOk: null,
  tunnelHealthOk: null,
  lastCheckStatusCode: null,
  lastCheckError: null,
  stderrSnippet: null,
  autoStopTimer: null,
  startTimeoutTimer: null
};

class RemoteAccessRuntimeError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseTryCloudflareUrl(chunk) {
  const m = String(chunk || '').match(URL_REGEX);
  return m ? m[1] : null;
}

/** localhost → 127.0.0.1, trailing slash kaldır */
function normalizeTargetUrl(raw) {
  const fallback = `http://127.0.0.1:${env.port}`;
  const input = String(raw || '').trim() || fallback;
  try {
    const u = new URL(input);
    if (u.hostname === 'localhost') {
      u.hostname = '127.0.0.1';
    }
    u.pathname = u.pathname.replace(/\/$/, '') || '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return fallback;
  }
}

function getTargetUrl() {
  return normalizeTargetUrl(env.remoteAccess.target);
}

function getCloudflaredCandidates() {
  const list = [];
  const configured = String(env.remoteAccess.cloudflaredPath || '').trim();
  if (configured) list.push(configured);
  if (process.platform === 'win32') {
    list.push(
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe'
    );
  }
  list.push('cloudflared');
  return [...new Set(list)];
}

function logRemoteAccess(event, details = {}) {
  // eslint-disable-next-line no-console
  console.log('[remoteAccess]', event, JSON.stringify(details));
}

async function resolvePublicDns(hostname) {
  const resolver = new Resolver();
  resolver.setServers(PUBLIC_DNS);
  const deadline = Date.now() + DNS_RESOLVE_TIMEOUT_MS;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const ips = await resolver.resolve4(hostname);
      if (ips?.length) {
        logRemoteAccess('dnsResolved', { hostname, ip: ips[0], via: 'public' });
        return ips[0];
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(1000);
  }
  throw lastErr || new Error(`DNS çözülemedi: ${hostname}`);
}

function isDnsError(errorMsg) {
  const s = String(errorMsg || '').toLowerCase();
  return s.includes('enotfound') || s.includes('dns') || s.includes('getaddrinfo');
}

async function fetchTunnelHealth(tunnelBaseUrl, timeoutMs = HEALTH_FETCH_TIMEOUT_MS) {
  const base = String(tunnelBaseUrl).replace(/\/$/, '');
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return { ok: false, status: 0, error: 'Geçersiz tunnel URL' };
  }

  let ip;
  try {
    ip = await resolvePublicDns(parsed.hostname);
  } catch (err) {
    return { ok: false, status: 0, error: err.code || err.message || String(err) };
  }

  return new Promise((resolve) => {
    const req = https.request(
      {
        host: ip,
        port: 443,
        path: '/api/health',
        method: 'GET',
        headers: {
          Host: parsed.hostname,
          Accept: 'application/json'
        },
        servername: parsed.hostname,
        timeout: timeoutMs
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          let body = null;
          try {
            body = JSON.parse(raw);
          } catch {
            body = null;
          }
          resolve({
            ok: res.statusCode === 200 && body?.ok === true,
            status: res.statusCode || 0,
            error: res.statusCode === 200 && body?.ok ? null : `HTTP ${res.statusCode}`,
            body
          });
        });
      }
    );
    req.on('error', (err) => {
      resolve({ ok: false, status: 0, error: err.message });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: 'Zaman aşımı' });
    });
    req.end();
  });
}

async function fetchHealth(baseUrl, timeoutMs = HEALTH_FETCH_TIMEOUT_MS) {
  const healthUrl = `${String(baseUrl).replace(/\/$/, '')}/api/health`;
  try {
    const parsed = new URL(healthUrl);
    if (parsed.hostname.endsWith('.trycloudflare.com')) {
      return fetchTunnelHealth(baseUrl, timeoutMs);
    }
  } catch {
    /* local target — fetch below */
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(healthUrl, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    clearTimeout(timer);
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return {
      ok: res.ok && res.status === 200 && body?.ok === true,
      status: res.status,
      error: res.ok ? null : `HTTP ${res.status}`,
      body
    };
  } catch (err) {
    clearTimeout(timer);
    const message =
      err?.cause?.message || err?.cause?.code || err?.message || String(err);
    if (isDnsError(message)) {
      return fetchTunnelHealth(baseUrl, timeoutMs);
    }
    return { ok: false, status: 0, error: message, body: null };
  }
}

async function checkLocalHealth(targetUrl = getTargetUrl()) {
  const result = await fetchHealth(targetUrl);
  state.localHealthOk = result.ok;
  state.lastCheckStatusCode = result.status || null;
  state.lastCheckError = result.ok ? null : result.error;
  state.lastCheckedAt = nowIso();
  logRemoteAccess('localHealth', {
    targetUrl,
    ok: result.ok,
    status: result.status,
    error: result.error
  });
  return result;
}

async function waitForTunnelHealth(tunnelBaseUrl) {
  const deadline = Date.now() + TUNNEL_HEALTH_TOTAL_MS;
  let last = { ok: false, status: 0, error: 'Henüz denenmedi' };

  if (env.remoteAccess.mock) {
    const local = await checkLocalHealth(state.targetUrl || getTargetUrl());
    last = local;
    state.tunnelHealthOk = local.ok;
    state.lastCheckStatusCode = local.status || null;
    state.lastCheckError = local.ok ? null : local.error;
    state.lastCheckedAt = nowIso();
    logRemoteAccess('tunnelHealthMock', {
      tunnelUrl: tunnelBaseUrl,
      via: 'local-proxy',
      ok: local.ok,
      status: local.status
    });
    return last;
  }

  await sleep(TUNNEL_POST_REGISTER_DELAY_MS);

  while (Date.now() < deadline) {
    last = await fetchHealth(tunnelBaseUrl);
    state.tunnelHealthOk = last.ok;
    state.lastCheckStatusCode = last.status || null;
    state.lastCheckError = last.ok ? null : last.error;
    state.lastCheckedAt = nowIso();

    logRemoteAccess('tunnelHealthAttempt', {
      tunnelUrl: tunnelBaseUrl,
      ok: last.ok,
      status: last.status,
      error: last.error
    });

    if (last.ok) return last;
    await sleep(TUNNEL_HEALTH_INTERVAL_MS);
  }

  return last;
}

function clearAutoStopTimer() {
  if (state.autoStopTimer) {
    clearTimeout(state.autoStopTimer);
    state.autoStopTimer = null;
  }
}

function clearStartTimeoutTimer() {
  if (state.startTimeoutTimer) {
    clearTimeout(state.startTimeoutTimer);
    state.startTimeoutTimer = null;
  }
}

function scheduleAutoStop() {
  clearAutoStopTimer();
  if (!state.expiresAt) return;
  const delay = Math.max(0, new Date(state.expiresAt).getTime() - Date.now());
  state.autoStopTimer = setTimeout(() => {
    stopRemoteAccessInternal('Süre doldu — uzaktan erişim otomatik kapatıldı').catch(() => {});
  }, delay);
}

function buildStatusResponse() {
  state.lastCheckedAt = state.lastCheckedAt || nowIso();

  const expiresMs = state.expiresAt ? new Date(state.expiresAt).getTime() : 0;
  const isExpired = state.status === 'active' && expiresMs > 0 && expiresMs <= Date.now();

  if (isExpired && state.proc) {
    stopRemoteAccessInternal('Süre doldu').catch(() => {});
  }

  let remainingSeconds = null;
  if (state.status === 'active' && state.expiresAt) {
    remainingSeconds = Math.max(0, Math.ceil((new Date(state.expiresAt).getTime() - Date.now()) / 1000));
  }

  return {
    status: state.status,
    url: state.url,
    targetUrl: state.targetUrl,
    startedAt: state.startedAt,
    startedByUserId: state.startedByUserId,
    startedByName: state.startedByName,
    lastCheckedAt: state.lastCheckedAt,
    expiresAt: state.expiresAt,
    remainingSeconds,
    error: state.error,
    localHealthOk: state.localHealthOk,
    tunnelHealthOk: state.tunnelHealthOk,
    lastCheckStatusCode: state.lastCheckStatusCode,
    lastCheckError: state.lastCheckError
  };
}

async function writeAudit(action, actor, { before, after, url, error, reason }, ipAddress) {
  await logActivity({
    userId: actor.userId,
    action,
    entityType: 'remote_access',
    moduleKey: 'admin',
    summary: action.replace(/_/g, ' ').toLowerCase(),
    metadata: {
      actorUserId: actor.userId,
      actorUsername: actor.username,
      before,
      after,
      url: url || null,
      error: error || null,
      reason: reason || null
    },
    ipAddress
  });
}

function killProcess() {
  if (!state.proc) return;
  try {
    state.proc.kill();
  } catch {
    /* ignore */
  }
  state.proc = null;
}

function resetHealthFields() {
  state.localHealthOk = null;
  state.tunnelHealthOk = null;
  state.lastCheckStatusCode = null;
  state.lastCheckError = null;
  state.stderrSnippet = null;
}

async function stopRemoteAccessInternal() {
  clearAutoStopTimer();
  clearStartTimeoutTimer();
  state.status = 'stopping';
  killProcess();
  state.url = null;
  state.targetUrl = null;
  state.cloudflaredPath = null;
  state.startedAt = null;
  state.expiresAt = null;
  state.startedByUserId = null;
  state.startedByName = null;
  state.error = null;
  resetHealthFields();
  state.status = 'closed';
}

function createMockProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = () => {
    proc.emit('exit', 0);
  };
  setTimeout(() => {
    proc.stderr.emit('data', 'INF | https://mock-test.trycloudflare.com\n');
  }, 50);
  return proc;
}

function spawnCloudflared(candidateIndex, candidates, targetUrl) {
  return new Promise((resolve, reject) => {
    const cmd = candidates[candidateIndex];
    if (!cmd) {
      reject(
        new RemoteAccessRuntimeError(
          'CLOUDFLARED_NOT_FOUND',
          'cloudflared bulunamadı. Uzaktan erişim başlatılamadı.',
          503
        )
      );
      return;
    }

    state.cloudflaredPath = cmd;
    let stderrBuf = '';
    let settled = false;
    let tunnelRegistered = false;
    let registerFallbackTimer = null;
    let registerTimeout = null;

    const tryResolve = () => {
      if (settled || !state.url || !tunnelRegistered) return;
      settled = true;
      if (registerFallbackTimer) clearTimeout(registerFallbackTimer);
      if (registerTimeout) clearTimeout(registerTimeout);
      logRemoteAccess('tunnelRegistered', {
        url: state.url,
        cloudflaredPath: cmd,
        targetUrl
      });
      resolve(state.proc);
    };

    let proc;
    if (env.remoteAccess.mock) {
      proc = createMockProcess();
    } else {
      proc = spawnImpl(cmd, ['tunnel', '--url', targetUrl], {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true
      });
    }

    state.proc = proc;

    registerTimeout = setTimeout(() => {
      if (!settled && state.url) {
        logRemoteAccess('tunnelRegisterTimeoutProceed', { url: state.url });
        tunnelRegistered = true;
        tryResolve();
      }
    }, TUNNEL_REGISTER_WAIT_MS);

    const onData = (chunk) => {
      const text = String(chunk || '');
      stderrBuf = (stderrBuf + text).slice(-4096);
      state.stderrSnippet = stderrBuf.slice(-500);

      const url = parseTryCloudflareUrl(text);
      if (url && !state.url) {
        state.url = url;
        logRemoteAccess('urlCaptured', { url, cloudflaredPath: cmd, targetUrl });
        if (!tunnelRegistered && !registerFallbackTimer) {
          registerFallbackTimer = setTimeout(() => {
            if (!tunnelRegistered) {
              logRemoteAccess('tunnelRegisterFallback', { url: state.url, waitMs: 5000 });
              tunnelRegistered = true;
              tryResolve();
            }
          }, 5000);
        }
        tryResolve();
      }

      if (
        text.includes('Registered tunnel connection') ||
        text.includes('Connection established')
      ) {
        tunnelRegistered = true;
        tryResolve();
      }
    };

    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);

    if (env.remoteAccess.mock) {
      setTimeout(() => {
        tunnelRegistered = true;
        tryResolve();
      }, 100);
    }

    proc.on('error', (err) => {
      clearTimeout(registerTimeout);
      logRemoteAccess('spawnError', {
        cloudflaredPath: cmd,
        targetUrl,
        error: err?.message,
        code: err?.code
      });
      if (err && err.code === 'ENOENT') {
        spawnCloudflared(candidateIndex + 1, candidates, targetUrl).then(resolve).catch(reject);
        return;
      }
      reject(
        new RemoteAccessRuntimeError(
          'START_FAILED',
          'Uzaktan erişim başlatılamadı.',
          503
        )
      );
    });

    proc.on('exit', (code) => {
      clearTimeout(registerTimeout);
      logRemoteAccess('processExit', {
        code,
        status: state.status,
        stderrSnippet: state.stderrSnippet
      });
      if (['starting', 'checking'].includes(state.status) && !settled) {
        reject(
          new RemoteAccessRuntimeError(
            'START_FAILED',
            'cloudflared beklenmedik şekilde kapandı. Uzaktan erişim başlatılamadı.',
            503
          )
        );
      } else if (state.status === 'active') {
        state.status = 'error';
        state.error = 'Tünel bağlantısı beklenmedik şekilde kapandı';
        state.proc = null;
        state.url = null;
        state.tunnelHealthOk = false;
      }
    });
  });
}

function getRemoteAccessStatus() {
  if (!env.remoteAccess.enabled) {
    return {
      status: 'closed',
      url: null,
      startedAt: null,
      startedByUserId: null,
      startedByName: null,
      lastCheckedAt: nowIso(),
      expiresAt: null,
      remainingSeconds: null,
      error: 'Uzaktan erişim bu ortamda devre dışı',
      localHealthOk: null,
      tunnelHealthOk: null,
      lastCheckStatusCode: null,
      lastCheckError: null,
      enabled: false
    };
  }
  return { ...buildStatusResponse(), enabled: true };
}

async function testRemoteAccessHealth() {
  const targetUrl = state.targetUrl || getTargetUrl();
  const local = await checkLocalHealth(targetUrl);

  if (!state.url) {
    return {
      ...buildStatusResponse(),
      testOk: false,
      testMessage: 'Aktif tunnel bağlantısı yok'
    };
  }

  let tunnel;
  if (env.remoteAccess.mock) {
    tunnel = local;
  } else {
    tunnel = await fetchHealth(state.url);
    state.tunnelHealthOk = tunnel.ok;
    state.lastCheckStatusCode = tunnel.status || null;
    state.lastCheckError = tunnel.ok ? null : tunnel.error;
    state.lastCheckedAt = nowIso();
  }

  const testOk = Boolean(local.ok && tunnel.ok);
  return {
    ...buildStatusResponse(),
    testOk,
    testMessage: testOk
      ? 'Bağlantı çalışıyor'
      : tunnel.ok
        ? 'Lokal servis yanıt vermiyor'
        : 'Tunnel üzerinden FactoryOS açılmıyor'
  };
}

async function startRemoteAccess(actor, options = {}) {
  if (!env.remoteAccess.enabled) {
    throw new RemoteAccessRuntimeError(
      'DISABLED',
      'Uzaktan erişim bu ortamda devre dışı',
      403
    );
  }

  const before = buildStatusResponse();
  if (['starting', 'checking', 'active'].includes(state.status)) {
    throw new RemoteAccessRuntimeError(
      'ALREADY_ACTIVE',
      state.status === 'checking'
        ? 'Uzaktan erişim doğrulanıyor'
        : 'Uzaktan erişim zaten aktif veya başlatılıyor',
      409
    );
  }

  await stopRemoteAccessInternal();

  const targetUrl = getTargetUrl();
  state.targetUrl = targetUrl;
  state.status = 'starting';
  state.error = null;
  state.startedByUserId = actor.userId;
  state.startedByName = actor.fullName || actor.username;

  const localHealth = await checkLocalHealth(targetUrl);
  if (!localHealth.ok) {
    state.status = 'error';
    state.error = 'FactoryOS lokal servis çalışmıyor veya 3001 portuna erişilemiyor.';
    logRemoteAccess('localHealthFailed', {
      targetUrl,
      status: localHealth.status,
      error: localHealth.error
    });
    const after = buildStatusResponse();
    await writeAudit(
      'REMOTE_ACCESS_START_FAILED',
      actor,
      { before, after, url: null, error: state.error, reason: options.reason },
      options.ipAddress
    ).catch(() => {});
    throw new RemoteAccessRuntimeError('LOCAL_UNREACHABLE', state.error, 503);
  }

  const candidates = getCloudflaredCandidates();
  const durationHours = env.remoteAccess.durationHours;

  logRemoteAccess('start', {
    cloudflaredCandidates: candidates,
    targetUrl,
    localHealthOk: true
  });

  try {
    await new Promise((resolve, reject) => {
      clearStartTimeoutTimer();
      state.startTimeoutTimer = setTimeout(() => {
        reject(
          new RemoteAccessRuntimeError(
            'START_TIMEOUT',
            'Bağlantı adresi alınamadı. Uzaktan erişim başlatılamadı.',
            504
          )
        );
      }, START_TIMEOUT_MS);

      spawnCloudflared(0, candidates, targetUrl)
        .then(() => {
          clearStartTimeoutTimer();
          resolve();
        })
        .catch((err) => {
          clearStartTimeoutTimer();
          reject(err);
        });
    });

    state.status = 'checking';
    state.lastCheckedAt = nowIso();

    const tunnelHealth = await waitForTunnelHealth(state.url);
    if (!tunnelHealth.ok) {
      state.status = 'error';
      state.tunnelHealthOk = false;
      state.error =
        'Tunnel linki oluştu fakat FactoryOS bu link üzerinden açılmadı. Bağlantıyı Test Et ile tekrar deneyin veya linki tarayıcıda açın.';
      logRemoteAccess('tunnelHealthFailed', {
        tunnelUrl: state.url,
        targetUrl,
        status: tunnelHealth.status,
        error: tunnelHealth.error,
        stderrSnippet: state.stderrSnippet,
        processKeptAlive: Boolean(state.proc)
      });

      const after = buildStatusResponse();
      await writeAudit(
        'REMOTE_ACCESS_START_FAILED',
        actor,
        {
          before,
          after,
          url: state.url,
          error: state.error,
          reason: options.reason
        },
        options.ipAddress
      ).catch(() => {});

      throw new RemoteAccessRuntimeError('TUNNEL_UNREACHABLE', state.error, 503);
    }

    state.startedAt = nowIso();
    state.expiresAt = new Date(Date.now() + durationHours * 60 * 60 * 1000).toISOString();
    state.status = 'active';
    state.tunnelHealthOk = true;
    state.error = null;
    scheduleAutoStop();

    logRemoteAccess('active', {
      url: state.url,
      targetUrl,
      tunnelStatus: tunnelHealth.status
    });

    const after = buildStatusResponse();
    await writeAudit(
      'REMOTE_ACCESS_STARTED',
      actor,
      { before, after, url: after.url, error: null, reason: options.reason },
      options.ipAddress
    );

    return after;
  } catch (err) {
    if (!(err instanceof RemoteAccessRuntimeError && err.code === 'TUNNEL_UNREACHABLE')) {
      killProcess();
      if (state.status !== 'error') {
        state.status = 'error';
        state.url = null;
      }
      state.error =
        err instanceof RemoteAccessRuntimeError
          ? err.message
          : 'Uzaktan erişim başlatılamadı.';

      const after = buildStatusResponse();
      await writeAudit(
        'REMOTE_ACCESS_START_FAILED',
        actor,
        {
          before,
          after,
          url: state.url,
          error: state.error,
          reason: options.reason
        },
        options.ipAddress
      ).catch(() => {});
    }

    throw err instanceof RemoteAccessRuntimeError
      ? err
      : new RemoteAccessRuntimeError('START_FAILED', state.error, 503);
  }
}

async function stopRemoteAccess(actor, options = {}) {
  const before = buildStatusResponse();

  if (state.status === 'closed' && !state.proc) {
    return { ...before, status: 'closed', message: 'Uzaktan erişim zaten kapalı' };
  }

  state.status = 'stopping';
  try {
    await stopRemoteAccessInternal();
    const after = buildStatusResponse();
    await writeAudit(
      'REMOTE_ACCESS_STOPPED',
      actor,
      { before, after, url: before.url, error: null, reason: options.reason },
      options.ipAddress
    );
    return { ...after, status: 'stopped' };
  } catch (err) {
    state.status = 'error';
    state.error = 'Uzaktan erişim kapatılamadı';
    const after = buildStatusResponse();
    await writeAudit(
      'REMOTE_ACCESS_STOP_FAILED',
      actor,
      {
        before,
        after,
        url: before.url,
        error: state.error,
        reason: options.reason
      },
      options.ipAddress
    ).catch(() => {});
    throw new RemoteAccessRuntimeError('STOP_FAILED', state.error, 503);
  }
}

async function shutdownRemoteAccess() {
  clearAutoStopTimer();
  clearStartTimeoutTimer();
  killProcess();
  state.status = 'closed';
  state.url = null;
}

function resetStateForTests() {
  clearAutoStopTimer();
  clearStartTimeoutTimer();
  killProcess();
  state.status = 'closed';
  state.url = null;
  state.targetUrl = null;
  state.cloudflaredPath = null;
  state.startedAt = null;
  state.expiresAt = null;
  state.startedByUserId = null;
  state.startedByName = null;
  state.lastCheckedAt = null;
  state.error = null;
  resetHealthFields();
}

function setSpawnImplForTests(fn) {
  spawnImpl = fn || spawn;
}

module.exports = {
  RemoteAccessRuntimeError,
  getRemoteAccessStatus,
  startRemoteAccess,
  stopRemoteAccess,
  testRemoteAccessHealth,
  shutdownRemoteAccess,
  parseTryCloudflareUrl,
  normalizeTargetUrl,
  fetchHealth,
  resetStateForTests,
  setSpawnImplForTests
};
