import { t, applyTranslations } from '/packages/ui/js/i18n.js';
import { hasPermission } from '/packages/ui/js/permission-gate.js';
import { fetchJson, escapeHtml } from '/packages/ui/js/page-helpers.js';
import { formatMoney } from '/packages/ui/js/money.js';

/** Mali Yıllar sekmesi: yıl raporu, kapanış kontrolleri, kapanış onayı ve kapalı yıl düzeltme kayıtları. */

function money(amount, code) {
  return amount == null ? '—' : escapeHtml(formatMoney(amount, code));
}

function badge(text, tone = 'neutral') {
  return `<span class="fos-badge fos-badge-${tone} fos-badge-sm">${escapeHtml(text)}</span>`;
}

function kpi(labelKey, valueHtml) {
  return `<div class="fos-card fos-kpi"><div class="fos-kpi-label">${escapeHtml(t(labelKey))}</div><div class="fos-kpi-value">${valueHtml}</div></div>`;
}

function table(headKeys, rowsHtml) {
  const head = headKeys.map((key) => `<th>${escapeHtml(t(key))}</th>`).join('');
  const body = rowsHtml.length
    ? rowsHtml.join('')
    : `<tr><td colspan="${headKeys.length}" class="fos-text-muted">${escapeHtml(t('factory.detail.empty'))}</td></tr>`;
  return `<div class="fos-table-wrap"><table class="fos-table fos-table-compact"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function section(titleKey, innerHtml, noteKey = null) {
  const note = noteKey ? `<p class="fos-text-muted">${escapeHtml(t(noteKey))}</p>` : '';
  return `<div class="fos-card fos-form-section"><h2 class="fos-settings-title">${escapeHtml(t(titleKey))}</h2>${note}${innerHtml}</div>`;
}

function checkDetail(check) {
  const parts = [];
  if (check.count) parts.push(String(check.count));
  for (const key of ['months', 'projects', 'distributions']) {
    if (!Array.isArray(check[key]) || !check[key].length) continue;
    parts.push(check[key].map((row) => (typeof row === 'string'
      ? row
      : [row.monthKey, row.projectCode, row.component && t(`fiscal.component.${row.component}`)].filter(Boolean).join(' '))).join(', '));
  }
  if (check.endDate) parts.push(check.endDate);
  return escapeHtml(parts.join(' · '));
}

function renderStatus(year, preview) {
  const closed = preview.status === 'closed';
  const cards = [
    kpi('fiscal.kpi.period', escapeHtml(`${preview.startDate} – ${preview.endDate}`)),
    kpi('fiscal.kpi.status', badge(t(closed ? 'fiscal.status.closed' : 'fiscal.status.open'), closed ? 'success' : 'neutral'))
  ];
  if (closed) cards.push(kpi('fiscal.kpi.closed_at', escapeHtml(preview.closedAt || '—')));
  const rows = preview.checks.map((check) => `<tr><td>${escapeHtml(t(`fiscal.check.${check.code}`))}</td>
    <td>${check.ok ? badge(t('fiscal.check.ok'), 'success') : check.blocking === false ? badge(t('fiscal.check.info')) : badge(t('fiscal.check.fail'), 'warning')}</td>
    <td>${check.ok ? '' : checkDetail(check)}</td></tr>`);
  const canClose = !closed && preview.canClose && hasPermission('factory.fiscal.close');
  const action = !closed && hasPermission('factory.fiscal.close')
    ? `<button type="button" class="fos-btn fos-btn-primary" data-fiscal-close="${year}"${canClose ? '' : ' disabled'}>${escapeHtml(t('fiscal.close.button'))}</button>`
    : '';
  const blocked = !closed && !preview.canClose
    ? `<p class="fos-alert fos-alert-warning">${escapeHtml(t('fiscal.close.blocked'))}</p>`
    : '';
  return `<div class="fos-kpi-grid">${cards.join('')}</div>
    <div class="fos-card fos-form-section">
      <div class="fos-page-header fos-page-header-compact">
        <h2 class="fos-settings-title">${escapeHtml(t('fiscal.checks.title'))}</h2>
        ${action}
      </div>
      <p class="fos-text-muted">${escapeHtml(t('fiscal.checks.note'))}</p>
      ${blocked}
      ${table(['fiscal.col.check', 'fiscal.col.result', 'fiscal.col.detail'], rows)}
    </div>`;
}

function renderReport(report) {
  const cur = report.reportingCurrency;
  const totals = report.totals;
  const cards = [];
  const add = (key, value) => { if (value != null) cards.push(kpi(key, money(value, cur))); };
  add('fiscal.kpi.revenue', totals.revenueReporting);
  add('fiscal.kpi.expense', totals.expenseReporting);
  if (report.visible.profit) cards.push(kpi('fiscal.kpi.profit', money(totals.profitReporting, cur)));
  add('fiscal.kpi.collected', totals.collectedReporting);
  add('fiscal.kpi.consumption', totals.consumptionReporting);
  add('fiscal.kpi.labor', totals.laborReporting);
  add('fiscal.kpi.general_expense', totals.generalExpenseReporting);
  const v = report.visible;
  const unrecognized = v.contracts && totals.revenueUnrecognized > 0
    ? `<p class="fos-alert fos-alert-warning">${escapeHtml(t('fiscal.report.revenue_unrecognized').replace('{count}', String(totals.revenueUnrecognized)))}</p>`
    : '';
  const head = ['factory.col.project'];
  if (v.contracts) head.push('fiscal.col.year_revenue');
  if (v.payments) head.push('fiscal.col.year_collected');
  if (v.consumption) head.push('fiscal.col.year_consumption');
  if (v.labor) head.push('fiscal.col.year_labor');
  if (v.generalExpenses) head.push('fiscal.col.year_general');
  if (v.expense) head.push('fiscal.col.year_expense');
  if (v.profit) head.push('fiscal.col.year_profit');
  if (v.contracts) head.push('fiscal.col.lifetime_contract');
  if (v.expense) head.push('fiscal.col.lifetime_expense');
  if (v.profit) head.push('fiscal.col.lifetime_profit');
  const rows = report.projects.map((p) => {
    const cells = [`<td><a href="/projects.html?project=${p.id}#overview">${escapeHtml(p.projectCode)}</a> — ${escapeHtml(p.projectName)}</td>`];
    if (v.contracts) cells.push(`<td>${money(p.year.revenueReporting, cur)}</td>`);
    if (v.payments) cells.push(`<td>${money(p.year.collectedReporting, cur)}</td>`);
    if (v.consumption) cells.push(`<td>${money(p.year.consumptionReporting, cur)}</td>`);
    if (v.labor) cells.push(`<td>${money(p.year.laborReporting, cur)}</td>`);
    if (v.generalExpenses) cells.push(`<td>${money(p.year.generalExpenseReporting, cur)}</td>`);
    if (v.expense) cells.push(`<td>${money(p.year.expenseReporting, cur)}</td>`);
    if (v.profit) cells.push(`<td>${money(p.year.profitReporting, cur)}</td>`);
    if (v.contracts) cells.push(`<td>${money(p.lifetime.contractReporting, cur)}</td>`);
    if (v.expense) cells.push(`<td>${money(p.lifetime.expenseReporting, cur)}</td>`);
    if (v.profit) cells.push(`<td>${money(p.lifetime.profitReporting, cur)}</td>`);
    return `<tr>${cells.join('')}</tr>`;
  });
  const factory = report.factory.totals;
  const factoryCards = [];
  if (factory.overheadReadyReporting != null) {
    factoryCards.push(kpi('fiscal.kpi.overhead_ready', money(factory.overheadReadyReporting, cur)));
    factoryCards.push(kpi('fiscal.kpi.overhead_pending', money(factory.overheadPendingReporting, cur)));
  }
  if (factory.distributedReporting != null) factoryCards.push(kpi('fiscal.kpi.distributed', money(factory.distributedReporting, cur)));
  const cash = report.cashFlow
    ? section('fiscal.cash.title', table(['fiscal.col.currency', 'fiscal.col.cash_in', 'fiscal.col.cash_out', 'fiscal.col.cash_net'],
      report.cashFlow.map((row) => `<tr><td>${escapeHtml(row.currencyCode)}</td><td>${money(row.inAmount, row.currencyCode)}</td>
        <td>${money(row.outAmount, row.currencyCode)}</td><td>${money(row.netAmount, row.currencyCode)}</td></tr>`)), 'fiscal.cash.note')
    : '';
  return `${cards.length ? `<div class="fos-kpi-grid">${cards.join('')}</div>` : ''}${unrecognized}
    ${section('fiscal.report.projects', table(head, rows), 'fiscal.report.note')}
    ${cash}
    ${factoryCards.length ? section('fiscal.report.factory', `<div class="fos-kpi-grid">${factoryCards.join('')}</div>`, 'fiscal.report.factory_note') : ''}`;
}

function renderCorrections(data) {
  const rows = data.items.map((row) => `<tr><td>${escapeHtml(row.createdAt)}</td><td>${escapeHtml(row.userName || '')}</td>
    <td>${escapeHtml(row.entity)}${row.entityRef ? ` #${escapeHtml(row.entityRef)}` : ''}</td>
    <td>${escapeHtml((row.affectedDates || []).join(', '))}</td><td>${escapeHtml(row.reason)}</td></tr>`);
  return section('fiscal.corrections.title', table(['factory.col.date', 'fiscal.col.user', 'fiscal.col.record', 'fiscal.col.dates', 'fiscal.col.reason'], rows),
    'fiscal.corrections.note');
}

export function createFactoryFiscal({ entityModal }) {
  const el = (id) => document.getElementById(id);
  const select = el('factoryFiscalYear');
  const requested = Number(new URLSearchParams(location.search).get('year')) || null;
  let years = null;
  let preview = null;

  async function fillYears() {
    if (years) return;
    const data = await fetchJson('/api/factory/fiscal-years');
    years = data.years;
    select.innerHTML = years.map((row) => `<option value="${row.year}">${row.year}${row.status === 'closed' ? ` · ${escapeHtml(t('fiscal.status.closed'))}` : ''}</option>`).join('');
    const pick = years.some((row) => row.year === requested) ? requested : data.currentYear;
    select.value = String(pick);
  }

  async function load() {
    const body = el('factoryFiscalBody');
    body.innerHTML = `<p class="fos-text-muted">${escapeHtml(t('common.loading'))}</p>`;
    try {
      await fillYears();
      const year = select.value;
      const [closing, report, corrections] = await Promise.all([
        fetchJson(`/api/factory/fiscal-years/${year}/closing-preview`),
        fetchJson(`/api/factory/fiscal-years/${year}/report`),
        fetchJson(`/api/factory/fiscal-years/${year}/corrections`)
      ]);
      preview = closing;
      body.innerHTML = renderStatus(year, closing) + renderReport(report) + renderCorrections(corrections);
    } catch (err) {
      body.innerHTML = `<p class="fos-alert fos-alert-error">${escapeHtml(err?.message || t('factory.detail.load_error'))}</p>`;
    }
    applyTranslations();
  }

  select.addEventListener('change', () => {
    const url = new URL(location.href);
    url.searchParams.set('year', select.value);
    history.replaceState(null, '', url);
    load();
  });

  el('factoryFiscalBody').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-fiscal-close]');
    if (!btn || !preview || !hasPermission('factory.fiscal.close')) return;
    const year = btn.dataset.fiscalClose;
    entityModal.open({
      title: t('fiscal.close.title'),
      bodyHtml: `
        <p class="fos-alert fos-alert-warning">${escapeHtml(t('fiscal.close.confirm'))}</p>
        <div class="fos-field">
          <label for="factoryFiscalNote">${escapeHtml(t('fiscal.close.note'))}</label>
          <input type="text" id="factoryFiscalNote" maxlength="500" />
        </div>`,
      saveLabel: t('fiscal.close.button'),
      onSave: async () => {
        await fetchJson(`/api/factory/fiscal-years/${year}/close`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedFingerprint: preview.fingerprint, note: el('factoryFiscalNote').value.trim() || null })
        });
        years = null;
        await load();
        return true;
      }
    });
  });

  return { fiscal: load };
}
