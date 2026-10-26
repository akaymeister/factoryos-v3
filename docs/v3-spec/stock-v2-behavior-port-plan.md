# FactoryOS V3 — Stok V2 Davranış Port Planı

**Belge türü:** Gate 3 yeniden başlatma ön koşulu  
**Durum:** İnceleme — stok UI onayı öncesi  
**Otorite blueprint:** `Fabrika-ERP-V2/docs/v3-spec/07-stock-full-blueprint.md`  
**V3 snapshot:** `docs/v3-spec/01-central-ui-design-system.md` (C3-REV2)

> Bu belge stok kodu yazımından **önce** hazırlanır. İlk uygulama kapsamı yalnızca **Stok Hub + Ürünler**; UI onayı olmadan diğer sayfalar yazılmaz.

---

## 1. Amaç

V3 stok modülünü sıfırdan icat etmek değil; V2’de çalışan iş mantığını V3 **AppShell**, **registry/manifest**, **permission/ABAC** ve **CostEngine** standardına port etmek.

---

## 2. V2 → V3 karşılaştırma tablosu

| # | V2 davranış | V3 blueprint kararı | V3 uygulama kararı (Gate 3 restart) | UI etkisi | API/DB etkisi | Risk | Kabul kriteri |
|---|-------------|---------------------|-------------------------------------|-----------|---------------|------|---------------|
| 1 | Ürün kartı / master listesi; stok miktarı ürün satırında | Ürünler **stok takip ekranı değil**; miktar yasak | Ürünler sayfası: kod, ad, marka, kategori, birim, ölçü yardımcıları; **qty yok** | Tablo kolonlarında miktar/maliyet yok; hub kartı “Ürünler” | `stock_products` master; bakiye ayrı tablo | Kullanıcı ürünlerde stok arar | Ürün listesinde `quantity` kolonu yok |
| 2 | Otomatik ürün kodu (STK-0001 vb.) | Sistem sıralı kod; kullanıcı kodu elle vermez | Backend `STK-{seq}`; formda readonly preview | Create modal’da kod önizleme | `product_code` unique, auto | Çakışma / race | Ardışık create farklı kod üretir |
| 3 | Marka / kategori / birim lookup | Master referanslar; birim `stock_units` | Dropdown’lar registry API’den; UTF-8 (C3-REV2) | Modal select alanları | FK + seed birimler | Latin-only validasyon yasak | Kiril ürün adı kaydedilir |
| 4 | Depo tanımı; depocu depo kapsamı | `user_warehouse_scopes`; ABAC filtre | Liste/ giriş/çıkış API’de warehouse scope | Depocu yalnız yetkili depoları görür | `stock_warehouses`, `user_warehouse_scopes` | Scope bypass | Yetkisiz depo 403/boş |
| 5 | Mal kabul = satınalma fişinden fiziksel giriş | Mal kabul ayrı sayfa; PO entegrasyonu Gate 3–4 | **Restart sonrası faz** — hub kartı pasif kalabilir | `stock.receipts` ikinci dalga | `RECEIPT_IN` movement | Erken PO bağlantısı | Bu fazda yazılmaz |
| 6 | Manuel giriş = talep → onay → post | `manual_stock_requests` workflow | Talep modal; onay/post ayrı aksiyon; gerekçe zorunlu | Receipts sayfası (2. faz) | status: pending/approved/posted | Onaysız stok artışı | Onaysız post bakiye artırmaz |
| 7 | Ürün çıkış; proje seçimi | **Proje zorunlu** (`PROJECT_ISSUE_OUT`) | Formda proje required; API 400/409 | Çıkış formu (2. faz) | `project_id` NOT NULL çıkışta | Projesiz çıkış | Proje olmadan 400 |
| 8 | Hareket listesi; audit | `stock_movements` + movement_no | Hareketler sayfası read-only liste (2. faz) | Tip badge i18n; qty işaretli | `listMovements` scope | Ham enum ekranda | Tipler çevrilmiş etiket |
| 9 | Negatif stok engeli | Backend reject; UI hata mesajı | `postMovement` öncesi bakiye kontrolü | Form hata alert | 409 INSUFFICIENT_STOCK | Race condition | Yetersiz miktar 409 |
| 10 | FIFO tüketim | CostEngine backend only | Çıkışta layer tüketimi; frontend hesaplamaz | Maliyet UI’da hesaplanmaz | `stock_cost_layers` | Frontend FIFO | Layer remaining doğru azalır |
| 11 | Maliyet görünürlüğü | `stock.cost.view` redaction | Null → “—” muted; tooltip | Stok Kontrol kolonları | API null cost fields | Sızıntı | Depocu maliyet görmez |
| 12 | m²/m³ yardımcı alanlar | Ana stok birimi değil; helper | Ürün formunda opsiyonel mm/m² alanları | Ürün modal ek alanlar | nullable kolonlar | m² ana bakiye | Bakiye `unit_code` ana birim |
| 13 | Ürün pasifleştirme | Soft disable; hareketli ürün silinmez | Modal onay (browser confirm yasak) | Danger modal | `is_active=0` | Silme yerine disable | Disable sonrası listede pasif badge |
| 14 | Kullanıcı akışı: master → giriş → kontrol → çıkış | Hub kartları + sidebar accordion | Hub → kartlar; sidebar registry children | Global AppShell accordion | `/api/nav` groups | Dağınık sayfa layout | Tek shell, registry nav |
| 15 | BOQ / talep / PO | Stok değil; satınalma modülü | Stok restart kapsamı dışı | — | — | Scope creep | Bu planda yok |

