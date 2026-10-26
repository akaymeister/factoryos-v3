# FactoryOS V3 — Stock V2 Business Logic Analysis

**Durum:** APPROVED BASELINE / UYGULAMA ÖNCESİ ONAYLI ANALİZ  
**Onay tarihi:** 2026-06-23  
**Kapsam:** ERP V2 iş mantığı / veri akışı incelemesi  
**Kesin not:** ERP V2 UI, menü yapısı, HTML layout, buton/tablo/form tasarımı **referans değildir**.

**Karar özeti:** V2 UI alınmaz; V2 iş mantığı referanstır; V3 UI Admin Panel standardıdır; BOQ stok değildir; BOQ eşleştirme zorunlu değildir; reçete/BOM ayrı konudur; stok hareketleri fiziksel silinmez.

## Amaç

Stok modülünü yeniden yazmadan önce ERP V2'de çalışan stok iş kurallarını ayırmak. Bu belge yalnızca davranış, servis ve veri akışı referansıdır; FactoryOS V3 UI referansı Admin Panel modelidir.

## ERP V2'den UI Alınmayacağı Notu

ERP V2 arayüzü kopyalanmayacak. V2 sol menüsü, sayfa düzeni, tablo görünümü, buton yerleşimi, renk/font/spacing kararları ve frontend HTML dosyaları FactoryOS V3'e taşınmayacak. V2 yalnızca backend davranışı, transaction akışı, stok hareket disiplini, FIFO ve satınalma/mal kabul bağlantısı için incelendi.

## V2 Ürün Master İş Mantığı

Kaynaklar: `Fabrika-ERP-V2/backend/services/stockProductService.js`, `stockBrandService.js`, `stockController.js`, `stockRoutes.js`.

- Ürün oluşturma `createProduct()` üzerinden yürür. Gerekli alanlar: malzeme/ürün tanımı, birim, depo ve alt kategori.
- Ürün kodu `nextProductCodeFromDb(pool)` ile üretilir; çakışma olursa 5 denemeye kadar tekrar denenir.
- Ürün adı sistem tarafından oluşturulur: markalı üründe `MARKA — MALZEME – ölçü`, markasız üründe `MALZEME – ölçü`.
- Marka boşsa `unbranded` / `Markasız` sistem markası oluşturulur veya kullanılır.
- Marka adları büyük harfe normalize edilir, case-insensitive duplicate engellenir.
- Birim `units` tablosundan doğrulanır.
- Ürün kartında V2 teknik olarak `unit_price`, `list_fx_uzs_per_usd`, `unit_price_usd`, `stock_qty`, `stock_m2`, `stock_pieces`, `stock_m3` gibi alanlar taşır.
- Hareket görmüş ürün silinmez; V3'te bu davranış soft disable / inactive modeline çevrilmelidir.

## V2 Stok Giriş İş Mantığı

Kaynaklar: `stockMovementService.js`, `purchasingService.js`.

- Giriş kaynakları `MANUAL_STOCK_IN`, `STOCK_ADJUSTMENT`, `RETURN_IN`, `OPENING_BALANCE`, `PURCHASE_RECEIPT` olarak ayrılır.
- API/manual girişte `PURCHASE_RECEIPT` yasaktır; satınalma mal kabul servisi tarafından açılır.
- `recordMovementIn()` transaction içinde ürün satırını kilitler, miktarları hesaplar, ürün stok alanlarını artırır, `stock_movements` kaydı oluşturur ve FIFO layer ekler.
- V2'de proje seçimi giriş için de zorunlu hale getirilmiş görünür; `projectId` yoksa `api.stock.project_required` döner.
- Açık satınalma satırı olan ürüne manuel stok artışı engellenir; mal kabul akışı `bypassOpenPurchaseBlock` ile geçer.
- Giriş sonrası etkilenen veri: ürün stok alanları, `stock_movements`, `stock_cost_layers`, kaynak mal kabul ise `goods_receipt_items.stock_movement_id`.
- Maliyet toplamları `line_total_uzs`, `line_total_usd`, `fx_uzs_per_usd`, `input_currency` ile hareket kaydına yazılır.

## V2 Stok Çıkış İş Mantığı

Kaynaklar: `stockMovementService.js`, `stockCostLayerService.js`.

