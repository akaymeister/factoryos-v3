# Gate 3D — Admin Panel Completion Audit & Plan

**Faz:** Gate 3D (salt okunur denetim + plan)  
**Tarih:** 2026-06-22  
**Kod değişikliği:** Yok  
**Kullanıcı uyarısı:** Admin paneli tamamlanmadan HR’ye geçilmemeli — **bu denetimde kabul edildi**

---

## Referanslar

| Kaynak | Konum |
|--------|--------|
| Admin kontrol sistemi | `Fabrika-ERP-V2/docs/v3-spec/02-admin-control-system.md` (otorite) |
| Central UI | `docs/v3-spec/01-central-ui-design-system.md` (V3 C3-REV2 snapshot) + V2 otorite |
| Registry / migration | `Fabrika-ERP-V2/docs/v3-spec/03-migration-module-registry.md` |
| Permission blueprint | `Fabrika-ERP-V2/docs/v3-spec/01-permission-role-position-blueprint.md` |
| Permission sistemi | `Fabrika-ERP-V2/docs/v3-spec/04-permission-system.md` |
| Uygulama | `frontend/public/admin.html`, `backend/routes/adminRoutes.js`, `systemRoutes.js`, `authRoutes.js`, `backend/services/*` |
| Veri | `database/migrations/core/*`, `database/seeds/*` |
| Gate geçmişi | `docs/gate2/*`, `docs/gate3/*` |

> **Not:** V3 repo’da `02`, `03`, `01-permission`, `04` tam snapshot yok; denetim V2 otorite + V3 implementasyon karşılaştırmasıdır.

---

## 1. Genel karar

**Admin panel durumu: KISMİ TAMAMLANDI — HR’ye geçiş önerilmez**

| Boyut | Değerlendirme |
|-------|----------------|
| Çekirdek operasyon | **Güçlü** — kullanıcı CRUD (archive UI hariç), izin atama/matris, registry toggle, para ayarları, migration status, denetim listesi |
| Spec tam kapanış (02-admin ADM-01…44) | **Eksik** — yedek/bakım, geçici online erişim, migration run UI, dashboard widget yönetimi, genel ayar düzenleme |
| Güvenlik omurgası | **Kısmen hazır** — permission/registry dry-run + commit, kritik izin koruması, super_admin guard; `dryRunResultId` commit bağlama ve backup zinciri eksik |
| Shell / UI uyumu | **Kısmen** — Gate 3C.1 UserMenu/locale PASS; hub ikonları, firma logosu, dashboard FX badge eksik |

**Özet:** Gate 2A–2C ve Gate 3A/3A.1B/3A.2/3C.1 ile admin panel **günlük operasyon için kullanılabilir** bir çekirdeğe ulaşmıştır. Ancak `02-admin-control-system.md` ve `03-migration-module-registry.md`’nin tanımladığı **tam admin kapanışı** sağlanmamıştır. Kullanıcı kararı gereği **Gate 3B HR başlatılmamalı**; önce bu belgedeki **Grup A (HR öncesi şart)** fazları tamamlanmalıdır.

---

## 2. Tamamlanan admin alanları

