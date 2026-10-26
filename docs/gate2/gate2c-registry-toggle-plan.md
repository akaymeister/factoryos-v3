# Gate 2C — Registry Toggle Plan

**Proje:** FactoryOS V3 (`F:\FactoryOS-V3`)  
**Önkoşul:** Gate 2B.7D/E PASS, permission mutation safety hattı tamamlandı  
**Amaç:** Registry modül/sayfa toggle işlemlerini admin paneli kilitlemeden, kontrollü şekilde yapılabilir hale getirmek.

---

## Faz özeti

| Faz | Ad | Çıktı | Endpoint | Durum |
|-----|-----|-------|----------|--------|
| **2C.1** | Registry toggle safety service | `registrySafetyService.js` | Yok | **PASS** |
| **2C.2** | Registry dry-run endpoint'leri | `registryDryRunService.js` | `POST .../toggle/dry-run` | **PASS** |
| **2C.3** | Registry commit endpoint'leri | `registryCommitService.js` | `PUT .../toggle` | **PASS** |
| **2C.4** | Registry toggle UI | Admin registry toggle + modal | — | **PASS** |

---

## Gate 2C.1 — Registry Safety Service (PASS)

**Dosya:** `backend/services/registrySafetyService.js`

### Korunan kayıtlar

| Tür | Anahtarlar |
|-----|------------|
| Modüller | `core`, `admin` |
| Sayfalar | `core.home` (alias: `home.hub`), `admin.hub` |
| Kartlar | `admin.card.registry` |
| Aksiyonlar | `admin.action.refresh` |

### Fonksiyonlar

| Fonksiyon | Açıklama |
|-----------|----------|
| `getProtectedRegistryKeys()` | Korunan modül/sayfa/kart/aksiyon listesi |
| `evaluateModuleToggle(input)` | Modül `is_active` / `is_visible` değişikliği güvenlik değerlendirmesi |
| `evaluatePageToggle(input)` | Sayfa `is_active` / `is_visible` değişikliği güvenlik değerlendirmesi |
| `validateRegistryConfirmation(input)` | `ONAYLIYORUM` + reason (min 10) doğrulama |
| `buildRegistryAuditPayload(input)` | Audit metadata (şifre/hash yok) |

### Kurallar

- `core` / `admin` modül `is_active=false` → **blocked**
- `core` / `admin` modül `is_visible=false` → **blocked**
- `admin.hub` / `core.home` sayfa kapatılamaz → **blocked**
- Actor admin/registry erişimini kaybederse → **ACTOR_SELF_LOCKOUT**
- Nav tamamen boşalırsa → **NAV_EMPTY_AFTER_TOGGLE**
- Pasif modül → API `MODULE_INACTIVE` (403) — mevcut Gate 2A guard korunur
- Servis **yalnızca okur**; `erp_modules`, `erp_pages`, `erp_page_cards`, `erp_page_actions` ve permission tablolarına yazar değil

### Test

```bash
npm run test:gate2c1-registry-safety
```

---

## Gate 2C.2 — Registry Dry-run (PASS)

**Dosyalar:** `backend/services/registryDryRunService.js`, `backend/routes/adminRoutes.js`

### Endpoint'ler

| Endpoint | Permission | Davranış |
|----------|------------|----------|
| `POST /api/admin/registry/modules/:key/toggle/dry-run` | `admin.registry.view` | Modül toggle dry-run |
| `POST /api/admin/registry/pages/:key/toggle/dry-run` | `admin.registry.view` | Sayfa toggle dry-run |

**Body:** `{ isActive?: boolean, isVisible?: boolean, reason?: string }` — en az bir toggle alanı zorunlu.

### Response

- `dryRun: true`
- `dryRunResultId` — `dr_reg_*` prefix, SHA-256 tabanlı
- `expiresAt` — 5 dakika TTL
- `targetType`, `targetKey`, `allowed`, `blocks`, `risks`, `warnings`, `requiresConfirmation`
- `affectedPagesCount`, `affectedCardsCount`, `affectedActionsCount`
- `navImpact`, `apiImpact`, `note`

### Kurallar

- Modül/sayfa yok → **404** `NOT_FOUND`
- `isActive` / `isVisible` boolean değil → **400** `VALIDATION_ERROR`
- `core` / `admin` kapatma → `allowed=false`, blocks dolu
- `admin.hub` / `core.home` (`home.hub` alias) kapatma → `allowed=false`
- Güvenli test modül/sayfa visibility → `allowed=true`, `requiresConfirmation=true` olabilir
- **DB yazımı yok** — `erp_modules` / `erp_pages` değişmez

