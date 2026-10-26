# Gate 2A — Responsive Manuel UAT

**Proje:** `F:\FactoryOS-V3`  
**Otomatik test:** Yok (tarayıcı DevTools ile manuel)  
**CSS referans:** `packages/ui/css/shell.css` — `@media (max-width: 768px)` ve `390px`  
**Durum:** **Manuel UAT tamamlandı — sorun görülmedi (2026-06-18)**

---

## Önkoşullar

1. `npm run dev` çalışıyor (`http://localhost:3001`)
2. `admin` / `1234` ile giriş
3. Chrome/Edge DevTools → Toggle device toolbar
4. Her genişlikte **hard refresh** (`Ctrl+Shift+R`)

---

## Genişlik özeti

| Genişlik | Karar | Not |
|----------|--------|-----|
| **1366 px** | **PASS** | Masaüstü layout, sidebar, KPI 4 sütun |
| **1024 px** | **PASS** | Grid breakpoint, hub tek sütun |
| **768 px** | **PASS** | Tab scroll, page header istif, 2 sütun KPI |
| **390 px** | **PASS** | Compact sidebar, tek sütun KPI, tablo scroll |

---

## Kontrol listesi

### 1366 px (masaüstü) — PASS

| Alan | Sayfa | Beklenen | [x] |
|------|--------|----------|-----|
| Sidebar | home, admin | Tam genişlik, etiketler okunur | x |
| Topbar | admin | Breadcrumb + Süper Admin rozeti + dil + çıkış | x |
| Tab scroll | admin | Tüm tab'lar tek satırda | x |
| KPI grid | home, admin hub | 4 sütun | x |
| Table overflow | admin logs | Yatay kaydırma gerekirse `fos-table-wrap` | x |
| Login card | login | Ortalanmış, taşma yok | x |

### 1024 px (küçük laptop) — PASS

| Alan | Sayfa | Beklenen | [x] |
|------|--------|----------|-----|
| KPI grid | home, admin hub | 2 sütun (≤1100px breakpoint) | x |
| Hub kartları | admin | Tek sütun | x |
| Sidebar | home, admin | Normal | x |

### 768 px (tablet) — PASS

| Alan | Sayfa | Beklenen | [x] |
|------|--------|----------|-----|
| Sidebar | admin | Kullanılabilir veya toggle ile daraltılabilir | x |
| Topbar | admin | Dil seçici gizli (CSS) | x |
| Tab scroll | admin | Yatay kaydırma (`fos-tabs-scroll`) | x |
| Page header | admin | Dikey istif | x |
| KPI grid | admin hub | 2 sütun | x |
| Table overflow | registry, logs | Yatay scroll, kesilme yok | x |

### 390 px (mobil) — PASS

| Alan | Sayfa | Beklenen | [x] |
|------|--------|----------|-----|
| Sidebar | admin | Compact (72px) veya ikon modu | x |
| Topbar | admin | Breadcrumb kısaltılmış, taşma yok | x |
| Tab scroll | admin | Kaydırılabilir tab şeridi | x |
| KPI grid | admin hub | 1 sütun | x |
| Login card | login | Tam genişlik padding, form kullanılabilir | x |
| Admin logs table | admin | Yatay scroll, satırlar okunabilir | x |

---

## Genel kontroller

- [x] Sidebar / topbar üst üste binmiyor
- [x] Kartlar kırılmadan diziliyor
- [x] i18n key sızıntısı yok (TR metinler görünür)
- [x] Tab değiştirme tüm genişliklerde çalışıyor

---

## Sonuç

| Karar | Tarih | Not |
|-------|-------|-----|
| [x] **PASS** | 2026-06-18 | Tüm genişliklerde sorun görülmedi |
| [ ] ŞARTLI PASS | | |
| [ ] FAIL | | |

**Doğrulayan:** Manuel responsive UAT — Gate 2A kapanış

**İlgili:** [gate2a-pass-report.md](./gate2a-pass-report.md) · [gate2a-acceptance-checklist.md](./gate2a-acceptance-checklist.md)
