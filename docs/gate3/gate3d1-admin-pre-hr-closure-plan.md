# Gate 3D.1 — HR Öncesi Admin Zorunlu Kapanış

**Faz:** Gate 3D.1  
**Tarih:** 2026-06-22  
**Önkoşul:** [gate3d-admin-panel-completion-audit.md](./gate3d-admin-panel-completion-audit.md)  
**Test:** `npm run test:gate3d1-admin-pre-hr-closure`

---

## Amaç

HR (Gate 3B) öncesi Admin Panel P0/P1 eksiklerini kapatmak. Domain modülü (HR/Stok/Satınalma/Finans) kapsam dışı.

---

## Kapsam (tamamlandı)

| # | Madde | Backend | UI |
|---|-------|---------|-----|
| 1 | User archive/deactivate | `PATCH /users/:id/status` + reason zorunlu | Tablo + drawer aksiyonları |
| 2 | Create user employee link | Mevcut `linkedEmployeeId` | Create form select |
| 3 | User permission istisnaları | GET/dry-run/PUT `/users/:id/permissions` | Assignment target=user |
| 4 | dryRunResultId commit bağlama | `dryRunResultStore` + commit validation | Mevcut akış |
| 5 | Audit log filtreleri | `GET /activity-logs` query params | Filtre bar |
| 6 | Firma ayarları edit | GET/PATCH `/settings/company` | Settings form |
| 7 | Hub kart tamamlığı | `getAdminHubCards` supplemental | nextPhase badge |
| 8 | UTF-8 / C3-REV2 | Kiril global red yok | Cyrillic test |

---

## Kapsam dışı (bilinçli)

- Backup sistemi
- Migration run UI
- Geçici online erişim
- Dashboard widget tam yönetimi
- Logo upload
- Prefix/session edit

---

## Yeni / güncellenen dosyalar

| Dosya | Değişiklik |
|-------|------------|
| `backend/services/dryRunResultStore.js` | Yeni — dry-run TTL store |
| `backend/services/companySettingsService.js` | Yeni |
| `backend/services/permissionDryRunService.js` | User dry-run + store |
| `backend/services/permissionCommitService.js` | User commit + dryRun binding |
| `backend/services/mutationSafetyService.js` | `evaluateUserPermissionMutation` |
| `backend/services/activityLogService.js` | `listFiltered` |
| `backend/services/adminRegistryService.js` | Hub supplemental cards |
| `backend/services/adminCatalogService.js` | Matrix users |
| `backend/services/userAdminService.js` | Deactivate reason zorunlu |
| `backend/routes/adminRoutes.js` | Yeni endpointler |
| `frontend/public/admin.html` | UI tüm maddeler |
| `packages/ui/css/shell.css` | Hub/audit stilleri |
| `frontend/public/locales/*.json` | Gate 3D.1 i18n |
| `scripts/test-gate3d1-admin-pre-hr-closure.js` | Test |

---

## Karar

| Alan | Durum |
|------|--------|
| Gate 3D.1 teknik | **PASS** — `npm run test:gate3d1-admin-pre-hr-closure` |
| Gate 3B HR | **Hâlâ başlatılmaz** — `06-hr` FROZEN + kullanıcı onayı gerekir |

---

## Çalıştırma

```powershell
cd f:\FactoryOS-V3
npm run db:migrate
npm run dev
# Ayrı terminal:
npm run test:gate3d1-admin-pre-hr-closure
```

Regresyon: gate3c1, gate3a2, gate2c4, gate2b7-matrix-edit-ui
