# Gate 05 — V3 Şema Kararı (Seçenek A Kabul)

**Tarih:** 2026-06-18  
**Bağlam:** [gate0-platform-spec-frozen-approval.md](./gate0-platform-spec-frozen-approval.md) — 05 **politika FROZEN**; **uygulama detayı final** (Seçenek A)  
**Durum:** ☑ **ONAYLANDI — Seçenek A (`countries` + `system_settings`)**

---

## Kullanıcı şartı

> Mevcut V3’te kullanılan `countries + system_settings` yapısı resmi V3 şeması olarak kabul edilecekse, **05 spec buna göre revize edilsin**.  
> Eğer `country_profiles + public/config` hedefi korunacaksa, **mevcut kod buna hizalanacak**.  
> Bu karar yazılı hale gelmeden **05’in uygulama detayı final kabul sayılmayacak**.

---

## Seçenek A — V3 şeması resmi (spec revizyonu)

| Alan | Değer |
|------|--------|
| **Resmi V3 model** | `countries` + `currencies` + `system_settings` (`company_country_code`, `local_currency_code`, `reporting_currency_code`) |
| **API** | Auth’lu `/api/system/countries`, `/currencies`, `/money-settings`, `PATCH /money-settings` |
| **Yapılacak** | `05-country-currency-language.md` (V2 otorite) **revize** — `country_profiles` hedefi V3 için not/legacy veya birleştirme tablosu |
| **Kod** | Mevcut Gate 3A / 3A.2 **korunur**; eksikler backlog (`public/config`, full Money VO, `fx_rates`, UTF-8 input + field validation cleanup) |
| **Risk** | V2 spec ile çift otorite; revizyon disiplini gerekir |

**Kullanıcı cevabı (A):** ☑ Kabul — **resmi V3 şeması: `countries` + `currencies` + `system_settings`**

---

## Seçenek B — Spec hedefi korunur (kod hizalaması)

| Alan | Değer |
|------|--------|
| **Resmi hedef** | `country_profiles` + `GET /api/public/config` + tam Money VO / snapshot alanları (`05` orijinal) |
| **Yapılacak** | Migration + servis refactor; `countries`/`system_settings` → spec modeline taşıma veya adapter |
| **Kod** | **Geliştirme gerekir** — “Gate recovery tamam, devam” onayı sonrası |
| **Risk** | Refactor maliyeti; mevcut testler güncellenmeli |

**Kullanıcı cevabı (B):** ☐ Kabul

---

## Final kabul kilidi

| Kilit | Durum |
|-------|--------|
| Gate 3A **resmi final kabul** | ☑ FINAL PASS — 2026-06-22 |
| Gate 3A.2 **resmi final kabul** | ☑ FINAL PASS — 2026-06-22 |
| 05 **uygulama detayı final** | ☑ Seçenek A — `countries` + `system_settings` |

---

## Öneri (dokümantasyon only — kullanıcı kararı değil)

Mevcut V3 yatırımı ve testler göz önüne alındığında **Seçenek A** (spec revizyonu, kod korunur) daha düşük risklidir; eksik `public/config` / Money VO ayrı gate maddesi olarak backlog’ta kalır.

**Kullanıcı nihai seçim:** Seçenek A · Tarih: 2026-06-18
