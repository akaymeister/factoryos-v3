# FactoryOS V3

**Durum:** Platform **01–05 FROZEN** · Gate 3A / 3A.2 **FINAL PASS** (2026-06-22) · Gate 3B bekliyor (`06-hr` FROZEN)  
**Mimari:** Modüler monolith · Registry tabanlı modül/sayfa/kart/aksiyon · `@factoryos/ui`

FactoryOS V3, Fabrika ERP V2'den **ayrı** bir ürün kod tabanıdır. V2 yalnızca davranış referansıdır; kod, CSS veya patch kopyalanmaz.

**Onay:** [gate0-platform-spec-frozen-approval.md](docs/gate3/gate0-platform-spec-frozen-approval.md) · **Gate 0 özet:** [docs/v3-spec/gate0-status.md](docs/v3-spec/gate0-status.md)

---

## Geliştirme durumu

| Kural | Durum |
|-------|--------|
| Platform 01–05 | ☑ **FROZEN** (kullanıcı onayı 2026-06-18) |
| Gate 3B HR | **Başlatılmaz** — önce `06-hr-full-blueprint` FROZEN |
| Stock / Purchasing / Finance | **Başlatılmaz** |
| 05 uygulama şeması | ☑ **Seçenek A kabul** — `countries` + `system_settings` ([gate05-v3-schema-decision-pending.md](docs/gate3/gate05-v3-schema-decision-pending.md)) |
| Devam (yeni kod) | **“Gate recovery tamam, devam”** onayı gerekir |

---

## Gate ilerlemesi

| Aşama | Teknik durum | Süreç / resmi kabul | Not |
|-------|----------------|---------------------|-----|
| Gate 1 — Çekirdek iskelet | **PASS** | Erken ama korunabilir | Geri alınmaz; FROZEN spec’e hizalanır |
| Gate 2A — Admin shell + registry read | **PASS** | Erken ama korunabilir | — |
| Gate 2B — Kullanıcı/rol/pozisyon + permission | **PASS** | Erken ama korunabilir | — |
| Gate 2C — Registry toggle | **PASS** | Erken ama korunabilir | — |
| Gate 3.0 — Domain planning | **PASS** | Uyumlu (doküman) | — |
| Gate 3A — Money Foundation | **FINAL PASS** | 2026-06-22 | [gate3a-final-pass-record.md](docs/gate3/gate3a-final-pass-record.md) |
| Gate 3A.1 / 3A.1B / 3A.1C | Teknik PASS / ŞARTLI | — | — |
| Gate 3A.2 — Money Settings Edit | **FINAL PASS** | 2026-06-22 | [gate3a-final-pass-record.md](docs/gate3/gate3a-final-pass-record.md) |
| Gate 3C.1 — AppShell UserMenu / Locale | **PASS** | 2026-06-22 | [gate3c1 plan](docs/gate3/gate3c1-appshell-usermenu-locale-plan.md) |
| Gate 3D.1 — Admin HR öncesi kapanış | **PASS** | 2026-06-22 | [gate3d1 plan](docs/gate3/gate3d1-admin-pre-hr-closure-plan.md) |
| Admin Panel Final Cleanup | **Uygulandı** | 2026-06-22 | [cleanup plan](docs/gate3/admin-panel-final-cleanup-plan.md) |
| **Gate 3 — Proje Çekirdeği** | **PASS (test)** | 2026-06-22 | [project-core-plan](docs/gate3/project-core-plan.md) |
| **C3-REV2** — Cyrillic allowed in all fields | **KABUL** | 2026-06-22 | [gate0-c3-rev2](docs/gate3/gate0-c3-rev2-cyrillic-allowed-policy.md) |
| Gate 3B — HR | — | **NOT STARTED** | `06-hr` FROZEN gerekir |
| Gate Compliance Recovery Audit | Kabul edildi | — | [recovery audit](docs/gate3/gate-compliance-recovery-audit.md) |

**Checklist'ler:** [Gate 1](docs/gate1/gate1-acceptance-checklist.md) · [Gate 2A](docs/gate2/gate2a-acceptance-checklist.md) · [Gate 2B](docs/gate2/gate2b-acceptance-checklist.md) · [Gate 2C](docs/gate2/gate2c-acceptance-checklist.md) · [Gate 3](docs/gate3/gate3-acceptance-checklist.md)

