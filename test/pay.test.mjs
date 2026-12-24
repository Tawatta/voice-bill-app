import test from 'node:test';
import assert from 'node:assert/strict';
import { payKind, payLabel, payPatch, oweText } from '../src/pay.js';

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

test('owed text for LINE: oldest first, paid and cancelled left out, bills without a price named but not counted', () => {
  const o = { shop: 'ร้านตัวอย่าง', money: n => n.toFixed(2), day: d => d.toISOString().slice(0, 10), total: b => b.items.reduce((a, i) => a + (+i.price || 0), 0), noPrice: b => b.items.filter(i => !(+i.price > 0)).length };
  const D = Date.UTC(2026, 11, 20), b = (doc, day, prices, x = {}) => ({ doc, date: D + day * 864e5, unpaid: true, items: prices.map(price => ({ price })), ...x });
  assert.equal(oweText('เจ๊มะลิ', [b(3, 2, [100, 50.5]), b(1, 0, [200]), b(4, 3, ['']), b(5, 3, [10, '']), b(6, 1, [999], { unpaid: false }), b(7, 1, [999], { void: true })], o),
    'ร้านตัวอย่าง\nสรุปยอดค้างจ่าย: เจ๊มะลิ\n2026-12-20 บิล #1  200.00\n2026-12-22 บิล #3  150.50\n2026-12-23 บิล #4  รอใส่ราคา\n2026-12-23 บิล #5  10.00 (ยังใส่ราคาไม่ครบ)\nรวม 4 บิล 360.50 บาท (ยังไม่รวมของที่รอราคา 2 บิล)');
});
