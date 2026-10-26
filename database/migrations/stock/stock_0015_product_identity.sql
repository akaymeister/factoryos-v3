-- Ürün kimliği: malzeme adı + marka + en + boy + kalınlık.
-- Boş marka ve boş ölçü 0 sayılır. Uygulama identity_key değerini yazar;
-- tekil indeks aynı kimliğin ikinci kez açılmasını engeller.

ALTER TABLE stock_products
  ADD COLUMN identity_key VARCHAR(400) NULL;

UPDATE stock_products
SET identity_key = CONCAT(
  material_name,
  '|',
  IF(brand_id IS NULL, '0', CAST(brand_id AS CHAR)),
  '|',
  IF(width_mm IS NULL, '0', CAST(width_mm AS CHAR)),
  '|',
  IF(depth_mm IS NULL, '0', CAST(depth_mm AS CHAR)),
  '|',
  IF(thickness_mm IS NULL, '0', CAST(thickness_mm AS CHAR))
);

ALTER TABLE stock_products
  DROP INDEX uq_stock_products_material_name,
  ADD UNIQUE KEY uq_stock_products_identity (identity_key);
