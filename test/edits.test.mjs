import test from 'node:test';
import assert from 'node:assert/strict';
import { saidOn, billDiff, paperSig, oldVersion, deviceTag } from '../src/edits.js';
import { pickPrice, priceEntry } from '../line-bot/src/price.js';
const D = 864e5, now = 1e12, m = n => n.toLocaleString('en-US');

test('a price filled in by itself keeps the day it was said, however often it is billed', () => {
  let e = priceEntry(null, { u: 500, unit: 'ลัง', name: 'น้ำปลา' }, { now: now - 40 * D });
  assert.equal(e.at, now - 40 * D);
  const shop = { u: 560, at: now - D };
  const p = pickPrice(e, shop, now);
  assert.deepEqual([p.u, p.from, p.newer, p.seen], [500, 'c', 560, false]);
  e = priceEntry(e, { u: 500, unit: 'ลัง', name: 'น้ำปลา' }, { au: p.at, now, used: now, shop });
  assert.equal(e.at, now - 40 * D);
  // asked once for this customer, not again until the shop's price goes up further
  assert.equal(pickPrice(e, shop, now).seen, true);
  assert.equal(pickPrice(e, { u: 580, at: now }, now).seen, false);
  // still buying at it: stays the customer's price; not bought for long: the shop's newer price
  assert.equal(pickPrice(e, shop, now + 40 * D).u, 500);
  assert.equal(pickPrice(e, shop, now + 60 * D).u, 560);
});
test('a price typed on the bill is new; an older bill never replaces a newer price', () => {
  const old = { u: 500, unit: 'ลัง', name: 'x', at: now - D };
  assert.equal(priceEntry(old, { u: 520 }, { now }).at, now);
  assert.equal(priceEntry(old, { u: 480 }, { au: now - 9 * D, now }), null);
});
test('a reopened bill: only the changed price is said today', () => {
  const old = { date: 5000, items: [{ pid: 'a', unit: 'ลัง', qty: 2, each: 100, price: 200, au: 700 }, { pid: 'b', unit: 'ลัง', qty: 1, each: 50, price: 50 }] };
  assert.equal(saidOn({ pid: 'a', unit: 'ลัง', qty: 9, each: 100, price: 900 }, old), 700);
  assert.equal(saidOn({ pid: 'b', unit: 'ลัง', qty: 1, each: 50, price: 50 }, old), 5000);
  assert.equal(saidOn({ pid: 'b', unit: 'ลัง', qty: 1, each: 55, price: 55 }, old), 0);
  assert.equal(saidOn({ pid: 'c', unit: 'ลัง', qty: 1, each: 5, price: 5, auto: { from: 'g', at: 44 } }, old), 44);
});
test('what changed between two versions', () => {
  const a = { customer: 'ก', total: 300, items: [{ pid: 'a', name: 'A', unit: 'ลัง', qty: 2, each: 100, price: 200 }, { pid: 'b', name: 'B', unit: 'ลัง', qty: 1, price: 100 }] };
  const b = { customer: 'ก', total: 350, items: [{ pid: 'a', name: 'A', unit: 'ลัง', qty: 3, each: 100, price: 300 }, { pid: 'c', name: 'C', unit: 'ขวด', qty: 1, price: 50 }] };
  assert.deepEqual(billDiff(oldVersion(a, 'x', 1), b, m), ['A: 2 ลัง ราคา 100 เป็น 3 ลัง ราคา 100', 'เอาออก B 1 ลัง ราคา 100', 'เพิ่ม C 1 ขวด ราคา 50', 'ยอดรวม 300 เป็น 350']);
  assert.equal(paperSig(a), paperSig({ ...a, unpaid: true, deliveredAt: 5 }));
});
test('device letters', () => { assert.deepEqual([0, 1, 25, 26, 27, 702].map(deviceTag), ['A', 'B', 'Z', 'AA', 'AB', 'AAA']); });
