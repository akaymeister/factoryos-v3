-- Alt depo sırası. Yeni kayıtlar sona eklenir; sıra sürükle-bırak ile değişir.

ALTER TABLE stock_categories
  ADD COLUMN sort_order INT NOT NULL DEFAULT 0 AFTER is_active;

UPDATE stock_categories
SET sort_order = id
WHERE sort_order = 0;
