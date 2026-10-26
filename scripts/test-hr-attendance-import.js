'use strict';

const assert = require('assert');
const imp = require('../backend/services/hrAttendanceImportService');

assert.strictEqual(imp.parseImportDate('2026-09-03'), '2026-09-03');
assert.strictEqual(imp.parseImportDate('3.09.2026'), '2026-09-03');
assert.strictEqual(imp.parseImportDate('03/09/2026'), '2026-09-03');
assert.strictEqual(imp.parseImportDate(''), '');
assert.strictEqual(imp.parseImportClock('7:55'), '07:55');
assert.strictEqual(imp.parseImportClock('08:00:00'), '08:00');
assert.strictEqual(imp.parseImportClock(''), '');
assert.strictEqual(imp.parseImportClock('25:00'), null);
assert.strictEqual(imp.parseImportClock(7.55 / 24), '07:33');
assert.strictEqual(imp.normalizeKey('Çalışma şekli'), 'calisma sekli');
console.log('OK attendance-import-parse');
