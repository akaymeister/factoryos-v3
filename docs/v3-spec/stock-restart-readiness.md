# FactoryOS V3 — Stock Restart Readiness

**Durum:** APPROVED BASELINE / UYGULAMA ÖNCESİ HAZIRLIK  
**Tarih:** 2026-06-23  
**Kapsam:** Stok yeniden yazımı öncesi karar kilidi

## Amaç

Stok modülünü yeniden yazmaya başlamadan önce analiz kararlarını sabitlemek, karantina durumunu korumak ve ilk implementasyon sınırını netleştirmek.

## Mevcut Durum: Stok Karantinada

- `stock` modülü karantinada kalır.
- Kullanıcı açık onayı olmadan modül aktif edilmez.
- Kod, API, DB, manifest ve UI değişikliği bu readiness belgesiyle yapılmaz.
- Eski `stock-*.html` sayfaları referans alınmaz.

## Onaylanan Analiz Dokümanları

1. `docs/v3-spec/stock-v2-business-logic-analysis.md`
2. `docs/v3-spec/stock-v3-admin-ui-implementation-plan.md`
3. `docs/v3-spec/stock-v2-v3-rule-comparison.md`

Bu üç doküman **APPROVED BASELINE / UYGULAMA ÖNCESİ ONAYLI ANALİZ** olarak işaretlenmiştir.

## Kesinleşen Kararlar

- ERP V2 UI kullanılmaz.
- ERP V2 yalnızca iş mantığı referansıdır.
- FactoryOS V3 UI referansı Admin Panel + Projects modelidir.
- Global AppShell kullanılacaktır.
- Sidebar accordion global shell davranışıdır.
- Stok sayfaları kendi sidebar/topbar kopyasını taşımaz.
- BOQ stok oluşturmaz.
- BOQ ile stok ürünü eşleştirmek zorunlu değildir.
- BOQ eşleştirme varsa sevkiyat/proje teslim modülü kararıdır.
- MDF/sunta gibi malzemelerin işlenip dolap olması BOQ eşleştirme değil, reçete/BOM/üretim konusudur.
- Reçete/BOM stok temel fazına dahil değildir.
- Stok hareketleri fiziksel silinmez; void/reversal/correction mantığıyla düzeltilir.
- Satınalma talebi stok oluşturmaz.
- PO stok oluşturmaz.
- Fiziksel stok yalnızca mal kabul veya onaylı manuel stok girişi sonrası oluşur.
- Ürünler sayfası stok takip ekranı değildir.
- Ürünler sayfasında stok miktarı ve maliyet gösterilmez.
- Stok miktarı Stok Kontrol ekranında gösterilir.
- Stok çıkışta proje bağlantısı zorunludur.
- FIFO backend CostEngine mantığında çalışır.
- Maliyet `stock.cost.view` olmadan görünmez.

## Stok Yeniden Yazımına Geçiş Şartları

- Kullanıcı açık onayı alınmalı.
- Karantina kaldırma ayrıca onaylanmalı.
- İlk implementasyon kapsamı dışına çıkılmamalı.
- Admin Panel UI standardı dışına çıkılmamalı.
- Registry/manifest/nav kuralları korunmalı.
- Her yeni ekran i18n, permission gate ve API gate ile gelmeli.
- Eski V2 UI veya eski stok HTML kopyalanmamalı.

## İlk Implementasyon Sınırı

Sadece:

1. Stok Hub
2. Ürünler

## İlk Implementasyonda Yasak

- Depolar
- Stok Giriş
- Stok Çıkış
- Stok Kontrol
- Hareketler
- Mal Kabul
- Satınalma entegrasyonu
- Sevkiyat
- BOQ eşleştirme
- Reçete/BOM
- Envanter/Zimmet
- Bildirim/Websocket

## Hazırlık Kararı

Analiz baseline hazırdır. Uygulama ancak kullanıcı açık onayıyla ve yalnızca **Stok Hub + Ürünler** sınırı içinde başlatılabilir.
