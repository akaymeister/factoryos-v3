/**
 * Stok > Ürünler "Yeni Ürün" penceresi. Talep açma ekranı da aynı formu kullanır.
 */
export function createStockProductModal({
  t,
  escapeHtml,
  fetchJson,
  hasPermission,
  getState,
  modal
}) {
  function computeClientM2M3() {
    const w = Number(document.getElementById('productWidth')?.value);
    const d = Number(document.getElementById('productDepth')?.value);
    const tmm = Number(document.getElementById('productThickness')?.value);
    const m2El = document.getElementById('productM2Helper');
    const m3El = document.getElementById('productM3Helper');
    if (!m2El || !m3El) return;
    let m2 = null;
    let m3 = null;
    if (Number.isFinite(w) && Number.isFinite(d) && w > 0 && d > 0) m2 = (w * d) / 1_000_000;
    if (m2 != null && Number.isFinite(tmm) && tmm > 0) m3 = m2 * (tmm / 1000);
    m2El.textContent = m2 != null ? `${m2.toFixed(2)} m²` : '—';
    m3El.textContent = m3 != null ? `${m3.toFixed(2)} m³` : '—';
  }

  function productForm(row = {}) {
    const state = getState();
    const locked = Boolean(row.hasActivity);
    const whOptions = (state.warehouses || []).map((w) =>
      `<option value="${w.id}"${String(row.warehouseId) === String(w.id) ? ' selected' : ''}>${escapeHtml(w.name)}</option>`
    ).join('');
    const subs = (state.warehouses || []).find((w) => String(w.id) === String(row.warehouseId))?.subcategories || [];
    const subOptions = `<option value="">${t('stock.products.no_subcategory')}</option>${subs.map((s) =>
      `<option value="${s.id}"${String(row.subcategoryId) === String(s.id) ? ' selected' : ''}>${escapeHtml(s.categoryName)}</option>`
    ).join('')}`;
    const unitOptions = (state.units || []).map((u) =>
      `<option value="${u.unitCode}"${row.unitCode === u.unitCode ? ' selected' : ''}>${escapeHtml(u.unitCode)} — ${escapeHtml(u.unitName)}</option>`
    ).join('');

    return `
      <div class="fos-product-modal">
      <p id="productSaveNotice" class="fos-alert fos-alert-success" hidden></p>
      ${locked ? `<p class="fos-field-hint">${t('stock.products.locked_hint')}</p>` : ''}
      <div class="fos-field-row">
        <div class="fos-field"><label>${t('stock.products.field.warehouse')}</label>
          <select id="productWarehouse" required ${locked ? 'disabled' : ''}>${whOptions}</select></div>
        <div class="fos-field"><label>${t('stock.subcategories.title')}</label>
          <select id="productSubcategory" ${locked ? 'disabled' : ''}>${subOptions}</select></div>
      </div>
      <div class="fos-field-row">
        <div class="fos-field"><label>${t('stock.products.field.name')}</label>
          <input id="productMaterialName" value="${escapeHtml(row.materialName || '')}" required /></div>
        <div class="fos-field"><label>${t('stock.products.field.unit')}</label>
          <select id="productUnit" required ${locked ? 'disabled' : ''}>${unitOptions}</select></div>
        <div class="fos-field"><label>${t('stock.products.field.brand')}</label>
          <div class="fos-combo" id="productBrandCombo">
            <input id="productBrandSearch" class="fos-combo-input" type="text" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="productBrandMenu" placeholder="${t('stock.products.brand_search')}" value="${escapeHtml(row.brandName || '')}" />
            <button type="button" class="fos-combo-toggle" id="productBrandToggle" aria-label="${t('stock.products.brand_open')}" tabindex="-1"></button>
            <input type="hidden" id="productBrandId" value="${row.brandId || ''}" data-committed-id="${row.brandId || ''}" />
            <ul class="fos-combo-menu" id="productBrandMenu" role="listbox" hidden></ul>
          </div>
        </div>
      </div>
      <div class="fos-field-row">
        <div class="fos-field"><label>${t('stock.products.field.width')}</label><input id="productWidth" type="number" min="0" step="1" value="${row.widthMm != null ? Math.round(row.widthMm) : ''}" /></div>
        <div class="fos-field"><label>${t('stock.products.field.depth')}</label><input id="productDepth" type="number" min="0" step="1" value="${row.depthMm != null ? Math.round(row.depthMm) : ''}" /></div>
        <div class="fos-field"><label>${t('stock.products.field.thickness')}</label><input id="productThickness" type="number" min="0" step="1" value="${row.thicknessMm != null ? Math.round(row.thicknessMm) : ''}" /></div>
      </div>
      <p class="fos-field-hint">${t('stock.products.measure_hint')} <span id="productM2Helper">—</span> · <span id="productM3Helper">—</span></p>
      <div class="fos-field"><label>${t('stock.products.field.critical_stock')}</label><input id="productCriticalStock" type="number" min="0" step="0.001" value="${row.criticalStockQty ?? ''}" /></div>
      <div class="fos-field"><label>${t('stock.products.field.description')}</label><textarea id="productDescription" rows="2">${escapeHtml(row.description || '')}</textarea></div>
      <div class="fos-field"><label>${t('stock.products.field.code')}</label>
        <input id="productCodePreview" value="${escapeHtml(row.productCode || state.codePreview || '')}" readonly /></div>
      </div>
    `;
  }

  function foldBrand(value) {
    return String(value || '').trim().toLocaleLowerCase('tr-TR');
  }

  function selectableBrands() {
    const selectedId = document.getElementById('productBrandId')?.value || '';
    return (getState().brands || []).filter((b) => b.isActive !== false || String(b.id) === String(selectedId));
  }

  function exactBrand(value) {
    const q = foldBrand(value);
    if (!q) return null;
    return selectableBrands().find((b) => foldBrand(b.brandName) === q) || null;
  }

  function resolveBrand(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    const exact = exactBrand(text);
    if (exact) return exact;
    const matches = selectableBrands().filter((b) => foldBrand(b.brandName).startsWith(foldBrand(text)));
    return matches.length === 1 ? matches[0] : null;
  }

  function bindBrandCombo() {
    const combo = document.getElementById('productBrandCombo');
    const brandSearch = document.getElementById('productBrandSearch');
    const brandIdInput = document.getElementById('productBrandId');
    const menu = document.getElementById('productBrandMenu');
    const toggle = document.getElementById('productBrandToggle');
    if (!combo || !brandSearch || !brandIdInput || !menu || !toggle) return;

    let activeIndex = -1;
    let filtering = false;

    function optionButtons() {
      return [...menu.querySelectorAll('[data-brand-pick]')];
    }

    function setActive(index) {
      const buttons = optionButtons();
      if (!buttons.length) {
        activeIndex = -1;
        return;
      }
      activeIndex = Math.max(0, Math.min(index, buttons.length - 1));
      buttons.forEach((btn, i) => {
        const on = i === activeIndex;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      buttons[activeIndex].scrollIntoView({ block: 'nearest' });
    }

    function applyBrand(brand) {
      const id = brand ? String(brand.id) : '';
      brandIdInput.value = id;
      brandIdInput.dataset.committedId = id;
      brandSearch.value = brand ? brand.brandName : '';
    }

    function renderMenu() {
      const q = filtering ? foldBrand(brandSearch.value) : '';
      const rows = selectableBrands().filter((b) => !q || foldBrand(b.brandName).startsWith(q));
      const selectedId = brandIdInput.value;
      const none = q ? '' : `<li role="presentation"><button type="button" class="fos-dropdown-item fos-combo-option" data-brand-pick="none">${t('stock.products.brand_none')}</button></li>`;
      const items = rows.map((b) =>
        `<li role="presentation"><button type="button" class="fos-dropdown-item fos-combo-option" data-brand-pick="${b.id}" aria-selected="${String(selectedId) === String(b.id) ? 'true' : 'false'}">${escapeHtml(b.brandName)}</button></li>`
      ).join('');
      const empty = !rows.length
        ? `<li class="fos-combo-empty" role="presentation">${t(q ? 'stock.products.brand_no_match' : 'stock.brands.empty')}</li>`
        : '';
      menu.innerHTML = `${none}${items}${empty}`;
      const buttons = optionButtons();
      const selectedIdx = buttons.findIndex((btn) => btn.dataset.brandPick === String(selectedId));
      setActive(selectedIdx >= 0 ? selectedIdx : 0);
    }

    function openMenu(nextFiltering) {
      filtering = nextFiltering;
      renderMenu();
      menu.hidden = false;
      brandSearch.setAttribute('aria-expanded', 'true');
    }

    function closeMenu() {
      menu.hidden = true;
      brandSearch.setAttribute('aria-expanded', 'false');
      filtering = false;
    }

    function chooseButton(btn) {
      if (!btn) return;
      if (btn.dataset.brandPick === 'none') applyBrand(null);
      else applyBrand(selectableBrands().find((b) => String(b.id) === btn.dataset.brandPick) || null);
      closeMenu();
    }

    function commitTypedValue() {
      const resolved = resolveBrand(brandSearch.value);
      if (resolved || !foldBrand(brandSearch.value)) {
        applyBrand(resolved);
        return;
      }
      const previous = selectableBrands().find((b) => String(b.id) === String(brandIdInput.dataset.committedId || ''));
      applyBrand(previous || null);
    }

    toggle.addEventListener('mousedown', (e) => e.preventDefault());
    menu.addEventListener('mousedown', (e) => e.preventDefault());

    toggle.addEventListener('click', () => {
      if (menu.hidden) openMenu(false);
      else closeMenu();
      brandSearch.focus();
    });

    brandSearch.addEventListener('focus', () => {
      brandSearch.select();
      if (menu.hidden) openMenu(false);
    });

    brandSearch.addEventListener('click', () => {
      if (menu.hidden) openMenu(false);
    });

    brandSearch.addEventListener('input', () => {
      openMenu(true);
    });

    brandSearch.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (menu.hidden) openMenu(filtering);
        else setActive(activeIndex + 1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (menu.hidden) openMenu(filtering);
        else setActive(activeIndex - 1);
        return;
      }
      if (e.key === 'Enter' && !menu.hidden) {
        e.preventDefault();
        chooseButton(optionButtons()[activeIndex]);
        return;
      }
      if (e.key === 'Escape' && !menu.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
      }
    });

    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-brand-pick]');
      if (btn) chooseButton(btn);
    });

    brandSearch.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (combo.contains(document.activeElement)) return;
        commitTypedValue();
        closeMenu();
      }, 0);
    });
  }

  function bindProductFormEvents() {
    const state = getState();
    const wh = document.getElementById('productWarehouse');
    const measureInputs = ['productWidth', 'productDepth', 'productThickness'];

    wh?.addEventListener('change', () => {
      const selected = (state.warehouses || []).find((w) => String(w.id) === wh.value);
      const subSel = document.getElementById('productSubcategory');
      if (!subSel) return;
      const subs = selected?.subcategories || [];
      subSel.innerHTML = `<option value="">${t('stock.products.no_subcategory')}</option>${subs.map((s) =>
        `<option value="${s.id}">${escapeHtml(s.categoryName)}</option>`
      ).join('')}`;
    });

    bindBrandCombo();

    measureInputs.forEach((id) => {
      document.getElementById(id)?.addEventListener('input', computeClientM2M3);
    });
    computeClientM2M3();
  }

  function readProductFormBody() {
    const brandSearch = document.getElementById('productBrandSearch');
    const brandIdInput = document.getElementById('productBrandId');
    let brand = resolveBrand(brandSearch?.value || '');
    if (!brand && foldBrand(brandSearch?.value)) {
      brand = selectableBrands().find((b) => String(b.id) === String(brandIdInput?.dataset.committedId || '')) || null;
    }

    const numOrNull = (id) => {
      const v = document.getElementById(id)?.value;
      if (v === '' || v == null) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    return {
      warehouseId: Number(document.getElementById('productWarehouse')?.value),
      subcategoryId: document.getElementById('productSubcategory')?.value || null,
      materialName: document.getElementById('productMaterialName')?.value.trim(),
      unitCode: document.getElementById('productUnit')?.value,
      brandId: brand?.id || null,
      widthMm: numOrNull('productWidth'),
      depthMm: numOrNull('productDepth'),
      heightMm: null,
      thicknessMm: numOrNull('productThickness'),
      criticalStockQty: numOrNull('productCriticalStock'),
      description: document.getElementById('productDescription')?.value.trim() || null
    };
  }

  async function open(row = null, { onSaved } = {}) {
    const state = getState();
    if (!row?.id && hasPermission('stock.products.create')) {
      try {
        const preview = await fetchJson('/api/stock/products/prefix-preview');
        state.codePreview = preview.preview || state.codePreview;
      } catch { /* preview optional */ }
    }

    const creating = !row?.id;
    modal.open({
      title: t(creating ? 'stock.products.new' : 'stock.products.edit'),
      bodyHtml: productForm(row || {}),
      modalClass: 'fos-modal-xl fos-modal-product',
      onSave: async () => {
        const notice = document.getElementById('productSaveNotice');
        if (notice) notice.hidden = true;
        const body = readProductFormBody();
        let product = null;
        if (row?.id) {
          const data = await fetchJson(`/api/stock/products/${row.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
          product = data.product || null;
        } else {
          const data = await fetchJson('/api/stock/products', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          });
          product = data.product || null;
        }
        if (onSaved) await onSaved(product);
        if (!creating) return;
        const codeInput = document.getElementById('productCodePreview');
        try {
          const preview = await fetchJson('/api/stock/products/prefix-preview');
          if (codeInput && preview?.preview) {
            codeInput.value = preview.preview;
            getState().codePreview = preview.preview;
          }
        } catch { /* kod önizlemesi zorunlu değil */ }
        if (notice) {
          notice.textContent = t('stock.products.saved');
          notice.hidden = false;
        }
        return false;
      }
    });
    bindProductFormEvents();
    const saveBtn = document.getElementById('entityEditModalSave');
    if (saveBtn) saveBtn.hidden = false;
  }

  return { open };
}
