'use strict';

/**
 * Talep Aç — kompakt satır editörü (V2 iş kuralı + V3 fos-table).
 */

import { escapeHtml } from '/packages/ui/js/page-helpers.js';

const LINES_CONTAINER_ID = 'requestCreateLinesContainer';
const LINES_HEAD_ID = 'requestCreateLinesHead';

const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14z"/></svg>';
const ICON_IMAGE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>';
const ICON_PDF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M10 12h4M10 16h4M10 8h1"/></svg>';

export function createRequestLineEditor({ t, fetchJson, getState, onChange }) {
  let lineCounter = 0;

  function nextId() {
    lineCounter += 1;
    return lineCounter;
  }

  function whOptions(warehouses, selected) {
    return (warehouses || []).filter((w) => w.isActive !== false).map((w) =>
      `<option value="${w.id}"${String(w.id) === String(selected) ? ' selected' : ''}>${escapeHtml(w.name)}</option>`
    ).join('');
  }

  function subOptions(subs, selected) {
    const opts = (subs || []).map((s) =>
      `<option value="${s.id}"${String(s.id) === String(selected) ? ' selected' : ''}>${escapeHtml(s.categoryName)}</option>`
    ).join('');
    return `<option value="">—</option>${opts}`;
  }

  function unitOptions(units, selected) {
    return (units || []).filter((u) => u.isActive !== false).map((u) =>
      `<option value="${escapeHtml(u.unitCode)}"${u.unitCode === selected ? ' selected' : ''}>${escapeHtml(u.unitCode)}</option>`
    ).join('');
  }

  function productLabel(prod) {
    if (!prod) return '';
    return prod.displayName || prod.name || '';
  }

  const LINE_TYPES = ['stock', 'service', 'fixed_asset'];

  function isFactoryTarget() {
    return getState().requestTarget === 'factory';
  }

  function effectiveLineType(line) {
    return isFactoryTarget() ? (line.lineType || 'stock') : 'stock';
  }

  function lineTypeSelectHtml(line) {
    const current = effectiveLineType(line);
    const label = escapeHtml(t('purchasing.field.line_type'));
    const options = LINE_TYPES.map((type) =>
      `<option value="${type}"${type === current ? ' selected' : ''}>${escapeHtml(t(`purchasing.line_type.${type}`))}</option>`
    ).join('');
    return `<select data-f="lineType" class="fos-purchasing-line-type" title="${label}" aria-label="${label}">${options}</select>`;
  }

  function setLinesHeadVisible(visible) {
    const head = document.getElementById(LINES_HEAD_ID);
    if (head) head.hidden = !visible;
  }

  function productPickerHtml(line) {
    const selectedProduct = (line.products || []).find((p) => String(p.id) === String(line.productId));
    const prodTitle = productLabel(selectedProduct);
    const placeholder = escapeHtml(t('purchasing.field.select_product'));
    const displayText = prodTitle ? escapeHtml(prodTitle) : placeholder;
    const displayClass = prodTitle ? '' : ' fos-purchasing-prod-display-placeholder';
    const options = (line.products || []).map((p) => {
      const label = productLabel(p);
      return `<option value="${p.id}"${String(p.id) === String(line.productId) ? ' selected' : ''} title="${escapeHtml(label)}">${escapeHtml(label)}</option>`;
    }).join('');
    return `<div class="fos-purchasing-prod-picker">
      <div class="fos-purchasing-prod-display${displayClass}">${displayText}</div>
      <select data-f="productId" class="fos-purchasing-prod-select" ${(line.subcategoryId || (line.products || []).length) ? '' : 'disabled'} title="${escapeHtml(prodTitle)}">
        <option value="">${placeholder}</option>
        ${options}
      </select>
    </div>`;
  }

  function mediaUploadHtml(line, kind) {
    const isImage = kind === 'image';
    const field = isImage ? 'lineImage' : 'linePdf';
    const path = isImage ? line.lineImagePath : line.linePdfPath;
    const label = escapeHtml(isImage ? t('purchasing.request_create.add_image') : t('purchasing.request_create.add_pdf'));
    const action = isImage ? 'pick-image' : 'pick-pdf';
    const accept = isImage ? 'image/*' : 'application/pdf,.pdf';
    const attached = !isImage && path ? ' fos-purchasing-upload-btn-attached' : '';
    let content = isImage ? ICON_IMAGE : ICON_PDF;
    const preview = isImage && path
      ? `<button type="button" class="fos-purchasing-thumb-btn" data-purchasing-preview="${escapeHtml(path)}" title="${label}"><img src="${escapeHtml(path)}" alt="" class="fos-purchasing-line-thumb" /></button>`
      : '';
    return `<div class="fos-purchasing-upload-wrap">
      ${preview}
      <input type="file" class="fos-purchasing-file-input" accept="${accept}" data-f="${field}" tabindex="-1" aria-hidden="true" />
      <button type="button" class="fos-btn fos-btn-secondary fos-btn-icon fos-purchasing-upload-btn${attached}" data-action="${action}" title="${label}" aria-label="${label}">${content}</button>
    </div>`;
  }

  function lineRowHtml(line) {
    const st = getState();
    const copyLabel = escapeHtml(t('purchasing.request_create.copy_line'));
    const removeLabel = escapeHtml(t('purchasing.request_create.remove_line'));
    const label = (key) => escapeHtml(t(key));
    const nonStock = effectiveLineType(line) !== 'stock';
    const stockText = escapeHtml(nonStock ? '—' : (line.stockDisplay?.text || '—'));
    const empty = '<span class="fos-text-muted">—</span>';
    const itemCell = nonStock
      ? `<input type="text" data-f="itemDescription" maxlength="255" value="${escapeHtml(line.itemDescription || '')}" placeholder="${label('purchasing.field.item_description')}" title="${escapeHtml(line.itemDescription || '')}" />`
      : productPickerHtml(line);
    return `<tr data-line-id="${line._id}">
      <td data-label="${label('stock.products.field.warehouse')}">${nonStock ? empty : `<select data-f="warehouseId">${whOptions(st.warehouses, line.warehouseId)}</select>`}</td>
      <td data-label="${label('stock.subcategories.title')}">${nonStock ? empty : `<select data-f="subcategoryId" ${line.warehouseId ? '' : 'disabled'}>${subOptions(line.subcategories, line.subcategoryId)}</select>`}</td>
      <td class="fos-purch-td-prod" data-label="${label('purchasing.field.product_name')}">${isFactoryTarget() ? lineTypeSelectHtml(line) : ''}${itemCell}</td>
      <td class="fos-purch-td-center" data-label="${label('purchasing.field.stock_short')}" data-stock title="${stockText}"><span class="fos-purchasing-stock-val">${stockText}</span></td>
      <td class="fos-purch-td-center" data-label="${label('purchasing.field.quantity')}"><input type="number" min="0" step="any" data-f="requestedQty" value="${escapeHtml(line.requestedQty ?? '')}" /></td>
      <td class="fos-purch-td-center" data-label="${label('stock.products.field.unit')}"><select data-f="unitCode">${unitOptions(st.units, line.unitCode)}</select></td>
      <td class="fos-purch-td-center fos-purch-td-media" data-label="${label('purchasing.request_create.add_image')}">${mediaUploadHtml(line, 'image')}</td>
      <td class="fos-purch-td-center fos-purch-td-media" data-label="${label('purchasing.request_create.add_pdf')}">${mediaUploadHtml(line, 'pdf')}</td>
      <td class="fos-purch-td-note" data-label="${label('purchasing.field.line_note')}"><input type="text" data-f="lineNote" value="${escapeHtml(line.lineNote || '')}" placeholder="—" title="${escapeHtml(line.lineNote || '')}" /></td>
      <td class="fos-purch-td-actions">
        <div class="fos-purch-actions-wrap">
          <button type="button" class="fos-btn fos-btn-ghost fos-btn-icon" data-action="copy" title="${copyLabel}" aria-label="${copyLabel}">${ICON_COPY}</button>
          <button type="button" class="fos-btn fos-btn-ghost fos-btn-icon fos-btn-icon-danger" data-action="remove" title="${removeLabel}" aria-label="${removeLabel}">${ICON_TRASH}</button>
        </div>
      </td>
    </tr>`;
  }

  async function loadProducts(line) {
    if (!line.warehouseId || !line.subcategoryId) {
      line.products = [];
      line.productId = '';
      line.stockDisplay = null;
      return;
    }
    try {
      const data = await fetchJson(
        `/api/purchasing/products?warehouseId=${encodeURIComponent(line.warehouseId)}&subcategoryId=${encodeURIComponent(line.subcategoryId)}`
      );
      line.products = data.products || [];
    } catch {
      line.products = [];
    }
  }

  async function loadSubcategories(line) {
    if (!line.warehouseId) {
      line.subcategories = [];
      return;
    }
    try {
      const data = await fetchJson(`/api/stock/warehouses/${line.warehouseId}/subcategories`);
      line.subcategories = data.subcategories || [];
    } catch {
      line.subcategories = [];
    }
  }

  function render() {
    const container = document.getElementById(LINES_CONTAINER_ID);
    if (!container) return;
    const lines = getState().draftLines || [];
    if (!lines.length) {
      container.innerHTML = `<tr><td colspan="10" class="fos-empty-state">${escapeHtml(t('purchasing.request_create.empty_lines'))}</td></tr>`;
      setLinesHeadVisible(false);
      return;
    }
    setLinesHeadVisible(true);
    container.innerHTML = lines.map((line) => lineRowHtml(line)).join('');
  }

  function blankLine() {
    const st = getState();
    return {
      _id: nextId(),
      lineType: 'stock',
      itemDescription: '',
      warehouseId: st.warehouses[0]?.id || '',
      subcategoryId: '',
      productId: '',
      unitCode: st.units[0]?.unitCode || '',
      requestedQty: '',
      lineNote: '',
      lineImagePath: '',
      linePdfPath: '',
      subcategories: [],
      products: [],
      stockDisplay: null
    };
  }

  async function addLine(afterIdx = null) {
    const st = getState();
    const line = blankLine();
    if (line.warehouseId) await loadSubcategories(line);
    if (afterIdx == null) st.draftLines.push(line);
    else st.draftLines.splice(afterIdx + 1, 0, line);
    render();
    onChange?.();
  }

  async function syncLineFromDom(row, line) {
    row.querySelectorAll('[data-f]').forEach((el) => {
      const f = el.dataset.f;
      if (f === 'lineImage' || f === 'linePdf') return;
      line[f] = el.value;
    });
  }

  async function readFileBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Dosya okunamadı'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadLineFile(file, kind) {
    const maxBytes = kind === 'pdf' ? 10 * 1024 * 1024 : 5 * 1024 * 1024;
    if (file.size > maxBytes) {
      throw new Error(kind === 'pdf' ? 'PDF en fazla 10 MB olabilir' : 'Görsel en fazla 5 MB olabilir');
    }
    let mimeType = String(file.type || '').toLowerCase();
    if (kind === 'pdf' && !mimeType.includes('pdf') && /\.pdf$/i.test(file.name)) {
      mimeType = 'application/pdf';
    }
    const dataUrl = await readFileBase64(file);
    const data = await fetchJson('/api/purchasing/line-attachment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind,
        fileName: file.name,
        mimeType,
        dataBase64: dataUrl.replace(/^data:[^;]+;base64,/, '')
      })
    });
    return data.relPath || data.path || null;
  }

  async function wireTable() {
    const container = document.getElementById(LINES_CONTAINER_ID);
    if (!container || container.dataset.wired) return;
    container.dataset.wired = '1';

    container.addEventListener('change', async (e) => {
      const row = e.target.closest('[data-line-id]');
      if (!row) return;
      const st = getState();
      const line = st.draftLines.find((l) => String(l._id) === row.dataset.lineId);
      if (!line) return;
      const f = e.target.dataset.f;
      if (!f) return;

      if (f === 'lineImage' || f === 'linePdf') {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const path = await uploadLineFile(file, f === 'lineImage' ? 'image' : 'pdf');
          if (f === 'lineImage') {
            line.lineImagePath = path;
          } else {
            line.linePdfPath = path;
          }
          render();
          e.target.value = '';
        } catch (err) {
          e.target.value = '';
          onChange?.({ error: err.message });
        }
        return;
      }

      line[f] = e.target.value;
      if (f === 'itemDescription') return;
      if (f === 'lineType') {
        if (line.lineType !== 'stock') {
          line.productId = '';
          line.stockDisplay = null;
        } else if (!line.warehouseId) {
          line.warehouseId = st.warehouses[0]?.id || '';
          await loadSubcategories(line);
        }
      } else if (f === 'warehouseId') {
        line.subcategoryId = '';
        line.productId = '';
        line.products = [];
        line.stockDisplay = null;
        await loadSubcategories(line);
      } else if (f === 'subcategoryId') {
        line.productId = '';
        line.stockDisplay = null;
        await loadProducts(line);
      } else if (f === 'productId') {
        const prod = (line.products || []).find((p) => String(p.id) === String(line.productId));
        if (prod?.unitCode) line.unitCode = prod.unitCode;
        line.stockDisplay = prod?.stockDisplay || null;
      }
      render();
      onChange?.();
    });

    container.addEventListener('click', async (e) => {
      const row = e.target.closest('[data-line-id]');
      if (!row) return;
      const st = getState();
      const idx = st.draftLines.findIndex((l) => String(l._id) === row.dataset.lineId);
      const line = st.draftLines[idx];
      if (!line) return;
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      if (e.target.closest('[data-purchasing-preview]')) return;
      if (btn.dataset.action === 'pick-image' || btn.dataset.action === 'pick-pdf') {
        const field = btn.dataset.action === 'pick-image' ? 'lineImage' : 'linePdf';
        row.querySelector(`input[data-f="${field}"]`)?.click();
        return;
      }
      if (btn.dataset.action === 'remove') {
        st.draftLines.splice(idx, 1);
        if (!st.draftLines.length) await addLine();
        else render();
        onChange?.();
      } else if (btn.dataset.action === 'copy') {
        await syncLineFromDom(row, line);
        const copy = {
          ...line,
          _id: nextId(),
          subcategories: [...(line.subcategories || [])],
          products: [...(line.products || [])],
          stockDisplay: line.stockDisplay ? { ...line.stockDisplay } : null
        };
        st.draftLines.splice(idx + 1, 0, copy);
        render();
        onChange?.();
      }
    });
  }

  function syncOpenRows() {
    const st = getState();
    const container = document.getElementById(LINES_CONTAINER_ID);
    container?.querySelectorAll('[data-line-id]').forEach((row) => {
      const line = st.draftLines.find((l) => String(l._id) === row.dataset.lineId);
      if (line) syncLineFromDom(row, line);
    });
  }

  async function refreshCatalogs() {
    const st = getState();
    syncOpenRows();
    for (const line of st.draftLines || []) {
      if (line.warehouseId) await loadSubcategories(line);
      if (line.warehouseId && line.subcategoryId) {
        await loadProducts(line);
        const prod = (line.products || []).find((p) => String(p.id) === String(line.productId));
        line.stockDisplay = prod?.stockDisplay || null;
      }
    }
    render();
  }

  async function selectCreatedProduct(product) {
    if (!product?.id) return;
    const st = getState();
    syncOpenRows();
    let line = [...st.draftLines].reverse().find((l) => !l.productId && effectiveLineType(l) === 'stock');
    if (!line) {
      await addLine();
      line = st.draftLines[st.draftLines.length - 1];
    }
    line.warehouseId = product.warehouseId || line.warehouseId;
    await loadSubcategories(line);
    line.subcategoryId = product.subcategoryId || '';
    if (line.subcategoryId) await loadProducts(line);
    else line.products = [];
    if (!(line.products || []).some((p) => String(p.id) === String(product.id))) {
      line.products = [...(line.products || []), {
        id: product.id,
        displayName: product.displayName || product.materialName,
        unitCode: product.unitCode,
        stockDisplay: null
      }];
    }
    line.productId = product.id;
    if (product.unitCode) line.unitCode = product.unitCode;
    const selected = (line.products || []).find((p) => String(p.id) === String(product.id));
    line.stockDisplay = selected?.stockDisplay || null;
    render();
    onChange?.();
  }

  function collectLines() {
    const container = document.getElementById(LINES_CONTAINER_ID);
    const lines = [];
    container?.querySelectorAll('[data-line-id]').forEach((row) => {
      const st = getState();
      const line = st.draftLines.find((l) => String(l._id) === row.dataset.lineId);
      if (!line) return;
      const qty = row.querySelector('[data-f="requestedQty"]')?.value;
      const lineType = effectiveLineType(line);
      if (lineType !== 'stock') {
        const itemDescription = row.querySelector('[data-f="itemDescription"]')?.value?.trim();
        if (!itemDescription || !qty) return;
        lines.push({
          lineType,
          itemDescription,
          unitCode: row.querySelector('[data-f="unitCode"]')?.value,
          requestedQty: Number(qty),
          lineNote: row.querySelector('[data-f="lineNote"]')?.value?.trim() || null,
          lineImagePath: line.lineImagePath || null,
          linePdfPath: line.linePdfPath || null
        });
        return;
      }
      const productId = row.querySelector('[data-f="productId"]')?.value;
      const warehouseId = row.querySelector('[data-f="warehouseId"]')?.value;
      if (!productId || !warehouseId || !qty) return;
      lines.push({
        lineType: 'stock',
        warehouseId: Number(warehouseId),
        subcategoryId: row.querySelector('[data-f="subcategoryId"]')?.value
          ? Number(row.querySelector('[data-f="subcategoryId"]').value) : null,
        productId: Number(productId),
        unitCode: row.querySelector('[data-f="unitCode"]')?.value,
        requestedQty: Number(qty),
        lineNote: row.querySelector('[data-f="lineNote"]')?.value?.trim() || null,
        lineImagePath: line.lineImagePath || null,
        linePdfPath: line.linePdfPath || null
      });
    });
    return lines;
  }

  async function loadFromRequest(request) {
    const st = getState();
    st.draftLines = [];
    for (const src of (request.lines || [])) {
      if (src.lineStatus && !['active', 'qty_revised'].includes(src.lineStatus)) continue;
      const line = {
        _id: nextId(),
        lineType: src.lineType || 'stock',
        itemDescription: src.itemDescription || '',
        warehouseId: src.warehouseId || '',
        subcategoryId: src.subcategoryId || '',
        productId: src.productId || '',
        unitCode: src.unitCode,
        requestedQty: src.requestedQty,
        lineNote: src.lineNote || '',
        lineImagePath: src.lineImagePath || '',
        linePdfPath: src.linePdfPath || '',
        subcategories: [],
        products: [],
        stockDisplay: src.stockDisplay || null
      };
      if (line.warehouseId) await loadSubcategories(line);
      if (line.subcategoryId) await loadProducts(line);
      st.draftLines.push(line);
    }
    render();
  }

  return {
    render,
    addLine,
    wireTable,
    collectLines,
    loadFromRequest,
    blankLine,
    syncOpenRows,
    refreshCatalogs,
    selectCreatedProduct
  };
}