---

## Recovery yol haritası

| Adım | İçerik | Durum |
|------|--------|--------|
| **A** | Gate 0 final approval / spec freeze | **Kısmi** — 01–05 FROZEN ✓ |
| **B** | `docs/v3-spec` full snapshot | Pending |
| **C** | Gate 3A / 3A.2 statü (dokümantasyon) | Tamamlandı |
| **D** | 01–05 platform FROZEN | ☑ Tamamlandı — 2026-06-18 |
| **E** | Gate 3C Central UI planı | **3C.1** PASS · **3D.1** HR öncesi admin kapanış |
| **F** | Money final acceptance | ☑ Tamamlandı — 2026-06-22 |
| **G** | HR Gate 3B (`06` FROZEN) | Donduruldu |

---

## Çalışma notları

| Öğe | Değer |
|-----|--------|
| Proje yolu | `F:\FactoryOS-V3` |
| API + shell port | **3001** |
| Veritabanı | `factoryos_v3` |
| Dev sunucu | Route değişikliğinde `npm run dev` yeniden başlatın |

## Hızlı başlangıç

**Detaylı rehber:** [docs/gate1/gate1-local-run.md](docs/gate1/gate1-local-run.md)

```powershell
cd f:\FactoryOS-V3
copy .env.example .env
npm install
npm run db:migrate
npm run db:seed
npm run modules:register
npm run seed:gate2a-test-users
npm run dev
```

Tarayıcı: `http://localhost:3001/login.html` · Admin: `admin` / `1234` (lokal test)

### Geçici online erişim (Cloudflare quick tunnel)

FactoryOS V3 uzaktan erişim sistemi, **V2 davranışı referans alınarak** yeniden yazılmıştır (V2 kodu kopyalanmamıştır).

Admin → Sistem Ayarları → **Geçici Online Erişim**: `cloudflared tunnel --url` ile geçici `*.trycloudflare.com` bağlantısı başlatılır/kapatılır.

| Ortam değişkeni | Açıklama |
|-----------------|----------|
| `REMOTE_ACCESS_ENABLED` | `false` ile devre dışı (varsayılan: `true`) |
| `CLOUDFLARED_PATH` | `cloudflared` binary yolu |
| `REMOTE_ACCESS_TARGET` | Varsayılan: `http://127.0.0.1:$PORT` |
| `REMOTE_ACCESS_DURATION_HOURS` | Otomatik kapanma (varsayılan: 4) |
| `REMOTE_ACCESS_MOCK=1` | Test için sahte tunnel (gerçek cloudflared gerekmez) |

Test: `npm run test:gate3e-remote-access` (mock için sunucuyu `REMOTE_ACCESS_MOCK=1` ile başlatın)

## Dokümantasyon

| Belge | Açıklama |
|-------|----------|
| [gate0-c3-rev2-cyrillic-allowed-policy.md](docs/gate3/gate0-c3-rev2-cyrillic-allowed-policy.md) | C3-REV2 alfabe kararı |
| [01-central-ui-design-system.md](docs/v3-spec/01-central-ui-design-system.md) | UI-31…UI-35 V3 snapshot (C3-REV2) |
| [gate3c1-appshell-usermenu-locale-plan.md](docs/gate3/gate3c1-appshell-usermenu-locale-plan.md) | Gate 3C.1 AppShell |
| [gate05-v3-schema-decision-pending.md](docs/gate3/gate05-v3-schema-decision-pending.md) | 05 şema kararı (Seçenek A onaylı) |
| [gate0-user-final-decision-needed.md](docs/gate3/gate0-user-final-decision-needed.md) | Karar listesi |
| [gate-compliance-recovery-audit.md](docs/gate3/gate-compliance-recovery-audit.md) | Recovery audit |
| [gate3-acceptance-checklist.md](docs/gate3/gate3-acceptance-checklist.md) | Gate 3 checklist |
| [docs/v3-spec/gate0-status.md](docs/v3-spec/gate0-status.md) | Gate 0 / FROZEN özet |
| `Fabrika-ERP-V2/docs/v3-spec/` | Spec otorite kaynağı |
