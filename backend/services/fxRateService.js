'use strict';

/**
 * FX dashboard / topbar — bilgi amaçlı kurlar.
 * bank.uz ve Google sağlayıcıları HTML parse kullanır; kırılgan olabilir.
 * İşlem / muhasebe hesaplarına bağlanmaz.
 */

const { resolveMoneySettings } = require('./moneyService');
const { upsertSettings } = require('./systemSettingsStore');
const { logActivity } = require('./activityLogService');

const BASE_CURRENCY = 'USD';
const CACHE_TTL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

const DASHBOARD_KEYS = {
  lastFetchAt: 'fx_dashboard_last_fetch_at',
  lastRatesJson: 'fx_dashboard_last_rates_json',
  lastError: 'fx_dashboard_last_error'
};

const TOPBAR_KEYS = {
  lastFetchAt: 'fx_topbar_last_fetch_at',
  lastPayloadJson: 'fx_topbar_last_payload_json',
  lastError: 'fx_topbar_last_error'
};

let dashboardMemoryCache = null;
let topbarMemoryCache = null;

function parseLocalizedNumber(raw) {
  if (raw == null) return null;
  const cleaned = String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\s/g, '')
    .replace(/,/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function formatDisplayRate(rate, currencyCode, decimalDigits) {
  if (rate == null || !Number.isFinite(rate)) return null;
  const digits =
    decimalDigits != null
      ? Number(decimalDigits)
      : currencyCode === 'UZS' || currencyCode === 'JPY'
        ? 0
        : 2;
  if (digits <= 0) {
    return Math.round(rate)
      .toLocaleString('en-US')
      .replace(/,/g, ' ');
  }
  const fixed = rate.toFixed(digits);
  const [intPart, fracPart] = fixed.split('.');
  const grouped = Number(intPart).toLocaleString('en-US').replace(/,/g, ' ');
  return fracPart ? `${grouped}.${fracPart}` : grouped;
}

/** Çok küçük bir kur (ör. ters yön) 2 hanede 0 görünür; kullanılmaz. */
function usableTopbarRate(rate, localCurrency) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return false;
  if (localCurrency && localCurrency !== BASE_CURRENCY && n < 1) return false;
  if (localCurrency === 'UZS' && n < 1000) return false;
  return true;
}

function buildTopbarLabel(localCurrency, rate, decimalDigits) {
  if (localCurrency === BASE_CURRENCY) return BASE_CURRENCY;
  const formatted = formatDisplayRate(rate, localCurrency, decimalDigits);
  if (formatted == null) return null;
  return `${BASE_CURRENCY} / ${localCurrency}: ${formatted}`;
}

async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'Mozilla/5.0 (compatible; FactoryOS/3; informational-fx)'
      }
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, html: '', error: `HTTP ${res.status}` };
    }
    return { ok: true, html: await res.text(), error: null };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, html: '', error: err.message || 'FETCH_FAILED' };
  }
}

/**
 * bank.uz — HTML parse (kırılgan). Yalnızca USD→UZS bilgi amaçlı.
 */
