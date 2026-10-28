/**
 * AppShell — sidebar, topbar, nav API, UserMenu, notifications, locale sync
 */
import {
  t,
  getLocale,
  setLocale,
  supportedLocales,
  applyTranslations,
  applyServerPreferredLocale
} from './i18n.js';
import { loadSessionPermissions, hasPermission, applyPermissionGate } from './permission-gate.js';
import { installFiscalCorrection } from './fiscal-correction.js';

const SIDEBAR_KEY = 'fos_sidebar_collapsed';
const NAV_OPEN_MODULE_KEY = 'fos_nav_open_module';
const NAV_OPEN_SECTION_KEY = 'fos_nav_open_section';
const NAV_ROOT_MODULE_KEY = 'core';

const svg = (paths) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${paths}</svg>`;

const ICONS = {
  home: svg('<path d="M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1V9.5z"/>'),
  projects: svg('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'),
  stock: svg('<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7l8.7 5 8.7-5M12 22V12"/>'),
  admin: svg('<circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>'),
  hr: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>'),
  finance: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'),
  purchasing: svg('<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/>'),
  products: svg('<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>'),
  warehouses: svg('<path d="M3 21h18M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/>'),
  units: svg('<path d="M4 7h16M4 12h10M4 17h7"/>'),
  receipts: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16l4-2 4 2 4-2 4 2V8z"/><path d="M14 2v6h6"/>'),
  control: svg('<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
  out: svg('<path d="M7 17L17 7M9 7h8v8"/>'),
  movements: svg('<path d="M3 12h18M7 8l-4 4 4 4M17 16l4-4-4-4"/>'),
  brands: svg('<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1.5"/>'),
  categories: svg('<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>'),
  shipment: svg('<path d="M3 7h11v10H3zM14 10h4l3 3v4h-7z"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>'),
  employees: svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  personel: svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  attendance: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
  monthly: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h.01M12 14h.01M16 14h.01"/>'),
  annual_leave: svg('<path d="M8 2v4M16 2v4M3 10h18"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M8 15h8"/>'),
  payroll: svg('<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M12 10v4M10 12h4"/>'),
  compensation: svg('<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>'),
  departments: svg('<rect x="8" y="3" width="8" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v3M6 16v-2a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v2"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9c.3.6.9 1 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  users: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/>'),
  roles: svg('<path d="M12 3l8 4v5c0 5-3.4 7.6-8 9-4.6-1.4-8-4-8-9V7z"/>'),
  permissions: svg('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 5l3 3"/>'),
  positions: svg('<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M8 4H6a2 2 0 0 0-2 2v14h16V6a2 2 0 0 0-2-2h-2"/>'),
  logs: svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
  registry: svg('<path d="M12 2l8 4.5v11L12 22l-8-4.5v-11z"/><path d="M12 22V12M12 12L4 7.5M12 12l8-4.5"/>'),
  migrations: svg('<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>'),
  telegram: svg('<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>'),
  approvals: svg('<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>'),
  accounts: svg('<path d="M3 10l9-6 9 6M4 10v9h16v-9M9 19v-5h6v5"/>'),
  opening: svg('<path d="M4 19V5M4 5h10l-2 4 2 4H4"/>'),
  money: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v10M9.5 9.5c.6-.8 1.5-1.2 2.5-1.2 1.6 0 2.5.9 2.5 2s-.9 1.8-2.5 2-2.5.8-2.5 2 .9 2 2.5 2c1 0 1.9-.4 2.5-1.2"/>'),
  fx: svg('<path d="M4 8h11l-3-3M20 16H9l3 3"/>'),
  daily: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  advance: svg('<path d="M12 2v20M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>'),
  cash: svg('<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/>'),
  transfer: svg('<path d="M7 7h13l-3-3M17 17H4l3 3"/>'),
  card_load: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M12 15h4"/>'),
  card_spend: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M8 15h4"/>'),
  card_refund: svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>'),
  reversal: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  companies: svg('<path d="M3 21h18M6 21V5h8v16M14 9h4v12"/><path d="M9 8h2M9 12h2M9 16h2"/>'),
  parties: svg('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>'),
  customers: svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  suppliers: svg('<path d="M3 7h11v8H3zM14 10h4l3 3v2h-7z"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/>'),
  work_areas: svg('<path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11z"/><circle cx="12" cy="10" r="2"/>'),
  bills: svg('<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>'),
  pay_requests: svg('<path d="M12 2v6M12 22v-6M4.9 6.5l4.2 2.5M14.9 15l4.2 2.5M4.9 17.5l4.2-2.5M14.9 9l4.2-2.5"/>'),
  payables: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  receivables: svg('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  list: svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
  quotes: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16l4-2 4 2 4-2 4 2V8z"/><path d="M14 2v6h6M8 13h8"/>'),
  expenses: svg('<path d="M4 4h16v16H4z"/><path d="M8 9h8M8 13h5"/>'),
  create: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>'),
  requests: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16h16V8z"/><path d="M14 2v6h6M12 18v-6M9 15h6"/>'),
  orders: svg('<path d="M6 2h9l3 3v17H6z"/><path d="M9 11h6M9 15h6"/>'),
  payments: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'),
  default: svg('<rect x="3" y="3" width="18" height="18" rx="2"/>')
};

let shellBound = false;
let navGroupsCache = [];

function iconFor(key) {
  return ICONS[key] || ICONS.default;
}

function iconForPage(page) {
  const tail = String(page?.pageKey || '').split('.').pop();
  if (tail && tail !== 'hub' && ICONS[tail]) return ICONS[tail];
  return iconFor(page?.icon || tail);
}

const mobileNavQuery = window.matchMedia('(max-width: 768px)');

function restoreSidebarState() {
  const collapsed = !mobileNavQuery.matches && localStorage.getItem(SIDEBAR_KEY) === '1';
  document.body.classList.toggle('fos-nav-collapsed', collapsed);
}

function setMobileNavOpen(open) {
  document.body.classList.toggle('fos-nav-mobile-open', open);
  const btn = document.getElementById('fosSidebarToggle');
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function bindSidebarToggle() {
  const btn = document.getElementById('fosSidebarToggle');
  if (!btn) return;
  btn.addEventListener('click', () => {
    if (mobileNavQuery.matches) {
      setMobileNavOpen(!document.body.classList.contains('fos-nav-mobile-open'));
      return;
    }
    document.body.classList.toggle('fos-nav-collapsed');
    localStorage.setItem(
      SIDEBAR_KEY,
      document.body.classList.contains('fos-nav-collapsed') ? '1' : '0'
    );
  });

  const backdrop = document.createElement('div');
  backdrop.className = 'fos-nav-backdrop';
  backdrop.addEventListener('click', () => setMobileNavOpen(false));
  document.body.appendChild(backdrop);

  document.getElementById('fosNav')?.addEventListener('click', (e) => {
    if (mobileNavQuery.matches && e.target.closest('a[href]')) setMobileNavOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('fos-nav-mobile-open')) setMobileNavOpen(false);
  });
  mobileNavQuery.addEventListener('change', () => {
    setMobileNavOpen(false);
    restoreSidebarState();
  });
}

export function bindLangSwitcher() {
  const wrap = document.getElementById('fosLangSwitcher');
  if (!wrap) return;
  wrap.innerHTML = supportedLocales
    .map(
      (code) =>
        `<button type="button" data-lang="${code}" class="${code === getLocale() ? 'active' : ''}">${code.toUpperCase()}</button>`
    )
    .join('');
  wrap.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await setLocale(btn.dataset.lang);
      wrap.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
      if (navGroupsCache.length) renderNavGroups(navGroupsCache);
    });
  });
}

function ensureFxBadge() {
  let badge = document.getElementById('fosFxBadge');
  if (badge) return badge;
  const actions = document.getElementById('fosTopbarActions');
  const lang = document.getElementById('fosLangSwitcher');
  if (!actions) return null;

  const wrap = document.createElement('div');
  wrap.id = 'fosFxWrap';
  wrap.className = 'fos-fx-wrap';

  badge = document.createElement('span');
  badge.id = 'fosFxBadge';
  badge.className = 'fos-fx-badge fos-fx-badge--loading';
  badge.setAttribute('role', 'status');
  badge.setAttribute('aria-live', 'polite');
  badge.dataset.i18nTitle = 'shell.fx.info_only';

  const edit = document.createElement('button');
  edit.type = 'button';
  edit.id = 'fosFxEdit';
  edit.className = 'fos-fx-edit';
  edit.dataset.perm = 'system.money.manage';
  edit.dataset.i18nTitle = 'shell.fx.update';
  edit.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  edit.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleFxEditor();
  });

  const editor = document.createElement('div');
  editor.id = 'fosFxEditor';
  editor.className = 'fos-fx-editor';
  editor.hidden = true;
  editor.innerHTML = `
    <label for="fosFxInput" id="fosFxInputLabel"></label>
    <input id="fosFxInput" inputmode="decimal" autocomplete="off" />
    <p class="fos-field-hint" data-i18n="shell.fx.manual_hint"></p>
    <p id="fosFxError" class="fos-alert fos-alert-error" hidden></p>
    <div class="fos-fx-editor-actions">
      <button type="button" class="fos-btn fos-btn-primary fos-btn-sm" id="fosFxSave" data-i18n="common.save">Kaydet</button>
    </div>`;
  editor.querySelector('#fosFxSave').addEventListener('click', saveManualFx);
  editor.addEventListener('click', (event) => event.stopPropagation());

  wrap.append(badge, edit, editor);
  if (lang?.nextSibling) actions.insertBefore(wrap, lang.nextSibling);
  else if (lang) lang.after(wrap);
  else actions.prepend(wrap);

  if (!document.documentElement.dataset.fosFxOutside) {
    document.documentElement.dataset.fosFxOutside = '1';
    document.addEventListener('click', () => {
      const panel = document.getElementById('fosFxEditor');
      if (panel) panel.hidden = true;
    });
  }
  applyPermissionGate();
  edit.setAttribute('aria-label', t('shell.fx.update'));
  return badge;
}

function toggleFxEditor() {
  if (!hasPermission('system.money.manage')) return;
  const panel = document.getElementById('fosFxEditor');
  const badge = document.getElementById('fosFxBadge');
  if (!panel) return;
  const willOpen = panel.hidden;
  panel.hidden = !willOpen;
  if (!willOpen) return;
  let payload = {};
  try { payload = JSON.parse(badge?.dataset.fxPayload || '{}'); } catch { payload = {}; }
  const currency = payload.localCurrency || '';
  const label = document.getElementById('fosFxInputLabel');
  if (label) label.textContent = t('shell.fx.manual_label', { currency: currency || '…' });
  const input = document.getElementById('fosFxInput');
  if (input) {
    input.value = payload.rate != null ? String(payload.rate) : '';
    input.focus();
  }
  const error = document.getElementById('fosFxError');
  if (error) error.hidden = true;
  applyTranslations();
}

async function saveManualFx() {
  const input = document.getElementById('fosFxInput');
  const error = document.getElementById('fosFxError');
  try {
    const res = await fetch('/api/system/fx-topbar', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rate: input?.value || '' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || t('shell.fx.invalid'));
    renderFxBadge(data);
    const panel = document.getElementById('fosFxEditor');
    if (panel) panel.hidden = true;
  } catch (err) {
    if (error) {
      error.textContent = err.message || t('shell.fx.invalid');
      error.hidden = false;
    }
  }
}

function formatFxTooltip(data) {
  const parts = [t('shell.fx.info_only')];
  if (data?.source) {
    parts.push(`${t('shell.fx.source')}: ${data.source}`);
  }
  if (data?.fetchedAt) {
    const when = new Date(data.fetchedAt);
    const whenText = Number.isNaN(when.getTime())
      ? data.fetchedAt
      : when.toLocaleString(getLocale());
    parts.push(`${t('shell.fx.updated_at')}: ${whenText}`);
  }
  if (data?.cached) {
    parts.push(t('shell.fx.cached'));
  }
  return parts.join(' · ');
}

function renderFxBadge(data, { loading = false } = {}) {
  const badge = ensureFxBadge();
  if (!badge) return;

  if (loading) {
    badge.textContent = t('shell.fx.loading');
    badge.className = 'fos-fx-badge fos-fx-badge--loading';
    badge.title = t('shell.fx.info_only');
    return;
  }

  const rateNumber = Number(data?.rate);
  const rateText = Number.isFinite(rateNumber)
    ? new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(rateNumber)
    : '';
  if (!data || data.rate == null || !(rateNumber > 0) || rateText === '0,00') {
    badge.textContent = t('shell.fx.unavailable');
    badge.className = 'fos-fx-badge fos-fx-badge--error';
    badge.title = formatFxTooltip(data);
    if (data) badge.dataset.fxPayload = JSON.stringify(data);
    return;
  }

  const local = data.localCurrency || '';
  const formatted =
    local && local !== 'USD' && data.rate != null
      ? formatFxRateLabel(local, data.rate)
      : data.label || 'USD';

  badge.textContent = formatted;
  badge.className = `fos-fx-badge${data.cached ? ' fos-fx-badge--cached' : ''}`;
  badge.title = formatFxTooltip(data);
  if (data) {
    badge.dataset.fxPayload = JSON.stringify(data);
  }
}

function formatFxRateLabel(currency, rate) {
  const rateText = new Intl.NumberFormat('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(rate));
  return t('shell.fx.usd_local_label', { currency, rate: rateText });
}

let fxLoadPromise = null;

export async function refreshTopbarFx({ refresh = false } = {}) {
  renderFxBadge(null, { loading: true });
  try {
    const url = refresh ? '/api/system/fx-topbar?refresh=1' : '/api/system/fx-topbar';
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      renderFxBadge({ rate: null, cached: false });
      return null;
    }
    const data = await res.json();
    renderFxBadge(data);
    return data;
  } catch {
    renderFxBadge({ rate: null, cached: false });
    return null;
  }
}

function loadTopbarFx() {
  if (!fxLoadPromise) {
    fxLoadPromise = refreshTopbarFx().finally(() => {
      fxLoadPromise = null;
    });
  }
  return fxLoadPromise;
}

function closeAllDropdowns() {
  document.querySelectorAll('.fos-dropdown').forEach((el) => {
    el.hidden = true;
  });
  document.querySelectorAll('[aria-expanded="true"]').forEach((el) => {
    el.setAttribute('aria-expanded', 'false');
  });
}

function openDropdown(trigger, panel) {
  closeAllDropdowns();
  panel.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
}

function toggleDropdown(trigger, panel) {
  const willOpen = panel.hidden;
  closeAllDropdowns();
  if (willOpen) {
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  }
}

function showLocaleToast(message) {
  const toast = document.getElementById('fosLocaleToast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(showLocaleToast._timer);
  showLocaleToast._timer = setTimeout(() => {
    toast.hidden = true;
  }, 4000);
}

async function handleLogout() {
  closeAllDropdowns();
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
  window.location.href = '/login.html';
}

function showProfilePlaceholder() {
  closeAllDropdowns();
  const overlay = document.getElementById('fosProfileOverlay');
  if (!overlay) return;
  overlay.hidden = false;
  applyTranslations();
}

function hideProfilePlaceholder() {
  const overlay = document.getElementById('fosProfileOverlay');
  if (overlay) overlay.hidden = true;
}

function openNotificationPanel() {
  const trigger = document.getElementById('fosNotifyBtn');
  const panel = document.getElementById('fosNotifyPanel');
  if (trigger && panel) {
    openDropdown(trigger, panel);
    refreshNotifications().catch(() => {});
    applyTranslations();
  }
}

function ensureNotificationPanel() {
  const panel = document.getElementById('fosNotifyPanel');
  if (!panel || panel.dataset.fosNotifyReady === '1') return panel;
  panel.innerHTML = `
    <div class="fos-notify-panel-head">
      <div class="fos-dropdown-header" data-i18n="shell.notifications.title">${t('shell.notifications.title')}</div>
      <div class="fos-notify-panel-actions">
        <button type="button" class="fos-btn fos-btn-ghost fos-btn-sm" id="fosNotifyMarkAll" data-i18n="notifications.mark_all_read">${t('notifications.mark_all_read')}</button>
        <button type="button" class="fos-btn fos-btn-ghost fos-btn-sm fos-btn-danger-text" id="fosNotifyClearAll" data-i18n="notifications.clear_all">${t('notifications.clear_all')}</button>
      </div>
    </div>
    <div class="fos-notify-list" id="fosNotifyList" role="list"></div>
    <p class="fos-dropdown-empty" id="fosNotifyEmpty" hidden data-i18n="notifications.empty">${t('notifications.empty')}</p>
  `;
  panel.dataset.fosNotifyReady = '1';
  panel.querySelector('#fosNotifyMarkAll')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      const res = await fetch('/api/notifications/read-all', { method: 'POST', credentials: 'include' });
      if (!res.ok) {
        showLocaleToast(t('notifications.action_failed'));
        return;
      }
      await refreshNotifications();
    } catch {
      showLocaleToast(t('notifications.action_failed'));
    }
  });
  panel.querySelector('#fosNotifyClearAll')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      const res = await fetch('/api/notifications/clear-all', { method: 'POST', credentials: 'include' });
      if (!res.ok) {
        showLocaleToast(t('notifications.action_failed'));
        return;
      }
      notificationsCache = [];
      updateNotifyBadge(0);
      renderNotificationList([]);
    } catch {
      showLocaleToast(t('notifications.action_failed'));
    }
  });
  panel.querySelector('#fosNotifyList')?.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-notification-id]');
    if (!item) return;
    e.stopPropagation();
    const id = item.dataset.notificationId;
    const notification = notificationsCache.find((n) => String(n.id) === String(id)) || {
      entityType: item.dataset.entityType,
      entityId: item.dataset.entityId,
      moduleKey: item.dataset.moduleKey,
      notificationType: item.dataset.notificationType
    };
    try {
      await fetch(`/api/notifications/${id}/read`, { method: 'POST', credentials: 'include' });
      await refreshNotifications();
    } catch {
      /* ignore */
    }
    navigateFromNotification(notification);
  });
  return panel;
}

function resolveNotificationTarget(notification = {}) {
  const entityType = notification.entityType || '';
  const entityId = notification.entityId;
  const moduleKey = notification.moduleKey || '';

  if (entityType === 'approval_request') {
    const link = String(notification.messageVars?.link || '');
    if (/^\/[a-z0-9-]+\.html(#[a-z0-9-]+)?$/i.test(link)) return link;
  }
  if (entityType === 'project' && entityId) {
    return `/projects.html?projectId=${encodeURIComponent(entityId)}#list`;
  }
  if (entityType === 'warehouse' && entityId) {
    return `/stock.html?warehouseId=${encodeURIComponent(entityId)}#warehouses`;
  }
  if (entityType === 'warehouse_delete_request' && entityId) {
    return `/stock.html?deleteRequestId=${encodeURIComponent(entityId)}#warehouses`;
  }
  if (notification.notificationType === 'purchasing_revision_requested') {
    return '/purchasing.html?bucket=revision#requests';
  }
  if (moduleKey === 'projects') return '/projects.html';
  if (moduleKey === 'stock') return '/stock.html';
  if (moduleKey === 'admin') return '/admin.html';
  return null;
}

