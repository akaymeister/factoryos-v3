'use strict';

/**
 * Tarihsel FIFO sahiplik düzeltmesi.
 *   Plan (yalnız okur):  node scripts/stock-history-correction.js --target=host:port/db [--out=plan.json]
 *   Uygula:              ... --apply --key=ANAHTAR --user-id=N --reason="..." --plan-hash=<plan çıktısındaki hash>
 *   Geri al:             ... --rollback --key=ANAHTAR --user-id=N
 * --target bağlantıyla birebir eşleşmezse çalışmaz. Uygulama planı inceledikten sonra plan hash ile yapılır;
 * veri o arada değiştiyse işlem reddedilir.
 */

require('dotenv').config();
const fs = require('fs');
const env = require('../backend/config/env');
const { query, getPool } = require('../backend/config/db');
const {
  planHistoricalCorrection,
  applyHistoricalCorrection,
  rollbackHistoricalCorrection
} = require('../backend/services/stockHistoryCorrectionService');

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

    let result;
    if (hasFlag('apply')) {
      const userId = Number(argValue('user-id'));
      if (!userId) throw new Error('--user-id zorunlu');
      if (!argValue('plan-hash')) throw new Error('--plan-hash zorunlu (önce planı inceleyin)');
      result = await applyHistoricalCorrection(userId, {
        key: argValue('key'),
        reason: argValue('reason'),
        expectedPlanHash: argValue('plan-hash')
      });
    } else if (hasFlag('rollback')) {
      const userId = Number(argValue('user-id'));
      if (!userId) throw new Error('--user-id zorunlu');
      result = await rollbackHistoricalCorrection(userId, { key: argValue('key') });
    } else {
      result = await planHistoricalCorrection();
    }
    const text = JSON.stringify(result, null, 2);
    if (argValue('out')) fs.writeFileSync(argValue('out'), text);
    console.log(argValue('out') && !hasFlag('apply') && !hasFlag('rollback')
      ? JSON.stringify({ planHash: result.planHash, summary: result.plan.summary, blockers: result.plan.blockers })
      : text);
  } catch (err) {
    console.error('Düzeltme hatası:', err.code || '', err.message);
    if (err.blockers) console.error(JSON.stringify(err.blockers, null, 2));
    if (err.problems) console.error(JSON.stringify(err.problems, null, 2));
    exitCode = 1;
  } finally {
    await getPool().end().catch(() => {});
  }
  process.exit(exitCode);
})();
