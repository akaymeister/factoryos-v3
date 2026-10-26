'use strict';

require('dotenv').config();
const { runMigrations } = require('../backend/services/migrationRunner');

(async () => {
  try {
    const result = await runMigrations({ appliedBy: 'npm:db:migrate' });
    console.log('Migration tamamlandı:', JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Migration hatası:', err.message);
    process.exit(1);
  }
})();
