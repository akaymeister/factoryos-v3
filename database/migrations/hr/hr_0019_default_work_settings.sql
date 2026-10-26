-- Yeni kurulum varsayılanı: çalışma şekilleri, kullanılan fazla mesai, mesai saatleri ve molalar.
-- Tabloda kayıt varsa hiçbir satır yazılmaz. Kurulu ayarlar korunur; kullanıcı sonra değiştirebilir.

INSERT INTO hr_work_types
  (code, name_tr, name_en, name_ru, name_uz, work_type, hour_source, fixed_minutes, pay_multiplier, is_active, sort_order)
SELECT seed.code, seed.name_tr, seed.name_en, seed.name_ru, seed.name_uz, seed.work_type, seed.hour_source,
       seed.fixed_minutes, seed.pay_multiplier, seed.is_active, seed.sort_order
FROM (
  SELECT 'normal_calisma' AS code, 'Normal Çalışma' AS name_tr, CAST(NULL AS CHAR(100)) AS name_en,
         CAST(NULL AS CHAR(100)) AS name_ru, CAST(NULL AS CHAR(100)) AS name_uz,
         'normal' AS work_type, 'clock' AS hour_source, CAST(NULL AS UNSIGNED) AS fixed_minutes,
         1.0000 AS pay_multiplier, 1 AS is_active, 0 AS sort_order
  UNION ALL SELECT 'fazla_mesai', 'Fazla mesai', NULL, NULL, NULL, 'overtime', 'clock', NULL, 1.0000, 1, 0
  UNION ALL SELECT 'gelmedi', 'Gelmedi', NULL, NULL, NULL, 'leave', 'clock', NULL, 0.0000, 1, 0
  UNION ALL SELECT 'saat_24', '24 saat', '24 hours', '24 часа', '24 soat', 'normal', 'clock', NULL, 1.0000, 1, 15
  UNION ALL SELECT 'yillik_izin', 'Yıllık izin', 'Annual leave', 'Ежегодный отпуск', 'Yillik ta''til', 'leave', 'standard_day', NULL, 1.0000, 1, 40
  UNION ALL SELECT 'ucretli_izin', 'Ücretli izin', 'Paid leave', 'Оплачиваемый отпуск', 'Haq to''lanadigan ta''til', 'leave', 'standard_day', NULL, 1.0000, 1, 41
  UNION ALL SELECT 'ucretsiz_izin', 'Ücretsiz izin', 'Unpaid leave', 'Неоплачиваемый отпуск', 'Haqsiz ta''til', 'leave', 'zero', NULL, 1.0000, 1, 42
) AS seed
WHERE NOT EXISTS (SELECT 1 FROM hr_work_types);

INSERT INTO hr_overtime_rule_periods
  (valid_from, valid_to, overtime_work_type_id, sunday_overtime_work_type_id, note)
SELECT '2000-01-01', NULL, weekday_type.id, sunday_type.id, NULL
FROM hr_work_types weekday_type
INNER JOIN hr_work_types sunday_type ON sunday_type.code = 'fazla_mesai'
WHERE weekday_type.code = 'fazla_mesai'
  AND NOT EXISTS (SELECT 1 FROM hr_overtime_rule_periods);

INSERT INTO hr_rule_periods
  (scope, shift_id, valid_from, valid_to, name, standard_start_time, standard_end_time,
   time_deduction_minutes, working_days, sunday_workable, sunday_paid, monthly_work_days,
   day_completion_diff, standard_daily_minutes, monthly_work_hours, note)
SELECT 'general', NULL, '2000-01-01', NULL, 'Standart Çalışma Saati', '08:00:00', '18:00:00',
       30, 'mon,tue,wed,thu,fri,sat', 1, 0, 26.00, 0, 480, 208.00, NULL
WHERE NOT EXISTS (SELECT 1 FROM hr_rule_periods);

INSERT INTO hr_rule_breaks (period_id, name, start_time, end_time, break_kind, sort_order)
SELECT period.id, seed.name, seed.start_time, seed.end_time, seed.break_kind, seed.sort_order
FROM hr_rule_periods period
INNER JOIN (
  SELECT 'sabah çayı' AS name, '10:00:00' AS start_time, '10:15:00' AS end_time, 'normal' AS break_kind, 0 AS sort_order
  UNION ALL SELECT 'öğle yemeği', '12:30:00', '13:30:00', 'normal', 1
  UNION ALL SELECT 'akşam çayı', '15:00:00', '15:15:00', 'normal', 2
) AS seed
WHERE period.scope = 'general'
  AND period.name = 'Standart Çalışma Saati'
  AND NOT EXISTS (SELECT 1 FROM hr_rule_breaks);
