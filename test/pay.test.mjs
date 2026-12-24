import test from 'node:test';
import assert from 'node:assert/strict';
import { payKind, payLabel, payPatch } from '../src/pay.js';

const owed = { unpaid: true, paidAt: null };
test('ตั๋วกลับ still counts as owed', () => {
  const b = { ...owed, ...payPatch(owed, 'slip', 5) };
  assert.equal(b.unpaid, true); assert.equal(b.paidAt, null);
  assert.equal(payLabel(b), 'ตั๋วกลับ');
});
test('cash, transfer and prepaid count as paid', () => {
  for (const [k, t] of [['cash', 'รับเงินสด'], ['transfer', 'โอน'], ['prepaid', 'จ่ายเงินแล้ว']]) {
    const b = { ...owed, payHow: 'slip', ...payPatch(owed, k, 5) };
    assert.equal(b.unpaid, false); assert.equal(b.paidAt, 5); assert.equal(payKind(b), k); assert.equal(payLabel(b), t);
  }
});
test('correcting the choice keeps the day the money came in', () => {
  assert.equal(payPatch({ unpaid: false, paidAt: 3, payHow: 'cash' }, 'transfer', 9).paidAt, 3);
});
test('back to not paid clears everything', () => {
  assert.deepEqual(payPatch({ unpaid: false, paidAt: 3, payHow: 'cash' }, '', 9), { unpaid: true, paidAt: null, payHow: null });
});
test('older bills and stale choices', () => {
  assert.equal(payLabel({}), 'จ่ายแล้ว');
  assert.equal(payLabel({ unpaid: false, paidAt: 3 }), 'จ่ายแล้ว');
  assert.equal(payLabel({ unpaid: true }), 'ยังไม่จ่าย');
  assert.equal(payLabel({ unpaid: false, paidAt: 3, payHow: 'slip' }), 'จ่ายแล้ว');
  assert.equal(payLabel({ unpaid: true, payHow: 'cash' }), 'ยังไม่จ่าย');
  assert.equal(payLabel({ unpaid: false, payHow: 'cash', void: true }), '');
});
