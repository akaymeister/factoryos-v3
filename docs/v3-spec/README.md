# FactoryOS V3 — Spec Referansı



Bu klasör, **Gate 0** kaynak dokümanlarına V3 repo içinden erişim sağlar.



**Gate Recovery (2026-06-18):** Platform **01–05 FROZEN** — [gate0-platform-spec-frozen-approval.md](../gate3/gate0-platform-spec-frozen-approval.md). Yeni geliştirme durduruldu. Özet: [gate0-status.md](./gate0-status.md)



---



## Otorite ve kopyalama politikası



| Kural | Açıklama |

|-------|----------|

| Gate 0 otoritesi | `Fabrika-ERP-V2/docs/v3-spec/` — orijinal spec belgeleri |

| V3 bu klasör | Referans indeksi + **kısmi snapshot** (01 C3-REV2, 05 Seçenek A + C3) |

| V2 kod | **Taşınmaz** — yalnızca davranış ve mimari referans |

| Snapshot durumu | **Kısmi** — 01 + 05 V3 snapshot; full snapshot Recovery adım **B** |



Gate 0 nihai PASS anında `00-factoryos-v3-repo-bootstrap.md` önerisine uygun olarak spec belgelerinin salt okunur kopyası bu klasöre alınmalıdır.



---



## Gate 0 referans belgeleri (V2 repo)



- [00-gate0-checklist.md](../../Fabrika-ERP-V2/docs/v3-spec/00-gate0-checklist.md)

- [00-gate0-pass-candidate.md](../../Fabrika-ERP-V2/docs/v3-spec/00-gate0-pass-candidate.md)

- [00-gate0-open-decisions.md](../../Fabrika-ERP-V2/docs/v3-spec/00-gate0-open-decisions.md)

- [00-gate0-remaining-spec-checklist.md](../../Fabrika-ERP-V2/docs/v3-spec/00-gate0-remaining-spec-checklist.md)

- [00-gate0-required-documents.md](../../Fabrika-ERP-V2/docs/v3-spec/00-gate0-required-documents.md)

- [00-factoryos-v3-repo-bootstrap.md](../../Fabrika-ERP-V2/docs/v3-spec/00-factoryos-v3-repo-bootstrap.md)

- [00-ui-design-direction-freeze.md](../../Fabrika-ERP-V2/docs/v3-spec/00-ui-design-direction-freeze.md) — ☑ **FROZEN**

- [01-central-ui-design-system.md](./01-central-ui-design-system.md) — **V3 snapshot (C3-REV2 UI-31…35)** · V2 otorite: [V2 01](../../Fabrika-ERP-V2/docs/v3-spec/01-central-ui-design-system.md)

- [01-permission-role-position-blueprint.md](../../Fabrika-ERP-V2/docs/v3-spec/01-permission-role-position-blueprint.md)

- [02-admin-control-system.md](../../Fabrika-ERP-V2/docs/v3-spec/02-admin-control-system.md)

- [03-migration-module-registry.md](../../Fabrika-ERP-V2/docs/v3-spec/03-migration-module-registry.md)

- [04-permission-system.md](../../Fabrika-ERP-V2/docs/v3-spec/04-permission-system.md)

- [05-country-currency-language.md](./05-country-currency-language.md) (V3 snapshot — Seçenek A + **C3-REV2**) · V2 otorite: [V2 05](../../Fabrika-ERP-V2/docs/v3-spec/05-country-currency-language.md)

- [gate0-c3-rev2-cyrillic-allowed-policy.md](../gate3/gate0-c3-rev2-cyrillic-allowed-policy.md) — **C3-REV2 — Cyrillic allowed in all fields**

- [06-hr-full-blueprint.md](../../Fabrika-ERP-V2/docs/v3-spec/06-hr-full-blueprint.md)

- [11-v2-carry-and-drop.md](../../Fabrika-ERP-V2/docs/v3-spec/11-v2-carry-and-drop.md)

- [13-gate1-core-system-architecture.md](../../Fabrika-ERP-V2/docs/v3-spec/13-gate1-core-system-architecture.md)



