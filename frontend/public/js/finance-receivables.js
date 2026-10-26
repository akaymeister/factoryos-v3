/**
 * Müşteri alacağı ve tahsilat ekranı.
 * Sözleşme bedelini alacak gibi toplamaz. Kart hesabı seçilmez.
 */

export function mountReceivables(ctx) {
  const { api, t, esc, money, today, showAlert, hasPermission } = ctx;
  const attempts = new Map();

  function can(key) {
    return hasPermission(key);
  }

  function keyFor(scope, payload) {
    const raw = JSON.stringify(payload);
    const prev = attempts.get(scope);
    if (!prev || prev.raw !== raw) attempts.set(scope, { raw, key: crypto.randomUUID() });
    return attempts.get(scope).key;
  }

  function clearKey(scope) {
    attempts.delete(scope);
  }

  function optionList(rows, label) {
    return `<option value="">${esc(t('finance.field.choose'))}</option>${rows.map(label).join('')}`;
  }

  async function render() {
    const setup = document.getElementById('receivableSetup');
    const form = document.getElementById('formReceivable');
    const collection = document.getElementById('formCollection');
    const link = document.getElementById('formCollectionLink');
    const rows = document.getElementById('receivableRows');
    const collections = document.getElementById('collectionRows');
    if (!form || !rows) return;
    let options = { projects: [], accounts: [], currencies: [], openReceivables: [] };
    let receivables = [];
    let events = [];
    try {
      if (can('finance.receivables.view') || can('finance.receivables.manage') || can('finance.collections.create') || can('finance.collections.link')) {
        options = await api('GET', '/api/finance/customer-receivables/options');
      }
      if (can('finance.receivables.view') || can('projects.payments.view')) {
        receivables = (await api('GET', '/api/finance/customer-receivables')).receivables || [];
      }
      if (can('finance.receivables.view') || can('finance.collections.create')) {
        events = (await api('GET', '/api/finance/collections')).collections || [];
      }
      if (setup) setup.hidden = true;
    } catch (err) {
      if (setup) {
        setup.hidden = false;
        setup.textContent = err.message || t('finance.error.generic');
      }
      form.innerHTML = '';
      if (collection) collection.innerHTML = '';
      if (link) link.innerHTML = '';
      rows.innerHTML = '';
      if (collections) collections.innerHTML = '';
      return;
    }

    const day = today();
    const linkedProjects = options.projects.filter((row) => row.customerLinked && row.customerActive);
    if (can('finance.receivables.manage')) {
      form.innerHTML = `
        <div class="fos-field"><label>${esc(t('finance.field.project'))}</label><select id="arProject" required>${optionList(linkedProjects, (row) => `<option value="${row.id}">${esc(row.code)} — ${esc(row.name)} · ${esc(row.customerCode)} ${esc(row.customerName)}</option>`)}</select></div>
        <div class="fos-field"><label>${esc(t('finance.field.contract_line'))}</label><select id="arLine" required><option value="">${esc(t('finance.field.choose'))}</option></select></div>
        <div class="fos-field"><label>${esc(t('finance.field.currency'))}</label><select id="arCurrency" required>${options.currencies.map((code) => `<option value="${esc(code)}">${esc(code)}</option>`).join('')}</select></div>
        <div class="fos-field"><label>${esc(t('finance.col.amount'))}</label><input id="arAmount" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.document_date'))}</label><input id="arDocDate" type="date" value="${day}" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.posting'))}</label><input id="arPosting" type="date" value="${day}" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.due_optional'))}</label><input id="arDue" type="date"></div>
        <div class="fos-field finance-span"><label>${esc(t('finance.field.reason'))}</label><input id="arDesc"></div>
        <p class="fos-form-actions"><button class="fos-btn fos-btn-primary" type="submit">${esc(t('finance.action.draft_receivable'))}</button></p>`;
      const lineSelect = document.getElementById('arLine');
      const currencySelect = document.getElementById('arCurrency');
      const fillLines = () => {
        const projectId = document.getElementById('arProject').value;
        const rows = (options.contractLines || []).filter((line) => String(line.projectId) === String(projectId));
        lineSelect.innerHTML = optionList(rows, (line) => `<option value="${line.id}">${esc(line.contractNo)} · ${esc(line.name)} · ${esc(money(line.amount, line.currencyCode))}</option>`);
        if (rows[0]) {
          lineSelect.value = String(rows[0].id);
          if (currencySelect) currencySelect.value = rows[0].currencyCode;
        }
      };
      document.getElementById('arProject').addEventListener('change', fillLines);
      lineSelect.addEventListener('change', () => {
        const row = (options.contractLines || []).find((line) => String(line.id) === lineSelect.value);
        if (row && currencySelect) currencySelect.value = row.currencyCode;
      });
      fillLines();
      form.onsubmit = async (event) => {
        event.preventDefault();
        const body = {
          projectId: Number(document.getElementById('arProject').value),
          sourceContractLineId: Number(document.getElementById('arLine').value),
          currencyCode: document.getElementById('arCurrency').value,
          amount: document.getElementById('arAmount').value,
          documentDate: document.getElementById('arDocDate').value,
          postingDate: document.getElementById('arPosting').value,
          dueDate: document.getElementById('arDue').value,
          description: document.getElementById('arDesc').value
        };
        try {
          await api('POST', '/api/finance/customer-receivables', body);
          showAlert('ok', t('finance.saved'));
          await render();
        } catch (err) {
          showAlert('error', err.message);
        }
      };
    } else {
      form.innerHTML = '';
    }

    const open = options.openReceivables || [];
    if (can('finance.collections.create')) {
      collection.innerHTML = `
        <p class="fos-field-hint finance-span">${esc(t('finance.note.cash_in_not_collection'))}</p>
        <div class="fos-field"><label>${esc(t('finance.col.document'))}</label><select id="colReceivable" required>${optionList(open, (row) => `<option value="${row.id}">${esc(row.documentNo)} · ${esc(row.projectCode)} · ${esc(row.partyCode)} · ${esc(money(row.open, row.currencyCode))}</option>`)}</select></div>
        <div class="fos-field"><label>${esc(t('finance.col.amount'))}</label><input id="colAmount" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.account'))}</label><select id="colAccount" required>${optionList(options.accounts, (row) => `<option value="${row.id}">${esc(row.code)} — ${esc(row.name)} · ${esc(row.currencyCode)}</option>`)}</select></div>
        <div class="fos-field"><label>${esc(t('finance.field.document_date'))}</label><input id="colDoc" type="date" value="${day}" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.occurred'))}</label><input id="colOccurred" type="date" value="${day}" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.posting'))}</label><input id="colPosting" type="date" value="${day}" required></div>
        <div class="fos-field finance-span"><label>${esc(t('finance.field.reason'))}</label><input id="colReason" required></div>
        <p class="fos-form-actions"><button class="fos-btn fos-btn-primary" type="submit">${esc(t('finance.action.collect'))}</button></p>`;
      collection.onsubmit = async (event) => {
        event.preventDefault();
        const body = {
          accountId: Number(document.getElementById('colAccount').value),
          amount: document.getElementById('colAmount').value,
          documentDate: document.getElementById('colDoc').value,
          occurredOn: document.getElementById('colOccurred').value,
          postingDate: document.getElementById('colPosting').value,
          reason: document.getElementById('colReason').value,
          allocations: [{
            receivableId: Number(document.getElementById('colReceivable').value),
            amount: document.getElementById('colAmount').value
          }]
        };
        try {
          const result = await api('POST', '/api/finance/collections', body, keyFor('collect', body));
          clearKey('collect');
          showAlert('ok', result.replay ? t('finance.replay') : (result.document?.documentNo || t('finance.saved')));
          await render();
        } catch (err) {
          showAlert('error', err.message);
        }
      };
    } else if (collection) {
      collection.innerHTML = '';
    }

    if (can('finance.collections.link') && link) {
      const cashIns = options.linkableCashIns || [];
      link.innerHTML = `
        <div class="fos-field"><label>${esc(t('finance.field.source'))}</label><select id="linkDoc" required>${optionList(cashIns, (row) => `<option value="${row.id}">${esc(row.documentNo)} · ${esc(row.accountCode)} · ${esc(money(row.remaining, row.currencyCode))}</option>`)}</select></div>
        <div class="fos-field"><label>${esc(t('finance.col.document'))}</label><select id="linkReceivable" required>${optionList(open, (row) => `<option value="${row.id}">${esc(row.documentNo)} · ${esc(row.projectCode)} · ${esc(money(row.open, row.currencyCode))}</option>`)}</select></div>
        <div class="fos-field"><label>${esc(t('finance.col.amount'))}</label><input id="linkAmount" required></div>
        <div class="fos-field finance-span"><label>${esc(t('finance.field.reason'))}</label><input id="linkReason" required></div>
        <p class="fos-form-actions"><button class="fos-btn fos-btn-secondary" type="submit">${esc(t('finance.action.link_cash_in'))}</button></p>`;
      link.onsubmit = async (event) => {
        event.preventDefault();
        const body = {
          documentId: Number(document.getElementById('linkDoc').value),
          reason: document.getElementById('linkReason').value,
          allocations: [{
            receivableId: Number(document.getElementById('linkReceivable').value),
            amount: document.getElementById('linkAmount').value
          }]
        };
        try {
          await api('POST', '/api/finance/collection-links', body, keyFor('link', body));
          clearKey('link');
          showAlert('ok', t('finance.saved'));
          await render();
        } catch (err) {
          showAlert('error', err.message);
        }
      };
    } else if (link) {
      link.innerHTML = '';
    }

    rows.innerHTML = receivables.map((row) => `
      <tr>
        <td>${esc(row.documentNo)}</td>
        <td>${esc(row.projectCode)} — ${esc(row.projectName)}</td>
        <td>${esc(row.partyCode)} — ${esc(row.partyName)}</td>
        <td>${esc(money(row.amount, row.currencyCode))}</td>
        <td>${esc(money(row.collected, row.currencyCode))}</td>
        <td>${esc(money(row.open, row.currencyCode))}</td>
        <td>${esc(t(`finance.receivable.status.${row.status}`) || row.status)}</td>
        <td>${row.status === 'draft' && can('finance.receivables.manage') ? `<button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" data-ar-post="${row.id}">${esc(t('finance.action.post_receivable'))}</button>` : ''}</td>
      </tr>`).join('') || `<tr><td colspan="8">${esc(t('finance.empty'))}</td></tr>`;
    rows.querySelectorAll('[data-ar-post]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api('POST', `/api/finance/customer-receivables/${button.dataset.arPost}/post`, {});
          showAlert('ok', t('finance.saved'));
          await render();
        } catch (err) {
          showAlert('error', err.message);
        }
      });
    });

    if (collections) {
      collections.innerHTML = events.filter((row) => row.eventType !== 'allocation_reversal').map((row) => `
        <tr>
          <td>${esc(row.eventNo)}${row.documentNo ? ` / ${esc(row.documentNo)}` : ''}</td>
          <td>${esc(row.partyCode)} — ${esc(row.partyName)}</td>
          <td>${esc(row.accountCode ? `${row.accountCode} — ${row.accountName}` : '—')}</td>
          <td>${esc(money(row.amount, row.currencyCode))}</td>
          <td>${row.allocations.filter((line) => !line.reversed).map((line) => `${esc(line.projectCode)} · ${esc(line.receivableNo)} · ${esc(money(line.amount, row.currencyCode))}`).join('<br>')}</td>
        </tr>`).join('') || `<tr><td colspan="5">${esc(t('finance.empty'))}</td></tr>`;
    }
  }

  return render;
}
