'use strict';

require('dotenv').config();
const env = require('../backend/config/env');
const { runMigrations } = require('../backend/services/migrationRunner');

function argValue(name) {
  const prefix = `--${name}=`;
  const arg = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
}

(async () => {
  try {
    const only = String(argValue('only') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const actualTarget = `${env.db.host}:${env.db.port}/${env.db.database}`;

    // Hedefli çalıştırmada yanlış veritabanına yazmamak için hedef açıkça doğrulanır.
    if (only.length && argValue('target') !== actualTarget) {
      console.error(`Hedef doğrulanmadı. Bu bağlantı için --target=${actualTarget} verin.`);
      process.exit(1);
    }

    const result = await runMigrations({
      appliedBy: only.length ? 'npm:db:migrate:only' : 'npm:db:migrate',
      only
    });
    console.log('Migration tamamlandı:', JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Migration hatası:', err.message);
    process.exit(1);
  }
})();
