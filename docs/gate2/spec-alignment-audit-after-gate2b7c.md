# FactoryOS V3 — Spec Alignment Audit (Gate 2B.7C Sonrası, 2B.7E Güncellemesi)

**Tarih:** 2026-06-18  
**Son güncelleme:** Gate 2B.7D PASS + Gate 2B.7E dokümantasyon/i18n temizliği  
**Proje:** `F:\FactoryOS-V3`  
**Denetim kapsamı:** Gate 0 spec prensipleri, V2 carry/drop, Gate 1–Gate 2B.7D uygulama uyumu  
**Denetim türü:** Salt okunur inceleme + Gate 2B.7E dokümantasyon düzeltmeleri

---

## Gate 2B.7D / 2B.7E sonrası güncelleme notu (2026-06-18)

| Madde | Önceki durum | Gate 2B.7E sonrası |
|-------|----------------|---------------------|
| Permission matrix edit UI | HENÜZ BAŞLAMADI / KISMİ | **UYUMLU** — Gate 2B.7D PASS (dry-run → confirmation → commit) |
| README gate durumu | KISMİ UYUMLU | **UYUMLU** — Gate 2B.7D + port 3001 notu eklendi |
| Registry tablo başlıkları i18n | KISMİ UYUMLU | **UYUMLU** — `admin.table.*` key'leri + `admin.html` `data-i18n` |
| `docs/v3-spec` full snapshot | KISMİ UYUMLU | **Non-blocking** — README güncellendi; full snapshot pending |
| Dev server port 3001 | RİSK | **RİSK** (operasyonel) — README'de notlandı; kod değişikliği yok |

**Genel karar değişmedi:** Spec uyumu **ŞARTLI PASS** — kalan şartlar yalnızca full spec snapshot (non-blocking) ve Gate 0 nihai onay süreci.

---

**Referans kaynaklar:**

| Kaynak | Konum | Durum |
|--------|--------|--------|
| Gate 0 master checklist | `Fabrika-ERP-V2/docs/v3-spec/00-gate0-checklist.md` | Okundu |
| Gate 0 PASS adayı | `Fabrika-ERP-V2/docs/v3-spec/00-gate0-pass-candidate.md` | Referans |
| V2 carry/drop | `Fabrika-ERP-V2/docs/v3-spec/11-v2-carry-and-drop.md` | Okundu |
| Permission blueprint | `Fabrika-ERP-V2/docs/v3-spec/01-permission-role-position-blueprint.md` | Okundu |
| Admin control system | `Fabrika-ERP-V2/docs/v3-spec/02-admin-control-system.md` | Okundu |
| Migration/registry | `Fabrika-ERP-V2/docs/v3-spec/03-migration-module-registry.md` | Özet uyum |
| Country/currency/language | `Fabrika-ERP-V2/docs/v3-spec/05-country-currency-language.md` | Okundu |
| Integration map | `Fabrika-ERP-V2/docs/v3-spec/10-integration-map.md` | Gate sırası uyumlu |
| V3 spec snapshot | `FactoryOS-V3/docs/v3-spec/` | **README güncellendi** — full snapshot pending (non-blocking) |
| Gate 1 belgeleri | `docs/gate1/*` | Okundu |
| Gate 2 belgeleri | `docs/gate2/*` | Okundu |
| Kod tabanı | `backend/`, `frontend/`, `packages/`, `database/`, `scripts/` | İncelendi |

---

## 1. Genel karar

**Spec uyumu: ŞARTLI PASS**

FactoryOS V3, Gate 0 ve V2 carry/drop prensiplerine **büyük ölçüde sadık** ilerlemiştir. Gate 1 → Gate 2A → Gate 2B.1–2B.7D hattı kabul kriterleri, checklist'ler ve otomatik testlerle desteklenmektedir. Kritik sapma veya V2 kod taşıması tespit edilmedi.

**ŞARTLI PASS gerekçesi (güncel — Gate 2B.7E):**

1. `docs/v3-spec/` tam snapshot henüz V3 repo içine kopyalanmamış — **non-blocking documentation item** (README güncellendi).
2. ~~README gate durumu~~ → **Giderildi (Gate 2B.7E)**.
3. ~~Registry tablo i18n~~ → **Giderildi (Gate 2B.7E)**.
4. Bilinen planlı eksikler (registry toggle Gate 2C, user_permissions UI, formatMoney) bilinçli erteleme.

---

## 2. Güçlü uyum alanları

