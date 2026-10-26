'use strict';

function toUpperProductName(value) {
  const s = String(value ?? '').trim();
  if (!s) return s;
  return s.toLocaleUpperCase('tr-TR');
}

function formatMeasurePart(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return String(Math.round(n));
}

function formatMeasureLabel(widthMm, depthMm, _heightMm, thicknessMm) {
  const parts = [];
  const w = formatMeasurePart(widthMm);
  const d = formatMeasurePart(depthMm);
  const t = formatMeasurePart(thicknessMm);
  if (w != null) parts.push(w);
  if (d != null) parts.push(d);
  if (t != null) parts.push(t);
  if (!parts.length) return null;
  return `${parts.join('×')} mm`;
}

function formatIdentityMeasure(value) {
  if (value == null || value === '') return '0';
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '0';
  return n.toFixed(3);
}

function buildProductIdentityKey({ materialName, brandId, widthMm, depthMm, thicknessMm }) {
  const brand = brandId == null || brandId === '' ? '0' : String(brandId);
  return [
    materialName,
    brand,
    formatIdentityMeasure(widthMm),
    formatIdentityMeasure(depthMm),
    formatIdentityMeasure(thicknessMm)
  ].join('|');
}

function buildDisplayName({ brandName, materialName, widthMm, depthMm, heightMm, thicknessMm }) {
  const name = toUpperProductName(materialName);
  if (!name) return '';
  const brand = brandName ? toUpperProductName(brandName) : null;
  const measure = formatMeasureLabel(widthMm, depthMm, heightMm, thicknessMm);
  if (brand && measure) return `${brand} – ${name} – ${measure}`;
  if (brand) return `${brand} – ${name}`;
  if (measure) return `${name} – ${measure}`;
  return name;
}

function computeM2M3(widthMm, depthMm, thicknessMm) {
  const w = widthMm != null ? Number(widthMm) : null;
  const d = depthMm != null ? Number(depthMm) : null;
  const t = thicknessMm != null ? Number(thicknessMm) : null;
  let m2 = null;
  let m3 = null;
  if (w != null && d != null && w > 0 && d > 0) {
    m2 = (w * d) / 1_000_000;
  }
  if (m2 != null && t != null && t > 0) {
    m3 = m2 * (t / 1000);
  }
  return { m2PerPiece: m2, m3PerPiece: m3 };
}

function parseOptionalDecimal(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function parseOptionalPositiveDecimal(value) {
  const n = parseOptionalDecimal(value);
  if (n === null || n <= 0) return null;
  return n;
}

module.exports = {
  toUpperProductName,
  formatMeasureLabel,
  buildProductIdentityKey,
  buildDisplayName,
  computeM2M3,
  parseOptionalDecimal,
  parseOptionalPositiveDecimal
};
