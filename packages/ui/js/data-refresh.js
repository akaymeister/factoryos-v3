'use strict';

const CHANNEL_NAME = 'factoryos-data-changes';
let channel = null;
let fetchWrapped = false;
const listeners = new Set();

function apiScope(url) {
  try {
    const pathname = new URL(String(url), window.location.origin).pathname;
    const match = pathname.match(/^\/api\/([^/]+)/);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

function requestMethod(input, init) {
  return String(init?.method || input?.method || 'GET').toUpperCase();
}

function notifyRemote(change) {
  for (const listener of listeners) listener(change);
}

function installMutationBroadcast() {
  if (fetchWrapped) return;
  fetchWrapped = true;

  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', (event) => {
      if (event.data?.type === 'mutation') notifyRemote(event.data);
    });
  }

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function fosFetch(input, init) {
    const method = requestMethod(input, init);
    const response = await nativeFetch(input, init);
    if (response.ok && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const url = typeof input === 'string' || input instanceof URL ? input : input?.url;
      const change = {
        type: 'mutation',
        method,
        scope: apiScope(url),
        path: (() => {
          try { return new URL(String(url), window.location.origin).pathname; } catch { return ''; }
        })(),
        at: Date.now()
      };
      if (change.path.endsWith('/preview')) return response;
      channel?.postMessage(change);
      notifyRemote(change);
    }
    return response;
  };
}

export function registerDataRefresh(refresh, { scopes = [], debounceMs = 120 } = {}) {
  if (typeof refresh !== 'function') return () => {};
  installMutationBroadcast();

  const accepted = new Set(scopes.map(String));
  let timer = null;
  let running = false;
  let pending = false;

  const run = async () => {
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      await refresh();
    } catch (err) {
      console.error('Veri otomatik yenilenemedi', err);
    } finally {
      running = false;
      if (pending) {
        pending = false;
        timer = window.setTimeout(run, debounceMs);
      }
    }
  };

  const listener = (change) => {
    if (accepted.size && !accepted.has(String(change.scope || ''))) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(run, debounceMs);
  };
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    window.clearTimeout(timer);
  };
}
