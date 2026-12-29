// One customer under several names. Names here are made up (the repo is public); the shapes are the ones that went wrong in the shop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findCust, mainName, soundKey, custKey } from '../line-bot/src/names.js';
import { sameNames, joinPatch, splitPatch, joinPrices } from '../src/custs.js';

const off = ['เฮียโตขายกระเทียม', 'เฮียโต ศรีราชา', 'โรงสีทองศักษ์', 'เจ้หมวยตลาดเก่า', 'เจ้หมวยท่าเรือ', 'เจ้ออน', 'เจ้อ้อน', 'รถ 1111', 'รถ 1112'], n = [400, 1, 200, 90, 80, 4, 9, 50, 50];
const find = (q, alias = {}) => findCust(q, off, alias, n);

test('a short name goes to the customer who buys nearly always, with the others offered', () => {
  const r = find('เฮียโตข'); assert.equal(r.name, 'เฮียโตขายกระเทียม');
  const s = findCust('เฮียเอก', ['เฮียเอกพริก', 'เฮียเอก ระยอง'], {}, [400, 1]); assert.equal(s.name, 'เฮียเอกพริก'); assert.ok(s.guess); assert.deepEqual(s.list, ['เฮียเอกพริก', 'เฮียเอก ระยอง']);
});
test('no guess when both buy often, or when counts are unknown', () => {
  assert.equal(find('เจ้หมวย').name, ''); assert.equal(find('เจ้หมวย').list.length, 2);
  assert.equal(findCust('เฮียเอก', ['เฮียเอกพริก', 'เฮียเอก ระยอง'], {}).name, '');
});
test('half a name, ตลาด added, silent letters spelled differently', () => {
  for (const q of ['โรงสีตลาดทองษ์', 'โรงสีตลาดทอง', 'โรงสีตลาดทองษ์ศักดิ์', 'โรงสีทองศักดิ์']) assert.equal(find(q).name, 'โรงสีทองศักษ์', q);
  assert.equal(find('โรงสีเงิน').name, '');
});
test('two customers one tone mark apart stay two', () => { assert.equal(find('เจ้อ้อน').name, 'เจ้อ้อน'); assert.equal(find('เจ้ออน').name, 'เจ้ออน'); });
test('car numbers are never guessed', () => { assert.equal(find('111').name, ''); assert.equal(find('รถ 1113').name, ''); });

test('joined names lead to one name, also through a chain, never in circles', () => {
  const a = { [custKey('ก1')]: 'ข1', [custKey('ข1')]: 'ค1' }; assert.equal(mainName('ก1', a), 'ค1'); assert.equal(mainName('อื่น', a), 'อื่น');
  assert.ok(['ก1', 'ข1'].includes(mainName('ก1', { [custKey('ก1')]: 'ข1', [custKey('ข1')]: 'ก1' })));
});
test('join, rename the main name, then split', () => {
  let a = {}; Object.assign(a, joinPatch('เฮียโต', 'เฮียโตขายกระเทียม', a)); assert.equal(mainName('เฮียโต', a), 'เฮียโตขายกระเทียม');
  Object.assign(a, joinPatch('เฮียโตขายกระเทียม', 'เฮียโต', a)); // the other way round: เฮียโต becomes the main name
  for (const x of ['เฮียโต', 'เฮียโตขายกระเทียม']) assert.equal(mainName(x, a), 'เฮียโต'); assert.equal(find('เฮียโตขายก', a).name, 'เฮียโต');
  Object.assign(a, splitPatch('เฮียโตขายกระเทียม', a)); assert.equal(mainName('เฮียโตขายกระเทียม', a), 'เฮียโตขายกระเทียม');
  assert.equal(joinPatch('เฮียโต', '', {}), null); assert.equal(joinPatch('เฮียโต', 'เฮียโต', {}), null);
});
test('names one tone mark apart can be joined and split', () => {
  const a = joinPatch('เจ้ออน', 'เจ้อ้อน', {}); assert.equal(mainName('เจ้ออน', a), 'เจ้อ้อน');
  Object.assign(a, splitPatch('เจ้ออน', a)); assert.equal(mainName('เจ้ออน', a), 'เจ้ออน'); assert.equal(mainName('เจ้อ้อน', a), 'เจ้อ้อน');
});
test('a name others were joined into is known to the bot even when the old program never had it', () =>
  assert.equal(findCust('ร้านใหม่เอี่ยมหน้า', [], joinPatch('รม.', 'ร้านใหม่เอี่ยมหน้าวัด', {}), []).name, 'ร้านใหม่เอี่ยมหน้าวัด'));
test('suggestions: look-alike names only, nothing already settled', () => {
  const o = new Map(off.map((x, i) => [x, n[i]])), used = new Map([['เฮียโต', 3], ['เฮียโตขายกระเทียม', 9], ['โรงสีตลาดทองษ์', 2], ['รถ 1113', 1], ['ป้าสมใจ', 4], ['เจ้หมวย', 1]].map(([k, v]) => [k, { n: v, amt: v * 100 }]));
  const s = sameNames(used, o, {}), by = Object.fromEntries(s.map(x => [x.from, x.to]));
  assert.deepEqual(Object.keys(by).sort(), ['เจ้หมวย', 'เฮียโต', 'โรงสีตลาดทองษ์'].sort());
  assert.equal(by['เฮียโต'][0], 'เฮียโตขายกระเทียม'); assert.equal(by['เจ้หมวย'][0], 'เจ้หมวยตลาดเก่า');
  assert.ok(!sameNames(used, o, { [custKey('เฮียโต')]: 'เฮียโต' }).some(x => x.from === 'เฮียโต'), 'said to be someone else');
});
test('price memory: the newest price of either name', () => {
  const r = joinPrices({ customer: 'ก', items: { p1: { u: 10, at: 5 }, p2: { u: 7, at: 1 } }, lastAt: 9 }, { customer: 'ข', items: { p1: { u: 9, at: 2 }, p2: { u: 8, at: 3 } }, bills: 40, top: [1], lastAt: 4 }, 'ข');
  assert.equal(r.items.p1.u, 10); assert.equal(r.items.p2.u, 8); assert.equal(r.bills, 40); assert.deepEqual(r.top, [1]); assert.equal(r.customer, 'ข'); assert.equal(r.lastAt, 9);
});
test('silent letters', () => assert.equal(soundKey('พงษ์ศักดิ์'), soundKey('พงศักษ์')));
