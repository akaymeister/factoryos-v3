# FactoryOS V3 — Stock Admin UI Implementation Plan

**Durum:** APPROVED BASELINE / UYGULAMA ÖNCESİ ONAYLI ANALİZ  
**Onay tarihi:** 2026-06-23  
**UI referansı:** FactoryOS V3 Admin Panel + Projects hub/list modeli  
**Kesin not:** ERP V2 UI kullanılmayacak.

**Karar özeti:** V2 UI alınmaz; V2 iş mantığı referanstır; V3 UI Admin Panel standardıdır; BOQ stok değildir; BOQ eşleştirme zorunlu değildir; reçete/BOM ayrı konudur; stok hareketleri fiziksel silinmez.

## Amaç

Stok modülünün FactoryOS V3 içinde doğal, kurumsal ve kompakt görünmesi için Admin Panel UI standardına göre uygulama planı belirlemek. Bu belge sayfa yazmaz; stok karantinasını bozmaz.

## UI Referansı: FactoryOS V3 Admin Panel

Referans dosyalar:

- `frontend/public/admin.html`
- `frontend/public/projects.html`
- `docs/v3-spec/02-approved-module-hub-page-model.md`
- `packages/ui/js/app-shell.js`
- `packages/ui/css/shell.css`
- `packages/ui/js/entity-modal.js`

Stok sayfaları Admin Panel ve Projects ile aynı görsel ailede olmalıdır: AppShell, breadcrumb, kompakt header, tab/panel yapısı, kartlar, filtre barı, tablo wrapper, modal form ve ortak button sınıfları.

## ERP V2 UI Kullanılmayacak Kuralı

- V2 sol menüsü alınmayacak.
- V2 sayfa layout'u alınmayacak.
- V2 tablo/form/button görünümü alınmayacak.
- V2 frontend HTML dosyaları taşınmayacak.
- Stok sayfalarında özel sidebar/topbar kopyası olmayacak.
- Eski ekranlar sadece iş akışı terimlerini anlamak için okunabilir.

## Global AppShell Standardı

Her stok ekranı:

- `fos-app`, `fos-sidebar`, `#fosNav`, `fos-topbar`, `fos-content` iskeletini kullanır.
- `initI18n('/locales')`, `initAppShell()`, `applyPermissionGate()` ile başlar.
- Topbar ve sidebar global shell’den gelir.
- `data-perm` / API permission gate birlikte kullanılır.
- Render sonrası `applyTranslations()` çağrılır.
- Inline style kullanılmaz.

## Sidebar Accordion Standardı

- Menü kaynağı registry/manifesttir; hardcoded stok menüsü yoktur.
- `/api/nav.groups[].pages[]` stok alt sayfalarını döndürür.
- Hub item: `stock.html` veya onaylanan V3 path.
- Alt ekranlar hash veya panel path standardıyla kayıtlanır: `stock.html#products`, `stock.html#warehouses` gibi.
- Açılan accordion gövdesi boş dönmez.
- Her alt öğe geçerli `href` + görünür i18n metni taşır.
- `is_active=0`, `is_visible=0` veya permission yoksa sayfa görünmez.

## Stok Hub UI Planı

Amaç: Stok modülüne giriş ve operasyon ekranlarına kontrollü geçiş.

Yapı:

- Breadcrumb: `module.stock.name`
- Page header: `h1` Stok, subtitle, sağda `common.refresh`
- Sekmeler: ilk fazda `hub` + `products`; sonraki fazlarda yeni sekmeler registry ile açılır.
- Hub panel: `fos-hub-grid` + `fos-kpi-grid`
- Hub kartları registry `erp_page_cards` üzerinden gelir.
- KPI örnekleri: ürün sayısı, depo sayısı, düşük stok sayısı, bekleyen mal kabul/talep sayısı.
- Pasif faz kartları ya görünmez ya da “sonraki faz” badge ile pasif gösterilir; kullanıcı onayı olmadan canlı link olmaz.

İlk faz kuralı:

- Sadece **Stok Hub + Ürünler** aktif olur.
- Depolar/Markalar/Kategoriler/Birimler gerekiyorsa ürün formu için minimal lookup API olarak hazırlanır; ayrı UI fazı kullanıcı onayına bağlıdır.
- İlk fazda BOQ eşleştirme ekranı yoktur.
- İlk fazda sevkiyat/proje teslim UI yoktur.
- İlk fazda reçete/BOM/üretim UI yoktur.

## Ürünler UI Planı

Amaç: Ürün master yönetimi. Stok miktarı takip ekranı değildir.

Panel:

- `section.fos-panel#panel-products`
- `div.fos-card.fos-form-section`
- `fos-page-header fos-page-header-compact`
- Sağ üstte `Yeni Ürün` primary button
- Filtre barı: arama, marka, kategori, birim, aktif/pasif
- Tablo: `fos-table-wrap` + `fos-table`

Tablo kolonları:

- Ürün kodu
- Ürün adı / açıklama
- Marka
- Kategori
- Birim
- Ölçü yardımcıları (gerekiyorsa)
- Durum
- İşlemler

Tabloda olmayacaklar:

- Depo bazlı stok miktarı
- Toplam stok değeri
- FIFO maliyet
- COGS

Ürün modal:

- `entityEditModal` / `createEntityModalController`
- Ürün kodu readonly preview
- Ad/açıklama, marka, kategori, birim, ölçü yardımcıları
- Save/Cancel modal footer standardı
- Disable/aktif-pasif ayrı onay modalı

## Depolar UI Planı

Amaç: Depo master ve scope tanımı. Ürün masterdan ayrı tutulur.

Panel:

