'use strict';

/**
 * Satınalma Fişi işleme — V2 iş kuralı + V3 fos-table (popup satırları okunur).
 */

import { escapeHtml } from '/packages/ui/js/page-helpers.js';
import { formatMoney } from '/packages/ui/js/money.js';
import { lineTypeHint } from '/packages/ui/js/purchasing-ui.js';

function showMoney(amount, currency) {
  if (amount == null || !currency) return '—';
  try { return formatMoney(amount, currency); } catch (err) { return '—'; }
}

function lineTotal(qty, price, currency) {
  const q = Number(qty);
  const p = Number(price);
  if (!Number.isFinite(q) || !Number.isFinite(p)) return '—';
  const amount = q * p;
  if (currency) {
    try { return formatMoney(amount, currency); } catch (err) { /* sayı olarak devam */ }
  }
  return new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
}

function supplierOptions(suppliers, selected) {
  const opts = (suppliers || []).filter((s) => s.isActive !== false).map((s) =>
    `<option value="${s.id}"${String(s.id) === String(selected || '') ? ' selected' : ''}>${escapeHtml(s.supplierName)}</option>`
  ).join('');
  return `<option value="">${escapeHtml('—')}</option>${opts}`;
}

function currencyOptions(selected, allowedCodes) {
  const codes = [...new Set((allowedCodes || []).filter(Boolean))];
  return codes.map((c) =>
    `<option value="${escapeHtml(c)}"${c === selected ? ' selected' : ''}>${escapeHtml(c)}</option>`
  ).join('');
}

export function isOrderProcessingStarted(order) {
  return order && !['po_issued'].includes(order.status);
}

export function isOrderEditable(order) {
  return order && ['in_processing'].includes(order.status);
}

function paymentCellsHtml(line, settlement, payment, t) {
  if (!settlement) {
    return `<td>—</td><td>—</td>`;
  }
  if (settlement.decision === 'paid') {
    return `<td>${escapeHtml(settlement.accountName || '—')}</td><td>${escapeHtml(t('purchasing.payment.paid'))}</td>`;
  }
  if (settlement.decision === 'debt') {
    return `<td>—</td><td>${escapeHtml(t('purchasing.payment.debt'))}</td>`;
  }
  if (!settlement.canSettle || !payment.canSettle) {
    let hint = t('purchasing.payment.open');
    if (settlement.amount == null) hint = t('purchasing.payment.price_blocked');
    else if (settlement.partyId == null) hint = t('purchasing.payment.unlinked');
    return `<td>—</td><td>${escapeHtml(hint)}</td>`;
  }
  const accounts = (payment.accounts || []).filter((account) => ['cash', 'bank', 'prepaid_card'].includes(account.accountType));
  const options = accounts.map((account) => {
    const kind = t(account.accountType === 'prepaid_card' ? 'finance.type.prepaid_card' : account.accountType === 'bank' ? 'finance.type.bank' : 'finance.type.cash');
    return `<option value="${account.id}" data-currency="${escapeHtml(account.currencyCode || '')}" data-class="${escapeHtml(account.classification || '')}" data-type="${escapeHtml(account.accountType || '')}">${escapeHtml(`${kind}: ${account.code} — ${account.name} (${account.currencyCode})`)}</option>`;
  }).join('');
  return `<td>
      <select class="fos-pay-account" data-pay-account="${line.id}">
        <option value="">${escapeHtml(t('purchasing.field.select_payment'))}</option>
        ${options}
      </select>
      <p class="fos-field-hint" data-pay-local-hint hidden></p>
    </td>
    <td>
      <select class="fos-select-sm" data-pay-decision="${line.id}">
        <option value="">${escapeHtml(t('purchasing.payment.open'))}</option>
        <option value="paid">${escapeHtml(t('purchasing.payment.paid'))}</option>
        <option value="debt">${escapeHtml(t('purchasing.payment.debt'))}</option>
      </select>
    </td>`;
}

