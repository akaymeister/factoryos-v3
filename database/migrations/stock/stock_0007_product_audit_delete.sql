-- stock_0007_product_audit_delete.sql
-- Ürün silme işlemi audit kaydı

ALTER TABLE stock_product_audit
  MODIFY action ENUM('create', 'update', 'disable', 'import', 'delete') NOT NULL;
