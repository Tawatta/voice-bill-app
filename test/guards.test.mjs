// Mistakes nobody would notice, through the real bot with pretend LINE / Firestore / Gemini servers. Names are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import bot from '../line-bot/src/index.js';

const env = { FIREBASE_API_KEY: 'k', PROJECT_ID: 'p', BOT_EMAIL: 'b', BOT_PASSWORD: 'x', LINE_CHANNEL_SECRET: 's', LINE_TOKEN: 't', GEMINI_KEY: 'g', AI_MODEL: 'lite', IMAGE_MODEL: 'better' };
const db = new Map(), ver = new Map(); let clock = 0, down = false, ai = [], said = [], n = 0;
const J = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...h } });
const val = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(val) } } : { mapValue: { fields: enc(v) } };
const enc = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
const un = v => 'integerValue' in v ? +v.integerValue : 'arrayValue' in v ? (v.arrayValue.values || []).map(un) : 'mapValue' in v ? dec(v.mapValue.fields || {}) : 'nullValue' in v ? null : Object.values(v)[0];
const dec = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, un(v)]));
const put = (p, d) => { db.set(p, d); ver.set(p, 'v' + ++clock); };
const cmp = { EQUAL: (a, b) => a === b, LESS_THAN: (a, b) => a < b, GREATER_THAN_OR_EQUAL: (a, b) => a >= b, ARRAY_CONTAINS: (a, b) => (a || []).includes(b) };
async function fake(u, o = {}) {
  const url = new URL(u), m = o.method || 'GET';
  if (url.host === 'identitytoolkit.googleapis.com') return J({ idToken: 'i', expiresIn: '3600' });
  if (url.host === 'firestore.googleapis.com') {
    if (down) return J({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded.' } }, 429);
    if (url.pathname.endsWith(':commit')) {
      const w = JSON.parse(o.body).writes, at = x => (x.delete || (x.update && x.update.name) || '').split('/documents/')[1];
      if (w.some(x => x.currentDocument && x.currentDocument.updateTime && ver.get(at(x)) !== x.currentDocument.updateTime)) return J({ error: { status: 'FAILED_PRECONDITION' } }, 400);
      for (const x of w) if (x.delete) { db.delete(at(x)); ver.delete(at(x)); } else if (x.update) put(at(x), dec(x.update.fields));
      return J({});
    }
    if (url.pathname.endsWith(':runQuery')) { const q = JSON.parse(o.body).structuredQuery, f = q.where.fieldFilter, c = q.from[0].collectionId + '/';
      return J([...db].filter(([k, d]) => k.startsWith(c) && cmp[f.op](d[f.field.fieldPath], un(f.value))).map(([k, d]) => ({ document: { name: 'x/documents/' + k, fields: enc(d), updateTime: ver.get(k) } }))); }
    const p = decodeURIComponent(url.pathname.split('/documents/')[1]);
    if (m === 'DELETE') { db.delete(p); return J({}); }
    if (m === 'PATCH') { const d = dec(JSON.parse(o.body).fields), mask = url.searchParams.getAll('updateMask.fieldPaths'); put(p, mask.length ? { ...db.get(p), ...Object.fromEntries(mask.map(k => [k, d[k]])) } : d); return J({}); }
    if (!p.includes('/')) return J({ documents: [...db].filter(([k]) => k.startsWith(p + '/')).map(([k, d]) => ({ name: 'x/documents/' + k, fields: enc(d) })) });
    return db.has(p) ? J({ fields: enc(db.get(p)) }) : J({}, 404);
  }
  if (url.host === 'api.line.me') { if (url.pathname.endsWith('/reply')) said.push(JSON.parse(o.body).messages[0]); return J({ displayName: 'พ่อ' }); }
  if (url.host === 'api-data.line.me') return new Response('1', { headers: { 'content-type': 'image/jpeg' } });
  if (url.pathname.includes('/upload/')) return J({ file: { uri: 'f1', name: 'files/1', mimeType: 'image/jpeg', state: 'ACTIVE' } }, 200, { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/x' });
  const a = ai.shift();
  return J({ candidates: [{ content: { parts: [{ text: typeof a === 'string' ? a : JSON.stringify(a) }] } }] });
}
globalThis.fetch = fake;
async function send(...events) {
  const w = [], body = JSON.stringify({ events: events.map(m => ({ type: 'message', replyToken: 'r', timestamp: Date.now(), source: { groupId: 'GROUP0000000001', userId: 'U000000000dad' }, message: { id: String(++n), quoteToken: 'q' + n, ...(typeof m === 'string' ? { type: 'text', text: m } : m) } })) });
  await bot.fetch(new Request('https://bot.test/webhook', { method: 'POST', body, headers: { 'x-line-signature': createHmac('sha256', 's').update(body).digest('base64') } }), env, { waitUntil: p => w.push(p) });
  await Promise.all(w);
}
const all = c => [...db].filter(([k]) => k.startsWith(c + '/')).map(([k, d]) => ({ id: k.slice(c.length + 1), ...d }));
const order = (customer, ...items) => ({ mode: 'new', customer, items: items.map(([id, said, qty]) => ({ id, said, see: said, sure: true, qty, unit: 'ลัง', each: 0, total: 0, calc: '' })) });
const lines = () => all('inbox').map(b => b.items.map(i => [i.each, !!i.pq]));
test.beforeEach(() => {
  db.clear(); ver.clear(); down = false; ai = []; said = [];
  put('config/line', { groups: { GROUP0000000001: { name: 'g' } }, users: {}, richMenu: 'v2', richMenuId: 'm' });
  put('config/catalog', { list: 'p1|รสดีหมู|ลัง|รสดี||1\np2|น้ำมะขาม|ลัง|||2', customers: ['ป้าทดสอบ', 'เจ้ลองดู'], official: ['ป้าทดสอบ', 'เจ้ลองดู'], alias: {} });
});

test('database refuses: the group is told about an order, on the order itself, but not about chat', async () => {
  down = true;
  await send('ป้าทดสอบ\nรสดี 2 ลัง'); assert.equal(said.length, 1); assert.match(said[0].text, /ยังไม่เข้าแอป/); assert.equal(said[0].quoteToken, 'q' + n);
  await send('วันนี้ฝนตกไหม'); assert.equal(said.length, 1);
});
test('an order that got in: the bot stays silent', async () => {
  ai = [order('ป้าทดสอบ', ['p1', 'รสดี', 2])]; await send('ป้าทดสอบ\nรสดี 2 ลัง');
  assert.equal(said.length, 0); assert.equal(all('inbox').length, 1);
});
test('a lone price: sure with one waiting ticket, marked when it could be another line or ticket', async () => {
  ai = [order('ป้าทดสอบ', ['p1', 'รสดี', 2])]; await send('ป้าทดสอบ\nรสดี 2 ลัง'); await send('520');
  assert.deepEqual(lines(), [[[520, false]]]);
  await send('610'); assert.deepEqual(lines(), [[[520, false]]]); // never over a price that was given
  for (const k of [...db.keys()]) if (/^(inbox|line(Last|Src|Day))/.test(k)) db.delete(k);
  put('config/lastPrices', { '1|ลัง': { u: 500, at: Date.now() - 864e5 } });
  ai = [order('ป้าทดสอบ', ['p1', 'รสดี', 2], ['p2', 'น้ำมะขาม', 1])]; await send('ป้าทดสอบ\nรสดี 2 ลัง\nน้ำมะขาม 1 ลัง'); await send('520');
  assert.deepEqual(lines(), [[[500, false], [520, true]]]);
});
test('delivered photo: the number alone never marks a bill', async () => {
  const t = Date.now() - 36e5, photo = async (doc, cust, total) => {
    for (const k of [...db.keys()]) if (/^(bills|dlvMiss)/.test(k)) db.delete(k);
    put('bills/a', { doc: '501', customer: 'ป้าทดสอบ', created: t, total: 2500, items: [] }); put('bills/b', { doc: '507', customer: 'เจ้ลองดู', created: t, total: 990, items: [] }); put('bills/c', { doc: '501-B', customer: 'เจ้ลองดู', created: t, total: 70, items: [] });
    ai = [`ชนิด: บิลพิมพ์\nเลขที่บิล: ${doc}\nลูกค้า: ${cust}\nคนส่ง: เอ\nยอด: ${total}`]; await send({ type: 'image' });
    return [all('bills').filter(b => b.deliveredAt).map(b => b.doc).join(), all('dlvMiss').length];
  };
  assert.deepEqual(await photo('507', 'เจ้ลองดู', '990'), ['507', 0]);
  assert.deepEqual(await photo('507', 'ป้าทดสอบ', '2,500'), ['501', 0]); // misread number
  assert.deepEqual(await photo('507', 'คนอื่น', '55'), ['', 1]);
  assert.deepEqual(await photo('507', 'เจ้ลองดู', '1200'), ['507', 0]); // changed after printing
  assert.deepEqual(await photo('501-B', 'เจ้ลองดู', '70'), ['501-B', 0]);
});
