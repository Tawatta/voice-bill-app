// Factory bills for plastic bags: many sizes on one line (layout of a real bill, 2026-12-24; prices made up).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sizeKey, splitName, typeKey, bagTypes, findType, readRow, bagIssues, bagItems, bagTotal, readingIssues, bagHint } from '../line-bot/src/bag.js';

let id = 0;
const P = (name, rank = 1, o = {}) => ({ id: 'p' + (++id), name, rank, ...o });
const shop = [
  ...['6*11', '6*14', '7*15', '8*16', '9*18', '12*20', '12*26'].flatMap(s => [P(s + 'หนา', 9), P(s + 'บาง1/2', 8), P(s + ' LL', 5), P(s + 'ไฮโซ', 4), P(s + 'มะม่วงแดง', 3)]),
  P('12*28บาง1/2', 11), P('12*28 บาง1/2', 7), P('7*15ดาวหนา', 1), P('6*14ดาวหนา', 1), P('12*18HDมะม่วง', 5), P('14*22HDมะม่วง', 5), P('16*26HDมะม่วง', 5), P('5*8HDนก', 2), P('7*11 เย็น', 2), P('ไม้10*4อ้วน', 50), P('4 1/2*7 HDนก', 2), P('6*9หนา', 5, { off: true }),
];
const types = bagTypes(shop);
const row = (type, sizes, packs, qty, unit, each, total) => ({ name: type, qty, unit, each, total, bag: { type, packs, sizes: sizes.map(([size, n]) => ({ size, n })) } });
const bill = [
  row('หนา', [['6x14', 5], ['7x15', 1], ['8x16', 3], ['9x18', 5], ['12x20', 12], ['12x26', 5]], 31, 93, 'C', 50, 46500),
  row('บาง', [['6x14', 10], ['8x16', 3], ['9x18', 8], ['12x20', 10], ['12x26', 2], ['12x28', 3]], 36, 108, 'C', 50, 54000),
  row('P หูหิ้ว', [['6x11', 3], ['6x14', 3]], 6, 18, 'C', 80, 14400),
  row('LL หูหิ้ว', [['6x11', 1], ['6x14', 1], ['7x15', 1], ['8x16', 1], ['9x18', 1]], 5, 15, 'C', 70, 10500),
  row('PE', [['7x11', 2]], 2, 6, 'C', 72, 4320),
  row('HD', [['12x18', 1], ['14x22', 5], ['16x26', 2]], 8, 24, 'C', 60, 14400),
  row('มะม่วงแดง', [['6x11', 2]], 2, 50, 'มัด', 60, 3000), row('มะม่วงแดง', [['6x14', 1]], 1, 20, 'มัด', 80, 1600),
  row('มะม่วงแดง', [['7x15', 1]], 1, 15, 'มัด', 100, 1500), row('มะม่วงแดง', [['8x16', 5]], 5, 70, 'มัด', 120, 8400),
  row('มะม่วงแดง', [['9x18', 1]], 1, 10, 'มัด', 200, 2000), row('มะม่วงแดง', [['12x20', 1]], 1, 6, 'มัด', 300, 1800), row('มะม่วงแดง', [['12x26', 1]], 1, 6, 'มัด', 300, 1800),
];

