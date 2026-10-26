'use strict';

/**
 * Gate 2A lokal API test yardımcısı — oturum çerezi yönetimi.
 * Yalnızca test scriptleri için; üretim kodu değildir.
 *
 * Hedef adres FACTORYOS_TEST_BASE_URL ile açıkça verilmelidir (varsayılan yok).
 * Aynı makinede 127.0.0.1:3001 başka bir uygulamaya ait olabilir; bu yüzden ilk istekten önce
 * hedefin FactoryOS olduğu /api/public/health kimliğiyle doğrulanır. Doğrulanamazsa
 * giriş, okuma veya yazma isteği gönderilmez.
 */
const TARGET_ENV = 'FACTORYOS_TEST_BASE_URL';
const FACTORYOS_SERVICE_ID = 'factoryos-v3';
const IDENTITY_PATH = '/api/public/health';
const IDENTITY_TIMEOUT_MS = 5000;

const BASE_URL = String(process.env[TARGET_ENV] || '').trim() || null;
const verifiedTargets = new Set();

class TestTargetError extends Error {
  constructor(message) {
    super(message);
    this.code = 'FACTORYOS_TEST_TARGET';
  }
}

function resolveBaseUrl(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) {
    throw new TestTargetError(`${TARGET_ENV} tanımlı değil. Test hedefini açıkça verin (ör. http://[::1]:3001).`);
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new TestTargetError(`${TARGET_ENV} geçerli bir adres değil.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TestTargetError(`${TARGET_ENV} http veya https olmalı.`);
  }
  return parsed.origin;
}

async function verifyFactoryOsTarget(baseUrl) {
  const origin = resolveBaseUrl(baseUrl);
  if (verifiedTargets.has(origin)) return origin;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IDENTITY_TIMEOUT_MS);
  let res;
  let body = null;
  try {
    res = await fetch(`${origin}${IDENTITY_PATH}`, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: controller.signal
    });
    body = await res.json().catch(() => null);
  } catch (err) {
    throw new TestTargetError(`Test hedefine ulaşılamadı (${origin}): ${err.message}`);
  } finally {
    clearTimeout(timer);
  }

  if (res.status !== 200 || body?.ok !== true || body?.service !== FACTORYOS_SERVICE_ID) {
    throw new TestTargetError(`Test hedefi FactoryOS olarak doğrulanamadı (${origin}, HTTP ${res.status}). İstek gönderilmedi.`);
  }
  verifiedTargets.add(origin);
  return origin;
}

function mergeSetCookie(existing, response) {
  const jar = new Map();
  for (const part of String(existing || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    if (eq > 0) jar.set(part.slice(0, eq), part.slice(eq + 1));
  }

  let setCookies = [];
  if (typeof response.headers.getSetCookie === 'function') {
    setCookies = response.headers.getSetCookie();
  } else {
    const raw = response.headers.get('set-cookie');
    if (raw) {
      setCookies = raw.split(/,(?=\s*[^;,=\s]+=)/);
    }
  }

  for (const line of setCookies) {
    const pair = line.split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }

  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

class TestHttpClient {
  constructor(baseUrl = process.env[TARGET_ENV]) {
    this.rawBaseUrl = baseUrl;
    this.baseUrl = null;
    this.cookie = '';
  }

  async request(method, path, body) {
    if (!this.baseUrl) this.baseUrl = await verifyFactoryOsTarget(this.rawBaseUrl);

    const headers = { Accept: 'application/json' };
    if (this.cookie) headers.Cookie = this.cookie;
    if (body != null) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined
    });

    this.cookie = mergeSetCookie(this.cookie, res);

    let data = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }

    return { status: res.status, ok: res.ok, data };
  }

  get(path) {
    return this.request('GET', path);
  }

  post(path, body) {
    return this.request('POST', path, body);
  }

  patch(path, body) {
    return this.request('PATCH', path, body);
  }

  put(path, body) {
    return this.request('PUT', path, body);
  }

  async login(username, password) {
    return this.post('/api/auth/login', { username, password });
  }
}

module.exports = {
  TestHttpClient,
  TestTargetError,
  verifyFactoryOsTarget,
  BASE_URL,
  TARGET_ENV
};
