# FactoryOS V3 — Central UI Design System (V3 Snapshot — C3-REV2 Uyumlu)

**Belge türü:** Platform spec snapshot (V3 repo)  
**Durum:** ☑ C3-REV2 revizyonu (UI-31…UI-35) · **Otorite tam metin:** `Fabrika-ERP-V2/docs/v3-spec/01-central-ui-design-system.md`  
**Son güncelleme:** 2026-06-22  
**Karar kaydı:** [gate0-c3-rev2-cyrillic-allowed-policy.md](../gate3/gate0-c3-rev2-cyrillic-allowed-policy.md)

> **Not:** Bu dosya V3 repo için **C3-REV2 alfabe kararı** kapsamında UI-31…UI-35 maddelerini içerir. Spec’in geri kalanı için V2 otorite belgesine bakın.

---

## 3. i18n, alfabe ve font (C3-REV2 revizyonu)

| Konu | V3 resmi karar (C3-REV2) |
|------|---------------------------|
| Ana dil | Türkçe (`tr`) — varsayılan |
| Desteklenen UI dilleri | `tr`, `en`, `ru`, `uz` |
| Kapsam | Menü, buton, hata, uyarı, boş durum — hardcoded metin yok (UI-30) |
| Oturum | Login sonrası kullanıcı dil tercihiyle devam (UI-28) |
| Ham key | Teknik i18n anahtarları ekranda görünmez (UI-29) |
| **Veri girişi / UTF-8** | **UTF-8 desteklenir**; Latin alfabe zorunluluğu **yoktur** |
| **Kiril** | Frontend veya backend tarafından **global olarak reddedilmez** |
| Alan validasyonu | Yalnızca gerçek teknik/güvenlik/iş kuralı ihtiyacına göre (required, max length, uniqueness, path güvenliği, XSS/SQL injection, control character vb.) |
| Hata mesajları | Kullanıcı dostu; **“Kiril yasak” / “Latin kullanın”** mesajı **kullanılmaz** |
| Font | Tek font ailesi (DM Sans); TR/EN/RU/UZ karakterleri bozulmadan (UI-36…UI-40) |

**İptal edilen önceki ara kararlar:**

- ~~Genel metin alanlarında Kiril serbest, teknik identifier alanlarında Latin zorunlu~~
- ~~Latin alfabe zorunluluğu (UI-31 eski)~~
- ~~Kiril frontend uyarı + backend red (UI-32, UI-33 eski)~~

---

## 9.7 Alfabe ve veri girişi (UI-31 … UI-35) — C3-REV2

| No | Kriter | PASS şartı (V3) | Durum |
|----|--------|-----------------|--------|
| UI-31 | UTF-8 veri girişi | Latin zorunluluğu yok; TR/EN/RU/UZ karakterleri desteklenir | **C3-REV2 KABUL** |
| UI-32 | Kiril frontend | Kiril karakterler **engellenmez**; global Kiril uyarısı yok | **C3-REV2 KABUL** |
| UI-33 | Kiril backend | Kiril olduğu için **API reddi yok**; global Cyrillic reject middleware yok | **C3-REV2 KABUL** |
| UI-34 | Açıklayıcı hata | Validasyon hataları alan/iş kuralına özel; Kiril yasağı mesajı yok | **C3-REV2 KABUL** |
| UI-35 | Alan bazlı validasyon | Required, max length, uniqueness, güvenlik ve iş kuralı formatı kalabilir; **Kiril yasağına dayanamaz** | **C3-REV2 KABUL** |

### Kapsam — Kiril serbest alan örnekleri

Aşağıdaki alanlarda **Kiril yüzünden bloklama yapılmaz:**

- Kullanıcı adı, ad/soyad, adres, not
- Teknik alanlar: kod, SKU, prefix, username, ürün kodu
- Admin ve modül formlarındaki tüm metin girişleri

### Safe identifier validation (revize tanım)

**Safe identifier validation** yalnızca **gerçek güvenlik veya teknik entegrasyon riskleri** için kullanılabilir (ör. path traversal, null byte, kontrol karakteri, SQL injection, XSS).

| Kural | Açıklama |
|-------|----------|
| Kiril ≠ risk | Kiril karakterleri **otomatik risk sayılmaz** |
| ASCII-only istisna | Bir alan ASCII-only olmak zorundaysa sebep **açık teknik entegrasyon zorunluluğu** olmalı ve **kullanıcı onayı** gerektirmeli |
| Yasak mesaj | “Kiril yasak”, “Latin kullanın” ifadeleri **kullanılmaz** |

---

## Gate 3C planlama notu

| Eski ifade | Yeni ifade (C3-REV2 sonrası) |
|------------|------------------------------|
| Latin/Kiril validation | **UTF-8 Input Support + Field-Specific Validation Cleanup** |
| Safe identifier validation (Kiril/Latin ayrımı) | **Field-specific validation cleanup** — güvenlik/iş kuralı odaklı |
