/**
 * Tedarikçi borç ekranları. Nakit bakiyesiyle cari borcu aynı toplamda göstermez.
 */

export function mountPayables(ctx) {
  const { api, t, esc, money, today, showAlert, hasPermission, applyPermissionGate, applyTranslations } = ctx;
  let parties = [];
  let bills = [];
  let requests = { queue: { purchasing: [], payroll: [], accounting: [] } };

  document.getElementById('btnNewPayRequest')?.addEventListener('click', () => {
    showAlert('', t('finance.pay_request.later'));
  });

  function can(key) {
    return hasPermission(key);
  }

  function supplierOptions(selected) {
    const rows = parties.filter((row) => row.isSupplier);
    return `<option value="">${esc(t('finance.field.choose'))}</option>${rows.map((row) =>
      `<option value="${row.id}"${Number(selected) === row.id ? ' selected' : ''}>${esc(row.code)} — ${esc(row.name)}</option>`
    ).join('')}`;
  }

  function billOptions(selected) {
    const rows = bills.filter((row) => row.status === 'posted' && row.billRole === 'debt');
    return `<option value="">${esc(t('finance.field.choose'))}</option>${rows.map((row) =>
      `<option value="${row.id}"${Number(selected) === row.id ? ' selected' : ''}>${esc(row.documentNo)} — ${esc(money(row.open, row.currencyCode))}</option>`
    ).join('')}`;
  }

  async function renderParties() {
    const form = document.getElementById('formParty');
    if (!form) return;
    if (can('finance.parties.manage')) {
      const taxTypes = ['tax_number', 'national_id', 'passport', 'other'].map((type) =>
        `<option value="${type}">${esc(type)}</option>`
      ).join('');
      form.innerHTML = `
        <div class="fos-field finance-span"><label>${esc(t('finance.col.name'))}</label><input id="partyName" required></div>
        <div class="finance-party-roles finance-span">
          <label class="fos-checkbox"><input id="partyCustomer" type="checkbox"> ${esc(t('finance.field.customer'))}</label>
          <label class="fos-checkbox"><input id="partySupplier" type="checkbox" checked> ${esc(t('finance.field.supplier'))}</label>
        </div>
        <div class="fos-field"><label>${esc(t('finance.field.country'))}</label><input id="partyCountry" maxlength="2"></div>
        <div class="fos-field"><label>${esc(t('finance.field.tax_type'))}</label><select id="partyTaxType"><option value=""></option>${taxTypes}</select></div>
        <div class="fos-field"><label>${esc(t('finance.field.tax_id'))}</label><input id="partyTaxId"></div>
        <div class="fos-field"><label>${esc(t('finance.field.term'))}</label><input id="partyTerm" type="number" min="0"></div>
        <p class="fos-form-actions"><button class="fos-btn fos-btn-primary" type="submit">${esc(t('common.save'))}</button></p>`;
      form.onsubmit = async (event) => {
        event.preventDefault();
        try {
          await api('POST', '/api/finance/parties', {
            name: document.getElementById('partyName').value,
            isCustomer: document.getElementById('partyCustomer').checked,
            isSupplier: document.getElementById('partySupplier').checked,
            countryCode: document.getElementById('partyCountry').value,
            taxIdType: document.getElementById('partyTaxType').value,
            taxId: document.getElementById('partyTaxId').value,
            defaultTermDays: document.getElementById('partyTerm').value
          });
          showAlert('ok', t('finance.saved'));
          await refresh();
        } catch (err) {
          showAlert('error', err.message);
        }
      };
    } else {
      form.innerHTML = '';
    }
    const link = document.getElementById('formPartyLink');
    if (can('finance.parties.manage') || can('companies.match')) {
      let unlinked = [];
      try {
        const preview = await api('GET', '/api/companies/match-preview');
        unlinked = preview.unlinkedSuppliers || [];
      } catch (err) {
        unlinked = [];
      }
      const supplierSelect = unlinked.length
        ? unlinked.map((row) =>
          `<option value="${row.purchaseSupplierId}">${esc(row.legacySupplierCode)} — ${esc(row.supplierName)}</option>`
        ).join('')
        : `<option value="">${esc(t('finance.empty'))}</option>`;
      link.innerHTML = `
        <div class="fos-field"><label>${esc(t('finance.col.party'))}</label><select id="linkParty">${supplierOptions()}</select></div>
        <div class="fos-field"><label>${esc(t('finance.field.purchase_supplier'))}</label><select id="linkSupplier" required>${supplierSelect}</select></div>
        <div class="fos-field"><label>${esc(t('finance.col.reason'))}</label><input id="linkReason" required></div>
        <p class="fos-form-actions"><button class="fos-btn fos-btn-secondary" type="submit">${esc(t('finance.action.link'))}</button></p>`;
      link.onsubmit = async (event) => {
        event.preventDefault();
        try {
          await api('POST', '/api/finance/party-supplier-links', {
            partyId: Number(document.getElementById('linkParty').value),
            purchaseSupplierId: Number(document.getElementById('linkSupplier').value),
            reason: document.getElementById('linkReason').value
          });
          showAlert('ok', t('finance.saved'));
          await refresh();
        } catch (err) {
          showAlert('error', err.message);
        }
      };
    }
    document.getElementById('partyRows').innerHTML = parties.map((row) => `
      <tr>
        <td>${esc(row.code)}</td>
        <td>${esc(row.name)}</td>
        <td>${row.isCustomer ? esc(t('finance.field.customer')) : ''} ${row.isSupplier ? esc(t('finance.field.supplier')) : ''}</td>
        <td>${esc(row.isActive ? t('finance.status.active') : t('finance.status.inactive'))}</td>
      </tr>`).join('') || `<tr><td colspan="4">${esc(t('finance.empty'))}</td></tr>`;
  }

  function renderBills() {
    const openDebts = bills.filter((row) => row.status === 'posted' && row.billRole === 'debt' && Number(row.open) > 0);
    document.getElementById('billRows').innerHTML = openDebts.map((row) => `
      <tr>
        <td>${esc(row.partyName)}</td>
        <td>${esc(row.description || row.externalDocNo || row.documentNo)}</td>
        <td>${esc(money(row.amount, row.currencyCode))}</td>
        <td>${esc(money(row.paid, row.currencyCode))}</td>
        <td>${esc(money(row.open, row.currencyCode))}</td>
      </tr>`).join('') || `<tr><td colspan="5">${esc(t('finance.empty'))}</td></tr>`;
  }

  function queueAmount(amount, currencyCode) {
    if (amount == null || amount === '' || !currencyCode) return esc(t('companies.amount.none'));
    return esc(money(amount, currencyCode));
  }

  function queueRows() {
    const incoming = requests.queue || { purchasing: [], payroll: [], accounting: [] };
    const purchasing = (incoming.purchasing || []).map((row) => ({
      source: t('finance.pay_source.purchasing'),
      document: `<a href="/purchasing.html#orders">${esc(row.documentNo)}</a>`,
      subject: esc(row.subject || '—'),
      amount: queueAmount(row.amount, row.currencyCode),
      status: esc(t('purchasing.status.order.finance_notified')),
      actions: ''
    }));
    const payroll = (incoming.payroll || []).map((row) => ({
      source: t('finance.pay_source.hr'),
      document: `<a href="/hr.html#payroll">${esc(row.documentNo)}</a>`,
      subject: esc(t('finance.pay_queue.employees').replace('{count}', String(row.subject || 0))),
      amount: queueAmount(row.amount, row.currencyCode),
      status: esc(t('hr.payroll.status.awaiting_payment')),
      actions: ''
    }));
    const accounting = (incoming.accounting || []).map((row) => ({
      source: t('finance.pay_source.accounting'),
      document: esc(row.requestNo),
      subject: esc(row.partyName || '—'),
      amount: queueAmount(row.requestedAmount, row.currencyCode),
      status: esc(t(`finance.request_status.${row.status}`)),
      actions: row.status === 'pending_approval' && can('finance.payment.approve')
        ? `<button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" data-approve="${row.id}" data-approval-request-id="${row.approvalRequestId || ''}" data-step="${row.approvalStep || ''}" data-content-hash="${row.contentHash || ''}">${esc(row.approvalFinal ? t('finance.action.approve_final') : t('finance.action.forward'))}</button>
           <button type="button" class="fos-btn fos-btn-secondary fos-btn-sm" data-reject="${row.id}" data-approval-request-id="${row.approvalRequestId || ''}" data-step="${row.approvalStep || ''}" data-content-hash="${row.contentHash || ''}">${esc(t('finance.action.reject'))}</button>`
        : ''
    }));
    return [...purchasing, ...payroll, ...accounting];
  }

  function renderRequests() {
    const form = document.getElementById('formPayRequest');
    if (form) form.innerHTML = '';
    const pay = document.getElementById('formSupplierPayment');
    if (can('finance.payments.record')) {
      const day = today();
      pay.innerHTML = `
        <p>${esc(t('finance.note.payment_record'))}</p>
        <div class="fos-field"><label>${esc(t('finance.col.document'))}</label><input id="payRequest" type="number" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.account'))}</label><input id="payAccount" type="number" required></div>
        <div class="fos-field"><label>${esc(t('finance.col.amount'))}</label><input id="payAmount" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.bill_1'))}</label><input id="payBill1" type="number" required></div>
        <div class="fos-field"><label>${esc(t('finance.col.amount'))}</label><input id="payAmt1" required></div>
        <div class="fos-field"><label>${esc(t('finance.field.bill_2'))}</label><input id="payBill2" type="number"></div>
        <div class="fos-field"><label>${esc(t('finance.col.amount'))}</label><input id="payAmt2"></div>
        <div class="fos-field"><label>${esc(t('finance.field.posting'))}</label><input id="payPosting" type="date" value="${day}" required></div>
        <div class="fos-field"><label>${esc(t('finance.col.reason'))}</label><input id="payReason" required></div>
        <p class="fos-form-actions"><button class="fos-btn fos-btn-primary" type="submit">${esc(t('finance.action.pay'))}</button></p>`;
      pay.onsubmit = async (event) => {
        event.preventDefault();
        const allocations = [{ billId: Number(document.getElementById('payBill1').value), amount: document.getElementById('payAmt1').value }];
        if (document.getElementById('payAmt2').value) {
          allocations.push({ billId: Number(document.getElementById('payBill2').value), amount: document.getElementById('payAmt2').value });
        }
        const dayValue = document.getElementById('payPosting').value;
        const payload = {
          requestId: Number(document.getElementById('payRequest').value),
          accountId: Number(document.getElementById('payAccount').value),
          amount: document.getElementById('payAmount').value,
          allocations,
          documentDate: dayValue,
          occurredOn: dayValue,
          postingDate: dayValue,
          reason: document.getElementById('payReason').value
        };
        try {
          const result = await api('POST', '/api/finance/supplier-payments', payload, crypto.randomUUID());
          showAlert('ok', result.document?.documentNo || result.event?.eventNo || t('finance.saved'));
          await refresh();
        } catch (err) {
          showAlert('error', err.message);
        }
      };
    }
    const historical = document.getElementById('formHistoricalLink');
    if (can('finance.payments.link')) {
      historical.innerHTML = `
        <p>${esc(t('finance.note.historical'))}</p>
        <div class="fos-field"><label>${esc(t('finance.field.source_document'))}</label><input id="histDoc" type="number" required></div>
        <div class="fos-field"><label>${esc(t('finance.col.party'))}</label><select id="histParty">${supplierOptions()}</select></div>
        <div class="fos-field"><label>${esc(t('finance.field.bill_1'))}</label><select id="histBill">${billOptions()}</select></div>
        <div class="fos-field"><label>${esc(t('finance.col.amount'))}</label><input id="histAmount" required></div>
        <div class="fos-field"><label>${esc(t('finance.col.reason'))}</label><input id="histReason" required></div>
        <p class="fos-form-actions"><button class="fos-btn fos-btn-secondary" type="submit">${esc(t('finance.action.link_payment'))}</button></p>`;
      historical.onsubmit = async (event) => {
        event.preventDefault();
        try {
          await api('POST', '/api/finance/historical-payment-links', {
            documentId: Number(document.getElementById('histDoc').value),
            partyId: Number(document.getElementById('histParty').value),
            reason: document.getElementById('histReason').value,
            allocations: [{
              billId: Number(document.getElementById('histBill').value),
              amount: document.getElementById('histAmount').value
            }]
          }, crypto.randomUUID());
          showAlert('ok', t('finance.saved'));
          await refresh();
        } catch (err) {
          showAlert('error', err.message);
        }
      };
    }
    const rows = queueRows();
    document.getElementById('requestRows').innerHTML = rows.map((row) => `
      <tr>
        <td>${row.source}</td>
        <td>${row.document}</td>
        <td>${row.subject}</td>
        <td>${row.amount}</td>
        <td>${row.status}</td>
        <td>${row.actions}</td>
      </tr>`).join('') || `<tr><td colspan="6">${esc(t('finance.empty'))}</td></tr>`;
    document.getElementById('requestRows').querySelectorAll('[data-approve]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          const result = await api('POST', `/api/finance/payment-requests/${button.dataset.approve}/approve`, {
            approvalRequestId: button.dataset.approvalRequestId ? Number(button.dataset.approvalRequestId) : null,
            step: button.dataset.step ? Number(button.dataset.step) : null,
            contentHash: button.dataset.contentHash || null
          });
          showAlert('ok', result.request && result.request.forwarded ? t('finance.approval.forwarded') : t('finance.saved'));
          await refresh();
        } catch (err) {
          showAlert('error', err.message);
        }
      });
    });
    document.getElementById('requestRows').querySelectorAll('[data-reject]').forEach((button) => {
      button.addEventListener('click', async () => {
        const reason = document.getElementById('rejectReason').value;
        try {
          await api('POST', `/api/finance/payment-requests/${button.dataset.reject}/reject`, {
            reason,
            approvalRequestId: button.dataset.approvalRequestId ? Number(button.dataset.approvalRequestId) : null,
            step: button.dataset.step ? Number(button.dataset.step) : null,
            contentHash: button.dataset.contentHash || null
          });
          showAlert('ok', t('finance.saved'));
          await refresh();
        } catch (err) {
          showAlert('error', err.message);
        }
      });
    });
  }

  function renderStatement() {
    const form = document.getElementById('formStatement');
    if (!can('finance.payables.view')) {
      form.innerHTML = '';
      return;
    }
    form.innerHTML = `
      <div class="fos-field"><label>${esc(t('finance.col.party'))}</label><select id="stParty">${supplierOptions()}</select></div>
      <div class="fos-field"><label>${esc(t('finance.field.currency'))}</label><input id="stCurrency" value="UZS" maxlength="3" required></div>
      <div class="fos-field"><label>${esc(t('finance.field.as_of'))}</label><input id="stAsOf" type="date" value="${today()}" required></div>
      <p class="fos-form-actions"><button class="fos-btn fos-btn-secondary" type="submit">${esc(t('finance.action.show'))}</button></p>`;
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        const partyId = document.getElementById('stParty').value;
        const currency = document.getElementById('stCurrency').value;
        const statement = await api('GET', `/api/finance/parties/${partyId}/statement?currency=${encodeURIComponent(currency)}`);
        const body = statement.statement;
        document.getElementById('statementBody').innerHTML = `
          <article class="fos-card fos-kpi">
            <div class="fos-kpi-label">${esc(t('finance.statement.open'))} ${esc(body.currencyCode)}</div>
            <div class="fos-kpi-value finance-kpi-value">${esc(money(body.open, body.currencyCode))}</div>
            <small class="finance-kpi-detail">${esc(t('finance.statement.posted'))} ${esc(money(body.posted, body.currencyCode))} · ${esc(t('finance.statement.paid'))} ${esc(money(body.paid, body.currencyCode))}</small>
          </article>`;
        const items = await api('GET', `/api/finance/open-items?asOf=${document.getElementById('stAsOf').value}`);
        document.getElementById('openItemRows').innerHTML = (items.items || []).map((row) => `
          <tr>
            <td>${esc(row.documentNo)}</td>
            <td>${esc(row.partyName)}</td>
            <td>${esc(money(row.open, row.currencyCode))}</td>
            <td>${esc(row.dueDate)}</td>
            <td>${row.overdue ? esc(t('finance.overdue')) : esc(t('finance.open'))}</td>
          </tr>`).join('') || `<tr><td colspan="5">${esc(t('finance.empty'))}</td></tr>`;
        applyTranslations();
      } catch (err) {
        showAlert('error', err.message);
      }
    };
  }

  async function refresh() {
    parties = [];
    bills = [];
    requests = { queue: { purchasing: [], payroll: [], accounting: [] } };
    try {
      if (can('finance.parties.view') || can('finance.parties.manage')) {
        parties = (await api('GET', '/api/finance/parties')).parties || [];
      }
      if (can('finance.bills.view') || can('finance.bills.manage') || can('finance.payables.view')) {
        bills = (await api('GET', '/api/finance/supplier-bills')).bills || [];
      }
      if (can('finance.payments.request') || can('finance.payment.approve') || can('finance.payments.record') || can('finance.payables.view')) {
        const payload = await api('GET', '/api/finance/payment-requests');
        requests = { queue: payload.queue || { purchasing: [], payroll: [], accounting: payload.requests || [] } };
      }
    } catch (err) {
      showAlert('error', err.message);
    }
    await renderParties();
    renderBills();
    renderRequests();
    renderStatement();
    applyTranslations();
    applyPermissionGate();
  }

  return refresh;
}
