# Gate 2A — Admin, Registry ve Yetki Çekirdeği

**Proje:** `F:\FactoryOS-V3`  
**Önkoşul:** Gate 2A PASS (2026-06-18)  
**Sonraki:** [gate2b-user-role-registry-management-plan.md](./gate2b-user-role-registry-management-plan.md)

---

## Amaç

HR, Stok, Satınalma ve Finans modüllerine geçmeden önce admin paneli, modül registry ve yetki çekirdeğini sağlamlaştırmak. Tüm iş modüllerinin dayanacağı görüntüleme API'leri ve PermissionGate davranışını netleştirmek.

---

## Kapsam içi

- Admin genel bakış (hub) gerçek verilere bağlı KPI ve kartlar
- Registry modül + sayfa görüntüleme
- Migration status görüntüleme (salt okunur)
- Permission katalog listesi
- Rol listesi (temel)
- Kullanıcı listesi (temel, şifre hash hariç)
- `GET /api/admin/registry/*`, `/permissions`, `/roles`, `/users` endpoint'leri
- PermissionGate + `super_admin` bypass
- Pasif modül → menüde görünmez (`buildNavForUser`)
- Pasif modül → API 403 (`moduleRegistryGuard`)
- Activity logs mevcut davranışı korunur
- 768 px / 390 px responsive düzeltmeleri değerlendirilir

---

## Kapsam dışı

- HR, Stok, Satınalma, Finans iş kuralları
- Tam gelişmiş kullanıcı CRUD (oluştur/sil/şifre sıfırla)
- Registry düzenleme (aktif/pasif toggle, manifest upload)
- Panelden migration çalıştırma
- Gelişmiş approval matrix
- Workflow engine
- V2'den kod / servis / style kopyalama

---

## Kabul kriterleri

| # | Kriter |
|---|--------|
| 1 | `super_admin` tüm admin görüntüleme endpoint'lerine erişir |
| 2 | Yetkisiz kullanıcı ilgili endpoint'te `403 FORBIDDEN` alır |
| 3 | Pasif modül `/api/nav` menüsünde görünmez |
| 4 | Pasif modül admin API'si `403 MODULE_INACTIVE` döner |
| 5 | Registry tabloları gerçek DB verisi gösterir |
| 6 | Migration status applied/pending doğru listelenir |
| 7 | Permission / rol / kullanıcı tabloları admin shell'de görünür |
| 8 | Mevcut login, logout, i18n, migration checksum bozulmaz |
| 9 | 768/390 px'te sidebar taşması ve tab kaydırması kabul edilebilir |

---

## Geliştirme sırası

1. **Faz 2A.1** — Görüntüleme API'leri (`adminCatalogService`, `adminRoutes`)
2. **Faz 2A.2** — Admin shell tab'ları ve registry path entegrasyonu
3. **Faz 2A.3** — i18n key'leri (permissions, roles, users tab'ları)
4. **Faz 2A.4** — Responsive CSS (768/390)
5. **Faz 2A.5** — Otomatik test script'leri (`seed:gate2a-test-users`, `test:gate2a-module-guard`, `test:gate2a-permissions`)
6. **Faz 2A.6** — Gate 2A kabul checklist + [gate2a-responsive-uat.md](./gate2a-responsive-uat.md)

---

## Test senaryoları

### Auth / yetki

- `admin` (super_admin) → tüm `GET /api/admin/*` → 200
- Oturumsuz istek → 401
- İzni olmayan rol (ileride seed) → 403

### Registry

- `GET /api/admin/registry/modules` → core, admin kayıtları
- `GET /api/admin/registry/pages` → home.hub, admin.hub
- `?moduleKey=admin` filtresi çalışır

### Pasif modül

- `erp_modules.is_active = 0` yapılan modül nav'dan kaybolur
- Aynı modülün API route'u 403 döner

### Admin shell

- Hub KPI sayıları API ile uyumlu
- Registry / migrations / logs / permissions / roles / users tab'ları veri gösterir
- TR locale'de key sızıntısı yok

### Responsive (manuel)

- 1366, 1024, 768, 390 px — sidebar, tab, tablo taşması kontrolü

---

## API özeti (Gate 2A.1)

| Method | Path | Permission |
|--------|------|------------|
| GET | `/api/admin/hub` | `admin.hub.view` \| `module.admin` |
| GET | `/api/admin/registry/modules` | `admin.registry.view` \| `module.admin` |
| GET | `/api/admin/registry/pages` | `admin.registry.view` \| `module.admin` |
| GET | `/api/admin/migrations/status` | `admin.migrations.view` |
| GET | `/api/admin/permissions` | `admin.permissions.view` |
| GET | `/api/admin/roles` | `admin.permissions.view` |
| GET | `/api/admin/users` | `admin.users.view` |
| GET | `/api/admin/activity-logs` | `admin.logs.view` |

Geriye dönük uyumluluk: `GET /api/admin/modules`, `GET /api/admin/pages` alias olarak korunur.

---

## Sonraki adım (Gate 2B önerisi)

- Registry düzenleme (modül aktif/pasif toggle)
- Kullanıcı oluşturma / düzenleme (temel CRUD)
- Rol–permission atama UI
- Pasif modül otomatik test script'i