- `recordMovementOut()` ürün, depo/ürün stok alanları, miktar ve proje bilgisini transaction içinde işler.
- `projectId` zorunludur; yoksa `api.stock.project_required`, pasif/geçersizse `api.stock.project_invalid`.
- Negatif stok engeli backend'dedir: ürünün mevcut `stock_m2` / `stock_qty` değeri çıkış miktarından küçükse işlem reddedilir.
- FIFO tüketim `consumeFifoM2ForOut()` ile yapılır.
- Çıkış hareketi `stock_movements` içine `movement_type='out'`, `ref_type='project'`, `ref_id=projectId`, `cogs_uzs_total` ile yazılır.
- V3'te proje zorunluluğu korunmalı; ancak ana miktar modeli m² değil ürün birincil birimi olmalıdır.

## V2 Hareket İş Mantığı

Kaynaklar: `stockMovementService.js`, `stock_movements` şema patchleri.

- Hareket listesi `listMovements()` ile ürün, hareket tipi, proje ve pagination filtrelerini destekler.
- Hareket tipleri pratikte `in`, `out`, `adjustment` ve kaynak alanlarıyla (`movement_source`) ayrılır.
- Hareketler ürün, kullanıcı, miktar, birincil miktar/birim, ref tipi/id, not, maliyet ve satınalma bağlantısı taşır.
- Düzeltme akışı V2'de `void` ve `replace` fonksiyonları ile yapılır.
- V2 teknik borcu: bazı void akışlarında hareket kaydı silinir (`DELETE FROM stock_movements`). V3'te audit bütünlüğü için silme yerine ters kayıt / void status tercih edilmelidir.
- Açıklama/gerekçe zorunluluğu korunmalı; browser `confirm()` değil V3 modal kullanılmalıdır.

## V2 FIFO / Maliyet İş Mantığı

Kaynaklar: `stockCostLayerService.js`, `004_product_currency_i18n_fifo.sql`.

- V2 FIFO layer tablosu `stock_cost_layers` ürün, giriş hareketi, kalan m², m² başına UZS/USD maliyet, currency ve kur tutar.
- `addLayer()` giriş hareketinden sonra layer oluşturur.
- `consumeFifoM2()` en eski layerdan başlayarak m² tüketir.
- `consumeFifoM2ForOut()` proje öncelikli tüketim uygular: aynı proje layerları, genel/projesiz layerlar, sonra diğer proje layerları.
- Korunacak davranış: FIFO backend-only, layer kilitleme, yetersiz layerda hata, COGS hesaplama.
- Değiştirilecek davranış: `qty_m2_remaining` ve `cost_uzs_per_m2` ana model olmayacak; V3 unit-cost CostEngine ürünün ana birimi ve Money altyapısı ile çalışacak.

## V2 Depo İş Mantığı

Kaynaklar: `warehouseService.js`, `005_warehouses_and_product_ext.sql`, `stockProductService.js`.

- V2 depo modeli `warehouses` ve `warehouse_subcategories` şeklindedir.
- Ürün kartında depo ve alt kategori zorunlu hale getirilmiştir.
- Alt kategori seçilen depoya ait değilse işlem reddedilir.
- Alt kategori, içinde ürün varsa silinemez.
- V2'de ürünün depo/subcategory alanı master üzerinde tutulur; V3'te depo bazlı bakiye `product_stock_balances` gibi ayrı balance tablosunda tutulmalı, ürün master tek depoya hapsedilmemelidir.
- V3 `warehouse_type` ve `user_warehouse_scopes` ile ABAC filtreleri uygulanmalıdır.

## V2 Satınalma / Mal Kabul İlişkisi

Kaynaklar: `purchasingService.js`, `006_purchasing_module.sql`.

- Satınalma siparişi tek başına stok artırmaz.
- Satınalma talebi, PO ve BOQ stok oluşturmaz; stok yalnızca mal kabul veya onaylı manuel stok girişi sonrası oluşur.
- Fiziksel stok girişi `createGoodsReceipt()` içinde mal kabul satırı kabul edildiğinde oluşur.
- Mal kabul siparişi kilitler, `goods_receipts` ve `goods_receipt_items` oluşturur, kalan miktardan fazla kabulü engeller.
- Kabul edilen miktar için ürün/depo/alt kategori doğrulanır.
- `recordMovementIn()` `movementSource='PURCHASE_RECEIPT'`, `purchaseOrderId`, `goodsReceiptId` ile çağrılır.
- `purchase_order_items.qty_received` güncellenir ve sipariş receipt status yeniden hesaplanır.
- Fiyat/kur bilgisi satınalma satırından gelir; mal kabul fiziksel giriş, fiyatlandırma ise satınalma sorumluluğu olarak ayrılmalıdır.

