// "ไลน์วันนี้": every message of the paired LINE group must leave a note saying where it went. Runs the real bot against pretend
// LINE / Firestore / Gemini servers (nothing leaves this machine). Customer names are made up: the repo is public.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import bot from '../line-bot/src/index.js';

const env = { FIREBASE_API_KEY: 'k', PROJECT_ID: 'p', BOT_EMAIL: 'b', BOT_PASSWORD: 'x', LINE_CHANNEL_SECRET: 's', LINE_TOKEN: 't', GEMINI_KEY: 'g', AI_MODEL: 'gemini-3.5-flash-lite', IMAGE_MODEL: 'gemini-3.5-flash' };
const db = new Map(); let ai = [], aiCalls = 0, sentToLine = 0, lineFiles = true, seen = [];
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const val = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(val) } } : { mapValue: { fields: enc(v) } };
const enc = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
const un = v => 'integerValue' in v ? +v.integerValue : 'arrayValue' in v ? (v.arrayValue.values || []).map(un) : 'mapValue' in v ? dec(v.mapValue.fields || {}) : 'nullValue' in v ? null : Object.values(v)[0];
const dec = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, un(v)]));
const cmp = { EQUAL: (a, b) => a === b, LESS_THAN: (a, b) => a < b, GREATER_THAN_OR_EQUAL: (a, b) => a >= b };
globalThis.fetch = async (u, o = {}) => {
  const url = new URL(u), m = o.method || 'GET';
  if (url.host === 'identitytoolkit.googleapis.com') return url.pathname.endsWith('lookup') ? J({ users: [{ localId: 'me' }] }) : J({ idToken: 'i', expiresIn: '3600' });
  if (url.host === 'firestore.googleapis.com') {
    if (url.pathname.endsWith(':commit')) { for (const w of JSON.parse(o.body).writes) if (w.delete) db.delete(w.delete.split('/documents/')[1]); return J({}); }
    if (url.pathname.endsWith(':runQuery')) { const q = JSON.parse(o.body).structuredQuery, f = q.where.fieldFilter, c = q.from[0].collectionId + '/';
      return J([...db].filter(([k, d]) => k.startsWith(c) && cmp[f.op](d[f.field.fieldPath], un(f.value))).map(([k, d]) => ({ document: { name: 'x/documents/' + k, fields: enc(d) } }))); }
    const p = decodeURIComponent(url.pathname.split('/documents/')[1]);
    if (m === 'DELETE') { db.delete(p); return J({}); }
    if (m === 'PATCH') { const d = dec(JSON.parse(o.body).fields), mask = url.searchParams.getAll('updateMask.fieldPaths');
      if (p.startsWith('lineDay/')) seen.push(d.st);
      db.set(p, mask.length ? { ...db.get(p), ...Object.fromEntries(mask.map(k => [k, d[k]])) } : d); return J({}); }
    if (!p.includes('/')) return J({ documents: [...db].filter(([k]) => k.startsWith(p + '/')).map(([k, d]) => ({ name: 'x/documents/' + k, fields: enc(d) })) });
    return db.has(p) ? J({ fields: enc(db.get(p)) }) : J({}, 404);
  }
  if (url.host === 'api.line.me') { if (m === 'POST' && /reply|push/.test(url.pathname)) sentToLine++; return J({ displayName: 'พ่อ' }); }
  if (url.host === 'api-data.line.me') return lineFiles ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': url.pathname.includes('/8') ? 'audio/x-m4a' : 'image/jpeg' } }) : J({}, 404);
  if (url.host === 'generativelanguage.googleapis.com') {
    if (url.pathname.includes('/upload/')) return new Response(JSON.stringify({ file: { uri: 'f', name: 'files/1', mimeType: 'image/jpeg', state: 'ACTIVE' } }), { headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/x', 'content-type': 'application/json' } });
    aiCalls++; const a = ai.shift(); if (a === undefined) throw new Error('unexpected AI call'); if (a instanceof Error) throw a;
    return J({ candidates: [{ content: { parts: [{ text: typeof a === 'string' ? a : JSON.stringify(a) }] } }] });
  }
  throw new Error('unexpected request ' + u);
};
let n = 0;
async function call(req) { const w = []; const res = await bot.fetch(req, env, { waitUntil: p => w.push(p) }); await Promise.all(w); return res; }
async function say(message, answers = [], extra = {}) {
  ai = answers; aiCalls = 0; sentToLine = 0; seen = [];
  const id = String(message.id || 700000 + ++n);
  const body = JSON.stringify({ events: [{ type: 'message', replyToken: 'r', timestamp: Date.now(), source: { groupId: 'GROUP0000000001', userId: 'U000000000dad' }, message: { id, type: 'text', ...message }, ...extra }] });
  await call(new Request('https://bot.test/webhook', { method: 'POST', body, headers: { 'x-line-signature': createHmac('sha256', 's').update(body).digest('base64') } }));
  return { id, ...db.get('lineDay/' + id) };
}
const make = async (id, answers = []) => { ai = answers; aiCalls = 0; sentToLine = 0; const res = await call(new Request('https://bot.test/api/line-make', { method: 'POST', body: JSON.stringify({ id }), headers: { authorization: 'Bearer x' } })); return { status: res.status, ...(await res.json()) }; };
const drafts = () => [...db].filter(([k]) => k.startsWith('inbox/')).map(([k, d]) => ({ id: k.slice(6), ...d }));
const rosdee = { mode: 'new', customer: '', items: [{ id: 'p1', said: 'รสดี', qty: 2, unit: 'ลัง' }] };
function reset() {
  db.clear(); lineFiles = true;
  db.set('config/line', { groups: { GROUP0000000001: { name: 'g' } }, users: {}, richMenu: 'v2', richMenuId: 'm' });
  db.set('config/catalog', { list: 'p1|รสดีหมู|ลัง|รสดี||1\np2|น้ำมะขาม|ลัง|||2', customers: ['ป้าทดสอบ'], official: ['ป้าทดสอบ'], alias: {} });
  db.set('members/me', { name: 'me' });
}
test.beforeEach(reset);

test('an order: waits first, then points to its draft', async () => {
  const e = await say({ text: 'รสดี 2 ลัง' }, [rosdee]);
  assert.deepEqual(seen, ['wait', 'bill']);
  assert.equal(drafts().length, 1); assert.equal(e.draft, drafts()[0].tk); assert.equal(e.who, 'พ่อ'); assert.equal(sentToLine, 0);
});
test('plain chat: noted, not flagged, no AI, nothing sent to the group', async () => {
  for (const text of ['ครับ', 'เดี๋ยวไปนะ', 'พรุ่งนี้ 8 โมงนะ', 'โทร 081-234-5678', '5555']) {
    const e = await say({ text }); assert.equal(e.st, 'skip', text); assert.equal(e.sus, 0, text); assert.equal(aiCalls, 0); assert.equal(sentToLine, 0);
  }
  const s = await say({ type: 'sticker' }); assert.equal(s.st, 'skip'); assert.equal(s.sus, 0);
});
test('left out but could be a ticket: flagged', async () => {
  for (const text of ['รสดีสองลัง', 'เอารสดีด้วยนะ', 'โอน 500 แล้ว', '550']) { const e = await say({ text }); assert.equal(e.st, 'skip', text); assert.equal(e.sus, 1, text); assert.ok(e.why, text); assert.equal(aiCalls, 0); }
  const f = await say({ type: 'file', fileName: 'สั่งของ.pdf' }); assert.equal(f.sus, 1);
});
test('reply to a ticket that is already a bill: flagged and linked to the bill', async () => {
  const a = await say({ text: 'รสดี 2 ลัง' }, [rosdee]); const d = drafts()[0];
  db.delete('inbox/' + d.id); db.set('bills/' + d.id, { tk: d.tk, customer: 'ป้าทดสอบ', doc: '7' });
  const e = await say({ text: 'เพิ่มรสดี 1 ลัง', quotedMessageId: a.id });
  assert.equal(e.st, 'skip'); assert.equal(e.sus, 1); assert.equal(e.ref, d.id); assert.equal(aiCalls, 0);
  assert.equal((await say({ text: 'โอเค', quotedMessageId: a.id })).sus, 0);
  const r = await make(e.id, [rosdee]); assert.equal(r.status, 200);
  assert.equal(drafts()[0].customer, 'ป้าทดสอบ');
});
test('ticket id survives an edit, so every message of the ticket finds the bill', async () => {
  const a = await say({ text: 'รสดี 2 ลัง' }, [rosdee]); const first = drafts()[0];
  const b = await say({ text: '550', quotedMessageId: a.id });
  const c = await say({ text: 'ป้าทดสอบ', quotedMessageId: a.id });
  const d = drafts(); assert.equal(d.length, 1); assert.notEqual(d[0].id, first.id); assert.equal(d[0].tk, first.id); assert.equal(d[0].customer, 'ป้าทดสอบ');
  for (const x of [a, b, c]) assert.equal(db.get('lineDay/' + x.id).draft, first.id);
});
test('photos: other = flagged, delivered bill = proof, unreadable = kept as a draft', async () => {
  const o = await say({ type: 'image' }, ['ชนิด: อื่นๆ']); assert.equal(o.st, 'skip'); assert.equal(o.sus, 1); assert.ok(o.key);
  db.set('bills/B1', { doc: '12', customer: 'ป้าทดสอบ', created: Date.now(), total: 5 });
  const p = await say({ type: 'image' }, ['ชนิด: บิลพิมพ์\nเลขที่บิล: 12\nลูกค้า: ป้าทดสอบ\nคนส่ง: เอ\nยอด: 5']); assert.equal(p.st, 'dlv'); assert.equal(p.ref, 'B1');
  lineFiles = false; const q = await say({ type: 'image' }); assert.equal(q.st, 'bill'); assert.equal(drafts().length, 1);
});
test('voice: talk is noted with the words, a voice that cannot be loaded is flagged', async () => {
  const v = await say({ id: 800001, type: 'audio' }, ['เดี๋ยวไปนะครับ']); assert.equal(v.st, 'skip'); assert.equal(v.heard, 'เดี๋ยวไปนะครับ'); assert.equal(v.sus, 0);
  lineFiles = false; const w = await say({ id: 800002, type: 'audio' }); assert.equal(w.st, 'skip'); assert.equal(w.sus, 1);
});
test('"ลงบิล" on a left-out text, photo and voice makes exactly one draft each', async () => {
  const e = await say({ text: 'รสดีสองลัง' });
  const r = await make(e.id, [rosdee]); assert.equal(r.ok, true); assert.equal(drafts().length, 1); assert.equal(drafts()[0].first, e.at); assert.equal(sentToLine, 0);
  assert.equal(db.get('lineDay/' + e.id).st, 'bill'); assert.equal(db.get('lineDay/' + e.id).draft, drafts()[0].tk);
  assert.equal((await make(e.id)).draft, r.draft); assert.equal(aiCalls, 0); assert.equal(drafts().length, 1);
  const p = await say({ type: 'image' }, ['ชนิด: อื่นๆ']); await make(p.id, ['รสดี | 2 | ลัง', rosdee]); assert.equal(drafts().length, 2);
  const v = await say({ id: 800003, type: 'audio' }, ['สวัสดี']); await make(v.id, ['รสดีสองลัง', rosdee]); assert.equal(drafts().length, 3);
});
test('"ลงบิล" when nothing can be read still leaves a draft with the original', async () => {
  const e = await say({ text: 'เอาแบบเดิม 3' });
  await make(e.id, [{ mode: 'new', customer: '', items: [] }]); assert.equal(drafts().length, 1); assert.equal(drafts()[0].orig, 'เอาแบบเดิม 3');
});
test('"ลงบิล" refuses strangers, and says so when LINE no longer has the photo', async () => {
  const p = await say({ type: 'image' }, ['ชนิด: อื่นๆ']); lineFiles = false;
  assert.equal((await make(p.id)).status, 410); assert.equal(drafts().length, 0);
  db.delete('members/me'); assert.equal((await make(p.id)).status, 403);
});
test('a group that is not paired leaves nothing', async () => {
  db.set('config/line', { groups: {}, richMenu: 'v2', richMenuId: 'm' }); const e = await say({ text: 'รสดี 2 ลัง' }); assert.equal(e.st, undefined);
});
test('taken back in LINE: words removed', async () => {
  const e = await say({ text: 'รสดีสองลัง' });
  await say({}, [], { type: 'unsend', unsend: { messageId: e.id } });
  assert.equal(db.get('lineDay/' + e.id).text, ''); assert.ok(db.get('lineDay/' + e.id).unsent);
});

// The page's side: which mark a message gets
const { noteState } = await import('../src/lineday.js');
test('marks on the page', () => {
  const g = (n, b) => noteState({ at: 1e6, ...n }, b, 1e6 + 10 * 60e3).g;
  assert.equal(g({ st: 'bill' }, { k: 'd', b: {} }), 'todo');
  assert.equal(g({ st: 'bill' }, { k: 'b', b: {} }), 'todo');
  assert.equal(g({ st: 'bill' }, { k: 'b', b: { printedAt: 5 } }), 'done');
  assert.equal(g({ st: 'bill' }, undefined), 'todo'); // not looked up yet: never "deleted" too early
  assert.equal(g({ st: 'bill' }, null), 'chat');
  assert.equal(g({ st: 'wait' }), 'need'); // the bot died half way
  assert.equal(noteState({ at: 1e6, st: 'wait' }, null, 1e6 + 5e3).g, 'todo');
  assert.equal(g({ st: 'skip', sus: 1 }), 'need'); assert.equal(g({ st: 'skip', sus: 1, ok: 9 }), 'chat'); assert.equal(g({ st: 'skip', sus: 0 }), 'chat');
  assert.equal(g({ st: 'dlv' }), 'dlv'); assert.equal(g({ st: 'skip', sus: 1, unsent: 3 }), 'chat');
});
test('photo slip with one sum for two bracketed lines: every line is unit price x quantity', async () => {
  db.set('config/catalog', { list: 'p1|รสดีหมู|ลัง|รสดี||1\ng1|ถุงมือ L|แพ็ค|ถุงมือเบอร์ L||1\ng2|ถุงมือ M|แพ็ค|ถุงมือเบอร์ M||1\ng3|ถุงมือพลาสติก|ลัง|||1\np3|พริกไทยขวด|แพ็ค|||1', customers: [], official: [], alias: {} });
  const text = 'ชนิด: ตั๋ว\nลูกค้า: รถทดสอบ\nรสดี | 5 | ลัง | @865 | =4320\nถุงมือเบอร์ L | 3 | แพ็ค | @155 | \nถุงมือเบอร์ M | 2 | แพ็ค | @150 | =775\nถุงมือพลาสติก | 1 | ลัง | | =1300\nพริกไทยขวด | 2 | แพ็ค | @170 | =350';
  const I = (id, said, qty, unit, each, total) => ({ id, said, qty, unit, each, total, calc: '' });
  await say({ id: 700900, type: 'image' }, [text, { mode: 'new', customer: 'รถทดสอบ', items: [I('p1', 'รสดี', 5, 'ลัง', 865, 4320), I('g1', 'ถุงมือเบอร์ L', 3, 'แพ็ค', 155, 0), I('g2', 'ถุงมือเบอร์ M', 2, 'แพ็ค', 150, 775), I('g3', 'ถุงมือพลาสติก', 1, 'ลัง', 0, 1300), I('p3', 'พริกไทยขวด', 2, 'แพ็ค', 170, 350)] }]);
  const [d] = drafts();
  assert.deepEqual(d.items.map(i => [i.pid, +i.each || 0, +i.price]), [['p1', 865, 4325], ['g1', 155, 465], ['g2', 155, 310], ['g3', 0, 1300], ['p3', 170, 340]]);
  assert.deepEqual(d.items.map(i => i.sum || 0), [0, 0, 0, 0, 350]);
  assert.ok(d.items.every(i => !('grp' in i) && !('calc' in i)));
});