export function renderOrderProcessingTable(order, suppliers, { t, canEdit = false, canCorrect = false, canViewCost = false, payment = null } = {}) {
  const lines = (order?.lines || []).filter((l) => l.lineStatus === 'active' || l.lineStatus === 'cancelled_with_reason');
  const byLine = new Map((payment?.lines || []).map((line) => [Number(line.orderLineId), line]));
  const showPayment = payment != null;
  const rows = lines.map((line) => {
    const received = Number(line.receivedQty || 0);
    const ordered = Number(line.quantity || 0);
    const remaining = Math.max(0, ordered - received);
    const cancelled = line.lineStatus === 'cancelled_with_reason';
    const fieldsOpen = (canEdit || canCorrect) && !cancelled;
    const disabled = !fieldsOpen;
    const effSupplier = line.supplierId || order.supplierId;
    const supplierCell = fieldsOpen
      ? `<select class="fos-select-sm" data-ol="supplierId" data-line-id="${line.id}" ${disabled ? 'disabled' : ''}>${supplierOptions(suppliers, effSupplier)}</select>`
      : escapeHtml(line.supplierName || order.supplierName || '—');
    const priceCell = canViewCost
      ? (fieldsOpen
        ? `<input type="number" min="0" step="any" class="fos-input-sm" data-ol="unitPrice" data-line-id="${line.id}" value="${line.unitPriceTransaction ?? ''}" ${disabled ? 'disabled' : ''} />`
        : escapeHtml(line.unitPriceTransaction != null ? String(line.unitPriceTransaction) : '—'))
      : '—';
    const totalCell = canViewCost
      ? `<span data-ol-total="${line.id}">${lineTotal(line.quantity, line.unitPriceTransaction, line.transactionCurrency || order.transactionCurrency)}</span>`
      : '—';
    const currencyCell = fieldsOpen
      ? `<select class="fos-select-sm" data-ol="currency" data-line-id="${line.id}" ${disabled ? 'disabled' : ''}>${currencyOptions(line.transactionCurrency || order.transactionCurrency, order.allowedPricingCurrencies)}</select>`
      : escapeHtml(line.transactionCurrency || order.transactionCurrency || '—');
    const fxCell = canViewCost
      ? (fieldsOpen
        ? `<input type="number" min="0" step="0.0001" class="fos-input-sm" data-ol="fxLocal" data-line-id="${line.id}" value="${line.fxRateToLocal ?? order.fxRateToLocal ?? ''}" ${disabled ? 'disabled' : ''} />`
        : escapeHtml(line.fxRateToLocal != null ? String(line.fxRateToLocal) : '—'))
      : '—';
    const openQty = Math.max(0, ordered - received);
    const cancelBtn = canEdit && !cancelled && received <= 0
      ? `<button type="button" class="fos-btn fos-btn-danger fos-btn-sm" data-ol-cancel="${order.id}:${line.id}">${escapeHtml(t('purchasing.action.line_cancel'))}</button>`
      : (cancelled ? `<span class="fos-badge fos-badge-danger fos-badge-sm">${escapeHtml(t('purchasing.field.line_status_cancelled'))}</span>` : '');
    const splitBtn = canEdit && !cancelled && openQty > 0
      ? `<button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" data-ol-split="${order.id}:${line.id}">${escapeHtml(t('purchasing.action.split_line'))}</button>`
      : '';
    const settlement = byLine.get(Number(line.id));
    const paymentCells = showPayment ? paymentCellsHtml(line, settlement, payment, t) : '';
    const paySave = settlement?.canSettle && payment?.canSettle
      ? `<button type="button" class="fos-btn fos-btn-primary fos-btn-sm" data-pay-save="${line.id}" data-perm="purchasing.payments.manage">${escapeHtml(t('purchasing.payment.save'))}</button>`
      : '';
    return `<tr data-order-line-row="${line.id}" class="${cancelled ? 'fos-row-muted' : ''}" data-pay-qty="${ordered}" data-pay-price="${line.unitPriceTransaction ?? ''}" data-pay-fx="${line.fxRateToLocal ?? ''}" data-pay-ccy="${escapeHtml(line.transactionCurrency || '')}">
      <td class="fos-purchasing-col-prod">
        <div class="fos-purchasing-prod-name">${escapeHtml(line.displayName || '—')}</div>
        ${(line.lineType || 'stock') === 'stock'
          ? `<div class="fos-field-hint">${escapeHtml(t('purchasing.field.stock_on_hand'))}: ${escapeHtml(line.stockOnHand != null ? String(line.stockOnHand) : '—')} ${escapeHtml(line.unitCode || '')}</div>`
          : lineTypeHint(line, t)}
        ${line.cancelReason ? `<div class="fos-field-hint">${escapeHtml(line.cancelReason)}</div>` : ''}
        ${line.brandName ? `<div class="fos-field-hint">${escapeHtml(t('purchasing.field.brand'))}: ${escapeHtml(line.brandName)}</div>` : ''}
      </td>
      <td>${escapeHtml(line.warehouseName || '—')}</td>
      <td>${escapeHtml(String(ordered))} ${escapeHtml(line.unitCode || '')}</td>
      <td>${escapeHtml(String(received))}</td>
      <td>${escapeHtml(String(remaining))}</td>
      <td>${supplierCell}</td>
      <td data-perm="purchasing.cost.view">${priceCell}</td>
      <td data-perm="purchasing.cost.view">${totalCell}</td>
      <td>${currencyCell}</td>
      <td data-perm="purchasing.cost.view">${fxCell}</td>
      ${paymentCells}
      <td class="fos-table-actions-col"><div class="fos-order-line-actions">${paySave}${splitBtn}${cancelBtn}</div></td>
    </tr>`;
  }).join('');

  return `<div class="fos-table-wrap fos-purchasing-doc-table fos-order-processing-wrap" id="orderProcessingTableWrap">
    <table class="fos-table fos-table-compact fos-order-processing-table" id="orderProcessingTable" data-local-currency="${escapeHtml(order.localCurrencyCode || '')}" data-local-cash="${escapeHtml(t('purchasing.payment.local_cash'))}" data-local-bank="${escapeHtml(t('purchasing.payment.local_bank'))}" data-local-later="${escapeHtml(t('purchasing.payment.local_later'))}" data-fx-required="${escapeHtml(t('purchasing.payment.fx_required'))}">
      <colgroup>
        <col class="fos-ol-col-prod" /><col class="fos-ol-col-wh" />
        <col class="fos-ol-col-qty" /><col class="fos-ol-col-qty" /><col class="fos-ol-col-qty" />
        <col class="fos-ol-col-supplier" /><col class="fos-ol-col-price" /><col class="fos-ol-col-price" />
        <col class="fos-ol-col-cur" /><col class="fos-ol-col-fx" />
        ${showPayment ? '<col class="fos-ol-col-supplier" /><col class="fos-ol-col-supplier" />' : ''}
        <col class="fos-ol-col-act" />
      </colgroup>
      <thead><tr>
        <th>${escapeHtml(t('purchasing.field.product_name'))}</th>
        <th>${escapeHtml(t('stock.products.field.warehouse'))}</th>
        <th>${escapeHtml(t('purchasing.field.qty_ordered'))}</th>
        <th>${escapeHtml(t('purchasing.field.qty_received'))}</th>
        <th>${escapeHtml(t('purchasing.field.qty_remaining'))}</th>
        <th>${escapeHtml(t('purchasing.field.supplier'))}</th>
        <th data-perm="purchasing.cost.view">${escapeHtml(t('purchasing.field.unit_price'))}</th>
        <th data-perm="purchasing.cost.view">${escapeHtml(t('purchasing.field.line_total'))}</th>
        <th>${escapeHtml(t('purchasing.field.currency'))}</th>
        <th data-perm="purchasing.cost.view">${escapeHtml(t('purchasing.field.fx_local'))}</th>
        ${showPayment ? `<th>${escapeHtml(t('purchasing.payment.method'))}</th><th>${escapeHtml(t('purchasing.payment.status'))}</th>` : ''}
        <th class="fos-table-actions-col">${escapeHtml(t('admin.table.actions'))}</th>
      </tr></thead>
      <tbody>${rows || `<tr><td colspan="${showPayment ? 13 : 11}" class="fos-empty-state">${escapeHtml(t('purchasing.orders.empty_lines'))}</td></tr>`}</tbody>
    </table>
  </div>`;
}

