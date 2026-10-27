'use strict';

const crypto = require('crypto');
const { micro, out } = require('./factoryOverheadRules');

/**
 * Genel gider dağıtım kuralları (saf). Tek ölçüt proje sözleşme bedelidir.
 * Tutarlar mikro birim (1e-6) BigInt ile hesaplanır; dağıtılan toplam havuza tam eşittir.
 */

const RATIO_SCALE = 10n ** 12n;

function ratio(part, total) {
  if (total <= 0n) return '0.000000000000';
  const scaled = (part * RATIO_SCALE * 2n + total) / (total * 2n);
  const text = scaled.toString().padStart(13, '0');
  return `${text.slice(0, -12)}.${text.slice(-12)}`;
}

/** En büyük kalan yöntemi. Eşit kalanlarda küçük anahtar önce alır; sonuç girdiden bağımsız sıralıdır. */
function splitByWeights(totalMicro, weights) {
  const items = weights
    .filter((item) => item.weightMicro > 0n)
    .sort((a, b) => a.key - b.key);
  const denominator = items.reduce((sum, item) => sum + item.weightMicro, 0n);
  if (denominator <= 0n || totalMicro <= 0n) return [];
  const rows = items.map((item) => {
    const product = totalMicro * item.weightMicro;
    return { key: item.key, weightMicro: item.weightMicro, amount: product / denominator, remainder: product % denominator };
  });
  let left = totalMicro - rows.reduce((sum, row) => sum + row.amount, 0n);
  const order = [...rows].sort((a, b) => (a.remainder === b.remainder ? a.key - b.key : (b.remainder > a.remainder ? 1 : -1)));
  for (const row of order) {
    if (left <= 0n) break;
    row.amount += 1n;
    left -= 1n;
  }
  return rows.map((row) => ({
    key: row.key,
    weightMicro: row.weightMicro,
    ratio: ratio(row.weightMicro, denominator),
    amountMicro: row.amount
  }));
}

function monthRange(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  return { startDate: `${monthKey}-01`, endDate: `${next}-01`, start: `${monthKey}-01 00:00:00`, end: `${next}-01 00:00:00` };
}

/**
 * Projenin ay içinde en az bir an "active" olup olmadığı. Durum geçmişi proje loglarından kurulur;
 * oluşturma logu yoksa güncel durum kullanılır ve bu açıkça işaretlenir.
 */
function activeInMonth(project, logs, monthKey) {
  const range = monthRange(monthKey);
  if (project.startDate && project.startDate >= range.endDate) return { active: false, reason: 'NOT_STARTED', basis: 'dates' };
  if (project.endDate && project.endDate < range.startDate) return { active: false, reason: 'ENDED', basis: 'dates' };
  if (project.createdAt >= range.end) return { active: false, reason: 'NOT_CREATED', basis: 'dates' };

  const events = [...logs].sort((a, b) => (a.at === b.at ? a.id - b.id : (a.at < b.at ? -1 : 1)));
  const created = events.find((event) => event.action === 'PROJECT_CREATED' && event.status);
  let basis = 'history';
  let segments;
  if (created) {
    segments = [{ from: created.at, status: created.status }];
    for (const event of events) {
      if (event.at < created.at || event === created) continue;
      const next = event.action === 'PROJECT_ARCHIVED' ? 'archived'
        : event.action === 'PROJECT_STATUS_CHANGED' ? event.afterStatus : null;
      if (next) segments.push({ from: event.at, status: next });
    }
  } else {
    basis = 'current_status';
    segments = [{ from: project.createdAt, status: project.status }];
    if (project.archivedAt) segments.push({ from: project.archivedAt, status: 'archived' });
  }
  const active = segments.some((segment, index) => {
    if (segment.status !== 'active') return false;
    const until = segments[index + 1]?.from || '9999-12-31 23:59:59';
    return segment.from < range.end && until > range.start;
  });
  return { active, reason: active ? null : 'NOT_ACTIVE_IN_MONTH', basis };
}

/** Ay sonuna kadar imzalanmış sözleşme kalemleri. Rapor karşılığı veya kuru olmayan kalem dağıtımı engeller. */
function contractBase(lines, monthKey, reportingCurrency) {
  const { endDate } = monthRange(monthKey);
  const contracts = new Map();
  const fxMissing = [];
  let baseMicro = 0n;
  for (const line of lines) {
    if (!(line.signedOn < endDate)) continue;
    const amount = micro(line.amount) || 0n;
    if (amount <= 0n) continue;
    const reportingAmount = micro(line.amountReporting) || 0n;
    const fxOk = line.currencyCode === reportingCurrency || Number(line.fxLocalPerReporting || 0) > 0;
    if (reportingAmount <= 0n || !fxOk) {
      fxMissing.push({ contractId: line.contractId, contractNo: line.contractNo, lineId: line.lineId, currencyCode: line.currencyCode });
      continue;
    }
    baseMicro += reportingAmount;
    const current = contracts.get(line.contractId) || { contractId: line.contractId, contractNo: line.contractNo, signedOn: line.signedOn, baseMicro: 0n };
    current.baseMicro += reportingAmount;
    contracts.set(line.contractId, current);
  }
  return {
    baseMicro,
    fxMissing,
    contracts: [...contracts.values()]
      .sort((a, b) => a.contractId - b.contractId)
      .map(({ baseMicro: value, ...rest }) => ({ ...rest, baseReporting: out(value) }))
  };
}

/** Havuz kaynaklarının değişmez özeti. Kilitli dağıtımın kaynak değişikliği bununla görülür. */
function fingerprint(entries) {
  const rows = entries
    .map((entry) => [entry.sourceKey, entry.status, entry.category || '', entry.amount, entry.currencyCode, entry.amountReporting || ''].join('|'))
    .sort();
  return crypto.createHash('sha256').update(rows.join('\n')).digest('hex');
}

/** Kilit anındaki kaynak ile güncel havuz arasındaki fark. */
function sourceDiff(storedSources, currentEntries) {
  const stored = new Map(storedSources.map((row) => [row.sourceKey, row]));
  const current = new Map(currentEntries.map((entry) => [entry.sourceKey, entry]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [key, entry] of current) {
    const before = stored.get(key);
    if (!before) { added.push({ sourceKey: key, status: entry.status, amountReporting: entry.amountReporting }); continue; }
    const sameAmount = micro(before.amount) === micro(entry.amount)
      && (before.amountReporting == null ? entry.amountReporting == null : entry.amountReporting != null && micro(before.amountReporting) === micro(entry.amountReporting));
    const sameState = (before.category || null) === (entry.category || null) && Boolean(before.included) === (entry.status === 'ready');
    if (!sameAmount || !sameState || before.currencyCode !== entry.currencyCode) {
      changed.push({ sourceKey: key, before: { amountReporting: before.amountReporting, category: before.category, included: Boolean(before.included) }, after: { amountReporting: entry.amountReporting, category: entry.category || null, status: entry.status } });
    }
  }
  for (const [key, row] of stored) {
    if (!current.has(key)) removed.push({ sourceKey: key, amountReporting: row.amountReporting });
  }
  return { added, removed, changed };
}

module.exports = { ratio, splitByWeights, monthRange, activeInMonth, contractBase, fingerprint, sourceDiff };
