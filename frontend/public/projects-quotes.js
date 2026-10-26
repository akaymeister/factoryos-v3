import { formatMoney } from '/packages/ui/js/money.js';
import { applyTranslations } from '/packages/ui/js/i18n.js';

function money(value, code) {
  try { return formatMoney(value, code); } catch { return '—'; }
}

function dateText(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : '—';
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

export function mountProjectQuotes({ t, escapeHtml, fetchJson, entityModal, hasPermission }) {
  const root = document.getElementById('projectQuotesRoot');
  let companies = [];
  let moneyMeta = null;

  const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const patch = (body) => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  async function ensureMeta() {
    if (!companies.length) {
      const data = await fetchJson('/api/companies?role=customer&active=true');
      companies = data.companies || [];
    }
    if (!moneyMeta) moneyMeta = await fetchJson('/api/projects/meta/money');
  }

  function companyOptions() {
    return companies.map((row) => `<option value="${row.id}">${escapeHtml([row.partyCode, row.name].filter(Boolean).join(' — '))}</option>`).join('');
  }

  function currencyOptions(selected) {
    return (moneyMeta?.currencies || []).map((code) =>
      `<option value="${escapeHtml(code)}"${code === selected ? ' selected' : ''}>${escapeHtml(code)}</option>`
    ).join('');
  }

  function revisionFields(revision = null) {
    const selectedCurrency = revision?.currency || moneyMeta?.reportingCurrency || moneyMeta?.localCurrency || '';
    return `<div class="fos-company-form">
      <div class="fos-field"><label>${escapeHtml(t('projects.quotes.amount'))}</label><input id="quoteAmount" inputmode="decimal" value="${escapeHtml(revision?.amount || '')}" required></div>
      <div class="fos-field"><label>${escapeHtml(t('projects.quotes.currency'))}</label><select id="quoteCurrency">${currencyOptions(selectedCurrency)}</select></div>
      <div class="fos-field"><label>${escapeHtml(t('projects.quotes.prepared_on'))}</label><input id="quotePreparedOn" type="date" value="${escapeHtml(revision?.preparedOn || today())}" required></div>
      <div class="fos-field"><label>${escapeHtml(t('projects.quotes.rate'))}</label><input id="quoteRate" inputmode="decimal" value="${escapeHtml(revision?.fxLocalPerReporting ?? moneyMeta?.todayRate ?? '')}"></div>
      <div class="fos-field fos-company-span"><label>${escapeHtml(t('projects.quotes.description'))}</label><textarea id="quoteDescription">${escapeHtml(revision?.description || '')}</textarea></div>
    </div>`;
  }

  async function openNewQuote() {
    await ensureMeta();
    entityModal.open({
      title: t('projects.quotes.new'),
      modalClass: 'fos-modal-company',
      bodyHtml: `<div class="fos-company-form">
        <div class="fos-field fos-company-span"><label>${escapeHtml(t('projects.quotes.title_field'))}</label><input id="quoteTitle" required></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.quotes.company_mode'))}</label>
          <select id="quoteCompanyMode"><option value="existing">${escapeHtml(t('projects.quotes.existing_company'))}</option><option value="prospect">${escapeHtml(t('projects.quotes.prospect_company'))}</option></select>
        </div>
        <div class="fos-field" id="quoteExistingWrap"><label>${escapeHtml(t('projects.quotes.company'))}</label><select id="quoteParty"><option value="">—</option>${companyOptions()}</select></div>
        <div class="fos-field" id="quoteProspectWrap" hidden><label>${escapeHtml(t('projects.quotes.prospect_name'))}</label><input id="quoteProspectName"></div>
        <div class="fos-field" id="quoteProspectCountryWrap" hidden><label>${escapeHtml(t('projects.quotes.country'))}</label><input id="quoteProspectCountry" maxlength="2"></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.quotes.valid_until'))}</label><input id="quoteValidUntil" type="date"></div>
        <div class="fos-field fos-company-span"><label>${escapeHtml(t('projects.quotes.notes'))}</label><textarea id="quoteNotes"></textarea></div>
      </div>${revisionFields()}`,
      onSave: async () => {
        const prospect = document.getElementById('quoteCompanyMode').value === 'prospect';
        const result = await fetchJson('/api/projects/quotes', json({
          title: document.getElementById('quoteTitle').value,
          customerPartyId: prospect ? null : document.getElementById('quoteParty').value,
          prospectName: prospect ? document.getElementById('quoteProspectName').value : null,
          prospectCountryCode: prospect ? document.getElementById('quoteProspectCountry').value : null,
          validUntil: document.getElementById('quoteValidUntil').value || null,
          notes: document.getElementById('quoteNotes').value,
          amount: document.getElementById('quoteAmount').value,
          currency: document.getElementById('quoteCurrency').value,
          preparedOn: document.getElementById('quotePreparedOn').value,
          fxLocalPerReporting: document.getElementById('quoteRate').value,
          description: document.getElementById('quoteDescription').value
        }));
        history.pushState(null, '', `/projects.html?quote=${result.quote.id}#quotes`);
        await load();
      }
    });
    const sync = () => {
      const prospect = document.getElementById('quoteCompanyMode').value === 'prospect';
      document.getElementById('quoteExistingWrap').hidden = prospect;
      document.getElementById('quoteProspectWrap').hidden = !prospect;
      document.getElementById('quoteProspectCountryWrap').hidden = !prospect;
    };
    document.getElementById('quoteCompanyMode').addEventListener('change', sync);
    sync();
  }

  async function openRevision(quoteId) {
    await ensureMeta();
    entityModal.open({
      title: t('projects.quotes.new_revision'),
      bodyHtml: revisionFields(),
      onSave: async () => {
        await fetchJson(`/api/projects/quotes/${quoteId}/revisions`, json({
          amount: document.getElementById('quoteAmount').value,
          currency: document.getElementById('quoteCurrency').value,
          preparedOn: document.getElementById('quotePreparedOn').value,
          fxLocalPerReporting: document.getElementById('quoteRate').value,
          description: document.getElementById('quoteDescription').value
        }));
        await load();
      }
    });
  }

  async function upload(revisionId, file) {
    if (!file) return;
    const response = await fetch(`/api/projects/documents/quote-revisions/${revisionId}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
      body: file
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
    await load();
  }

  async function openConvert(detail) {
    await ensureMeta();
    const revision = detail.revisions.find((row) => row.id === detail.quote.acceptedRevisionId);
    entityModal.open({
      title: t('projects.quotes.convert'),
      modalClass: 'fos-modal-company',
      bodyHtml: `<div class="fos-company-form">
        <div class="fos-field"><label>${escapeHtml(t('projects.field.short_code'))}</label><input id="convertShortCode" required></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.field.name'))}</label><input id="convertProjectName" value="${escapeHtml(detail.quote.title)}" required></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.field.start_date'))}</label><input id="convertStartDate" type="date" value="${today()}"></div>
        <label class="fos-checkbox fos-company-span"><input id="convertContract" type="checkbox"> ${escapeHtml(t('projects.quotes.create_contract'))}</label>
        <div class="fos-field"><label>${escapeHtml(t('projects.quotes.contract_no'))}</label><input id="convertContractNo"></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.quotes.signed_on'))}</label><input id="convertSignedOn" type="date" value="${today()}"></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.quotes.contract_amount'))}</label><input id="convertContractAmount" value="${escapeHtml(revision?.amount || '')}"></div>
        <div class="fos-field"><label>${escapeHtml(t('projects.quotes.currency'))}</label><select id="convertContractCurrency">${currencyOptions(revision?.currency)}</select></div>
      </div>`,
      onSave: async () => {
        const result = await fetchJson(`/api/projects/quotes/${detail.quote.id}/convert`, json({
          projectShortCode: document.getElementById('convertShortCode').value,
          projectName: document.getElementById('convertProjectName').value,
          startDate: document.getElementById('convertStartDate').value || null,
          createContract: document.getElementById('convertContract').checked,
          contractNo: document.getElementById('convertContractNo').value,
          signedOn: document.getElementById('convertSignedOn').value,
          contractAmount: document.getElementById('convertContractAmount').value,
          contractCurrency: document.getElementById('convertContractCurrency').value,
          fxLocalPerReporting: revision?.fxLocalPerReporting
        }));
        history.pushState(null, '', `/projects.html?project=${result.quote.convertedProjectId}#overview`);
        location.reload();
      }
    });
  }

  async function renderList() {
    const status = document.getElementById('quoteStatus')?.value || 'all';
    const search = document.getElementById('quoteSearch')?.value || '';
    const data = await fetchJson(`/api/projects/quotes?status=${encodeURIComponent(status)}&search=${encodeURIComponent(search)}`);
    root.innerHTML = `<div class="fos-card fos-form-section">
      <div class="fos-page-header fos-page-header-compact">
        <h2 class="fos-settings-title">${escapeHtml(t('projects.quotes.title'))}</h2>
        ${hasPermission('projects.quotes.manage') ? `<button type="button" class="fos-btn fos-btn-primary" id="btnNewQuote">${escapeHtml(t('projects.quotes.new'))}</button>` : ''}
      </div>
      <div class="fos-users-filter-bar">
        <div class="fos-field"><label>${escapeHtml(t('projects.field.status'))}</label><select id="quoteStatus">
          ${['all','draft','sent','accepted','rejected','expired','converted'].map((key) => `<option value="${key}"${key === status ? ' selected' : ''}>${escapeHtml(t('projects.quotes.status.' + key))}</option>`).join('')}
        </select></div>
        <div class="fos-field"><label>${escapeHtml(t('admin.users.search'))}</label><input id="quoteSearch" value="${escapeHtml(search)}"></div>
      </div>
      <div class="fos-table-wrap"><table class="fos-table"><thead><tr>
        <th>${escapeHtml(t('projects.quotes.no'))}</th><th>${escapeHtml(t('projects.quotes.title_field'))}</th>
        <th>${escapeHtml(t('projects.quotes.company'))}</th><th>${escapeHtml(t('projects.quotes.revision'))}</th>
        <th>${escapeHtml(t('projects.quotes.amount'))}</th><th>${escapeHtml(t('projects.field.status'))}</th>
      </tr></thead><tbody>${(data.quotes || []).map((row) => `<tr>
        <td><a href="/projects.html?quote=${row.id}#quotes">${escapeHtml(row.quoteNo)}</a></td>
        <td>${escapeHtml(row.title)}</td><td>${escapeHtml(row.customerName)}${row.prospect ? ` <span class="fos-badge fos-badge-neutral">${escapeHtml(t('projects.quotes.prospect'))}</span>` : ''}</td>
        <td>${escapeHtml(String(row.latestRevisionNo || '—'))}</td><td>${escapeHtml(money(row.latestAmount, row.latestCurrency))}</td>
        <td>${escapeHtml(t('projects.quotes.status.' + row.status))}</td>
      </tr>`).join('') || `<tr><td colspan="6">—</td></tr>`}</tbody></table></div>
    </div>`;
    document.getElementById('btnNewQuote')?.addEventListener('click', () => openNewQuote());
    document.getElementById('quoteStatus')?.addEventListener('change', () => renderList());
    document.getElementById('quoteSearch')?.addEventListener('input', (event) => {
      clearTimeout(event.target._timer);
      event.target._timer = setTimeout(() => renderList(), 300);
    });
  }

  async function renderDetail(id) {
    const detail = await fetchJson(`/api/projects/quotes/${id}`);
    const quote = detail.quote;
    const canManage = hasPermission('projects.quotes.manage') && quote.status !== 'converted';
    const canConvert = hasPermission('projects.quotes.convert') && quote.status === 'accepted';
    root.innerHTML = `<div class="fos-page-header">
      <div><h2>${escapeHtml(quote.quoteNo)} · ${escapeHtml(quote.title)}</h2><p>${escapeHtml(quote.customerName)}${quote.prospect ? ` · ${escapeHtml(t('projects.quotes.prospect'))}` : ''}</p></div>
      <a class="fos-btn fos-btn-secondary" href="/projects.html#quotes">${escapeHtml(t('projects.workspace.back'))}</a>
    </div>
    <div class="fos-card fos-form-section">
      <div class="fos-page-header fos-page-header-compact">
        <div><strong>${escapeHtml(t('projects.field.status'))}: ${escapeHtml(t('projects.quotes.status.' + quote.status))}</strong></div>
        <div class="fos-page-header-actions">
          ${canManage ? `<button class="fos-btn fos-btn-secondary fos-btn-sm" id="btnQuoteRevision">${escapeHtml(t('projects.quotes.new_revision'))}</button>
            <button class="fos-btn fos-btn-secondary fos-btn-sm" data-quote-status="sent">${escapeHtml(t('projects.quotes.mark_sent'))}</button>
            <button class="fos-btn fos-btn-secondary fos-btn-sm" data-quote-status="rejected">${escapeHtml(t('projects.quotes.mark_rejected'))}</button>` : ''}
          ${canConvert ? `<button class="fos-btn fos-btn-primary fos-btn-sm" id="btnQuoteConvert">${escapeHtml(t('projects.quotes.convert'))}</button>` : ''}
        </div>
      </div>
      ${(detail.revisions || []).map((revision) => `<div class="fos-card fos-form-section">
        <div class="fos-page-header fos-page-header-compact">
          <h3>${escapeHtml(t('projects.quotes.revision'))} ${revision.revisionNo} · ${escapeHtml(money(revision.amount, revision.currency))}
            ${quote.acceptedRevisionId === revision.id ? `<span class="fos-badge fos-badge-success">${escapeHtml(t('projects.quotes.status.accepted'))}</span>` : ''}</h3>
          <div class="fos-page-header-actions">
            ${canManage ? `<button class="fos-btn fos-btn-secondary fos-btn-sm" data-accept-revision="${revision.id}">${escapeHtml(t('projects.quotes.accept'))}</button>
              <label class="fos-btn fos-btn-secondary fos-btn-sm">${escapeHtml(t('projects.quotes.upload'))}<input type="file" hidden data-quote-upload="${revision.id}" accept="application/pdf,image/*"></label>` : ''}
          </div>
        </div>
        <p>${escapeHtml(dateText(revision.preparedOn))}${revision.description ? ` · ${escapeHtml(revision.description)}` : ''}</p>
        <div>${revision.files.map((file) => `<a class="fos-btn fos-btn-ghost fos-btn-sm" target="_blank" href="/api/projects/documents/quote-files/${file.id}">${escapeHtml(file.fileName)}</a>`).join('')}</div>
      </div>`).join('')}
    </div>`;
    document.getElementById('btnQuoteRevision')?.addEventListener('click', () => openRevision(quote.id));
    document.getElementById('btnQuoteConvert')?.addEventListener('click', () => openConvert(detail));
    root.querySelectorAll('[data-quote-status]').forEach((button) => button.addEventListener('click', async () => {
      await fetchJson(`/api/projects/quotes/${quote.id}/status`, patch({ status: button.dataset.quoteStatus }));
      await load();
    }));
    root.querySelectorAll('[data-accept-revision]').forEach((button) => button.addEventListener('click', async () => {
      await fetchJson(`/api/projects/quotes/${quote.id}/status`, patch({ status: 'accepted', revisionId: Number(button.dataset.acceptRevision) }));
      await load();
    }));
    root.querySelectorAll('[data-quote-upload]').forEach((input) => input.addEventListener('change', () => upload(input.dataset.quoteUpload, input.files[0]).catch((err) => {
      root.insertAdjacentHTML('afterbegin', `<p class="fos-alert fos-alert-error">${escapeHtml(err.message)}</p>`);
    })));
  }

  async function load() {
    if (!root || !hasPermission('projects.quotes.view')) return;
    const id = new URLSearchParams(location.search).get('quote');
    if (id) await renderDetail(id);
    else await renderList();
    applyTranslations();
  }

  return { load };
}
