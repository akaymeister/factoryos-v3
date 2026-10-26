# Gate 3 — Modül Sırası Karar Analizi

**Proje:** FactoryOS V3  
**Faz:** Gate 3.0  
**Tarih:** 2026-06-18  
**Amaç:** İlk domain foundation (Gate 3A) seçimi

**İlgili:** [gate3-domain-foundation-plan.md](./gate3-domain-foundation-plan.md)

---

## 1. Bağlam

Gate 2 tamamlandı:

- **Admin Core** — kullanıcı, rol, pozisyon, registry, migration, logs
- **Permission Core** — matrix, dry-run, commit, mutation safety
- **Registry Core** — manifest, nav, toggle safety

Domain modüllere geçmeden önce **hangi modülün ilk iskelet olarak inşa edileceği** stratejik bir karardır. Adaylar:

| Kod | Aday | Tür |
|-----|------|-----|
| **A** | Country / Currency / Money Foundation | Platform altyapı |
| **B** | HR Module Foundation | Domain modül |
| **C** | Stock Module Foundation | Domain modül |
| **D** | Project Foundation | Domain modül |

---

## 2. Aday A — Country / Currency / Money Foundation

### Artılar

- Gate 0'da `country_profiles`, `active_country_code`, çoklu locale kararları mevcut.
- HR (maaş), Stok (maliyet), Satınalma (fiyat), Finans (tutar) **hepsi** para birimi ve formatlama gerektirir.
- Erken Money VO / `formatMoney` standardı sonraki modüllerde tutarlılık sağlar.
- Teknik borç riskini azaltır; domain modüllerde geçici string/number tutma ihtiyacı kalmaz.
- Kullanıcıya görünür olmasa da **tüm domain yol haritasının ön koşulu**.

### Riskler

- Ekran/akış olarak “ilerleme” hissi zayıf (altyapı modülü).
- Scope creep: exchange rate, multi-currency muhasebe, tax engine erken girebilir.
- Gate 3.0 kapsam dışı olan `formatMoney` implementasyonu bu fazda sınırlı tutulmalı.

### Gereken ön koşullar

- Gate 2C PASS
- Mevcut `country_profiles` seed ve `system_settings.active_country_code`
- Gate 3.0 standartları onayı

### İlk kabul kriterleri (Gate 3A — Money)

- `Money` value object tanımı (minor units, currency code)
- `formatMoney(locale, amount, currency)` — display only; DB'de decimal/minor unit standardı
- Country profile API read (active country, locale, currency)
- Permission: `platform.country.view`, `platform.currency.view` (veya core altında)
- Test: format tutarlılığı, locale switch, regresyon PASS
- **Yapılmaması gerekenler:** FX trading, muhasebe fişi, vergi hesaplama, HR/Stok ekranları

---

## 3. Aday B — HR Module Foundation

### Artılar

- V2'de en olgun modüllerden biri; davranış referansı zengin.
- Gate 2B'de `employees`, `positions`, kullanıcı–employee bağlantısı başladı.
- Kullanıcıya **görünür ilk domain modülü** olabilir (hub + personel listesi).
- Admin permission hattı ile doğal entegrasyon (personel ↔ kullanıcı).

### Riskler

- Maaş, attendance, payroll **çok hassas**; erken detay güvenlik ve scope riski.
- Para birimi olmadan maaş alanları geçici/yanlış modelleme riski.
- V2'den “personel modülünü komple taşı” baskısı — foundation fazında direnilmeli.

### Gereken ön koşullar

- Gate 2C PASS
- Gate 3.0 skeleton + permission standardı
- **Önerilen:** Money foundation en azından VO + format standardı (tam implement veya paralel minimal)

### İlk kabul kriterleri (Gate 3A — HR)

- `module.hr` manifest + `modules:register`
- `hr.html` hub (registry cards)
- `GET /api/hr/employees` read-only list (pagination)
- Permission: `module.hr`, `hr.hub.view`, `hr.employees.view`
- Nav'da HR görünür (yetkili kullanıcı)
- Test foundation script PASS
- **Yapılmaması gerekenler:** Maaş CRUD, bordro, attendance workflow, V2 kod kopyası

---

## 4. Aday C — Stock Module Foundation

### Artılar

- V2'de temel çalışan modül; ürün/depo/marka/kategori iyi domain iskelet örneği.
- HR'dan daha az hassas veri (ilk fazda).
- Üretim / proje modüllerine zemin hazırlar.

### Riskler

- FIFO, maliyet, lot takibi erken girilirse karmaşıklık patlar.
- Fiyat/tutar alanları Money VO olmadan modellenirse refactor gerekir.
- Satınalma ve Finans bağlantısı olmadan izole kalır.

### Gereken ön koşullar

- Gate 2C PASS
- Gate 3.0 standartları
- **Önerilen:** Money VO / currency code standardı (maliyet alanları için)

### İlk kabul kriterleri (Gate 3A — Stock)

- `module.stock` manifest + hub
- Read-only: ürün veya depo listesi (tek entity yeterli foundation için)
- Permission: `module.stock`, `stock.hub.view`, `stock.products.view`
- **Yapılmaması gerekenler:** FIFO, stok hareket muhasebesi, maliyet hesaplama

---

## 5. Aday D — Project Foundation

### Artılar

- Mobilya üretimi için merkezi domain.
- V2 referansında iş akışı net.

### Riskler

- Stok, satınalma, finans, HR bağları olmadan erken detay **yüksek karmaşıklık**.
- En geniş cross-module yüzey alanı; son modül adaylarından biri olmalı.

### Gereken ön koşullar

- En az Stock foundation iskeleti (malzeme)
- HR foundation (iş gücü) — opsiyonel ilk fazda
- Money foundation (proje maliyeti)

