-- stock_0006_products_audit_unique.sql
-- Duplicate material_name cleanup, unique index, product audit log

UPDATE stock_products p
INNER JOIN (
  SELECT material_name, MIN(id) AS keep_id, COUNT(*) AS cnt
  FROM stock_products
  WHERE deleted_at IS NULL
  GROUP BY material_name
  HAVING cnt > 1
) d ON p.material_name = d.material_name AND p.id <> d.keep_id
SET p.material_name = CONCAT(p.material_name, '-', p.id);

ALTER TABLE stock_products
  ADD UNIQUE KEY uq_stock_products_material_name (material_name);

CREATE TABLE IF NOT EXISTS stock_product_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_id BIGINT UNSIGNED NULL,
  product_code VARCHAR(32) NOT NULL,
  material_name VARCHAR(256) NOT NULL,
  display_name VARCHAR(512) NULL,
  warehouse_id BIGINT UNSIGNED NULL,
  warehouse_name VARCHAR(128) NULL,
  brand_id BIGINT UNSIGNED NULL,
  brand_name VARCHAR(128) NULL,
  action ENUM('create', 'update', 'disable', 'import') NOT NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  actor_name VARCHAR(128) NULL,
  metadata_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_spa_product (product_id),
  KEY idx_spa_action_date (action, created_at),
  KEY idx_spa_actor (actor_user_id),
  CONSTRAINT fk_spa_product FOREIGN KEY (product_id) REFERENCES stock_products (id) ON DELETE SET NULL,
  CONSTRAINT fk_spa_warehouse FOREIGN KEY (warehouse_id) REFERENCES stock_warehouses (id) ON DELETE SET NULL,
  CONSTRAINT fk_spa_brand FOREIGN KEY (brand_id) REFERENCES stock_brands (id) ON DELETE SET NULL,
  CONSTRAINT fk_spa_actor FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
