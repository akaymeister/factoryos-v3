import { formatMoney } from '/packages/ui/js/money.js';
import { applyTranslations } from '/packages/ui/js/i18n.js';

const TABS = ['overview', 'contracts', 'supply', 'labor', 'expenses', 'progress', 'payments'];

function moneyText(amount, code) {
  if (amount == null || amount === '' || !code) return '—';
  try { return formatMoney(amount, code); } catch (err) { return '—'; }
}

function fileSize(bytes) {
  const size = Number(bytes || 0);
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}

function dateTimeText(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function projectId() {
  const id = new URLSearchParams(location.search).get('project');
  return id && /^\d+$/.test(id) ? id : '';
}

const TAB_PERMS = {
  overview: 'projects.overview.view',
  contracts: 'projects.contracts.view',
  supply: 'projects.supply.view',
  labor: 'projects.labor.view',
  expenses: 'projects.expenses.view',
  progress: 'projects.progress.view',
  payments: 'projects.payments.view'
};

function activeTab(allowed = TABS) {
  const hash = (location.hash || '').replace(/^#/, '');
  if (allowed.includes(hash)) return hash;
  return allowed[0] || '';
}

export function mountProjectWorkspace({ t, escapeHtml, fetchJson, entityModal, hasPermission }) {
  const chrome = document.getElementById('projectsModuleChrome');
  const workspace = document.getElementById('projectWorkspace');
  let moneyMeta = null;
  let contractCache = [];
  let currentProject = null;

  function projectCustomerLabel(project) {
    if (!project?.customerPartyId || !project.customerCurrentName) return '';
    return [project.customerCode, project.customerCurrentName].filter(Boolean).join(' ');
  }

  function historicalCounterparty(contract, current) {
    const stored = String(contract?.counterparty || '').trim();
    const name = String(currentProject?.customerCurrentName || '').trim();
    if (!stored || stored === current || stored === name) return '';
    return stored;
  }
  const allowedTabs = () => TABS.filter((tab) => hasPermission('projects.view') && hasPermission(TAB_PERMS[tab]));

  function showTab(tab) {
    document.querySelectorAll('#projectWorkspaceTabs .fos-tab').forEach((el) => {
      el.classList.toggle('active', el.dataset.workTab === tab);
    });
    for (const key of TABS) {
      const panel = document.getElementById(`work-${key}`);
      if (panel) panel.hidden = key !== tab;
    }
  }

  async function ensureMoney() {
    if (!moneyMeta) moneyMeta = await fetchJson('/api/projects/meta/money');
    return moneyMeta;
  }

  function currencyOptions(selected) {
    const codes = (moneyMeta && moneyMeta.currencies) || [];
    return codes.map((code) => `<option value="${escapeHtml(code)}"${code === selected ? ' selected' : ''}>${escapeHtml(code)}</option>`).join('');
  }

  function kpi(label, value) {
    return `<div class="fos-card fos-kpi"><div class="fos-kpi-label">${escapeHtml(label)}</div><div class="fos-kpi-value">${escapeHtml(value)}</div></div>`;
  }

  function buckets(rows) {
    if (!rows || !rows.length) return '';
    return `<p class="fos-text-muted">${rows.map((row) => escapeHtml(moneyText(row.amount, row.currency))).join(' · ')}</p>`;
  }

  async function renderOverview(id) {
    const data = await fetchJson(`/api/projects/${id}/overview`);
    const report = data.reportingCurrency || '';
    const panel = document.getElementById('work-overview');
    const show = data.visible || {};
    const laborCode = data.laborCurrency || report;
    const cards = [
      show.contracts && kpi(t('projects.kpi.contract'), moneyText(data.contractTotalReporting, report)),
      show.payments && kpi(t('projects.kpi.collection_contract'), moneyText(data.collectionContractRateReporting, report)),
      show.payments && kpi(t('projects.kpi.remaining'), moneyText(data.remainingReporting, report)),
      show.supply && kpi(t('projects.kpi.purchase'), moneyText(data.purchaseReporting, report)),
      show.supply && kpi(t('projects.kpi.consumption'), moneyText(data.consumptionReporting, report)),
      show.labor && kpi(t('projects.kpi.labor_confirmed'), moneyText(data.laborConfirmedReporting, laborCode)),
      show.labor && kpi(t('projects.kpi.labor_estimated'), moneyText(data.laborEstimatedReporting, laborCode)),
      show.expenses && kpi(t('projects.expenses.direct'), moneyText(data.directExpenseReporting, report)),
      show.expenses && kpi(t('projects.expenses.allocated'), moneyText(data.allocatedExpenseReporting, report))
    ].filter(Boolean);
    const details = [
      show.payments && `<p>${escapeHtml(t('projects.kpi.collection_spot'))}: <strong>${escapeHtml(moneyText(data.collectionSpotReporting, report))}</strong></p>
        <p class="fos-field-hint">${escapeHtml(t('projects.kpi.collection_spot_hint'))}</p>`,
      show.contracts && buckets(data.contractByCurrency),
      show.payments && buckets(data.remainingByCurrency),
      show.supply && data.purchaseUnpricedLines && `<p class="fos-field-hint">${escapeHtml(t('projects.supply.unpriced').replace('{n}', String(data.purchaseUnpricedLines)))}</p>`,
      show.supply && data.consumptionUncosted && `<p class="fos-field-hint">${escapeHtml(t('projects.supply.uncosted').replace('{n}', String(data.consumptionUncosted)).replace('{amount}', moneyText(data.consumptionKnownReporting, report)))}</p>`
    ].filter(Boolean);
    panel.innerHTML = (cards.length
      ? `<div class="fos-kpi-grid">${cards.join('')}</div>
        ${details.length ? `<div class="fos-card fos-form-section">${details.join('')}</div>` : ''}`
      : `<p class="fos-alert">${escapeHtml(t('projects.work.no_kpi'))}</p>`)
      + `<div class="fos-card fos-form-section">
          <div class="fos-page-header fos-page-header-compact">
            <h2 class="fos-settings-title">${escapeHtml(t('projects.fiscal.title'))}</h2>
            ${hasPermission('module.factory') && hasPermission('factory.fiscal.view')
              ? `<a class="fos-btn fos-btn-secondary fos-btn-sm" id="projectFiscalLink" href="/factory.html#fiscal">${escapeHtml(t('fiscal.link.annual_report'))}</a>`
              : ''}
          </div>
          <div class="fos-users-filter-bar">
            <div class="fos-field">
              <label for="projectFiscalYear">${escapeHtml(t('factory.filter.year'))}</label>
              <select id="projectFiscalYear"><option value="${new Date().getFullYear()}">${new Date().getFullYear()}</option></select>
            </div>
          </div>
          <div id="projectFiscalBody"></div>
        </div>`;
    document.getElementById('projectFiscalYear').addEventListener('change', () => renderFiscalYear(id));
    await renderFiscalYear(id);
  }

  async function renderFiscalYear(id) {
    const select = document.getElementById('projectFiscalYear');
    const body = document.getElementById('projectFiscalBody');
    if (!select || !body) return;
    const year = select.value;
    const link = document.getElementById('projectFiscalLink');
    if (link) link.href = `/factory.html?year=${encodeURIComponent(year)}#fiscal`;
    let data;
    try {
      data = await fetchJson(`/api/projects/${id}/fiscal-year/${year}`);
    } catch (err) {
      body.innerHTML = `<p class="fos-alert fos-alert-error">${escapeHtml(err.message)}</p>`;
      return;
    }
    const years = [...new Set([new Date().getFullYear(), Number(year), ...(data.activityYears || [])])].sort((a, b) => b - a);
    select.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join('');
    select.value = String(year);
    const code = data.reportingCurrency;
    const v = data.visible || {};
    const rows = [
      v.contracts && ['projects.fiscal.revenue', data.yearValues.revenueReporting, data.lifetime.contractReporting],
      v.payments && ['projects.fiscal.collected', data.yearValues.collectedReporting, data.lifetime.collectedReporting],
      v.consumption && ['projects.fiscal.consumption', data.yearValues.consumptionReporting, data.lifetime.consumptionReporting],
      v.labor && ['projects.fiscal.labor', data.yearValues.laborReporting, data.lifetime.laborReporting],
      v.generalExpenses && ['projects.fiscal.general_expense', data.yearValues.generalExpenseReporting, data.lifetime.generalExpenseReporting],
      v.expense && ['projects.fiscal.expense', data.yearValues.expenseReporting, data.lifetime.expenseReporting],
      v.profit && ['projects.fiscal.profit', data.yearValues.profitReporting, data.lifetime.profitReporting]
    ].filter(Boolean);
    const status = data.status === 'closed' ? t('fiscal.status.closed') : t('fiscal.status.open');
    const unrecognized = v.contracts && data.yearValues.revenueUnrecognized > 0
      ? `<p class="fos-alert fos-alert-warning">${escapeHtml(t('projects.fiscal.revenue_unrecognized').replace('{count}', String(data.yearValues.revenueUnrecognized)))}</p>`
      : '';
    body.innerHTML = rows.length
      ? `<p class="fos-text-muted">${escapeHtml(`${data.startDate} – ${data.endDate} · ${status}`)}</p>${unrecognized}
        <div class="fos-table-wrap"><table class="fos-table fos-table-compact"><thead><tr>
          <th>${escapeHtml(t('projects.fiscal.item'))}</th>
          <th>${escapeHtml(t('projects.fiscal.selected_year'))}</th>
          <th>${escapeHtml(t('projects.fiscal.lifetime'))}</th>
        </tr></thead><tbody>${rows.map(([key, yearValue, lifetime]) => `<tr><td>${escapeHtml(t(key))}</td>
          <td>${escapeHtml(moneyText(yearValue, code))}</td><td>${escapeHtml(moneyText(lifetime, code))}</td></tr>`).join('')}</tbody></table></div>
        <p class="fos-field-hint">${escapeHtml(t('projects.fiscal.note'))}</p>`
      : `<p class="fos-alert">${escapeHtml(t('projects.work.no_kpi'))}</p>`;
  }

  function lineRows(lines) {
    return lines.map((line) => `<tr>
      <td>${escapeHtml(line.name)}</td>
      <td>${escapeHtml(moneyText(line.amount, line.currency))}</td>
      <td>${line.confirmedAmount == null ? '—' : escapeHtml(moneyText(line.confirmedAmount, line.currency))}</td>
      <td>${escapeHtml(t('projects.doc.' + line.documentationStatus))}</td>
      <td>${escapeHtml(moneyText(line.amountLocalLocked, moneyMeta.localCurrency))}</td>
      <td>${escapeHtml(String(line.fxLocalPerReporting))}</td>
      <td>${escapeHtml(moneyText(line.remainingCurrency, line.currency))}</td>
      <td>${escapeHtml(moneyText(line.remainingReporting, moneyMeta.reportingCurrency))}</td>
    </tr>`).join('');
  }

  async function renderContracts(id) {
    const data = await fetchJson(`/api/projects/${id}/contracts`);
    contractCache = data.contracts || [];
    const canEdit = hasPermission('projects.contracts.manage');
    const panel = document.getElementById('work-contracts');
    panel.innerHTML = `
      <div class="fos-page-header fos-page-header-compact">
        <h2 class="fos-settings-title">${escapeHtml(t('projects.work.contracts'))}</h2>
        ${canEdit ? `<button type="button" class="fos-btn fos-btn-primary" id="btnContractNew">${escapeHtml(t('projects.contract.new'))}</button>` : ''}
      </div>
      ${(contractCache.length ? contractCache.map((contract) => `
        <div class="fos-card fos-form-section">
          <div class="fos-page-header fos-page-header-compact">
            <h3>${escapeHtml(contract.contractNo)} · ${escapeHtml(projectCustomerLabel(currentProject) || contract.counterparty)}</h3>
            ${historicalCounterparty(contract, projectCustomerLabel(currentProject)) ? `<p class="fos-text-muted">${escapeHtml(t('projects.contract.customer_history'))}: ${escapeHtml(contract.counterparty)}</p>` : ''}
            ${canEdit ? `<button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" data-contract-edit="${contract.id}">${escapeHtml(t('common.edit'))}</button>` : ''}
          </div>
          <p class="fos-text-muted">${escapeHtml(contract.signedOn)}${contract.description ? ' · ' + escapeHtml(contract.description) : ''}</p>
          <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
            <th>${escapeHtml(t('projects.contract.line'))}</th>
            <th>${escapeHtml(t('projects.contract.amount'))}</th>
            <th>${escapeHtml(t('projects.contract.confirmed'))}</th>
            <th>${escapeHtml(t('projects.contract.doc_status'))}</th>
            <th>${escapeHtml(t('projects.contract.local_locked'))}</th>
            <th>${escapeHtml(t('projects.contract.rate'))}</th>
            <th>${escapeHtml(t('projects.contract.remain_currency'))}</th>
            <th>${escapeHtml(t('projects.contract.remain_reporting'))}</th>
          </tr></thead><tbody>${lineRows(contract.lines)}</tbody></table></div>
          <div class="fos-page-header fos-page-header-compact project-doc-head">
            <h4>${escapeHtml(t('projects.doc.title'))}</h4>
            ${canEdit ? `<label class="fos-btn fos-btn-secondary fos-btn-sm">${escapeHtml(t('projects.contract.add_file'))}<input class="project-file-input" type="file" data-contract-file="${contract.id}" accept="application/pdf,image/*" /></label>` : ''}
          </div>
          <div class="fos-table-wrap"><table class="fos-table project-doc-table"><thead><tr>
            <th>${escapeHtml(t('projects.doc.file'))}</th>
            <th>${escapeHtml(t('projects.doc.size'))}</th>
            <th>${escapeHtml(t('projects.doc.uploaded'))}</th>
            <th>${escapeHtml(t('projects.doc.action'))}</th>
          </tr></thead><tbody>${contract.files.length ? contract.files.map((file) => `<tr>
            <td>${escapeHtml(file.fileName)}</td>
            <td>${escapeHtml(fileSize(file.fileSize))}</td>
            <td>${escapeHtml(dateTimeText(file.createdAt))}</td>
            <td><a class="fos-btn fos-btn-secondary fos-btn-sm" href="/api/projects/documents/contracts/${file.id}" target="_blank" rel="noopener">${escapeHtml(t('projects.view'))}</a></td>
          </tr>`).join('') : `<tr><td colspan="4">${escapeHtml(t('projects.contract.no_file'))}</td></tr>`}</tbody></table></div>
        </div>`).join('') : `<p class="fos-text-muted">${escapeHtml(t('projects.contract.empty'))}</p>`)}`;
    document.getElementById('btnContractNew')?.addEventListener('click', () => openContractForm(id));
    panel.querySelectorAll('[data-contract-edit]').forEach((button) => {
      const contract = contractCache.find((item) => item.id === Number(button.dataset.contractEdit));
      button.addEventListener('click', () => openContractForm(id, contract));
    });
    panel.querySelectorAll('[data-contract-file]').forEach((input) => {
      input.addEventListener('change', () => uploadFile(`/api/projects/documents/contracts/${input.dataset.contractFile}`, input.files[0], () => renderContracts(id)));
    });
    applyTranslations();
  }

  function lineField(line = null) {
    const local = moneyMeta.localCurrency;
    const locked = Boolean(line && line.hasReceipts);
    const off = locked ? ' disabled' : '';
    const doc = line ? line.documentationStatus : 'undocumented';
    const pairQuote = line && line.pair ? line.pair.quote : local;
    const quoteOption = (code) => `<option value="${escapeHtml(code)}"${code === pairQuote ? ' selected' : ''}>${escapeHtml(code)}</option>`;
    return `<div class="fos-card fos-form-section ct-line" data-line${line ? ` data-line-id="${line.id}"` : ''}>
      <div class="ct-grid">
        <div class="fos-field ct-name"><label>${escapeHtml(t('projects.contract.line'))}</label><input data-f="name" value="${escapeHtml(line ? line.name : t('projects.contract.main_line'))}" /></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.contract.amount'))}</label><input data-f="amount" inputmode="decimal" value="${escapeHtml(line ? String(line.amount) : '')}"${off} /></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.contract.currency'))}</label><select data-f="currency"${off}>${currencyOptions(line ? line.currency : local)}</select></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.contract.doc_status'))}</label>
          <select data-f="doc">
            <option value="undocumented"${doc === 'undocumented' ? ' selected' : ''}>${escapeHtml(t('projects.doc.undocumented'))}</option>
            <option value="official_invoiced"${doc === 'official_invoiced' ? ' selected' : ''}>${escapeHtml(t('projects.doc.official_invoiced'))}</option>
          </select>
        </div>
        <div class="fos-field"><label>${escapeHtml(t('projects.contract.rate'))}</label><input data-f="rate" value="${escapeHtml(line ? String(line.fxLocalPerReporting) : (moneyMeta.todayRate ?? ''))}"${off} /></div>
        <div class="fos-field" data-pair hidden><label>${escapeHtml(t('projects.contract.pair'))}</label><input data-f="pairRate" placeholder="1 = ?" value="${escapeHtml(line && line.pair ? String(line.pair.rate) : '')}"${off} /></div>
        <div class="fos-field" data-pair hidden><label>${escapeHtml(t('projects.contract.pair_quote'))}</label><select data-f="pairQuote"${off}>${quoteOption(moneyMeta.localCurrency)}${quoteOption(moneyMeta.reportingCurrency)}</select></div>
        <div class="ct-line-actions">${locked ? '' : `<button type="button" class="fos-btn fos-btn-ghost fos-btn-sm" data-line-remove>${escapeHtml(t('projects.contract.remove_line'))}</button>`}</div>
        <p class="fos-field-hint ct-wide">${escapeHtml(t(locked ? 'projects.contract.locked_hint' : 'projects.contract.rate_hint'))}</p>
      </div>
    </div>`;
  }

  function bindPair(root) {
    root.querySelectorAll('[data-line]').forEach((line) => {
      const currency = line.querySelector('[data-f="currency"]');
      const pairs = line.querySelectorAll('[data-pair]');
      const sync = () => {
        const code = currency.value;
        const hide = code === moneyMeta.localCurrency || code === moneyMeta.reportingCurrency;
        pairs.forEach((el) => { el.hidden = hide; });
      };
      currency.addEventListener('change', sync);
      sync();
    });
  }

  async function openContractForm(id, contract = null) {
    await ensureMoney();
    const customerLabel = projectCustomerLabel(currentProject);
    const saveBtn = document.getElementById('entityEditModalSave');
    if (saveBtn) saveBtn.hidden = false;
    if (!customerLabel) {
      entityModal.open({
        title: t(contract ? 'projects.contract.edit' : 'projects.contract.new'),
        bodyHtml: `<p class="fos-alert fos-alert-error">${escapeHtml(t('projects.contract.customer_required'))}</p>`,
        onSave: async () => false
      });
      if (saveBtn) saveBtn.hidden = true;
      return;
    }
    const historical = contract ? historicalCounterparty(contract, customerLabel) : '';
    const lineHtml = contract ? contract.lines.map((line) => lineField(line)).join('') : lineField();
    entityModal.open({
      title: t(contract ? 'projects.contract.edit' : 'projects.contract.new'),
      modalClass: 'fos-modal-xxl',
      bodyHtml: `
        <div class="ct-grid ct-grid-head">
          <div class="fos-field"><label>${escapeHtml(t('projects.contract.no'))}</label><input id="ctNo" value="${escapeHtml(contract ? contract.contractNo : '')}" /></div>
          <div class="fos-field"><label>${escapeHtml(t('projects.contract.party'))}</label><input id="ctParty" value="${escapeHtml(customerLabel)}" readonly class="fos-input-readonly" /></div>
          ${historical ? `<p class="fos-text-muted ct-wide">${escapeHtml(t('projects.contract.customer_history'))}: ${escapeHtml(historical)}</p>` : ''}
          <div class="fos-field"><label>${escapeHtml(t('projects.contract.signed'))}</label><input id="ctDate" type="date" value="${escapeHtml(contract ? contract.signedOn : '')}" /></div>
          <div class="fos-field ct-wide"><label>${escapeHtml(t('projects.field.description'))}</label><textarea id="ctDesc" rows="2">${escapeHtml(contract ? contract.description : '')}</textarea></div>
        </div>
        <div id="ctLines">${lineHtml}</div>
        <button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" id="ctAddLine">${escapeHtml(t('projects.contract.add_line'))}</button>
        ${contract ? '' : `<p class="fos-field-hint">${escapeHtml(t('projects.contract.file_later'))}</p>`}`,
      onSave: async () => {
        const lines = [...document.querySelectorAll('#ctLines [data-line]')].map((line) => {
          const currency = line.querySelector('[data-f="currency"]').value;
          const body = {
            id: line.dataset.lineId ? Number(line.dataset.lineId) : null,
            name: line.querySelector('[data-f="name"]').value,
            amount: line.querySelector('[data-f="amount"]').value,
            currency,
            documentationStatus: line.querySelector('[data-f="doc"]').value,
            fxLocalPerReporting: line.querySelector('[data-f="rate"]').value
          };
          if (currency !== moneyMeta.localCurrency && currency !== moneyMeta.reportingCurrency) {
            body.pair = {
              base: currency,
              quote: line.querySelector('[data-f="pairQuote"]').value,
              rate: line.querySelector('[data-f="pairRate"]').value
            };
          }
          return body;
        });
        await fetchJson(contract ? `/api/projects/${id}/contracts/${contract.id}` : `/api/projects/${id}/contracts`, {
          method: contract ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contractNo: document.getElementById('ctNo').value,
            signedOn: document.getElementById('ctDate').value,
            description: document.getElementById('ctDesc').value,
            lines
          })
        });
        await renderContracts(id);
        if (activeTab() === 'overview') await renderOverview(id);
      }
    });
    const linesRoot = document.getElementById('ctLines');
    bindPair(linesRoot);
    linesRoot.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-line-remove]');
      if (!remove || linesRoot.querySelectorAll('[data-line]').length <= 1) return;
      remove.closest('[data-line]').remove();
    });
    document.getElementById('ctAddLine').addEventListener('click', () => {
      linesRoot.insertAdjacentHTML('beforeend', lineField());
      bindPair(linesRoot);
    });
  }

  async function renderPayments(id) {
    const [contracts, receipts] = await Promise.all([
      fetchJson(`/api/projects/${id}/contracts`),
      fetchJson(`/api/projects/${id}/receipts`)
    ]);
    contractCache = contracts.contracts || [];
    const panel = document.getElementById('work-payments');
    const rows = (receipts.receipts || []).map((receipt) => `<tr>
      <td>${escapeHtml(receipt.receivedOn)}</td>
      <td>${escapeHtml(moneyText(receipt.amount, receipt.currency))}</td>
      <td>${escapeHtml(t('projects.pay.method.' + receipt.paymentMethod))}</td>
      <td>${escapeHtml(moneyText(receipt.amountReportingSpot, moneyMeta.reportingCurrency))}</td>
      <td>${receipt.allocations.map((item) => `${escapeHtml(item.contractNo)} · ${escapeHtml(moneyText(item.closedAmount, item.closedCurrency))} · ${escapeHtml(moneyText(item.amountReportingContract, moneyMeta.reportingCurrency))}`).join('<br>')}</td>
    </tr>`).join('');
    let receivableCard = '';
    try {
      const summary = await fetchJson(`/api/projects/${id}/customer-receivables`);
      const customer = summary.customerLinked
        ? `${escapeHtml(summary.customer.code)} — ${escapeHtml(summary.customer.name)}`
        : escapeHtml(t('projects.receivable.unlinked'));
      const history = summary.customer && summary.customer.historicalName && summary.customer.historicalName !== summary.customer.name
        ? ` (${escapeHtml(summary.customer.historicalName)})`
        : (!summary.customerLinked && summary.historicalCustomerName ? ` (${escapeHtml(summary.historicalCustomerName)})` : '');
      const totals = (summary.byCurrency || []).map((row) => `<tr>
        <td>${escapeHtml(row.currencyCode)}</td>
        <td>${escapeHtml(moneyText(row.receivable, row.currencyCode))}</td>
        <td>${escapeHtml(moneyText(row.collected, row.currencyCode))}</td>
        <td>${escapeHtml(moneyText(row.open, row.currencyCode))}</td>
      </tr>`).join('');
      receivableCard = `
        <div class="fos-card fos-form-section">
          <h2 class="fos-settings-title">${escapeHtml(t('projects.receivable.title'))}</h2>
          <p>${escapeHtml(t('projects.field.customer'))}: ${customer}${history}</p>
          <p class="fos-field-hint">${escapeHtml(t('projects.receivable.note'))}</p>
          <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
            <th>${escapeHtml(t('projects.contract.currency'))}</th>
            <th>${escapeHtml(t('projects.receivable.posted'))}</th>
            <th>${escapeHtml(t('projects.receivable.collected'))}</th>
            <th>${escapeHtml(t('projects.receivable.open'))}</th>
          </tr></thead><tbody>${totals || `<tr><td colspan="4">${escapeHtml(t('finance.empty'))}</td></tr>`}</tbody></table></div>
        </div>`;
    } catch (err) {
      receivableCard = `<div class="fos-card fos-form-section"><p class="fos-alert">${escapeHtml(err.message || '')}</p></div>`;
    }
    panel.innerHTML = `
      ${receivableCard}
      <div class="fos-card fos-form-section">
        <div class="fos-page-header fos-page-header-compact">
          <h2 class="fos-settings-title">${escapeHtml(t('projects.work.payments'))}</h2>
        </div>
        <p class="fos-field-hint">${escapeHtml(t('projects.receipt.entry_moved'))} <a href="/finance.html#cash">${escapeHtml(t('finance.tab.money'))}</a></p>
        <p class="fos-field-hint">${escapeHtml(t('projects.receipt.two_rates'))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
          <th>${escapeHtml(t('projects.receipt.date'))}</th>
          <th>${escapeHtml(t('projects.receipt.taken'))}</th>
          <th>${escapeHtml(t('projects.receipt.method'))}</th>
          <th>${escapeHtml(t('projects.kpi.collection_spot'))}</th>
          <th>${escapeHtml(t('projects.kpi.collection_contract'))}</th>
        </tr></thead><tbody>${rows || `<tr><td colspan="5">${escapeHtml(t('projects.receipt.empty'))}</td></tr>`}</tbody></table></div>
      </div>`;
    applyTranslations();
  }

  async function renderSupply(id) {
    const data = await fetchJson(`/api/projects/${id}/supply`);
    const report = (moneyMeta && moneyMeta.reportingCurrency) || 'USD';
    const purchaseRows = (data.purchases || []).map((row) => `<tr>
      <td>${escapeHtml(row.orderNo)}</td><td>${escapeHtml(row.product)}</td>
      <td>${escapeHtml(String(row.quantity))} ${escapeHtml(row.unit || '')}</td>
      <td>${escapeHtml(String(row.receivedQty))}</td>
      <td>${escapeHtml(moneyText(row.amountReporting, report))}</td>
    </tr>`).join('');
    const issueRows = (data.issues || []).map((row) => `<tr>
      <td>${escapeHtml(row.movementNo)}</td><td>${escapeHtml(row.product)}</td><td>${escapeHtml(row.warehouse)}</td>
      <td>${escapeHtml(row.stockSource === 'project' ? row.stockProjectName || '' : t('projects.supply.source_' + row.stockSource))}</td>
      <td>${escapeHtml(String(row.quantity))} ${escapeHtml(row.unit || '')}</td>
      <td>${escapeHtml(row.costCompleteReporting && !row.costStale
        ? moneyText(row.costReporting, report)
        : (row.costKnownReporting != null
          ? `${moneyText(row.costKnownReporting, report)} · ${t('projects.supply.cost_incomplete')}`
          : t('projects.supply.no_cost')))}</td>
    </tr>`).join('');
    document.getElementById('work-supply').innerHTML = `
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.kpi.purchase'))}</h3>
        <p>${escapeHtml(moneyText(data.purchaseTotalReporting, report))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
          <th>${escapeHtml(t('projects.supply.order'))}</th><th>${escapeHtml(t('projects.supply.product'))}</th>
          <th>${escapeHtml(t('projects.supply.qty'))}</th><th>${escapeHtml(t('projects.supply.received'))}</th>
          <th>${escapeHtml(t('projects.kpi.purchase'))}</th>
        </tr></thead><tbody>${purchaseRows || `<tr><td colspan="5">—</td></tr>`}</tbody></table></div>
      </div>
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.kpi.consumption'))}</h3>
        <p>${escapeHtml(moneyText(data.consumptionTotalReporting, report))}</p>
        <p class="fos-field-hint">${escapeHtml(t('projects.supply.split_hint'))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
          <th>${escapeHtml(t('projects.supply.movement'))}</th><th>${escapeHtml(t('projects.supply.product'))}</th>
          <th>${escapeHtml(t('projects.supply.warehouse'))}</th><th>${escapeHtml(t('projects.supply.stock_source'))}</th>
          <th>${escapeHtml(t('projects.supply.qty'))}</th>
          <th>${escapeHtml(t('projects.kpi.consumption'))}</th>
        </tr></thead><tbody>${issueRows || `<tr><td colspan="6">—</td></tr>`}</tbody></table></div>
        ${adjustmentSection(data, report)}
      </div>`;
  }

  function adjustmentSection(data, report) {
    const rows = data.costAdjustments || [];
    if (!rows.length) return '';
    const local = (moneyMeta && moneyMeta.localCurrency) || '';
    return `
        <h3>${escapeHtml(t('projects.supply.adjustments.title'))}</h3>
        <p class="fos-field-hint">${escapeHtml(t('projects.supply.adjustments.hint'))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
          <th>${escapeHtml(t('projects.supply.movement'))}</th><th>${escapeHtml(t('projects.supply.product'))}</th>
          <th>${escapeHtml(t('projects.supply.adjustments.recorded'))}</th>
          <th>${escapeHtml(t('projects.supply.adjustments.corrected'))}</th>
          <th>${escapeHtml(t('projects.supply.adjustments.delta'))}</th>
          <th>${escapeHtml(t('projects.supply.adjustments.delta_local'))}</th>
        </tr></thead><tbody>${rows.map((row) => `<tr>
          <td>${escapeHtml(row.movementNo)}</td><td>${escapeHtml(row.product || '')}</td>
          <td>${escapeHtml(moneyText(row.recordedCostReporting, report))}</td>
          <td>${escapeHtml(moneyText(row.correctedCostReporting, report))}</td>
          <td>${escapeHtml(moneyText(row.deltaReporting, report))}</td>
          <td>${escapeHtml(moneyText(row.deltaLocal, local))}</td>
        </tr>`).join('')}</tbody></table></div>`;
  }

  function laborRows(lines) {
    return (lines || []).map((line) => `<tr>
      <td>${escapeHtml(line.monthKey || '')}</td>
      <td>${escapeHtml(line.employeeName || String(line.employeeId || ''))}</td>
      <td>${escapeHtml(String(line.normalHoursProject ?? ''))}</td>
      <td>${escapeHtml(String(line.overtimeHoursProject ?? ''))}</td>
      <td>${escapeHtml(moneyText(Number(line.normalShare || 0) + Number(line.overtimeShare || 0), line.currency || 'USD'))}</td>
    </tr>`).join('');
  }

  async function renderLabor(id) {
    const data = await fetchJson(`/api/projects/${id}/labor`);
    document.getElementById('work-labor').innerHTML = `
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.kpi.labor_confirmed'))}</h3>
        <p>${escapeHtml(moneyText(data.confirmedReporting, data.reportingCurrency || 'USD'))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><tbody>${laborRows(data.confirmed) || `<tr><td>—</td></tr>`}</tbody></table></div>
      </div>
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.kpi.labor_estimated'))}</h3>
        <p>${escapeHtml(moneyText(data.estimatedReporting, data.reportingCurrency || 'USD'))}</p>
        <p class="fos-field-hint">${escapeHtml(t('projects.labor.rules'))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><tbody>${laborRows(data.estimated) || `<tr><td>—</td></tr>`}</tbody></table></div>
        ${(data.blocked || []).map((item) => `<p class="fos-alert">${escapeHtml(item.monthKey)}: ${escapeHtml(item.message)}</p>`).join('')}
      </div>
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.labor.by_work'))}</h3>
        <p class="fos-field-hint">${escapeHtml(t('projects.labor.work_note'))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
          <th>${escapeHtml(t('projects.labor.work_item'))}</th>
          <th>${escapeHtml(t('hr.att.col.normal'))}</th>
          <th>${escapeHtml(t('hr.att.col.overtime'))}</th>
          <th>${escapeHtml(t('projects.labor.amount'))}</th>
        </tr></thead><tbody>${workItemRows(data) || `<tr><td colspan="4">—</td></tr>`}</tbody></table></div>
      </div>`;
  }

  function workItemRows(data) {
    const code = data.reportingCurrency || 'USD';
    return (data.workItems || []).map((row) => `<tr>
      <td>${escapeHtml(row.name || t('hr.att.work_item_unset'))}</td>
      <td>${escapeHtml(String(row.normalHours ?? ''))}</td>
      <td>${escapeHtml(String(row.overtimeHours ?? ''))}</td>
      <td>${escapeHtml(row.amount == null ? '—' : moneyText(row.amount, code))}</td>
    </tr>`).join('');
  }

  async function renderExpenses(id) {
    const data = await fetchJson(`/api/projects/${id}/expenses`);
    const code = data.reportingCurrency || '';
    const directRows = (data.direct || []).map((line) => `<tr>
      <td>${escapeHtml(String(line.occurredOn || '').slice(0, 10))}</td>
      <td>${escapeHtml(line.categoryName || '')}</td>
      <td>${escapeHtml(line.expenseName || '')}</td>
      <td>${escapeHtml(line.payeeName || '—')}</td>
      <td>${escapeHtml(moneyText(line.amount, line.currencyCode))}</td>
      <td>${escapeHtml(moneyText(line.amountReporting, code))}</td>
    </tr>`).join('');
    const allocationRows = (data.allocatedMonths || []).flatMap((month) => {
      const lines = month.lines || [];
      if (!lines.length) {
        return [`<tr>
          <td>${escapeHtml(month.month)}</td>
          <td colspan="5">—</td>
          <td>${escapeHtml(moneyText(month.amountReporting, code))}</td>
        </tr>`];
      }
      return lines.map((line) => `<tr>
        <td>${escapeHtml(month.month)}</td>
        <td>${escapeHtml(String(line.occurredOn || '').slice(0, 10))}</td>
        <td>${escapeHtml(line.sourceKind === 'fx' ? t('projects.expenses.fx_commission') : (line.categoryName || ''))}</td>
        <td>${escapeHtml(line.sourceKind === 'fx' ? (line.documentNo || '') : (line.expenseName || '—'))}</td>
        <td>${escapeHtml(line.payeeName || '—')}</td>
        <td>${escapeHtml(moneyText(line.amount, line.currencyCode))}</td>
        <td>${escapeHtml(moneyText(line.projectShare, code))}</td>
      </tr>`);
    }).join('');
    document.getElementById('work-expenses').innerHTML = `
      <div class="fos-kpi-grid">
        ${kpi(t('projects.expenses.direct'), moneyText(data.totals?.directReporting, code))}
        ${kpi(t('projects.expenses.allocated'), moneyText(data.totals?.allocatedReporting, code))}
        ${kpi(t('projects.expenses.total'), moneyText(data.totals?.totalReporting, code))}
      </div>
      ${data.totals?.incompleteCount ? `<p class="fos-alert fos-alert-warning">${escapeHtml(t('projects.expenses.incomplete', { count: data.totals.incompleteCount }))}</p>` : ''}
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.expenses.direct'))}</h3>
        <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
          <th>${escapeHtml(t('projects.expenses.date'))}</th>
          <th>${escapeHtml(t('projects.expenses.type'))}</th>
          <th>${escapeHtml(t('projects.expenses.name'))}</th>
          <th>${escapeHtml(t('projects.expenses.payee'))}</th>
          <th>${escapeHtml(t('projects.expenses.original'))}</th>
          <th>${escapeHtml(t('projects.expenses.reporting'))}</th>
        </tr></thead><tbody>${directRows || `<tr><td colspan="6">—</td></tr>`}</tbody></table></div>
      </div>
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.expenses.allocated'))}</h3>
        <p class="fos-field-hint">${escapeHtml(t('projects.expenses.allocation_note'))}</p>
        <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
          <th>${escapeHtml(t('projects.expenses.month'))}</th>
          <th>${escapeHtml(t('projects.expenses.date'))}</th>
          <th>${escapeHtml(t('projects.expenses.type'))}</th>
          <th>${escapeHtml(t('projects.expenses.name'))}</th>
          <th>${escapeHtml(t('projects.expenses.payee'))}</th>
          <th>${escapeHtml(t('projects.expenses.original'))}</th>
          <th>${escapeHtml(t('projects.expenses.project_share'))}</th>
        </tr></thead><tbody>${allocationRows || `<tr><td colspan="7">—</td></tr>`}</tbody></table></div>
      </div>`;
  }

  function renderProgress() {
    document.getElementById('work-progress').innerHTML = `
      <div class="fos-card fos-form-section">
        <h3>${escapeHtml(t('projects.work.progress'))}</h3>
        <p>${escapeHtml(t('projects.progress.undefined'))}</p>
        <p class="fos-field-hint">${escapeHtml(t('projects.progress.choices'))}</p>
      </div>`;
  }

  async function uploadFile(url, file, done) {
    if (!file) return;
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
      body: file
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || 'HTTP');
    await done();
  }

  async function openWorkspace() {
    const id = projectId();
    if (!id) {
      workspace.hidden = true;
      chrome.hidden = false;
      return false;
    }
    chrome.hidden = true;
    workspace.hidden = false;
    const allowed = allowedTabs();
    const tab = activeTab(allowed);
    document.getElementById('projectWorkspaceDenied').hidden = Boolean(tab);
    if (tab && (location.hash || '').replace(/^#/, '') !== tab) {
      history.replaceState(null, '', `${location.pathname}${location.search}#${tab}`);
    }
    showTab(tab);
    const project = await fetchJson(`/api/projects/${id}`);
    currentProject = project.project;
    document.getElementById('projectWorkspaceTitle').textContent = project.project.projectName;
    document.getElementById('projectWorkspaceCode').textContent = project.project.projectCode;
    if (!tab) {
      applyTranslations();
      return true;
    }
    await ensureMoney().catch(() => { moneyMeta = { currencies: [], localCurrency: '', reportingCurrency: '', todayRate: '' }; });
    if (tab === 'overview') await renderOverview(id);
    if (tab === 'contracts') await renderContracts(id);
    if (tab === 'supply') await renderSupply(id);
    if (tab === 'labor') await renderLabor(id);
    if (tab === 'expenses') await renderExpenses(id);
    if (tab === 'progress') renderProgress();
    if (tab === 'payments') await renderPayments(id);
    applyTranslations();
    return true;
  }

  document.getElementById('projectWorkspaceTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-work-tab]');
    if (!button || !projectId()) return;
    const tab = button.dataset.workTab;
    history.pushState(null, '', `${location.pathname}${location.search}#${tab}`);
    openWorkspace().catch((err) => {
      document.getElementById(`work-${tab}`).innerHTML = `<p class="fos-alert fos-alert-error">${escapeHtml(err.message)}</p>`;
    });
  });

  window.addEventListener('popstate', () => {
    openWorkspace().catch(() => {});
  });

  return { openWorkspace };
}
