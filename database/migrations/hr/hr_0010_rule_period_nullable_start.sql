-- Pasif mesai saati kaydının başlangıç tarihi yoktur. Aktif edilince tarih yazılır.

ALTER TABLE hr_rule_periods
  MODIFY valid_from DATE NULL;
