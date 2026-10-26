# Gate 2B.7 Ön Hazırlık — Admin Mutasyon Güvenlik Kilitleri Planı

**Proje:** `F:\FactoryOS-V3`  
**Tarih:** 2026-06-18  
**Önkoşul:** Gate 2B ara kapanış PASS ([gate2b-interim-pass-report.md](./gate2b-interim-pass-report.md))  
**Durum:** Planlama — kod/migration/endpoint yok

**İlgili belgeler:**

- [gate2b-acceptance-checklist.md](./gate2b-acceptance-checklist.md)
- [gate2b-interim-pass-report.md](./gate2b-interim-pass-report.md)
- [gate2b-user-role-registry-management-plan.md](./gate2b-user-role-registry-management-plan.md)
- [gate2a-pass-report.md](./gate2a-pass-report.md)

---

## 1. Amaç

Permission matrix düzenleme ve registry toggle gibi **riskli admin mutasyonlarına** başlamadan önce, sistemi kilitlemeyecek ortak güvenlik kurallarını tanımlamak.

Bu plan şunları hedefler:

- Admin panelin yanlışlıkla kilitlenmesini önlemek
- Permission düzenleme, rol/pozisyon matrix mutasyonları ve registry toggle için **ortak kural seti** oluşturmak
- **Dry-run / preview**, **confirmation**, **audit log** ve **rollback** standartlarını kodlamadan önce sabitlemek
- Gate 2B.7 (permission mutasyon) ve Gate 2C (registry toggle) için teknik fazları sıralamak

**Bu belge uygulama değildir.** Yalnızca tasarım, kural seti ve test planı içerir.

---

## 2. Kapsam içi

| Alan | İçerik |
|------|--------|
| Rol permission mutasyonu | Güvenlik kuralları, dry-run, confirmation, audit |
| Pozisyon permission mutasyonu | Aynı kurallar; pozisyon → kullanıcı etki analizi |
| Registry module/page toggle | `is_active` / `is_visible` güvenlik kuralları |
| Son aktif super_admin | Mevcut `LAST_SUPER_ADMIN` genişletmesi |
| Admin / core modül kilidi | `erp_modules` ve kritik `erp_pages` koruması |
| Dry-run / preview | Mutasyon öncesi etki raporu |
| Confirmation | Zorunlu onay metni + reason |
| Audit log | Standart event adları ve payload şeması |
| Rollback test stratejisi | Gate 2A `test:gate2a-module-guard` örüntüsü |

### Mevcut altyapı (referans)

Gate 2B'de halihazırda uygulanan korumalar bu planın temelini oluşturur:

| Mevcut koruma | Konum | Not |
|---------------|-------|-----|
| `LAST_SUPER_ADMIN` | `userAdminService.js` | Son aktif super_admin status/role değişimi engellenir |
| `CANNOT_DISABLE_SELF` | `userAdminService.js` | Admin kendi hesabını pasifleştiremez |
| `CANNOT_RESET_OWN_PASSWORD` | `userAdminService.js` | Admin kendi şifresini resetleyemez |
| `MODULE_INACTIVE` | module guard | Pasif modül API → 403 |
| Activity log | `activityLogService.js` | `USER_*` event'leri; metadata JSON |
| Module guard rollback test | `test-gate2a-module-guard.js` | `backup` + `finally` restore |

---

## 3. Kapsam dışı

- Gerçek permission düzenleme endpoint'i
- Gerçek registry toggle endpoint'i
- Rol / pozisyon CRUD
- HR / Stok / Satınalma / Finans modülleri
- V2 dosyaları, V2 veritabanı, V2'den kod taşıma
- DB migration (bu aşamada)

---

## 4. Ortak güvenlik kuralları

Tüm riskli mutasyonlar (permission ve registry) aşağıdaki kurallardan **geçmeden** uygulanamaz. Servis katmanında merkezi bir `mutationSafetyService` (veya eşdeğeri) bu kuralları tek noktadan uygulamalıdır.

### A) Son aktif super_admin korunmalı

**Kural A1 — En az bir aktif super_admin**

