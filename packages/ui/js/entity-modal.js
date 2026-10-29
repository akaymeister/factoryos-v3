'use strict';

/**
 * Standard entity edit / confirm modal (UI-12, UI-13).
 */
export function createEntityModalController({
  backdropId = 'entityEditModalBackdrop',
  modalId = 'entityEditModal',
  titleId = 'entityEditModalTitle',
  bodyId = 'entityEditModalBody',
  errorId = 'entityEditModalError',
  saveId = 'entityEditModalSave',
  closeId = 'entityEditModalClose',
  cancelId = 'entityEditModalCancel'
} = {}) {
  let defaultSaveLabel = null;
  let onSave = null;
  let bound = false;

  function getEl(id) {
    return document.getElementById(id);
  }

  function bindEvents() {
    if (bound) return;
    bound = true;
    getEl(closeId)?.addEventListener('click', close);
    getEl(cancelId)?.addEventListener('click', close);
    getEl(backdropId)?.addEventListener('click', (e) => {
      if (e.target?.id === backdropId) close();
    });
    getEl(saveId)?.addEventListener('click', async () => {
      const errorEl = getEl(errorId);
      if (errorEl) errorEl.hidden = true;
      try {
        const ok = await onSave?.();
        if (ok !== false) close();
      } catch (err) {
        if (errorEl) {
          errorEl.textContent = err.message || String(err);
          errorEl.hidden = false;
        }
      }
    });
  }

  function resetSaveButton() {
    const saveBtn = getEl(saveId);
    if (!saveBtn) return;
    saveBtn.classList.remove('fos-btn-danger');
    saveBtn.classList.add('fos-btn-primary');
    if (defaultSaveLabel) saveBtn.textContent = defaultSaveLabel;
  }

  function open({ title, bodyHtml, onSave: saveHandler, saveLabel, saveDanger = false, modalClass = null }) {
    bindEvents();
    onSave = saveHandler;
    const modalEl = getEl(modalId);
    if (modalEl) {
      modalEl.classList.remove('fos-modal-lg', 'fos-modal-xl', 'fos-modal-xxl', 'fos-modal-doc', 'fos-modal-order', 'fos-modal-receipt', 'fos-modal-company', 'fos-modal-product');
      if (modalClass) {
        String(modalClass).split(/\s+/).filter(Boolean).forEach((cls) => modalEl.classList.add(cls));
      }
    }
    getEl(titleId).textContent = title;
    getEl(bodyId).innerHTML = bodyHtml;
    getEl(errorId).hidden = true;
    getEl(backdropId).hidden = false;
    getEl(modalId).hidden = false;
    document.body.classList.add('fos-drawer-open');
    const saveBtn = getEl(saveId);
    if (saveBtn && !defaultSaveLabel) defaultSaveLabel = saveBtn.textContent;
    if (saveBtn) {
      saveBtn.textContent = saveLabel || defaultSaveLabel || '';
      saveBtn.classList.toggle('fos-btn-danger', saveDanger);
      saveBtn.classList.toggle('fos-btn-primary', !saveDanger);
    }
    getEl(bodyId).querySelector('input, textarea, select')?.focus();
  }

  function close() {
    getEl(backdropId).hidden = true;
    const modalEl = getEl(modalId);
    if (modalEl) {
      modalEl.hidden = true;
      modalEl.classList.remove('fos-modal-lg', 'fos-modal-xl', 'fos-modal-xxl', 'fos-modal-doc', 'fos-modal-order', 'fos-modal-receipt', 'fos-modal-company', 'fos-modal-product');
    }
    document.body.classList.remove('fos-drawer-open');
    onSave = null;
    getEl(bodyId).innerHTML = '';
    resetSaveButton();
  }

  function confirm({ title, message, confirmLabel, onConfirm, danger = true }) {
    open({
      title,
      bodyHtml: `<p>${message}</p>`,
      saveLabel: confirmLabel,
      saveDanger: danger,
      onSave: onConfirm
    });
  }

  return { open, close, confirm };
}
