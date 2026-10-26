# Gate 0 — C3-REV2 Cyrillic Allowed in All Fields

**Tarih:** 2026-06-22  
**Karar adı:** **C3-REV2 — Cyrillic allowed in all fields**  
**Kapsam:** Platform 01 Central UI + 05 Country/Currency/Language (C3)  
**Tür:** Dokümantasyon revizyonu — **kod değişikliği yok**

---

## Kullanıcı kesin kararı

- Kiril girişi **tüm alanlarda serbest**
- Hiçbir alanda “Kiril olduğu için” frontend veya backend reddi **yapılmayacak**
- Latin zorunluluğu **yok**
- Global Kiril engeli **yok**
- Teknik alanlarda (username, kod, SKU, prefix vb.) Kiril yüzünden bloklama **yok**
- Sistem **UTF-8** destekler; **TR / EN / RU / UZ** karakterleri desteklenir
- Ham i18n key UI’da görünmez (UI-29 — değişmedi)

---

## İptal edilen önceki kararlar

| Önceki ifade | Durum |
|--------------|--------|
| Latin alfabe zorunlu (UI-31 eski) | **İptal** |
| Kiril FE uyarı + BE red (UI-32, UI-33 eski) | **İptal** |
| Genel metin Kiril serbest + teknik identifier Latin zorunlu (ara karar) | **İptal** |
| Admin kontrollü Kiril istisna listesi (UI-35 eski anlam) | **İptal** — yerine alan bazlı iş kuralı validasyonu |

---

## Devam eden validasyonlar (Kiril yasağı olmadan)

Aşağıdaki kontroller **kalabilir**:

- required / boş olamaz
- max length
- uniqueness
- güvenli dosya/path karakterleri (path güvenliği)
- SQL injection / XSS güvenliği
- slash, control character, newline gibi gerçek teknik risk kontrolleri
- iş kuralı formatı (ör. e-posta formatı, sayısal alan)

**Yasak:** Hata mesajı veya validasyon **hiçbir zaman** “Kiril yasak” mantığıyla çalışmayacak.

---

## Safe identifier validation (revize)

| Kural | Açıklama |
|-------|----------|
| Amaç | Yalnızca gerçek güvenlik veya teknik entegrasyon riskleri |
| Kiril | Otomatik risk **sayılmaz** |
| ASCII-only | Zorunluysa sebep açık teknik entegrasyon olmalı; **kullanıcı onayı** gerekir |
| Mesaj | “Kiril yasak”, “Latin kullanın” **kullanılmaz** |

---

## Revize edilen belgeler (V3 repo)

| Belge | Değişiklik |
|-------|------------|
| [01-central-ui-design-system.md](../v3-spec/01-central-ui-design-system.md) | UI-31…UI-35 C3-REV2 |
| [05-country-currency-language.md](../v3-spec/05-country-currency-language.md) | §5 C3 C3-REV2 |
| [README.md](../../README.md) | C3-REV2 karar satırı |
| [gate0-status.md](../v3-spec/gate0-status.md) | C3-REV2 kaydı |
| Gate 3C roadmap notları | UTF-8 Input Support + Field-Specific Validation Cleanup |

**V2 otorite:** `Fabrika-ERP-V2/docs/v3-spec/` altındaki orijinal 01/05 metinleri **V3 uygulama için superseded** (C3 bölümünde); tam spec revizyonu V2 repo ayrı iş kalemi.

---

## Gate 3C planlama

| Eski | Yeni |
|------|------|
| Latin/Kiril validation | **UTF-8 Input Support + Field-Specific Validation Cleanup** |
| Safe identifier validation (Kiril/Latin) | **Field-specific validation cleanup** (güvenlik/iş kuralı) |

---

## Kod durumu

Bu karar **yalnızca dokümantasyon** revizyonudur. Mevcut kodda Kiril reddeden middleware yoksa ek iş gerekmez; varsa **ileride** C3 validation cleanup fazında kaldırılır (bu belgede kod değişikliği yapılmadı).