| Alan | Durum | Kanıt |
|------|--------|--------|
| V2 kod kopyalama yasağı | **UYUMLU** | V3 kodunda `Fabrika-ERP-V2`, `accessService`, V2 path referansı yok |
| Gate sistemi (kriter odaklı) | **UYUMLU** | Gate 1/2A/2B checklist + pass raporları + `npm run test:gate*` script'leri |
| Permission çözümleme sırası | **UYUMLU** | `permissionResolver.js`: super_admin bypass → role → position → user |
| super_admin bypass | **UYUMLU** | `role_slug === 'super_admin'` → tüm `perm_key` |
| MODULE_INACTIVE ayrımı | **UYUMLU** | `moduleRegistryGuard` — pasif modül API 403 (super_admin dahil) |
| admin.permissions.view / manage | **UYUMLU** | Dry-run `view`; commit `manage` |
| Mutation güvenliği | **UYUMLU** | `mutationSafetyService`, dry-run, confirmation, transaction commit, audit |
| Son super_admin / self-lockout | **UYUMLU** | `LAST_SUPER_ADMIN`, `ACTOR_SELF_LOCKOUT`, kritik permission listesi |
| Registry modeli | **UYUMLU** | `erp_modules`, `erp_pages`, cards/actions; `modules:register` |
| /api/nav izin filtreli | **UYUMLU** | `buildNavForUser` + `required_permissions` |
| Admin panel odak sırası | **UYUMLU** | Kullanıcı → rol/pozisyon → permission → registry read → migration log |
| Migration disiplini | **UYUMLU** | `core_*` prefix, checksum, `CHECKSUM_DRIFT` fail-stop, idempotent skip |
| Audit / hash güvenliği | **UYUMLU** | `USER_*`, `ROLE_PERMISSIONS_UPDATED`, `POSITION_PERMISSIONS_UPDATED`, `PERMISSION_MUTATION_BLOCKED`; testlerde hash kontrolü |
| i18n TR/EN/RU/UZ | **UYUMLU** | `frontend/public/locales/*.json`; admin kullanıcı/permission alanları |
| UI yönü (corporate shell) | **UYUMLU** | `@factoryos/ui`, `shell.css`, sidebar/topbar; hero/landing yok |
| Responsive | **UYUMLU** | `shell.css` 768/390; Gate 2A responsive UAT dokümanı |
| Kapsam dışı modüller | **UYUMLU** | Yalnızca `core` + `admin` manifest; HR/Stok/Satınalma/Finans iş kuralı yok |
| Registry toggle erteleme | **UYUMLU** | Planlı Gate 2C; güvenlik planı mevcut |

---

## 3. Kısmi uyum / dikkat isteyen alanlar

| Konu | Sınıf | Açıklama |
|------|--------|----------|
| V3 spec snapshot | **NON-BLOCKING** | `docs/v3-spec/README.md` Gate 0 referans + ilerleme linkleri; tam kopya pending |
| README durum satırı | **UYUMLU** | Gate 2B.7D PASS + port 3001 notu (Gate 2B.7E) |
| Tablo başlıkları i18n | **UYUMLU** | Registry/migration/logs + `admin.table.*` (Gate 2B.7E) |
| Country/currency runtime | **KISMİ UYUMLU** | `country_profiles` + `getPublicConfig` altyapı seviyesinde; `formatMoney` / `Money` VO henüz yok (spec Gate 1 hedefi — domain öncesi kabul edilebilir) |
| `user_permissions` API/UI | **KISMİ UYUMLU** | Tablo + resolver destekli; admin istisna izin yönetimi UI/API henüz yok — Gate 2B planına uygun erteleme |
| Permission matrix UI | **UYUMLU** | Gate 2B.7D PASS — edit mode + dry-run + confirmation + commit |
| `dryRunResultId` commit doğrulama | **KISMİ UYUMLU** | Body'de opsiyonel; güvenlik commit anında yeniden değerlendiriliyor (plan notu) — kabul edilebilir |
| Gate 0 nihai FROZEN | **RİSK** | Gate 0 checklist: USER FINAL APPROVAL PENDING; domain spec'ler resmi FROZEN değil — süreç riski, kod sapması değil |
| Dev server port 3001 | **RİSK** | Eski süreç yeni route'larda 404; operasyonel not (checklist'te kayıtlı) |

---

## 4. Sapma varsa

### 4.1 Dokümantasyon sapması (kod değil)

| Dosya | Çelişen karar | Düzeltme önerisi |
|-------|----------------|------------------|
| `README.md` | ~~Gate ilerlemesi~~ | **Giderildi (2B.7E)** — Gate 2B.7D + checklist linkleri |
| `docs/v3-spec/README.md` | Full snapshot pending | README güncellendi; kopya yapılmadı (non-blocking) |

**Kod veya mimari sapma tespit edilmedi.**

---

