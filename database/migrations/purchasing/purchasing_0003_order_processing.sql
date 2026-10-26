-- V2-aligned purchase order processing (per-line supplier, received qty for mal kabul)

ALTER TABLE purchase_order_lines
  ADD COLUMN supplier_id BIGINT UNSIGNED NULL AFTER warehouse_id,
  ADD COLUMN received_qty DECIMAL(18,6) NOT NULL DEFAULT 0 AFTER quantity,
  ADD COLUMN cancel_reason VARCHAR(512) NULL AFTER line_status;

ALTER TABLE purchase_order_lines
  ADD CONSTRAINT fk_pol_supplier FOREIGN KEY (supplier_id) REFERENCES purchase_suppliers (id);
