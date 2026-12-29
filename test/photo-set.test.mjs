// Photos of one ticket sent together, through the real bot with pretend LINE / Firestore / Gemini servers. Names are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import bot from '../line-bot/src/index.js';

const env = { FIREBASE_API_KEY: 'k', PROJECT_ID: 'p', BOT_EMAIL: 'b', BOT_PASSWORD: 'x', LINE_CHANNEL_SECRET: 's', LINE_TOKEN: 't', GEMINI_KEY: 'g', AI_MODEL: 'lite', IMAGE_MODEL: 'better' };
const db = new Map(), ver = new Map(); let clock = 0, photos = {}, beforeCommit = null;
const J = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...h } });
const val = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(val) } } : { mapValue: { fields: enc(v) } };
const enc = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
const un = v => 'integerValue' in v ? +v.integerValue : 'arrayValue' in v ? (v.arrayValue.values || []).map(un) : 'mapValue' in v ? dec(v.mapValue.fields || {}) : 'nullValue' in v ? null : Object.values(v)[0];
const dec = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, un(v)]));
const put = (p, d) => { db.set(p, d); ver.set(p, 'v' + ++clock); };
const cmp = { EQUAL: (a, b) => a === b, LESS_THAN: (a, b) => a < b, GREATER_THAN_OR_EQUAL: (a, b) => a >= b, ARRAY_CONTAINS: (a, b) => (a || []).includes(b) };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function fake(u, o = {}) {
  const url = new URL(u), m = o.method || 'GET';
  if (url.host === 'identitytoolkit.googleapis.com') return J({ idToken: 'i', expiresIn: '3600' });
  if (url.host === 'firestore.googleapis.com') {
    if (url.pathname.endsWith(':commit')) {
      const w = JSON.parse(o.body).writes, at = x => (x.delete || (x.update && x.update.name) || '').split('/documents/')[1];
      if (beforeCommit && w.some(x => x.update && x.delete === undefined && x.currentDocument)) { const f = beforeCommit; beforeCommit = null; f(); }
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
  if (url.host === 'api.line.me') return J({ displayName: 'พ่อ' });
  if (url.host === 'api-data.line.me') return new Response(url.pathname.match(/message\/(\d+)/)[1], { headers: { 'content-type': 'image/jpeg' } });
  if (url.pathname.includes('/upload/')) { const id = o.body ? new TextDecoder().decode(o.body).replace(/\D/g, '') : ''; return J({ file: { uri: 'f' + id, name: 'files/1', mimeType: 'image/jpeg', state: 'ACTIVE' } }, 200, { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/x' }); }
  const b = JSON.parse(o.body), uri = b.contents[0].parts.find(p => p.fileData).fileData.fileUri, ph = photos[uri.slice(1)];
  await wait(ph.slow || 1);
  return J({ candidates: [{ content: { parts: [{ text: b.generationConfig.responseSchema ? JSON.stringify({ mode: 'new', customer: ph.cust || '', items: ph.items }) : ph.copy }] } }] });
}
globalThis.fetch = fake;
async function send(events) {
  const w = [], body = JSON.stringify({ events: events.map(e => ({ type: 'message', replyToken: 'r', timestamp: e.t || Date.now(), source: { groupId: 'GROUP0000000001', userId: e.from || 'U000000000dad' }, message: { id: e.id, type: 'image', ...(e.set ? { imageSet: { id: e.set, index: e.x, total: 3 } } : {}) } })) });
  await bot.fetch(new Request('https://bot.test/webhook', { method: 'POST', body, headers: { 'x-line-signature': createHmac('sha256', 's').update(body).digest('base64') } }), env, { waitUntil: p => w.push(p) });
  await Promise.all(w);
}
const drafts = () => [...db].filter(([k]) => k.startsWith('inbox/')).map(([k, d]) => ({ id: k.slice(6), ...d }));
const item = (id, said, qty, each) => ({ id, said, see: said, sure: true, qty, unit: 'ลัง', each, total: 0, calc: '' });
const page1 = { copy: 'ชนิด: ตั๋ว\nลูกค้า: ป้าทดสอบ\nรสดี | 2 | ลัง | @500 | =1000', cust: 'ป้าทดสอบ', items: [item('p1', 'รสดี', 2, 500)] };
const page2 = { copy: 'ชนิด: ตั๋ว\nลูกค้า: \nน้ำมะขาม | 10 | ลัง | @350 | =3500', items: [item('p2', 'น้ำมะขาม', 10, 350)] };
const total = { copy: 'ชนิด: หน้ายอดรวม\nรวม: 2 ใบ\nยอด: 4500', items: [] };
test.beforeEach(() => {
  db.clear(); ver.clear(); beforeCommit = null;
  put('config/line', { groups: { GROUP0000000001: { name: 'g' } }, users: {}, richMenu: 'v2', richMenuId: 'm' });
  put('config/catalog', { list: 'p1|รสดีหมู|ลัง|รสดี||1\np2|น้ำมะขาม|ลัง|||2', customers: ['ป้าทดสอบ', 'เจ้ลองดู'], official: ['ป้าทดสอบ', 'เจ้ลองดู'], alias: {} });
});
const check = () => {
  const l = drafts(); assert.equal(l.length, 1);
  const b = l[0]; assert.equal(b.customer, 'ป้าทดสอบ'); assert.deepEqual(b.items.map(i => i.name), ['รสดีหมู', 'น้ำมะขาม']);
  assert.equal(b.sumT, 4500); assert.equal(b.items.reduce((a, i) => a + i.price, 0), 4500); assert.equal(b.pgs.length, 3); assert.equal(b.readN, 2); assert.ok(!b.unsure);
  for (const id of ['101', '102', '103']) { assert.equal(db.get('lineSrc/' + id).draft, b.id); const n = db.get('lineDay/' + id); assert.equal(n.st, 'bill'); assert.ok([b.tk, ...b.tks].includes(n.draft)); }
  assert.equal(db.get('lineLast/' + b.uid).id, b.id);
};
const set = [{ id: '101', set: 'S', x: 1 }, { id: '102', set: 'S', x: 2 }, { id: '103', set: 'S', x: 3 }];

test('three photos in one webhook = one bill', async () => { photos = { 101: page1, 102: page2, 103: total }; await send(set); check(); });
test('each photo in its own webhook, the first page read last', async () => {
  photos = { 101: { ...page1, slow: 60 }, 102: { ...page2, slow: 20 }, 103: total };
  await Promise.all([send([set[2]]), send([set[1]]), send([set[0]])]); check();
});
test('no image set (forwarded): photos of the same second', async () => {
  photos = { 101: page1, 102: page2, 103: total }; const t = Date.now();
  await send([{ id: '101', t }, { id: '102', t: t + 300 }, { id: '103', t: t + 600 }]); check();
});
test('sent separately, or by two people at once: separate bills', async () => {
  photos = { 101: page1, 102: page2 }; const t = Date.now();
  await send([{ id: '101', t: t - 20e3 }]); await send([{ id: '102', t }]); assert.equal(drafts().length, 2);
  db.forEach((v, k) => /^(inbox|lineDay)/.test(k) && db.delete(k));
  await send([{ id: '101', t }, { id: '102', t, from: 'U00000000mum' }]); assert.equal(drafts().length, 2);
});
test('one go, two customers: two bills', async () => {
  photos = { 101: page1, 102: { ...page2, cust: 'เจ้ลองดู', copy: page2.copy.replace('ลูกค้า: ', 'ลูกค้า: เจ้ลองดู') } };
  await send(set.slice(0, 2)); assert.deepEqual(drafts().map(d => d.customer).sort(), ['ป้าทดสอบ', 'เจ้ลองดู'].sort());
});
test('a total page alone is kept to look at, never as a bill', async () => {
  photos = { 103: total }; await send([set[2]]);
  const [d] = drafts(); assert.equal(d.items.length, 0); assert.match(d.unsure, /ยอดรวม 4,500/);
});
test('someone opens and saves the first page in the app at that very moment: nothing is overwritten or lost', async () => {
  photos = { 101: page1, 102: page2 };
  beforeCommit = () => { const d = drafts().find(x => x.customer); const { id, ...x } = d; put('inbox/' + id, { ...x, editedAt: Date.now() }); };
  await send(set.slice(0, 2)); const l = drafts(); assert.equal(l.length, 2); assert.equal(l.flatMap(d => d.items).length, 2);
});
test('a short customer name lands on the regular customer, and the draft keeps what was written', async () => {
  put('config/catalog', { ...db.get('config/catalog'), official: ['ป้าทดสอบขนมจีน', 'ป้าทดสอบ ระยอง'], officialN: [300, 1] });
  photos = { 101: page1 }; await send([set[0]]); const [d] = drafts(); assert.equal(d.customer, 'ป้าทดสอบขนมจีน'); assert.equal(d.custAs, 'ป้าทดสอบ');
});
test('a customer name joined by a person: used without asking', async () => {
  put('config/catalog', { ...db.get('config/catalog'), official: ['ป้าทดสอบขนมจีน', 'ป้าทดสอบ ระยอง'], officialN: [300, 1], alias: { 'ปาทดสอบ': 'ป้าทดสอบ ระยอง' } });
  photos = { 101: page1 }; await send([set[0]]); const [d] = drafts(); assert.equal(d.customer, 'ป้าทดสอบ ระยอง'); assert.ok(!d.custAs);
});