| Alan | Kanıt | Gate |
|------|-------|------|
| Admin hub ekranı + KPI satırı | `panel-hub`, `GET /api/admin/hub`, modül/sayfa/migration sayıları | 2A |
| Sekmeli admin yapısı | hub, settings, registry, migrations, permissions, roles, positions, users, logs | 2A+ |
| Yetkiye göre sekme/kart gizleme | `data-perm`, `permission-gate.js`, hub kartları server-side filtre | 2A |
| Kullanıcı listeleme + detay drawer | `GET /api/admin/users`, `GET /api/admin/users/:id` | 2B |
| Yeni kullanıcı | `POST /api/admin/users`, drawer form | 2B.2 |
| Kullanıcı düzenleme | `PATCH /api/admin/users/:id` | 2B.4 |
| Şifre sıfırlama + `must_change_password` | `PATCH .../password`, auth akışı | 2B.3 |
| `must_change_password` login/me | `authRoutes.js`, `authService.js` | 2B.1 |
| User ↔ employee bağlantısı (düzenleme) | `linkedEmployeeId`, `GET /api/admin/employees/basic` | 2B.4 |
| Son super_admin koruması | `userAdminService` — deactivate/role demotion | 2B |
| Rol/pozisyon listeleme + detay | `adminCatalogService` | 2B.5 |
| İzin kataloğu (salt okunur) | `GET /api/admin/permissions` | 2B.5 |
| Permission matrix (rol + pozisyon) | `GET /api/admin/permissions/matrix` | 2B.6 |
| Dikey checklist atama UX | Gate 3A.1B — birincil atama paneli | 3A.1B |
| Dry-run → ONAYLIYORUM → commit (izin) | `permissionDryRunService`, `permissionCommitService` | 2B.7 |
| Kritik izin güvenliği | `mutationSafetyService` | 2B.7 |
| Registry modül/sayfa listeleme | `GET /api/admin/registry/modules|pages` | 2A |
| Registry toggle dry-run + commit | `registryDryRunService`, `registryCommitService` | 2C |
| Korumalı modül/sayfa kuralları | `core`, `admin`, `admin.hub`, `core.home` | 2C |
| Migration status görüntüleme | `GET /api/admin/migrations/status`, checksum/drift runner | 2A |
| Para ayarları görüntüleme + düzenleme | `GET/PATCH /api/system/money-settings` | 3A/3A.2 |
| `activity_logs` yazımı (mutasyonlarda) | `activityLogService.logActivity` | 2B+ |
| Denetim listesi (son kayıtlar) | `GET /api/admin/activity-logs` | 2A |
| Manifest register | `modules:register`, `erp_*` tabloları | Gate 1 |
| Module registry guard (API 403) | `moduleRegistryGuard` | 2A/2C |
| AppShell UserMenu + locale sync | Gate 3C.1 — `PATCH /api/auth/locale` | 3C.1 |
| `GET /api/public/config` | `publicRoutes.js`, `configService` | Recovery backlog (mevcut) |

---

## 3. Kısmi alanlar

| Alan | Mevcut | Eksik / sapma | Sınıf |
|------|--------|---------------|-------|
| **Admin hub kartları** | 3 kart (registry, users, settings) + KPI | Migration, denetim, yedek, izinler için hub kartı yok; ikon `◆` placeholder | **KISMİ** |
| **Kullanıcı yönetimi** | CRUD + şifre + employee link (edit) | Archive/deactivate **UI yok** (API var); create’te employee link yok; `preferred_locale` create’te sabit `tr` | **KISMİ** |
| **Rol / pozisyon** | Listeleme + izin atama | Rol/pozisyon CRUD yok; açıklama alanları map edilmiyor | **KISMİ** |
| **Permission yönetimi** | Checklist + matrix + dry-run/commit | Kullanıcı istisna UI disabled; katalogda ham `perm_key` görünür (UI-29 kısmi) | **KISMİ** |
| **Registry** | Modül/sayfa toggle | `erp_page_cards` / `erp_page_actions` yönetim UI yok; bağımlılık özeti modal kısıtlı | **KISMİ** |
| **Sistem ayarları** | Para ayarları edit | Firma, prefix, session, logo salt placeholder | **KISMİ** |
| **Denetim** | Son 30 kayıt tablosu | Filtre, sayfalama, export yok; ham snake_case API yanıtı | **KISMİ** |
| **Migration panel** | Status tablosu + hub KPI | Run UI yok (bilinçli); `backup_run_id` kolonu boş | **KISMİ** |
| **Dashboard / kart** | Nav permission-gated; admin hub registry kartları | Home hub grid, widget registry, rapor kartı aç/kapa yok | **KISMİ** |
| **Shell uyumu** | UserMenu, bildirim placeholder, locale sync | Profil modal placeholder; footer “Gate 1” etiketi; sınırlı inline style | **KISMİ** |
| **Bakım modu** | `maintenance_mode` public config’de okunur | Admin UI’dan yönetim yok | **KISMİ** |
| **dryRunResultId** | Üretiliyor, audit metadata | Commit’te zorunlu doğrulama yok (Gate 2B.7C backlog) | **KISMİ** |

