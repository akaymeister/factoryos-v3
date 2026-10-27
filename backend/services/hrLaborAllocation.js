'use strict';

/**
 * Bordro işçilik tutarının puantaj hedeflerine dağıtımı (saf hesap, veritabanı yok).
 *
 * Sınıflar: A proje çalışması → proje; B fabrika çalışması, C ücretli atıl zaman,
 * D ücretli izin → fabrika işçilik havuzu; E ücretsiz izin → maliyetsiz;
 * F eksik/onaysız → dağıtılamayan (ay kesin kapanmaz).
 * Sınıfsız eski kayıt eski kuralla okunur: projesi varsa projeye, yoksa dağıtılamayan.
 * Her bileşen (normal, fazla mesai) ayrı bölünür ve parçaların toplamı bileşene
 * birebir eşittir (6 hane; kalan mikro birimler en büyük kesirden başlayarak dağıtılır).
 */

const LABOR_CLASSES = ['A', 'B', 'C', 'D', 'E', 'F'];
const FACTORY_CLASSES = new Set(['B', 'C', 'D']);
const MICRO = 1000000n;

function normalizeClass(value) {
  const cls = String(value || '').trim().toUpperCase();
  return LABOR_CLASSES.includes(cls) ? cls : null;
}

function targetOf(group) {
  const cls = normalizeClass(group.laborClass);
  const projectId = group.projectId == null ? null : Number(group.projectId);
  const factoryId = group.factoryId == null ? null : Number(group.factoryId);
  if (cls === 'E') return null;
  if (cls === 'A') return { type: 'project', projectId, factoryId: null, laborClass: 'A', reason: null };
  if (FACTORY_CLASSES.has(cls)) return { type: 'factory', projectId: null, factoryId, laborClass: cls, reason: null };
  if (cls === 'F') return { type: 'unassigned', projectId: null, factoryId: null, laborClass: 'F', reason: 'incomplete' };
  if (projectId != null) return { type: 'project', projectId, factoryId: null, laborClass: null, reason: null };
  return { type: 'unassigned', projectId: null, factoryId: null, laborClass: null, reason: 'projectless' };
}

function targetKey(target) {
  const ref = target.type === 'project' ? target.projectId : target.type === 'factory' ? target.factoryId : '';
  return `${target.type}:${ref}:${target.laborClass || '-'}:${target.reason || ''}`;
}

function toMicro(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return null;
  return BigInt(Math.round(n * 1e6));
}

function toCenti(value) {
  const n = Number(value || 0);
  return BigInt(Math.max(0, Math.round(n * 100)));
}

function fromMicro(value) {
  return Number(value) / 1e6;
}

/** Tutarı ağırlıklara böler; parçaların toplamı tutara birebir eşittir. */
function splitExact(amount, weights) {
  const total = toMicro(amount);
  const w = weights.map(toCenti);
  const basis = w.reduce((sum, x) => sum + x, 0n);
  if (total == null || basis === 0n) return null;
  const negative = total < 0n;
  const abs = negative ? -total : total;
  const parts = w.map((x) => (abs * x) / basis);
  let rest = abs - parts.reduce((sum, x) => sum + x, 0n);
  const order = w
    .map((x, i) => ({ i, frac: (abs * x) % basis }))
    .sort((a, b) => (b.frac > a.frac ? 1 : b.frac < a.frac ? -1 : a.i - b.i));
  for (let k = 0; rest > 0n; k = (k + 1) % order.length) {
    if (w[order[k].i] === 0n) continue;
    parts[order[k].i] += 1n;
    rest -= 1n;
  }
  return parts.map((x) => fromMicro(negative ? -x : x));
}

/** Bordro toplamı esas alınır: normal = toplam − fazla mesai (mikro birimde). */
function componentsOf(line) {
  const overtime = toMicro(line.overtimeReporting) || 0n;
  if (line.totalReporting != null) {
    const total = toMicro(line.totalReporting) || 0n;
    return { normalReporting: fromMicro(total - overtime), overtimeReporting: fromMicro(overtime) };
  }
  return { normalReporting: fromMicro(toMicro(line.normalReporting) || 0n), overtimeReporting: fromMicro(overtime) };
}

/**
 * line: { totalReporting, overtimeReporting } (veya normalReporting)
 * groups: [{ laborClass, projectId, factoryId, normalHours, overtimeHours }]
 */
function allocateEmployee(rawLine, groups) {
  const line = componentsOf(rawLine);
  const buckets = new Map();
  for (const group of groups || []) {
    const target = targetOf(group);
    if (!target) continue;
    const key = targetKey(target);
    const row = buckets.get(key) || { ...target, targetKey: key, normalHours: 0, overtimeHours: 0 };
    row.normalHours += Number(group.normalHours || 0);
    row.overtimeHours += Number(group.overtimeHours || 0);
    buckets.set(key, row);
  }
  const rows = [...buckets.values()];
  const normalBasis = rows.reduce((sum, r) => sum + r.normalHours, 0);
  const overtimeBasis = rows.reduce((sum, r) => sum + r.overtimeHours, 0);
  for (const row of rows) {
    row.normalHours = Math.round(row.normalHours * 100) / 100;
    row.overtimeHours = Math.round(row.overtimeHours * 100) / 100;
    row.normalBasis = Math.round(normalBasis * 100) / 100;
    row.overtimeBasis = Math.round(overtimeBasis * 100) / 100;
    row.normalShare = 0;
    row.overtimeShare = 0;
  }

  const noHours = { type: 'unassigned', projectId: null, factoryId: null, laborClass: null, reason: 'no_hours' };
  const noHoursKey = targetKey(noHours);
  const component = (amount, hoursField, shareField, basisField) => {
    const value = amount == null ? 0 : Number(amount);
    if (!Number.isFinite(value) || value === 0) return;
    const parts = rows.length ? splitExact(value, rows.map((r) => r[hoursField])) : null;
    if (parts) {
      rows.forEach((row, i) => { row[shareField] = parts[i]; });
      return;
    }
    let row = rows.find((r) => r.targetKey === noHoursKey);
    if (!row) {
      row = {
        ...noHours, targetKey: noHoursKey, normalHours: 0, overtimeHours: 0,
        normalBasis: Math.round(normalBasis * 100) / 100, overtimeBasis: Math.round(overtimeBasis * 100) / 100,
        normalShare: 0, overtimeShare: 0
      };
      rows.push(row);
    }
    row[shareField] = fromMicro(toMicro(value));
    row[basisField] = 0;
  };
  component(line.normalReporting, 'normalHours', 'normalShare', 'normalBasis');
  component(line.overtimeReporting, 'overtimeHours', 'overtimeShare', 'overtimeBasis');
  return rows.filter((r) => r.normalShare !== 0 || r.overtimeShare !== 0 || r.normalHours > 0 || r.overtimeHours > 0);
}

function sumMicro(values) {
  return fromMicro(values.reduce((sum, v) => sum + (toMicro(v) || 0n), 0n));
}

module.exports = {
  LABOR_CLASSES,
  FACTORY_CLASSES,
  normalizeClass,
  targetOf,
  targetKey,
  splitExact,
  componentsOf,
  allocateEmployee,
  sumMicro
};