function parseBankUzUsdRate(html) {
  const chunk =
    html.split('href="#USD"')[1]?.slice(0, 16000) ||
    html.split('id="USD"')[1]?.slice(0, 16000) ||
    html;

  const jsonMatch = chunk.match(/"code"\s*:\s*"USD"[\s\S]{0,400}?"sale"\s*:\s*"?([\d.]+)/i);
  if (jsonMatch) {
    const n = parseLocalizedNumber(jsonMatch[1]);
    if (n >= 10000 && n <= 30000) return n;
  }

  const candidates = [];
  for (const m of chunk.matchAll(/>(\d{1,2}[\s\u00a0]\d{3})</g)) {
    const n = parseLocalizedNumber(m[1]);
    if (n >= 10000 && n <= 30000) candidates.push(n);
  }
  if (candidates.length) return candidates[0];

  for (const m of chunk.matchAll(/\b(1[0-2]\d{3,4})\b/g)) {
    const n = Number(m[1]);
    if (n >= 10000 && n <= 30000) return n;
  }

  return null;
}

async function fetchFromBankUz() {
  const page = await fetchHtml('https://bank.uz/uz/currency');
  if (!page.ok) {
    return { rate: null, source: 'bank.uz', error: page.error };
  }
  const rate = parseBankUzUsdRate(page.html);
  if (rate == null) {
    return { rate: null, source: 'bank.uz', error: 'PARSE_FAILED' };
  }
  return {
    rate,
    source: 'bank.uz',
    fetchedAt: new Date().toISOString(),
    error: null
  };
}

/**
 * Google Finance — resmi API yok; HTML parse best-effort (kırılgan).
 */
function parseGoogleFxRate(html) {
  const lastPrice = html.match(/data-last-price="([\d.,]+)"/);
  if (lastPrice) {
    const n = parseLocalizedNumber(lastPrice[1]);
    if (n != null && n > 0) return n;
  }
  const alt = html.match(/class="[^"]*YMlKec[^"]*"[^>]*>([\d.,\s]+)</);
  if (alt) {
    const n = parseLocalizedNumber(alt[1]);
    if (n != null && n > 0) return n;
  }
  return null;
}

async function fetchFromGoogle(targetCurrency) {
  if (!targetCurrency || targetCurrency === BASE_CURRENCY) {
    return { rate: 1, source: 'fixed', fetchedAt: new Date().toISOString(), error: null };
  }
  const url = `https://www.google.com/finance/quote/${BASE_CURRENCY}-${encodeURIComponent(targetCurrency)}`;
  const page = await fetchHtml(url);
  if (!page.ok) {
    return { rate: null, source: 'google', error: page.error };
  }
  const rate = parseGoogleFxRate(page.html);
  if (rate == null) {
    return { rate: null, source: 'google', error: 'PARSE_FAILED' };
  }
  return {
    rate,
    source: 'google',
    fetchedAt: new Date().toISOString(),
    error: null
  };
}

async function fetchFromFrankfurter(targetCurrency) {
  if (!targetCurrency || targetCurrency === BASE_CURRENCY) {
    return { rate: 1, source: 'frankfurter', fetchedAt: new Date().toISOString(), error: null };
  }
  const url = `https://api.frankfurter.app/latest?from=${encodeURIComponent(BASE_CURRENCY)}&to=${encodeURIComponent(targetCurrency)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { rate: null, source: 'frankfurter', error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    const rate = data.rates?.[targetCurrency];
    if (rate == null) {
      return { rate: null, source: 'frankfurter', error: 'RATE_MISSING' };
    }
    return {
      rate: Number(rate),
      source: 'frankfurter',
      fetchedAt: data.date ? `${data.date}T12:00:00.000Z` : new Date().toISOString(),
      error: null
    };
  } catch (err) {
    clearTimeout(timer);
    return { rate: null, source: 'frankfurter', error: err.message || 'FETCH_FAILED' };
  }
}

async function fetchTopbarRateFromProviders(localCurrency) {
  if (!localCurrency) {
    return { rate: null, source: null, fetchedAt: null, error: 'CURRENCY_NOT_CONFIGURED' };
  }
  if (localCurrency === BASE_CURRENCY) {
    return {
      rate: 1,
      source: 'fixed',
      fetchedAt: new Date().toISOString(),
      error: null
    };
  }

  const attempts = [];
  if (localCurrency === 'UZS') {
    attempts.push(fetchFromBankUz);
  }
  attempts.push(() => fetchFromGoogle(localCurrency));
  attempts.push(() => fetchFromFrankfurter(localCurrency));

  let lastError = 'FX_UNAVAILABLE';
  for (const attempt of attempts) {
    try {
      const result = await attempt();
      if (usableTopbarRate(result.rate, localCurrency)) {
        return result;
      }
      lastError = result.error || lastError;
    } catch {
      /* provider failure must not crash */
    }
  }

  return { rate: null, source: null, fetchedAt: null, error: lastError };
}

async function getSettingsMap(keys) {
  return require('./systemSettingsStore').getSettingsMap(keys);
}

async function getTopbarCacheFromDb() {
  const map = await getSettingsMap(Object.values(TOPBAR_KEYS));
  let payload = null;
  try {
    payload = JSON.parse(map[TOPBAR_KEYS.lastPayloadJson] || 'null');
  } catch {
    payload = null;
  }
  return {
    fetchedAt: map[TOPBAR_KEYS.lastFetchAt] || null,
    payload,
    error: map[TOPBAR_KEYS.lastError] || null
  };
}

async function saveTopbarCacheToDb(userId, payload) {
  await upsertSettings(userId || null, [
    {
      key: TOPBAR_KEYS.lastFetchAt,
      value: payload.fetchedAt || '',
      description: 'FX topbar son çekim'
    },
    {
      key: TOPBAR_KEYS.lastPayloadJson,
      value: JSON.stringify(payload),
      description: 'FX topbar son kur'
    },
    {
      key: TOPBAR_KEYS.lastError,
      value: payload.error || '',
      description: 'FX topbar son hata'
    }
  ]);
}

function buildTopbarResponse(localCurrency, rate, source, fetchedAt, cached, error, decimalDigits) {
  const label =
    rate != null
      ? buildTopbarLabel(localCurrency, rate, decimalDigits)
      : 'Kur alınamadı';

  return {
    baseCurrency: BASE_CURRENCY,
    localCurrency: localCurrency || null,
    rate: rate != null ? rate : null,
    label,
    source: source || null,
    fetchedAt: fetchedAt || null,
    cached: Boolean(cached),
    error: error || null,
    informationalOnly: true
  };
}

async function getTopbarFxRate({ refresh = false, userId = null } = {}) {
  const money = await resolveMoneySettings();
  const localCurrency = money.localCurrencyCode || null;
  const decimalDigits = money.currencyMeta?.[localCurrency]?.decimal_digits;

  const now = Date.now();
  if (!refresh && topbarMemoryCache && now - topbarMemoryCache.cachedAt < CACHE_TTL_MS) {
    return { ...topbarMemoryCache.data, cached: topbarMemoryCache.data.cached };
  }

  if (!refresh) {
    const dbCache = await getTopbarCacheFromDb();
    if (usableTopbarRate(dbCache.payload?.rate, dbCache.payload?.localCurrency || localCurrency) && dbCache.fetchedAt) {
      const data = buildTopbarResponse(
        dbCache.payload.localCurrency || localCurrency,
        dbCache.payload.rate,
        dbCache.payload.source,
        dbCache.fetchedAt,
        true,
        null,
        decimalDigits
      );
      topbarMemoryCache = { cachedAt: now, data };
      return data;
    }
  }

  const fetched = await fetchTopbarRateFromProviders(localCurrency);
  const fetchedAt = fetched.fetchedAt || new Date().toISOString();

  if (usableTopbarRate(fetched.rate, localCurrency)) {
    const payload = {
      localCurrency,
      rate: fetched.rate,
      source: fetched.source,
      fetchedAt
    };
    await saveTopbarCacheToDb(userId, { ...payload, error: '' });
    const data = buildTopbarResponse(
      localCurrency,
      fetched.rate,
      fetched.source,
      fetchedAt,
      false,
      null,
      decimalDigits
    );
    topbarMemoryCache = { cachedAt: now, data };
    return data;
  }

  const dbCache = await getTopbarCacheFromDb();
  if (usableTopbarRate(dbCache.payload?.rate, dbCache.payload?.localCurrency || localCurrency)) {
    const data = buildTopbarResponse(
      dbCache.payload.localCurrency || localCurrency,
      dbCache.payload.rate,
      dbCache.payload.source,
      dbCache.fetchedAt,
      true,
      fetched.error || dbCache.error,
      decimalDigits
    );
    topbarMemoryCache = { cachedAt: now, data };
    return data;
  }

  await saveTopbarCacheToDb(userId, {
    localCurrency,
    rate: null,
    source: null,
    fetchedAt,
    error: fetched.error || 'FX_UNAVAILABLE'
  });

  const data = buildTopbarResponse(
    localCurrency,
    null,
    null,
    null,
    false,
    'FX_UNAVAILABLE',
    decimalDigits
  );
  topbarMemoryCache = { cachedAt: now, data };
  return data;
}

async function setManualTopbarRate(userId, rawRate) {
  const money = await resolveMoneySettings();
  const localCurrency = money.localCurrencyCode || null;
  const rate = Number(String(rawRate ?? '').trim().replace(/\s/g, '').replace(',', '.'));
  if (!usableTopbarRate(rate, localCurrency)) {
    const err = new Error('Kur sıfırdan büyük bir sayı olmalıdır.');
    err.code = 'FX_INVALID';
    err.status = 400;
    throw err;
  }
  const fetchedAt = new Date().toISOString();
  const before = await getTopbarCacheFromDb();
  await saveTopbarCacheToDb(userId, {
    localCurrency,
    rate,
    source: 'manual',
    fetchedAt,
    error: ''
  });
  await logActivity({
    userId: userId || null,
    action: 'FX_TOPBAR_MANUAL',
    entityType: 'system_settings',
    moduleKey: 'admin',
    summary: `Manuel kur: 1 USD = ${rate} ${localCurrency || ''}`.trim(),
    metadata: {
      before: before.payload?.rate ?? null,
      after: rate,
      localCurrency,
      source: 'manual'
    }
  });
  const data = buildTopbarResponse(
    localCurrency,
    rate,
    'manual',
    fetchedAt,
    false,
    null,
    money.currencyMeta?.[localCurrency]?.decimal_digits
  );
  topbarMemoryCache = { cachedAt: Date.now(), data };
  return data;
}

/* —— Legacy dashboard (local → reporting) —— */

async function fetchRatesFromProvider(localCode, reportingCode) {
  const base = localCode;
  const symbols = [reportingCode].filter((c) => c && c !== base);
  if (!base || !symbols.length) {
    return { rates: {}, provider: 'none', error: 'Para birimi yapılandırılmamış' };
  }

  const url = `https://api.frankfurter.app/latest?from=${encodeURIComponent(base)}&to=${encodeURIComponent(symbols.join(','))}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    clearTimeout(timer);
    if (!res.ok) {
      return { rates: {}, provider: 'frankfurter', error: `Kur servisi yanıt vermedi (${res.status})` };
    }
    const data = await res.json();
    const rates = {};
    for (const code of symbols) {
      if (data.rates?.[code] != null) {
        rates[code] = Number(data.rates[code]);
      }
    }
    return {
      rates,
      provider: 'frankfurter',
      fetchedAt: data.date || new Date().toISOString(),
      error: null
    };
  } catch (err) {
    clearTimeout(timer);
    return { rates: {}, provider: 'frankfurter', error: err.message || 'Kur alınamadı' };
  }
}

