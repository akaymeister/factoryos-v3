# Gate 3A — Country / Currency / Money Foundation Plan

**Proje:** FactoryOS V3  
**Faz:** Gate 3A  
**Önkoşul:** Gate 3.0 PASS (planlama)  
**Tarih:** 2026-06-18  
**Recovery alignment:** 2026-06-18 · **Platform 01–05 FROZEN:** [gate0-platform-spec-frozen-approval.md](./gate0-platform-spec-frozen-approval.md)

**İlgili:**

- [gate3-domain-foundation-plan.md](./gate3-domain-foundation-plan.md)
- [gate3-module-sequence-decision.md](./gate3-module-sequence-decision.md)
- [gate3-acceptance-checklist.md](./gate3-acceptance-checklist.md)
- [gate-compliance-recovery-audit.md](./gate-compliance-recovery-audit.md)
- [gate0-user-final-decision-needed.md](./gate0-user-final-decision-needed.md)

---

## Statü — Gate 3A Money Foundation

| Boyut | Değer |
|-------|--------|
| **Teknik durum** | PASS — `npm run test:gate3a-money-foundation` |
| **Süreç durumu** | Tamamlandı |
| **Resmi kabul** | ☑ **FINAL PASS** — 2026-06-22 |
| **05 şema hizası** | ☑ Seçenek A — `countries` + `currencies` + `system_settings` |
| **Kayıt** | [gate3a-final-pass-record.md](./gate3a-final-pass-record.md) |

**Gerekçe:** Platform 01–05 FROZEN (2026-06-18). 05 uygulama şeması Seçenek A onaylandı ([gate05-v3-schema-decision-pending.md](./gate05-v3-schema-decision-pending.md)). Resmi final kabul dokümantasyonu tamamlandı (2026-06-22).

> **Arşiv (recovery):** 2026-06-18 öncesi statü: Teknik PASS · Süreç BEKLE · NOT FINAL ACCEPTED · Early technical foundation.

---

## 1. Amaç

HR, Stok, Satınalma, Finans ve Proje modüllerine başlamadan önce ortak **ülke / para birimi / para formatlama** altyapısını kurmak.

Bu faz:

- Muhasebe/finans modülü **değildir**
- FX işlem sistemi **değildir**
- Satınalma fiyatlandırma **değildir**
- Yalnızca **ortak temel altyapıdır**

---

## 2. Kapsam içi

