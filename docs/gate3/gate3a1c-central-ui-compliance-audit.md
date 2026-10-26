# Gate 3A.1C — Central UI Spec Compliance Audit

**Faz:** Gate 3A.1C — Central UI Spec Compliance Audit (salt okunur)  
**Tarih:** 2026-06-18  
**Referans spec:** `Fabrika-ERP-V2/docs/v3-spec/01-central-ui-design-system.md` (UI-01…UI-60)  
**Destekleyici spec:** `02-admin-control-system.md`, `01-permission-role-position-blueprint.md`  
**Kod tabanı:** `F:\FactoryOS-V3` (V2 koduna dokunulmadı)

> **C3-REV2 (2026-06-22):** UI-31…UI-35 için Latin/Kiril ayrımı **iptal**. V3 resmi politika: [gate0-c3-rev2-cyrillic-allowed-policy.md](./gate0-c3-rev2-cyrillic-allowed-policy.md) · [01 V3 snapshot](../v3-spec/01-central-ui-design-system.md). Bu audit’teki “Latin zorunlu / Kiril red” ifadeleri **tarihsel**; uygulama backlog’u **UTF-8 Input Support + Field-Specific Validation Cleanup**.

---

## 1. Genel karar

**Central UI uyumu: ŞARTLI PASS**

Gate 0 UI-01…UI-60 kararlarının **çekirdek iskelet + admin operasyon** katmanında büyük ölçüde uygulandığı; ancak **AppShell profil menüsü, bildirimler, dashboard kur/widget yönetimi, UTF-8 alan validasyonu temizliği, favicon ve tam Gate 0 kapanışı** henüz tamamlanmadığı görülmüştür. Mevcut Gate 1/2A/2C/3A PASS raporları **fonksiyonel/regresyon** odaklıdır; Central UI spec’in tam 60 maddelik kapanışı ile birebir örtüşmez.

**Blokaj yok** — Gate 3A.2 Money Settings Edit veya Gate 3B HR Foundation için merkezi para altyapısı + Sistem Ayarları iskeleti yeterlidir. **Central UI tam PASS** için ayrı bir UI hizalama fazı (öneri: Gate 3A.1D veya Gate 3C UI Shell) gerekir.

---

## 2. Güçlü uyum alanları

| Alan | UI kriterleri | Kanıt |
|------|---------------|--------|
| Merkezi tasarım tokenları | UI-01, UI-21…23 | `packages/ui/css/tokens.css` — mockup `:root` değerleri (`--fos-primary`, sidebar, DM Sans) |
| Tek stylesheet / `.fos-*` | UI-01, UI-02 | `packages/ui/css/shell.css`; modül özel CSS yok |
| AppShell iskelet | UI-06 | `home.html`, `admin.html` — sidebar + topbar + main; `app-shell.js` |
| Sidebar collapse | UI-06 | `fos-nav-collapsed`, localStorage `fos_sidebar_collapsed` |
| i18n dilleri | UI-26, UI-27 (kısmen) | `tr/en/ru/uz`; `i18n.js` + `localStorage fos_locale` |
| Logout | UI-08 (kısmen) | `fosLogout` → `POST /api/auth/logout` — home + admin |
| Permission-gated nav | UI-13 | `/api/nav` + `permission-gate.js` |
| Registry modül görünürlük | UI-52 | Gate 2C registry toggle (dry-run → commit) |
| Sistem Ayarları yapısı | UI-55, ADM §2 | Gate 3A.1 — `panel-settings`: firma, ülke/para, kur notu, prefix, oturum/UI |
| Money foundation | UI-41, UI-44…46 | `money.js`, `STORAGE_DECIMALS=6`, admin read-only preview |
| Günlük yetki atama UX | UI-29 (assignment) | Gate 3A.1B — dikey checklist, `permission-labels.js` |
| Teknik matrix ikincil | — | Accordion kapalı, “Gelişmiş / teknik görünüm” |
| Tablo overflow | UI-18 | `.fos-table-wrap`, `.fos-matrix-wrap`, `.fos-registry-table-wrap` |
| Responsive dokümantasyon | UI-16 (kısmen) | `docs/gate2/gate2a-responsive-uat.md` — 1366/1024/768/390 admin PASS |
| Permission commit güvenliği | — | Gate 2B.7 dry-run / ONAYLIYORUM — spec ile uyumlu (backend) |
| Hardcoded para yasağı (kod) | UI-46 | `test-gate3a-money-foundation` — utility’de UZS/USD yok |

