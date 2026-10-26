# Gate 3 — Domain Module Foundation Plan

**Proje:** FactoryOS V3 (`F:\FactoryOS-V3`)  
**Faz:** Gate 3.0 — Domain Module Foundation / Core Domain Planning  
**Önkoşul:** Gate 1 PASS · Gate 2A PASS · Gate 2B.1–2B.7E PASS · Gate 2C PASS  
**Tarih:** 2026-06-18  
**Durum:** Planlama (kod yok)

**İlgili belgeler:**

- [gate3-module-sequence-decision.md](./gate3-module-sequence-decision.md)
- [gate3-acceptance-checklist.md](./gate3-acceptance-checklist.md)
- [gate2c-pass-report.md](../gate2/gate2c-pass-report.md)
- [gate2a-admin-registry-permission-plan.md](../gate2/gate2a-admin-registry-permission-plan.md)

---

## 1. Gate 3 amacı

Admin / Permission / Registry çekirdeği (Gate 2) tamamlandıktan sonra **HR, Stok, Satınalma, Finans, Proje** gibi domain modüllere kontrollü geçiş yapılması.

Gate 3'ün amacı:

1. Her domain modülün **aynı standartlara** uymasını sağlamak (registry, permission, nav, audit, i18n, test).
2. Modül ekleme sürecini **tekrarlanabilir** hale getirmek (skeleton → manifest → migration → routes → hub → test).
3. **V2'den kod kopyalamadan** yalnızca davranış referansı ile ilerlemek (`F:\Fabrika-ERP-V2` read-only referans).
4. İlk domain modül koduna başlamadan önce **kabul kriterleri ve faz sırasını** netleştirmek.

Gate 3.0 yalnızca plan ve standart tanımıdır; **yeni endpoint, migration veya UI geliştirme içermez**.

---

## 2. Gate 3 kapsam içi

| Standart | Açıklama |
|----------|----------|
| Domain module manifest standardı | `modules/{module}/module.manifest.json` şema ve zorunlu alanlar |
| Module registry kayıt standardı | `erp_modules` upsert; `modules:register` entegrasyonu |
| Page / card / action registry standardı | `erp_pages`, `erp_page_cards`, `erp_page_actions` |
| Permission key standardı | `{module}.*` ve `{module}.{entity}.{verb}` adlandırma |
| Navigation standardı | `/api/nav`, `showInNav`, `requiredPermissions`, pasif modül gizleme |
| API route standardı | Auth, permission, module guard, validation, audit |
| Service standardı | İş kuralları servis katmanında; route ince |
| Audit event standardı | `{ENTITY}_{ACTION}`; hassas alan redaction |
| i18n standardı | TR/EN/RU/UZ; `data-i18n` + locale key hiyerarşisi |
| Test script standardı | `scripts/test-gate3-{module}-foundation.js` |
| Module skeleton standardı | Dosya/dizin iskeleti (aşağıda) |

---

## 3. Gate 3 kapsam dışı

Aşağıdakiler Gate 3.0 ve ilk foundation fazlarında **yapılmayacak**:

| Konu | Not |
|------|-----|
| HR detay iş kuralları | Maaş, bordro, attendance workflow |
| Stok FIFO / maliyet detayları | Envanter hareket muhasebesi |
| Satınalma workflow detayları | Onay zinciri, tedarikçi sipariş |
| Finans / muhasebe detayları | Defter, fatura, KDV |
| Proje / sevkiyat detayları | Üretim emri, lojistik |
| Workflow engine | Generic onay motoru |
| Advanced approval matrix | Çok adımlı onay matrisi |
| `formatMoney` / Money VO implementasyonu | Gate 3A Money fazında planlanır; 3.0'da yalnızca standard |
| Rol / pozisyon CRUD | Gate 2D adayı |
| `user_permissions` advanced UI/API | Ertelendi |

---

## 4. Domain module skeleton standardı

Her yeni domain modül için önerilen dizin yapısı:

```
modules/{moduleKey}/
  module.manifest.json          # Registry + permission tanımı (tek kaynak)

backend/routes/{moduleKey}Routes.js
backend/services/{moduleKey}Service.js
backend/services/{moduleKey}*Service.js   # Alt domain servisleri (gerekirse)

database/migrations/{moduleKey}/
  {moduleKey}_0001_*.sql      # Modüle özel tablolar

frontend/public/{moduleKey}.html            # Modül hub (veya admin shell alt panel — tercih: ayrı hub)
frontend/public/locales/{tr,en,ru,uz}.json  # module.{key}.*, page.*, {module}.* key'leri

scripts/test-gate3-{moduleKey}-foundation.js
docs/gate3/{moduleKey}-foundation-plan.md
```

### Mevcut referans (V3)

| Modül | Manifest | Route | UI |
|-------|----------|-------|-----|
| `core` | `modules/core/module.manifest.json` | — (nav only) | `home.html` |
| `admin` | `modules/admin/module.manifest.json` | `backend/routes/adminRoutes.js` | `admin.html` |

Yeni domain modüller `backend/server.js` içinde `/api/{moduleKey}` prefix ile mount edilir:

```javascript
app.use('/api/hr', hrRoutes);  // örnek — Gate 3A'da uygulanacak
```

Route dosyası her istekte:

1. `requireAuth`
2. `moduleRegistryGuard('{moduleKey}')` veya eşdeğeri
3. `permissionGate('{perm}')` endpoint bazında

---

## 5. Registry manifest standardı

Dosya: `modules/{moduleKey}/module.manifest.json`

Kayıt: `npm run modules:register` → `scripts/modules-register.js`

### Zorunlu üst seviye alanlar

| Alan | Tip | Açıklama |
|------|-----|----------|
| `moduleKey` | string | Küçük harf, snake veya kısa ad (`hr`, `stock`) |
| `manifestVersion` | semver string | Manifest sürümü (`1.0.0`) |
| `nameI18nKey` | string | Modül adı i18n (`module.hr.name`) |
| `icon` | string | Nav ikon anahtarı |
| `sortOrder` | number | Nav sıralama |
| `defaultActive` | boolean | İlk kayıt `erp_modules.is_active` |
| `defaultVisible` | boolean | İlk kayıt `erp_modules.is_visible` |
| `dependencies` | string[] | Bağımlı modül key'leri (`["core"]`) |
| `permissions` | array | Permission katalog girdileri |
| `pages` | array | Sayfa tanımları |

### Permission girdisi

```json
{
  "permKey": "hr.employees.view",
  "name": "Personel listesi",
  "description": "Personel kayıtlarını görüntüleme",
  "moduleKey": "hr"
}
```

### Page girdisi

```json
{
  "pageKey": "hr.hub",
  "path": "hr.html",
  "nameI18nKey": "page.hr.hub",
  "icon": "hr",
  "requiredPermissions": ["hr.hub.view", "module.hr"],
  "permissionMode": "any",
  "showInNav": true,
  "sortOrder": 10,
  "defaultActive": true,
  "defaultVisible": true,
  "cards": [ /* ... */ ],
  "actions": [ /* ... */ ]
}
```

### Card girdisi

```json
{
  "cardKey": "hr.card.employees",
  "titleI18nKey": "hr.card.employees.title",
  "descriptionI18nKey": "hr.card.employees.desc",
  "targetPath": "hr.html#employees",
  "requiredPermissions": ["hr.employees.view"],
  "sortOrder": 1
}
```

### Action girdisi

```json
{
  "actionKey": "hr.action.refresh",
  "labelI18nKey": "common.refresh",
  "actionType": "button",
  "requiredPermissions": ["hr.hub.view"],
  "sortOrder": 1
}
```

### Kurallar

- `pageKey` modül prefix'i ile başlamalı (`hr.*`).
- `path` shell static dosyası; leading slash yok (`hr.html`).
- `requiredPermissions` boş array = oturum yeterli (domain modüllerde **önerilmez**).
- Manifest değişikliği sonrası `modules:register` zorunlu.
- Registry toggle (Gate 2C) ile uyumlu: korunan sayfalar yalnızca platform (`core`, `admin`).

---

## 6. Permission naming standardı