### Audit

Gate 2C.2'de **kalıcı audit log yazılmaz**. İleride `REGISTRY_TOGGLE_DRY_RUN` event Gate 2C.3 commit ile finalize edilebilir; tercih: dry-run aşamasında log yok.

### Test

```bash
npm run test:gate2c2-registry-dry-run
```

---

## Gate 2C.3 — Registry Commit (PASS)

**Endpoint'ler:**

- `PUT /api/admin/registry/modules/:key/toggle` — `admin.registry.manage`
- `PUT /api/admin/registry/pages/:key/toggle` — `admin.registry.manage`

**Body:**

```json
{
  "isActive": true,
  "isVisible": false,
  "reason": "min 10 karakter açıklama",
  "confirmText": "ONAYLIYORUM",
  "dryRunResultId": "dr_reg_... (opsiyonel, güvenlik sayılmaz)"
}
```

**Kararlar:**

- En az bir alan zorunlu: `isActive` veya `isVisible` (boolean değilse `400 VALIDATION_ERROR`)
- Commit anında `registrySafetyService.evaluateModuleToggle` / `evaluatePageToggle` tekrar çalışır (`dryRun: false`)
- `allowed=false` → DB yazılmaz; `403 REGISTRY_TOGGLE_BLOCKED` + audit
- `confirmText` ve `reason` (min 10) her başarılı commit için zorunlu
- `dryRunResultId` yalnızca audit/response taşınır; güvenlik bypass değildir
- Güncelleme `withTransaction` içinde `UPDATE erp_modules` / `erp_pages`
- Audit: `MODULE_STATUS_CHANGED`, `PAGE_VISIBILITY_CHANGED`, `REGISTRY_TOGGLE_BLOCKED`
- Registry önbelleği yok — nav doğrudan DB okur; ayrı invalidate gerekmez
- UI toggle Gate 2C.4'e ertelendi; shell'de yalnızca bilgi notu

### Test

```bash
npm run test:gate2c3-registry-commit
```

---

## Gate 2C.4 — Registry Toggle UI (PASS)

**Dosya:** `frontend/public/admin.html`, `packages/ui/css/shell.css`

**Akış:**

```
[Registry tablosu toggle]
       ↓ change event (doğrudan commit yok)
POST .../toggle/dry-run
       ↓ dry-run panel (allowed/blocks/risks/nav/api)
       ↓ allowed=true
[Registry Değişikliğini Onayla modal] (reason + ONAYLIYORUM)
       ↓
PUT .../toggle → registry listeleri + refreshNav()
```

**UI kararları:**

- `admin.registry.view` → tablolar görünür; toggle yalnızca `admin.registry.manage` ile
- Korunan kayıtlar (`core`, `admin`, `admin.hub`, `core.home`, `home.hub`) → toggle disabled + badge
- `allowed=false` → modal commit disabled; toggle eski duruma döner
- `dryRunResultId` commit body'de taşınır (güvenlik bypass değil)
- Permission matrix akışı değiştirilmedi

### Test

```bash
npm run test:gate2c4-registry-toggle-ui
```

---

## Riskler

| Risk | Azaltma |
|------|---------|
| Admin panel kilitlenmesi | `core`/`admin` modül kilidi; `admin.hub` koruma |
| Nav tamamen boşalması | `NAV_EMPTY_AFTER_TOGGLE` block |
| Actor self-lockout | `ACTOR_SELF_LOCKOUT` block |
| API MODULE_INACTIVE etkisi | Dry-run `apiImpact` önizlemesi |
| Yanlış sayfa alias | `core.home` → `home.hub` resolve |

---

## Güvenlik kontrol listesi

- [x] Protected modules/pages (2C.1)
- [x] Dry-run endpoint'leri (2C.2)
- [x] Confirmation zorunlu (2C.3)
- [x] Audit log (2C.3)
- [x] Test rollback restore (2C.2+)
- [x] UI allowed=false commit engeli (2C.4)

---

## Regresyon (her 2C fazı sonrası)

```bash
npm run db:migrate
npm run db:seed
npm run modules:register
npm run seed:gate2a-test-users
npm run test:gate2a-module-guard
npm run test:gate2a-permissions
# … Gate 2B.7* testleri
npm run test:gate2c1-registry-safety
```

---

## İlişkili belgeler

- [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md) — ortak mutation safety prensipleri
- [gate2c-acceptance-checklist.md](./gate2c-acceptance-checklist.md) — Gate 2C kabul checklist
- [spec-alignment-audit-after-gate2b7c.md](./spec-alignment-audit-after-gate2b7c.md)
