# Gate 2B — Kabul Checklist

**Proje:** `F:\FactoryOS-V3`  
**Plan:** [gate2b-user-role-registry-management-plan.md](./gate2b-user-role-registry-management-plan.md)  
**Gate 2A:** [PASS](./gate2a-pass-report.md)  
**Ara kapanış raporu:** [gate2b-interim-pass-report.md](./gate2b-interim-pass-report.md)

---

## Gate 2B ara kapanış özeti (2B.1–2B.6)

| Faz | Ad | Karar |
|-----|-----|--------|
| 2B.1 | Kullanıcı Detay Drawer + must_change_password | **PASS** |
| 2B.2 | Kullanıcı Oluşturma + Kullanıcı Durum Modeli | **PASS** |
| 2B.3 | Şifre Sıfırlama + must_change_password Akışı | **PASS** |
| 2B.4 | Kullanıcı Düzenleme + Temel Profil Güncelleme | **PASS** |
| 2B.5 | Rol/Pozisyon Görüntüleme + Permission Catalog | **PASS** |
| 2B.6 | Read-only Permission Matrix | **PASS** |

**Genel ara karar:** **PASS** — Detay: [gate2b-interim-pass-report.md](./gate2b-interim-pass-report.md)

---

## Gate 2B.1 — Kullanıcı Detay Drawer ve must_change_password

### Migration ve şema

- [x] `core_0006_users_must_change_password.sql` oluşturuldu
- [x] `users.must_change_password` TINYINT(1) NOT NULL DEFAULT 0
- [x] Mevcut kullanıcılar için default 0
- [x] `npm run db:migrate` başarılı

### Auth

- [x] `mustChangePassword` DB'den okunur (`authService`, `permissionResolver`)
- [x] `POST /api/auth/login` yanıtında `mustChangePassword`
- [x] `GET /api/auth/me` yanıtında `mustChangePassword`
- [x] Login engellenmez (flag yalnızca bilgi)

### Admin API

- [x] `GET /api/admin/users/:id` — `admin.users.view` + PermissionGate
- [x] `GET /api/admin/users` listesinde `mustChangePassword`
- [x] Password hash hiçbir endpoint'te dönmez
- [x] super_admin erişir (200)
- [x] `viewer` → 403 (`test:gate2b-user-detail`)
- [x] Oturumsuz → 401

### Admin shell

- [x] Kullanıcılar tablosunda Detay butonu
- [x] Salt okunur drawer (`GET /api/admin/users/:id`)
- [x] Drawer responsive (390px tam genişlik CSS)
- [x] Düzenleme / silme / şifre reset yok (Gate 2B.2+)

### i18n

- [x] TR/EN/RU/UZ — `admin.users.*`, `common.yes/no/close/detail`

### Test

- [x] `npm run test:gate2b-user-detail` PASS
- [x] Gate 2A testleri regresyon yok (`test:gate2a-*`)

---

## Gate 2B.2 — Kullanıcı Oluşturma ve Kullanıcı Durum Modeli

### Migration ve şema

- [x] `core_0007_users_status_fields.sql` — `archived_at`, `archived_by`, `archive_reason`
- [x] `is_active` mevcut (core_0002), tekrar eklenmedi
- [x] `npm run db:migrate` başarılı

### Admin API

- [x] `POST /api/admin/users` — `admin.users.manage`
- [x] `PATCH /api/admin/users/:id/status` — `admin.users.manage`
- [x] bcrypt hash, response'ta password/hash yok
- [x] `createdAt` / `updatedAt` dönüyor
- [x] Yeni kullanıcı `isActive: true` ile başlıyor
- [x] Kendi kendini pasifleştirme engeli (`CANNOT_DISABLE_SELF`)
- [x] Son aktif super_admin koruma (`LAST_SUPER_ADMIN`)
- [x] viewer → POST 403
- [x] Oturumsuz → POST 401

### Auth

- [x] `is_active=0` kullanıcı login olamaz
- [x] Doğru şifre + pasif → `USER_INACTIVE` (401)
- [x] Yanlış şifre → `INVALID_CREDENTIALS` (güvenli mesaj)

### Admin shell

