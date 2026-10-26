# Gate 2C — Registry Toggle Kabul Checklist

**Plan:** [gate2c-registry-toggle-plan.md](./gate2c-registry-toggle-plan.md)  
**Kapanış raporu:** [gate2c-pass-report.md](./gate2c-pass-report.md)

---

## Karar (Gate 2C — genel)

- [x] **PASS** — Gate 2C.1–2C.4 tamamlandı; registry toggle güvenliği, dry-run, commit, audit ve UI uçtan uca doğrulandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Alt faz kararları:** 2C.1 PASS · 2C.2 PASS · 2C.3 PASS · 2C.4 PASS  
**Doğrulayan / Tarih:** Otomatik test — 2026-06-18

---

## Gate 2C.1 — Registry Toggle Safety Service

### Servis

- [x] `backend/services/registrySafetyService.js` oluşturuldu
- [x] `getProtectedRegistryKeys()` — core/admin, core.home/admin.hub
- [x] `evaluateModuleToggle()` — is_active/is_visible, nav/api etkisi
- [x] `evaluatePageToggle()` — korumalı sayfa, parent modül, nav etkisi
- [x] `validateRegistryConfirmation()` — ONAYLIYORUM + reason
- [x] `buildRegistryAuditPayload()` — şifre/hash yok
- [x] DB write yok (salt okunur değerlendirme)

### Güvenlik kuralları

- [x] `core` modül `is_active=false` blocked
- [x] `admin` modül `is_active=false` blocked
- [x] `core`/`admin` modül gizleme blocked
- [x] `admin.hub` inactive/hidden blocked
- [x] `core.home` inactive/hidden blocked (`home.hub` alias)
- [x] Actor self admin/registry lockout blocked
- [x] Nav tamamen boşalma blocked
- [x] MODULE_INACTIVE apiImpact raporu

### Test

- [x] `npm run test:gate2c1-registry-safety` PASS

### Kapsam dışı (2C.1 — sonraki fazlarda tamamlandı)

- [x] Registry toggle HTTP endpoint — Gate 2C.2 PASS
- [x] Registry DB mutation — Gate 2C.3 PASS
- [x] Registry toggle UI — Gate 2C.4 PASS

---

## Gate 2C.2 — Registry Dry-run Endpointleri

### API

- [x] `POST /api/admin/registry/modules/:key/toggle/dry-run` — `admin.registry.view`
- [x] `POST /api/admin/registry/pages/:key/toggle/dry-run` — `admin.registry.view`
- [x] `backend/services/registryDryRunService.js`
- [x] `registrySafetyService.evaluate*` entegrasyonu
- [x] `dryRunResultId` (`dr_reg_*`) + `expiresAt` (5 dk)
- [x] DB write yok

### Doğrulama

- [x] Protected module block (`core`, `admin`)
- [x] Protected page block (`admin.hub`, `core.home` / `home.hub`)
- [x] Güvenli test module/page dry-run `allowed=true`
- [x] Invalid target → 404
- [x] Invalid body → 400
- [x] viewer → 403; oturumsuz → 401
- [x] `erp_modules` / `erp_pages` snapshot değişmedi
- [x] Response password/hash sızıntısı yok
- [x] Kalıcı audit log yok (dry-run fazı)

### UI / i18n

- [x] Registry panel bilgi notu (toggle yok)
- [x] TR/EN/RU/UZ `admin.registry.dry_run*` key'leri

### Test

- [x] `npm run test:gate2c2-registry-dry-run` PASS

---

## Gate 2C.3 — Registry Commit Endpointleri + Confirmation + Audit

- [x] `PUT /api/admin/registry/modules/:key/toggle`
- [x] `PUT /api/admin/registry/pages/:key/toggle`
- [x] `registryCommitService.js`
- [x] `admin.registry.manage` (seed'de mevcut; super_admin tüm izinler)
- [x] Transaction update (`withTransaction`)
- [x] Safety re-check commit anında
- [x] Confirmation required (`ONAYLIYORUM`)
- [x] Reason required (min 10 karakter)
- [x] Blocked mutation → DB yazılmaz
- [x] `MODULE_STATUS_CHANGED` audit
- [x] `PAGE_VISIBILITY_CHANGED` audit
- [x] `REGISTRY_TOGGLE_BLOCKED` audit
- [x] viewer → 403
- [x] Oturumsuz → 401
- [x] Invalid target → 404
- [x] Invalid body → 400
- [x] Nav/API etki kontrolü (test page nav; registry cache yok)
- [x] Rollback/restore PASS
- [x] Password/hash sızıntısı yok
- [x] `npm run test:gate2c3-registry-commit` PASS

---

## Gate 2C.4 — Registry Toggle UI

- [x] Module toggle UI (`is_active` / `is_visible`)
- [x] Page toggle UI (`is_active` / `is_visible`)
- [x] Protected records disabled + badge
- [x] Dry-run preview required (toggle → dry-run, doğrudan commit yok)
- [x] `allowed=false` commit disabled
- [x] Confirmation modal (`registryConfirmModal`)
- [x] Reason required (min 10)
- [x] `ONAYLIYORUM` required
- [x] Commit success → registry reload
- [x] Nav refresh (`refreshNav`)
- [x] viewer no toggle / API 403
- [x] Oturumsuz 401
- [x] Responsive overflow (`fos-registry-table-wrap`)
- [x] i18n TR/EN/RU/UZ
- [x] `npm run test:gate2c4-registry-toggle-ui` PASS

---

## Karar (Gate 2C.4)

- [x] **PASS** — Registry toggle UI, dry-run preview, confirmation ve testler tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2c-registry-toggle-plan.md](./gate2c-registry-toggle-plan.md)

---

## Karar (Gate 2C.3)

- [x] **PASS** — Registry commit endpoint'leri, confirmation, audit ve testler tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2c-registry-toggle-plan.md](./gate2c-registry-toggle-plan.md)

---

## Karar (Gate 2C.2)

- [x] **PASS** — Registry dry-run endpoint'leri ve testler tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2c-registry-toggle-plan.md](./gate2c-registry-toggle-plan.md)

---

## Karar (Gate 2C.1)

- [x] **PASS** — Registry safety service ve testler tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2c-registry-toggle-plan.md](./gate2c-registry-toggle-plan.md)