- Kompakt header + `Yeni Depo`
- Depo kartları veya kompakt tablo
- Warehouse type badge: ör. ana depo, satınalma/mal kabul, proje, geçici
- Scope bilgisi ayrı admin yetkisiyle yönetilir.

V3 kararı:

- Depo bazlı bakiye ayrı tabloda tutulur.
- Ürün master tek depoya bağlanmaz.
- Kullanıcı yalnız yetkili depoları görür.

## Stok Kontrol UI Planı

Amaç: Depo bazlı bakiye ve yetkili maliyet görünürlüğü.

Panel:

- KPI kartları: toplam SKU, kritik stok, depo sayısı, bekleyen hareket
- Filtreler: depo, ürün, marka/kategori, kritik stok, arama
- Tablo: ürün, depo, birim, miktar, rezerve/uygun miktar, son hareket
- Maliyet kolonları sadece `stock.cost.view` ile görünür.
- Yetki yoksa API maliyet alanlarını null/redacted döndürür; UI `—` gösterir.

## Stok Giriş / Çıkış UI Planı

Stok Giriş:

- Manuel giriş doğrudan stok artırmaz; talep + onay + post modeli.
- Mal kabul fiziksel giriştir ve satınalma siparişiyle bağlantılıdır.
- Form alanları: ürün, depo, miktar, birim, kaynak, gerekçe/not, maliyet alanları yetkiye bağlı.
- Bekleyen talepler kompakt tablo ve status badge ile gösterilir.

Stok Çıkış:

- Proje zorunludur.
- Form alanları: proje, depo, ürün, miktar, birim, not/gerekçe.
- Yetersiz stok backend 409 verir; UI `fos-alert-error` gösterir.
- FIFO detayları frontend’de hesaplanmaz; sadece işlem sonucu/audit görünür.

## Hareketler UI Planı

- Read-only hareket listesi ana davranıştır.
- Filtreler: tarih, ürün, depo, proje, hareket tipi, kaynak.
- Tipler badge/i18n ile gösterilir; ham enum gösterilmez.
- Void/replace aksiyonları ayrı permission ve modal gerekçe ile yapılır.
- Hareket silme UI’da yoktur; V3 kararına göre void/reversal kaydı korunur.

## BOQ / Sevkiyat / Reçete UI Kapsam Dışı Notu

- BOQ stok UI'nın zorunlu parçası değildir.
- Stok ilk faz UI planına BOQ eşleştirme ekranı eklenmez.
- Proje BOQ'su üzerinden ürün seçimi veya BOQ kalan/teslim takibi gerekiyorsa bu karar sevkiyat/proje teslim modülü tasarlanırken ayrıca ele alınır.
- Sevkiyat stoktan düşüş yapacaksa stok çıkışlarıyla çift düşüş engellenmelidir; daha önce proje çıkışı yapılmışsa sevkiyat yalnız teslim/kalan takibi yapabilir.
- MDF, sunta, kenar bandı, menteşe gibi hammaddelerin işlenip dolap/masa/panel gibi bitmiş ürüne dönüşmesi stok temel UI konusu değildir.
- Reçete/BOM/ürün ağacı/üretim UI'si ayrı modül veya ileriki faz konusudur.

## Modal/Form Standardı

- `entityEditModal` kullanılacak.
- Browser `confirm()` yasak.
- `fos-field`, `fos-alert`, `fos-modal-footer`, `fos-btn-primary`, `fos-btn-secondary` standardı korunur.
- Hata mesajları i18n key üzerinden gelir.
- UTF-8 serbesttir; Kiril/Latin genel yasağı yoktur.
- Teknik identifier alanlarında ASCII kısıtı ancak açık entegrasyon gerekçesiyle ve kullanıcı onayıyla eklenebilir.

## Tablo/Filtre Standardı

- Filtreler `fos-users-filter-bar` veya aynı görsel ailede ortak filtre barı.
- Tablolar `fos-table-wrap` içinde `fos-table`.
- İşlemler kolonu sağda, `fos-table-actions-col`.
- Boş durum `fos-empty-state` veya kart içi sade mesaj.
- Refresh page header sağında.
- Liste aksiyonları küçük butonlarla (`fos-btn-sm`) ve aynı renk anlamlarıyla.

## İlk Faz UI Sırası

1. Stok Hub
2. Ürünler
3. Depolar
4. Markalar / Kategoriler / Birimler
5. Stok Kontrol
6. Stok Giriş
7. Stok Çıkış
8. Hareketler

Bu plan sıralamadır; bu görevde hiçbir sayfa yazılmaz.

İlk faz odağı ürün master, depo, stok kontrol, giriş/çıkış ve hareketlerdir. BOQ eşleştirme, sevkiyat UI ve reçete/BOM/üretim UI stok temel fazına dahil değildir.

## Kabul Kriterleri

- ERP V2 UI kopyası yok.
- Global AppShell dışında sidebar/topbar yok.
- Sidebar accordion registry’den gelir ve boş dönmez.
- Hub kartları registry/API’den gelir.
- Ürünler sayfasında stok miktarı/maliyet gösterilmez.
- Maliyet alanları `stock.cost.view` olmadan görünmez ve API redaction uygulanır.
- Proje zorunlu çıkış UI ve API’de tutarlı.
- Stok girişte manual request/approval/post ayrımı görünür.
- Modal/form/button/table/empty/error stilleri Admin Panel ile aynı ailede.
- Tüm metinler i18n; ham key yok.
- Inline style yok.
- Karantina kullanıcı onayı olmadan bozulmaz.
- BOQ ekleme/seçme/eşleştirme UI'si stok temel fazında zorunlu değildir ve stok oluşturmaz.
- Reçete/BOM/üretim dönüşümü stok temel fazında yapılmaz.
