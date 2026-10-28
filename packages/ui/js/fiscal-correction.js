import { t } from './i18n.js';

/**
 * Kapalı mali yıla düşen yazma isteği 423 FISCAL_YEAR_CLOSED döner. Kullanıcının düzeltme yetkisi varsa (canCorrect)
 * gerekçe sorulur ve istek aynı gövdeyle X-Fiscal-Correction-Reason başlığıyla bir kez tekrarlanır.
 * Gerekçe ve geçiş sunucuda fiscal_year_corrections tablosuna yazılır.
 */

const MIN_REASON = 10;
const HEADER = 'X-Fiscal-Correction-Reason';

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function askReason(message) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'fos-modal-backdrop';
    const modal = document.createElement('div');
    modal.className = 'fos-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `
      <div class="fos-modal-header"><h2>${escapeHtml(t('fiscal.correction.title'))}</h2></div>
      <div class="fos-modal-body">
        <p class="fos-alert fos-alert-warning">${escapeHtml(message)}</p>
        <div class="fos-field">
          <label for="fosFiscalReason">${escapeHtml(t('fiscal.correction.reason'))}</label>
          <textarea id="fosFiscalReason" rows="3" maxlength="500"></textarea>
          <p class="fos-field-hint">${escapeHtml(t('fiscal.correction.hint'))}</p>
        </div>
        <p class="fos-alert fos-alert-error" data-fiscal-error hidden></p>
      </div>
      <div class="fos-modal-footer">
        <button type="button" class="fos-btn fos-btn-secondary" data-fiscal-cancel>${escapeHtml(t('common.cancel'))}</button>
        <button type="button" class="fos-btn fos-btn-primary" data-fiscal-confirm>${escapeHtml(t('fiscal.correction.confirm'))}</button>
      </div>`;
    const finish = (value) => {
      backdrop.remove();
      modal.remove();
      resolve(value);
    };
    modal.querySelector('[data-fiscal-cancel]').addEventListener('click', () => finish(null));
    modal.querySelector('[data-fiscal-confirm]').addEventListener('click', () => {
      const reason = modal.querySelector('#fosFiscalReason').value.trim();
      if (reason.length < MIN_REASON) {
        const error = modal.querySelector('[data-fiscal-error]');
        error.textContent = t('fiscal.correction.too_short');
        error.hidden = false;
        return;
      }
      finish(reason);
    });
    document.body.append(backdrop, modal);
    modal.querySelector('#fosFiscalReason').focus();
  });
}

function hasHeader(headers) {
  if (!headers) return false;
  if (headers instanceof Headers) return headers.has(HEADER);
  return Object.keys(headers).some((key) => key.toLowerCase() === HEADER.toLowerCase());
}

function withHeader(headers, value) {
  const next = new Headers(headers || {});
  next.set(HEADER, value);
  return next;
}

export function installFiscalCorrection() {
  if (window.__fosFiscalCorrection) return;
  window.__fosFiscalCorrection = true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const res = await nativeFetch(input, init);
    const method = String(init?.method || 'GET').toUpperCase();
    if (res.status !== 423 || method === 'GET' || typeof input !== 'string' || hasHeader(init?.headers)) return res;
    const data = await res.clone().json().catch(() => null);
    if (!data || data.error !== 'FISCAL_YEAR_CLOSED' || !data.canCorrect) return res;
    const reason = await askReason(data.message || '');
    if (!reason) return res;
    return nativeFetch(input, { ...init, headers: withHeader(init.headers, encodeURIComponent(reason)) });
  };
}
