'use strict';

/**
 * Admin Panel — settings modal + navigation helpers (Final Cleanup)
 */

export function createSettingsModalController({ t, hasPermission }) {
  let backdrop = null;
  let modal = null;
  let titleEl = null;
  let bodyEl = null;
  let errorEl = null;
  let onSave = null;

  function ensureDom() {
    if (backdrop) return;
    backdrop = document.getElementById('settingsEditModalBackdrop');
    modal = document.getElementById('settingsEditModal');
    titleEl = document.getElementById('settingsEditModalTitle');
    bodyEl = document.getElementById('settingsEditModalBody');
    errorEl = document.getElementById('settingsEditModalError');
    document.getElementById('settingsEditModalClose')?.addEventListener('click', close);
    document.getElementById('settingsEditModalCancel')?.addEventListener('click', close);
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    document.getElementById('settingsEditModalSave')?.addEventListener('click', async () => {
      if (!onSave) return;
      errorEl.hidden = true;
      try {
        const ok = await onSave();
        if (ok !== false) close();
      } catch (err) {
        errorEl.textContent = err.message || t('admin.settings.update_error');
        errorEl.hidden = false;
      }
    });
  }

  function open({ title, bodyHtml, saveHandler }) {
    ensureDom();
    onSave = saveHandler;
    titleEl.textContent = title;
    bodyEl.innerHTML = bodyHtml;
    errorEl.hidden = true;
    backdrop.hidden = false;
    modal.hidden = false;
    document.body.classList.add('fos-drawer-open');
    bodyEl.querySelector('input, textarea, select')?.focus();
  }

  function close() {
    if (!backdrop) return;
    backdrop.hidden = true;
    modal.hidden = true;
    document.body.classList.remove('fos-drawer-open');
    onSave = null;
    bodyEl.innerHTML = '';
  }

  function showError(msg) {
    ensureDom();
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }

  return { open, close, showError };
}

export function companyLogoFallback(name) {
  const n = String(name || '').trim();
  if (!n) return 'FO';
  const parts = n.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return n.slice(0, 2).toUpperCase();
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Dosya okunamadı'));
    reader.readAsDataURL(file);
  });
}

export function moduleLabelKey(moduleKey) {
  if (!moduleKey || moduleKey === 'core') return 'admin.permissions.module_core';
  if (moduleKey === 'admin') return 'admin.permissions.module_admin';
  return null;
}

export function friendlyModuleLabel(moduleKey, t) {
  const named = `module.${moduleKey}.name`;
  const fromModule = t(named);
  if (fromModule && fromModule !== named) return fromModule;
  const key = moduleLabelKey(moduleKey);
  if (key) return t(key);
  return moduleKey || t('admin.permissions.module_core');
}

export function activateAdminTab(tabName) {
  const tab = document.querySelector(`.fos-tab[data-tab="${tabName}"]`);
  if (tab && !tab.hidden) {
    tab.click();
    return true;
  }
  return false;
}

export function handleAdminHash() {
  const hash = (location.hash || '').replace(/^#/, '');
  if (!hash) return;
  const map = {
    registry: 'registry',
    users: 'users',
    settings: 'settings',
    permissions: 'permissions',
    roles: 'roles',
    positions: 'positions',
    logs: 'logs',
    migrations: 'migrations',
    backup: 'hub',
    'temp-access': 'settings',
    'remote-access': 'settings',
    'dashboard-mgmt': 'hub'
  };
  const tab = map[hash] || hash;
  if (activateAdminTab(tab)) {
    if (hash === 'remote-access' || hash === 'temp-access') {
      document.getElementById('settingsRemoteAccess')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

export function bindHubCardNavigation() {
  document.getElementById('adminHubCards')?.addEventListener('click', (e) => {
    const card = e.target.closest('.fos-hub-card');
    if (!card || card.classList.contains('fos-hub-card-next')) return;
    const href = card.getAttribute('href') || '';
    if (!href || href === '#') {
      e.preventDefault();
      return;
    }
    if (href.includes('#')) {
      e.preventDefault();
      const hash = href.split('#')[1];
      location.hash = hash;
      handleAdminHash();
    }
  });
}
