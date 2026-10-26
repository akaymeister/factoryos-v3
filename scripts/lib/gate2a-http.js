'use strict';

/**
 * Gate 2A lokal API test yardımcısı — oturum çerezi yönetimi.
 * Yalnızca test scriptleri için; üretim kodu değildir.
 */
const BASE_URL = `http://127.0.0.1:${process.env.PORT || 3001}`;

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
  constructor(baseUrl = BASE_URL) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.cookie = '';
  }

  async request(method, path, body) {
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

module.exports = { TestHttpClient, BASE_URL };
