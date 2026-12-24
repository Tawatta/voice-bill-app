import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBill, checkBills } from '../src/recheck.js';
const L = (name, qty, each, price, unit = 'แพ็ค') => ({ pid: name, name, qty, unit, each, price });
const B = (id, items, f = {}) => ({ id, doc: id, items, total: items.reduce((a, i) => a + (+i.price || 0), 0), ...f });

test('finds the glove line that got the sum of two lines, and the unit price that was misread', () => {
  const r = checkBill(B('1', [L('L', 3, 155, 465), L('M', 2, 150, 775), L('พริกไทย', 2, 170, 350)]));
  assert.deepEqual(r.off.map(x => [x.i.name, x.calc, x.diff, x.each]), [['M', 300, 475, 0], ['พริกไทย', 340, 10, 175]]);
  assert.equal(r.diff, 485); assert.equal(r.bad, true);
});
test('2 x 230 = 450 is found; correct bills, split totals and cancelled bills are not', () => {
  const r = checkBills([B('1', [L('ไม้', 2, 230, 450)]), B('2', [L('ไม้', 2, 230, 460)]), B('3', [L('ก', 3, 33.33, 100)]), B('4', [L('ไม้', 2, 230, 1)], { void: true })]);
  assert.equal(r.n, 3); assert.deepEqual(r.bad.map(x => x.b.id), ['1']); assert.equal(r.bad[0].diff, -10);
});
test('no unit price = listed apart, never counted as correct; no price at all is left out', () => {
  const r = checkBills([B('1', [L('ก', 2, '', 500), L('ข', 1, '', '')])]);
  assert.equal(r.bad.length, 0); assert.equal(r.blind.length, 1); assert.equal(r.blind[0].blind.length, 1);
});
test('a sum put on one line without a unit price shows up against the other bills', () => {
  const r = checkBills([B('1', [L('M', 2, '', 775)]), B('2', [L('M', 1, 155, 155)]), B('3', [L('M', 4, 150, 600)])]);
  assert.deepEqual(r.bad.map(x => x.b.id), ['1']); assert.equal(r.bad[0].odd[0].each, 387.5);
  const unit = checkBills([B('1', [L('M', 1, 900, 900, 'ลัง')]), B('2', [L('M', 1, 155, 155)])]);
  assert.equal(unit.bad.length, 0);
});
test('"ถูกแล้ว" hides the bill until its total changes', () => {
  const b = B('1', [L('ไม้', 2, 230, 450)]);
  assert.equal(checkBill({ ...b, chkOk: 450 }).bad, false);
  assert.equal(checkBill({ ...b, chkOk: 440 }).bad, true);
});
test('bill total that is not the sum of its lines', () => assert.equal(checkBill(B('1', [L('ก', 1, 5, 5)], { total: 9 })).sum, 4));
