# İK V2 → V3 karşılaştırma

Durum: analiz kaydı. Gate 3B belgelerinde İK, `06-hr` donmadan başlatılmayacak diye duruyor. Bu dosya, açık uygulama isteği üzerine kaynak farkını yazar. Formül uydurulmaz.

## Korunan maaş motoru

Kaynak: `Fabrika-ERP-V2/backend/services/hrService.js`

| Davranış | Fonksiyon | Satır |
| --- | --- | --- |
| Tek kırılım | `computeWageBreakdown` | 154–322 |
| Kur standardı | yorum | 94: `1 USD = X UZS` |
| Para kümesi | `WAGE_CURRENCIES` | 97: yalnız `USD`, `UZS` |
| Tutar yuvarlama | `_wageRound2`, `_wageParseAmount` | 106–118: `Math.round(n * 100) / 100`, negatif tutar `null` |
| Kur yuvarlama | `_wageParseFx`, `parseFxRate` | 121–126 ve 82–87: `Math.round(n * 1e6) / 1e6` |
| Aynı para | fx = 1, diğer para alanları `null` | 210–211, 270–281 |
| USD toplam + UZS resmî | gayriresmî = toplam − resmî / fx | 248–250 |
| UZS toplam + USD resmî | gayriresmî = toplam − resmî × fx | 251–254 |
| Küçük tutar eşiği | toplam &lt; 2_000_000 ve resmî &lt; 500_000 ise USD–USD | 176–183 |
| Boş resmî | tutar 0, para birimi toplama çekilir, fx 1 | 160–163, 150 |
| Negatif gayriresmî | `salary_unofficial_negative` | 258–260 |
| Günlük sütun | `divSafe` | 1148–1171 |
| Bölen | `monthly_work_days`; saat için standart günlük saat | 1128, 1166–1171 |
| Ay bordro kuru | `resolveMonthPayrollUsdUzsRate` | 375–381: kilit &gt; ayar &gt; personel |

V3 kopyası: `backend/services/hrWageEngine.js`. Karşılaştırma: `node scripts/test-hr-wage-engine.js` (V2 `computeWageBreakdown` export’u ile aynı girdi).

Günlük ücret `maaş / 22` değildir. `monthly_work_days` 0 veya yoksa `divSafe` `null` döner. Mockup’taki 22 gün ve 8 saat örnektir, motor değildir.

## İK belgesinin istediği farklar

- Personel listesinde rgu / grgu / gu kodları yok. Günlük ücret, yetkili ücret kartının içinde ve insan dilinde.
- Dört plan: yalnız resmî yerel, resmî+gayriresmî yerel, resmî yerel + gayriresmî rapor, yalnız gayriresmî rapor.
- Etiketler şirket yerel ve rapor para biriminden gelir. Sabit UZS / USD / TL yazılmaz.
- Personel toplamı sistem kurunu kullanır. Satınalma ve depo kuru kullanılmaz.
- İşten çıkış tarihi zorunlu. Çıkış gününden itibaren günlük puantaja girilmez. O aya kadar oluşan hakediş durur.
- Ay kilidi bordronun içindedir. Ayrı Ay kilitleri menüsü yok.
- Kilit, muhasebede ödeme yükümlülüğü açar. Kasa, ödeme onayı olmadan düşmez. Aynı onay ikinci kasa hareketi üretmez.

## V3 uyarlaması

- `docs/v3-spec/05-country-currency-language.md` etiket ve ülke para birimini ayardan okutur. Hardcoded UZS/USD iş kuralını yasaklar.
- Çekirdek `employees` ve `positions` (`core_0002`) yetki varlığıdır. V2 İK şemasıyla aynı değildir: V2 `positions.department_id` zorunludur, V3 pozisyonunda departman yoktur. Çekirdek tablolar değiştirilmez.
- Yeni tablolar `database/migrations/hr/hr_0001_foundation.sql` içindedir (`hr_departments`, `hr_positions`, `hr_employees`, `hr_compensation_history`). Uygulanmadı.
- Ücret görüntüleme `hr.salary.view` ile API’de kapanır. Menüden gizlemek yetmez.
- Dört plan, yalnız yerel UZS ve rapor USD iken V2 girdisine çevrilir (`wageInputFromSalaryPlan`). Çevrim yeni bir kur formülü değildir. Karma planda toplam, motora girmeden önce 2 haneye yuvarlanır; motor girişi zaten 2 haneye çeker.

