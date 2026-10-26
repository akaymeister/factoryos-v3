# Gate 3.0 — Domain Module Foundation Kabul Checklist

**Faz:** Gate 3.0 — Domain Module Foundation / Core Domain Planning  
**Plan:** [gate3-domain-foundation-plan.md](./gate3-domain-foundation-plan.md)  
**Modül sırası:** [gate3-module-sequence-decision.md](./gate3-module-sequence-decision.md)  
**Önkoşul:** Gate 2C PASS — [gate2c-pass-report.md](../gate2/gate2c-pass-report.md)

> **Gate Recovery (2026-06-18):** [gate-compliance-recovery-audit.md](./gate-compliance-recovery-audit.md) kabul edildi.  
> **Platform 01–05 FROZEN:** [gate0-platform-spec-frozen-approval.md](./gate0-platform-spec-frozen-approval.md) (2026-06-18)  
> **05 şema kararı:** ☑ **Seçenek A kabul** — `countries` + `system_settings` ([gate05-v3-schema-decision-pending.md](./gate05-v3-schema-decision-pending.md))  
> **Gate 3A / 3A.2 resmi final kabul:** ☑ **FINAL PASS** — 2026-06-22 ([gate3a-final-pass-record.md](./gate3a-final-pass-record.md))

---

## Platform foundation — Gate 1–2C (recovery statüsü)

Gate Compliance Audit’e göre Gate 1, 2A, 2B ve 2C **teknik PASS** korunur; **geri alınmaz**.

| Faz | Teknik durum | Süreç / resmi | Sınıf |
|-----|--------------|---------------|--------|
| Gate 1 Core Skeleton | PASS | Erken ama korunabilir | Resmi süreç uyumu Gate 0 recovery sonrası |
| Gate 2A Admin/Registry Read | PASS | Erken ama korunabilir | — |
| Gate 2B User/Role/Permission | PASS | Erken ama korunabilir | — |
| Gate 2C Registry Toggle | PASS | Erken ama korunabilir | — |

**Not:** Bu fazlar Gate 0 USER FINAL APPROVAL öncesi yazılmıştır; içerik spec ile uyumludur, süreç etiketi recovery ile hizalandı.

---

## Yeni geliştirme yasağı

| Kural | Durum |
|-------|--------|
| Gate 3B HR | **Başlatılmaz** — önce `06-hr-full-blueprint` FROZEN + kullanıcı onayı |
| Stock / Purchasing / Finance domain kodu | **Başlatılmaz** |
| Yeni endpoint / migration / UI özelliği | **Durduruldu** |
| Devam | Kullanıcı **“Gate recovery tamam, devam”** onayı gerekir |

---

## Recovery yol haritası

| Adım | İçerik | Durum |
|------|--------|--------|
| A | Gate 0 final approval / spec freeze | **Kısmi** — 01–05 FROZEN ✓ |
| B | `docs/v3-spec` full snapshot | Pending |
| C | Gate 3A / 3A.2 statü düzeltme | Dokümantasyon tamam |
| D | 01–05 platform spec FROZEN | ☑ **Tamamlandı** — 2026-06-18 |
| E | Gate 3C Central UI planı | **3C.1** PASS · sonraki: **UTF-8 Input Support + Field-Specific Validation Cleanup** |
| F | Money final acceptance | ☑ **Tamamlandı** — 2026-06-22 ([gate3a-final-pass-record.md](./gate3a-final-pass-record.md)) |
| G | Gate 3B HR (`06` FROZEN) | Donduruldu |

---

## Gate 3.0 — Planlama deliverable'ları

### Belgeler

- [x] `docs/gate3/gate3-domain-foundation-plan.md` oluşturuldu
- [x] `docs/gate3/gate3-module-sequence-decision.md` oluşturuldu
- [x] `docs/gate3/gate3-acceptance-checklist.md` oluşturuldu

### Standart tanımları