function navigateFromNotification(notification = {}) {
  const href = resolveNotificationTarget(notification);
  if (!href) return false;
  closeAllDropdowns();
  window.location.href = href;
  return true;
}

function formatNotificationTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(getLocale());
}

function renderNotificationText(notification) {
  const vars = notification.messageVars || {};
  return {
    title: t(notification.titleI18nKey),
    message: t(notification.messageI18nKey, vars)
  };
}

function updateNotifyBadge(unreadCount) {
  const badge = document.getElementById('fosNotifyBadge');
  if (!badge) return;
  const n = Number(unreadCount) || 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n <= 0;
  badge.classList.toggle('fos-notify-badge-active', n > 0);
}

function renderNotificationList(notifications = []) {
  ensureNotificationPanel();
  const list = document.getElementById('fosNotifyList');
  const empty = document.getElementById('fosNotifyEmpty');
  if (!list || !empty) return;

  if (!notifications.length) {
    list.innerHTML = '';
    empty.hidden = false;
    return;
  }

  empty.hidden = true;
  list.innerHTML = notifications
    .map((n) => {
      const { title, message } = renderNotificationText(n);
      const readLabel = n.isRead ? t('notifications.read') : t('notifications.unread');
      return `
        <button type="button" class="fos-notify-item${n.isRead ? ' is-read' : ''}${resolveNotificationTarget(n) ? ' is-actionable' : ''}"
          data-notification-id="${n.id}"
          data-entity-type="${n.entityType || ''}"
          data-entity-id="${n.entityId || ''}"
          data-module-key="${n.moduleKey || ''}"
          data-notification-type="${n.notificationType || ''}"
          role="listitem"
          title="${readLabel}">
          <div class="fos-notify-item-title">${escapeNotifyHtml(title)}</div>
          <div class="fos-notify-item-message">${escapeNotifyHtml(message)}</div>
          <div class="fos-notify-item-meta">
            <span>${formatNotificationTime(n.createdAt)}</span>
            <span class="fos-notify-item-status">${readLabel}</span>
          </div>
        </button>
      `;
    })
    .join('');
}

function escapeNotifyHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let notificationsCache = [];
let notificationPollTimer = null;

function startNotificationPolling(intervalMs = 45000) {
  if (notificationPollTimer) clearInterval(notificationPollTimer);
  notificationPollTimer = setInterval(() => {
    refreshNotifications().catch(() => {});
  }, intervalMs);
}

export async function refreshNotifications() {
  try {
    const res = await fetch('/api/notifications', { credentials: 'include' });
    if (!res.ok) return null;
    const data = await res.json();
    notificationsCache = data.notifications || [];
    updateNotifyBadge(data.unreadCount);
    renderNotificationList(notificationsCache);
    return data;
  } catch {
    return null;
  }
}

function bindShellControls() {
  if (shellBound) return;
  shellBound = true;

  const notifyBtn = document.getElementById('fosNotifyBtn');
  const notifyPanel = document.getElementById('fosNotifyPanel');
  const userTrigger = document.getElementById('fosUserMenuTrigger');
  const userMenu = document.getElementById('fosUserMenu');
  const profileClose = document.getElementById('fosProfileClose');
  const profileOverlay = document.getElementById('fosProfileOverlay');

  if (notifyBtn && notifyPanel) {
    ensureNotificationPanel();
    notifyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDropdown(notifyBtn, notifyPanel);
      refreshNotifications().catch(() => {});
      applyTranslations();
    });
  }

  if (userTrigger && userMenu) {
    userTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDropdown(userTrigger, userMenu);
      applyTranslations();
    });
  }

  if (userMenu) {
    userMenu.addEventListener('click', (e) => {
      const item = e.target.closest('[data-shell-action]');
      if (!item) return;
      const action = item.getAttribute('data-shell-action');
      if (action === 'logout') {
        e.preventDefault();
        handleLogout();
      } else if (action === 'profile') {
        e.preventDefault();
        showProfilePlaceholder();
      } else if (action === 'notifications') {
        e.preventDefault();
        openNotificationPanel();
      }
    });
  }

  if (profileClose) {
    profileClose.addEventListener('click', hideProfilePlaceholder);
  }

  if (profileOverlay) {
    profileOverlay.addEventListener('click', (e) => {
      if (e.target === profileOverlay) hideProfilePlaceholder();
    });
  }

  document.addEventListener('click', () => closeAllDropdowns());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllDropdowns();
      hideProfilePlaceholder();
    }
  });

  document.addEventListener('fos:locale-sync-failed', () => {
    showLocaleToast(t('shell.locale.update_error'));
  });

  document.addEventListener('fos:locale-changed', () => {
    const badge = document.getElementById('fosFxBadge');
    if (badge && badge.dataset.fxPayload) {
      try {
        renderFxBadge(JSON.parse(badge.dataset.fxPayload));
      } catch {
        /* ignore */
      }
    }
    if (notificationsCache.length) renderNotificationList(notificationsCache);
    if (navGroupsCache.length) renderNavGroups(navGroupsCache);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshNotifications().catch(() => {});
    }
  });

  window.addEventListener('hashchange', syncNavActiveFromLocation);
  window.addEventListener('popstate', syncNavActiveFromLocation);
}

