# Gate 3A / 3A.2 — Resmi Final Kabul Kaydı

**Tarih:** 2026-06-22  
**Proje:** FactoryOS V3  
**Kayıt türü:** Resmi gate final acceptance (dokümantasyon)

---

## Final kabul özeti

| Gate | Ad | Resmi durum | Final kabul tarihi |
|------|-----|-------------|-------------------|
| **3A** | Country / Currency / Money Foundation | ☑ **FINAL PASS** | 2026-06-22 |
| **3A.2** | Money Settings Edit | ☑ **FINAL PASS** | 2026-06-22 |

---

## Ön koşullar (tamamlandı)

| Koşul | Durum |
|-------|--------|
| Platform 01–05 FROZEN | ☑ 2026-06-18 — [gate0-platform-spec-frozen-approval.md](./gate0-platform-spec-frozen-approval.md) |
| 05 şema kararı Seçenek A | ☑ — [gate05-v3-schema-decision-pending.md](./gate05-v3-schema-decision-pending.md) |
| Resmi V3 şeması | `countries` + `currencies` + `system_settings` |
| `country_profiles` zorunluluğu | Kaldırıldı (V3 için legacy/alternatif) |
| 05 V3 snapshot | [docs/v3-spec/05-country-currency-language.md](../v3-spec/05-country-currency-language.md) |

---

## Teknik doğrulama özeti

### Gate 3A — Money Foundation

- Migration: `core_0008_money_foundation.sql`
- Seed: `core_money.sql` (idempotent)
- Tablolar: `countries`, `currencies`; `system_settings` keys: `company_country_code`, `local_currency_code`, `reporting_currency_code`
- API: `GET /api/system/countries`, `/currencies`, `/money-settings`
- Permission: `system.money.view`
- Utility: `backend/utils/money.js`, `packages/ui/js/money.js`
- Admin UI: read-only Money Settings panel
- i18n: TR / EN / RU / UZ (`admin.money.*`)
- Test: `npm run test:gate3a-money-foundation` — **PASS**

### Gate 3A.2 — Money Settings Edit

- API: `PATCH /api/system/money-settings`
- Permission: `system.money.manage`
- Validation: aktif country/currency, reason min 10 karakter
- Transaction: `system_settings` upsert
- Audit: `SYSTEM_MONEY_SETTINGS_UPDATED`
- Admin UI: edit form (country / local / reporting + reason)
- Geçmiş kayıt etkilenmez notu
- Test: `npm run test:gate3a2-money-settings-edit` — **PASS**

---

## 05 Option A schema decision reference

Resmi V3 kaynak modeli:

- **`countries`**: aktif ülke listesi
- **`currencies`**: aktif para birimi listesi
- **`system_settings.company_country_code`**: aktif şirket/operasyon ülkesi
- **`system_settings.local_currency_code`**: operasyonel yerel para birimi
- **`system_settings.reporting_currency_code`**: yönetim raporlama para birimi

`GET /api/public/config` ileride eklenebilir; mevcut şemayı değiştirmez.

---

## Kapsam dışı (bu gate'lerde yapılmadı)

| Madde | Durum |
|-------|--------|
| FX runtime / kur sistemi | Kapsam dışı |
| Dashboard kur badge | Kapsam dışı |
| Finance / accounting modülü | Kapsam dışı |
| Purchasing fiyatlama | Kapsam dışı |
| Payroll / bordro | Kapsam dışı |
| Stock costing / FIFO | Kapsam dışı |
| Logo upload | Kapsam dışı |
| UserMenu / bildirim sistemi | Kapsam dışı |

---

## Recovery arşivi

2026-06-18 öncesi geçici statü (artık geçersiz):

- Teknik PASS · Süreç BEKLE · NOT FINAL ACCEPTED · Early technical foundation

Recovery audit: [gate-compliance-recovery-audit.md](./gate-compliance-recovery-audit.md) §24

---

## Sonraki öneri

| Seçenek | Açıklama |
|---------|----------|
| **Gate 3C** | Central UI Shell Cleanup · **UTF-8 Input Support + Field-Specific Validation Cleanup** (C3-REV2) |
| **06-HR hazırlığı** | `06-hr-full-blueprint` FROZEN + kullanıcı onayı → Gate 3B HR |

**Gate 3B HR:** NOT STARTED — `06-hr-full-blueprint` FROZEN gerekir.

---

## İlgili belgeler

- [gate3a-money-foundation-plan.md](./gate3a-money-foundation-plan.md)
- [gate3-acceptance-checklist.md](./gate3-acceptance-checklist.md)
- [gate-compliance-recovery-audit.md](./gate-compliance-recovery-audit.md)
- [gate0-status.md](../v3-spec/gate0-status.md)