---

## 3. Kısmi uyum / eksik alanlar

| UI | Konu | Durum | Not |
|----|------|--------|-----|
| UI-07 | Sağ üst kullanıcı alanı | **KISMİ UYUMLU** | Avatar baş harf + süper admin badge; açılır **UserMenu** yok |
| UI-08 | Profil menüsü | **KISMİ UYUMLU** | Yalnızca düz “Çıkış” butonu; Profilim / Bildirimler menüde yok; şifre değiştir yalnızca `must_change_password` yönlendirmesi |
| UI-10 | Dil seçimi konumu | **KISMİ UYUMLU** | `fosLangSwitcher` topbar’da logout yanında — spec “profil çevresi” |
| UI-27 / UI-28 | Dil kalıcılığı | **KISMİ UYUMLU** | `localStorage` ile sayfalar arası kalıcı; DB `users.preferred_locale` okunmuyor / login sonrası senkron yok |
| UI-29 | Ham i18n key | **KISMİ UYUMLU** | Assignment checklist düzeldi; **İzin kataloğu** ve drawer listelerinde `p.key` ham görünür; matrix teknik görünümde kısa label |
| UI-30 | Tüm metinler i18n | **KISMİ UYUMLU** | Sidebar foot `FactoryOS V3` hardcoded; `footer.gate` Gate metni; KPI home’da `1` hardcoded kullanıcı |
| UI-04 / UI-05 | Mockup uyumu | **KISMİ UYUMLU** | Hub kartları `◆` emoji benzeri; mockup SVG gradient ikon + modül hub eksik |
| UI-11 | Modül kart yönetimi | **KISMİ UYUMLU** | Registry `is_visible` toggle var; kullanıcı bazlı dashboard kart tercihi yok |
| UI-14 | Boş dashboard | **KISMİ UYUMLU** | `nav.empty` var; home’da modül hub kart grid’i yok (yalnızca KPI) |
| UI-15 | Footer / copyright | **KISMİ UYUMLU** | Merkezi footer yok; sidebar’da gate notu |
| UI-16 | Responsive matris | **KISMİ UYUMLU** | Gate 2A UAT admin için PASS; home/login/1920 tam matris kaydı yok |
| UI-42 / UI-43 | UZS/USD format örnekleri | **KISMİ UYUMLU** | `Intl.NumberFormat`; locale’e bağlı; spec örnek string’leri (`1.000.000,00 UZS`) ayrı golden test yok |
| UI-55 | Ülke/para admin seçimi | **KISMİ UYUMLU** | Read-only Gate 3A; edit Gate 3A.2 bekliyor |
| UI-57 | Sistem logosu | **KISMİ UYUMLU** | `FO` metin kutusu — ayrı marka varlığı / favicon yok |
| UI-60 | Şirket logosu ayrımı | **KISMİ UYUMLU** | Settings’te placeholder; sistem `FO` ile karışmıyor |

---

## 4. Net sapmalar

| Dosya | UI kriteri | Neden sapma | Düzeltme önerisi |
|-------|------------|-------------|------------------|
| `packages/ui/js/app-shell.js`, `home.html`, `admin.html` | **UI-08** | Profil dropdown yok; menü maddeleri (Profilim, Şifre değiştir, Bildirimler) implement edilmemiş | `@factoryos/ui` UserMenu bileşeni; topbar’a entegre |
| `home.html`, `admin.html` | **UI-09** | Bildirim ikonu / `NotificationBell` yok | Placeholder bell + empty panel veya sonraki faz notu ile bilinçli erteleme dokümante |
| `packages/ui/js/i18n.js` | **UI-28** | `preferred_locale` API’den yüklenmiyor; yalnızca localStorage | Login/`/api/auth/me` sonrası locale senkronu |
| `frontend/public/admin.html` (`permissionsGrouped`, drawer listeler) | **UI-29** | İzin kataloğunda `perm_key` ana sütun olarak gösteriliyor | Katalogda da `getPermissionLabel()` + küçük teknik key |
| `frontend/public/admin.html` | **UI-03** | `style="margin-top:16px"` (3 kart) | `.fos-mt-16` utility veya BEM spacing sınıfı |
| `login.html`, `change-password.html` | **UI-03** | `style="width:100%;margin-top:8px"` butonlarda | `.fos-btn-block` sınıfı |
| `frontend/public/admin.html` (`renderHubCards`) | **UI-04**, mockup §0 | `◆` hub ikonu — emoji/SVG standardına aykırı | Modül başına stroke SVG + gradient kutu |
| `frontend/public/home.html` | **UI-11…12**, **UI-47** | Modül hub kartları ve kur badge yok | Dashboard hub + ExchangeRateBadge fazı |
| Tüm shell sayfaları | **UI-15** | Merkezi copyright footer yok | AppShell footer slot |

