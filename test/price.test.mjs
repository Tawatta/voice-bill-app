// Line totals: unit price x quantity, and one sum written for several bracketed lines (real slip, 2026-12-24).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readTotals, syncLine, lineOff } from '../line-bot/src/price.js';

const L = (o = {}) => ({ raw: 'ถุงมือเบอร์ L', qty: 3, unit: 'แพ็ค', each: '', price: '', ...o });
const M = (o = {}) => ({ raw: 'ถุงมือเบอร์ M', qty: 2, unit: 'แพ็ค', each: '', price: '', ...o });
const P = () => ({ raw: 'ถุงมือพลาสติก', qty: 1, unit: 'ลัง', each: 1300, price: 1300 });
const got = l => l.map(i => [i.each, i.price]);
const want = [[155, 465], [155, 310], [1300, 1300]];

test('sum of two bracketed lines read as the total of the second one', () => assert.deepEqual(got(readTotals([L({ each: 155, price: 465 }), M({ each: 150, price: 775 }), P()])), want));
test('... with the unit price on one line only', () => assert.deepEqual(got(readTotals([L(), M({ each: 155, price: 775 }), P()])), want));
test('... with the sum on both lines', () => assert.deepEqual(got(readTotals([L({ each: 155, price: 775 }), M({ each: 155, price: 775 }), P()])), want));
test('... with 155x5 read as a formula', () => {
  assert.deepEqual(got(readTotals([L({ each: 775, price: 2325, calc: '155x5' }), M({ each: 775, price: 1550, calc: '155x5' }), P()])), want);
  assert.deepEqual(got(readTotals([L(), M({ each: 775, price: 1550, calc: '155*5' }), P()])), want);
});
test('a normal formula stays the price of one unit', () => {
  const r = readTotals([{ raw: 'พริกน้ำส้มบด', qty: 2, unit: 'กระสอบ', each: 1480, price: 2960, calc: '185*8' }, { raw: 'น้ำตาล', qty: 6, unit: 'กระสอบ', each: '', price: '' }]);
  assert.deepEqual(got(r), [[1480, 2960], ['', '']]);
});
test('total that disagrees with the unit price: multiply, and remember what the slip said', () => {
  const [i] = readTotals([{ raw: 'พริกไทยขวด', qty: 2, unit: 'แพ็ค', each: 170, price: 350 }]);
  assert.deepEqual([i.price, i.sum], [340, 350]);
});
test('a small adding slip on paper (5 x 865 = 4320) is just corrected', () => {
  const [i] = readTotals([{ raw: 'รสดีหมู', qty: 5, unit: 'ลัง', each: 865, price: 4320 }]);
  assert.deepEqual([i.price, i.sum], [4325, undefined]);
});
test('one number read as both unit price and total', () => {
  const x = () => [{ raw: 'กะทิ', qty: 2, unit: 'ลัง', each: 760, price: 760 }];
  assert.deepEqual(got(readTotals(x(), 'กะทิ 2 ลัง 760')), [[760, 1520]]);
  assert.deepEqual(got(readTotals(x(), 'กะทิ | 2 | ลัง | | =760')), [[380, 760]]);
});
test('a total alone is kept', () => assert.deepEqual(got(readTotals([{ raw: 'กะทิ', qty: 2, unit: 'ลัง', each: '', price: 1520 }])), [['', 1520]]));
test('syncLine leaves the rounding of a split total', () => {
  assert.equal(syncLine({ each: 33.33, qty: 3, price: 100 }).price, 100);
  assert.equal(syncLine({ each: 150, qty: 2, price: 775 }).price, 300);
  assert.equal(syncLine({ each: 150, qty: 2, price: '' }).price, '');
  assert.equal(lineOff({ each: 150, qty: 2, price: 775 }), true);
  assert.equal(lineOff({ each: 150, qty: 2, price: 300 }), false);
});
