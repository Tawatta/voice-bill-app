// One ticket on several photos. The slips are a real ticket (2026-12-24: two pages and a "รวม 2 ใบ" page that became three bills); names are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { joinPages, keepPages, planPages, sumPage } from '../line-bot/src/slip-pages.js';

test('a page with only the grand total', () => {
  assert.deepEqual(sumPage('รวม: 2 ใบ\nยอด: 24910'), { total: 24910, pages: 2 });
  assert.deepEqual(sumPage('ลูกค้า: \nรวม 2 ใบ | | |\nบน\nยอด 24,910'), { total: 24910, pages: 2 });
  assert.deepEqual(sumPage('ยอดรวม 1500 บาท'), { total: 1500, pages: 0 });
  for (const t of ['', 'ลูกค้า: เจ้ทดสอบ\nรสดี | 2 | ลัง', 'รสดี 550\nรวม 550', 'น้ำมะขาม | 10 | ลัง | @350 | =3500\nรวม 13470', 'รวม 2 ใบ']) assert.equal(sumPage(t), null, t);
});

const T = 1e12;
const d = (id, t, nm, prices, o = {}) => ({ id, tk: id, status: 'draft', customer: nm, readN: prices.length, items: prices.map((p, i) => ({ raw: id + i, price: p })), srcMsgs: ['m' + id], pgs: [{ i: id, k: 'k', n: prices.length, nm, t: T + t, s: o.s || '', x: o.x || 0, u: 'u' }], ...o.f });
const S = (id, t, total, o = {}) => { const x = d(id, t, '', [], o); x.pgs[0].sum = 1; x.sumT = total; x.unsure = 'หน้ายอดรวม'; return x; };
const ids = l => l.map(b => b.map(x => x.id));
const A = [1320, 1020, 2500, 2950, 950, 900, 900, 900], B = [900, 3500, 1780, 2240, 550, 720, 3780];

test('two pages and a total page sent in one go = one bill, whatever order they arrive in', () => {
  const l = [S('c', 0, 24910, { s: 'g', x: 3 }), d('b', 0, '', B, { s: 'g', x: 2 }), d('a', 0, 'เจ้ทดสอบ', A, { s: 'g', x: 1 })];
  assert.deepEqual(ids(planPages(l)), [['a', 'b', 'c']]);
  const b = joinPages(planPages(l)[0]);
  assert.equal(b.id, 'a'); assert.equal(b.customer, 'เจ้ทดสอบ'); assert.equal(b.items.length, 15); assert.equal(b.readN, 15); assert.equal(b.unsure, undefined);
  assert.equal(b.items.reduce((s, i) => s + i.price, 0), b.sumT);
  assert.deepEqual(b.tks, ['b', 'c']); assert.deepEqual(b.srcMsgs, ['ma', 'mb', 'mc']); assert.deepEqual([b.items[0].pg, b.items[14].pg], ['a', 'b']);
});
test('forwarded photos may come without an image set: the same second counts as one go', () => {
  assert.deepEqual(ids(planPages([d('a', 0, 'เจ้ทดสอบ', A), d('b', 400, '', B), S('c', 900, 24910)])), [['a', 'b', 'c']]);
});
test('sent separately = separate bills', () => {
  assert.deepEqual(planPages([d('a', 0, 'เจ้ทดสอบ', A), d('b', 20e3, '', B)]), []);
  assert.deepEqual(planPages([d('a', 0, 'เจ้ทดสอบ', A, { s: 'g', x: 1 }), d('b', 500, '', B, { s: 'h', x: 1 })]), []);
});
test('one go, different customers: kept apart, a page without a name follows the page before it', () => {
  assert.deepEqual(planPages([d('a', 0, 'เจ้ทดสอบ', A, { s: 'g', x: 1 }), d('b', 0, 'ป้าลองดู', B, { s: 'g', x: 2 })]), []);
  assert.deepEqual(ids(planPages([d('a', 0, 'เจ้ทดสอบ', A, { s: 'g', x: 1 }), d('b', 0, '', B, { s: 'g', x: 2 }), d('c', 0, 'ป้าลองดู', [5], { s: 'g', x: 3 })])), [['a', 'b']]);
});
test('a total page sent on its own joins only slips that add up to exactly that', () => {
  const l = t => [d('z', 0, 'ป้าลองดู', [50]), d('a', 20e3, 'เจ้ทดสอบ', A), d('b', 40e3, '', B), S('c', 60e3, t)];
  assert.deepEqual(ids(planPages(l(24910))), [['a', 'b', 'c']]);
  assert.deepEqual(planPages(l(24900)), []);
  assert.deepEqual(planPages([d('a', 0, 'เจ้ทดสอบ', A), d('b', 20e3, 'ป้าลองดู', B), S('c', 40e3, 24910)]), []);
});
test('a draft someone already edited in the app is left alone', () => {
  assert.deepEqual(planPages([d('a', 0, 'เจ้ทดสอบ', A, { s: 'g', x: 1, f: { editedAt: 1 } }), d('b', 0, '', B, { s: 'g', x: 2 })]), []);
});
test('a late page joins a bill that already has two', () => {
  const b = joinPages([d('a', 0, 'เจ้ทดสอบ', A, { s: 'g', x: 1 }), S('c', 0, 24910, { s: 'g', x: 3 })]);
  const l = planPages([b, d('b', 0, '', B, { s: 'g', x: 2 })]); assert.deepEqual(ids(l), [['a', 'b']]);
  const j = joinPages(l[0]); assert.deepEqual(j.pgs.map(p => p.i), ['a', 'b', 'c']); assert.equal(j.sumT, 24910); assert.equal(j.items.length, 15);
});
test('lines keep their photo through an edit', () => {
  assert.deepEqual(keepPages([{ raw: 'รสดี', pid: 'p1' }, { raw: 'ใหม่' }], [{ raw: 'รสดี', pid: 'p1', pg: 'a' }]).map(i => i.pg), ['a', undefined]);
});
