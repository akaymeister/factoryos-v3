'use strict';

export async function fetchJson(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const requestOptions = { credentials: 'include', ...options };
  if (method === 'GET' && requestOptions.cache == null) requestOptions.cache = 'no-store';
  const res = await fetch(url, requestOptions);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.message || data.error || `HTTP ${res.status}`);
    error.code = data.error || null;
    throw error;
  }
  return data;
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STOCK_MOVEMENT_TYPE_I18N = {
  MANUAL_REQUEST: 'stock.movements.type.manual_request',
  MANUAL_APPROVED: 'stock.movements.type.manual_approved',
  RECEIPT_IN: 'stock.movements.type.receipt_in',
  PROJECT_ISSUE_OUT: 'stock.movements.type.project_issue_out',
  PROJECT_RETURN_IN: 'stock.movements.type.project_return_in',
  RECEIPT_REVERSAL_OUT: 'stock.movements.type.receipt_reversal_out',
  OWNERSHIP_CORRECTION_OUT: 'stock.movements.type.ownership_correction_out',
  OWNERSHIP_CORRECTION_IN: 'stock.movements.type.ownership_correction_in',
  SHIPMENT_OUT: 'stock.movements.type.shipment_out'
};

export function formatStockMovementType(t, type) {
  const key = STOCK_MOVEMENT_TYPE_I18N[type];
  return key ? t(key) : type;
}
