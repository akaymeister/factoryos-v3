-- stock_0011_issue_consumer_project.sql
-- project_id: stoğun düştüğü proje (proje stok bakiyesi). NULL ise fabrika stoğu.
-- consumer_project_id: malzemeyi kullanan proje (proje maliyeti).

ALTER TABLE stock_movements
  ADD COLUMN consumer_project_id BIGINT UNSIGNED NULL AFTER project_id,
  ADD KEY idx_sm_consumer_project (consumer_project_id),
  ADD CONSTRAINT fk_sm_consumer_project FOREIGN KEY (consumer_project_id) REFERENCES projects (id);

UPDATE stock_movements
SET consumer_project_id = project_id
WHERE movement_type = 'PROJECT_ISSUE_OUT' AND project_id IS NOT NULL;