export function collectOrderProcessingLines(order) {
  const lines = [];
  document.querySelectorAll('#orderProcessingTable tbody tr[data-order-line-row]').forEach((row) => {
    const lineId = Number(row.dataset.orderLineRow);
    const src = (order.lines || []).find((l) => l.id === lineId);
    if (!src || src.lineStatus !== 'active') return;
    const supplierId = row.querySelector('[data-ol="supplierId"]')?.value;
    const unitPriceTransaction = row.querySelector('[data-ol="unitPrice"]')?.value;
    const transactionCurrency = row.querySelector('[data-ol="currency"]')?.value;
    const fxRateToLocal = row.querySelector('[data-ol="fxLocal"]')?.value;
    lines.push({
      id: lineId,
      quantity: src.quantity,
      supplierId: supplierId ? Number(supplierId) : null,
      unitPriceTransaction: unitPriceTransaction !== '' ? Number(unitPriceTransaction) : null,
      transactionCurrency: transactionCurrency || null,
      fxRateToLocal: fxRateToLocal !== '' ? Number(fxRateToLocal) : null,
      fxRateToReporting: src.fxRateToReporting ?? order.fxRateToReporting ?? null
    });
  });
  return lines;
}

function refreshLocalPayHint(row) {
  const hint = row.querySelector('[data-pay-local-hint]');
  const table = row.closest('#orderProcessingTable');
  if (!hint || !table) return;
  const select = row.querySelector('[data-pay-account]');
  const option = select?.selectedOptions?.[0];
  const localCode = table.dataset.localCurrency || '';
  const currency = row.querySelector('[data-ol="currency"]')?.value || row.dataset.payCcy || '';
  const localSettlement = option?.value
    && option.dataset.currency === localCode
    && currency
    && currency !== localCode
    && (option.dataset.type === 'bank' || (option.dataset.type === 'cash' && option.dataset.class === 'official'));
  const qty = Number(row.dataset.payQty);
  const price = Number(row.querySelector('[data-ol="unitPrice"]')?.value || row.dataset.payPrice);
  const fx = Number(row.querySelector('[data-ol="fxLocal"]')?.value || row.dataset.payFx);
  const localAmount = qty > 0 && price > 0 && fx > 0 ? showMoney(qty * price * fx, localCode) : '';
  hint.hidden = false;
  if (localSettlement) {
    if (!localAmount) {
      hint.textContent = table.dataset.fxRequired || '';
      return;
    }
    const template = (option.dataset.type === 'bank' ? table.dataset.localBank : table.dataset.localCash) || '{amount}';
    hint.textContent = template.replace('{amount}', localAmount);
    return;
  }
  if (currency && localCode && currency !== localCode && localAmount) {
    hint.textContent = (table.dataset.localLater || '{amount}').replace('{amount}', localAmount);
    return;
  }
  hint.hidden = true;
  hint.textContent = '';
}