---

## 5. Henüz başlamayan ama Gate 0’da kabul edilmiş alanlar

| UI | Alan | Durum |
|----|------|--------|
| UI-09 | Bildirim / alarm ikonu + panel | **HENÜZ BAŞLAMADI** |
| UI-12 | Rapor kartları admin’den ekle/çıkar | **HENÜZ BAŞLAMADI** |
| UI-47 | Dashboard güncel kur gösterimi | **HENÜZ BAŞLAMADI** — **NON-BLOCKING** |
| UI-48 | Kur kaynağı admin ayarı | **HENÜZ BAŞLAMADI** — **NON-BLOCKING** |
| UI-49…51 | Kur bilgilendirme / işlem ayrımı (runtime) | **KISMİ** — admin’de metin notu var (`admin.settings.fx_policy_note`); FX runtime yok — **NON-BLOCKING** |
| UI-31…35 | C3-REV2 doküman KABUL — kodda Kiril/Latin ayrımı temizliği backlog | **Gate 3C** — UTF-8 Input Support + Field-Specific Validation Cleanup |
| UI-39 | PDF/rapor karakter | **HENÜZ BAŞLAMADI** (modül yok) — **NON-BLOCKING** |
| UI-53…54 | Dashboard kart / rapor görünürlük yönetimi | **HENÜZ BAŞLAMADI** |
| UI-56 | Şirket logosu upload | **HENÜZ BAŞLAMADI** — placeholder Gate 3A.1 |
| UI-58…59 | Favicon, masaüstü ikon | **HENÜZ BAŞLAMADI** |
| UI-53 (widget) | Ayrı dashboard widget yönetimi | **HENÜZ BAŞLAMADI** — registry toggle kısmi karşılık (UI-11) |
| User permission istisnaları | Blueprint §2 | **HENÜZ BAŞLAMADI** — UI’da “sonraki faz” notu mevcut (Gate 3A.1B) |

---

## 6. Gate 3A.1B Permission Assignment UX Redesign gerekli mi?

**Hayır** — checklist ve kod incelemesine göre **Gate 3A.1B tamamlanmış** (`permissionAssignmentPanel`, `permission-labels.js`, `test:gate3a1b-permission-assignment-ux` PASS). Bu audit fazı doğrulama amaçlıdır; ek 3A.1B geliştirme gerekmez.

Kalan UI-29 sapması **izin kataloğu** salt-okunur bölümündedir; isteğe bağlı **Gate 3A.1B.1** (katalog label hizalama) olarak planlanabilir — **NON-BLOCKING**.

---

## 7. Gate 3A.2 Money Settings Edit’e geçilebilir mi?

**Evet (Şartlı)**

**Gerekçe:**
- UI-41…46 para altyapısı hazır.
- Sistem Ayarları konumu Gate 3A.1 ile spec §2/§3 ile hizalı (read-only).
- Central UI tam PASS şart değil; money edit scope backend API + admin form — AppShell profil menüsünden bağımsız.

**Şart:** Gate 3A.2 kapsamında yalnızca ülke/para edit; logo upload, FX dashboard, UserMenu kapsam dışı bırakılmalı.

---

## 8. Önce düzeltilmesi gereken maddeler

Öncelik **BLOKAJ değil**; Central UI tam uyum ve kullanıcı deneyimi için:

1. **UI-08 / UI-07** — UserMenu (Profilim, Şifre değiştir, Çıkış; Bildirimler placeholder)
2. **UI-28** — `preferred_locale` ↔ `fos_locale` senkronu
3. **UI-29** — İzin kataloğunda ham `perm_key` kaldırma (assignment ile tutarlılık)
4. **UI-03** — Inline style temizliği (admin, login, change-password)
5. **UI-09** — Bildirim ikonu (en azından disabled/“yakında” ile spec görünürlüğü)

