-- Mesai saati ayarında tarih aralığı yoktur. Mevcut genel ayar her güne uygulanır.

UPDATE hr_rule_periods
SET valid_from = '2000-01-01', valid_to = NULL
WHERE scope = 'general';
