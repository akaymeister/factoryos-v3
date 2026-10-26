# Gate 2A — Kabul Checklist



**Proje:** `F:\FactoryOS-V3`  

**Kapsam:** Admin, Registry ve Yetki Çekirdeği (görüntüleme + guard doğrulama)  

**Plan:** [gate2a-admin-registry-permission-plan.md](./gate2a-admin-registry-permission-plan.md)  

**Kapanış:** [gate2a-pass-report.md](./gate2a-pass-report.md) — **PASS (2026-06-18)**  

**Gate 1:** [PASS](../gate1/gate1-pass-report.md)



---



## Dokümantasyon



- [x] `gate2a-admin-registry-permission-plan.md` oluşturuldu

- [x] `gate2a-acceptance-checklist.md` (bu dosya)

- [x] `gate2a-responsive-uat.md` manuel UAT tamamlandı

- [x] `gate2a-pass-report.md` kapanış raporu

- [x] Gate 1 kapanış raporu güncel



---



## Registry endpoint'leri



- [x] `GET /api/admin/registry/modules` — super_admin 200

- [x] `GET /api/admin/registry/pages` — super_admin 200

- [x] Geriye dönük `/api/admin/modules`, `/pages` alias



---



## Permission endpoint'leri



- [x] `GET /api/admin/permissions` — super_admin 200

- [x] `GET /api/admin/roles` — super_admin 200

- [x] `GET /api/admin/migrations/status` — super_admin 200



---



## Kullanıcı / Rol görüntüleme



- [x] `GET /api/admin/users` — şifre hash dönmüyor

- [x] Admin shell: registry, permissions, roles, users tab'ları



---



## super_admin bypass



- [x] `admin` tüm admin görüntüleme endpoint'lerine erişir

- [x] `permissionResolver` super_admin → tüm `perm_key`



---



## Oturumsuz 401



- [x] Oturumsuz `/api/admin/users` → 401 (`test:gate2a-permissions`)



---



## Yetkisiz kullanıcı 403



- [x] `viewer` → `/api/admin/users` → 403 (`seed:gate2a-test-users` + `test:gate2a-permissions`)

- [x] `viewer` → `/api/nav` admin sayfası yok



---



## Pasif modül nav gizleme



- [x] `admin` modülü `is_active=0` → `/api/nav` admin öğesi yok (`test:gate2a-module-guard`)



---



## Pasif modül API 403



- [x] Pasif `admin` → `/api/admin/registry/modules` → 403 `MODULE_INACTIVE`

- [x] Pasif `admin` → `/api/admin/users` → 403 `MODULE_INACTIVE`

- [x] Test sonrası modül durumu geri yüklenir (`finally`)



---



## Pozisyon bazlı permission



- [x] `employees` + `position_permissions` şeması mevcut (core_0002)

- [x] `permission_tester` + pozisyon `gate2a_test_pos` → `admin.registry.view`

- [x] `/api/admin/registry/modules` → 200 (rolde yok, pozisyonda var) (`test:gate2a-permissions`)

- [ ] Gelişmiş pozisyon senaryoları (çoklu pozisyon, revoke) → Gate 2B



---



## Admin shell gerçek veri



- [x] Hub KPI + kartlar API bağlı

- [x] Registry modül + sayfa tabloları

- [x] Migration, logs, permissions, roles, users tabloları



---



## Activity logs



- [x] AUTH_LOGIN / AUTH_LOGOUT / MODULE_REGISTER kayıtları görünür

- [x] Test script'leri mevcut log akışını bozmaz



---



## Responsive UAT



| Genişlik | Durum |

|----------|--------|

| 1366 px | [x] PASS — manuel UAT |

| 1024 px | [x] PASS — manuel UAT |

| 768 px | [x] PASS — manuel UAT |

| 390 px | [x] PASS — manuel UAT |



- [x] Sidebar / topbar taşma yapmıyor

- [x] Kartlar kırılmadan diziliyor

- [x] Yazılar üst üste binmiyor



Detay: [gate2a-responsive-uat.md](./gate2a-responsive-uat.md)



---



## Test script'leri



- [x] `npm run seed:gate2a-test-users`

- [x] `npm run test:gate2a-module-guard`

- [x] `npm run test:gate2a-permissions`



---



## Karar



- [x] **PASS** — Otomatik testler + manuel responsive UAT tamamlandı

- [ ] **ŞARTLI PASS**

- [ ] **FAIL**



**Notlar:**



- Test kullanıcıları yalnızca lokal Gate 2A içindir (`viewer`, `permission_tester` / şifre `1234`)

- Yönetim UI (CRUD, toggle, matris) → [gate2b-user-role-registry-management-plan.md](./gate2b-user-role-registry-management-plan.md)



**Doğrulayan / Tarih:**



- Otomatik Gate 2A test script'leri + manuel responsive UAT — 2026-06-18


