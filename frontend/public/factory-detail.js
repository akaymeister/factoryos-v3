import { t, applyTranslations } from '/packages/ui/js/i18n.js';
import { hasPermission } from '/packages/ui/js/permission-gate.js';
import { fetchJson, escapeHtml } from '/packages/ui/js/page-helpers.js';
import { formatMoney, formatNumber } from '/packages/ui/js/money.js';

/** Fabrika Detay sekmeleri. Yalnız okuma; tek yazma işlemi elle genel gider sınıflandırmasıdır (factory.overhead.manage). */

const CATEGORY_KEYS = ['rent', 'fuel', 'electricity', 'maintenance', 'security', 'management', 'other', 'excluded'];

function label(prefix, value) {
  if (value == null || value === '') return '—';
  const key = `${prefix}.${value}`;
  const text = t(key);
  return text === key ? String(value) : text;
}

function money(amount, code) {
  return amount == null ? '—' : escapeHtml(formatMoney(amount, code));
}

function qty(value) {
  return value == null ? '—' : escapeHtml(formatNumber(value, { maximumFractionDigits: 3 }));
}

function badge(text, tone = 'neutral') {
  return `<span class="fos-badge fos-badge-${tone} fos-badge-sm">${escapeHtml(text)}</span>`;
}

function kpi(labelKey, valueHtml) {
  return `<div class="fos-card fos-kpi"><div class="fos-kpi-label">${escapeHtml(t(labelKey))}</div><div class="fos-kpi-value">${valueHtml}</div></div>`;
}