## BOQ / Sevkiyat / Reçete Ayrımı

- BOQ proje ihtiyacı, keşif, teslim planı veya iş kapsamı kaydıdır; stok değildir.
- BOQ'ye ürün eklemek, BOQ'den ürün seçmek veya BOQ kalemini stok ürünüyle eşleştirmek stok oluşturmaz.
- BOQ ile stok ürünü eşleştirmek zorunlu değildir ve stok temel implementasyonunu bloke etmez.
- BOQ kalan/teslim takibi stok temel modülü değil, ileride sevkiyat veya proje teslim modülü kapsamında ele alınmalıdır.
- Sevkiyat modülünde proje BOQ'su üzerinden ürün seçimi veya opsiyonel BOQ-stok eşleştirmesi yapılabilir; bu karar sevkiyat tasarımında ayrıca netleştirilir.
- Sevkiyat stoktan düşebilir veya daha önce proje çıkışı yapılmışsa yalnız teslim/kalan takibi yapabilir; çift stok düşüşü engellenmelidir.
- MDF, sunta, kenar bandı, menteşe gibi hammaddelerin işlenip dolap/masa/panel gibi bitmiş ürüne dönüşmesi BOQ-stok eşleştirme değildir.
- Bu dönüşüm reçete, BOM, ürün ağacı veya üretim modülü konusudur; stok temel fazı reçete/BOM çözmez.

## V2 Proje Bağlantısı

Kaynaklar: `stockMovementService.js`, `purchasingService.js`.

- V2 çıkışta proje zorunludur.
- Mal kabulde siparişin `project_id` alanı yoksa stok girişi reddedilir.
- FIFO çıkışında proje önceliği vardır: önce aynı proje stoğu, sonra genel stok, sonra diğer proje stoğu.
- V3'te `stock.out` için `project_id` zorunlu kalmalı. Cross-project veya unallocated stock kullanımı gerekiyorsa ayrı permission ile açılmalıdır.

## Korunacak Davranışlar

- Otomatik ürün kodu ve unique ürün kodu.
- Marka/kategori/birim master referansları.
- Ürün master ile stok takip ekranının ayrılması.
- Backend transaction + row lock disiplini.
- Negatif stok engeli.
- FIFO layer mantığı ve backend-only COGS.
- Mal kabulün fiziksel stok girişi olması.
- Satınalma siparişinin tek başına stok artırmaması.
- Satınalma talebi, PO ve BOQ'nun tek başına stok oluşturmaması.
- Proje zorunlu stok çıkışı.
- Gerekçeli void/replace yaklaşımı.
- Permission + maliyet redaction prensibi.

## Değiştirilecek Davranışlar

- Ürün depo bağı master üzerinde değil, depo bazlı balance üzerinden kurulacak.
- m² ana stok hesabı yerine ürün birincil birimi kullanılacak.
- UZS hardcode yerine Money / transaction currency altyapısı kullanılacak.
- Hareket silme yerine void / reversal / immutable audit modeli kurulacak.
- Manual giriş doğrudan stok artırmak yerine talep + onay + post modeline alınacak.
- V2 granular permission adları V3 registry permission standardına taşınacak.
- BOQ kalan/teslim takibi stok temelinden ayrılıp sevkiyat/proje teslim tasarımına bırakılacak.

## Atılacak Teknik Borçlar

- ERP V2 UI ve frontend HTML.
- `stock_m2`, `qty_m2_remaining`, `cost_uzs_per_m2` ana model varsayımı.
- Ürünler sayfasında stok miktarı/maliyet gösterimi.
- Frontend maliyet veya FIFO hesabı.
- Eski `SYSTEM` / `UZS` currency varsayımları.
- Hareket kaydını fiziksel silen düzeltme akışı.
- Patch/kolon var mı diye çalışan geriye uyumluluk dalları.
- Ürünü tek depo/alt kategoriye bağlayan master tasarım.
- BOQ-stok eşleştirmesini stok temel modülünün zorunlu şartı sayan yaklaşım.
- Reçete/BOM/üretim dönüşümünü stok temel giriş/çıkış akışı içinde çözmeye çalışma.