---

## 4. Placeholder kalan alanlar

| Alan | UI durumu | Backend | Sınıf |
|------|-----------|---------|-------|
| Firma adı, adres, telefon, web | `—` sabit; JS populate yok | `system_settings` genel edit API yok | **PLACEHOLDER** |
| Şirket logosu upload | “Düzenleme sonraki fazda” notu | Upload endpoint yok | **PLACEHOLDER** |
| Kur politikası | Açıklayıcı metin (FX runtime yok) | FX engine yok — bilinçli | **PLACEHOLDER** |
| Belge ön ekleri (4 alan) | Salt okunur `—` | `admin.settings.manage` seed; API yok | **PLACEHOLDER** |
| Oturum timeout / dil politikası | Salt okunur | `session_timeout_minutes` public config’de; admin edit yok | **PLACEHOLDER** |
| Bildirimler | Boş panel “yakında” | Backend yok | **PLACEHOLDER** |
| Profilim (UserMenu) | Placeholder modal | Profil API yok | **PLACEHOLDER** |
| Hub kart ikonları | `◆` hardcoded | Manifest `icon` kullanılmıyor | **PLACEHOLDER** |

---

## 5. Eksik alanlar

| Alan | Spec referansı | Durum | Sınıf |
|------|----------------|-------|-------|
| **Yedek listesi + manuel backup** | ADM-39–40, `admin.backup.*` | Tablo `backup_runs` var; servis/route/UI **yok** | **EKSİK** |
| **Yedek zamanlama** | ADM-39 | `backup_schedule` yok | **EKSİK** |
| **Restore UI** | ADM-41, MIG-37–38 | Kapalı — implementasyon yok | **EKSİK** (bilinçli Gate 1 politikası) |
| **Migration panelden run** | MIG-23–29, `admin.migrations.run` | CLI `runMigrations` only | **EKSİK** |
| **Migration öncesi zorunlu backup zinciri** | MIG-26, MIG-36 | Policy spec’te; kod bağlantısı yok | **EKSİK** |
| **Geçici online erişim** | ADM-15–16 | UI, API, `temporary_access_grants` tablosu yok | **EKSİK** |
| **Dashboard widget registry** | MIG-43–44, UI-53–54 | Tablo/UI yok | **EKSİK** |
| **Home hub / rapor kart yönetimi** | ADM-42, UI-11–12 | Admin’de aç/kapa yok | **EKSİK** |
| **Kullanıcı izin istisnaları** | `01-permission` §8, §13 | UI disabled; commit API yok | **EKSİK** |
| **Rol / pozisyon oluşturma-düzenleme** | ADM-30 | Salt okunur katalog | **EKSİK** |
| **Registry cards/actions yönetimi** | MIG-06–10 | Helper var; route/UI yok | **EKSİK** |
| **Kullanıcı archive/deactivate UI** | ADM-22 | `PATCH .../status` API var; admin UI **yok** | **EKSİK** (UI) |
| **Denetim filtreleri** | ADM-38, §11 | API/UI yok | **EKSİK** |
| **Audit log silme politikası** | ADM-38 | Uygulanmadı | **EKSİK** — **SONRAKİ GATE** |
| **HR terminate → user pasif hook** | ADM-25 | HR modülü yok | **EKSİK** — HR ile birlikte |

---

## 6. HR’den önce kapanması gerekenler (Grup A)

Kullanıcı uyarısı + HR foundation bağımlılıkları:

| # | Madde | Gerekçe | Öncelik |
|---|-------|---------|---------|
| A1 | **Kullanıcı pasif/arşiv UI** | API hazır; operasyonel güvenlik ve HR öncesi user lifecycle | **P0** |
| A2 | **Create user’da employee link** | HR employee kaydı sonrası bağlantı; şu an yalnız edit | **P0** |
| A3 | **Genel sistem ayarları edit (min. firma adı)** | HR belgeleri / rapor başlığı; placeholder kabul edilemez | **P1** |
| A4 | **Denetim log temel filtreleri** | Kullanıcı, aksiyon, tarih — HR öncesi operasyon denetimi | **P1** |
| A5 | **Hub kart tamamlığı** | Migration + denetim kısayolları; operasyon görünürlüğü | **P2** |
| A6 | **`dryRunResultId` commit bağlama** | İzin/registry mutasyon bütünlüğü | **P1** |
| A7 | **Kullanıcı izin istisnaları (min. UI + API)** | HR pozisyon + rol modelinde istisna ihtiyacı | **P1** |
| A8 | **UTF-8 input cleanup (C3-REV2)** | Doküman KABUL; kodda Kiril red yok — doğrulama fazı | **P2** |
| A9 | **Admin panel resmi kabul checklist (3D.1…)** | HR öncesi “admin tamam” süreç onayı | **P0** |

**HR için şu an yeterli (blokaj değil):** rol/pozisyon salt okunur katalog (seed rolleri), registry toggle, permission assignment, money settings, migration status read-only.

---

## 7. HR’ye engel olmayan ama backlog olanlar (Grup B)

| # | Madde | Hedef gate |
|---|-------|------------|
| B1 | Yedek listesi + manuel backup UI | Gate 3D.2 / 3E |
| B2 | Backup schedule | Gate 3E |
| B3 | Migration panel run + backup zinciri | Gate 3E (ops) |
| B4 | Geçici online erişim | Gate 3E |
| B5 | Dashboard widget registry + home hub | Gate 3C.4 |
| B6 | Rapor kartı aç/kapa | Gate 3C.4 |
| B7 | Rol/pozisyon CRUD | Gate 3D.3 |
| B8 | Registry cards/actions edit | Gate 3D.3 |
| B9 | Belge prefix edit | Gate 3D.2 |
| B10 | Şirket logosu upload | Gate 3C.6 |
| B11 | Session timeout admin edit | Gate 3D.2 |
| B12 | FX dashboard badge (read-only) | Gate 3C.3 — NON-BLOCKING |
| B13 | Hub SVG ikonları | Gate 3C.2 — UX |
| B14 | Audit export / retention | Gate 2+ |
| B15 | Restore UI | Gate 2+ (super_admin + çift onay) |

---

## 8. Güvenlik riski taşıyan eksikler (Grup D)

| Risk | Açıklama | Önem |
|------|----------|------|
| **dryRunResultId doğrulanmıyor** | Dry-run ile commit arasında yetkisiz/state değişimi teorik riski | **Orta** |
| **Backup yok + migration run UI yok** | Prod’da CLI migration backup zinciri olmadan — panel run gelince blokaj şart | **Yüksek** (run UI geldiğinde) |
| **User deactivate UI eksik** | API ile yapılabilir; operasyonel hata riski (yanlışlıkla aktif kullanıcı) | **Orta** |
| **Geçici erişim yok** | Uzaktan destek için spec tanımlı; alternatif kanal riski | **Düşük–Orta** |
| **User permission override yok** | Aşırı geniş rol atamaları zorunlu kalabilir | **Orta** |
| **Audit filtre yok** | Olay inceleme zor; güvenlik olaylarında gecikme | **Orta** |
| **Restore kapalı** | Spec uyumlu; bilinçli — risk kabul | **Düşük** (Gate 1) |