- [x] Gate 3 amacı ve kapsam içi / dışı yazıldı
- [x] Domain module skeleton standardı yazıldı
- [x] Registry manifest standardı yazıldı (`moduleKey`, pages, cards, actions, permissions, dependencies, defaultActive/Visible)
- [x] Permission naming standardı yazıldı (`module.*`, `{module}.{entity}.{verb}`)
- [x] Hassas alan redaction standardı tanımlandı (implementasyon 3A+)
- [x] Audit event standardı yazıldı (`{ENTITY}_{ACTION}`, metadata, redaction)
- [x] API standardı yazıldı (auth, permission, module guard, validation, transaction, audit)
- [x] UI standardı yazıldı (shell, hub, i18n, responsive, no hero/glass)
- [x] Test script standardı yazıldı (foundation test senaryoları)

### Karar analizi

- [x] Modül sırası aday analizi (HR, Stock, Money, Project)
- [x] Gate 3A seçenekleri (Money / HR / Stock) artı-risk tablosu
- [x] HR vs Money doğrudan karşılaştırma
- [x] Önerilen ilk Gate 3A fazı belirtildi: **Country / Currency / Money Foundation**
- [x] Alternatif sıra notu: Money minimal → HR Foundation (görünürlük önceliği)

### Kapsam dışı doğrulama (3.0'da yapılmadı)

- [x] HR iş kuralı kodu yok
- [x] Stok / Satınalma / Finans / Proje kodu yok
- [x] DB migration yok
- [x] Yeni endpoint yok
- [x] Yeni UI sayfası yok
- [x] V2 dosya/veritabanı değişikliği yok
- [x] V2 kod kopyası yok

---

## Gate 3A — Country / Currency / Money Foundation

- [x] Migration `core_0008_money_foundation.sql`
- [x] Seed `core_money.sql` (idempotent; admin settings ezilmez)
- [x] `countries` + `currencies` tabloları
- [x] `system_settings`: company_country_code, local_currency_code, reporting_currency_code
- [x] `backend/utils/money.js` + `packages/ui/js/money.js`
- [x] `GET /api/system/countries`
- [x] `GET /api/system/currencies`
- [x] `GET /api/system/money-settings`
- [x] Permission `system.money.view` (+ `admin.settings.view` alias)
- [x] Admin hub read-only Money Settings UI
- [x] i18n TR/EN/RU/UZ (`admin.money.*`)
- [x] Oturumsuz 401
- [x] Utility'de hardcoded UZS/USD yok
- [x] Password/hash sızıntısı yok
- [x] `npm run test:gate3a-money-foundation` PASS
- [x] Gate 2A–2C regresyon PASS

**Plan:** [gate3a-money-foundation-plan.md](./gate3a-money-foundation-plan.md)

### Statü — Gate 3A Money Foundation

| Boyut | Değer |
|-------|--------|
| **Teknik durum** | PASS — `npm run test:gate3a-money-foundation` |
| **Resmi kabul** | ☑ **FINAL PASS** — 2026-06-22 |
| **05 şema** | Seçenek A — `countries` + `currencies` + `system_settings` |

**Karar (Gate 3A) — resmi:**

- [x] **PASS (final)**
- [ ] ~~Teknik PASS · Süreç BEKLE · Early foundation~~ *(arşiv — recovery 2026-06-18)*
- [ ] **FAIL**

**Kayıt:** [gate3a-final-pass-record.md](./gate3a-final-pass-record.md)

---

## Gate 3A.2 — Money Settings Edit

- [x] Money settings edit API (`PATCH /api/system/money-settings`)
- [x] `system.money.manage` permission gate
- [x] Admin edit UI (country / local / reporting + reason)
- [x] Audit log `SYSTEM_MONEY_SETTINGS_UPDATED`
- [x] i18n TR/EN/RU/UZ edit keyleri
- [x] `npm run test:gate3a2-money-settings-edit` PASS

**Kararlar:**

- Sistem ayarları içinde düzenlenir (`system_settings`).
- Geçmiş işlem kayıtları etkilenmez.
- FX rate sistemi değildir.
- Muhasebe/finans modülü değildir.
- local/reporting currency yalnızca sistem policy ayarıdır.
- Audit zorunludur.

### Statü — Gate 3A.2 Money Settings Edit

| Boyut | Değer |
|-------|--------|
| **Teknik durum** | PASS — `npm run test:gate3a2-money-settings-edit` |
| **Resmi kabul** | ☑ **FINAL PASS** — 2026-06-22 |
| **05 şema** | Seçenek A — şema hizası tamam |

