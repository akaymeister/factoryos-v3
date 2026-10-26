-- core_0014_nav_section.sql
-- Sayfa, modül accordion'u içinde bir ara başlığa bağlanabilir.
-- Boş alan düz menü satırı olarak kalır.

ALTER TABLE erp_pages
  ADD COLUMN nav_section_key VARCHAR(128) NULL AFTER show_in_nav,
  ADD COLUMN nav_section_i18n_key VARCHAR(128) NULL AFTER nav_section_key,
  ADD COLUMN nav_section_path VARCHAR(255) NULL AFTER nav_section_i18n_key;