async function getCachedRatesFromDb() {
  const map = await getSettingsMap(Object.values(DASHBOARD_KEYS));
  let rates = {};
  try {
    rates = JSON.parse(map[DASHBOARD_KEYS.lastRatesJson] || '{}');
  } catch {
    rates = {};
  }
  return {
    fetchedAt: map[DASHBOARD_KEYS.lastFetchAt] || null,
    rates,
    error: map[DASHBOARD_KEYS.lastError] || null
  };
}

async function saveCacheToDb(userId, payload) {
  await upsertSettings(userId || null, [
    {
      key: DASHBOARD_KEYS.lastFetchAt,
      value: payload.fetchedAt || '',
      description: 'FX dashboard son çekim'
    },
    {
      key: DASHBOARD_KEYS.lastRatesJson,
      value: JSON.stringify(payload.rates || {}),
      description: 'FX dashboard son kurlar'
    },
    {
      key: DASHBOARD_KEYS.lastError,
      value: payload.error || '',
      description: 'FX dashboard son hata'
    }
  ]);
}

function buildDashboardResponse(localCode, reportingCode, rates, fetchedAt, error, provider) {
  const pairs = [];
  if (localCode && reportingCode && localCode !== reportingCode) {
    const rate = rates[reportingCode];
    pairs.push({
      from: localCode,
      to: reportingCode,
      rate: rate != null ? rate : null,
      label: `${localCode} / ${reportingCode}`
    });
  }

  return {
    localCurrencyCode: localCode,
    reportingCurrencyCode: reportingCode,
    pairs,
    fetchedAt,
    provider,
    error: error || null,
    informationalOnly: true
  };
}

