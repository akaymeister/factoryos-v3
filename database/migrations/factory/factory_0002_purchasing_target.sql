-- factory_0002_purchasing_target.sql
-- Aşama 3 — Satınalma hedefi PROJE veya FABRİKA olabilir. Fabrika projects tablosuna yazılmaz.
-- Mevcut satırlar target_type = 'project', line_type = 'stock' olarak kalır; değerleri değişmez.
-- factories tablosuna bağlandığı için factory modülünde, factory_0001'den sonra çalışır.
-- Hizmet ve duran varlık satırları yalnız fabrika hedefinde, ürün ve depo olmadan tutulur.

ALTER TABLE purchase_requests
  ADD COLUMN target_type ENUM('project', 'factory') NOT NULL DEFAULT 'project' AFTER status,
  ADD COLUMN factory_id BIGINT UNSIGNED NULL AFTER project_id,
  MODIFY COLUMN project_id BIGINT UNSIGNED NULL,
  ADD KEY idx_pr_factory (factory_id),
  ADD CONSTRAINT fk_pr_factory FOREIGN KEY (factory_id) REFERENCES factories (id),
  ADD CONSTRAINT chk_pr_target CHECK (
    (target_type = 'project' AND project_id IS NOT NULL AND factory_id IS NULL)
    OR (target_type = 'factory' AND factory_id IS NOT NULL AND project_id IS NULL)
  );

ALTER TABLE purchase_request_lines
  ADD COLUMN factory_id BIGINT UNSIGNED NULL AFTER project_id,
  ADD COLUMN line_type ENUM('stock', 'service', 'fixed_asset') NOT NULL DEFAULT 'stock' AFTER factory_id,
  ADD COLUMN item_description VARCHAR(255) NULL AFTER product_id,
  MODIFY COLUMN project_id BIGINT UNSIGNED NULL,
  MODIFY COLUMN warehouse_id BIGINT UNSIGNED NULL,
  MODIFY COLUMN product_id BIGINT UNSIGNED NULL,
  ADD KEY idx_prl_factory (factory_id),
  ADD CONSTRAINT fk_prl_factory FOREIGN KEY (factory_id) REFERENCES factories (id),
  ADD CONSTRAINT chk_prl_owner CHECK (
    (project_id IS NOT NULL AND factory_id IS NULL)
    OR (project_id IS NULL AND factory_id IS NOT NULL)
  ),
  ADD CONSTRAINT chk_prl_line_type CHECK (
    (line_type = 'stock' AND product_id IS NOT NULL AND warehouse_id IS NOT NULL)
    OR (
      line_type <> 'stock' AND product_id IS NULL AND warehouse_id IS NULL
      AND item_description IS NOT NULL AND project_id IS NULL
    )
  );

ALTER TABLE purchase_order_lines
  ADD COLUMN line_type ENUM('stock', 'service', 'fixed_asset') NOT NULL DEFAULT 'stock' AFTER line_no,
  ADD COLUMN item_description VARCHAR(255) NULL AFTER product_id,
  MODIFY COLUMN product_id BIGINT UNSIGNED NULL,
  MODIFY COLUMN warehouse_id BIGINT UNSIGNED NULL,
  ADD CONSTRAINT chk_pol_line_type CHECK (
    (line_type = 'stock' AND product_id IS NOT NULL AND warehouse_id IS NOT NULL)
    OR (line_type <> 'stock' AND product_id IS NULL AND warehouse_id IS NULL AND item_description IS NOT NULL)
  );
