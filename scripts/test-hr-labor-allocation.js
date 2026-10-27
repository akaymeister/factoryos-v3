'use strict';

const assert = require('assert');
const {
  splitExact, allocateEmployee, targetOf, sumMicro, componentsOf
} = require('../backend/services/hrLaborAllocation');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

const micro = (v) => Math.round(Number(v) * 1e6);
const total = (rows) => sumMicro(rows.flatMap((r) => [r.normalShare, r.overtimeShare]));

test('splitExact parçaları tutara birebir eşit', () => {
  const parts = splitExact(100, [1, 1, 1]);
  assert.strictEqual(micro(sumMicro(parts)), micro(100));
  assert.deepStrictEqual(parts.map(micro).sort(), [33333333, 33333333, 33333334].sort());
  assert.strictEqual(splitExact(10, [0, 0]), null);
  const neg = splitExact(-7.000001, [3, 4]);
  assert.strictEqual(micro(sumMicro(neg)), micro(-7.000001));
});

test('sınıf hedefleri: A proje, B/C/D fabrika, E maliyetsiz, F dağıtılamayan, sınıfsız eski kural', () => {
  assert.strictEqual(targetOf({ laborClass: 'A', projectId: 5 }).type, 'project');
  for (const cls of ['B', 'C', 'D']) assert.strictEqual(targetOf({ laborClass: cls, factoryId: 1 }).type, 'factory');
  assert.strictEqual(targetOf({ laborClass: 'E' }), null);
  assert.deepStrictEqual(
    [targetOf({ laborClass: 'F', projectId: 5 }).type, targetOf({ laborClass: 'F' }).reason],
    ['unassigned', 'incomplete']
  );
  assert.strictEqual(targetOf({ laborClass: null, projectId: 7 }).projectId, 7);
  assert.strictEqual(targetOf({ laborClass: null, projectId: null }).reason, 'projectless');
});

test('çalışan dağıtımı bordro toplamına birebir eşit; E saati tabana girmez', () => {
  const line = { totalReporting: 1000.123457, overtimeReporting: 77.777777 };
  const rows = allocateEmployee(line, [
    { laborClass: 'A', projectId: 11, normalHours: 72, overtimeHours: 3 },
    { laborClass: 'B', factoryId: 1, normalHours: 40, overtimeHours: 0 },
    { laborClass: 'C', factoryId: 1, normalHours: 8, overtimeHours: 0 },
    { laborClass: 'D', factoryId: 1, normalHours: 16, overtimeHours: 0 },
    { laborClass: 'E', normalHours: 0, overtimeHours: 0 },
    { laborClass: null, projectId: 12, normalHours: 8, overtimeHours: 1 }
  ]);
  assert.strictEqual(micro(total(rows)), micro(line.totalReporting));
  assert.ok(rows.every((r) => r.normalBasis === 144 && r.overtimeBasis === 4));
  assert.ok(!rows.some((r) => r.laborClass === 'E'));
  const a = rows.find((r) => r.laborClass === 'A');
  assert.ok(Math.abs(micro(a.overtimeShare) - micro(77.777777 * 3 / 4)) <= 1);
  assert.strictEqual(new Set(rows.map((r) => r.targetKey)).size, rows.length);
});

test('saat yoksa tutar dağıtılamayan satıra gider ve kaybolmaz', () => {
  const rows = allocateEmployee({ totalReporting: 500, overtimeReporting: 0 }, [{ laborClass: 'E', normalHours: 0, overtimeHours: 0 }]);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].reason, 'no_hours');
  assert.strictEqual(micro(total(rows)), micro(500));
});

test('normal pay = toplam − fazla mesai', () => {
  const c = componentsOf({ totalReporting: 10, overtimeReporting: 2.5, normalReporting: 999 });
  assert.deepStrictEqual([c.normalReporting, c.overtimeReporting], [7.5, 2.5]);
});

console.log(`hr labor allocation: ${passed} passed`);
