-- Depo sırası. Yeni depolar sona eklenir; sıra sürükle-bırak ile değişir.

ALTER TABLE stock_warehouses
  ADD COLUMN sort_order INT NOT NULL DEFAULT 0 AFTER is_active;

UPDATE stock_warehouses w
INNER JOIN (
  SELECT id, ROW_NUMBER() OVER (ORDER BY name, id) AS rn
  FROM stock_warehouses
  WHERE deleted_at IS NULL
) ranked ON ranked.id = w.id
SET w.sort_order = ranked.rn;