async function getDashboardFxRates({ refresh = false, userId = null } = {}) {
  const money = await resolveMoneySettings();
  const localCode = money.localCurrencyCode;
  const reportingCode = money.reportingCurrencyCode;

  const now = Date.now();
  if (!refresh && dashboardMemoryCache && now - dashboardMemoryCache.cachedAt < CACHE_TTL_MS) {
    return { ...dashboardMemoryCache.data, fromCache: true };
  }

  if (!refresh) {
    const dbCache = await getCachedRatesFromDb();
    if (dbCache.fetchedAt && Object.keys(dbCache.rates).length) {
      const data = buildDashboardResponse(
        localCode,
        reportingCode,
        dbCache.rates,
        dbCache.fetchedAt,
        dbCache.error,
        'cache'
      );
      dashboardMemoryCache = { cachedAt: now, data };
      return { ...data, fromCache: true };
    }
  }

  const fetched = await fetchRatesFromProvider(localCode, reportingCode);
  const fetchedAt = fetched.fetchedAt || new Date().toISOString();

  if (Object.keys(fetched.rates).length) {
    await saveCacheToDb(userId, { fetchedAt, rates: fetched.rates, error: '' });
  } else {
    const dbCache = await getCachedRatesFromDb();
    if (Object.keys(dbCache.rates).length) {
      const data = buildDashboardResponse(
        localCode,
        reportingCode,
        dbCache.rates,
        dbCache.fetchedAt,
        fetched.error || dbCache.error,
        'stale_cache'
      );
      dashboardMemoryCache = { cachedAt: now, data };
      return { ...data, fromCache: true, stale: true };
    }
    await saveCacheToDb(userId, { fetchedAt, rates: {}, error: fetched.error || 'Kur alınamadı' });
  }

  const data = buildDashboardResponse(
    localCode,
    reportingCode,
    fetched.rates,
    fetchedAt,
    fetched.error,
    fetched.provider
  );
  dashboardMemoryCache = { cachedAt: now, data };
  return { ...data, fromCache: false };
}

module.exports = {
  getDashboardFxRates,
  getTopbarFxRate,
  setManualTopbarRate,
  usableTopbarRate,
  fetchTopbarRateFromProviders,
  parseBankUzUsdRate,
  parseGoogleFxRate,
  buildTopbarLabel,
  BASE_CURRENCY
};