**Mevcut güçlü kontroller:** super_admin sayısı koruması, kritik izin mutation safety, registry protected keys, module guard 403, permission gate defense-in-depth, mutasyon audit yazımı.

---

## 9. Önerilen Admin completion fazları

### Faz 3D.1 — HR öncesi zorunlu kapanış (Grup A)

| Adım | İçerik | Kapsam |
|------|--------|--------|
| 3D.1a | User archive/deactivate UI + reason modal | `admin.html`, mevcut `PATCH .../status` |
| 3D.1b | Create user employee link dropdown | UI + mevcut API |
| 3D.1c | User permission exception UI + `PUT /users/:id/permissions` | Backend + UI |
| 3D.1d | `dryRunResultId` commit enforcement | `mutationSafetyService` + routes |
| 3D.1e | Audit log filtreleri (user, action, date, module) | `activityLogService` + UI |
| 3D.1f | Sistem ayarları — firma bilgileri edit | `system_settings` API + UI |
| 3D.1g | Hub kartları: migration + logs shortcuts | manifest + `getAdminHubCards` |
| 3D.1h | Gate 3D resmi kabul testi + checklist | `test:gate3d-admin-completion` |

**Çıkış kriteri:** Grup A tamam → **Admin panel HR öncesi şartları PASS** → Gate 3B başlatılabilir (ayrıca `06-hr` FROZEN).

### Faz 3D.2 — Operasyonel tamamlama (Grup B — yedek/ayar)

- Backup list + manuel trigger UI
- Prefix + session timeout edit
- Bakım modu toggle (super_admin)

### Faz 3D.3 — Registry derinlik (Grup B)

- Rol/pozisyon CRUD
- Registry cards/actions görüntüleme/yönetim

### Faz 3E — Ops güvenlik (Grup B + D)

- Migration run UI: super_admin + maintenance + backup + çift onay
- Geçici online erişim kartı + API + audit

### Faz 3C devamı — UI polish (Grup E)

- Hub SVG ikonları (UI-04)
- Logo upload + favicon (UI-56, UI-58–60)
- Dashboard widget / rapor kart (UI-53–54)
- UTF-8 field validation cleanup (C3-REV2)

---

## 10. Gate 3B HR’ye geçilebilir mi?

| Karar | **HAYIR** (şu an) |
|-------|-------------------|
| Koşullu evet için | **Faz 3D.1 (Grup A) PASS** + **`06-hr-full-blueprint` FROZEN** + kullanıcı süreç onayı |
| Gerekçe | Kullanıcı uyarısı: admin tamamlanmadan HR yok. User lifecycle UI (archive), employee link create, istisna izinleri ve min. ayar/denetim eksik. |
| HR’yi engellemeyen | Money foundation FINAL PASS; registry; permission matrix; user CRUD çekirdeği |

**Resmi ifade:** **ŞARTLI HAYIR** — teknik çekirdek HR için kısmen hazır; **süreç ve spec kapanışı HR’ye izin vermiyor**.

---

## 11. Kullanıcı kararı gereken maddeler

| # | Konu | Seçenekler |
|---|------|------------|
| K1 | **HR öncesi minimum admin kapanışı** | (A) Yalnız 3D.1a–f (önerilen) · (B) 3D.1 + yedek listesi (3D.2) · (C) Tam 02-admin Gate 1 MVP |
| K2 | **Rol/pozisyon CRUD** | HR öncesi zorunlu mu, yoksa seed rolleri yeterli mi? |
| K3 | **Geçici online erişim** | HR öncesi gerekli mi, yoksa Gate 3E’ye bırakılsın mı? |
| K4 | **Migration panel run** | HR öncesi açılmasın (öneri: CLI + 3E) — onay? |
| K5 | **Dashboard widget yönetimi** | HR öncesi şart mı (öneri: hayır — Gate 3C.4) |
| K6 | **Restore UI** | Gate 2+ bilinçli kapalı — devam? |
| K7 | **Firma ayarları minimum alan seti** | Sadece firma adı mı, adres/telefon da zorunlu mu? |
| K8 | **Gate 3D.1 resmi PASS sonrası HR** | 3D.1 PASS + 06 FROZEN → 3B başlat onayı |