**V3 durum özeti:** [gate0-status.md](./gate0-status.md)



---



## V3 uygulama ilerlemesi (recovery hizalı)



| Gate | Teknik | Süreç / resmi | Checklist / rapor |

|------|--------|---------------|-------------------|

| Gate 0 | PASS ADAYI | 01–05 USER FROZEN ✓ | V2 `00-gate0-checklist.md` |

| Gate 1 | PASS | Erken ama korunabilir | [gate1-acceptance-checklist.md](../gate1/gate1-acceptance-checklist.md) |

| Gate 2A | PASS | Erken ama korunabilir | [gate2a-acceptance-checklist.md](../gate2/gate2a-acceptance-checklist.md) |

| Gate 2B | PASS | Erken ama korunabilir | [gate2b-acceptance-checklist.md](../gate2/gate2b-acceptance-checklist.md) |

| Gate 2C | PASS | Erken ama korunabilir | [gate2c-acceptance-checklist.md](../gate2/gate2c-acceptance-checklist.md) |

| Gate 3.0 | PASS (plan) | Uyumlu | [gate3-acceptance-checklist.md](../gate3/gate3-acceptance-checklist.md) |

| Gate 3A Money | **FINAL PASS** | 2026-06-22 | [gate3a-final-pass-record.md](../gate3/gate3a-final-pass-record.md) |

| Gate 3A.2 Money Edit | **FINAL PASS** | 2026-06-22 | [gate3a-final-pass-record.md](../gate3/gate3a-final-pass-record.md) |

| Gate 3C.1 AppShell | PASS (test) | PASS — 2026-06-22 | [gate3c1-appshell-usermenu-locale-plan.md](../gate3/gate3c1-appshell-usermenu-locale-plan.md) |

| **C3-REV2** alfabe | Doküman KABUL | 2026-06-22 | [gate0-c3-rev2-cyrillic-allowed-policy.md](../gate3/gate0-c3-rev2-cyrillic-allowed-policy.md) |

| Gate 3B HR | — | **NOT STARTED** | `06-hr` FROZEN gerekir |

| Spec Alignment Audit | ŞARTLI PASS | — | [spec-alignment-audit-after-gate2b7c.md](../gate2/spec-alignment-audit-after-gate2b7c.md) |

| Gate Compliance Recovery | Kabul | — | [gate-compliance-recovery-audit.md](../gate3/gate-compliance-recovery-audit.md) |



**Kullanıcı kararları:** [gate0-user-final-decision-needed.md](../gate3/gate0-user-final-decision-needed.md) · **FROZEN onay:** [gate0-platform-spec-frozen-approval.md](../gate3/gate0-platform-spec-frozen-approval.md) · **Gate 3A/3A.2 FINAL PASS:** [gate3a-final-pass-record.md](../gate3/gate3a-final-pass-record.md)



---



## Recovery yol haritası



| Adım | İçerik | Durum |

|------|--------|--------|

| A | Gate 0 final / 01–05 freeze | **Kısmi** — 01–05 FROZEN ✓ |

| B | Full snapshot → `docs/v3-spec/` | **Kısmi** — 01 + 05 mevcut |

| C | Gate 3A / 3A.2 statü (dokümantasyon) | Tamamlandı |

| D | 01–05 FROZEN | ☑ 2026-06-18 |

| E | Gate 3C Central UI | **3C.1** PASS · sonraki: **UTF-8 Input Support + Field-Specific Validation Cleanup** |

| F | Money final acceptance | ☑ **Tamamlandı** — 2026-06-22 |

| G | Gate 3B HR (`06` FROZEN sonrası) | Donduruldu |



---



## V2'den ne taşınır, ne taşınmaz



**Referans (davranış):** permission modeli, admin kontrol merkezi, registry, gate disiplini, i18n yönü.



**Taşınmaz:** V2 servis/route/CSS kopyası, patch zinciri, monolith stil dosyaları, frontend-only permission.



**Yeni domain kodu:** HR, Stock, Purchasing, Finance — Gate recovery tamamlanana ve kullanıcı onayı verilene kadar **başlatılmaz**.


