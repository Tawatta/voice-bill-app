import test from 'node:test';
import assert from 'node:assert/strict';
import { countUnits, looseUnits, countPlan, DAY_MS } from '../src/count.js';

const today = new Date(2026, 0, 10).getTime(), now = today + 8 * 36e5;
const P = n => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'สินค้า' + i, rank: n - i, group: i % 2 ? 'ข' : 'ก' }));
const plan = o => countPlan({ products: P(150), stock: {}, left: () => 5, today, now, ...o });
const at = (t, x) => ({ base: 1, baseAt: t, low: '', ...x });

test('units come from the pack sizes of the product', () => {
  const p = { unit: 'ลัง', sunit: 'ห่อ', units: [{ u: 'ลัง', n: 20 }, { u: 'แพ็ค', n: 5 }, { u: 'ห่อ', n: 1 }] };
  const c = countUnits(p);
  assert.deepEqual(c, { unit: 'ลัง', conv: [{ u: 'แพ็ค', n: 4 }, { u: 'ห่อ', n: 20 }] });
  assert.deepEqual(looseUnits(c).map(x => x.u), ['ห่อ', 'แพ็ค']);
  assert.deepEqual(looseUnits({ conv: [{ u: 'ห่อ', n: 80 }, { u: 'แพ็ค', n: 8 }] }).map(x => x.u), ['แพ็ค', 'ห่อ']);
  assert.deepEqual(countUnits({}), { unit: 'ลัง', conv: [] });
});
test('units set by the shop win, and a bigger unit is not offered for loose goods', () => {
  const p = { unit: 'แพ็ค', units: [{ u: 'ลัง', n: 20 }, { u: 'แพ็ค', n: 5 }, { u: 'ห่อ', n: 1 }] };
  assert.deepEqual(countUnits(p, { unit: 'ลัง', conv: [{ u: 'แพ็ค', n: 6 }] }).conv, [{ u: 'แพ็ค', n: 6 }, { u: 'ห่อ', n: 20 }]);
  assert.deepEqual(looseUnits(countUnits(p)).map(x => x.u), ['ห่อ']);
});
test('ten best sellers, same group together', () => {
  const r = plan();
  assert.deepEqual(r.todo.map(x => x.p.id), ['p0', 'p2', 'p4', 'p6', 'p8', 'p1', 'p3', 'p5', 'p7', 'p9']);
  assert.deepEqual(r.top, { all: 100, counted: 0 });
});
test('counting one shortens the list, it does not bring in another', () => {
  const r = plan({ stock: { p2: at(now) } });
  assert.equal(r.todo.length, 9); assert.ok(!r.todo.some(x => x.p.id === 'p10')); assert.deepEqual(r.done, ['p2']);
});
test('next day goes on with the next ones; asking for more adds ten', () => {
  const stock = Object.fromEntries(P(10).map(p => [p.id, at(now - DAY_MS)]));
  assert.ok(plan({ stock }).todo.every(x => +x.p.id.slice(1) >= 10 && +x.p.id.slice(1) < 20));
  const all = Object.fromEntries(P(10).map(p => [p.id, at(now)]));
  assert.equal(plan({ stock: all }).todo.length, 0);
  assert.equal(plan({ stock: all, rounds: 1 }).todo.length, 10);
});
test('below zero is counted again, at most three a day', () => {
  const stock = Object.fromEntries(P(8).map(p => [p.id, at(now - DAY_MS)]));
  const r = plan({ stock, left: () => -2 });
  assert.equal(r.todo.filter(x => x.why === 'neg').length, 3); assert.equal(r.todo.length, 10);
  stock.p0 = at(now, { re: true });
  const r2 = plan({ stock, left: () => -2 });
  assert.equal(r2.todo.filter(x => x.why === 'neg').length, 2); assert.equal(r2.todo.length, 9);
});
test('nearly out is counted again only after a week', () => {
  const s = d => plan({ stock: { p0: at(now - d * DAY_MS, { low: 5 }) } }).todo.filter(x => x.why === 'low').length;
  assert.equal(s(2), 0); assert.equal(s(8), 1);
});
test('skipped ones come back after a week; products no longer sold never come', () => {
  assert.ok(!plan({ skip: { p0: now - DAY_MS } }).todo.some(x => x.p.id === 'p0'));
  assert.ok(plan({ skip: { p0: now - 8 * DAY_MS } }).todo.some(x => x.p.id === 'p0'));
  assert.ok(!plan({ products: P(30).map(p => ({ ...p, off: p.id === 'p0' })) }).todo.some(x => x.p.id === 'p0'));
});
