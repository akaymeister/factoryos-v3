'use strict';

const { parseExact, toDb } = require('../utils/exactMoney');

const CATEGORIES = ['rent', 'fuel', 'electricity', 'maintenance', 'security', 'management', 'other'];
const DECISIONS = [...CATEGORIES, 'excluded'];
const LABOR_CATEGORIES = { B: 'labor_factory', C: 'labor_idle', D: 'labor_paid_leave' };
const SUBJECT_TYPES = ['expense_category', 'daily_expense', 'purchase_line'];
const DUPLICATE_WINDOW_DAYS = 7;

/** Öneri yalnız gösterilir; karar kullanıcıdandır. Belirsiz metinde öneri verilmez. */
const AMBIGUOUS = [/regist/, /propisk/, /\bev kira/, /konut/, /lojman/, /personel/, /maas/, /avans/];
const SUGGEST = [
  ['fuel', /yakit|benzin|dizel|motorin|mazot|propan/],
  ['electricity', /elektrik|elektirk|enerji/],
  ['rent', /kira/],
  ['maintenance', /bakim|tamir|onarim|servis|yedek parca/],
  ['security', /guvenlik|bekci|koruma/],
  ['management', /yonetim|idari|muhasebe|danisman/]
];

function fold(text) {
  return String(text || '')
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAmbiguous(...texts) {
  const value = fold(texts.filter(Boolean).join(' '));
  return AMBIGUOUS.some((re) => re.test(value));
}

function suggestCategory(...texts) {
  if (isAmbiguous(...texts)) return null;
  const value = fold(texts.filter(Boolean).join(' '));
  const hit = SUGGEST.find(([, re]) => re.test(value));
  return hit ? hit[0] : null;
}

function micro(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return BigInt(Math.round(value * 1e6));
  }
  return parseExact(value);
}

function out(value) {
  return value == null ? null : toDb(value);
}

/**
 * Karar sırası: kurala bağlı kategori (işçilik, kur komisyonu) > belge kararı > harcama türü kararı.
 * Harcama türü kararı yalnız belirsiz tür işaretini kapatır; personel adına ödeme ve olası çift kayıt belge kararı ister.
 */
function resolveEntry(entry, { documentDecision = null, categoryDecision = null } = {}) {
  let category = entry.fixedCategory || null;
  let decidedBy = category ? 'rule' : null;
  if (!category && documentDecision) {
    category = documentDecision;
    decidedBy = 'document';
  } else if (!category && categoryDecision) {
    category = categoryDecision;
    decidedBy = 'category';
  }
  const flags = entry.reviewFlags || [];
  const openFlags = decidedBy === 'document' || decidedBy === 'rule'
    ? []
    : flags.filter((flag) => !(decidedBy === 'category' && flag === 'AMBIGUOUS_CATEGORY'));
  let status = 'ready';
  if (category === 'excluded') status = 'excluded';
  else if (openFlags.length) status = 'review_required';
  else if (!category) status = 'pending_classification';
  else if (entry.amountReporting == null) status = 'fx_missing';
  else if (entry.laborPending) status = 'labor_not_locked';
  return { ...entry, category, decidedBy, openFlags, status };
}

function daysBetween(a, b) {
  return Math.abs((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
}

/** Aynı para birimi ve tutarda, yakın tarihli fabrika hizmet faturası olan harcama çift kayıt olabilir. */
function markPossibleDuplicates(expenses, bills) {
  for (const expense of expenses) {
    const match = bills.find((bill) => bill.currencyCode === expense.currencyCode
      && micro(bill.amount) === micro(expense.amount)
      && daysBetween(bill.occurredOn, expense.occurredOn) <= DUPLICATE_WINDOW_DAYS);
    if (match) {
      expense.reviewFlags = [...(expense.reviewFlags || []), 'POSSIBLE_PURCHASE_DUPLICATE'];
      expense.duplicateOf = match.sourceKey;
    }
  }
}

function assertUniqueSources(entries) {
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.sourceKey)) {
      const err = new Error(`Aynı kaynak havuzda iki kez: ${entry.sourceKey}`);
      err.code = 'OVERHEAD_DUPLICATE_SOURCE';
      err.status = 409;
      throw err;
    }
    seen.add(entry.sourceKey);
  }
}

function bucket(map, key) {
  if (!map.has(key)) map.set(key, { key, count: 0, ready: 0n, pending: 0n, total: 0n });
  return map.get(key);
}

function bucketOut(entry) {
  return {
    key: entry.key,
    count: entry.count,
    readyReporting: out(entry.ready),
    pendingReporting: out(entry.pending),
    totalReporting: out(entry.total)
  };
}

/** Dağıtıma hazır ve bekleyen tutarlar ayrı; kategori, kaynak ve toplam BigInt ile birebir tutar. */
function summarize(entries) {
  const byCategory = new Map();
  const bySource = new Map();
  const byStatus = new Map();
  const unconverted = new Map();
  let ready = 0n;
  let pending = 0n;
  let excluded = 0n;
  let excludedCount = 0;
  for (const entry of entries) {
    const amount = micro(entry.amountReporting);
    if (entry.status === 'excluded') {
      excludedCount += 1;
      excluded += amount || 0n;
      continue;
    }
    const status = bucket(byStatus, entry.status);
    status.count += 1;
    if (amount == null) {
      const key = entry.currencyCode;
      const row = unconverted.get(key) || { currencyCode: key, count: 0, amount: 0n };
      row.count += 1;
      row.amount += micro(entry.amount) || 0n;
      unconverted.set(key, row);
      bucket(byCategory, entry.category || 'unclassified').count += 1;
      bucket(bySource, entry.sourceKind).count += 1;
      continue;
    }
    const isReady = entry.status === 'ready';
    for (const row of [bucket(byCategory, entry.category || 'unclassified'), bucket(bySource, entry.sourceKind), status]) {
      if (row !== status) row.count += 1;
      if (isReady) row.ready += amount;
      else row.pending += amount;
      row.total += amount;
    }
    if (isReady) ready += amount;
    else pending += amount;
  }
  const total = ready + pending;
  const sum = (map) => [...map.values()].reduce((acc, row) => acc + row.total, 0n);
  return {
    readyReporting: out(ready),
    pendingReporting: out(pending),
    totalReporting: out(total),
    excludedReporting: out(excluded),
    excludedCount,
    pendingWithoutReporting: [...unconverted.values()].map((row) => ({ currencyCode: row.currencyCode, count: row.count, amount: out(row.amount) })),
    byCategory: [...byCategory.values()].map(bucketOut),
    bySource: [...bySource.values()].map(bucketOut),
    byStatus: [...byStatus.values()].map(bucketOut),
    balanced: sum(byCategory) === total && sum(bySource) === total && sum(byStatus) === total
  };
}

module.exports = {
  CATEGORIES,
  DECISIONS,
  LABOR_CATEGORIES,
  SUBJECT_TYPES,
  DUPLICATE_WINDOW_DAYS,
  fold,
  isAmbiguous,
  suggestCategory,
  micro,
  out,
  resolveEntry,
  markPossibleDuplicates,
  assertUniqueSources,
  summarize
};
