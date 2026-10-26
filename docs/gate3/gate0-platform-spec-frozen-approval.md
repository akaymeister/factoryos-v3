# Gate 0 — Platform Spec FROZEN Onayı (01–05)

**Belge türü:** Kullanıcı nihai karar kaydı  
**Tarih:** 2026-06-18  
**Durum:** ☑ **ONAYLANDI** (01–05 platform FROZEN)  
**İlgili:** [gate0-user-final-decision-needed.md](./gate0-user-final-decision-needed.md) · [gate-compliance-recovery-audit.md](./gate-compliance-recovery-audit.md)

---

## Onay metni (kullanıcı)

> 01–05 platform spec’lerini FROZEN kabul ediyorum.

### Bu onayın anlamı

| Madde | Karar |
|-------|--------|
| Platform politikaları | **01 Central UI**, **02 Admin Control**, **03 Migration/Registry**, **04 Permission System**, **05 Country/Currency/Language** artık **değişmez temel** kabul edilir |
| V2 taşıma | V2 kodu, CSS’i, patch dosyaları ve teknik borcu V3’e **taşınmayacak** |
| Merkezî mimari | UI, admin, registry, permission, ülke/para/dil **tek merkezden** ilerler |
| Erken V3 kodu | **Geri alınmayacak**; FROZEN spec’lere **hizalanacak** |
| Gate 3A / 3A.2 | **Teknik PASS** korunur; **resmi final kabul** dokümantasyon hizalaması tamamlandıktan sonra verilir |
| Domain modüller | HR, Stock, Purchasing, Finance’e **henüz geçilmez** |
| Gate 3B HR | Yalnızca **`06-hr-full-blueprint` FROZEN** olduktan sonra başlar |

---

## FROZEN kapsamı (01–05)

| # | Belge (V2 otorite) | V3 kayıt |
|---|-------------------|----------|
| 01 | `01-central-ui-design-system.md` | ☑ **FROZEN** (kullanıcı onayı) |
| 02 | `02-admin-control-system.md` | ☑ **FROZEN** |
| 03 | `03-migration-module-registry.md` | ☑ **FROZEN** |
| 04 | `04-permission-system.md` + `01-permission-role-position-blueprint.md` | ☑ **FROZEN** |
| 05 | `05-country-currency-language.md` | ☑ **FROZEN** (politika) · ☑ **Uygulama detayı final (Seçenek A)** — bkz. [gate05-v3-schema-decision-pending.md](./gate05-v3-schema-decision-pending.md) |

**Not:** `00-ui-design-direction-freeze` zaten FROZEN’dı. **06–12** domain spec’leri bu onayın **dışında**dır.

---

## Gate 0 nihai PASS

Bu belge **yalnızca 01–05 platform FROZEN** onayını kaydeder.

| Alan | Durum |
|------|--------|
| Gate 0 **nihai PASS** (tüm checklist + domain spec’ler) | ☐ Ayrı karar — henüz bu metinde verilmedi |
| USER FINAL APPROVAL (platform 01–05) | ☑ **Verildi** — 2026-06-18 |
| “Gate recovery tamam, devam” (yeni kod) | ☐ Bekliyor |

---

## Sonraki zorunlu adımlar

1. **Dokümantasyon hizalaması** — Gate 3A / 3A.2 resmi final kabul öncesi  
2. **Recovery adım B** — `docs/v3-spec` full snapshot (PASS anı kopya)  
3. **Gate 3C** — Central UI eksikleri planı (HR öncesi önerilir)  
4. **06 FROZEN** — Gate 3B önkoşulu

---

**Kayıt:** Gate Recovery — kullanıcı platform FROZEN onayı