- Sistemde `roles.slug = 'super_admin'` ve `users.is_active = 1` olan en az bir kullanıcı kalmalıdır.
- Mevcut `countActiveSuperAdmins()` ve `LAST_SUPER_ADMIN` hatası genişletilmeli; yalnızca kullanıcı status/role değil, **permission mutasyonları** da bu sayımı etkilemeli.

**Kural A2 — super_admin rolünün kritik izinleri silinemez**

- `super_admin` rolünden [kritik permission listesi](#e-kritik-permission-listesi) tamamen kaldırılamaz.
- `super_admin` rolü hedeflenen bir permission mutasyonunda, sonuç kümesi kritik izinleri içermiyorsa → `PERMISSION_MUTATION_BLOCKED` (403).

**Kural A3 — Son aktif super_admin'in erişimi kaybettirilemez**

- Son aktif super_admin kullanıcısının etkin permission kümesi, admin paneline ve permission yönetimine erişimini kaybettirecek şekilde değiştirilemez.
- İlgili kullanıcı pasifleştirilemez / super_admin rolünden çıkarılamaz (mevcut davranış).

### B) core modülü kapatılamaz

**Kural B1 — `core` modül `is_active=0` yapılamaz**

- `erp_modules.module_key = 'core'` için `is_active` false'a çekilemez.
- API yanıtı: `REGISTRY_TOGGLE_BLOCKED`, HTTP 403.

**Kural B2 — `core` görünürlük**

- `core` için `is_visible=false` teknik olarak mümkün olsa da **önerilen politika: kilitli kalsın** (`is_visible` değiştirilemez).
- Gerekçe: `core.home.view` ve platform kabuğu tüm modüllerin üst katmanıdır; görünürlük kapatma nav ve login sonrası yönlendirmeyi bozabilir.

### C) admin modülü tamamen kilitlenemez

**Kural C1 — `admin` modül `is_active=0` yapılamaz**

- `erp_modules.module_key = 'admin'` için `is_active=false` engellenir.
- İstisna (gelecek): yalnızca özel **bakım modu** bayrağı + CLI onayı ile; Gate 2C kapsamında değil, ayrı operasyon prosedürü.

**Kural C2 — Kritik admin sayfaları kapatılamaz**

- `erp_pages.page_key = 'admin.hub'` için `is_visible=false` engellenir.
- Admin modülündeki diğer sayfalar için: tüm admin sayfalarının görünürlüğü aynı anda kapatılamaz (en az bir admin hub / users erişim yolu açık kalmalı).

**Kural C3 — Pasif admin = kilit**

- `admin` modülü pasif olursa `/api/admin/*` → `MODULE_INACTIVE` (Gate 2A doğrulandı). Bu nedenle toggle API'si pasifleştirmeye izin vermemelidir.

### D) Kullanıcının kendi erişimini yok etme koruması

**Kural D1 — Actor self-lockout**

- İşlemi yapan admin (`actorUserId`), mutasyon sonrası kendi etkin permission kümesinde şunları kaybedecekse işlem **bloklanır**:
  - `admin.permissions.manage` (permission düzenleme yetkisi)
  - `admin.registry.manage` (registry toggle yetkisi)
  - `module.admin` veya `admin.hub.view` (admin modülüne giriş)

**Kural D2 — Zorunlu dry-run uyarısı**

- Self-lockout riski olan (ama politika ile izin verilen edge case) senaryolarda bile dry-run çıktısında `selfLockoutRisk: true` bayrağı ve confirmation zorunludur. Varsayılan politika: **blokla**.

**Kural D3 — Mevcut self-korumalar**

- `CANNOT_DISABLE_SELF`, `CANNOT_RESET_OWN_PASSWORD` korunur; permission/registry mutasyonlarına ek katman olarak uygulanır.

### E) Kritik permission listesi

Aşağıdaki izinler **sistem kritik** kabul edilir. Tamamen kaldırılması veya tüm aktif admin rollerinden/pozisyonlarından silinmesi engellenir.

| Permission key | Açıklama | Koruma nedeni |
|----------------|----------|---------------|
| `module.core` | Çekirdek modül kapısı | Platform erişimi |
| `core.home.view` | Ana sayfa | Login sonrası varsayılan hub |
| `module.admin` | Admin modül kapısı | Admin panel girişi |
| `admin.users.view` | Kullanıcı listesi | Admin operasyonu |
| `admin.users.manage` | Kullanıcı yönetimi | Son super_admin koruması |
| `admin.permissions.view` | İzin görüntüleme | Matrix ve katalog |
| `admin.registry.view` | Registry görüntüleme | Modül/sayfa listesi |
| `admin.migrations.view` | Migration paneli | Şema yönetimi görünürlüğü |

**Ek not (uygulama fazında):**

- `admin.permissions.manage` — permission mutasyonu yapabilmek için gerekli; super_admin'den kaldırılamaz.
- `admin.hub.view` — admin ana sayfa; sayfa düzeyinde `admin.hub` ile birlikte korunmalı.
- `admin.registry.manage` — registry toggle için gerekli; super_admin'den kaldırılamaz.

**Koruma algoritması (özet):**

```
1. Mutasyon sonrası super_admin rol permission kümesi ∩ CRITICAL_PERMISSIONS == CRITICAL_PERMISSIONS (super_admin için tam küme veya politika tanımlı alt küme)
2. Aktif tüm admin kullanıcıların birleşik etkin izinleri CRITICAL_PERMISSIONS'ın her birini en az bir kullanıcıda barındırmalı
3. Hedef rol super_admin ise: çıkarılacak izinler ∩ CRITICAL_PERMISSIONS → boş olmalı
```

### F) Dry-run / preview

Riskli mutasyonlar önce **dry-run** modunda çalıştırılabilmelidir. Dry-run DB'ye yazmaz; yalnızca analiz döner.

**Önerilen API şekli (plan — henüz uygulanmadı):**

| Mutasyon tipi | Dry-run endpoint (plan) |
|---------------|-------------------------|
| Rol permission | `POST /api/admin/roles/:id/permissions/dry-run` |
| Pozisyon permission | `POST /api/admin/positions/:id/permissions/dry-run` |
| Modül toggle | `POST /api/admin/registry/modules/:key/dry-run` |
| Sayfa görünürlük | `POST /api/admin/registry/pages/:key/dry-run` |

**Dry-run yanıt şeması (öneri):**

```json
{
  "ok": true,
  "dryRun": true,
  "dryRunResultId": "uuid-v4",
  "mutationType": "ROLE_PERMISSIONS_UPDATE",
  "allowed": false,
  "blockReason": "PERMISSION_MUTATION_BLOCKED",
  "blockMessage": "Kritik izin admin.users.manage kaldırılamaz",
  "impact": {
    "affectedRoles": [{ "id": 1, "slug": "super_admin", "name": "..." }],
    "affectedPositions": [],
    "affectedUserCount": 1,
    "lockoutRisk": true,
    "selfLockoutRisk": false,
    "navChanges": [{ "moduleKey": "admin", "visible": true }],
    "apiAccessPreview": [
      { "endpoint": "GET /api/admin/users", "expectedStatus": 200 }
    ],
    "removedCriticalPermissions": ["admin.users.manage"],
    "addedPermissions": [],
    "removedPermissions": ["admin.users.manage"]
  }
}
```

**Dry-run kuralları:**

- `dryRunResultId` TTL ile saklanabilir (ör. 5 dk); confirmation isteğinde referans verilir.
- `allowed: false` ise gerçek mutasyon endpoint'i aynı payload ile 403 döner.
- `lockoutRisk: true` ise UI kırmızı uyarı gösterir; confirmation metni zorunlu.

### G) Confirmation

Riskli mutasyonlarda (dry-run `allowed: true` olsa bile) confirmation zorunludur.

**İstek gövdesi alanları (öneri):**

| Alan | Zorunlu | Açıklama |
|------|---------|----------|
| `confirmText` | Evet | Tam eşleşme: `"ONAYLIYORUM"` |
| `reason` | Evet | Min 10 karakter; audit'e yazılır |
| `dryRunResultId` | Evet (dry-run sonrası) | Dry-run ile tutarlılık kontrolü |
| `expectedChecksum` | Önerilen | Payload hash; dry-run ile aynı mı |

**Sunucu doğrulaması:**

- `confirmText !== 'ONAYLIYORUM'` → 400 `CONFIRMATION_REQUIRED`
- `reason` boş / kısa → 400 `REASON_REQUIRED`
- `dryRunResultId` geçersiz / süresi dolmuş → 400 `DRY_RUN_EXPIRED`
- Dry-run `allowed: false` iken gerçek mutasyon → 403 `PERMISSION_MUTATION_BLOCKED` veya `REGISTRY_TOGGLE_BLOCKED`

**Kayıt:**

- `actorUserId` — JWT/session'dan
- `timestamp` — sunucu UTC
- İstemci IP — `activity_logs.ip_address`

### H) Audit log

Tüm riskli mutasyonlarda ve **engellenen** denemelerde `activityLogService.logActivity` çağrılır.

**Zorunlu event adları:**

| Event | Ne zaman |
|-------|----------|
| `ROLE_PERMISSIONS_UPDATED` | Rol izinleri başarıyla güncellendi |
| `POSITION_PERMISSIONS_UPDATED` | Pozisyon izinleri başarıyla güncellendi |
| `MODULE_STATUS_CHANGED` | Modül `is_active` / `is_visible` değişti |
| `PAGE_VISIBILITY_CHANGED` | Sayfa `is_visible` değişti |
| `REGISTRY_TOGGLE_BLOCKED` | Registry kuralı nedeniyle engellendi |
| `PERMISSION_MUTATION_BLOCKED` | Permission kuralı nedeniyle engellendi |

**Metadata payload şeması (öneri):**

```json
{
  "actorUserId": 1,
  "targetType": "role",
  "targetId": 2,
  "changedFields": ["permissionKeys"],
  "before": { "permissionKeys": ["admin.users.view", "..."] },
  "after": { "permissionKeys": ["admin.users.view"] },
  "reason": "Test rolü daraltma",
  "dryRunResultId": "uuid-v4",
  "blockReason": null,
  "checksum": "sha256..."
}
```

**Kesinlikle metadata'da olmayacaklar:**

- `password`, `passwordHash`, `password_hash`
- Düz metin şifre veya bcrypt hash

**Engelleme audit'i:**

- Bloklanan istekler de loglanır (`REGISTRY_TOGGLE_BLOCKED` / `PERMISSION_MUTATION_BLOCKED`).
- `summary` alanı insan okunur kısa metin; detay `metadata`'da.

### I) Rollback stratejisi

Gate 2A `test-gate2a-module-guard.js` örüntüsü tüm mutasyon testleri için standarttır.

**Test script kuralları:**

1. **Yedekle** — mutasyon öncesi hedef kaydın tam durumu (permission listesi, `is_active`, `is_visible`).
2. **Geçici hedef kullan** — prod seed rollerini (`super_admin`, `viewer`) doğrudan bozma; `gate2_test_*` rolü/pozisyonu/modülü oluştur.
3. **Mutasyonu uygula** — API veya kontrollü SQL (yalnızca test ortamı).
4. **Doğrula** — beklenen 200/403, nav, audit log.
5. **finally ile geri yükle** — hata olsa bile restore dene.
6. **Geri yükleme hatası** — `GERİ YÜKLEME HATASI` logla; `process.exit(1)`.

**Yedeklenecek veri örnekleri:**

| Test tipi | Yedek |
|-----------|-------|
| Rol permission | `role_permissions` satırları veya `permissionKeys[]` |
| Pozisyon permission | `position_permissions` satırları |
| Modül toggle | `erp_modules.is_active`, `is_visible` |
| Sayfa toggle | `erp_pages.is_visible` |

**Önerilen test script adları (gelecek):**

- `npm run test:gate2b7-permission-mutation-safety`
- `npm run test:gate2c-registry-toggle-safety`

---

## 5. Gate 2B.7 ve Gate 2C — önerilen teknik fazlar

### Permission mutasyon hattı (Gate 2B.7)

| Faz | Ad | Çıktı | Endpoint |
|-----|-----|-------|----------|
| **2B.7A** | Rol/Pozisyon permission mutation safety servis tasarımı | `mutationSafetyService` + kritik izin kontrolleri | Yok |
| **2B.7B** | Read-only matrix üzerinden dry-run endpoint | `permissionDryRunService` + dry-run API | **Uygulandı:** `POST /api/admin/roles/:id/permissions/dry-run`, `POST /api/admin/positions/:id/permissions/dry-run` |
| **2B.7C** | Gerçek permission update endpoint'leri | `permissionCommitService` + transaction + audit | **Uygulandı:** `PUT /api/admin/roles/:id/permissions`, `PUT /api/admin/positions/:id/permissions` |

**2B.7A servis sorumlulukları:**

- `validateRolePermissionMutation(actorUserId, roleId, nextPermissionKeys)`
- `validatePositionPermissionMutation(actorUserId, positionId, nextPermissionKeys)`
- `computeEffectiveUsers(roleId | positionId)` — etkilenen kullanıcı sayısı
- `detectLockoutRisk(before, after)` — kritik izin ve super_admin analizi

**2B.7B → 2B.7C akışı:**

```
UI matrix checkbox değişikliği
  → dry-run API (preview drawer)
  → kullanıcı reason + ONAYLIYORUM
  → commit API (dryRunResultId ile)
  → audit log
  → matrix yenile
```

### Gate 2B.7B uygulama kararları (PASS — 2026-06-18)

| Karar | Değer |
|-------|--------|
| Endpoint'ler | `POST /api/admin/roles/:id/permissions/dry-run`, `POST /api/admin/positions/:id/permissions/dry-run` |
| Permission | `admin.permissions.view` |
| Servis | `permissionDryRunService.js` → `mutationSafetyService` |
| `dryRunResultId` | SHA-256 tabanlı `dr_*` (DB'ye yazılmıyor; TTL 5 dk `expiresAt`) |
| Audit | Dry-run aşamasında kalıcı log **yok** — `PERMISSION_MUTATION_DRY_RUN` Gate 2B.7C commit ile finalize |
| DB yazımı | Yok — `role_permissions` / `position_permissions` değişmez |
| Test | `npm run test:gate2b7-permission-dry-run` |
| UI | Matrix salt okunur; yalnızca “Dry-run API hazır” bilgi notu |

### Gate 2B.7C uygulama kararları (PASS — 2026-06-18)

| Karar | Değer |
|-------|--------|
| Endpoint'ler | `PUT /api/admin/roles/:id/permissions`, `PUT /api/admin/positions/:id/permissions` |
| Permission | `admin.permissions.manage` |
| Servis | `permissionCommitService.js` → safety re-check → `withTransaction` |
| Confirmation | `confirmText: ONAYLIYORUM`, `reason` min 10 karakter (commit anında zorunlu) |
| Blocked commit | 403 `PERMISSION_MUTATION_BLOCKED` + audit; DB değişmez |
| Success audit | `ROLE_PERMISSIONS_UPDATED`, `POSITION_PERMISSIONS_UPDATED` |
| Blocked audit | `PERMISSION_MUTATION_BLOCKED` |
| `dryRunResultId` | Body'de opsiyonel; güvenlik commit anında yeniden değerlendirilir |
| Test | `npm run test:gate2b7-permission-commit` (full table restore) |
| UI | Matrix disabled; “Commit API hazır” notu; tam edit UI → Gate 2B.7D |

### Gate 2B.7D uygulama kararları (Matrix Edit UI)

| Karar | Değer |
|-------|--------|
| Dosya | `frontend/public/admin.html`, `packages/ui/css/shell.css` |
| Akış | Edit mode → checkbox değişikliği → **Ön İzle** (dry-run POST) → sonuç paneli → **Kaydet** → confirmation modal (`reason` + `ONAYLIYORUM`) → commit PUT |
| Permission | Görüntüleme: `admin.permissions.view`; düzenleme toolbar: `admin.permissions.manage` (`data-perm`) |
| Edit kapsamı | Rol ve pozisyon matrisleri ayrı; aynı anda yalnızca biri edit modunda |
| Checkbox | Varsayılan disabled; edit modunda ilgili bölümde aktif |
| Dry-run zorunlu | `btnRoleSave` / `btnPositionSave` yalnızca `allowed=true` dry-run sonrası aktif |
| `allowed=false` | Kaydet pasif; modal commit engeli; API commit 403 |
| Satır geçişi | Kaydedilmemiş değişiklik varsa confirm ile iptal veya devam |
| Cancel | Toolbar “İptal” / “Düzenlemeden Çık” → draft temizle + matrix reload |
| Commit body | `{ permissionKeys, reason, confirmText: "ONAYLIYORUM", dryRunResultId }` |
| i18n | TR/EN/RU/UZ — `admin.permissions.edit_mode`, `preview_changes`, `confirm_title`, vb. |
| Test | `npm run test:gate2b7-matrix-edit-ui` (API + admin.html grep + restore) |

**UI akış diyagramı:**

```
[Salt okunur matrix]
       ↓ Düzenleme Modu (manage)
[Checkbox aktif — tek bölüm]
       ↓ Değişiklik
[Ön İzle] → POST .../dry-run
       ↓ allowed=true
[Kaydet] → Modal (reason + ONAYLIYORUM)
       ↓
PUT .../permissions → matrix reload
```

### Registry toggle hattı (Gate 2C)

| Faz | Ad | Çıktı | Endpoint |
|-----|-----|-------|----------|
| **2C.1** | Registry toggle safety servis tasarımı | `registrySafetyService` — core/admin kilidi | Yok |
| **2C.2** | Registry toggle dry-run endpoint | Modül/sayfa etki önizlemesi | Plan: `POST .../dry-run` |
| **2C.3** | Registry toggle UI | Admin registry tablosunda toggle + onay modal | `admin.registry.manage` |

**2C.1 servis sorumlulukları:**

- `validateModuleToggle(actorUserId, moduleKey, { isActive, isVisible })`
- `validatePageVisibilityToggle(actorUserId, pageKey, isVisible)`
- `previewNavImpact(moduleKey, isActive, isVisible)`
- `previewApiImpact(moduleKey)` — `MODULE_INACTIVE` simülasyonu

---

## 6. Test planı

### Permission mutation testleri

| # | Senaryo | Beklenen | Rollback |
|---|---------|----------|----------|
| P1 | super_admin rolünden kritik izinlerin tamamını kaldırma denemesi | 403 `PERMISSION_MUTATION_BLOCKED` + audit | N/A (yazılmadı) |
| P2 | Geçici test rolüne `admin.users.manage` ekleme (permission_tester) | Dry-run `allowed: true`; commit 200; viewer hâlâ 403 | Rol permission yedeği |
| P3 | Son aktif super_admin'in rolünü viewer yapma (user update) | 403 `LAST_SUPER_ADMIN` (mevcut) | N/A |
| P4 | Actor kendi rolünden `admin.permissions.manage` kaldırma | 403 `PERMISSION_MUTATION_BLOCKED` veya `selfLockoutRisk` | Rol yedeği |
| P5 | Başarılı mutasyon sonrası audit | `ROLE_PERMISSIONS_UPDATED` + metadata before/after | — |
| P6 | Dry-run `allowed: false` iken commit | 403, DB değişmez | — |
| P7 | Confirmation olmadan commit | 400 `CONFIRMATION_REQUIRED` | — |
| P8 | Script hata verse bile finally restore | Önceki `permissionKeys` aynı | Zorunlu |

### Registry toggle testleri

| # | Senaryo | Beklenen | Rollback |
|---|---------|----------|----------|
| R1 | `core` modül `is_active=0` | 403 `REGISTRY_TOGGLE_BLOCKED` + audit | N/A |
| R2 | `admin` modül `is_active=0` | 403 `REGISTRY_TOGGLE_BLOCKED` + audit | N/A |
| R3 | `admin.hub` sayfa `is_visible=false` | 403 `REGISTRY_TOGGLE_BLOCKED` | N/A |
| R4 | HR modülü (geçici) pasif — nav | `/api/nav`'da HR yok | `erp_modules` yedeği |
| R5 | Pasif modül API | 403 `MODULE_INACTIVE` (Gate 2A regresyon) | Modül yedeği |
| R6 | Başarılı (izin verilen) modül toggle | `MODULE_STATUS_CHANGED` audit | `finally` restore |
| R7 | Script hata verse bile finally restore | `is_active`/`is_visible` eski hal | Zorunlu |

**Test önkoşulları (her koşu):**

```bash
npm run db:migrate
npm run db:seed
npm run modules:register
npm run seed:gate2a-test-users
```

**Regresyon (her Gate 2B.7 / 2C fazı sonrası):**

- `npm run test:gate2a-module-guard`
- `npm run test:gate2a-permissions`
- `npm run test:gate2b-permission-matrix`

---

## 7. Gate 2B.7 vs Gate 2C — risk ayrımı

| Boyut | Gate 2B.7 — Permission mutasyon | Gate 2C — Registry toggle |
|-------|-----------------------------------|---------------------------|
| **Kilitlenme mekanizması** | İzin kaybı → API 403 (`PermissionGate`) | Modül pasif → `MODULE_INACTIVE` |
| **Etki yüzeyi** | Rol/pozisyon → tüm bağlı kullanıcılar | Tüm modül + sayfa + nav |
| **Mevcut UI** | Read-only matrix (2B.6) hazır | Registry read-only liste (2A) hazır |
| **Mevcut koruma** | `LAST_SUPER_ADMIN` (kullanıcı) | Module guard test (geçici SQL) |
| **Kritik kilit** | Kritik permission listesi | core/admin modül + admin.hub sayfa |
| **Dry-run çıktısı** | Etkilenen kullanıcı sayısı, izin diff | Nav değişimi, MODULE_INACTIVE önizleme |
| **Öncelik** | Kullanıcı yönetimi hattının devamı | Operasyonel modül yönetimi |

Her iki hat da aynı **confirmation + audit + rollback** standartlarını paylaşır; güvenlik servisi ortak modülde toplanmalıdır.

---

## 8. Karar önerisi

### Seçenek 1 — Önce Gate 2B.7: permission mutation güvenlikli düzenleme

- 2B.7A → 2B.7B → 2B.7C sırası
- Matrix UI doğrudan genişletilir
- Permission hattı tamamlanır

### Seçenek 2 — Önce Gate 2C: registry toggle safety + dry-run

- 2C.1 → 2C.2 → 2C.3 sırası
- Modül operasyonları öne alınır
- Permission mutasyonu bekler

### Önerilen karar

**Önce Gate 2B.7A / 2B.7B** ile permission mutation safety ve dry-run uygulanmalıdır.

Gerekçe:

1. Kullanıcı / rol / pozisyon / permission görüntüleme hattı (2B.1–2B.6) tamamlandı; doğal devam 2B.7.
2. Read-only matrix UI dry-run preview için hazır.
3. Registry toggle (Gate 2C) aynı güvenlik iskeletini kullanır; 2B.7A'da oluşturulan `mutationSafetyService` 2C.1'e temel olur.

**Önerilen sıra:**

```
2B.7A (safety servis) → 2B.7B (permission dry-run) → 2B.7C (permission commit)
        ↓
2C.1 (registry safety) → 2C.2 (registry dry-run) → 2C.3 (registry UI)
```

---

## 9. Kesinlikle yapma (bu plan aşamasında)

- Yeni mutasyon endpoint'i yazma
- DB migration yazma
- Permission mutasyonu yapma
- Registry toggle yapma
- Rol / pozisyon CRUD
- HR / Stok / Satınalma / Finans modüllerine girme
- V2 dosyalarına, V2 veritabanına dokunma
- V2'den kod kopyalama

---

## 10. Sonraki adım (teknik)

**Gate 2B.7A:** `backend/services/mutationSafetyService.js` (veya eşdeğeri) tasarımını kodla — yalnızca saf fonksiyonlar + unit test; HTTP endpoint yok. Kritik permission listesi ve `LAST_SUPER_ADMIN` genişletmesi bu serviste merkezileştirilir.

**Kabul kriteri (2B.7A):**

- Tüm kurallar A–I fonksiyon seviyesinde test edilebilir
- Mevcut Gate 2B testleri regresyon PASS
- Yeni test: `test:gate2b7-permission-mutation-safety` (safety servis + mock; DB yazımı yok veya yalnızca geçici test rolü)
