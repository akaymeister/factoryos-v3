/**
 * FactoryOS V3 i18n — tr/en/ru/uz JSON yükleyici
 */
const SUPPORTED = ['tr', 'uz', 'ru', 'en'];
const STORAGE_KEY = 'fos_locale';

let catalog = {};
let locale = 'tr';

function resolve(obj, path) {
  if (obj == null || path == null) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, path)) return obj[path];
  return path.split('.').reduce(
    (acc, key) => (acc && acc[key] != null ? acc[key] : undefined),
    obj
  );
}

export async function initI18n(basePath = '/locales') {
  const stored = localStorage.getItem(STORAGE_KEY);
  const browser = (navigator.language || 'tr').slice(0, 2).toLowerCase();
  locale = SUPPORTED.includes(stored) ? stored : (SUPPORTED.includes(browser) ? browser : 'tr');

  const res = await fetch(`${basePath}/${locale}.json`);
  if (!res.ok) throw new Error(`i18n load failed: ${locale}`);
  catalog = await res.json();
  document.documentElement.lang = locale;
  applyTranslations();
  return locale;
}

export function t(key, vars = {}) {
  let text = resolve(catalog, key);
  if (text == null) return key;
  if (typeof text !== 'string') return key;
  return Object.entries(vars).reduce(
    (s, [k, v]) => s.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v)),
    text
  );
}

export function getLocale() {
  return locale;
}

export async function syncLocaleToServer(next) {
  try {
    const res = await fetch('/api/auth/locale', {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locale: next })
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: true, preferredLocale: data.preferredLocale || next };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: false, status: res.status, error: data.error || 'SYNC_FAILED' };
  } catch {
    return { ok: false, error: 'NETWORK' };
  }
}

export async function setLocale(next, basePath = '/locales', options = {}) {
  if (!SUPPORTED.includes(next)) return { ok: false, code: 'INVALID_LOCALE' };
  locale = next;
  localStorage.setItem(STORAGE_KEY, next);
  const res = await fetch(`${basePath}/${next}.json`);
  if (!res.ok) return { ok: false, code: 'CATALOG_LOAD_FAILED' };
  catalog = await res.json();
  document.documentElement.lang = next;
  applyTranslations();
  document.dispatchEvent(new CustomEvent('fos:locale-changed', { detail: { locale: next } }));

  if (!options.skipServerSync) {
    const sync = await syncLocaleToServer(next);
    if (!sync.ok) {
      document.dispatchEvent(new CustomEvent('fos:locale-sync-failed', { detail: sync }));
    }
    return { ok: true, sync };
  }

  return { ok: true };
}

export async function applyServerPreferredLocale(preferredLocale, basePath = '/locales') {
  if (!preferredLocale || !SUPPORTED.includes(preferredLocale)) return false;
  if (getLocale() === preferredLocale) {
    localStorage.setItem(STORAGE_KEY, preferredLocale);
    return true;
  }
  await setLocale(preferredLocale, basePath, { skipServerSync: true });
  return true;
}

export function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    const val = t(key);
    if (el.tagName === 'INPUT' && el.placeholder !== undefined) {
      el.placeholder = val;
    } else {
      el.textContent = val;
    }
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  });
}

export { SUPPORTED as supportedLocales, STORAGE_KEY as localeStorageKey };