function table(headKeys, rowsHtml, emptyKey = 'factory.detail.empty') {
  const head = headKeys.map((key) => `<th>${escapeHtml(t(key))}</th>`).join('');
  const body = rowsHtml.length
    ? rowsHtml.join('')
    : `<tr><td colspan="${headKeys.length}" class="fos-text-muted">${escapeHtml(t(emptyKey))}</td></tr>`;
  return `<div class="fos-table-wrap"><table class="fos-table fos-table-compact"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function section(titleKey, innerHtml, noteKey = null) {
  const note = noteKey ? `<p class="fos-text-muted">${escapeHtml(t(noteKey))}</p>` : '';
  return `<div class="fos-card fos-form-section"><h2 class="fos-settings-title">${escapeHtml(t(titleKey))}</h2>${note}${innerHtml}</div>`;
}

function showError(target, err) {
  target.innerHTML = `<p class="fos-alert fos-alert-error">${escapeHtml(err?.message || t('factory.detail.load_error'))}</p>`;
}

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function fillMonthSelect(select) {
  const now = new Date();
  const options = [];
  for (let i = 0; i < 24; i += 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = d.toISOString().slice(0, 7);
    options.push(`<option value="${key}">${key}</option>`);
  }
  select.innerHTML = options.join('');
  select.value = currentMonth();
}

function fillYearSelect(select) {
  const year = new Date().getFullYear();
  const options = [];
  for (let y = year; y >= year - 4; y -= 1) options.push(`<option value="${y}">${y}</option>`);
  select.innerHTML = options.join('');
  select.value = String(year);
}

function sumByKey(months, pick) {
  const map = new Map();
  for (const month of months) {
    for (const row of pick(month) || []) {
      const current = map.get(row.key) || { key: row.key, count: 0, ready: 0, pending: 0, total: 0 };
      current.count += Number(row.count || 0);
      current.ready += Number(row.readyReporting || 0);
      current.pending += Number(row.pendingReporting || 0);
      current.total += Number(row.totalReporting || 0);
      map.set(row.key, current);
    }
  }
  return [...map.values()];
}

/* ---------- Genel Bakış ---------- */

function renderOverview(data) {
  const cur = data.reportingCurrency;
  const totals = data.totals;
  const month = data.months.find((m) => m.monthKey === currentMonth()) || data.months[data.months.length - 1] || null;
  const cards = [];
  if (totals.stockValueReporting != null) cards.push(kpi('factory.overview.kpi.stock_value', money(totals.stockValueReporting, cur)));
  if (totals.overheadReadyReporting != null) {
    cards.push(kpi('factory.overview.kpi.year_ready', money(totals.overheadReadyReporting, cur)));
    cards.push(kpi('factory.overview.kpi.year_pending', money(totals.overheadPendingReporting, cur)));
    if (month?.overhead) cards.push(kpi('factory.overview.kpi.month_total', money(month.overhead.totalReporting, cur)));
  }
  if (totals.distributedReporting != null) {
    cards.push(kpi('factory.overview.kpi.year_distributed', money(totals.distributedReporting, cur)));
    cards.push(kpi('factory.overview.kpi.year_legacy', money(totals.legacyAllocatedReporting, cur)));
  }
  const showOverhead = totals.overheadReadyReporting != null;
  const showDist = totals.distributedReporting != null;
  const head = ['factory.col.month'];
  if (showOverhead) head.push('factory.col.ready', 'factory.col.pending', 'factory.col.total', 'factory.col.pending_count');
  if (showDist) head.push('factory.col.basis', 'factory.col.distributed', 'factory.col.legacy');
  const rows = data.months.slice().reverse().map((m) => {
    const cells = [`<td>${escapeHtml(m.monthKey)}</td>`];
    if (showOverhead) {
      cells.push(`<td>${money(m.overhead?.readyReporting, cur)}</td>`, `<td>${money(m.overhead?.pendingReporting, cur)}</td>`,
        `<td>${money(m.overhead?.totalReporting, cur)}</td>`, `<td>${escapeHtml(String(m.overhead?.pendingCount ?? '—'))}</td>`);
    }
    if (showDist) {
      const locked = m.distribution?.basis === 'distribution';
      cells.push(`<td>${badge(t(locked ? 'factory.basis.distribution' : 'factory.basis.legacy'), locked ? 'success' : 'neutral')}</td>`,
        `<td>${money(m.distribution?.distributedReporting, cur)}</td>`, `<td>${money(m.distribution?.legacyAllocatedReporting, cur)}</td>`);
    }
    return `<tr>${cells.join('')}</tr>`;
  });
  const tableHtml = head.length > 1 ? section('factory.overview.monthly', table(head, rows), 'factory.overview.basis_note') : '';
  return `${cards.length ? `<div class="fos-kpi-grid">${cards.join('')}</div>` : ''}${tableHtml}`;
}

/* ---------- Stok ---------- */

function renderStock(data) {
  const cur = data.reportingCurrency;
  const cards = [kpi('factory.stock.kpi.items', escapeHtml(String(data.items.length)))];
  if (data.valueReporting != null) cards.push(kpi('factory.stock.kpi.value', money(data.valueReporting, cur)));
  if (data.uncostedLayers > 0) cards.push(kpi('factory.stock.kpi.uncosted', escapeHtml(String(data.uncostedLayers))));
  const costCol = data.canViewCost;
  const itemHead = ['factory.col.product', 'factory.col.warehouse', 'factory.col.quantity'];
  if (costCol) itemHead.push('factory.col.fifo_value');
  const items = data.items.map((row) => `<tr><td>${escapeHtml(row.productCode)} — ${escapeHtml(row.productName)}</td><td>${escapeHtml(row.warehouseName)}</td>
    <td>${qty(row.quantity)} ${escapeHtml(row.unitCode || '')}</td>${costCol ? `<td>${money(row.valueReporting, cur)}</td>` : ''}</tr>`);
  const heldHead = ['factory.col.project', 'factory.col.quantity'];
  if (costCol) heldHead.push('factory.col.fifo_value');
  const held = data.projectHeld.map((row) => `<tr><td>${escapeHtml(row.projectCode)} — ${escapeHtml(row.projectName)}</td>
    <td>${qty(row.quantity)}</td>${costCol ? `<td>${money(row.valueReporting, cur)}</td>` : ''}</tr>`);
  const moveHead = ['factory.col.date', 'factory.col.document', 'factory.col.product', 'factory.col.quantity', 'factory.col.project'];
  if (costCol) moveHead.push('factory.col.cost');
  const move = (row) => `<tr><td>${escapeHtml(row.movementDate)}</td><td>${escapeHtml(row.movementNo || '')}</td>
    <td>${escapeHtml(row.productCode)} — ${escapeHtml(row.productName)}</td><td>${qty(row.quantity)} ${escapeHtml(row.unitCode || '')}</td>
    <td>${escapeHtml(row.projectCode || '—')}</td>${costCol ? `<td>${money(row.costReporting, cur)}</td>` : ''}</tr>`;
  return `<div class="fos-kpi-grid">${cards.join('')}</div>
    ${section('factory.stock.own', table(itemHead, items), 'factory.stock.own_note')}
    ${section('factory.stock.issues', table(moveHead, data.issues.map(move)))}
    ${section('factory.stock.returns', table(moveHead, data.returns.map(move)))}
    ${section('factory.stock.project_held', table(heldHead, held), 'factory.stock.project_held_note')}`;
}

/* ---------- Satınalma ---------- */

function renderPurchasing(data) {
  const items = data.items || [];
  const sum = (key) => items.reduce((acc, row) => acc + Number(row[key] || 0), 0);
  const cards = [
    kpi('factory.purchasing.kpi.orders', escapeHtml(String(items.filter((row) => row.orderId).length))),
    kpi('factory.purchasing.kpi.waiting_receipt', escapeHtml(String(items.filter((row) => row.receiptStatus === 'waiting_receipt' || row.receiptStatus === 'partial_received').length))),
    kpi('factory.purchasing.kpi.service_lines', escapeHtml(String(sum('serviceLines')))),
    kpi('factory.purchasing.kpi.fixed_asset_lines', escapeHtml(String(sum('fixedAssetLines'))))
  ];
  const head = ['factory.col.request', 'factory.col.order', 'factory.col.order_status', 'factory.col.receipt_status',
    'factory.col.stock_lines', 'factory.col.service_lines', 'factory.col.fixed_asset_lines'];
  if (data.canViewCost) head.push('factory.col.total');
  const rows = items.map((row) => `<tr><td>${escapeHtml(row.requestNo || '')}<br><span class="fos-text-muted">${escapeHtml(row.title || '')}</span></td>
    <td>${escapeHtml(row.orderNo || '—')}</td>
    <td>${escapeHtml(row.orderStatus ? label('purchasing.status.order', row.orderStatus) : label('purchasing.status.request', row.requestStatus))}</td>
    <td>${escapeHtml(label('purchasing.receipt_status', row.receiptStatus))}</td>
    <td>${row.stockLines}</td><td>${row.serviceLines}</td><td>${row.fixedAssetLines}</td>
    ${data.canViewCost ? `<td>${money(row.lineTotalLocal, data.localCurrencyCode)}</td>` : ''}</tr>`);
  return `<div class="fos-kpi-grid">${cards.join('')}</div>${section('page.factory.purchasing', table(head, rows), 'factory.purchasing.note')}`;
}

/* ---------- Personel ---------- */

function renderPersonnel(data) {
  const labor = data.labor;
  const cards = [
    kpi('factory.personnel.kpi.employees', escapeHtml(String(data.employees.length))),
    kpi('factory.personnel.kpi.payroll_status', escapeHtml(label('hr.payroll.status', data.payrollStatus)))
  ];
  if (labor) cards.push(kpi('factory.personnel.kpi.labor_total', money(labor.totalReporting, labor.reportingCurrency)));
  const employees = data.employees.map((row) => `<tr><td>${escapeHtml(row.employeeNo || '')}</td><td>${escapeHtml(row.fullName)}</td>
    <td>${escapeHtml(label('factory.employment', row.employmentStatus))}</td></tr>`);
  const attendance = data.attendance.map((row) => `<tr><td>${escapeHtml(row.fullName)}</td>
    <td>${escapeHtml(label('hr.att.class', row.laborClass))}</td><td>${row.days}</td></tr>`);
  let laborHtml = '';
  if (labor) {
    const byClass = labor.byClass.map((row) => `<tr><td>${escapeHtml(label('hr.att.class', row.laborClass))}</td>
      <td>${qty(row.normalHours)}</td><td>${qty(row.overtimeHours)}</td><td>${money(row.amount, labor.reportingCurrency)}</td></tr>`);
    const people = labor.employees.map((row) => `<tr><td>${escapeHtml(row.fullName)}</td>
      <td>${qty(row.normalHours)}</td><td>${qty(row.overtimeHours)}</td><td>${money(row.amount, labor.reportingCurrency)}</td></tr>`);
    const head = ['factory.col.labor_class', 'factory.col.normal_hours', 'factory.col.overtime_hours', 'factory.col.amount'];
    laborHtml = section('factory.personnel.labor', table(head, byClass), labor.source === 'stored' ? null : 'factory.personnel.labor_estimate')
      + section('factory.personnel.labor_by_employee', table(['factory.col.employee', ...head.slice(1)], people));
  }
  return `<div class="fos-kpi-grid">${cards.join('')}</div>
    ${section('factory.personnel.employees', table(['factory.col.employee_no', 'factory.col.employee', 'factory.col.status'], employees))}
    ${section('factory.personnel.attendance', table(['factory.col.employee', 'factory.col.labor_class', 'factory.col.days'], attendance))}
    ${laborHtml}`;
}

/* ---------- Genel Giderler ---------- */

function statusTone(status) {
  if (status === 'ready') return 'success';
  if (status === 'excluded') return 'neutral';
  return 'warning';
}

function renderOverhead(pool, subjects, canManage) {
  const cur = pool.reportingCurrency;
  const totals = pool.totals;
  const cards = [
    kpi('factory.overhead.kpi.ready', money(totals.readyReporting, cur)),
    kpi('factory.overhead.kpi.pending', money(totals.pendingReporting, cur)),
    kpi('factory.overhead.kpi.excluded', money(totals.excludedReporting, cur)),
    kpi('factory.overhead.kpi.pending_count', escapeHtml(String(pool.entries.filter((e) => e.status !== 'ready' && e.status !== 'excluded').length)))
  ];
  const catHead = ['factory.col.category', 'factory.col.count', 'factory.col.ready', 'factory.col.pending', 'factory.col.total'];
  const bucketRow = (prefix) => (row) => `<tr><td>${escapeHtml(label(prefix, row.key))}</td><td>${row.count}</td>
    <td>${money(row.readyReporting, cur)}</td><td>${money(row.pendingReporting, cur)}</td><td>${money(row.totalReporting, cur)}</td></tr>`;
  const entryHead = ['factory.col.date', 'factory.col.document', 'factory.col.source', 'factory.col.description', 'factory.col.amount', 'factory.col.category', 'factory.col.status'];
  const entryRow = (e) => `<tr><td>${escapeHtml(e.occurredOn)}</td><td>${escapeHtml(e.sourceDocumentNo || '')}</td>
    <td>${escapeHtml(label('factory.source', e.sourceKind))}</td><td>${escapeHtml(e.description || e.categoryName || e.fullName || '')}</td>
    <td>${money(e.amount, e.currencyCode)}${e.amountReporting != null && e.currencyCode !== cur ? `<br><span class="fos-text-muted">${money(e.amountReporting, cur)}</span>` : ''}</td>
    <td>${escapeHtml(label('factory.category', e.category || 'unclassified'))}</td>
    <td>${badge(label('factory.status', e.status), statusTone(e.status))}</td></tr>`;
  const pending = pool.entries.filter((e) => e.status !== 'ready' && e.status !== 'excluded');
  const subjectHead = ['factory.col.subject', 'factory.col.name', 'factory.col.suggested', 'factory.col.decision'];
  if (canManage) subjectHead.push('factory.col.actions');
  const subjectRows = (subjects?.subjects || []).map((s) => `<tr><td>${escapeHtml(label('factory.subject', s.subjectType))}</td>
    <td>${escapeHtml(s.name || '')}${s.orderNo ? ` <span class="fos-text-muted">${escapeHtml(s.orderNo)}</span>` : ''}</td>
    <td>${escapeHtml(label('factory.category', s.suggestedCategory))}</td>
    <td>${s.decision ? escapeHtml(label('factory.category', s.decision)) : badge(t('factory.overhead.undecided'), s.reviewRequired ? 'warning' : 'neutral')}</td>
    ${canManage ? `<td><button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" data-classify="${escapeHtml(s.subjectType)}:${s.subjectId}">${escapeHtml(t('factory.overhead.classify'))}</button></td>` : ''}</tr>`);
  return `<div class="fos-kpi-grid">${cards.join('')}</div>
    ${section('factory.overhead.by_category', table(catHead, totals.byCategory.map(bucketRow('factory.category'))))}
    ${section('factory.overhead.pending', table(entryHead, pending.map(entryRow)), 'factory.overhead.pending_note')}
    ${section('factory.overhead.entries', table(entryHead, pool.entries.map(entryRow)))}
    ${subjects ? section('factory.overhead.classification', table(subjectHead, subjectRows), 'factory.overhead.classification_note') : ''}`;
}

/* ---------- Proje Dağıtımları ---------- */

function renderDistributions(preview, history) {
  const cur = preview.reportingCurrency;
  const locked = Boolean(preview.distribution);
  const stateTone = locked ? 'success' : preview.state === 'ready' ? 'neutral' : 'warning';
  const cards = [
    kpi('factory.distribution.kpi.state', badge(label('factory.distribution.state', preview.state), stateTone)),
    kpi('factory.distribution.kpi.pool', money(locked ? preview.distribution.poolReporting : preview.pool.readyReporting, cur)),
    kpi('factory.distribution.kpi.contract_base', money(locked ? preview.distribution.contractBaseReporting : preview.contractBaseReporting, cur))
  ];
  if (!locked) cards.push(kpi('factory.distribution.kpi.legacy', money(preview.legacy.totalReporting, cur)));
  const blockers = preview.blockers.length && !locked
    ? `<div class="fos-alert fos-alert-warning">${preview.blockers.map((b) => escapeHtml(t(`factory.blocker.${b.code}`, { count: b.count ?? '' }))).join('<br>')}</div>`
    : '';
  const ratio = (value) => (value == null ? '—' : `${escapeHtml(formatNumber(Number(value) * 100, { maximumFractionDigits: 4 }))} %`);
  let linesHtml;
  if (locked) {
    const rows = preview.distribution.lines.map((l) => `<tr><td>${escapeHtml(l.projectCode)} — ${escapeHtml(l.projectName)}</td>
      <td>${money(l.contractBaseReporting, cur)}</td><td>${ratio(l.ratio)}</td><td>${money(l.amountReporting, cur)}</td></tr>`);
    linesHtml = section('factory.distribution.locked_lines', table(['factory.col.project', 'factory.col.contract_base', 'factory.col.ratio', 'factory.col.amount'], rows),
      preview.state === 'locked_source_changed' ? 'factory.distribution.source_changed' : 'factory.distribution.locked_note');
  } else {
    const legacy = new Map(preview.legacy.allocations.map((a) => [a.projectId, a.amountReporting]));
    const rows = preview.projects.map((p) => `<tr><td>${escapeHtml(p.projectCode)} — ${escapeHtml(p.projectName)}</td>
      <td>${p.eligible ? badge(t('factory.distribution.eligible'), 'success') : badge(label('factory.reason', p.reason), 'neutral')}</td>
      <td>${money(p.contractBaseReporting, cur)}</td><td>${ratio(p.ratio)}</td><td>${money(p.amountReporting, cur)}</td>
      <td>${money(legacy.get(p.projectId) ?? null, cur)}</td></tr>`);
    linesHtml = section('factory.distribution.preview', table(['factory.col.project', 'factory.col.eligibility', 'factory.col.contract_base',
      'factory.col.ratio', 'factory.col.preview_amount', 'factory.col.legacy'], rows), 'factory.distribution.preview_note');
  }
  const historyRows = history.map((h) => `<tr><td>${escapeHtml(h.monthKey)}</td><td>${badge(label('factory.distribution.status', h.status), h.status === 'locked' ? 'success' : 'neutral')}</td>
    <td>${money(h.poolReporting, h.reportingCurrency)}</td><td>${escapeHtml(String(h.projectCount ?? ''))}</td>
    <td>${escapeHtml(h.lockedAt || '')}<br><span class="fos-text-muted">${escapeHtml(h.lockedBy?.name || '')}</span></td>
    <td>${escapeHtml(h.correctionReason || '')}</td></tr>`);
  return `<div class="fos-kpi-grid">${cards.join('')}</div>${blockers}${linesHtml}
    ${section('factory.distribution.history', table(['factory.col.month', 'factory.col.status', 'factory.col.pool', 'factory.col.project_count',
    'factory.col.locked', 'factory.col.correction_reason'], historyRows), 'factory.distribution.readonly_note')}`;
}

/* ---------- Raporlar ---------- */

function renderReports(data, monthFilter) {
  const cur = data.reportingCurrency;
  const months = monthFilter ? data.months.filter((m) => m.monthKey === monthFilter) : data.months;
  const parts = [];
  if (data.totals.overheadReadyReporting != null) {
    const cats = sumByKey(months, (m) => m.overhead?.byCategory).map((row) => `<tr><td>${escapeHtml(label('factory.category', row.key))}</td><td>${row.count}</td>
      <td>${money(row.ready.toFixed(6), cur)}</td><td>${money(row.pending.toFixed(6), cur)}</td><td>${money(row.total.toFixed(6), cur)}</td></tr>`);
    const sources = sumByKey(months, (m) => m.overhead?.bySource).map((row) => `<tr><td>${escapeHtml(label('factory.source', row.key))}</td><td>${row.count}</td>
      <td>${money(row.ready.toFixed(6), cur)}</td><td>${money(row.pending.toFixed(6), cur)}</td><td>${money(row.total.toFixed(6), cur)}</td></tr>`);
    const head = ['factory.col.category', 'factory.col.count', 'factory.col.ready', 'factory.col.pending', 'factory.col.total'];
    parts.push(section('factory.reports.by_category', table(head, cats)));
    parts.push(section('factory.reports.by_source', table(['factory.col.source', ...head.slice(1)], sources)));
  }
  if (data.totals.distributedReporting != null) {
    const rows = months.slice().reverse().map((m) => {
      const isLocked = m.distribution.basis === 'distribution';
      return `<tr><td>${escapeHtml(m.monthKey)}</td><td>${badge(t(isLocked ? 'factory.basis.distribution' : 'factory.basis.legacy'), isLocked ? 'success' : 'neutral')}</td>
        <td>${money(m.overhead?.readyReporting, cur)}</td><td>${money(m.distribution.distributedReporting, cur)}</td><td>${money(m.distribution.legacyAllocatedReporting, cur)}</td></tr>`;
    });
    parts.push(section('factory.reports.distribution', table(['factory.col.month', 'factory.col.basis', 'factory.col.ready', 'factory.col.distributed', 'factory.col.legacy'], rows),
      'factory.overview.basis_note'));
  }
  if (!parts.length) parts.push(`<div class="fos-empty-state"><p>${escapeHtml(t('factory.reports.no_sections'))}</p></div>`);
  return parts.join('');
}

/* ---------- Kontrol ---------- */

export function createFactoryDetail({ entityModal }) {
  const el = (id) => document.getElementById(id);
  fillYearSelect(el('factoryOverviewYear'));
  fillYearSelect(el('factoryReportsYear'));
  fillMonthSelect(el('factoryPersonnelMonth'));
  fillMonthSelect(el('factoryOverheadMonth'));
  fillMonthSelect(el('factoryDistributionMonth'));
  let reportsCache = null;

  async function run(targetId, task) {
    const target = el(targetId);
    target.innerHTML = `<p class="fos-text-muted">${escapeHtml(t('common.loading'))}</p>`;
    try {
      target.innerHTML = await task();
    } catch (err) {
      showError(target, err);
    }
    applyTranslations();
  }

  const loaders = {
    overview: () => run('factoryOverviewBody', async () => renderOverview(await fetchJson(`/api/factory/summary?year=${el('factoryOverviewYear').value}`))),
    stock: () => run('factoryStockBody', async () => renderStock(await fetchJson('/api/factory/stock'))),
    purchasing: () => run('factoryPurchasingBody', async () => renderPurchasing(await fetchJson('/api/factory/purchasing'))),
    personnel: () => run('factoryPersonnelBody', async () => renderPersonnel(await fetchJson(`/api/factory/personnel/${el('factoryPersonnelMonth').value}`))),
    overhead: () => run('factoryOverheadBody', async () => {
      const month = el('factoryOverheadMonth').value;
      const [pool, subjects] = await Promise.all([fetchJson(`/api/factory/overhead/${month}`), fetchJson('/api/factory/overhead-classifications')]);
      return renderOverhead(pool, subjects, hasPermission('factory.overhead.manage'));
    }),
    distributions: () => run('factoryDistributionBody', async () => {
      const month = el('factoryDistributionMonth').value;
      const [preview, history] = await Promise.all([fetchJson(`/api/factory/overhead/${month}/distribution`), fetchJson('/api/factory/overhead-distributions')]);
      return renderDistributions(preview, history.distributions || []);
    }),
    reports: () => run('factoryReportsBody', async () => {
      reportsCache = await fetchJson(`/api/factory/reports?year=${el('factoryReportsYear').value}`);
      const monthSelect = el('factoryReportsMonth');
      const keep = monthSelect.value;
      monthSelect.innerHTML = `<option value="">${escapeHtml(t('factory.reports.all_months'))}</option>`
        + reportsCache.months.map((m) => `<option value="${m.monthKey}">${m.monthKey}</option>`).join('');
      monthSelect.value = reportsCache.months.some((m) => m.monthKey === keep) ? keep : '';
      return renderReports(reportsCache, monthSelect.value);
    })
  };

  el('factoryOverviewYear').addEventListener('change', () => loaders.overview());
  el('factoryPersonnelMonth').addEventListener('change', () => loaders.personnel());
  el('factoryOverheadMonth').addEventListener('change', () => loaders.overhead());
  el('factoryDistributionMonth').addEventListener('change', () => loaders.distributions());
  el('factoryReportsYear').addEventListener('change', () => loaders.reports());
  el('factoryReportsMonth').addEventListener('change', () => {
    if (!reportsCache) return;
    el('factoryReportsBody').innerHTML = renderReports(reportsCache, el('factoryReportsMonth').value);
    applyTranslations();
  });

  el('factoryOverheadBody').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-classify]');
    if (!btn || !hasPermission('factory.overhead.manage')) return;
    const [subjectType, subjectId] = btn.dataset.classify.split(':');
    const options = [`<option value="">${escapeHtml(t('factory.overhead.remove_decision'))}</option>`]
      .concat(CATEGORY_KEYS.map((key) => `<option value="${key}">${escapeHtml(label('factory.category', key))}</option>`)).join('');
    entityModal.open({
      title: t('factory.overhead.classify'),
      bodyHtml: `
        <div class="fos-field">
          <label for="factoryClassifyCategory">${escapeHtml(t('factory.col.category'))}</label>
          <select id="factoryClassifyCategory">${options}</select>
        </div>
        <div class="fos-field">
          <label for="factoryClassifyNote">${escapeHtml(t('factory.overhead.note'))}</label>
          <input type="text" id="factoryClassifyNote" maxlength="500" />
        </div>
        <p class="fos-text-muted">${escapeHtml(t('factory.overhead.classify_hint'))}</p>`,
      saveLabel: t('common.save'),
      onSave: async () => {
        await fetchJson('/api/factory/overhead-classifications', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subjectType,
            subjectId: Number(subjectId),
            category: el('factoryClassifyCategory').value || null,
            note: el('factoryClassifyNote').value.trim() || null
          })
        });
        await loaders.overhead();
        return true;
      }
    });
  });

  return loaders;
}
