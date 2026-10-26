# FactoryOS V3 — Country / Currency / Language (V3 Snapshot — Seçenek A Uyumlu)

**Belge türü:** Platform spec snapshot (V3 repo)  
**Durum:** ☑ Uyumlu snapshot (Seçenek A) · **Otorite metin:** `Fabrika-ERP-V2/docs/v3-spec/05-country-currency-language.md`  
**Son güncelleme:** 2026-06-22  
**Karar kaydı:** [gate05-v3-schema-decision-pending.md](../gate3/gate05-v3-schema-decision-pending.md)

---

## 1. Resmi V3 şeması (Seçenek A)

Bu repo için **resmi kaynak model**:

- **`countries`**: aktif ülke listesi
- **`currencies`**: aktif para birimi listesi
- **`system_settings.company_country_code`**: aktif şirket/operasyon ülkesi
- **`system_settings.local_currency_code`**: operasyonel yerel para birimi
- **`system_settings.reporting_currency_code`**: yönetim raporlama para birimi

`country_profiles` V3’te **ayrı zorunlu tablo değildir**. V2 spec’teki `country_profiles` modeli bu repo için **legacy/hedef alternatifi** olarak değerlendirilir.

---

## 2. Politika özeti (değişmez temel)

- **Hardcoded ülke/para yasak**: Kodda `UZS`, `USD only`, `UZ` gibi sabit iş kuralı ifadeleri olmaz; her şey config + aktif listelerden okunur.
- **Orijinal işlem parası korunur**: Domain işlemlerinde `transaction_currency` ve `amount_transaction` kaynak doğru kabul edilir.
- **Geçmiş bozulmaz**: Ayar değişimi geçmiş kayıtları *rewrite* etmez.
- **Merkezi format**: Para formatı tek merkezden (`formatMoney`) yürür; modül bazlı format yasak.
- **Hesap 6, gösterim 2**: Tutar virgülden sonra 6 hane hesaplanır ve saklanır. Ekranda her para birimi 2 hane gösterir: binlik ayraç nokta, ondalık ayraç virgül, kod sonda (`4.000.000,00 UZS`, `5.000,00 TRY`, `1.200,00 USD`). Para birimine göre 0 hane gösterilmez.

---

## 3. Public config notu (`GET /api/public/config`)

- `GET /api/public/config` ileride eklenecek **tek public config yüzeyi** olabilir.
- Bu endpoint **`countries` + `currencies` + `system_settings`** kaynaklarını okuyacaktır.
- Bu not **mevcut şemayı değiştirmez**; yalnızca public okuma yüzeyinin hedefini tarif eder.

---

## 4. Minimum veri sözleşmesi (Gate 3A/3A.2 ile uyum)

- Admin tarafında “Ülke ve Para Ayarları” güncellemesi `system_settings` üzerinden yapılır.
- Country seçimi `countries.is_active = 1` içinde olmalıdır.
- Para birimi seçimi `currencies.is_active = 1` içinde olmalıdır.
- `reporting_currency_code` ile `local_currency_code` aynı olabilir (FX sistemi bu gate kapsamı değildir).

---

## 5. C3 — Dil, alfabe ve i18n (C3-REV2)

**Karar adı:** **C3-REV2 — Cyrillic allowed in all fields**  
**Kayıt:** [gate0-c3-rev2-cyrillic-allowed-policy.md](../gate3/gate0-c3-rev2-cyrillic-allowed-policy.md)

| Karar | Politika (V3 resmi) |
|-------|---------------------|
| Desteklenen UI dilleri | `tr`, `en`, `ru`, `uz` |
| UTF-8 veri girişi | **Desteklenir** — Latin-only input policy **yoktur** |
| Kiril global backend reject | **Kaldırılmıştır** — Kiril olduğu için reddetme yok |
| Kiril frontend engeli | **Yok** — global uyarı/red yok |
| Alan bazlı validasyon | Required, max length, uniqueness, path güvenliği, XSS/SQL injection, control character, iş kuralı formatı **kalabilir** |
| Kiril yasağı | Alan validasyonu **Kiril yasağına dayanamaz** |
| Hata mesajları | Kullanıcı dostu; “Kiril yasak” / “Latin kullanın” **kullanılmaz** |
| Ham i18n key | Kullanıcıya gösterilmez (UI-29) |
| Persist | `users.preferred_locale` — Gate 3C.1 ile senkron |

**İptal edilen V2 ifadeler (V3 için geçersiz):**

- ~~Veri girişi Latin zorunlu~~
- ~~Cyrillic giriş backend’de reddedilir~~
- ~~Kayıt metni Latin standardında kalır~~

### Safe identifier validation (C3-REV2 revizyonu)

- Yalnızca **gerçek güvenlik/teknik risk** için (path traversal, injection, control char vb.)
- Kiril karakterleri **otomatik risk değildir**
- ASCII-only zorunluluğu varsa: **teknik entegrasyon gerekçesi + kullanıcı onayı** şart

**Gate 3C sonraki faz:** UTF-8 Input Support + Field-Specific Validation Cleanup (Kiril/Latin ayrımı değil)