test('sizes and kinds from product names', () => {
  assert.equal(sizeKey('6 × 14'), '6*14'); assert.equal(sizeKey('4 1/2*7'), '4.5*7'); assert.equal(sizeKey('4ครึ่ง x 7'), '4.5*7'); assert.equal(sizeKey('abc'), '');
  assert.deepEqual(splitName('6*14บาง1/2'), { size: '6*14', type: 'บาง1/2' }); assert.equal(splitName('ไม้10*4อ้วน'), null); assert.deepEqual(splitName('4 1/2*7 HDนก'), { size: '4.5*7', type: 'HDนก' });
  assert.equal(typeKey('ถุงบาง1/2'), 'บาง'); assert.equal(typeKey('LL หูหิ้ว'), 'll');
  const thin = types.find(t => t.key === 'บาง');
  assert.equal(thin.sizes.filter(s => s.size === '12*28').length, 1); assert.equal(thin.sizes.find(s => s.size === '12*28').p.rank, 11);
  assert.ok(!types.find(t => t.key === 'หนา').sizes.some(s => s.size === '6*9'), 'switched-off products are left out');
  assert.match(bagHint(types), /หนา: 6x11 6x14/);
});
test('words on the factory bill', () => {
  const f = (w, l) => { const r = findType(types, w, l); return r && [r.t.key, r.guess]; };
  assert.deepEqual(f('หนา'), ['หนา', false]); assert.deepEqual(f('บาง'), ['บาง', false]); assert.deepEqual(f('ดาวหนา'), ['ดาวหนา', false]);
  assert.deepEqual(f('HDคม'), ['hdมะม่วง', false]); assert.deepEqual(f('HD นก'), ['hdนก', false]); assert.deepEqual(f('แดง'), ['มะม่วงแดง', false]);
  assert.deepEqual(f('P หูหิ้ว'), ['ไฮโซ', true]); assert.deepEqual(f('PE'), ['เย็น', true]); assert.equal(f('อะไรไม่รู้'), null);
  assert.deepEqual(f('P หูหิ้ว', { p: 'หนา' }), ['หนา', false]);
});
test('the whole bill: every line fits and adds up to the total', () => {
  assert.deepEqual(readingIssues(bill, 164220), []);
  const read = bill.map(r => readRow(r, types)), items = read.flatMap(r => r.bag ? bagItems(r.bag, types) : [{ ...r.item, name: r.item.pname }]);
  read.forEach(r => r.bag && assert.deepEqual(bagIssues(r.bag, types), []));
  assert.equal(read.filter(r => r.bag).length, 6);
  assert.ok(items.every(i => i.pid)); assert.equal(items.reduce((a, i) => a + i.total, 0), 164220);
  assert.deepEqual(items[0], { pid: shop.find(p => p.name === '6*14หนา').id, name: '6*14หนา', qty: 5, unit: 'ลูก', each: 1500, total: 7500 });
  assert.deepEqual(items.filter(i => i.unit === 'มัด').map(i => [i.name, i.qty, i.each]).slice(0, 2), [['6*11มะม่วงแดง', 50, 60], ['6*14มะม่วงแดง', 20, 80]]);
});
test('misread numbers are caught', () => {
  const bad = structuredClone(bill); bad[0].bag.sizes[4].n = 11;
  assert.match(readingIssues(bad, 164220).join('\n'), /บรรทัดที่ 1 .*บวกได้ 30 ลูก แต่บิลเขียน 31 ลูก/);
  const price = structuredClone(bill[1]); price.each = 53;
  assert.ok(bagIssues(readRow(price, types).bag, types).length);
  const each = structuredClone(bill); each[9].each = 190; assert.match(readingIssues(each, 164220).join(), /บรรทัดที่ 10/);
  assert.match(readingIssues(bill.slice(1), 164220).join(), /ยอดท้ายบิล/);
  assert.match(bagIssues(readRow(row('หนา', [['9x99', 2]], 2, 6, 'C', 50, 3000), types).bag, types).join(), /ไม่มี 9\*99/);
});
test('a number that was not read is filled in only when one answer is possible', () => {
  const g = (s, p) => readRow(row('หนา', s, p, p * 3, 'C', 50, p * 30 * 50), types).bag;
  assert.deepEqual(g([['6x14', 5], ['7x15', '']], 7).sizes.map(s => s.n), [5, 2]);
  assert.deepEqual(g([['6x14', ''], ['7x15', '']], 2).sizes.map(s => s.n), [1, 1]);
  assert.deepEqual(g([['6x14', ''], ['7x15', '']], 5).sizes.map(s => s.n), ['', '']);
});
test('ordinary supplier bills are left as they are', () => {
  const r = { name: 'น้ำตาล', qty: 10, unit: 'กระสอบ', each: 1000, total: 10000 };
  assert.deepEqual(readRow(r, types), { item: r }); assert.deepEqual(readingIssues([r], 10000), []);
  assert.equal(bagTotal({ sizes: [], kg: 30, each: 5 }), 0);
});
