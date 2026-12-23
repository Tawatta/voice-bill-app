// Reading typed orders. Every rule here came from a real order of the shop: when one is read wrong, add it here first, then fix it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLine, streamParse, prep, norm, score, findCust, custKey, hkey, unitOf } from '../src/text.js';

const line = (t, want) => test(t, () => { const r = parseLine(prep(t)); assert.ok(r, 'not read as an item'); for (const k in want) assert.equal(r[k], want[k], k); });
line('มาม่า 5 ลัง @160', { raw: 'มาม่า', qty: 5, unit: 'ลัง', each: 160, price: 800 });
line('ไข่ 10 แผง แผงละ 110', { raw: 'ไข่', qty: 10, unit: 'แผง', each: 110, price: 1100 });
line('โค้ก 1 ลัง 380', { qty: 1, unit: 'ลัง', each: 380 });
line('รสดี 3 ลัง 1,140', { qty: 3, each: 1140, price: 3420 });
line('ทิพรส 2 ลัง ราคา 450', { qty: 2, price: 450 });
line('ทิพรส 2 ลัง 450 บาท', { qty: 2, price: 450 });
line('น้ำตาล 1 ลูก 50*24', { qty: 1, unit: 'ลูก', each: 1200, price: 1200 });
line('พริกน้ำส้มบด 2กะสอบ185*8', { qty: 2, unit: 'กระสอบ', each: 1480, price: 2960 });
line('อายิ1000g 1 2280', { raw: 'อายิ1000g', qty: 1, unit: '', each: 2280 });
line('อายิโล 2280', { qty: 1, each: 2280 });
line('รสดี 3', { raw: 'รสดี', qty: 3, price: '' });
line('ผงชูรส สองลัง', { raw: 'ผงชูรส', qty: 2, unit: 'ลัง' });

test('two items on one line are not read as one', () => assert.equal(parseLine(prep('รสดี 2 ลัง อายิ 1 ลัง')), null));
test('a spoken run of items is split', () => {
  const r = streamParse('รสดีหมู 2 ลัง 865 อายิ500 3 ลัง น้ำปลา 1 แพ็ค');
  assert.deepEqual(r.map(x => [x.raw, x.qty, x.unit, x.price]), [['รสดีหมู', 2, 'ลัง', 1730], ['อายิ500', 3, 'ลัง', ''], ['น้ำปลา', 1, 'แพ็ค', '']]);
});
test('unit spellings', () => { assert.equal(unitOf('แพค'), 'แพ็ค'); assert.equal(unitOf('กิโล'), 'กก.'); assert.equal(unitOf('กะสอบ'), 'กระสอบ'); });

test('กก means kilo only after a number', () => { assert.equal(norm('แม็กกี้'), 'แม็กกี้'); assert.equal(norm('น้ำตาล 1 กก.'), 'น้ำตาล1kg'); });
test('name matching: exact, nickname, wrong tone mark, part of the name', () => {
  const p = { name: 'ซอสแม็กกี้ 700ml', aliases: ['แม็กกี้ใหญ่'] };
  assert.equal(score('ซอสแม็กกี้ 700 มล.', p), 1); assert.equal(score('แม็กกี้ใหญ่', p), 1);
  assert.ok(score('แม๊กกี้ใหญ่', p) > .9); assert.ok(score('แม็กกี้', p) > .72); assert.ok(score('น้ำมันพืช', p) < .3); assert.equal(score('', p), 0);
});

const names = ['เจ้มะลิลูกชิ้น', 'ร้าน777', 'พี่กระถิน', 'เจ้ชบาเก่า', 'เจ้ชบาใหม่'];
test('customer names', () => {
  assert.equal(findCust('เจ๊มะลิ', names).name, 'เจ้มะลิลูกชิ้น'); assert.equal(findCust('777', names).name, 'ร้าน777');
  const two = findCust('เจ๊ชบา', names); assert.equal(two.name, ''); assert.deepEqual(two.list, ['เจ้ชบาเก่า', 'เจ้ชบาใหม่']);
  assert.equal(findCust('5005', names).name, ''); assert.equal(findCust('กระถิน', names, { [custKey('กระถิน')]: 'พี่กระถิน' }).name, 'พี่กระถิน');
});

/* Customer prices are stored under a key made from the name, by the app and by the LINE bot. If either one changes, old prices are lost. */
test('price keys never change and match the LINE bot', () => {
  const src = readFileSync(new URL('../line-bot/src/index.js', import.meta.url), 'utf8');
  const get = n => src.split('\n').find(l => l.startsWith('function ' + n + '('));
  const bot = new Function(get('appNorm') + '\n' + get('ckey') + '\nreturn ckey')();
  for (const n of [...names, 'น้ำปลา 1 กก.', 'แม็กกี้', '1234 ซอยส้ม']) assert.equal('c' + hkey(n), bot(n), n);
  assert.equal(hkey('ร้าน777'), '1wv8ljn');
});