---

## 9. Önerilen düzeltme sırası

| Sıra | Faz önerisi | UI maddeleri | Tür |
|------|-------------|--------------|-----|
| 1 | Gate 3A.2 | UI-55 edit | Özellik (para ayarları) |
| 2 | Gate 3A.1D veya 3C.1 | UI-07…10, UI-08 | AppShell UserMenu + locale sync |
| 3 | Gate 3A.1B.1 (küçük) | UI-29 katalog | Label map kataloga |
| 4 | Gate 3C.2 | UI-03, UI-04 hub ikonları | CSS / mockup uyumu |
| 5 | Gate 3C.3 | UI-47…51 | Dashboard FX badge (read-only) |
| 6 | Gate 3C.4 | UI-11…12, UI-53 | Hub / rapor kart yönetimi |
| 7 | Gate 3C.5 | UI-31…35 | UTF-8 Input Support + Field-Specific Validation Cleanup (C3-REV2) |
| 8 | Gate 3C.6 | UI-56, UI-58…60 | Logo upload + favicon |

---

## Ek: Detaylı kontrol özeti (istenen 12 başlık)

### A) AppShell / Topbar / Profil

| Madde | Sonuç |
|-------|--------|
| UI-06 sabit layout | **UYUMLU** |
| UI-07 kullanıcı alanı | **KISMİ UYUMLU** |
| UI-08 profil menüsü içeriği | **SAPMA VAR** |
| UI-09 bildirim ikonu | **HENÜZ BAŞLAMADI** |
| UI-10 dil konumu | **KISMİ UYUMLU** |
| Logout | **UYUMLU** |
| Dil kalıcılığı | **KISMİ UYUMLU** (localStorage; server sync eksik) |

### B) i18n

| Madde | Sonuç |
|-------|--------|
| UI-26 Türkçe ana dil | **UYUMLU** |
| UI-27 kalıcı dil | **KISMİ UYUMLU** |
| UI-28 login sonrası | **KISMİ UYUMLU** |
| UI-29 ham key | **KISMİ UYUMLU** — katalog SAPMA; assignment UYUMLU |
| UI-30 tüm metinler | **KISMİ UYUMLU** |
| backup.manage ana label | **UYUMLU** (assignment); katalogda ham key **SAPMA** |

### C) Permission Assignment UX

| Madde | Sonuç |
|-------|--------|
| Dikey checklist birincil | **UYUMLU** (3A.1B) |
| Teknik key alt metin | **UYUMLU** (assignment) |
| Rol/pozisyon filtre | **UYUMLU** |
| User istisna sonraki faz | **UYUMLU** |
| Matrix kapalı teknik | **UYUMLU** |

### D) Sistem Ayarları

| Madde | Sonuç |
|-------|--------|
| Firma bilgileri altında | **UYUMLU** |
| Logo ayrımı | **KISMİ UYUMLU** (placeholder; upload yok) |
| Ülke/para altında | **UYUMLU** |
| Kur politikası notu | **UYUMLU** |
| Prefix placeholder | **UYUMLU** |
| Session/UI placeholder | **UYUMLU** |

### E) Para ve format

| Madde | Sonuç |
|-------|--------|
| UI-41 merkezi helper | **UYUMLU** |
| UI-42 UZS örnek | **KISMİ UYUMLU** |
| UI-43 USD örnek | **KISMİ UYUMLU** |
| UI-44 6 hane | **UYUMLU** |
| UI-45 2 hane ekran | **KISMİ UYUMLU** |
| UI-46 sembol/kod | **UYUMLU** (settings) |
| Hardcoded UZS/USD | **UYUMLU** (kodda yok) |

### F) Dashboard kur

| Madde | Sonuç |
|-------|--------|
| UI-47…51 | **HENÜZ BAŞLAMADI** / **NON-BLOCKING** (admin notu var) |

### G) Dashboard yönetimi

| Madde | Sonuç |
|-------|--------|
| UI-11 | **KISMİ UYUMLU** (registry) |
| UI-12 | **HENÜZ BAŞLAMADI** |
| UI-13 | **UYUMLU** |
| Widget yönetimi ayrı | **HENÜZ BAŞLAMADI** |