function navPageHref(path) {
  const raw = String(path || '').trim();
  if (!raw) return '';
  const [file, hash] = raw.split('#');
  if (!file) return '';
  return hash ? `/${file}#${hash}` : `/${file}`;
}

function navPageLabel(page) {
  const key = page?.nameI18nKey;
  if (key) {
    const label = t(key);
    if (label && label !== key) return label;
  }
  const fallbackKey = String(page?.pageKey || '').split('.').pop();
  return fallbackKey || t('nav.untitled_page');
}

function navPagesForGroup(group) {
  return (group?.pages || []).filter((page) => navPageHref(page.path));
}

function isNavPageActive(page) {
  const group = navGroupsCache.find((g) =>
    (g.pages || []).some((p) => p.pageKey === page?.pageKey)
  );
  if (group) return resolveActiveNavPageKeyForGroup(group) === page.pageKey;

  const [path, hash] = String(page?.path || '').split('#');
  const currentPath = window.location.pathname.replace(/^\//, '');
  const currentHash = (window.location.hash || '').replace(/^#/, '');
  if (currentPath !== path) return false;
  if (hash) return currentHash === hash;
  if (page?.isHub) return !currentHash;
  return !currentHash;
}

function resolveActiveNavPageKeyForGroup(group) {
  const currentPath = window.location.pathname.replace(/^\//, '');
  const currentHash = (window.location.hash || '').replace(/^#/, '');
  let bestKey = null;
  let bestScore = -1;

  for (const page of group?.pages || []) {
    const [path, hash] = String(page.path || '').split('#');
    if (path !== currentPath) continue;

    if (hash) {
      const alias = { cash: 'money', transfer: 'money', 'card-load': 'money' };
      const effectiveHash = alias[currentHash] || currentHash;
      if (hash !== effectiveHash) continue;
      const score = currentHash === hash ? 200 : 100;
      if (score > bestScore) {
        bestScore = score;
        bestKey = page.pageKey;
      }
      continue;
    }

    if (currentHash) {
      if (path === 'companies.html' && (currentHash === 'customers' || currentHash === 'suppliers')) {
        const score = page.isHub ? 50 : 10;
        if (score > bestScore) {
          bestScore = score;
          bestKey = page.pageKey;
        }
      }
      continue;
    }

    const score = page.isHub ? 50 : 10;
    if (score > bestScore) {
      bestScore = score;
      bestKey = page.pageKey;
    }
  }

  return bestKey;
}

export function syncNavActiveFromLocation() {
  const nav = document.getElementById('fosNav');
  if (!nav || !navGroupsCache.length) return;

  const activeKeys = new Set();
  for (const group of navGroupsCache) {
    const key = resolveActiveNavPageKeyForGroup(group);
    if (key) activeKeys.add(key);
  }

  nav.querySelectorAll('[data-page-key]').forEach((el) => {
    el.classList.toggle('active', activeKeys.has(el.dataset.pageKey));
  });

  nav.querySelectorAll('.fos-nav-section').forEach((section) => {
    const childActive = [...section.querySelectorAll('[data-page-key]')].some((el) => el.classList.contains('active'));
    const toggle = section.querySelector('.fos-nav-section-toggle');
    if (childActive) {
      section.classList.add('is-open');
      if (toggle) toggle.setAttribute('aria-expanded', 'true');
      sessionStorage.setItem(NAV_OPEN_SECTION_KEY, section.dataset.sectionKey || '');
      return;
    }
    if (sessionStorage.getItem(NAV_OPEN_SECTION_KEY) !== section.dataset.sectionKey) {
      section.classList.remove('is-open');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    }
  });
}

function findActiveModuleKey(groups) {
  for (const group of groups) {
    if (group.moduleKey === NAV_ROOT_MODULE_KEY) continue;
    for (const page of group.pages || []) {
      if (isNavPageActive(page)) return group.moduleKey;
    }
  }
  return null;
}

function resolveOpenModuleKey(groups) {
  const activeKey = findActiveModuleKey(groups);
  if (activeKey) return activeKey;
  const stored = sessionStorage.getItem(NAV_OPEN_MODULE_KEY);
  if (stored && groups.some((g) => g.moduleKey === stored)) return stored;
  return groups[0]?.moduleKey || null;
}

function setOpenNavModule(moduleKey, { persist = true } = {}) {
  const nav = document.getElementById('fosNav');
  if (!nav) return;
  nav.querySelectorAll('.fos-nav-group').forEach((el) => {
    const isOpen = el.dataset.moduleKey === moduleKey;
    el.classList.toggle('is-open', isOpen);
    const toggle = el.querySelector('.fos-nav-group-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });
  if (persist && moduleKey) sessionStorage.setItem(NAV_OPEN_MODULE_KEY, moduleKey);
}

function bindNavAccordion() {
  const nav = document.getElementById('fosNav');
  if (!nav || nav.dataset.fosNavAccordionBound === '1') return;
  nav.dataset.fosNavAccordionBound = '1';

  nav.addEventListener('click', (e) => {
    const sectionToggle = e.target.closest('.fos-nav-section-toggle');
    if (sectionToggle) {
      e.preventDefault();
      e.stopPropagation();
      const section = sectionToggle.closest('.fos-nav-section');
      if (!section) return;
      const willOpen = !section.classList.contains('is-open');
      section.classList.toggle('is-open', willOpen);
      sectionToggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (willOpen) sessionStorage.setItem(NAV_OPEN_SECTION_KEY, section.dataset.sectionKey || '');
      else if (sessionStorage.getItem(NAV_OPEN_SECTION_KEY) === section.dataset.sectionKey) {
        sessionStorage.removeItem(NAV_OPEN_SECTION_KEY);
      }
      return;
    }

    const toggle = e.target.closest('.fos-nav-group-toggle');
    const hubLink = e.target.closest('.fos-nav-group-hub-link');
    const group = (toggle || hubLink)?.closest('.fos-nav-group');
    if (!group) return;

    const moduleKey = group.dataset.moduleKey;

    if (document.body.classList.contains('fos-nav-collapsed')) {
      e.preventDefault();
      const mod = navGroupsCache.find((g) => g.moduleKey === moduleKey);
      const hubPath = mod?.hubPath || mod?.pages?.find((p) => p.isHub)?.path || mod?.pages?.[0]?.path;
      if (hubPath) window.location.href = navPageHref(hubPath);
      return;
    }

    if (hubLink && !toggle) return;

    if (!toggle) return;
    e.preventDefault();

    const willOpen = !group.classList.contains('is-open');
    if (willOpen) {
      setOpenNavModule(moduleKey);
    } else {
      group.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
      sessionStorage.removeItem(NAV_OPEN_MODULE_KEY);
    }
  });
}

function navSectionOpen(sectionKey, members) {
  if (members.some((page) => isNavPageActive(page))) return true;
  return sessionStorage.getItem(NAV_OPEN_SECTION_KEY) === sectionKey;
}

function renderNavSection(sectionKey, members) {
  const head = members.find((page) => page.navSectionI18nKey && page.navSectionPath) || members[0];
  const labelKey = head.navSectionI18nKey || '';
  const label = labelKey ? t(labelKey) : sectionKey;
  const href = navPageHref(head.navSectionPath || head.path);
  if (!href || !members.length) return '';
  const sectionPath = head.navSectionPath || head.path;
  const listed = members.filter((page) => !(page.path === sectionPath && (page.nameI18nKey || '') === labelKey));
  if (!listed.length) return renderNavPageLink(head, { subitem: true });
  const childrenSource = listed;
  const open = navSectionOpen(sectionKey, members);
  const sectionActive = members.some((page) => page.path === sectionPath && isNavPageActive(page));
  const children = childrenSource.map((page) => renderNavPageLink(page, { subitem: true })).join('');
  return `<div class="fos-nav-section${open ? ' is-open' : ''}" data-section-key="${sectionKey}">
    <div class="fos-nav-section-trigger">
      <a href="${href}" class="fos-nav-item fos-nav-subitem fos-nav-section-link${sectionActive ? ' active' : ''}" title="${label}">
        ${iconForPage(head)}
        <span${labelKey ? ` data-i18n="${labelKey}"` : ''}>${label}</span>
      </a>
      <button type="button" class="fos-nav-section-toggle" aria-expanded="${open ? 'true' : 'false'}" aria-label="${label}" title="${t('nav.toggle_module')}">
        <svg class="fos-nav-section-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>
      </button>
    </div>
    <div class="fos-nav-section-body">${children}</div>
  </div>`;
}

function renderNavChildren(pages) {
  const rendered = new Set();
  const html = [];
  for (const page of pages) {
    if (rendered.has(page.pageKey)) continue;
    if (!page.navSectionKey) {
      rendered.add(page.pageKey);
      html.push(renderNavPageLink(page, { subitem: true }));
      continue;
    }
    const members = pages.filter((item) => item.navSectionKey === page.navSectionKey && navPageHref(item.path));
    members.forEach((item) => rendered.add(item.pageKey));
    if (!members.length) continue;
    html.push(renderNavSection(page.navSectionKey, members));
  }
  return html.join('');
}

function renderNavPageLink(page, { subitem = false } = {}) {
  const href = navPageHref(page.path);
  if (!href) return '';
  const active = isNavPageActive(page);
  const label = navPageLabel(page);
  const i18nKey = page.nameI18nKey || '';
  const cls = subitem ? 'fos-nav-item fos-nav-subitem' : 'fos-nav-item';
  return `<a href="${href}" class="${cls}${active ? ' active' : ''}" data-page-key="${page.pageKey}" title="${label}">
    ${iconForPage(page)}
    <span${i18nKey ? ` data-i18n="${i18nKey}"` : ''}>${label}</span>
  </a>`;
}

function renderCoreNavItem(group) {
  const page = (group.pages || []).find((p) => p.isHub) || group.pages?.[0];
  if (!page || !navPageHref(page.path)) return '';
  const active = isNavPageActive(page);
  const href = navPageHref(page.path);
  const label = navPageLabel(page);
  const i18nKey = page.nameI18nKey || '';
  return `<a href="${href}" class="fos-nav-item fos-nav-item-root${active ? ' active' : ''}" data-page-key="${page.pageKey}" title="${label}">
    ${iconFor(page.icon || group.icon || 'home')}
    <span${i18nKey ? ` data-i18n="${i18nKey}"` : ''}>${label}</span>
  </a>`;
}

function renderNavGroups(groups = []) {
  const nav = document.getElementById('fosNav');
  if (!nav) return;

  navGroupsCache = groups;
  const rootGroups = groups.filter((g) => g.moduleKey === NAV_ROOT_MODULE_KEY);
  const moduleGroups = groups.filter((g) => g.moduleKey !== NAV_ROOT_MODULE_KEY);
  const openKey = resolveOpenModuleKey(moduleGroups);

  if (!groups.length) {
    nav.innerHTML = `<div class="fos-empty-state"><p data-i18n="nav.empty">${t('nav.empty')}</p></div>`;
    return;
  }

  const rootHtml = rootGroups.map(renderCoreNavItem).join('');
  const accordionHtml = moduleGroups
    .map((group) => {
      const isOpen = group.moduleKey === openKey;
      const pages = navPagesForGroup(group);
      if (!pages.length) return '';

      const hubPage = pages.find((p) => p.isHub) || pages[0];
      const hubPath = group.hubPath || hubPage?.path || pages[0].path;
      const hubHref = navPageHref(hubPath);
      const hubActive = hubPage && isNavPageActive(hubPage);
      const moduleLabel = t(group.nameI18nKey);
      const children = renderNavChildren(pages);

      return `<div class="fos-nav-group${isOpen ? ' is-open' : ''}" data-module-key="${group.moduleKey}">
        <div class="fos-nav-group-trigger">
          <a href="${hubHref}" class="fos-nav-group-hub-link${hubActive ? ' active' : ''}" data-page-key="${hubPage?.pageKey || ''}" title="${moduleLabel}">
            ${iconFor(group.icon || group.moduleKey)}
            <span data-i18n="${group.nameI18nKey}">${moduleLabel}</span>
          </a>
          <button type="button" class="fos-nav-group-toggle" aria-expanded="${isOpen ? 'true' : 'false'}" aria-label="${moduleLabel}" title="${t('nav.toggle_module')}">
            <svg class="fos-nav-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>
          </button>
        </div>
        <div class="fos-nav-group-body">${children}</div>
      </div>`;
    })
    .join('');

  nav.innerHTML = rootHtml + accordionHtml;

  bindNavAccordion();
  applyTranslations();
  syncNavActiveFromLocation();
  if (openKey) sessionStorage.setItem(NAV_OPEN_MODULE_KEY, openKey);
}

function renderNav(data = {}) {
  if (Array.isArray(data.groups) && data.groups.length) {
    renderNavGroups(data.groups);
    return;
  }
  renderNavGroups(groupFlatNavItems(data.items || []));
}

function groupFlatNavItems(items = []) {
  const map = new Map();
  items.forEach((item) => {
    const mod = item.moduleKey || 'core';
    if (!map.has(mod)) {
      map.set(mod, {
        moduleKey: mod,
        nameI18nKey: `nav.module.${mod}`,
        icon: item.icon || mod,
        pages: []
      });
    }
    map.get(mod).pages.push({ ...item, isHub: String(item.pageKey || '').endsWith('.hub') });
  });
  return [...map.values()].map((group) => {
    const pages = navPagesForGroup(group);
    return {
      ...group,
      hubPath: pages.find((p) => p.isHub)?.path || pages[0]?.path || null,
      pages
    };
  }).filter((group) => group.pages.length > 0);
}

async function loadNav() {
  try {
    const res = await fetch('/api/nav', { credentials: 'include' });
    if (!res.ok) return;
    const data = await res.json();
    renderNav(data);
  } catch {
    /* sunucu kapalı / ağ hatası — menü boş kalır, sayfa çökmez */
  }
}

function renderUserBadge(user) {
  const badge = document.getElementById('fosSuperBadge');
  const avatar = document.getElementById('fosAvatar');
  const menuName = document.getElementById('fosUserMenuName');
  const breadcrumb = document.getElementById('fosBreadcrumbUser');

  if (user?.isSuperAdmin && badge) badge.hidden = false;
  if (avatar && user?.displayName) {
    avatar.textContent = user.displayName.slice(0, 2).toUpperCase();
    avatar.title = user.displayName;
  }
  if (menuName && user?.displayName) {
    menuName.textContent = user.displayName;
    menuName.title = user.displayName;
  }
  if (breadcrumb && user?.displayName) {
    breadcrumb.innerHTML = `<strong>${user.displayName}</strong>`;
  }
}

export async function refreshNav() {
  await loadNav();
  applyTranslations();
}

export async function initAppShell(options = {}) {
  installFiscalCorrection();
  restoreSidebarState();
  bindSidebarToggle();
  bindShellControls();

  const session = await loadSessionPermissions();
  if (!session?.user) {
    if (options.requireAuth !== false) {
      window.location.href = '/login.html';
    }
    return null;
  }

  const onChangePasswordPage = window.location.pathname.endsWith('change-password.html');
  if (session.user.mustChangePassword && !onChangePasswordPage) {
    window.location.href = '/change-password.html';
    return null;
  }

  if (session.user.preferredLocale) {
    await applyServerPreferredLocale(session.user.preferredLocale);
  }
  bindLangSwitcher();
  loadTopbarFx();

  renderUserBadge(session.user);
  await loadNav();
  await refreshNotifications();
  startNotificationPolling();
  applyTranslations();

  document.dispatchEvent(new CustomEvent('fos:shell-ready', { detail: session }));
  return session;
}

export { t, getLocale, setLocale, handleLogout };
