-- stock_0003_warehouse_subcategories.sql
-- Stock Step 1 — Depo içinde opsiyonel alt kategori bağlantısı

ALTER TABLE stock_categories
  ADD COLUMN warehouse_id BIGINT UNSIGNED NULL AFTER id,
  ADD KEY idx_stock_categories_warehouse (warehouse_id),
  ADD CONSTRAINT fk_stock_categories_warehouse
    FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id) ON DELETE CASCADE;
