# Gate 2B — Kullanıcı, Rol, Pozisyon ve Registry Yönetimi

**Proje:** `F:\FactoryOS-V3`  
**Önkoşul:** Gate 2A PASS (2026-06-18)  
**Durum:** Planlama — geliştirme başlamadı

**Önceki kapılar:**

- [Gate 1 PASS](../gate1/gate1-pass-report.md)
- [Gate 2A PASS](./gate2a-pass-report.md)

---

## Amaç

Admin çekirdeği üzerinde kullanıcı, rol, pozisyon ve registry yönetimini kontrollü şekilde geliştirmek. Gate 2A'da doğrulanan görüntüleme ve guard katmanının üzerine, güvenli yazma (mutasyon) işlemleri ve yönetim UI'ı eklemek.

---

## Kapsam içi

### Registry

- Registry toggle UI tasarımı ve davranış planı
- Modül `is_active` / `is_visible` güncelleme (API + UI)
- Sayfa görünürlük yönetimi (temel)

### Kullanıcı

- Kullanıcı listeleme geliştirme (filtre, sıralama)
- Kullanıcı detay drawer
- Kullanıcı oluşturma
- Kullanıcı pasifleştirme / arşivleme
- Şifre sıfırlama (bcrypt, düz metin yok)
- `must_change_password` akışı (şema + login + profil yönlendirme)

### Rol ve pozisyon

- Rol listeleme ve detay
- Pozisyon listeleme ve detay
- Rol/pozisyon permission matrisi (görüntüleme + atama)

### Denetim

- Admin mutasyonları için activity log kayıtları
- Audit log detay görüntüleme (genişletilmiş)

### UI / i18n

- Tablo başlıklarının tam i18n'e alınması
- Gate 2A responsive düzen üzerine drawer/modal uyumu

---

## Kapsam dışı

- HR iş kuralları (bordro, puantaj, izin vb.)
- Stok iş kuralları
- Satınalma iş kuralları
- Finans iş kuralları
- Workflow engine
- Gelişmiş approval matrix
- V2'den kod / servis / style kopyalama
- Panelden migration çalıştırma (salt okunur kalır)

---

## Kabul kriterleri (özet)

| # | Kriter |
|---|--------|
| 1 | Süper admin registry toggle yapabilir; pasif modül nav + API davranışı korunur |
| 2 | Kullanıcı oluşturma / pasifleştirme PermissionGate ile korunur |
| 3 | Şifre sıfırlama bcrypt hash; düz metin DB'de tutulmaz |
| 4 | `must_change_password=true` kullanıcı login sonrası uygun akışa yönlendirilir |
| 5 | Rol/pozisyon izin matrisi atamaları `role_permissions` / `position_permissions` ile tutarlı |
| 6 | Tüm mutasyonlar activity log'a yazılır |
| 7 | Yetkisiz kullanıcı mutasyon API'lerinde 403 alır |
| 8 | Gate 2A otomatik testleri regresyon yapmaz |

---

## Önerilen geliştirme sırası

### Faz 2B.1 — Şema ve kullanıcı temeli

1. Migration: `users.must_change_password` kolonu
2. `GET /api/admin/users/:id` detay endpoint
3. Admin shell: kullanıcı detay drawer (salt okunur)

### Faz 2B.2 — Kullanıcı mutasyonları

1. `POST /api/admin/users` oluşturma
2. `PATCH /api/admin/users/:id` pasifleştirme, locale, rol
3. `POST /api/admin/users/:id/reset-password`
4. Login: `must_change_password` kontrolü ve yanıt alanı

### Faz 2B.3 — Rol ve pozisyon

1. `GET /api/admin/positions` listeleme
2. Rol/pozisyon detay + permission matrisi API
3. `PUT` izin atama (rol ve pozisyon)

### Faz 2B.4 — Registry yönetimi

1. `PATCH /api/admin/registry/modules/:key` toggle
2. Registry toggle UI (onay + activity log)

### Faz 2B.5 — i18n ve kabul

1. Tablo başlıkları locale
2. Gate 2B checklist + test script'leri
3. Gate 2B pass raporu

---

## API hedefleri (Gate 2B)

| Method | Path | Permission (öneri) |
|--------|------|---------------------|
| GET | `/api/admin/users/:id` | `admin.users.view` |
| POST | `/api/admin/users` | `admin.users.manage` |
| PATCH | `/api/admin/users/:id` | `admin.users.manage` |
| POST | `/api/admin/users/:id/reset-password` | `admin.users.manage` |
| GET | `/api/admin/positions` | `admin.permissions.view` |
| GET | `/api/admin/roles/:id` | `admin.permissions.view` |
| PUT | `/api/admin/roles/:id/permissions` | `admin.permissions.manage` |
| PUT | `/api/admin/positions/:id/permissions` | `admin.permissions.manage` |
| PATCH | `/api/admin/registry/modules/:key` | `admin.registry.manage` |

---

## Test senaryoları (Gate 2B)

- Yeni kullanıcı oluştur → login → `must_change_password` akışı
- Pasif kullanıcı login reddedilir
- Registry modül pasif → Gate 2A guard davranışı aynı kalır
- Rol izni kaldır → API 403
- Tüm mutasyonlar activity log'da görünür

---

## İlk teknik adım (öneri)

**Faz 2B.1:** `core_0006_users_must_change_password.sql` migration + `GET /api/admin/users/:id` + admin shell kullanıcı detay drawer (read-only). Bu adım mevcut Gate 2A auth/i18n yapısını bozmadan Gate 2B iskeletini açar.

---

## İlgili dosyalar (mevcut)

- `backend/routes/adminRoutes.js`
- `backend/services/adminCatalogService.js`
- `backend/services/permissionResolver.js`
- `frontend/public/admin.html`
- `scripts/test-gate2a-permissions.js` (regresyon)