### H) Responsive

| Madde | Sonuç |
|-------|--------|
| UI-16 | **KISMİ UYUMLU** (Gate 2A UAT admin) |
| UI-18 | **UYUMLU** |
| UI-19…20 | **KISMİ UYUMLU** |
| Matrix mobil birincil değil | **UYUMLU** (3A.1/3A.1B) |

### I) UI/CSS standardı

| Madde | Sonuç |
|-------|--------|
| UI-01 | **UYUMLU** |
| UI-02 | **UYUMLU** |
| UI-03 | **SAPMA VAR** (sınırlı inline) |
| UI-21…25 | **KISMİ UYUMLU** |
| UI-22 modül renk | **UYUMLU** |

### J) Alfabe / UTF-8 (C3-REV2)

| Madde | Sonuç |
|-------|--------|
| UI-31…35 | **C3-REV2 KABUL** (doküman) — kod uygulaması **Gate 3C backlog** |

### K) Logo / marka

| Madde | Sonuç |
|-------|--------|
| Sistem vs şirket ayrımı | **KISMİ UYUMLU** |
| Upload | **HENÜZ BAŞLAMADI** |
| Aynı slot karışımı | **UYUMLU** (karışmıyor) |

### L) Gate raporları çelişkileri

| Konu | Bulgu |
|------|--------|
| Gate 1 responsive | Gate 1 “manuel UAT bekliyor”; Gate 2A “PASS” — **çelişki çözüldü** (2A UAT tamamlandı) |
| README | Gate 3A/3A.1/3A.1B güncel değil — **NON-BLOCKING** dokümantasyon drift |
| Spec alignment audit | Responsive **UYUMLU** demiş — admin odaklı; home/dashboard FX kapsam dışı |
| Gate 3A.1B | Checklist PASS — bu audit ile **uyumlu** |

---

## UI-01…UI-60 özet tablosu

| Aralık | UYUMLU | KISMİ | SAPMA | HENÜZ | NON-BLOCKING |
|--------|--------|-------|-------|-------|--------------|
| UI-01…05 | 2 | 3 | 1 | 0 | 0 |
| UI-06…10 | 1 | 2 | 1 | 1 | 0 |
| UI-11…15 | 1 | 2 | 0 | 2 | 0 |
| UI-16…20 | 1 | 3 | 0 | 0 | 0 |
| UI-21…25 | 3 | 2 | 0 | 0 | 0 |
| UI-26…30 | 1 | 4 | 0 | 0 | 0 |
| UI-31…35 | 0 | 0 | 0 | 5 | 0 |
| UI-36…40 | 2 | 2 | 0 | 1 | 0 |
| UI-41…46 | 3 | 3 | 0 | 0 | 0 |
| UI-47…51 | 0 | 0 | 0 | 0 | 5 |
| UI-52…56 | 1 | 1 | 0 | 4 | 0 |
| UI-57…60 | 0 | 2 | 0 | 2 | 0 |

*Not: Bir madde yalnızca bir sütunda sayılmıştır; öncelik en kötü duruma göre verilmiştir.*

---

## Referans dosyalar incelendi

- `Fabrika-ERP-V2/docs/v3-spec/01-central-ui-design-system.md`
- `Fabrika-ERP-V2/docs/v3-spec/02-admin-control-system.md`
- `Fabrika-ERP-V2/docs/v3-spec/01-permission-role-position-blueprint.md` (yapısal referans)
- `docs/gate1/gate1-pass-report.md`
- `docs/gate2/gate2a-pass-report.md`, `gate2a-responsive-uat.md`, `gate2c-pass-report.md`, `spec-alignment-audit-after-gate2b7c.md`
- `docs/gate3/gate3-acceptance-checklist.md`, `gate3a-money-foundation-plan.md`
- `README.md`
- `frontend/public/admin.html`, `home.html`, `login.html`
- `packages/ui/js/app-shell.js`, `i18n.js`, `permission-labels.js`, `money.js`
- `packages/ui/css/shell.css`, `tokens.css`
- `frontend/public/locales/{tr,en,ru,uz}.json`

---

**Audit hazırlayan:** Gate 3A.1C otomatik/kod inceleme  
**Sonraki adım önerisi:** Gate 3A.2 Money Settings Edit (şartlı onay) + Gate 3A.1D AppShell UserMenu planı
