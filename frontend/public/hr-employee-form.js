(function () {
  const LIST_KEY = 'hr.employees.list';

  function listHref() {
    let state = {};
    try { state = JSON.parse(sessionStorage.getItem(LIST_KEY) || '{}') || {}; } catch (err) { state = {}; }
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.status && state.status !== 'all') params.set('status', state.status);
    if (state.departmentId) params.set('dept', String(state.departmentId));
    if (Number(state.page) > 1) params.set('page', String(state.page));
    const qs = params.toString();
    return '/hr.html' + (qs ? '?' + qs : '') + '#employees';
  }

  window.hrEmployeeListHref = listHref;
  window.hrRememberEmployeeList = function (state) {
    sessionStorage.setItem(LIST_KEY, JSON.stringify(state || {}));
  };

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || '').charAt(0) + (parts[1] || '').charAt(0)).toUpperCase() || '—';
  }

  function planFlags(plan) {
    return {
      official: plan === 'both-local' || plan === 'official-local-unofficial-reporting',
      totalLocal: plan === 'official-local' || plan === 'both-local'
    };
  }

  function moneyText(amount, code) {
    if (amount == null || !Number.isFinite(Number(amount)) || !code) return '—';
    if (typeof window.formatMoney === 'function') {
      try { return window.formatMoney(amount, code); } catch (err) { return '—'; }
    }
    return String(amount) + ' ' + code;
  }

  function mount() {
    let catalog = { departments: [], positions: [], systems: [], shifts: [] };
    let canManageWage = false;
    let personId = null;
    let employmentStatus = '';
    let openedMark = '';
    let draft = null;
    let onSaved = null;
    let bound = false;
    let wageCodes = { local: '', reporting: '' };
    let wagePreviewTimer = 0;
    let wagePreviewSeq = 0;

    function formError(text) {
      const node = document.getElementById('formError');
      if (!node) return;
      node.hidden = !text;
      node.textContent = text || '';
    }

    function show(on) {
      document.getElementById('personModal').hidden = !on;
      document.getElementById('personBackdrop').hidden = !on;
    }

    function fillDept(selectedId) {
      const sel = document.getElementById('fDept');
      const rows = (catalog.departments || []).filter((d) => d.is_active !== 0);
      sel.innerHTML = rows.map((d) => '<option value="' + d.id + '">' + esc(d.name) + '</option>').join('');
      const requested = String(selectedId || '');
      if (requested && rows.some((d) => String(d.id) === requested)) sel.value = requested;
      else if (rows.length) sel.value = String(rows[0].id);
    }

    function fillPositions(deptId, selectedId) {
      const sel = document.getElementById('fPos');
      const list = (catalog.positions || []).filter((p) => String(p.department_id) === String(deptId) && p.is_active !== 0);
      sel.innerHTML = list.map((p) => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('');
      const requested = String(selectedId || '');
      if (requested && list.some((p) => String(p.id) === requested)) sel.value = requested;
      else if (list.length) sel.value = String(list[0].id);
    }

    function fillWork(selectedSystem, selectedShift) {
      const systems = document.getElementById('fSystem');
      const shifts = document.getElementById('fShift');
      systems.innerHTML = '<option value=""></option>' + (catalog.systems || []).filter((s) => s.is_active !== 0).map((s) => '<option value="' + s.id + '">' + esc(s.name) + '</option>').join('');
      shifts.innerHTML = '<option value=""></option>' + (catalog.shifts || []).filter((s) => s.is_active !== 0).map((s) => '<option value="' + s.id + '">' + esc(s.name) + '</option>').join('');
      if (selectedSystem) systems.value = String(selectedSystem);
      if (selectedShift) shifts.value = String(selectedShift);
    }

    function homeUnitValue(unit) {
      if (!unit || !unit.type) return '';
      return unit.type === 'factory' ? 'factory:' + unit.factoryId : 'project:' + unit.projectId;
    }

    function fillHomeUnit(unit) {
      const sel = document.getElementById('fHomeUnit');
      if (!sel) return;
      const units = catalog.homeUnits || { factories: [], projects: [] };
      const labels = units.labels || {};
      const group = (label, rows, prefix) => rows.length
        ? '<optgroup label="' + esc(label || '') + '">' + rows.map((row) => '<option value="' + prefix + row.id + '">' + esc((row.code ? row.code + ' — ' : '') + row.name) + '</option>').join('') + '</optgroup>'
        : '';
      sel.innerHTML = '<option value=""></option>'
        + group(labels.factories, units.factories || [], 'factory:')
        + group(labels.projects, units.projects || [], 'project:');
      const value = homeUnitValue(unit);
      if (value && !sel.querySelector('option[value="' + value + '"]')) {
        sel.insertAdjacentHTML('beforeend', '<option value="' + value + '">' + esc(value) + '</option>');
      }
      sel.value = value;
    }

    function fillOvertime(record) {
      const select = document.getElementById('fOvertime');
      const hint = document.getElementById('fOvertimeHint');
      const paid = record.overtimePaid !== false;
      select.value = paid ? 'paid' : 'unpaid';
      select.dataset.initial = select.value;
      const month = personId && employmentStatus !== 'draft' ? record.overtimeNextEffective : '';
      hint.dataset.month = month || '';
      syncOvertimeHint();
    }

    function syncOvertimeHint() {
      const select = document.getElementById('fOvertime');
      const hint = document.getElementById('fOvertimeHint');
      const month = hint.dataset.month;
      const changed = select.value !== select.dataset.initial;
      hint.hidden = !(month && changed);
      if (!hint.hidden) hint.textContent = 'Değişiklik ' + month + ' ayından itibaren geçerli olur. Kapanmış aylar değişmez.';
    }

    function renderDraftPhoto(record) {
      const img = document.getElementById('draftImg');
      const fallback = document.getElementById('draftFallback');
      const has = Boolean(record && record.photo);
      img.hidden = !has;
      fallback.hidden = has;
      fallback.textContent = initials(record && record.fullName);
      img.alt = (record && record.fullName) || '';
      if (has) {
        img.src = record.photo;
        img.style.setProperty('--hr-photo-pos', (record.photoX ?? 50) + '% ' + (record.photoY ?? 40) + '%');
      }
      document.getElementById('btnPhotoUpload').hidden = has;
      document.getElementById('btnPhotoChange').hidden = !has;
      document.getElementById('btnPhotoRemove').hidden = !has;
      document.getElementById('posX').hidden = !has;
      document.getElementById('posY').hidden = !has;
      document.getElementById('photoX').value = record ? record.photoX ?? 50 : 50;
      document.getElementById('photoY').value = record ? record.photoY ?? 40 : 40;
    }

    function applyWageCurrency(local, reporting) {
      wageCodes = { local: local || '', reporting: reporting || '' };
      const localCode = wageCodes.local;
      const reportingCode = wageCodes.reporting;
      const labels = {
        'official-local': localCode ? 'Yalnızca resmi ' + localCode : 'Yalnızca resmi',
        'both-local': localCode ? 'Resmi ' + localCode + ' + Gayri resmi ' + localCode : 'Resmi + Gayri resmi',
        'official-local-unofficial-reporting': 'Resmi' + (localCode ? ' ' + localCode : '') + ' + Gayri resmi' + (reportingCode ? ' ' + reportingCode : ''),
        'unofficial-reporting': reportingCode ? 'Yalnızca gayri resmi ' + reportingCode : 'Yalnızca gayri resmi'
      };
      const plan = document.getElementById('fPlan');
      if (plan) {
        Array.from(plan.options).forEach((opt) => {
          if (labels[opt.value]) opt.textContent = labels[opt.value];
        });
      }
      const flags = planFlags(plan ? plan.value : '');
      const totalCode = flags.totalLocal ? localCode : reportingCode;
      const total = document.getElementById('lblTotal');
      const official = document.getElementById('lblOfficial');
      if (total) total.textContent = 'Toplam maaş' + (totalCode ? ' (' + totalCode + ')' : '');
      if (official) official.textContent = 'Resmi aylık' + (localCode ? ' (' + localCode + ')' : '');
    }

    function renderWageSteps(plan, message) {
      const box = document.getElementById('wageSteps');
      if (!box) return;
      if (!plan || !plan.isValid || !Array.isArray(plan.steps)) {
        box.innerHTML = message ? '<p class="fos-field-hint">' + esc(message) + '</p>' : '';
        return;
      }
      const names = {
        total: 'Toplam',
        official: 'Resmi',
        official_reporting: 'Resmi, rapor para biriminde',
        unofficial: 'Gayri resmi'
      };
      box.innerHTML = '<div class="hr-wage-steps">' + plan.steps.map((step) => {
        const note = step.key === 'official_reporting' && step.rate
          ? ' <span class="hr-muted">1 ' + esc(plan.reportingCurrency) + ' = ' + esc(step.rate) + ' ' + esc(plan.localCurrency) + '</span>'
          : '';
        return '<div><span>' + (names[step.key] || '') + note + '</span><strong>' + esc(moneyText(step.amount, step.currency)) + '</strong></div>';
      }).join('') + '</div>';
    }

    function scheduleWagePreview() {
      clearTimeout(wagePreviewTimer);
      wagePreviewTimer = setTimeout(runWagePreview, 250);
    }

    async function runWagePreview() {
      if (!canManageWage) return;
      const seq = ++wagePreviewSeq;
      const total = document.getElementById('fTotal').value.trim();
      if (!total) {
        renderWageSteps(null, '');
        return;
      }
      try {
        const res = await fetch('/api/hr/wage/preview', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            wagePlan: document.getElementById('fPlan').value,
            totalAmount: total,
            officialAmount: document.getElementById('fOfficial').value.trim()
          })
        });
        const data = await res.json().catch(() => ({}));
        if (seq !== wagePreviewSeq) return;
        if (!res.ok) {
          renderWageSteps(null, data.message || 'Tutar üretilmedi.');
          return;
        }
        renderWageSteps(data.plan, '');
      } catch (err) {
        if (seq !== wagePreviewSeq) return;
        renderWageSteps(null, 'Ücret servisi yanıt vermedi. Tutar uydurulmadı.');
      }
    }

    function syncPlanFields() {
      const plan = document.getElementById('fPlan').value;
      const flags = planFlags(plan);
      document.getElementById('wrapOfficial').hidden = !flags.official;
      applyWageCurrency(wageCodes.local, wageCodes.reporting);
      scheduleWagePreview();
    }

    function syncTelegram() {
      const on = document.getElementById('fTelegram').checked;
      document.getElementById('fTelegramUserWrap').hidden = !on;
      document.getElementById('fTelegramState').textContent = on && document.getElementById('fTelegramUser').value.trim() ? 'Bağlı' : 'Bağlı değil';
    }

    function fill(record) {
      draft = Object.assign({
        photo: '', photoBlob: false, photoFile: null, photoRemoved: false, photoX: 50, photoY: 40
      }, record || {});
      document.getElementById('fFirstName').value = draft.firstName || '';
      document.getElementById('fMiddleName').value = draft.middleName || '';
      document.getElementById('fLastName').value = draft.lastName || '';
      document.getElementById('fIdType').value = draft.idType || 'Pasaport';
      document.getElementById('fIdNo').value = draft.idNumber || '';
      document.getElementById('fBirth').value = draft.birthDate || '';
      document.getElementById('fGender').value = draft.gender || '';
      document.getElementById('fMarital').value = draft.marital || '';
      document.getElementById('fNationality').value = draft.nationality || '';
      document.getElementById('fPhone').value = draft.phone || '';
      document.getElementById('fEmail').value = draft.email || '';
      fillDept(draft.departmentId);
      fillPositions(document.getElementById('fDept').value, draft.positionId);
      fillWork(draft.workSystemId, draft.shiftId);
      fillHomeUnit(draft.homeUnit);
      fillOvertime(draft);
      document.getElementById('fHire').value = draft.hireDate || '';
      document.getElementById('fExit').value = draft.terminationDate || '';
      document.getElementById('fCountry').value = draft.country || '';
      document.getElementById('fRegion').value = draft.region || '';
      document.getElementById('fCity').value = draft.city || '';
      document.getElementById('fAddress').value = draft.address || '';
      document.getElementById('fTelegram').checked = !!draft.telegramOn;
      document.getElementById('fTelegramUser').value = draft.telegramUser || '';
      document.getElementById('wageForm').hidden = !canManageWage;
      if (canManageWage) {
        document.getElementById('fPlan').value = draft.wagePlan || 'official-local';
        const total = draft.totalAmount != null && draft.totalAmount !== '' ? draft.totalAmount : '';
        const official = draft.officialAmount != null && draft.officialAmount !== '' ? draft.officialAmount : '';
        document.getElementById('fTotal').value = total;
        document.getElementById('fOfficial').value = official;
        document.getElementById('fWageNote').value = '';
        syncPlanFields();
      }
      syncTelegram();
      renderDraftPhoto(draft);
    }

    function readDraft() {
      const next = Object.assign({}, draft);
      next.firstName = document.getElementById('fFirstName').value.trim();
      next.middleName = document.getElementById('fMiddleName').value.trim();
      next.lastName = document.getElementById('fLastName').value.trim();
      next.fullName = [next.firstName, next.middleName, next.lastName].filter(Boolean).join(' ');
      next.idType = document.getElementById('fIdType').value;
      next.idNumber = document.getElementById('fIdNo').value.trim();
      next.birthDate = document.getElementById('fBirth').value;
      next.gender = document.getElementById('fGender').value;
      next.marital = document.getElementById('fMarital').value;
      next.nationality = document.getElementById('fNationality').value;
      next.phone = document.getElementById('fPhone').value.trim();
      next.email = document.getElementById('fEmail').value.trim();
      next.departmentId = Number(document.getElementById('fDept').value);
      next.positionId = Number(document.getElementById('fPos').value);
      next.workSystemId = Number(document.getElementById('fSystem').value) || null;
      next.shiftId = Number(document.getElementById('fShift').value) || null;
      next.overtimePaid = document.getElementById('fOvertime').value !== 'unpaid';
      const homeUnitSel = document.getElementById('fHomeUnit');
      if (homeUnitSel) next.homeUnitValue = homeUnitSel.value;
      next.hireDate = document.getElementById('fHire').value;
      next.terminationDate = document.getElementById('fExit').value;
      next.country = document.getElementById('fCountry').value.trim();
      next.region = document.getElementById('fRegion').value.trim();
      next.city = document.getElementById('fCity').value.trim();
      next.address = document.getElementById('fAddress').value.trim();
      next.telegramOn = document.getElementById('fTelegram').checked;
      next.telegramUser = next.telegramOn ? document.getElementById('fTelegramUser').value.trim() : '';
      next.photoX = Number(document.getElementById('photoX').value);
      next.photoY = Number(document.getElementById('photoY').value);
      if (canManageWage) {
        next.wagePlan = document.getElementById('fPlan').value;
        next.totalAmount = document.getElementById('fTotal').value.trim();
        next.officialAmount = document.getElementById('fOfficial').value.trim();
        next.wageNote = document.getElementById('fWageNote').value.trim();
      }
      return next;
    }

    function hideDraftPrompt() {
      const prompt = document.getElementById('hrDraftPrompt');
      if (prompt) prompt.hidden = true;
    }

    function close(restore) {
      hideDraftPrompt();
      if (restore && draft && draft.photoBlob) URL.revokeObjectURL(draft.photo);
      draft = null;
      show(false);
      formError('');
    }

    function formMark() {
      const next = readDraft();
      return JSON.stringify({
        firstName: next.firstName,
        middleName: next.middleName,
        lastName: next.lastName,
        idType: next.idType,
        idNumber: next.idNumber,
        birthDate: next.birthDate,
        gender: next.gender,
        marital: next.marital,
        nationality: next.nationality,
        phone: next.phone,
        email: next.email,
        departmentId: next.departmentId || 0,
        positionId: next.positionId || 0,
        homeUnit: next.homeUnitValue || '',
        hireDate: next.hireDate,
        terminationDate: next.terminationDate,
        country: next.country,
        region: next.region,
        city: next.city,
        address: next.address,
        telegramOn: Boolean(next.telegramOn),
        telegramUser: next.telegramUser,
        wagePlan: next.wagePlan || '',
        totalAmount: next.totalAmount || '',
        officialAmount: next.officialAmount || '',
        wageNote: next.wageNote || '',
        photoFile: Boolean(draft && draft.photoFile),
        photoRemoved: Boolean(draft && draft.photoRemoved)
      });
    }

    function recordComplete(next) {
      if (!next.firstName || !next.lastName || !next.departmentId || !next.positionId || !next.hireDate) return false;
      if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) return false;
      if (next.terminationDate && next.hireDate && next.terminationDate < next.hireDate) return false;
      if (!personId && next.terminationDate) return false;
      return true;
    }

    function requestClose() {
      const prompt = document.getElementById('hrDraftPrompt');
      if (prompt && !prompt.hidden) return;
      if (!draft) { close(true); return; }
      const dirty = formMark() !== openedMark;
      const offer = dirty && !recordComplete(readDraft()) && (!personId || employmentStatus === 'draft');
      if (!offer || !prompt) { close(true); return; }
      prompt.hidden = false;
    }

    function bind() {
      if (bound) return;
      bound = true;
      document.getElementById('btnCancel').addEventListener('click', requestClose);
      document.getElementById('personClose').addEventListener('click', requestClose);
      document.getElementById('personBackdrop').addEventListener('click', requestClose);
      const draftSave = document.getElementById('hrDraftSave');
      const draftDiscard = document.getElementById('hrDraftDiscard');
      if (draftSave) draftSave.addEventListener('click', () => save(true));
      if (draftDiscard) draftDiscard.addEventListener('click', () => close(true));
      document.getElementById('fDept').addEventListener('change', () => fillPositions(document.getElementById('fDept').value, ''));
      document.getElementById('fPlan').addEventListener('change', syncPlanFields);
      document.getElementById('fOvertime').addEventListener('change', syncOvertimeHint);
      document.getElementById('fTotal').addEventListener('input', scheduleWagePreview);
      document.getElementById('fOfficial').addEventListener('input', scheduleWagePreview);
      document.getElementById('fTelegram').addEventListener('change', syncTelegram);
      document.getElementById('fTelegramUser').addEventListener('input', syncTelegram);
      function pickPhoto() { document.getElementById('photoFile').click(); }
      document.getElementById('btnPhotoUpload').addEventListener('click', pickPhoto);
      document.getElementById('btnPhotoChange').addEventListener('click', pickPhoto);
      document.getElementById('btnPhotoRemove').addEventListener('click', () => {
        if (!draft) return;
        if (draft.photoBlob) URL.revokeObjectURL(draft.photo);
        draft.photo = '';
        draft.photoBlob = false;
        draft.photoFile = null;
        draft.photoRemoved = true;
        renderDraftPhoto(draft);
      });
      document.getElementById('photoFile').addEventListener('change', () => {
        const file = document.getElementById('photoFile').files[0];
        document.getElementById('photoFile').value = '';
        if (!file || !draft || !file.type.startsWith('image/')) return;
        if (draft.photoBlob) URL.revokeObjectURL(draft.photo);
        draft.photo = URL.createObjectURL(file);
        draft.photoBlob = true;
        draft.photoFile = file;
        draft.photoRemoved = false;
        draft.photoX = 50;
        draft.photoY = 40;
        renderDraftPhoto(draft);
      });
      document.getElementById('photoX').addEventListener('input', (event) => {
        if (!draft) return;
        draft.photoX = Number(event.target.value);
        renderDraftPhoto(draft);
      });
      document.getElementById('photoY').addEventListener('input', (event) => {
        if (!draft) return;
        draft.photoY = Number(event.target.value);
        renderDraftPhoto(draft);
      });
      document.getElementById('btnSave').addEventListener('click', () => save(false));
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        const prompt = document.getElementById('hrDraftPrompt');
        if (prompt && !prompt.hidden) {
          hideDraftPrompt();
          return;
        }
        if (document.getElementById('personModal') && !document.getElementById('personModal').hidden) requestClose();
      });
    }

    async function save(asDraft) {
      const next = readDraft();
      hideDraftPrompt();
      if (!asDraft && (!next.firstName || !next.lastName || !next.departmentId || !next.positionId || !next.hireDate)) {
        formError('Ad, soyad, departman, pozisyon ve işe giriş tarihi zorunludur.');
        document.getElementById(!next.firstName ? 'fFirstName' : 'fLastName').focus();
        return;
      }
      if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) {
        formError('E-posta zorunlu değildir. Doldurulursa geçerli bir adres olmalıdır.');
        document.getElementById('fEmail').focus();
        return;
      }
      if (next.hireDate && next.terminationDate && next.terminationDate < next.hireDate) {
        formError('İşten çıkış tarihi işe girişten önce olamaz.');
        document.getElementById('fExit').focus();
        return;
      }
      if (!asDraft && !personId && next.terminationDate) {
        formError('İşten çıkış tarihi, kişi kaydedildikten sonra pasife alma adımında yazılır.');
        document.getElementById('fExit').focus();
        return;
      }
      const payload = {
        firstName: next.firstName,
        middleName: next.middleName,
        lastName: next.lastName,
        email: next.email,
        phone: next.phone,
        identityType: next.idType,
        identityNo: next.idNumber,
        birthDate: next.birthDate,
        gender: next.gender,
        marital: next.marital,
        nationality: next.nationality,
        departmentId: next.departmentId,
        positionId: next.positionId,
        hireDate: next.hireDate,
        country: next.country,
        region: next.region,
        city: next.city,
        address: next.address,
        location: next.location || '',
        telegramOn: next.telegramOn,
        telegramUser: next.telegramUser,
        workSystemId: next.workSystemId,
        shiftId: next.shiftId,
        overtimePaid: next.overtimePaid,
        photoX: next.photoX,
        photoY: next.photoY
      };
      if (next.homeUnitValue !== undefined && next.homeUnitValue !== homeUnitValue(draft && draft.homeUnit)) {
        payload.homeUnit = next.homeUnitValue || null;
      }
      if (asDraft) payload.asDraft = true;
      if (personId && !asDraft) payload.terminationDate = next.terminationDate || null;
      const includeWage = canManageWage && Boolean(next.totalAmount);
      if (includeWage) {
        payload.wagePlan = next.wagePlan;
        payload.totalAmount = next.totalAmount;
        payload.officialAmount = next.officialAmount;
        payload.wageNote = next.wageNote;
      }
      const saveBtn = document.getElementById('btnSave');
      saveBtn.disabled = true;
      try {
        const res = await fetch(personId ? '/api/hr/employees/' + personId : '/api/hr/employees', {
          method: personId ? 'PATCH' : 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          formError(data.message || 'Kayıt yazılmadı.');
          return;
        }
        personId = data.id;
        if (draft && draft.photoFile) {
          const photoRes = await fetch('/api/hr/employee-photo/' + data.id, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': draft.photoFile.type || 'image/jpeg' },
            body: draft.photoFile
          });
          if (!photoRes.ok) {
            formError('Personel kaydı yazıldı. Fotoğraf kaydedilemedi.');
            if (onSaved) await onSaved(data);
            return;
          }
        } else if (draft && draft.photoRemoved && data.id) {
          await fetch('/api/hr/employee-photo/' + data.id, { method: 'DELETE', credentials: 'include' });
        }
        close(false);
        if (onSaved) await onSaved(data);
      } catch (err) {
        formError('Kayıt servisi yanıt vermedi. Değişiklik kalıcı sayılmadı.');
      } finally {
        saveBtn.disabled = false;
      }
    }

    function open(options) {
      bind();
      const opts = options || {};
      catalog = opts.catalog || catalog;
      canManageWage = Boolean(opts.canManageWage);
      onSaved = opts.onSaved || null;
      personId = opts.person && opts.person.id ? opts.person.id : null;
      employmentStatus = opts.person && opts.person.employmentStatus ? opts.person.employmentStatus : '';
      const local = opts.localCode || '';
      const reporting = opts.reportingCode || '';
      if (canManageWage) applyWageCurrency(local, reporting);
      document.getElementById('personModalTitle').textContent = personId ? 'Personel bilgilerini güncelle' : 'Yeni personel';
      const source = personId ? opts.person : {
        fullName: '', firstName: '', middleName: '', lastName: '', idType: 'Pasaport', idNumber: '', birthDate: '', gender: '', marital: '',
        nationality: '', phone: '', email: '', departmentId: '', positionId: '', hireDate: '', terminationDate: '',
        workSystemId: '', shiftId: '', overtimePaid: true, location: '', country: '', region: '', city: '', address: '',
        telegramOn: false, telegramUser: '', photo: '', photoX: 50, photoY: 40,
        wagePlan: 'official-local', totalAmount: '', officialAmount: ''
      };
      fill(source);
      openedMark = formMark();
      formError('');
      show(true);
      document.getElementById('fFirstName').focus();
    }

    return { open };
  }

  window.HrEmployeeForm = { mount };
})();
