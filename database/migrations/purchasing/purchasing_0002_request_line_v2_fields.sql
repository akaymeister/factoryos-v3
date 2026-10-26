-- V2-aligned purchase request line fields (no stock/finance writes)

ALTER TABLE purchase_requests
  ADD COLUMN title VARCHAR(255) NULL AFTER notes;

ALTER TABLE purchase_request_lines
  ADD COLUMN line_note VARCHAR(1000) NULL AFTER revision_note,
  ADD COLUMN line_image_path VARCHAR(512) NULL AFTER line_note,
  ADD COLUMN line_pdf_path VARCHAR(512) NULL AFTER line_image_path;