| Alan | Çıktı |
|------|--------|
| DB | `countries`, `currencies` tabloları; `system_settings` money key'leri |
| Seed | UZ/TR/US + UZS/USD/TRY/EUR/RUB (idempotent) |
| Utility | `backend/utils/money.js`, `packages/ui/js/money.js` |
| API | `GET /api/system/countries`, `/currencies`, `/money-settings` |
| UI | Admin **Sistem Ayarları** sekmesi — read-only country/currency (Gate 3A.1 ile hub'dan taşındı) |
| Permission | `system.money.view` (+ `admin.settings.view` alias) |
| Test | `npm run test:gate3a-money-foundation` |

---

## 3. Kapsam dışı

- Muhasebe, FX, fiyatlandırma, HR maaş, stok FIFO, proje bütçe
- Money settings **edit** UI/API — **Gate 3A.2** kapsamında tamamlandı (FINAL PASS 2026-06-22)
- Ayrı `module.system` registry modülü (gereksiz büyüklük)

---

## 4. DB modeli

### `countries`

| Kolon | Tip |
|-------|-----|
| id | BIGINT PK |
| code | CHAR(2) UNIQUE |
| name | VARCHAR(128) |
| default_currency_code | CHAR(3) |
| is_active | TINYINT |
| created_at / updated_at | DATETIME |

### `currencies`

| Kolon | Tip |
|-------|-----|
| id | BIGINT PK |
| code | CHAR(3) UNIQUE |
| name | VARCHAR(128) |
| symbol | VARCHAR(16) |
| decimal_digits | TINYINT (default 2) |
| is_active | TINYINT |
| created_at / updated_at | DATETIME |

### `system_settings` (yeni key'ler — INSERT IGNORE)

| Key | Açıklama |
|-----|----------|
| `company_country_code` | Şirket ülkesi |
| `local_currency_code` | Yerel para birimi |
| `reporting_currency_code` | Raporlama para birimi |

**Not (Seçenek A):** Resmi V3 kaynakları `countries` + `currencies` + `system_settings`’tir. `country_profiles` V3 için zorunlu değildir; varsa yalnız legacy / referans olarak değerlendirilir.

Migration: `core_0008_money_foundation.sql`

---

## 5. Seed politikası

- Dosya: `database/seeds/core_money.sql`
- `ON DUPLICATE KEY UPDATE` — name/symbol güncellenir; mevcut admin ayarları `INSERT IGNORE` ile **ezilmez**
- Default seed Özbekistan odaklı (UZ/UZS) — **seed verisi**, uygulama kodunda hardcode değil
- EU country eklenmedi; yalnızca EUR currency

---

## 6. Money utility kararları

| Karar | Değer |
|-------|--------|
| DB storage decimals | **6** (`STORAGE_DECIMALS`) — Gate 0 notu |
| Display decimals | `currencies.decimal_digits` (default 2) |
| Floating point | `roundMoney` + EPSILON; büyük decimal library **yok** — açık risk: yüksek hassasiyetli toplamlarda `decimal.js` değerlendirilebilir |
| Hardcode | Utility'de UZS/USD sabiti **yok** |

Fonksiyonlar: `normalizeCurrencyCode`, `assertCurrencyCode`, `formatMoney`, `formatNumber`, `parseMoneyInput`, `roundMoney`, `getCurrencyDecimalDigits`

---

## 7. API kararları

| Endpoint | Auth | Permission |
|----------|------|------------|
| `GET /api/system/countries` | requireAuth | `system.money.view` **veya** `admin.settings.view` |
| `GET /api/system/currencies` | aynı | aynı |
| `GET /api/system/money-settings` | aynı | aynı |

Oturumsuz → **401**. Password/hash response'ta yok.

Route: `backend/routes/systemRoutes.js` → `/api/system`

---

## 8. Registry / permission kararı

**Karar:** Ayrı `module.system` **oluşturulmadı**.

Gerekçe:

- Foundation admin/platform katmanında; Gate 3.0 “gereksiz büyük modül yaratma” kuralı
- Permission `module_key: admin` altında seed edilir
- Mevcut `admin.settings.view` ile uyumlu alias (API gate OR)

| Permission | Faz |
|------------|-----|
| `system.money.view` | Gate 3A — read API + UI |
| `system.money.manage` | Gate 3A.2 — edit API + admin UI |

---

## 9. UI kararları

- Konum: Admin hub (`panel-hub`) — `moneySettingsPanel`
- Read-only: company country, local/reporting currency, format preview, country/currency listesi
- `data-perm="system.money.view|admin.settings.view"`
- Edit UI Gate 3A.2 — **Sistem Ayarları → Ülke ve Para Ayarları** düzenleme formu

---

## 10. i18n

TR / EN / RU / UZ — `admin.money.*` key seti (9 key)

---

## 11. Riskler

| Risk | Azaltma |
|------|---------|
| Float rounding | `roundMoney`; 6 decimal storage; ileride decimal library |
| `country_profiles` vs `countries` çift model | Seçenek A ile resmi model `countries` + `system_settings`; `country_profiles` V3’te zorunlu değildir |
| Intl UZS desteği | formatMoney catch → symbol fallback |
| Legacy `active_country_code` | Fallback only in service, not in utility |

---

## 12. Gate 3A.1 — Admin Settings Alignment (UI hizalama)

Gate 3A teknik altyapısı sonrası, Gate 0 Admin Control System dokümanına uyum için:

| Alan | Gate 3A.1 çıktısı |
|------|-------------------|
| Konum | Money read-only UI **Sistem Ayarları** sekmesi altında |
| Alt bölümler | Firma bilgileri, ülke/para, kur politikası, prefix, oturum/UI (placeholder) |
| Matrix UX | Accordion, test rol gizleme, modül/atanmış filtre, kritik badge, super_admin bypass satırı |
| Backend | Değişiklik yok — permission commit / money API aynı |

Test: `npm run test:gate3a1-admin-settings-matrix-ux`

---

## 13. Sonraki fazlar

| Faz | İçerik |
|-----|--------|
| **Gate 3A.1B** | Permission Assignment UX — dikey checklist, label map, teknik matrix |
| **Gate 3A.2** | Money Settings Edit — ☑ **FINAL PASS** (2026-06-22) |
| **Gate 3B** | HR Module Foundation — **NOT STARTED** (`06-hr` FROZEN sonrası) |

---

## 14. Gate 3A.1B — Permission Assignment UX

Günlük yetki yönetimi dikey checklist; teknik key yalnızca alt metin/tooltip; gelişmiş matrix accordion.

Test: `npm run test:gate3a1b-permission-assignment-ux`

---

## 15. Gate 3A.2 — Money Settings Edit

### Statü — Gate 3A.2 Money Settings Edit

| Boyut | Değer |
|-------|--------|
| **Teknik durum** | PASS — `npm run test:gate3a2-money-settings-edit` |
| **Süreç durumu** | Tamamlandı |
| **Resmi kabul** | ☑ **FINAL PASS** — 2026-06-22 |
| **05 şema hizası** | ☑ Seçenek A — resmi V3 şeması ile uyumlu |
| **Kayıt** | [gate3a-final-pass-record.md](./gate3a-final-pass-record.md) |

> **Arşiv (recovery):** 2026-06-18 öncesi statü: Teknik PASS · Süreç BEKLE · NOT FINAL ACCEPTED.

**Endpoint:** `PATCH /api/system/money-settings`  
**Permission:** `system.money.manage`  
**Body:** `companyCountryCode`, `localCurrencyCode`, `reportingCurrencyCode`, `reason` (min 10 karakter)

**Kurallar:**

- Aktif `countries` / `currencies` doğrulaması; geçersiz kod → `400 VALIDATION_ERROR`
- Eksik/kısa gerekçe → `400 REASON_REQUIRED`
- `system_settings` upsert transaction içinde; mevcut yapı korunur
- Geçmiş işlem kayıtları etkilenmez (`historyNotAffected: true`)
- FX rate / kur dönüşüm sistemi yok
- Başarılı update audit: `SYSTEM_MONEY_SETTINGS_UPDATED` (`actorUserId`, `changedFields`, `before`, `after`, `reason`)

**Admin UI:** `admin.html` — Düzenle / Kaydet / İptal; ülke seçiminde önerilen yerel para birimi notu (otomatik zorlama yok)

Test: `npm run test:gate3a2-money-settings-edit`

---

## 17. Recovery yol haritası (özet)

| Adım | İçerik |
|------|--------|
| A | Gate 0 final approval / spec freeze decision |
| B | `docs/v3-spec` full snapshot doğrulama |
| C | Gate 3A / 3A.2 statü düzeltme — dokümantasyon |
| D | 01–05 minimum platform spec FROZEN |
| E | Gate 3C Central UI — **3C.1** PASS · UTF-8 Input Support + Field-Specific Validation Cleanup |
| F | Money final acceptance | ☑ Tamamlandı — 2026-06-22 |
| G | HR Gate 3B — yalnızca `06-hr` FROZEN sonrası |

---

## 16. Test

```bash
npm run db:migrate
npm run db:seed
npm run modules:register
npm run seed:gate2a-test-users
npm run test:gate3a-money-foundation
npm run test:gate3a1-admin-settings-matrix-ux
npm run test:gate3a2-money-settings-edit
# + Gate 2A–2C regresyon
```