**Karar (Gate 3A.2) — resmi:**

- [x] **PASS (final / resmi Gate)**
- [ ] ~~Teknik PASS · Süreç BEKLE · NOT FINAL ACCEPTED~~ *(arşiv — recovery 2026-06-18)*
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18 · Resmi final kabul — 2026-06-22

**Kayıt:** [gate3a-final-pass-record.md](./gate3a-final-pass-record.md)

---

## Gate 3A.1 — Admin Settings Alignment + Permission Matrix UX Cleanup

- [x] `admin.html` — **Sistem Ayarları** sekmesi (firma, ülke/para, kur, prefix, oturum/UI)
- [x] Money Settings paneli hub'dan Sistem Ayarları → Ülke ve Para Ayarları altına taşındı
- [x] Firma bilgileri / logo / prefix placeholder (read-only)
- [x] Kur politikası bilgilendirme notu (FX sistemi yok)
- [x] Gelişmiş Yetki Matrisi accordion — varsayılan kapalı
- [x] Test rolleri varsayılan gizli + filtre
- [x] Modül filtresi + sadece atanmış yetkiler filtresi
- [x] Kritik yetki badge + kısa label / tooltip
- [x] Super admin bypass satırı (checkbox yerine badge)
- [x] 390px mobil matris uyarısı
- [x] i18n TR/EN/RU/UZ (`admin.settings.*`, `admin.permissions.*` UX keyleri)
- [x] Permission commit / registry / money foundation regresyon PASS
- [x] `npm run test:gate3a1-admin-settings-matrix-ux` PASS

**Kararlar:**

- Money/Currency ayarları Sistem Ayarları altında konumlanır.
- Company info / logo / country / currency / FX policy / prefixes aynı Sistem Ayarları konseptinin parçasıdır.
- Permission matrix gelişmiş ekran olarak sadeleştirilir; günlük admin ekranını boğmaz.
- Test rolleri varsayılan gizlenir; backend permission mantığı değişmez.

**Karar (Gate 3A.1):**

- [x] **PASS** — Sistem Ayarları hizalandı; matrix UX sadeleştirildi; regresyon PASS
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18

---

## Gate 3C.1 — AppShell UserMenu + Notification Placeholder + Locale Sync

- [x] UserMenu dropdown (Profilim / Şifre değiştir / Bildirimler / Çıkış)
- [x] Notification bell + empty state panel
- [x] `PATCH /api/auth/locale` + `/api/auth/me.preferredLocale`
- [x] Server locale önceliği + localStorage fallback
- [x] i18n TR/EN/RU/UZ (`shell.*`)
- [x] Responsive 390px topbar
- [x] `npm run test:gate3c1-appshell-usermenu-locale` PASS

**Plan:** [gate3c1-appshell-usermenu-locale-plan.md](./gate3c1-appshell-usermenu-locale-plan.md)

**Karar (Gate 3C.1):**

- [x] **PASS**
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-22

**Kapsam dışı:** Gerçek profil düzenleme · gerçek bildirim backend · domain modülleri

---

## Gate 3D.1 — HR Öncesi Admin Zorunlu Kapanış

- [x] User deactivate/activate UI + reason zorunlu
- [x] Create user employee link
- [x] User permission istisnaları (dry-run + commit)
- [x] dryRunResultId commit bağlama
- [x] Audit log filtreleri
- [x] Firma ayarları minimum edit
- [x] Hub kart tamamlığı (nextPhase badge)
- [x] UTF-8 / Kiril serbest doğrulama (C3-REV2)
- [x] `npm run test:gate3d1-admin-pre-hr-closure`

**Plan:** [gate3d1-admin-pre-hr-closure-plan.md](./gate3d1-admin-pre-hr-closure-plan.md)

**Karar (Gate 3D.1):**

- [x] **PASS**
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-22

**Kapsam dışı:** Backup · migration run · geçici online erişim · dashboard widget tam yönetimi · logo/prefix/session

---

## Gate 3B — HR Foundation (donduruldu — başlatılmaz)

**Durum:** **BAŞLATILMAZ** — Gate Recovery kararı

