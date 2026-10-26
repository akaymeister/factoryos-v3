-- stock_0005_products_full_model.sql
-- Stock Products — warehouse-bound master columns

ALTER TABLE stock_products
  ADD COLUMN warehouse_id BIGINT UNSIGNED NULL AFTER product_code,
  ADD COLUMN display_name VARCHAR(512) NULL AFTER warehouse_id,
  ADD COLUMN critical_stock_qty DECIMAL(18,6) NULL AFTER m3_per_piece,
  ADD COLUMN description TEXT NULL AFTER critical_stock_qty,
  ADD COLUMN reference_unit_price DECIMAL(18,6) NULL COMMENT 'Excel import reference only' AFTER description,
  ADD KEY idx_stock_products_warehouse (warehouse_id);

UPDATE stock_products
  SET display_name = name
  WHERE display_name IS NULL OR display_name = '';

UPDATE stock_products p
  INNER JOIN (
    SELECT id FROM stock_warehouses
    WHERE deleted_at IS NULL AND is_active = 1
    ORDER BY id ASC
    LIMIT 1
  ) w ON 1 = 1
  SET p.warehouse_id = w.id
  WHERE p.warehouse_id IS NULL;

ALTER TABLE stock_products
  CHANGE COLUMN name material_name VARCHAR(256) NOT NULL;

ALTER TABLE stock_products
  MODIFY display_name VARCHAR(512) NOT NULL,
  MODIFY warehouse_id BIGINT UNSIGNED NOT NULL,
  ADD CONSTRAINT fk_stock_products_warehouse
    FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id);