- [x] “Yeni Kullanıcı” butonu + create drawer
- [x] Oluşturma sonrası tablo yenilenir
- [x] Detay drawer'da durum (aktif/pasif rozeti)
- [x] Tablo satırında Aktif/Pasif rozeti
- [x] Düzenleme / şifre reset yok (Gate 2B.3+)

### Audit

- [x] `USER_CREATED` activity log
- [x] `USER_STATUS_CHANGED` activity log
- [x] Şifre/hash log'a yazılmıyor

### i18n

- [x] TR/EN/RU/UZ — `admin.users.new`, `create`, `status`, `active`, `inactive`, vb.

### Test

- [x] `npm run test:gate2b-user-create-status` PASS
- [x] Gate 2A + 2B.1 regresyon yok

---

## Gate 2B.3 — Şifre Sıfırlama ve must_change_password Akışı

### Admin API

- [x] `PATCH /api/admin/users/:id/password` — `admin.users.manage`
- [x] bcrypt hash, response'ta password/hash yok
- [x] `mustChangePassword` flag güncellenir
- [x] Admin kendi şifresini resetleyemez (`CANNOT_RESET_OWN_PASSWORD`)
- [x] Pasif kullanıcıya reset yapılabilir (login yine bloklu)
- [x] viewer → PATCH 403
- [x] Oturumsuz → PATCH 401

### Auth API

- [x] `POST /api/auth/change-password` — oturum gerekli
- [x] `currentPassword` doğrulaması
- [x] Başarıda `must_change_password = 0`
- [x] Response'ta hash yok

### Login / UI akışı

- [x] Login sonrası `mustChangePassword=true` → `change-password.html`
- [x] `change-password.html` — current/new/confirm, i18n, çıkış
- [x] `app-shell` koruması — zorunlu şifre değişimi bypass edilemez
- [x] Başarılı değişim → `home.html`

### Admin shell

- [x] Detay drawer'da “Şifre Sıfırla” (`admin.users.manage`)
- [x] Reset drawer: newPassword + mustChangePassword
- [x] Başarı sonrası detay yenilenir

### Audit

- [x] `USER_PASSWORD_RESET`
- [x] `USER_PASSWORD_CHANGED`
- [x] Şifre/hash log'a yazılmıyor

### i18n

- [x] TR/EN/RU/UZ — `admin.users.reset_password`, `auth.change_password`, vb.

### Test

- [x] `npm run test:gate2b-password-flow` PASS
- [x] Gate 2A + 2B.1 + 2B.2 regresyon yok

---

## Gate 2B.4 — Kullanıcı Düzenleme ve Temel Profil Güncelleme

### Admin API

- [x] `PATCH /api/admin/users/:id` — `admin.users.manage`
- [x] `displayName`, `email`, `roleId`, `linkedEmployeeId` güncellenir
- [x] `username` değiştirilemez
- [x] `password` / `isActive` / `mustChangePassword` bu endpoint'te yok
- [x] `GET /api/admin/employees/basic` — personel seçimi listesi
- [x] Son aktif super_admin role koruması (`LAST_SUPER_ADMIN`)
- [x] Response'ta password/hash yok
- [x] `updatedAt` güncellenir
- [x] viewer → PATCH 403
- [x] Oturumsuz → PATCH 401

### Admin shell

- [x] Detay drawer'da “Düzenle” (`admin.users.manage`)
- [x] Edit drawer: username readonly, displayName, email, role, linkedEmployeeId
- [x] Başarı sonrası tablo + detay yenilenir

### Audit

- [x] `USER_UPDATED` — `changedFields` (alan adları only)
- [x] Şifre/hash log'a yazılmıyor

### i18n

- [x] TR/EN/RU/UZ — `admin.users.edit`, `update`, `linked_employee`, vb.

### Test

- [x] `npm run test:gate2b-user-update` PASS
- [x] Gate 2A + 2B.1 + 2B.2 + 2B.3 regresyon yok

---

## Gate 2B.5 — Rol / Pozisyon Görüntüleme ve Permission Matrix Hazırlığı

### Admin API

