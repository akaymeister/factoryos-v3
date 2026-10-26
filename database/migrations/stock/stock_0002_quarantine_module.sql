-- stock_0002_quarantine_module.sql
-- Stock Gate 3 foundation REDDEDİLDİ — modül karantinaya alınır (tablolar korunur).

UPDATE erp_modules
SET is_active = 0, is_visible = 0
WHERE module_key = 'stock';

UPDATE erp_pages
SET is_active = 0, is_visible = 0, show_in_nav = 0
WHERE module_key = 'stock';

UPDATE erp_page_cards
SET is_active = 0, is_visible = 0
WHERE module_key = 'stock';
