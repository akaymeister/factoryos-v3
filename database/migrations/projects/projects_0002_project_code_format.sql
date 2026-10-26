-- projects_0002_project_code_format.sql
-- Proje kodu formatı: {PREFIX}-{AUTO}{MM}{YY}-{SHORT}
-- Örnek: PRJ-00010626-MR

ALTER TABLE projects
  MODIFY COLUMN project_code VARCHAR(48) NOT NULL;

ALTER TABLE projects
  ADD COLUMN project_prefix VARCHAR(16) NULL AFTER project_code,
  ADD COLUMN project_auto_number CHAR(4) NULL AFTER project_prefix,
  ADD COLUMN project_month CHAR(2) NULL AFTER project_auto_number,
  ADD COLUMN project_year_short CHAR(2) NULL AFTER project_month,
  ADD COLUMN project_short_code VARCHAR(16) NULL AFTER project_year_short;

-- Yeni formattaki mevcut kayıtları ayrıştır
UPDATE projects
SET
  project_prefix = UPPER(SUBSTRING_INDEX(project_code, '-', 1)),
  project_short_code = UPPER(SUBSTRING_INDEX(project_code, '-', -1)),
  project_auto_number = LEFT(SUBSTRING_INDEX(SUBSTRING_INDEX(project_code, '-', 2), '-', -1), 4),
  project_month = SUBSTRING(SUBSTRING_INDEX(SUBSTRING_INDEX(project_code, '-', 2), '-', -1), 5, 2),
  project_year_short = SUBSTRING(SUBSTRING_INDEX(SUBSTRING_INDEX(project_code, '-', 2), '-', -1), 7, 2)
WHERE project_code REGEXP '^[A-Za-z0-9]+-[0-9]{8}-[A-Za-z0-9]+$'
  AND project_prefix IS NULL;

-- Eski format kayıtlar: prefix bazlı sıra, ay/yıl created_at'ten
UPDATE projects p
INNER JOIN (
  SELECT
    id,
    UPPER(SUBSTRING_INDEX(project_code, '-', 1)) AS pfx,
    ROW_NUMBER() OVER (
      PARTITION BY UPPER(SUBSTRING_INDEX(project_code, '-', 1))
      ORDER BY id
    ) AS seq
  FROM projects
  WHERE project_prefix IS NULL
) ranked ON p.id = ranked.id
SET
  p.project_prefix = ranked.pfx,
  p.project_auto_number = LPAD(ranked.seq, 4, '0'),
  p.project_month = LPAD(MONTH(p.created_at), 2, '0'),
  p.project_year_short = LPAD(MOD(YEAR(p.created_at), 100), 2, '0'),
  p.project_short_code = CASE
    WHEN (LENGTH(p.project_code) - LENGTH(REPLACE(p.project_code, '-', ''))) >= 2
      AND UPPER(SUBSTRING_INDEX(p.project_code, '-', -1)) REGEXP '^[A-Za-z0-9]+$'
      AND UPPER(SUBSTRING_INDEX(p.project_code, '-', -1)) != UPPER(
        SUBSTRING_INDEX(SUBSTRING_INDEX(p.project_code, '-', 2), '-', -1)
      )
    THEN UPPER(LEFT(SUBSTRING_INDEX(p.project_code, '-', -1), 16))
    ELSE CONCAT('P', LPAD(p.id, 3, '0'))
  END
WHERE p.project_prefix IS NULL;

-- Eski kodları yeni formata dönüştür (çakışma riski: kısa koda id ekle)
UPDATE projects p
INNER JOIN (
  SELECT project_code, COUNT(*) AS cnt
  FROM projects
  GROUP BY project_code
  HAVING cnt > 1
) dup ON p.project_code = dup.project_code
SET p.project_short_code = CONCAT(LEFT(p.project_short_code, 10), 'D', MOD(p.id, 9999));

UPDATE projects
SET project_code = CONCAT(
  project_prefix, '-',
  project_auto_number, project_month, project_year_short, '-',
  project_short_code
)
WHERE project_code NOT REGEXP '^[A-Za-z0-9]+-[0-9]{8}-[A-Za-z0-9]+$'
   OR project_code != CONCAT(
        project_prefix, '-',
        project_auto_number, project_month, project_year_short, '-',
        project_short_code
      );

-- Hâlâ duplicate project_code varsa kısa koda id suffix
UPDATE projects p
INNER JOIN (
  SELECT project_code, MIN(id) AS keep_id
  FROM projects
  GROUP BY project_code
  HAVING COUNT(*) > 1
) d ON p.project_code = d.project_code AND p.id != d.keep_id
SET
  p.project_short_code = CONCAT(LEFT(p.project_short_code, 10), 'X', MOD(p.id, 9999)),
  p.project_code = CONCAT(
    p.project_prefix, '-',
    p.project_auto_number, p.project_month, p.project_year_short, '-',
    CONCAT(LEFT(p.project_short_code, 10), 'X', MOD(p.id, 9999))
  );

ALTER TABLE projects
  MODIFY COLUMN project_prefix VARCHAR(16) NOT NULL,
  MODIFY COLUMN project_auto_number CHAR(4) NOT NULL,
  MODIFY COLUMN project_month CHAR(2) NOT NULL,
  MODIFY COLUMN project_year_short CHAR(2) NOT NULL,
  MODIFY COLUMN project_short_code VARCHAR(16) NOT NULL;

ALTER TABLE projects
  ADD UNIQUE KEY uq_projects_prefix_auto (project_prefix, project_auto_number);