export function refreshOrderPayHints() {
  document.querySelectorAll('#orderProcessingTable tr[data-order-line-row]').forEach((row) => refreshLocalPayHint(row));
}

export function wireOrderProcessingTable({ onTotalSync } = {}) {
  const wrap = document.getElementById('orderProcessingTableWrap');
  if (!wrap || wrap.dataset.wired) return;
  wrap.dataset.wired = '1';
  wrap.addEventListener('input', (e) => {
    const el = e.target;
    const row = el.closest('tr[data-order-line-row]');
    if (!row) return;
    if (el.dataset.ol) {
      const lineId = row.dataset.orderLineRow;
      const qty = row.querySelector('td:nth-child(3)')?.textContent?.trim().split(/\s/)[0];
      const price = row.querySelector('[data-ol="unitPrice"]')?.value;
      const totalEl = row.querySelector(`[data-ol-total="${lineId}"]`);
      const currency = row.querySelector('[data-ol="currency"]')?.value;
      if (totalEl) totalEl.textContent = lineTotal(qty, price, currency);
      onTotalSync?.();
    }
    if (el.dataset.ol === 'unitPrice' || el.dataset.ol === 'fxLocal' || el.dataset.ol === 'currency') {
      refreshLocalPayHint(row);
    }
  });
  wrap.addEventListener('change', (e) => {
    const row = e.target.closest('tr[data-order-line-row]');
    if (!row) return;
    if (e.target.matches('[data-pay-account], [data-ol="currency"], [data-ol="fxLocal"], [data-ol="unitPrice"]')) {
      refreshLocalPayHint(row);
    }
  });
}

