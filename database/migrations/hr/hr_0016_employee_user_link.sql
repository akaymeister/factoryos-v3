-- hr_0016_employee_user_link.sql
-- Personel kartı ↔ sistem kullanıcısı bağlantısı tekildir (Admin › Kullanıcı düzenle › Bağlı personel).
-- Onay akışındaki pozisyon adımları bu bağlantı üzerinden kullanıcıya ulaşır.

ALTER TABLE hr_employees
  ADD UNIQUE KEY uq_hr_employees_user (user_id);
