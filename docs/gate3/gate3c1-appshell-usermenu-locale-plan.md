# Gate 3C.1 — AppShell UserMenu + Notification Placeholder + Locale Sync

**Proje:** FactoryOS V3  
**Faz:** Gate 3C.1  
**Tarih:** 2026-06-22  
**Önkoşul:** Gate 3A / 3A.2 FINAL PASS · Platform 01–05 FROZEN · 05 Seçenek A

**İlgili:**

- [gate3a1c-central-ui-compliance-audit.md](./gate3a1c-central-ui-compliance-audit.md)
- [gate3a-final-pass-record.md](./gate3a-final-pass-record.md)
- [gate3-acceptance-checklist.md](./gate3-acceptance-checklist.md)

---

## Amaç

Central UI audit’te eksik kalan AppShell maddelerini kapatmak:

- Profil menüsü (UserMenu dropdown)
- Bildirim placeholder
- Dil tercihi API senkronu (`preferred_locale`)
- Ham i18n key görünümü önleme
- Shell regresyon testi

---

## Kapsam

| Madde | Uygulama |
|-------|----------|
| UserMenu | Topbar sağ üst — Profilim / Şifre değiştir / Bildirimler / Çıkış |
| Notification placeholder | Bell ikonu + empty state panel |
| Locale sync | `PATCH /api/auth/locale` + `/api/auth/me.preferredLocale` |
| i18n | TR/EN/RU/UZ `shell.*` key seti |
| Responsive | 390px topbar taşma kontrolü |
| Test | `npm run test:gate3c1-appshell-usermenu-locale` |

---

## UI spec eşleşmesi (01-central-ui-design-system)

| UI ID | Konu | Gate 3C.1 |
|-------|------|-----------|
| UI-07 | AppShell topbar kullanıcı alanı | UserMenu dropdown |
| UI-08 | Profil menüsü öğeleri | Profilim, şifre, bildirim, çıkış |
| UI-09 | Bildirim ikonu | Placeholder panel |
| UI-10 | Çıkış akışı | Mevcut `/api/auth/logout` |
| UI-27 | Dil seçimi | Lang switcher korundu |
| UI-28 | Dil API sync | `PATCH /api/auth/locale` |
| UI-29 | Server locale önceliği | `initAppShell` → `preferredLocale` |
| UI-30 | Ham i18n key yasağı | `data-i18n` + locale dosyaları |

---

## Kapsam dışı

- Gerçek profil düzenleme sistemi
- Gerçek bildirim backend / count / yetki bağlantısı
- HR / Stok / Satınalma / Finans domain kodu
- Money settings / registry / permission backend değişikliği
- FX, dashboard kur badge, logo upload

---

## Teknik notlar

- `users.preferred_locale` zaten `core_0002` migration’ında mevcut — **yeni migration gerekmedi**
- localStorage (`fos_locale`) fallback korunur; server sync başarısız olursa toast uyarısı
- Profilim → placeholder modal; Bildirimler menü öğesi notification panelini açar

---

## Testler

```bash
npm run db:migrate
npm run test:gate3c1-appshell-usermenu-locale
npm run test:gate3a-money-foundation
npm run test:gate3a2-money-settings-edit
npm run test:gate2c4-registry-toggle-ui
npm run test:gate2b7-matrix-edit-ui
```

---

## Açık kalanlar (sonraki Gate 3C fazları)

- Gerçek profil sayfası / avatar upload
- Bildirim servisi + gerçek zamanlı count
- Dashboard kur bilgisi badge
- UTF-8 Input Support + Field-Specific Validation Cleanup (platform backlog — [C3-REV2](gate0-c3-rev2-cyrillic-allowed-policy.md))
- AppShell dil switcher mobil UX iyileştirmesi (compact mode)

---

## Statü

| Boyut | Değer |
|-------|--------|
| Teknik | PASS — `npm run test:gate3c1-appshell-usermenu-locale` |
| Resmi kabul | Gate 3C.1 checklist PASS — 2026-06-22 |