### İlk kabul kriterleri (Gate 3A — Project)

- Gate 3A için **önerilmez**; Gate 3D+ adayı
- **Yapılmaması gerekenler:** Üretim emri workflow, sevkiyat, V2 proje modülü kopyası

---

## 6. Karşılaştırma matrisi

| Kriter | Money (A) | HR (B) | Stock (C) | Project (D) |
|--------|-------------|--------|-----------|-------------|
| Cross-module fayda | ★★★★★ | ★★★ | ★★★★ | ★★ |
| Kullanıcı görünürlüğü | ★★ | ★★★★★ | ★★★★ | ★★★ |
| Gate 2 entegrasyonu | ★★★ | ★★★★★ | ★★ | ★ |
| Hassas veri riski | ★ | ★★★★★ | ★★ | ★★ |
| V2 referans olgunluğu | ★★★ | ★★★★★ | ★★★★ | ★★★★ |
| Erken scope creep riski | ★★★ | ★★★★★ | ★★★★ | ★★★★★ |
| Ön koşul bağımsızlığı | ★★★★★ | ★★★★ | ★★★ | ★ |

---

## 7. Seçenek analizi — Gate 3A alternatifleri

### Seçenek 1: Gate 3A — Country / Currency / Money Foundation

| | |
|---|---|
| **Artı** | Tüm domain modüller için ortak tutar/para standardı; teknik borç önleme |
| **Risk** | Düşük görünürlük; FX/muhasebe scope creep |
| **Ön koşul** | Gate 3.0 PASS |
| **İlk kabul** | Money VO, formatMoney, country read API, test PASS |
| **Yapılmamalı** | Domain hub ekranları, HR/Stok CRUD, muhasebe |

### Seçenek 2: Gate 3A — HR Module Foundation

| | |
|---|---|
| **Artı** | Görünür ilerleme; Gate 2 employee hattı ile uyum |
| **Risk** | Maaş/payroll erken detay; Money olmadan tutarsız model |
| **Ön koşul** | Gate 3.0 PASS; Money VO minimal tanım **şiddetle önerilir** |
| **İlk kabul** | HR manifest, hub, read-only employee list, test PASS |
| **Yapılmamalı** | Salary CRUD, attendance workflow, payroll |

### Seçenek 3: Gate 3A — Stock Module Foundation

| | |
|---|---|
| **Artı** | Orta hassasiyet; iyi CRUD/list pattern örneği |
| **Risk** | FIFO/maliyet erken girilirse karmaşa; Money gerekli |
| **Ön koşul** | Gate 3.0 PASS; Money standardı |
| **İlk kabul** | Stock manifest, hub, read-only product/warehouse list |
| **Yapılmamalı** | FIFO, stok hareket, maliyet |

---

## 8. HR vs Money — doğrudan karşılaştırma

| Soru | Money first | HR first |
|------|-------------|----------|
| Domain modüllerde tutar kullanılacak mı? | Evet → Money önce | Evet → sonra refactor riski |
| Kullanıcıya ilk görünür modül gerekli mi? | Hayır → Money OK | Evet → HR OK |
| Gate 2 employee hattı kullanılacak mı? | Dolaylı | Doğrudan |
| Güvenlik karmaşıklığı | Düşük | Yüksek (salary) |
| Tahmini Gate 3A süresi | Kısa–orta | Orta |

---

## 9. Sonuç ve önerilen karar

### Teknik öneri (birincil)

**Gate 3A — Country / Currency / Money Foundation**

Gerekçe:

1. HR, Stok, Satınalma ve Finans modüllerinin tamamı tutar/fiyat/para birimi kullanır.
2. Gate 0 country profile kararları uygulanmayı bekliyor.
3. Money VO olmadan domain modüllerde geçici `DECIMAL` + string format pattern'i teknik borç yaratır.
4. Money fazı scope'u net sınırlandırılabilir (VO + format + country read; muhasebe yok).

### Kullanıcı görünürlüğü önceliği alternatifi

Eğer **ilk Gate 3A'da görünür domain ekranı** şart ise:

**Gate 3A-1 (kısa):** Money VO + `formatMoney` + currency code standardı (minimal, 1–2 sprint)  
**Gate 3A-2:** HR Module Foundation (hub + read-only employee list; maaş yok)

Bu **paralel sıra** Money-first ilkesini korurken kullanıcıya HR hub gösterir.

### Önerilmeyen ilk faz

- **Project Foundation (D)** — cross-module bağımlılık çok yüksek.
- **Stock Foundation (C)** — Money olmadan maliyet alanları riskli; HR kadar Gate 2 entegrasyonu yok.

---

## 10. Onaylanacak Gate 3A özeti

| Alan | Öneri |
|------|--------|
| **Birincil Gate 3A** | Country / Currency / Money Foundation |
| **Alternatif (görünürlük)** | 3A-1 Money minimal → 3A-2 HR Foundation |
| **Erken yapılmayacak** | Salary, FIFO, workflow, Project |
| **Karar sahibi** | Product / tech lead onayı (Gate 0 final approval süreci ile uyumlu) |

---

## 11. Gate 3B+ önerilen sıra (taslak)

```
3A  → Money Foundation
3B  → HR Foundation (read-only → CRUD → attendance)
3C  → Stock Foundation (master data → movement)
3D  → Purchase Foundation
3E  → Finance Foundation
3F  → Project Foundation
```

Sıra, Money sonrası **HR → Stock → Purchase → Finance → Project** olarak önerilir; HR Gate 2 employee hattı ve V2 olgunluğu nedeniyle Stock'tan önce.

**Checklist:** [gate3-acceptance-checklist.md](./gate3-acceptance-checklist.md)
