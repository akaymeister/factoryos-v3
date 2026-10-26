'use strict';

/**
 * consumer_project_id öncesi yapılmış ödünç / fabrika stoğu çıkışlarını düzeltir.
 * Stok çıkışı, başka projenin veya fabrikanın stoğunu kullanınca notlara
 * hedef projenin "KOD AD" etiketini yazıyordu; bu etiket hedef projeyi verir.
 * project_id (stoğun düştüğü proje) değişmez.
 * Varsayılan kuru çalıştırmadır; yazmak için --apply.
 */
const { query, getPool } = require('../backend/config/db');

const apply = process.argv.includes('--apply');

(async () => {
  const projects = await query('SELECT id, project_code, project_name FROM projects');
  const labels = projects.map((p) => ({ id: Number(p.id), label: `${p.project_code} ${p.project_name}` }));
  const rows = await query(
    `SELECT id, movement_no, project_id, consumer_project_id, notes
     FROM stock_movements
     WHERE movement_type = 'PROJECT_ISSUE_OUT' AND notes IS NOT NULL AND notes <> ''`
  );
  const report = [];
  for (const row of rows) {
    const notes = String(row.notes);
    const match = labels.find((item) => notes === item.label || notes.endsWith(`(${item.label})`));
    if (!match) continue;
    if (row.project_id != null && Number(row.project_id) === match.id) continue;
    if (row.consumer_project_id != null && Number(row.consumer_project_id) === match.id) continue;
    if (apply) {
      await query(
        'UPDATE stock_movements SET consumer_project_id = :consumer WHERE id = :id',
        { consumer: match.id, id: row.id }
      );
    }
    report.push({
      movementNo: row.movement_no,
      stockProjectId: row.project_id == null ? null : Number(row.project_id),
      consumerFrom: row.consumer_project_id == null ? null : Number(row.consumer_project_id),
      consumerTo: match.id,
      written: apply
    });
  }
  console.log(JSON.stringify(report, null, 1));
  await getPool().end();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