---

## 3. V2 kullanıcı iş akışı (referans)

1. **Ürün tanımla** — marka/kategori/birim seç, kod otomatik.
2. **Depo seç** — mal kabul veya manuel talep ile giriş.
3. **Onay** — manuel girişte yetkili onaylar.
4. **Stok kontrol** — depo bazlı miktar (+ maliyet yetkiliye).
5. **Proje çıkışı** — proje seç, FIFO düşüm.
6. **Hareketler** — audit izleme.

V3 restart **ilk ekran:** adım 1 (Hub + Ürünler) + sidebar/nav altyapısı.

---

## 4. V2’de çalışan ama V3’te değişen noktalar

| V2 | V3 değişiklik |
|----|----------------|
| `cost_uzs_per_m2` ana maliyet | `unit_cost` + transaction currency (Money) |
| `qty_m2_remaining` ana bakiye | `quantity` + ürün `unit_code` |
| Hardcoded UZS | Admin para birimi ayarları |
| Ürün sayfasında stok | Stok Kontrol sayfası |
| `navigation.js` hardcoded menü | `erp_pages` + `/api/nav` groups |
| Her sayfa kendi layout | Tek AppShell; content-only sayfalar |
| Browser `confirm()` | `entityEditModal` onay |

---

## 5. İlk ekran kabul kriterleri (Hub + Ürünler)

- [ ] **Onaylı sayfa modeli:** `docs/v3-spec/02-approved-module-hub-page-model.md` (referans: `projects.html`, `admin.html`)
- [ ] Stok hub registry’den kartları çeker (`is_active`/`is_visible`/perm).
- [ ] Ürünler listesi AppShell içinde; özel sidebar/topbar yok.
- [ ] Ürün create/edit modal; kod readonly.
- [ ] Listede miktar/maliyet kolonu yok.
- [ ] i18n tam; ham key yok (UI-29).
- [ ] Kullanıcı UI onayı.

---

## 6. Yeniden başlatma yasağı (hatırlatma)

- Mevcut karantina HTML/API üstüne feature ekleme.
- Satınalma, sevkiyat, envanter, bildirim, websocket.
- AppShell dışı layout.
- V2 okumadan iş akışı kurma.

---

## 7. Referans dosyalar

| Kaynak | Yol |
|--------|-----|
| Blueprint | `Fabrika-ERP-V2/docs/v3-spec/07-stock-full-blueprint.md` |
| UI sistem | `docs/v3-spec/01-central-ui-design-system.md` |
| Karantina migration | `database/migrations/stock/stock_0002_quarantine_module.sql` |
| Manifest (pasif) | `modules/stock/module.manifest.json` |