- [x] `GET /api/admin/roles` — genişletilmiş camelCase özet
- [x] `GET /api/admin/roles/:id` — permission listesi dahil
- [x] `GET /api/admin/positions` — özet liste
- [x] `GET /api/admin/positions/:id` — permission listesi dahil
- [x] `GET /api/admin/permissions` — flat + `groups` (moduleKey)
- [x] `admin.permissions.view` koruması
- [x] super_admin erişir (200)
- [x] viewer → 403
- [x] Oturumsuz → 401
- [x] Password/hash sızıntısı yok

### Admin shell

- [x] Roller tablosunda Detay butonu + rol detay drawer
- [x] Pozisyonlar tabı + liste + detay drawer
- [x] Permission katalog modül gruplu görünüm
- [x] Salt okunur — düzenleme/matrix mutasyonu yok

### i18n

- [x] TR/EN/RU/UZ — `admin.roles.*`, `admin.positions.*`, `admin.permissions.*`

### Test

- [x] `npm run test:gate2b-role-position-permissions` PASS
- [x] Gate 2A + 2B.1–2B.4 regresyon yok

---

## Gate 2B.6 — Permission Matrix Salt Okunur Görünüm ve Yetki Haritası

### Admin API

- [x] `GET /api/admin/permissions/matrix` — `admin.permissions.view`
- [x] `permissions`, `roles`, `positions`, `groups` yapısı
- [x] `role.permissionKeys` / `position.permissionKeys` array
- [x] Salt okunur — mutasyon yok
- [x] super_admin erişir (200)
- [x] viewer → 403
- [x] Oturumsuz → 401
- [x] Password/hash sızıntısı yok

### Admin shell

- [x] İzinler tabında “Yetki Matrisi” bölümü
- [x] Rol Yetki Matrisi (modül gruplu, disabled checkbox)
- [x] Pozisyon Yetki Matrisi (modül gruplu, disabled checkbox)
- [x] “Salt okunur” rozeti
- [x] Yatay scroll / responsive overflow (390px)

### i18n

- [x] TR/EN/RU/UZ — `admin.permissions.matrix`, `role_matrix`, `position_matrix`, vb.

### Test

- [x] `npm run test:gate2b-permission-matrix` PASS
- [x] Gate 2A + 2B.1–2B.5 regresyon yok

---

## Gate 2B.7A — mutationSafetyService (Permission Mutasyon Güvenlik Servisi)

**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

### Servis

- [x] `backend/services/mutationSafetyService.js` oluşturuldu
- [x] Kritik permission listesi merkezi (`getCriticalPermissionKeys`)
- [x] `evaluateRolePermissionMutation` — rol mutasyon değerlendirme
- [x] `evaluatePositionPermissionMutation` — pozisyon mutasyon değerlendirme
- [x] `validateConfirmation` — onay metni + reason kontrolü
- [x] `buildMutationAuditPayload` — audit payload (şifre/hash yok)
- [x] Servis DB'ye yazmıyor (yalnızca okuma)

### Güvenlik kuralları

- [x] super_admin rolünden kritik izin kaldırma engeli
- [x] Son aktif super_admin lockout engeli
- [x] Actor self-lockout engeli (rol + pozisyon)
- [x] Pozisyon izni kaldırma — rol yedeklemesi lockout sayılmaz
- [x] Permission resolver sırası (super_admin bypass → role → position → user)

### Test

- [x] `npm run test:gate2b7-permission-mutation-safety` PASS
- [x] Geçici test verisi `finally` ile restore
- [x] Prod seed (super_admin, admin) kalıcı bozulmuyor

---

## Gate 2B.7B — Permission Mutation Dry-run Endpointleri

**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

### API

- [x] `POST /api/admin/roles/:id/permissions/dry-run` — `admin.permissions.view`
- [x] `POST /api/admin/positions/:id/permissions/dry-run` — `admin.permissions.view`
- [x] `backend/services/permissionDryRunService.js` — dry-run orchestrasyon
- [x] `mutationSafetyService` entegrasyonu
- [x] `dryRunResultId` + `expiresAt` + bilgilendirme `note`
- [x] DB write yok; `role_permissions` / `position_permissions` değişmiyor

### Doğrulama