| Önkoşul | Durum |
|---------|--------|
| Gate 0 nihai PASS | Bekliyor |
| `06-hr-full-blueprint` FROZEN | Bekliyor |
| Kullanıcı “Gate recovery tamam, devam” | Bekliyor |

- [ ] `modules/hr/module.manifest.json` — **donduruldu**
- [ ] `hr.html` hub — **donduruldu**
- [ ] `GET /api/hr/employees` read-only — **donduruldu**
- [ ] Maaş/payroll/attendance **yok** (kapsam dışı kalır)

**Karar (Gate 3B):** ☐ PASS · ☐ ŞARTLI PASS · ☑ **DONDURULDU / BEKLE**

---

## Karar (Gate 3A) — arşiv notu

Yukarıdaki **Statü (Gate Recovery)** bölümü geçerlidir. Eski “PASS — foundation tamamlandı” ifadesi **resmi final kabul** anlamına gelmez.

---

## Gate 3A.1B — Permission Assignment UX Redesign

- [x] Dikey checklist — birincil günlük yetki atama ekranı
- [x] Rol / pozisyon hedef seçimi + arama filtresi
- [x] Kullanıcı istisnası disabled + sonraki faz notu
- [x] Permission label map (`permission-labels.js`) — ham key ana başlık değil
- [x] Teknik key küçük gri metin + tooltip
- [x] Modül/özellik grupları collapsible (`<details>`)
- [x] Kritik yetki badge (Kritik / Admin erişimi / Sistem kilidi riski)
- [x] Test rolleri varsayılan gizli (assignment + matrix)
- [x] Gelişmiş teknik matrix accordion korundu (varsayılan kapalı)
- [x] Dry-run → ONAYLIYORUM → commit akışı korundu
- [x] i18n TR/EN/RU/UZ
- [x] `npm run test:gate3a1b-permission-assignment-ux` PASS

**Kararlar:**

- Günlük yetki yönetimi dikey checklist üzerinden yapılır.
- Teknik matrix gelişmiş görünüm olarak kalır.
- Permission key kullanıcıya ham başlık olarak gösterilmez.
- User permission istisnaları sonraki faza bırakılır.

**Karar (Gate 3A.1B):**

- [x] **PASS**
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18

---

## Gate 3 — Proje Çekirdeği (stok öncesi)

**Plan:** [project-core-plan.md](./project-core-plan.md)

- [x] Migration `projects_0001_projects_foundation.sql`
- [x] `projects` tablosu (`id` → ileride `stock_movements.project_id` FK)
- [x] `modules/projects/module.manifest.json` + registry
- [x] API `/api/projects` (list, create, edit, archive, status)
- [x] UI `projects.html` (hub + liste, modal formlar)
- [x] Permissions: `module.projects`, `projects.hub.view`, `projects.view`, `projects.create`, `projects.edit`, `projects.archive`, `projects.status.change`
- [x] Audit: `PROJECT_CREATED`, `PROJECT_UPDATED`, `PROJECT_ARCHIVED`, `PROJECT_STATUS_CHANGED`
- [x] i18n TR/EN/RU/UZ
- [x] `npm run test:gate3-projects-foundation` PASS
- [x] Stok / HR / Satınalma / Finans modül kodu yok

**Karar:**

- [x] **PASS** — minimum proje çekirdeği; stok modülüne geçilmedi
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-22

---

## Gate 3A taslak (tamamlandı — arşiv)

## Karar (Gate 3.0)

- [x] **PASS** — Domain foundation plan, standartlar ve modül sırası analizi tamamlandı; kod yazılmadı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Planlama — 2026-06-18  
**Sonraki adım:** Gate 3D.1 resmi kabul + `06-hr` FROZEN — Gate 3B başlatılmaz ([gate3d1-admin-pre-hr-closure-plan.md](./gate3d1-admin-pre-hr-closure-plan.md))

---

## Regresyon referansı (Gate 3A başlangıcında çalıştırılacak)

```bash
npm run db:migrate
npm run db:seed
npm run modules:register
npm run seed:gate2a-test-users
# Gate 2A–2C test suite
npm run test:gate2c4-registry-toggle-ui
```

Gate 3.0 planlama fazında regresyon testi **zorunlu değildir** (kod değişikliği yok).
