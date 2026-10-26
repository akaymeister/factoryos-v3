'use strict';

/**
 * Satınalma — V3 onaylı ortak UI (popup satırları her zaman okunur).
 * Referans: projects.html / admin.html + V2 iş kuralı alan sırası.
 */

import { escapeHtml } from '/packages/ui/js/page-helpers.js';

const PDF_ICON = '<svg class="fos-purchasing-pdf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>';

export function lineImageThumb(path, label) {
  if (!path) return '—';
  return `<button type="button" class="fos-purchasing-thumb-btn" data-purchasing-preview="${escapeHtml(path)}" title="${escapeHtml(label || '')}"><img src="${escapeHtml(path)}" alt="" class="fos-purchasing-line-thumb" /></button>`;
}

export function linePdfMark(path, label) {
  if (!path) return '—';
  return `<a href="${escapeHtml(path)}" target="_blank" rel="noopener" class="fos-purchasing-pdf-link" title="${escapeHtml(label || 'PDF')}" aria-label="${escapeHtml(label || 'PDF')}">${PDF_ICON}</a>`;
}

/** Stok dışı satır (hizmet / duran varlık) için tür etiketi. Stok malzemesinde boş döner. */
export function lineTypeHint(line, t) {
  const type = line?.lineType || 'stock';
  if (type === 'stock') return '';
  return `<div class="fos-field-hint">${escapeHtml(t(`purchasing.line_type.${type}`))}</div>`;
}

/** Proje veya fabrika hedefinin görünen adı. */
export function purchaseTargetText(row) {
  if (!row) return '—';
  if (row.targetType === 'factory') {
    return [row.factoryCode, row.factoryName].filter(Boolean).join(' — ') || '—';
  }
  return row.projectName || row.projectCode || '—';
}

/** Talep görüntüleme ve yazdırma. Alt depo, stok kodu, mevcut stok ve satır durumu yok. */
export function renderRequestLinesTable(lines, { t, showActions = false, requestId = null, hasPermission = () => false } = {}) {
  const rows = (lines || []).map((line) => {
    const qty = line.approvedQty != null ? line.approvedQty : line.requestedQty;
    const actions = showActions && requestId && hasPermission('purchasing.requests.approve')
      && ['active', 'qty_revised'].includes(line.lineStatus)
      ? `<button type="button" class="fos-btn fos-btn-danger fos-btn-sm" data-line-cancel="${requestId}:${line.id}">${escapeHtml(t('purchasing.action.line_cancel'))}</button>
         <button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" data-line-revise-qty="${requestId}:${line.id}">${escapeHtml(t('purchasing.action.qty_revise'))}</button>`
      : '';
    return `<tr>
      <td class="fos-purchasing-col-prod"><div class="fos-purchasing-prod-name">${escapeHtml(line.displayName || '—')}</div>${lineTypeHint(line, t)}</td>
      <td>${escapeHtml(line.warehouseName || '—')}</td>
      <td>${escapeHtml(String(qty ?? '—'))} ${escapeHtml(line.unitCode || '')}</td>
      <td class="fos-purchasing-col-media">${lineImageThumb(line.lineImagePath, t('purchasing.field.media_image'))}</td>
      <td class="fos-purchasing-col-media">${linePdfMark(line.linePdfPath, t('purchasing.field.pdf_attachment'))}</td>
      <td class="fos-purchasing-col-note" title="${escapeHtml(line.lineNote || '')}">${escapeHtml(line.lineNote || '—')}</td>
      ${showActions ? `<td class="fos-table-actions-col">${actions}</td>` : ''}
    </tr>`;
  }).join('');

  const actionHead = showActions
    ? `<th class="fos-table-actions-col">${escapeHtml(t('admin.table.actions'))}</th>` : '';
  const colSpan = showActions ? 7 : 6;

  return `<div class="fos-table-wrap fos-purchasing-doc-table fos-purchasing-form-wrap">
    <table class="fos-table fos-table-compact fos-purchasing-form-table">
      <colgroup>
        <col class="fos-pr-col-name" /><col class="fos-pr-col-wh" /><col class="fos-pr-col-qty" />
        <col class="fos-pr-col-media" /><col class="fos-pr-col-media" /><col class="fos-pr-col-note" />
        ${showActions ? '<col class="fos-pr-col-act" />' : ''}
      </colgroup>
      <thead><tr>
        <th>${escapeHtml(t('purchasing.field.product_name'))}</th>
        <th>${escapeHtml(t('stock.products.field.warehouse'))}</th>
        <th>${escapeHtml(t('purchasing.field.quantity'))}</th>
        <th>${escapeHtml(t('purchasing.field.media_image'))}</th>
        <th>${escapeHtml(t('purchasing.field.pdf_attachment'))}</th>
        <th>${escapeHtml(t('purchasing.field.line_note'))}</th>
        ${actionHead}
      </tr></thead>
      <tbody>${rows || `<tr><td colspan="${colSpan}" class="fos-empty-state">${escapeHtml(t('purchasing.request_create.empty_lines'))}</td></tr>`}</tbody>
    </table>
  </div>`;
}

export function renderDocumentHeader(branding, metaRows = []) {
  const b = branding || {};
  const logoHtml = b.logoUrl
    ? `<img src="${escapeHtml(b.logoUrl)}" alt="" class="fos-receipt-logo" />`
    : '<div class="fos-receipt-logo-placeholder">FO</div>';
  const meta = metaRows.map((row) => `<div><strong>${escapeHtml(row.label)}:</strong> ${row.value}</div>`).join('');
  return `<div class="fos-receipt-modal-header">
    <div class="fos-receipt-modal-left">${logoHtml}<div><div class="fos-receipt-company">${escapeHtml(b.companyName || '')}</div></div></div>
    <div class="fos-receipt-modal-right">${meta}</div>
  </div>`;
}

export function openPurchasingPrintWindow(title, bodyHtml) {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8" /><title>${escapeHtml(title)}</title>
    <link rel="stylesheet" href="/packages/ui/css/shell.css" />
    <style>@page { size: landscape; margin: 12mm; }</style>
  </head><body class="fos-print-body fos-purchasing-print-body">${bodyHtml}</body></html>`;
  const win = window.open('', '_blank');
  if (!win) return;
  win.document.write(html);
  win.document.close();
  win.focus();
  win.print();
}

export function attachmentsPrintSection(lines, t) {
  const images = (lines || []).filter((l) => l.lineImagePath);
  const pdfs = (lines || []).filter((l) => l.linePdfPath);
  if (!images.length && !pdfs.length) return '';
  const imgHtml = images.map((l, i) =>
    `<div class="fos-purchasing-attach-card"><div class="fos-purchasing-attach-thumb"><img src="${escapeHtml(l.lineImagePath)}" alt="" /></div>
    <div class="fos-purchasing-attach-name">${escapeHtml(l.displayName || '')}</div></div>`
  ).join('');
  const pdfHtml = pdfs.map((l) =>
    `<div class="fos-purchasing-print-pdf"><strong>${escapeHtml(l.displayName || 'PDF')}</strong>
    <iframe src="${escapeHtml(l.linePdfPath)}" class="fos-purchasing-print-pdf-frame"></iframe></div>`
  ).join('');
  return `<section class="fos-purchasing-print-attachments">
    <h3>${escapeHtml(t('purchasing.request_create.attachments'))}</h3>
    ${imgHtml ? `<div class="fos-purchasing-attachments-grid">${imgHtml}</div>` : ''}
    ${pdfHtml}
  </section>`;
}