- [x] Geçersiz permission key → 400 `INVALID_PERMISSION_KEYS`
- [x] Geçersiz role/position → 404 `NOT_FOUND`
- [x] viewer → 403; oturumsuz → 401
- [x] Password/hash response sızıntısı yok
- [x] Dry-run audit log yazılmıyor (Gate 2B.7C'de finalize)

### UI / i18n

- [x] Matrix checkboxları disabled (salt okunur)
- [x] Dry-run API hazır notu (admin.html)
- [x] TR/EN/RU/UZ dry-run i18n key'leri

### Test

- [x] `npm run test:gate2b7-permission-dry-run` PASS
- [x] Permission tabloları dry-run sonrası değişmedi

---

## Gate 2B.7C — Permission Commit Endpointleri + Confirmation + Audit

**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

### API

- [x] `PUT /api/admin/roles/:id/permissions` — `admin.permissions.manage`
- [x] `PUT /api/admin/positions/:id/permissions` — `admin.permissions.manage`
- [x] `backend/services/permissionCommitService.js`
- [x] Transaction içinde `role_permissions` / `position_permissions` update
- [x] `mutationSafetyService` commit anında re-check
- [x] `confirmText: ONAYLIYORUM` + reason zorunlu
- [x] Blocked commit → DB yazımı yok

### Audit

- [x] `ROLE_PERMISSIONS_UPDATED`
- [x] `POSITION_PERMISSIONS_UPDATED`
- [x] `PERMISSION_MUTATION_BLOCKED`
- [x] Audit payload şifre/hash içermiyor

### Doğrulama

- [x] Geçersiz permission key → 400
- [x] Geçersiz role/position → 404
- [x] viewer → 403; oturumsuz → 401
- [x] super_admin kritik izin koruması
- [x] Actor self-lockout koruması
- [x] Test sonunda full permission tablosu restore

### UI / i18n

- [x] Matrix salt okunur (checkbox disabled)
- [x] Commit API hazır bilgi notu
- [x] TR/EN/RU/UZ commit i18n key'leri

### Test

- [x] `npm run test:gate2b7-permission-commit` PASS

---

## Gate 2B.7D — Matrix Edit UI (Dry-run Preview → Confirmation → Commit)

**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

### UI akışı

- [x] Matrix edit mode (rol / pozisyon ayrı toolbar)
- [x] Rol matrix edit — yalnızca rol bölümünde checkbox aktif
- [x] Pozisyon matrix edit — yalnızca pozisyon bölümünde checkbox aktif
- [x] Aynı anda tek bölüm edit modunda
- [x] Dry-run preview zorunlu — Kaydet öncesi
- [x] `allowed=false` → Kaydet pasif + commit engeli
- [x] Confirmation modal (`reason` + `ONAYLIYORUM`)
- [x] Commit başarılı → matrix yeniden yükleme
- [x] Cancel / exit edit → değişiklikleri at + matrix reload
- [x] `admin.permissions.manage` olmayan → düzenleme butonu gizli (`data-perm`)
- [x] Viewer dry-run/commit → 403 (API)
- [x] Oturumsuz → 401 (API)

### CSS / responsive

- [x] Edit mode görsel ayrımı (`fos-matrix-block-editing`)
- [x] Dry-run result panel + risk/block/warning badge
- [x] Confirmation modal stilleri
- [x] 390px yatay scroll korunuyor

### i18n

- [x] TR/EN/RU/UZ — `admin.permissions.edit_mode`, `preview_changes`, `confirm_title`, `commit_success`, vb.

### Test

- [x] `npm run test:gate2b7-matrix-edit-ui` PASS

---

## Gate 2B.7E — README + Docs Snapshot + Küçük i18n Temizlik

**Amaç:** Gate 2C öncesi Spec Alignment Audit şartlı maddelerini toparlamak (büyük özellik yok).

### README

- [x] Gate durumu Gate 2B.7D PASS olarak güncellendi
- [x] Gate 1 / 2A / 2B ilerleme tablosu
- [x] Port 3001 + `factoryos_v3` + proje yolu çalışma notu
- [x] Dev server yeniden başlatma uyarısı

### docs/v3-spec

- [x] `docs/v3-spec/README.md` güncellendi
- [x] Gate 0 V2 referans politikası
- [x] V2 kod taşınmaz / davranış referansı
- [x] Gate 1–2B.7D ilerleme linkleri
- [x] Full snapshot pending — non-blocking notu

### Registry tablo i18n

- [x] `admin.table.*` key'leri TR/EN/RU/UZ
- [x] Registry modules/pages, migrations, roles, positions, users, logs tablo başlıkları `data-i18n`
- [x] Permission catalog JS tabloları `t('admin.table.key')`

### Audit / checklist

- [x] `spec-alignment-audit-after-gate2b7c.md` Gate 2B.7D/2B.7E notları
- [x] README + tablo i18n riskleri güncellendi

### Test

- [x] `npm run test:gate2b7e-docs-i18n-cleanup` PASS

**Gate 2C:** [gate2c-acceptance-checklist.md](./gate2c-acceptance-checklist.md)

---

## Gate 2B.7+ / Gate 2C (bekleyen — mutasyon fazları)

Aşağıdaki maddeler Gate 2B ara kapanış kapsamı **dışındadır**. Mutasyon içerdiği için güvenlik kilitleri planlanmadan başlanmamalıdır.

### Gate 2B.7 (önerilen sonraki) — Rol/Pozisyon Permission Matrix Düzenleme

- [x] Dry-run endpoint'leri (2B.7B)
- [x] Rol permission commit API (2B.7C)
- [x] Pozisyon permission commit API (2B.7C)
- [x] Matrix checkbox mutasyon UI (2B.7D)
- [x] Commit confirmation / audit
- [x] Test rollback (commit restore)

### Gate 2C — Registry Toggle UI

- [ ] Modül `is_active` / `is_visible` toggle UI
- [ ] Admin modülü kilitlenemez koruması
- [ ] Core modülü kapatılamaz koruması
- [ ] Toggle audit log

### Ortak / genel

- [ ] Rol oluşturma / düzenleme CRUD
- [ ] Pozisyon oluşturma / düzenleme CRUD
- [ ] Tablo başlıkları tam i18n (registry/roles vb. ham başlıklar)
- [ ] **Operasyonel:** Port 3001 eski süreç uyarısı — yeni route'lar için `npm run dev` yeniden başlatma gerekebilir

---

## Karar (Gate 2B ara kapanış — 2B.1–2B.6)

- [x] **PASS** — Gate 2B.1–2B.6 tamamlandı; mutasyon fazları (2B.7+, 2C) bekliyor
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test + ara kapanış raporu — 2026-06-18  
**Rapor:** [gate2b-interim-pass-report.md](./gate2b-interim-pass-report.md)

---

## Karar (Gate 2B.7E)

- [x] **PASS** — README, docs/v3-spec README, registry tablo i18n ve audit güncellemeleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18

---

## Karar (Gate 2B.7D)

- [x] **PASS** — Matrix edit UI, dry-run preview → confirmation → commit akışı tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

---

## Karar (Gate 2B.7C)

- [x] **PASS** — Permission commit endpoint'leri, audit ve restore testleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

---

## Karar (Gate 2B.7B)

- [x] **PASS** — Permission dry-run endpoint'leri ve testler tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

---

## Karar (Gate 2B.7A)

- [x] **PASS** — mutationSafetyService ve güvenlik testleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test — 2026-06-18  
**Plan:** [gate2b7-admin-mutation-safety-plan.md](./gate2b7-admin-mutation-safety-plan.md)

---

## Karar (Gate 2B.6)

- [x] **PASS** — Gate 2B.6 maddeleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test + implementasyon — 2026-06-19

---

## Karar (Gate 2B.5)

- [x] **PASS** — Gate 2B.5 maddeleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test + implementasyon — 2026-06-19

---

## Karar (Gate 2B.4)

- [x] **PASS** — Gate 2B.4 maddeleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test + implementasyon — 2026-06-18

---

## Karar (Gate 2B.3)

- [x] **PASS** — Gate 2B.3 maddeleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test + implementasyon — 2026-06-18

---

## Karar (Gate 2B.2)

- [x] **PASS** — Gate 2B.2 maddeleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test + implementasyon — 2026-06-18

---

## Karar (Gate 2B.1)

- [x] **PASS** — Gate 2B.1 maddeleri tamamlandı
- [ ] **ŞARTLI PASS**
- [ ] **FAIL**

**Doğrulayan / Tarih:** Otomatik test + implementasyon — 2026-06-18
