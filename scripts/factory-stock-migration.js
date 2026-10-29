'use strict';

/**
 * Eski FABRİKA STOK projesinin kalan stoklarını FAB-01 mülkiyetine taşır.
 *   Plan (yalnız okur):  node scripts/factory-stock-migration.js --target=host:port/db [--out=plan.json]
 *   Uygula:              ... --apply --user-id=N --reason="..." --plan-hash=<plan çıktısındaki hash> [--key=ANAHTAR]
 *   Geri al:             ... --rollback --user-id=N [--key=ANAHTAR]
 * --target bağlantıyla birebir eşleşmezse çalışmaz. Uygulama planı inceledikten sonra plan hash ile yapılır;
 * veri o arada değiştiyse işlem reddedilir. Aynı anahtarla ikinci uygulama yeni kayıt üretmez.
 */

require('dotenv').config();
const fs = require('fs');
const env = require('../backend/config/env');
const { query, getPool } = require('../backend/config/db');
const {
  DEFAULT_KEY,
  planFactoryStockMigration,
  applyFactoryStockMigration,
  rollbackFactoryStockMigration
} = require('../backend/services/factoryStockMigrationService');

function argValue(name) {
  const prefix = `--${name}=`;
  const arg = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
}
const hasFlag = (name) => process.argv.slice(2).includes(`--${name}`);

(async () => {
  let exitCode = 0;
  try {
    const actualTarget = `${env.db.host}:${env.db.port}/${env.db.database}`;
    if (argValue('target') !== actualTarget) {
      console.error(`Hedef doğrulanmadı. Bu bağlantı için --target=${actualTarget} verin.`);
      process.exit(1);
    }
    const [server] = await query('SELECT @@port AS port, DATABASE() AS db');
    if (Number(server.port) !== Number(env.db.port) || server.db !== env.db.database) {
      throw new Error(`Bağlantı hedefle eşleşmiyor (port=${server.port}, db=${server.db})`);
    }

    const key = argValue('key') || DEFAULT_KEY;
    let result;
    if (hasFlag('apply')) {
      const userId = Number(argValue('user-id'));
      if (!userId) throw new Error('--user-id zorunlu');
      if (!argValue('plan-hash')) throw new Error('--plan-hash zorunlu (önce planı inceleyin)');
      result = await applyFactoryStockMigration(userId, { key, reason: argValue('reason'), expectedPlanHash: argValue('plan-hash') });
    } else if (hasFlag('rollback')) {
      const userId = Number(argValue('user-id'));
      if (!userId) throw new Error('--user-id zorunlu');
      result = await rollbackFactoryStockMigration(userId, { key });
    } else {
      result = await planFactoryStockMigration();
    }
    const text = JSON.stringify(result, null, 2);
    if (argValue('out')) fs.writeFileSync(argValue('out'), text);
    console.log(argValue('out') && !hasFlag('apply') && !hasFlag('rollback')
      ? JSON.stringify({ planHash: result.planHash, totals: result.plan.totals, excluded: result.plan.excluded.length, blockers: result.plan.blockers })
      : text);
  } catch (err) {
    console.error('Geçiş hatası:', err.code || '', err.message);
    if (err.blockers) console.error(JSON.stringify(err.blockers, null, 2));
    if (err.problems) console.error(JSON.stringify(err.problems, null, 2));
    exitCode = 1;
  } finally {
    await getPool().end().catch(() => {});
  }
  process.exit(exitCode);
})();
