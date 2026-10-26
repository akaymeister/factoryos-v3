# FactoryOS V3 — Stock V2 / V3 Rule Comparison

**Durum:** APPROVED BASELINE / UYGULAMA ÖNCESİ ONAYLI ANALİZ  
**Onay tarihi:** 2026-06-23  
**Kural:** ERP V2 UI alınmaz; ERP V2 yalnız iş mantığı referansıdır.

**Karar özeti:** V2 UI alınmaz; V2 iş mantığı referanstır; V3 UI Admin Panel standardıdır; BOQ stok değildir; BOQ eşleştirme zorunlu değildir; reçete/BOM ayrı konudur; stok hareketleri fiziksel silinmez.

| Konu | ERP V2 iş mantığı | FactoryOS V3 Gate kuralı | V3 Admin UI etkisi | Karar | Korunacak mı? | Değişecek mi? | Atılacak mı? | Gerekçe | Kabul kriteri |
|------|-------------------|--------------------------|--------------------|-------|---------------|----------------|--------------|---------|---------------|
| UI referansı | V2 stok ekranları iş akışını gösterir | Onaylı UI: Admin Panel + Projects modeli | AppShell, hub, tabs, card, table, modal | V2 UI yasak | Hayır | Evet | Evet | Kullanıcı V2 UI istemiyor | V2 HTML/layout kopyası yok |
| AppShell | V2 kendi menü/layout yapısına sahip | Global AppShell zorunlu | Sidebar/topbar global | V3 shell kullanılacak | Hayır | Evet | Evet | Sistem bütünlüğü | Stok sayfalarında özel sidebar/topbar yok |
| Sidebar | V2 menü yapısı ayrı | Registry `/api/nav.groups[].pages[]` | Accordion global | Registry nav | Hayır | Evet | Evet | Hardcoded menü yasak | Stock nav registry’den gelir, boş dönmez |
| Ürün master | Kod, ad, marka, birim, ölçü, depo, fiyat, stok alanları aynı ürün satırında | Ürünler stok takip ekranı değildir | Ürün listesi master tablo | Master ayrıştırılacak | Kısmen | Evet | Kısmen | Stok/maliyet ayrı ekrana taşınmalı | Ürün tablosunda quantity/cost yok |
| Ürün kodu | `nextProductCodeFromDb` ile otomatik ve unique | Sistem kodu backend üretir | Kod readonly preview | Korunacak | Evet | Kısmen | Hayır | Kullanıcı manuel kodla çakışma yaratmamalı | Create sonrası `STK-*` unique |
| Ürün adı | Marka + malzeme + ölçü ile sistem adı | UTF-8 serbest, field validation iş kuralı odaklı | Modalda açıklayıcı alanlar | Sadeleştirilecek | Kısmen | Evet | Hayır | Otomatik ad faydalı, ama V3 UX sade olmalı | Duplicate ürün adı engellenir |
| Marka | Marka CRUD, unbranded sistem markası, duplicate engeli | Master data registry/API | Modal/select + ayrı master sayfa | Korunacak | Evet | Kısmen | Hayır | Ürün sınıflandırması gerekli | Duplicate marka engellenir |
| Kategori | V2 stok tarafında sınıflandırma ihtiyacı var | Kategori/alt kategori master | Ürün formu lookup + ayrı sayfa | Korunacak | Evet | Evet | Hayır | Ürün filtreleme için gerekli | Kategori select i18n ve UTF-8 uyumlu |
| Birim | `units` tablosu, m2/adet/kg/plaka | Ana stok birimi ürünün `unit_code` alanıdır | Birim dropdown | Korunacak | Evet | Evet | Hayır | FIFO ana birimle çalışmalı | Birim olmadan ürün kaydı reddedilir |
| m²/m³ helper | m² ana stok ve maliyet modeli; m³ yardımcı | m²/m³ ana stok hesabı değildir | Ürün modalında opsiyonel ölçü helper | Helper olarak kalacak | Kısmen | Evet | Kısmen | Ölçü faydalı, ana muhasebe yanlış | Balance ana birim üzerinden |
| Ürün fiyatı | Ürün kartında `unit_price`, UZS/USD alanları | Money altyapısı; maliyet redaction | Ürünlerde maliyet gösterimi yok | Ayrılacak | Hayır | Evet | Kısmen | Ürün master maliyet ekranı değil | Ürün listesinde fiyat/maliyet yok |
| Depo master | `warehouses` + `warehouse_subcategories` | `stock_warehouses`, `warehouse_type`, scope | Depolar sayfası Admin card/table | Yeniden modellenecek | Kısmen | Evet | Kısmen | V2 alt kategori depo yerine stok tipi/scope gerekli | Depo CRUD ve type badge |
| Ürünün depo bağı | Ürün master `warehouse_id` / subcategory taşır | Depo bazlı bakiye ayrı olmalı | Ürün formunda tek depo zorunlu değil | Değişecek | Hayır | Evet | Evet | Aynı ürün birden çok depoda bulunabilir | Balance `product_id + warehouse_id` |
| Depo kapsamı | V2 kısmi depo seçimi doğrular | `user_warehouse_scopes` ABAC | Kullanıcı yalnız yetkili depo görür | Korunup güçlenecek | Evet | Evet | Hayır | Güvenlik ve operasyon sınırı | Yetkisiz depo API’de görünmez |
| Stok giriş | `recordMovementIn` ürün stokunu artırır, movement ve layer yazar | Manual giriş talep + onay + post; mal kabul fiziksel giriş | Giriş ekranı status tablosu + modal | Ayrıştırılacak | Kısmen | Evet | Hayır | Kontrolsüz stok artışı riskli | Onaysız talep bakiye artırmaz |
| Mal kabul | `createGoodsReceipt` PO satırı kabul edince `recordMovementIn` çağırır | Satınalma siparişi stok değildir; mal kabul stoktur | Mal kabul ayrı ekran/faz | Korunacak | Evet | Kısmen | Hayır | Fiziksel kabul doğru sınır | PO tek başına balance artırmaz |
| Satınalma fiyatı | PO satırı fiyat/kur taşır, mal kabul maliyete geçirir | Money transaction currency | Maliyet yetkiye bağlı | Korunup modernize edilecek | Evet | Evet | Hayır | Maliyet kaynağı satınalma olmalı | CostEngine transaction currency kaydı |
| Açık PO blokajı | Açık satınalma varken manuel stok artışı engellenir | Kaynak disiplinleri korunur | Manual girişte uyarı/error | Korunacak | Evet | Kısmen | Hayır | Çifte stok girişi engellenir | Açık PO varsa manual post reddedilir |
| Stok çıkış | `recordMovementOut` proje zorunlu, FIFO tüketir | `project_id` zorunlu | Çıkış formunda proje required | Korunacak | Evet | Kısmen | Hayır | Proje maliyeti ve takip gerekir | Projesiz çıkış 400/409 |
| Negatif stok | Backend mevcut stok ve FIFO kontrolü yapar | Backend invariant | UI hata mesajı gösterir | Korunacak | Evet | Hayır | Hayır | Frontend guard yeterli değil | Yetersiz stok 409 |
| FIFO tüketim | `consumeFifoM2ForOut`: aynı proje, genel, diğer proje sırası | CostEngine backend-only | FIFO detayı hesaplanmaz | Mantık korunacak | Evet | Evet | Hayır | Doğru maliyet ve proje önceliği | Layer remaining doğru azalır |
| FIFO ana alanı | `qty_m2_remaining`, `cost_uzs_per_m2` | `quantity_remaining`, `unit_cost_transaction` | UI’da ana birim gösterilir | Değişecek | Hayır | Evet | Evet | m²/UZS teknik borç | Ana birim FIFO |
| Maliyet görünürlüğü | Admin/super admin maliyet görebilir | `stock.cost.view` redaction | Yetkisizlere `—` | Korunacak | Evet | Kısmen | Hayır | Veri sızıntısı önlenmeli | Permission yoksa cost null |
| Hareket listesi | `listMovements` ürün/tip/proje filtreler | Audit/history korunur | Read-only hareket tablosu | Korunacak | Evet | Kısmen | Hayır | Operasyon geçmişi gerekli | Ham enum değil i18n badge |
| Hareket düzeltme | Void/replace var; bazı akışlarda movement silinir | Immutable audit tercih edilir | Gerekçeli modal | Değişecek | Kısmen | Evet | Kısmen | Silme audit riskidir | Void/reversal kaydı korunur |
| Gerekçe | Void/replace açıklama zorunlu | Modal confirmation, `confirm()` yasak | Danger modal + textarea | Korunacak | Evet | Kısmen | Hayır | Denetlenebilirlik | Gerekçesiz işlem reddedilir |
| Project link | PO ve stok hareketleri proje bağlar | Proje çekirdeği V3’te aktif | Proje select/filter | Korunacak | Evet | Kısmen | Hayır | Proje bazlı maliyet/çıkış | Sadece aktif projeler seçilir |
| Purchase link | PR → PO → goods receipt → stock movement | Purchasing ve stock ayrımı korunur | Satınalma ve mal kabul ayrı ekranlar | Korunacak | Evet | Kısmen | Hayır | Sorumluluk ayrımı | Satınalma rolü stok post edemez |
| BOQ ve stok ilişkisi | BOQ proje ihtiyacı / keşif / teslim planı kaydıdır; stok hareketi değildir | BOQ stok oluşturmaz; BOQ ile stok ürünü eşleştirmek zorunlu değildir | Bu ilişki stok temel UI'da zorunlu ekran değildir; sevkiyat/proje teslim modülünde opsiyonel ele alınır | Stok temelinden ayrılacak | Hayır | Evet | Kısmen | BOQ iş kapsamıdır, fiziksel depo gerçeği değildir | BOQ ekleme/seçme/eşleştirme stok artırmaz; stok yalnız mal kabul veya onaylı manuel girişle oluşur |
| Sevkiyat ve BOQ | Proje teslim/kalan takibi stok hareketinden ayrı yorumlanmalı | Sevkiyat modülünde proje BOQ'su üzerinden varsa eşleştirme yapılabilir | Sevkiyat stok düşüşü ve BOQ/proje kalan takibi ayrı tasarlanır; çift düşüş engellenir | Sonraki faza bırakılacak | Kısmen | Evet | Hayır | BOQ eşleştirme stok restart step 1'i bloke etmemeli | Sevkiyat modülü tasarlanana kadar stok temel modülünde BOQ eşleştirme zorunluluğu yoktur |
| Reçete / BOM / üretim | MDF/sunta/aksesuar gibi malzemeler işlenerek dolap/masa/panel olabilir | Bu dönüşüm BOQ-stok eşleştirme değil, reçete/BOM/üretim konusudur | Ayrı modül/bölüm olarak ele alınır; stok temel fazına dahil edilmez | Kapsam dışı | Hayır | Evet | Hayır | Hammadde → bitmiş ürün dönüşümü basit stok çıkış/girişten farklıdır | Stok ilk fazında hammadde → bitmiş ürün dönüşümü yapılmaz |
| Sevkiyat | V2/blueprint hazırlık alanı | Sonraki faz | Hub kartı pasif veya gizli | Ertelenecek | Hayır | Evet | Hayır | İlk restart scope küçük kalmalı | İlk fazda sevkiyat yok |
| Envanter/zimmet | Stoktan ayrı düşünülmeli | Ayrı modül veya ayrı gate | Stok UI’da açılmaz | Ertelenecek | Hayır | Evet | Hayır | Scope creep engeli | İlk fazda envanter yok |
| i18n | V2 teknik/hardcoded metinler olabilir | TR/EN/RU/UZ, ham key yok | Tüm label/button/error i18n | V3 standardı | Hayır | Evet | Evet | Central UI kuralı | Locale sync missing 0 |
| UTF-8 | V2 `toUpperTr` normalize eder | Kiril/Latin global yasak yok | Formlar UTF-8 kabul eder | V3 standardı | Kısmen | Evet | Hayır | C3-REV2 kararı | Kiril ürün/marka adı bloklanmaz |
| Import | V2 Excel ürün import var | Ayrı action permission | Ürünler toolbar opsiyonel | Sonraki faz | Kısmen | Evet | Hayır | İlk faz sade kalmalı | Import kullanıcı onayıyla açılır |
| Permissions | V2 `module.stock` + granular OR | Registry permission/action gate | `data-perm` + API gate | V3’e taşınacak | Kısmen | Evet | Hayır | Frontend gizleme yeterli değil | Yetkisiz API 403 |
| Registry | V2 hardcoded route/menu | Manifest + `erp_pages/cards/actions` | Hub kartları registry’den | V3 standardı | Hayır | Evet | Evet | Global nav kuralı | Register sonrası nav doğru |
| Karantina | V2’de yok | Stock restart onaysız aktifleşmez | Karantina sayfası korunur | Şimdilik korunacak | Evet | Hayır | Hayır | Mevcut stabil durum | Stock kullanıcı onayı olmadan nav’da yok |

## Son Karar

FactoryOS V3 stok modülü ERP V2'nin iş davranışlarını kontrollü biçimde taşıyacak, ancak ERP V2 UI'ını hiçbir biçimde taşımayacaktır. Uygulama sırası ve UI dili FactoryOS V3 Admin Panel standardına bağlı kalacaktır.