### Hiyerarşi

```
module.{moduleKey}              # Modül kapısı (403 MODULE_INACTIVE ile birlikte)
{moduleKey}.hub.view            # Hub sayfası görüntüleme
{moduleKey}.{entity}.view       # Entity listesi / detay okuma
{moduleKey}.{entity}.manage     # Entity CRUD / durum değiştirme
{moduleKey}.{entity}.{special}  # Hassas alt alan (ör. salary, payroll)
```

### Örnek — HR (referans; Gate 3.0'da implement edilmez)

| permKey | Amaç |
|---------|------|
| `module.hr` | HR modül kapısı |
| `hr.hub.view` | HR hub |
| `hr.employees.view` | Personel listesi |
| `hr.employees.manage` | Personel CRUD |
| `hr.salary.view` | Maaş görüntüleme (hassas) |
| `hr.salary.manage` | Maaş düzenleme (hassas) |
| `hr.attendance.view` | Devam görüntüleme |
| `hr.attendance.manage` | Devam düzenleme |

### Kurallar

- Küçük harf, nokta ayraç; camelCase yok.
- `.view` = read; `.manage` = write/delete/status.
- Hassas alanlar (`salary`, `payroll`, `bank_account`) ayrı permission; API response'ta redaction standardı uygulanır (Gate 3A+).
- `super_admin` tüm permission'ları alır (mevcut seed davranışı).
- Viewer rolüne domain `.manage` verilmez (test standardı).

### Hassas alan redaction standardı (tanım)

- Audit `before` / `after` metadata'da maaş, IBAN, kimlik no **asla** düz metin.
- API list/detail: permission yoksa alan `null` veya omit; audit'te `[REDACTED]`.
- Gate 3.0'da implementasyon yok; Gate 3A HR veya Money fazında uygulanır.

---

## 7. Audit standardı

Mevcut altyapı: `backend/services/activityLogService.js` → `activity_logs`

### Event adlandırma

```
{ENTITY}_{ACTION}
```

| Action | Kullanım |
|--------|----------|
| `CREATED` | Yeni kayıt |
| `UPDATED` | Alan güncelleme |
| `STATUS_CHANGED` | is_active / workflow durumu |
| `DELETED` veya `ARCHIVED` | Silme veya arşiv |
| `BLOCKED` | Güvenlik / validation engeli |

### Örnekler (HR referans)

- `EMPLOYEE_CREATED`
- `EMPLOYEE_UPDATED`
- `EMPLOYEE_STATUS_CHANGED`
- `EMPLOYEE_ARCHIVED`
- `SALARY_VIEW_BLOCKED` (hassas erişim reddi)

### Metadata zorunlu alanlar

```json
{
  "actorUserId": 1,
  "targetType": "employee",
  "targetId": "42",
  "changedFields": ["displayName", "departmentId"],
  "before": { "displayName": "..." },
  "after": { "displayName": "..." },
  "reason": "opsiyonel",
  "moduleKey": "hr"
}
```

### Kurallar

- `password`, `password_hash`, `passwordHash` metadata'da **yasak** (Gate 2 standardı devam).
- Hassas alanlar redacted snapshot kullanır.
- Blocked mutasyonlar DB yazmadan önce audit (`REGISTRY_TOGGLE_BLOCKED` örneği Gate 2C).

---

## 8. API standardı

Tüm domain endpoint'leri aşağıdaki katmanları uygular:

| Katman | Uygulama |
|--------|----------|
| Authentication | `requireAuth` middleware |
| Module active | `moduleRegistryGuard` → `403 MODULE_INACTIVE` |
| Permission | `permissionGate('perm.key')` |
| Validation | Body/param schema; `400 VALIDATION_ERROR` |
| Transaction | Çoklu tablo yazımında `withTransaction` |
| Audit | Başarılı mutasyon + blocked deneme |
| Response hygiene | Password/hash yok; hassas alan redaction |
| Error codes | Tutarlı: `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_ERROR`, `MODULE_INACTIVE` |

### Route prefix

