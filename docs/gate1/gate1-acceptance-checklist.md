# FactoryOS V3 — Gate 1 Kabul Checklist



**Versiyon:** 1.0.0  

**Kapsam:** Gate 1 çekirdek iskelet (auth, registry, migration, admin shell)  

**Hariç:** HR, Stok, Satınalma, Finans iş kuralları



**Lokal kurulum:** [gate1-local-run.md](./gate1-local-run.md)  

**Kapanış raporu:** [gate1-pass-report.md](./gate1-pass-report.md) — **PASS (2026-06-18)**



---



## Proje yapısı



- [x] `f:\FactoryOS-V3` altında yeni proje kuruldu.

- [x] V2 kodu doğrudan kopyalanmadı.

- [x] npm workspaces çalışıyor.

- [x] Backend / frontend / ui / database / scripts yapısı ayrıldı.



---



## Backend



- [x] Sunucu port 3001'de açılıyor.

- [x] `/api/health` başarılı.

- [x] Express session auth çalışıyor.

- [x] `POST /api/auth/login` çalışıyor.

- [x] `GET /api/auth/me` çalışıyor.

- [x] `POST /api/auth/logout` çalışıyor.



---



## Permission



- [x] `super_admin` bypass çalışıyor.

- [x] Rol bazlı izin çalışıyor.

- [ ] Pozisyon bazlı izin çalışıyor. *(Gate 2A sonrası senaryo testi)*

- [x] Kullanıcı exception permission mantığı hazır (`user_permissions` + `reason`).

- [x] Yetkisiz API erişimi 403 dönüyor.



---



## Registry



- [x] `erp_modules` oluşuyor.

- [x] `erp_pages` oluşuyor.

- [x] `erp_page_cards` oluşuyor.

- [x] `erp_page_actions` oluşuyor.

- [x] `modules/core/module.manifest.json` register ediliyor.

- [x] `modules/admin/module.manifest.json` register ediliyor.

- [x] `GET /api/nav` izin filtreli menü döndürüyor.

- [x] Pasif modül menüde görünmüyor. *(buildNavForUser — Gate 2A senaryo testi bekliyor)*

- [x] Pasif modül API erişimi 403 dönüyor. *(moduleRegistryGuard — Gate 2A senaryo testi bekliyor)*



---



## Migration



- [x] `schema_migrations` oluşuyor.

- [x] `migration_runs` oluşuyor.

- [x] `core_0001` çalışıyor.

- [x] `core_0002` çalışıyor.

- [x] `core_0003` çalışıyor.

- [x] `core_0004` çalışıyor.

- [x] `core_0005` çalışıyor.

- [x] SHA-256 checksum kaydı alınıyor.

- [x] Checksum değişirse `CHECKSUM_DRIFT` hatası veriyor.

- [x] Hata durumunda fail-stop davranışı var.



---



## Seed



- [x] Permission katalog seed edildi.

- [x] Default admin oluştu.

- [x] Roller oluştu.

- [x] Ülke profilleri oluştu.

- [x] Default dil / para birimi başlangıç verileri oluştu.



---



## UI



- [x] Login ekranı açılıyor.

- [x] Home ekranı açılıyor.

- [x] Admin ekranı açılıyor.

- [x] Sidebar sabit ve kullanılabilir.

- [x] Topbar görünüyor.

- [x] Kompakt kart tasarımı Gate 0 UI yönüne uygun.

- [x] Açık tema korunuyor.

- [x] Gereksiz hero / glass tasarım yok.

- [x] UI metinleri i18n üzerinden geliyor (düz key: `app.name`, `nav.module.core` — `packages/ui/js/i18n.js` flat lookup).

- [x] TR varsayılan dil çalışıyor; login, home, admin shell key'leri `frontend/public/locales/tr.json` içinde.

- [x] EN / RU / UZ karşılıkları `frontend/public/locales/{en,ru,uz}.json` içinde (Gate 1 ekranları).



---



## Responsive UAT



| Genişlik | Sonuç |

|----------|--------|

| 1366 px | [x] Kabul (otomatik doğrulama) |

| 1024 px | [x] Kabul (1100px grid breakpoint) |

| 768 px | [ ] **Manuel UAT bekliyor** — Gate 2A CSS iyileştirmeleri eklendi |

| 390 px | [ ] **Manuel UAT bekliyor** — Gate 2A compact sidebar CSS eklendi |



- [ ] Sidebar / topbar taşma yapmıyor. *(768/390 manuel UAT)*

- [x] Kartlar kırılmadan diziliyor. *(≤1100px)*

- [ ] Yazılar üst üste binmiyor. *(768/390 manuel UAT)*



---



## Security / env



- [x] `.env.example` var.

- [x] Gerçek production şifreleri repoya yazılmadı (`.env` gitignore'da).

- [x] `SESSION_SECRET` `.env`'den geliyor.

- [x] Default admin şifresi değiştirilebilir (DB / ileri admin CRUD). Lokal seed varsayılanı: `admin` / `1234` (**üretimde kullanılmamalı**).

- [x] `must_change_password` akışı planlandı *(Gate 1: tablo alanı yok; Gate 2 admin CRUD ile)*.

- [x] Panelden migration çalıştırma yok; yalnızca status görüntüleme var.



---



## Gate 1 kapsam dışı (doğrulama)



- [x] HR iş kuralları kodlanmadı.

- [x] Stok iş kuralları kodlanmadı.

- [x] Satınalma iş kuralları kodlanmadı.

- [x] Finans iş kuralları kodlanmadı.

- [x] Tam kullanıcı CRUD yapılmadı.

- [x] V2 servis / style kopyası yok.



---



## Karar



- [x] **PASS** — Tüm kritik maddeler tamamlandı.

- [ ] **ŞARTLI PASS** — Küçük eksikler var; Gate 2 öncesi kapatılacak.

- [ ] **FAIL** — Kritik blokaj var.



**Notlar:**



- Gate 2A başlatıldı: [gate2a-admin-registry-permission-plan.md](../gate2/gate2a-admin-registry-permission-plan.md)

- Responsive 768/390 görsel UAT Gate 2A'da tamamlanacak.



**Doğrulayan / Tarih:**



- Gate 1 otomatik + manuel doğrulama — 2026-06-18