---

## Ek A — Başlık bazlı sınıflandırma (12 madde)

| # | Başlık | Sınıf | Not |
|---|--------|-------|-----|
| 1 | Admin Hub / Genel görünüm | **KISMİ** | Hub + KPI + 3 kart; eksik kartlar ve ikonlar |
| 2 | Kullanıcı yönetimi | **KISMİ** | Archive UI **EKSİK**; employee create **EKSİK** |
| 3 | Rol / Pozisyon / Yetki | **KISMİ** | Atama **TAMAM**; istisna ve CRUD **EKSİK** |
| 4 | Registry yönetimi | **KISMİ** | Toggle **TAMAM**; cards/actions **EKSİK** |
| 5 | Sistem Ayarları | **KISMİ** | Money **TAMAM**; geri kalan **PLACEHOLDER** |
| 6 | Audit log | **KISMİ** | Liste **TAMAM**; filtre **EKSİK** |
| 7 | Backup / Restore / Bakım | **EKSİK** | Tablo/perm seed; UI/servis yok — **SONRAKİ GATE** |
| 8 | Migration panel | **KISMİ** | Status **TAMAM**; run **EKSİK** (bilinçli) |
| 9 | Geçici online erişim | **EKSİK** | **SONRAKİ GATE** (3E) |
| 10 | Dashboard / kart yönetimi | **EKSİK** | Nav permission OK; widget admin **SONRAKİ GATE** |
| 11 | Shell / Admin UI uyumu | **KISMİ** | 3C.1 **TAMAM**; polish **PLACEHOLDER/KISMİ** |
| 12 | Genel | — | **BLOKAJ:** HR, 3D.1 + 06 FROZEN olmadan |

---

## Ek B — API envanteri (`adminRoutes.js`)

| Endpoint grubu | Durum |
|----------------|-------|
| `GET /hub` | TAMAM |
| Registry modules/pages + dry-run + toggle | TAMAM |
| Migrations status | TAMAM (read) |
| Permissions matrix/catalog | TAMAM |
| Roles/positions read + permission dry-run/commit | TAMAM |
| Users CRUD (no delete) + status + password | TAMAM (status UI eksik) |
| Activity logs | KISMİ (filtre yok) |
| Backup | EKSİK |
| Temporary access | EKSİK |
| Settings (genel) | EKSİK — money `/api/system/*` |

---

## Ek C — İlgili gate belgeleri güncelleme notu

Bu denetim tamamlandığında güncellenmesi önerilen belgeler (bu görevde yapılmadı):

- `README.md` — Gate 3D satırı
- `docs/v3-spec/gate0-status.md`
- `docs/gate3/gate3-acceptance-checklist.md`

---

**Hazırlayan:** Gate 3D salt okunur denetim (2026-06-22)  
**Sonraki adım:** `gate3d1-admin-pre-hr-closure-plan.md` — Gate 3D.1 uygulandı (2026-06-22). Resmi süreç onayı + `06-hr` FROZEN sonrası Gate 3B.

---

## Ek D — Gate 3D.1 uygulama özeti (2026-06-22)

| Madde | Durum |
|-------|--------|
| User deactivate UI | **TAMAM** |
| Employee link create | **TAMAM** |
| User permission exceptions | **TAMAM** |
| dryRunResultId binding | **TAMAM** |
| Audit filters | **TAMAM** |
| Company settings edit | **TAMAM** |
| Hub cards | **TAMAM** |
| UTF-8 C3-REV2 | **TAMAM** |

**Gate 3B HR:** Hâlâ **başlatılmaz** — `06-hr` FROZEN + kullanıcı onayı gerekir.