## 5. Henüz başlamamış — bilinçli erteleme (doğru)

| Alan | Sınıf | Not |
|------|--------|-----|
| HR iş kuralları | **HENÜZ BAŞLAMADI** | Spec Gate 2+; kod yok ✓ |
| Stok iş kuralları | **HENÜZ BAŞLAMADI** | Spec Gate 3; kod yok ✓ |
| Satınalma iş kuralları | **HENÜZ BAŞLAMADI** | Spec Gate 4; kod yok ✓ |
| Finans iş kuralları | **HENÜZ BAŞLAMADI** | Spec Gate 5+; kod yok ✓ |
| Proje/sevkiyat | **HENÜZ BAŞLAMADI** | Kod yok ✓ |
| Workflow engine | **HENÜZ BAŞLAMADI** | Kod yok ✓ |
| Advanced approval matrix | **HENÜZ BAŞLAMADI** | Kod yok ✓ |
| Registry toggle UI | **HENÜZ BAŞLAMADI** | Gate 2C; güvenlik planı hazır ✓ |
| Permission matrix edit UI | **TAMAMLANDI** | Gate 2B.7D PASS ✓ |
| Rol/pozisyon CRUD | **HENÜZ BAŞLAMADI** | Planlı ✓ |
| Currency format runtime | **HENÜZ BAŞLAMADI** | Altyapı seed düzeyinde ✓ |

---

## 6. V2'den yanlışlıkla taşınmış olabilecek riskler

| Risk | Sonuç |
|------|--------|
| V2 servis/route/CSS kopyası | **Tespit edilmedi** — grep ve klasör yapısı temiz |
| V2 patch kültürü | **Taşınmadı** — `database/migrations/core_*` + `migrationRunner` |
| Hardcoded menü (`navigation.js`) | **Taşınmadı** — registry tabanlı nav |
| Frontend-only permission | **Taşınmadı** — backend `permissionGate` + testler |
| Admin permission panel V2 kırıklığı | **Taşınmadı** — sıfırdan safety katmanlı tasarım |
| m² FIFO / SYSTEM currency | **Taşınmadı** |
| `style.css` monolith | **Taşınmadı** — `packages/ui/css/shell.css` modüler |

**Sonuç:** V2'den yanlış kod taşıması **görülmüyor**. V2 yalnızca spec ve davranış referansı olarak kullanılmış.

---

## 7. Gate 2C'ye devam etmeli mi?

**Evet**

**Gerekçe:**

- Gate 2B.7D (matrix edit UI) tamamlandı.
- Gate 2B.7E dokümantasyon/i18n temizliği tamamlandı.
- Registry toggle için güvenlik planı (`gate2b7-admin-mutation-safety-plan.md` Gate 2C bölümü) hazır.

**Önerilen sıra:** Gate 2C.1 (registry safety) → 2C.2 (dry-run) → 2C.3 (toggle UI)

---

## 8. Gate 2C'ye başlamadan önce düzeltilmesi gereken bir şey var mı?

**Zorunlu kod düzeltmesi yok.**

**Kalan (bloklayıcı değil):**

1. `docs/v3-spec/` full snapshot kopyası (non-blocking documentation item).
2. Dev server'ın güncel süreç olduğunun doğrulanması (operasyonel — README'de notlandı).
3. Gate 0 nihai USER FINAL APPROVAL (süreç riski).

---

## 9. Önerilen aksiyon

**Devam** — Gate 2C Registry Toggle (safety → dry-run → UI)

**Ertele:** Full spec snapshot (isteğe bağlı, non-blocking)

---

## 10. (Eski §7–9) Gate 2B.7D devam — ARŞİV

<details>
<summary>Gate 2B.7C sonrası orijinal 7D önerisi (tamamlandı)</summary>

Gate 2B.7D tamamlandı (PASS). Matrix edit UI: dry-run preview → confirmation → commit.

</details>

---

## 11. Detaylı uyum matrisi (12 kontrol başlığı)

### 10.1 V2 kod kopyalama yasağı — **UYUMLU**

- V3 `backend/services/` yalnızca V3 servisleri (`userAdminService`, `mutationSafetyService`, `permissionCommitService`, vb.).
- `frontend/public` yalnızca login, change-password, admin shell.
- Gate checklist'lerinde V2 kopyası yok maddesi işaretli.

### 10.2 Gate sistemi — **UYUMLU**

| Gate | PASS | Checklist | Test |
|------|------|-----------|------|
| Gate 1 | ✓ | `gate1-acceptance-checklist.md` | Manuel + migrate/seed |
| Gate 2A | ✓ | `gate2a-acceptance-checklist.md` | `test:gate2a-*` |
| Gate 2B.1–2B.6 | ✓ | `gate2b-acceptance-checklist.md` | `test:gate2b-*` |
| Gate 2B.7A–2B.7D | ✓ | Aynı checklist | `test:gate2b7-*` |

