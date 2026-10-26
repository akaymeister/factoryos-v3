# Gate 3 — Proje Çekirdeği Planı

**Faz:** Stok modülü öncesi minimum proje tanımı  
**Tarih:** 2026-06-22  
**Durum:** Uygulandı

---

## Amaç

Stok modülü proje bazlı giriş/çıkış yapacağı için önce **proje kodu / proje adı / temel durum** yönetimi kurulur. Kapsamlı proje yönetimi (BOQ, maliyet, sevkiyat, hakediş, dashboard) bu fazda **yoktur**.

---

## Kapsam

| Dahil | Hariç |
|-------|--------|
| Proje listesi, oluşturma, düzenleme, görüntüleme | Stok hareketi yazma |
| Soft archive / pasifleştirme (Kaldır) | BOQ, maliyet, sevkiyat |
| Aktif / pasif / arşiv filtreleri | Hakediş, proje dashboard |
| `projects` tablosu (`id` → ileride `stock_movements.project_id` FK) | HR / Satınalma / Finans modülü |

---

## Veri modeli

**Tablo:** `projects` (`projects_0001_projects_foundation.sql`)

| Alan | Not |
|------|-----|
| `project_code` | Zorunlu, benzersiz; otomatik öneri (`project_prefix` + sıra) |
| `project_name` | Zorunlu |
| `customer_name` | Opsiyonel |
| `status` | `draft`, `active`, `paused`, `completed`, `archived` |
| `start_date`, `end_date` | Opsiyonel |
| `responsible_user_id` | Opsiyonel FK → `users` |
| `description` | Opsiyonel |
| `is_active` | Pasif / aktif bayrağı |
| `archived_at`, `archived_by`, `archive_reason` | Soft archive |
| `created_by`, `updated_by`, timestamps | Audit izi |

**Kiril:** Tüm metin alanlarında serbest (C3-REV2).

---

## API

**Base:** `/api/projects` · **Guard:** `requireAuth` + `moduleRegistryGuard('projects')`

| Method | Path | Permission |
|--------|------|------------|
| GET | `/hub` | `projects.hub.view` |
| GET | `/` | `projects.view` |
| GET | `/suggest-code` | `projects.create` |
| GET | `/:id` | `projects.view` |
| POST | `/` | `projects.create` |
| PATCH | `/:id` | `projects.edit` |
| PATCH | `/:id/status` | `projects.status.change` |
| POST | `/:id/archive` | `projects.archive` |

---

## Registry / izinler

**Modül:** `projects` · **Sayfalar:** `projects.hub`, `projects.list`  
**Menü:** Projeler → `projects.html`

| perm_key | Açıklama |
|----------|----------|
| `module.projects` | Modül kapısı |
| `projects.hub.view` | Hub |
| `projects.view` | Liste / detay |
| `projects.create` | Oluşturma |
| `projects.edit` | Düzenleme |
| `projects.archive` | Kaldır (soft archive) |
| `projects.status.change` | Durum değiştirme |

---

## Audit olayları

- `PROJECT_CREATED`
- `PROJECT_UPDATED`
- `PROJECT_ARCHIVED`
- `PROJECT_STATUS_CHANGED`

---

## UI

- **Sayfa:** `frontend/public/projects.html`
- Hub + Proje Listesi sekmeleri
- Tüm formlar **modal** (inline form yok)
- Teknik slug/key kullanıcıya gösterilmez

---

## Test

```bash
npm run db:migrate
npm run modules:register -- --module=projects
npm run test:gate3-projects-foundation
```

---

## Stok hazırlığı

`projects.id` BIGINT UNSIGNED PK — ileride `stock_movements.project_id` FK hedefi. Bu fazda stok tablosu veya hareket yazımı **yoktur**.