export function renderOrderLinesPrintTable(lines, { t, canViewCost = false, order = {} } = {}) {
  const rows = (lines || []).filter((l) => l.lineStatus === 'active').map((line) => {
    const received = Number(line.receivedQty || 0);
    const remaining = Math.max(0, Number(line.quantity || 0) - received);
    return `<tr>
      <td>${escapeHtml(line.displayName || '—')}${lineTypeHint(line, t)}</td>
      <td>${escapeHtml(line.warehouseName || '—')}</td>
      <td>${escapeHtml(String(line.quantity ?? '—'))} ${escapeHtml(line.unitCode || '')}</td>
      <td>${escapeHtml(String(received))}</td>
      <td>${escapeHtml(String(remaining))}</td>
      <td>${escapeHtml(line.supplierName || order.supplierName || '—')}</td>
      <td>${canViewCost ? escapeHtml(String(line.unitPriceTransaction ?? '—')) : '—'}</td>
      <td>${canViewCost ? escapeHtml(line.lineTotalLocal != null && (line.localCurrency || order.localCurrency) ? showMoney(line.lineTotalLocal, line.localCurrency || order.localCurrency) : lineTotal(line.quantity, line.unitPriceTransaction, line.transactionCurrency || order.transactionCurrency)) : '—'}</td>
      <td>${escapeHtml(line.transactionCurrency || order.transactionCurrency || '—')}</td>
      <td>${canViewCost ? escapeHtml(String(line.fxRateToLocal ?? '—')) : '—'}</td>
    </tr>`;
  }).join('');
  return `<div class="fos-table-wrap fos-purchasing-doc-table">
    <table class="fos-table fos-table-compact">
      <thead><tr>
        <th>${escapeHtml(t('purchasing.field.product_name'))}</th>
        <th>${escapeHtml(t('stock.products.field.warehouse'))}</th>
        <th>${escapeHtml(t('purchasing.field.qty_ordered'))}</th>
        <th>${escapeHtml(t('purchasing.field.qty_received'))}</th>
        <th>${escapeHtml(t('purchasing.field.qty_remaining'))}</th>
        <th>${escapeHtml(t('purchasing.field.supplier'))}</th>
        <th>${escapeHtml(t('purchasing.field.unit_price'))}</th>
        <th>${escapeHtml(t('purchasing.field.line_total'))}</th>
        <th>${escapeHtml(t('purchasing.field.currency'))}</th>
        <th>${escapeHtml(t('purchasing.field.fx_local'))}</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}