Zamana değil kabul kriterlerine göre ilerleme belgelenmiş.

### 10.3 Permission / Role / Position — **UYUMLU**

| Prensip | Durum |
|---------|--------|
| super_admin bypass | ✓ `permissionResolver.js` |
| Role ana kaynak | ✓ |
| Position entegrasyonu | ✓ `employees.position_id` |
| user_permissions | ✓ Resolver'da; admin UI yok (henüz) |
| view / manage ayrımı | ✓ |
| LAST_SUPER_ADMIN / self-lockout | ✓ `mutationSafetyService` + testler |

### 10.4 Registry — **UYUMLU** (toggle hariç)

| Prensip | Durum |
|---------|--------|
| module/page/card/action | ✓ |
| /api/nav filtreli | ✓ |
| Pasif modül 403 | ✓ `MODULE_INACTIVE` |
| core/admin kilit planı | ✓ `gate2b7-admin-mutation-safety-plan.md` |
| Registry toggle | **HENÜZ BAŞLAMADI** (doğru) |

### 10.5 Admin panel — **UYUMLU**

- Süper Yönetim ≠ Admin ayrımı korunuyor (`super_admin` slug, ayrı koruma kuralları).
- Admin panel sistem kontrol merkezi yönünde: kullanıcı, rol, pozisyon, permission, registry read, migration, activity log.
- İş modülü yönetimi yok.

### 10.6 i18n / country / currency — **KISMİ UYUMLU**

| Prensip | Durum |
|---------|--------|
| TR/EN/RU/UZ | ✓ Admin ana alanlar |
| Hardcoded UZS/USD app kodu | ✓ Yok (yalnızca `country_profiles` seed — spec uygun) |
| Currency modül erken girişi | ✓ Yok |
| `formatMoney` / Money VO | **HENÜZ BAŞLAMADI** (altyapı) |

### 10.7 UI prensipleri — **UYUMLU**

- Light corporate ERP shell, `@factoryos/ui`, compact cards.
- Hero/landing/glass sapması yok.
- Sidebar gradient token düzeyinde — UI freeze ile uyumlu.
- Responsive breakpoint'ler mevcut.

### 10.8 Migration — **UYUMLU**

- Checksum + drift detection (`CHECKSUM_DRIFT`).
- Fail-stop on error.
- Idempotent skip.
- `core_0001`–`core_0007` tutarlı prefix.

### 10.9 Audit / güvenlik — **UYUMLU**

Tüm belirtilen event'ler uygulanmış ve test edilmiş:

- `USER_CREATED`, `USER_UPDATED`, `USER_STATUS_CHANGED`
- `USER_PASSWORD_RESET`, `USER_PASSWORD_CHANGED`
- `ROLE_PERMISSIONS_UPDATED`, `POSITION_PERMISSIONS_UPDATED`
- `PERMISSION_MUTATION_BLOCKED`

Password/hash response ve audit'te yok (test doğrulamalı).

### 10.10 V2 carry/drop — **UYUMLU**

Carry: permission modeli, admin ihtiyacı, registry fikri — davranış olarak korunmuş.  
Drop: patch zinciri, monolith CSS, V2 servis kopyası, frontend permission-only — taşınmamış.

### 10.11 Kapsam dışı ihlal — **UYUMLU (ihlal yok)**

HR/Stok/Satınalma/Finans/workflow/registry toggle UI/approval matrix — kod tabanında yok veya bilinçli ertelenmiş.

### 10.12 Mevcut risk özeti

| Madde | Sınıf |
|-------|--------|
| Spec snapshot V3'te eksik | NON-BLOCKING |
| ~~README güncel değil~~ | **Giderildi (2B.7E)** |
| ~~Tablo i18n eksik~~ | **Giderildi (2B.7E)** |
| Gate 0 nihai onay bekliyor | RİSK |
| Port 3001 stale process | RİSK |
| Geri kalan core admin hattı | UYUMLU |

---

## 11. Sonuç özeti

FactoryOS V3, Gate 0'dan Gate 2B.7D'ye kadar **planlanan admin/permission/registry çizgisinde** ilerlemiştir. Gate 2B.7E ile dokümantasyon ve tablo i18n borçları giderildi. V2 teknik borcu taşınmamıştır.

**ŞARTLI PASS** — full spec snapshot (non-blocking) ve Gate 0 nihai onay süreci dışında spec sapması yoktur.

**Önerilen sonraki adım:** Gate 2C Registry Toggle.
