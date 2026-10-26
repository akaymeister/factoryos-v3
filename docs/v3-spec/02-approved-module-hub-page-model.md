# FactoryOS V3 — Onaylı Modül Hub Sayfa Modeli

**Durum:** ☑ Kullanıcı onaylı (Admin + Projeler ana sayfaları)  
**Referans dosyalar:** `frontend/public/projects.html`, `frontend/public/admin.html`  
**Son güncelleme:** 2026-06-22

> Her yeni modül sayfası (Stok dahil) bu modele uymalıdır. Onay alınmadan alternatif layout kullanılmaz.

---

## 1. Katmanlar

| Katman | Sınıf / bileşen | Açıklama |
|--------|-----------------|----------|
| Shell | `fos-app`, `#fosNav`, topbar | `initAppShell()` — sidebar accordion global |
| Breadcrumb | `fos-breadcrumb` | Modül adı (`module.*.name` veya onaylı modül başlığı) |
| Sayfa başlığı | `fos-page-header` | `h1` + `p` subtitle + `btnRefresh` |
| Sekmeler | `fos-tabs` / `fos-tab` | Hub + alt ekranlar; `data-perm` ile gizleme |
| Hub | `#panel-hub.fos-panel` | `fos-hub-grid` + `fos-kpi-grid` |
| İçerik | `fos-card fos-form-section` | Filtre, tablo, form bölümleri |
| Modal | `entityEditModal` | `createEntityModalController` |
| Drawer | `fos-drawer` (opsiyonel) | Salt okunur detay (projeler örneği) |

---

## 2. Hub veri akışı

1. `GET /api/{module}/hub` → `cards[]` (registry `erp_page_cards`)
2. `renderHubCards` → `fos-hub-card` linkleri
3. Kartlar `required_permissions` ile filtrelenir (backend)
4. Render sonrası `applyTranslations()`

## 2A. Sidebar alt menü (global)

- Her modül ekranı `module.manifest.json` → `pages[]` olarak registry'ye kayıtlı olmalı
- Hub: `showInNav: true`; alt ekranlar: `showInNav: false`, path `dosya.html#sekme`
- Sidebar accordion `/api/nav` `groups[].pages` listesini gösterir — hardcoded alt menü yasak
- Yeni modül eklerken admin + projects manifest yapısını kopyala

---

## 3. Liste / CRUD paneli (projeler list sekmesi)

```html
<section class="fos-panel" id="panel-list" data-perm="...">
  <div class="fos-card fos-form-section">
    <div class="fos-page-header fos-page-header-compact">
      <h2 class="fos-settings-title" data-i18n="...">...</h2>
      <button class="fos-btn fos-btn-primary" data-perm="...">Yeni</button>
    </div>
    <div class="fos-users-filter-bar">...</div>
    <div class="fos-table-wrap">
      <table class="fos-table">...</table>
    </div>
  </div>
</section>
```

---

## 4. Script bootstrap

```javascript
import { initI18n, t, applyTranslations } from '/packages/ui/js/i18n.js';
import { initAppShell } from '/packages/ui/js/app-shell.js';
import { applyPermissionGate, hasPermission } from '/packages/ui/js/permission-gate.js';
import { fetchJson, escapeHtml } from '/packages/ui/js/page-helpers.js';
import { createEntityModalController } from '/packages/ui/js/entity-modal.js';

await initI18n('/locales');
await initAppShell();
applyPermissionGate();
```

---

## 5. Stok yeniden yazımı

İlk ekran **Stok Hub + Ürünler** bu belgeye ve `projects.html` hub/list kalıbına göre yapılır. Eski `stock-*.html` karantina dosyaları referans alınmaz.

---

## 6. Kabul kontrol listesi

- [ ] Breadcrumb ve `h1` modül standardında
- [ ] Refresh sağ üst page header'da
- [ ] Hub kartları API/registry'den
- [ ] Inline style yok
- [ ] Modal onay (confirm yok)
- [ ] i18n tam
- [ ] Görsel olarak admin/projects ile aynı aile