```
GET  /api/{moduleKey}/hub              # Hub cards (registry-driven)
GET  /api/{moduleKey}/{entities}       # Liste
GET  /api/{moduleKey}/{entities}/:id   # Detay
POST /api/{moduleKey}/{entities}       # Oluştur (manage perm)
PATCH /api/{moduleKey}/{entities}/:id # Güncelle (manage perm)
```

Foundation fazında yalnızca **hub + read-only list** önerilir; CRUD sonraki alt faz.

### Dry-run / commit pattern (opsiyonel)

Gate 2B.7 / Gate 2C'deki **dry-run → confirmation → commit** pattern'i riskli domain mutasyonlarında tekrar kullanılabilir (permission/registry dışı entity'ler için modül bazlı karar).

---

## 9. UI standardı

| Kural | Detay |
|-------|--------|
| Shell | Gate 0 corporate ERP shell (`packages/ui`, sidebar + topbar) |
| Hub | Registry card'larından; `getAdminHubCards` benzeri modül hub servisi |
| i18n | Tüm metin `data-i18n`; TR/EN/RU/UZ dört dil |
| Responsive | 1366 / 1024 / 768 / 390 breakpoint doğrulama |
| Stil | Hero/glass/landing **yok**; tablo + form + card |
| Fazlama | Önce hub + read-only list → sonra CRUD |
| Permission UI | `data-perm` + `permission-gate.js`; API guard zorunlu |

---

## 10. Test standardı

Her modül foundation script: `scripts/test-gate3-{moduleKey}-foundation.js`

Package.json: `npm run test:gate3-{moduleKey}-foundation`

### Zorunlu senaryolar

| # | Senaryo |
|---|---------|
| 1 | `modules:register` sonrası modül `erp_modules`'da |
| 2 | Yetkili kullanıcı `/api/nav`'da modül sayfası görünür |
| 3 | Hub / list endpoint 200 |
| 4 | Viewer veya izinsiz → 403 |
| 5 | Oturumsuz → 401 |
| 6 | Modül `is_active=0` → API `403 MODULE_INACTIVE` |
| 7 | i18n key'leri locale dosyalarında mevcut |
| 8 | Response'ta password/hash sızıntısı yok |
| 9 | Gate 1–2C regresyon testleri PASS |
| 10 | Mutasyon varsa snapshot restore (`finally`) |

---

## 11. Gate 3 faz yapısı (önerilen)

| Faz | Ad | Çıktı |
|-----|-----|--------|
| **3.0** | Domain Foundation Planning | Bu belge seti (kod yok) |
| **3A** | İlk domain veya Money foundation | Seçime göre — bkz. [gate3-module-sequence-decision.md](./gate3-module-sequence-decision.md) |
| **3B+** | Sıradaki domain modüller | Stock, Purchase, Finance, Project |

---

## 12. Gate 3.0 kabul kriterleri

Gate 3.0 PASS için:

- [x] `gate3-domain-foundation-plan.md` oluşturuldu
- [x] Module skeleton standardı yazıldı
- [x] Registry manifest standardı yazıldı
- [x] Permission naming standardı yazıldı
- [x] Audit standardı yazıldı
- [x] API / UI / test standardı yazıldı
- [x] Modül sırası karar analizi → ayrı belge
- [x] Önerilen ilk Gate 3A fazı belirtildi
- [x] Yeni kod / migration / endpoint **yapılmadı**

---

## 13. V2 referans politikası

| İzin | Yasak |
|------|-------|
| V2 ekran akışını okumak | V2 kod/CSS kopyalamak |
| V2 tablo/alan isimlerini referans almak | V2 veritabanına bağlanmak |
| V2 iş kuralını yeniden tasarlamak | V2 patch uygulamak |

V2 yolu: `F:\Fabrika-ERP-V2` (read-only).

---

## 14. Sonraki adım

Gate 3.0 onayı sonrası **Gate 3A** uygulama fazına geçilir. Önerilen ilk faz: [gate3-module-sequence-decision.md](./gate3-module-sequence-decision.md) § Sonuç.

**Checklist:** [gate3-acceptance-checklist.md](./gate3-acceptance-checklist.md)