## Kur kararı (2026-10-01)

Sabit USD raporlama belirsizliği kapatıldı. Üretim hesabı `computeSalaryPlan` kullanır.

- Para birimleri `resolveMoneySettings` yerel ve rapor kodlarıdır.
- Kur, İK ayarı `fx_local_to_reporting` alanından okunur: 1 rapor para = X yerel para. Kodlar admindeki yerel ve rapor para birimidir. Üst bant ve Frankfurter maaş hesabına bağlanmaz. Kayıt yoksa tutar üretilmez.
- Aynı para biriminde çarpım yok, kur 1.
- Kur yoksa `HR_SYSTEM_FX_MISSING`. Satınalma kuru ve varsayılan sayı yok.
- Sistem kuru 12 haneye yuvarlanır. V2’nin 6 haneli `1 USD = X UZS` yuvarlaması küçük birim kurunu bozar. O yuvarlama yalnız eski `computeWageBreakdown` karşılaştırmasında durur.
- Kilitli dönem `hr_payroll_periods.fx_local_to_reporting` değerini saklar. Sonraki ayar değişikliği snapshot satırını yeniden yazmaz.
- `getTopbarFxRate` kullanılmaz. Sözleşmesi 1 USD = X yereldir ve hesaplara bağlanmaz.

## Çelişkiler — kural uydurulmadı

1. **Motor para birimi / V3 ayarı.** V2 motoru yalnız USD ve UZS bilir. V3 raporu USD olmak zorunda değildir. Şirket çifti UZS+USD değilse `POST /api/hr/wage/preview` `HR_WAGE_ENGINE_CURRENCY_SCOPE` döner ve tutar üretmez.
2. **Sistem kuru yok.** V3 migration’larında personel toplamı için sistem kur tablosu yok. Satınalma satırındaki kur personel maaşına bağlanmaz. Karma plan `HR_SYSTEM_FX_MISSING` döner. İstemciden kur kabul edilmez. `computeWageBreakdown` testleri kuru fonksiyon girdisi olarak V2 ile karşılaştırır; bu, ekranın kur uydurduğu anlamına gelmez.
3. **Bordro kuru / personel kuru.** `resolveMonthPayrollUsdUzsRate` kilitli ayın `payroll_usd_uzs_rate` değerini, yoksa İK ayarını kullanır. İK belgesi personel toplamında sistem kuru ister. Bu iki kaynak aynı kayıt değildir. Ay bordrosu bu kur fonksiyonu bağlanmadan yazılmadı.
4. **Mockup 22/8.** Onaylı özlük yerleşimi korunur. Ücret tutarı mockup bölmesinden gelmez.
5. **Gate 3B.** Spec dondurma şartı duruyor. Bu turda puantaj, bordro ve kasa yazılmadı.

## Muhasebe sözleşmesi (bağlı değil)

V3’te bordro yükümlülüğü ve kasa API’si yok. Aşağıdaki akış uygulanmış sayılmaz:

1. Kilitli ay bir ödeme yükümlülüğü taslağı açar. Kasa hareketi açmaz.
2. Resmî ve gayriresmî tutarlar ayrı kasa hesaplarına gider. Hesap kimlikleri muhasebe modülünden gelir.
3. Kasa düşümü yalnız muhasebe `paid` onayından sonra olur.
4. Aynı onay kimliği ikinci kez düşüm üretmez (`idempotency key` = bordro dönemi + personel + kasa + onay kimliği).
5. Avans mahsubu, puantaj hakedişinden düşülür; kasa tekrar düşülmez. Avans kaydı V3’te yok.

## Bu turda bilinçli olarak yazılmayanlar

Günlük ve aylık puantaj, bordro satırları, ücret değerlendirme kaydı, departman CRUD, İK ayarları, işe giriş/çıkışın puantaja etkisi, kasa ve avans. Kaynak formülleri okunmadan bu hesaplar eklenmez.
