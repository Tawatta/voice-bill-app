// LINE bot for the shop: staff send an order (text, voice message or a photo of a handwritten slip)
// to the shop's LINE OA, the bot reads it with Gemini against the product list and answers with a bill
// to check. "ยืนยัน" puts it in the app's "บิลจาก LINE" box (Firestore inbox/{id}), ready to print.
//
// Runs on Cloudflare Workers (free plan). Secrets: LINE_CHANNEL_SECRET, LINE_TOKEN, GEMINI_KEY, BOT_PASSWORD.

const UNITS = ['ลัง', 'แพ็ค', 'โหล', 'กระสอบ', 'ถุง', 'ขวด', 'กล่อง', 'ชิ้น', 'กก.', 'แกลลอน', 'ถัง', 'มัด', 'ห่อ', 'ซอง', 'กระป๋อง', 'ปี๊บ', 'แผง', 'ม้วน'];

import MENU_PNG from './menu.js';
import { CK_HON, custKey, findCust, hkey } from './names.js';
import { pickPrice, priceEntry, readTotals, syncLine } from './price.js';
import { joinPages, keepPages, planPages, sumPage } from './slip-pages.js';
import { norm, grams, slipLines, warehouseOnly, sizeWord, sizeWords, trust } from './slip.js';
let botUrlSaved = false, menuChecked = false;

export default {
  async fetch(req, env, ctx) {
    USE.q++;
    const hold = {};
    const res = await route(req, env, ctx, hold);
    // count what this request used (reads/writes/AI) into usage/<day> for the app's พื้นที่และโควตา page
    ctx.waitUntil(Promise.resolve(hold.work).catch(() => {}).then(() => flushUse(env)).catch(e => console.log('usage', e)));
    return res;
  },
};

async function route(req, env, ctx, hold) {
    const url = new URL(req.url);
    if (req.method === 'GET') {
      const m = url.pathname.match(/^\/r\/([A-Za-z0-9]+)$/);
      if (m) return receiptPage(env, m[1], url.searchParams.get('k') || '', url.searchParams.get('o') === '1');
      if (url.pathname === '/o') return boardPage(env, url.searchParams.get('k') || '', url.searchParams.get('t') || 'todo', url.origin);
      const mi = url.pathname.match(/^\/img\/([A-Za-z0-9_]+)$/);
      if (mi) return srcImage(env, mi[1], url.searchParams.get('k') || '');
      const me = url.pathname.match(/^\/e\/([A-Za-z0-9_]+)$/);
      if (me) return editPage(env, me[1], url.searchParams.get('k') || '', url.origin);
      return new Response('chokchu line bot ok');
    }
    env.ORIGIN = url.origin;
    if (url.pathname === '/o' && req.method === 'POST') return boardAct(req, env, url.searchParams.get('k') || '');
    { const me = url.pathname.match(/^\/e\/([A-Za-z0-9_]+)$/); if (me && req.method === 'POST') return editSave(req, env, me[1], url.searchParams.get('k') || ''); }
    if (url.pathname === '/api/read') {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
      if (req.method === 'POST') return apiRead(req, env);
    }
    if (url.pathname === '/api/line-make') { // app, หน้า ไลน์วันนี้: "ลงบิล" on a message the bot had left out
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
      if (req.method === 'POST') return lineMake(req, env);
    }
    if (req.method !== 'POST' || url.pathname !== '/webhook') return new Response('not found', { status: 404 });
    const body = await req.text();
    if (!(await validSignature(body, req.headers.get('x-line-signature') || '', env.LINE_CHANNEL_SECRET))) {
      return new Response('bad signature', { status: 401 });
    }
    const data = JSON.parse(body);
    // tell the app where this bot lives (it reads orders through /api/read); once per worker start
    if (!menuChecked) { menuChecked = true; ctx.waitUntil(ensureMenu(env).catch(e => { menuChecked = false; console.log('menu', e); })); }
    if (!botUrlSaved) { botUrlSaved = true; ctx.waitUntil(fs(env).patch('config/line', { botUrl: url.origin }, ['botUrl']).catch(e => { botUrlSaved = false; console.log('botUrl', e); })); }
    // LINE work must finish within ~30s, so each event gets a deadline and answers before it.
    ctx.waitUntil(hold.work = Promise.all((data.events || []).map(ev => handle(ev, { ...env, deadline: Date.now() + 26000 }).catch(async e => {
      console.error('event failed', e && e.stack || e);
      if (ev.replyToken && !(ev.source && (ev.source.groupId || ev.source.roomId))) await reply(env, ev.replyToken, [{ type: 'text', text: 'ขอโทษครับ อ่านไม่สำเร็จ (' + String(e && e.message || e).slice(0, 120) + ') ลองส่งใหม่อีกครั้ง' }]).catch(() => {});
    }))));
    return new Response('ok');
}

/* ---------------- usage counter (free quotas) ---------------- */
// Firestore free plan: 50,000 reads, 20,000 writes, 20,000 deletes a day, reset at midnight US Pacific time
// (15:00 Thai time in winter). Gemini free: each model has its own requests-per-day. The bot adds what it used
// to usage/<Pacific day>; the app adds its own share and shows both in ตั้งค่า > พื้นที่และโควตา.
const USE = { r: 0, w: 0, d: 0, q: 0, ai: {} };
function quotaDay(t = Date.now()) { return new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }
function useAI(model, f) {
  const k = String(model).replace(/[^a-zA-Z0-9]/g, '_');
  const a = USE.ai[k] || (USE.ai[k] = { n: 0, i: 0, o: 0, e: 0 });
  for (const x in f) a[x] += +f[x] || 0;
}
async function flushUse(env) {
  const u = { r: USE.r, w: USE.w, d: USE.d, q: USE.q }, ai = USE.ai;
  if (!u.r && !u.w && !u.d && !Object.keys(ai).length) return; // nothing worth a write (plain page views add up next time)
  USE.r = USE.w = USE.d = USE.q = 0; USE.ai = {};
  const tr = [];
  const inc = (f, v) => { if (v) tr.push({ fieldPath: f, increment: { integerValue: String(Math.round(v)) } }); };
  inc('r', u.r); inc('w', u.w + 1); inc('d', u.d); inc('bot.r', u.r); inc('bot.w', u.w + 1); inc('bot.d', u.d); inc('bot.q', u.q);
  for (const [k, a] of Object.entries(ai)) { inc(`ai.${k}.n`, a.n); inc(`ai.${k}.i`, a.i); inc(`ai.${k}.o`, a.o); inc(`ai.${k}.e`, a.e); }
  const root = `projects/${env.PROJECT_ID}/databases/(default)/documents`;
  const res = await fetch(`https://firestore.googleapis.com/v1/${root}:commit`, {
    method: 'POST', headers: { authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' },
    body: JSON.stringify({ writes: [{ transform: { document: `${root}/usage/${quotaDay()}`, fieldTransforms: tr } }] }),
  });
  if (!res.ok) console.log('usage write', res.status);
}

/* ---------------- events ---------------- */
async function handle(ev, env) {
  const gid = ev.source && (ev.source.groupId || ev.source.roomId);
  if (gid) return handleGroup(ev, env, gid);
  const uid = ev.source && ev.source.userId;
  if (!uid || !ev.replyToken) return;
  const db = fs(env);

  // pairing: "เชื่อม 123456" with the code shown in the app (ตั้งค่า > LINE)
  if (ev.type === 'message' && ev.message.type === 'text') {
    const m = ev.message.text.trim().match(/^(?:เชื่อม|link)\s*(\d{4,8})$/i);
    if (m) return pair(env, db, ev, uid, m[1]);
  }
  if (ev.type === 'follow') {
    return reply(env, ev.replyToken, [{ type: 'text', text: 'สวัสดีครับ บอทลงบิลร้านโชคชู\nถ้ายังไม่ได้เชื่อม ให้เปิดแอป > ตั้งค่า > LINE แล้วพิมพ์ "เชื่อม" ตามด้วยรหัสที่เห็น เช่น เชื่อม 123456' }]);
  }

  const line = (await db.get('config/line')) || {};
  const users = line.users || {};
  if (!users[uid]) {
    return reply(env, ev.replyToken, [{ type: 'text', text: 'บัญชีนี้ยังไม่ได้เชื่อมกับร้าน ขอรหัสจากแอป (ตั้งค่า > LINE) แล้วพิมพ์ เชื่อม ตามด้วยรหัส' }]);
  }
  const who = users[uid].name || 'LINE';

  if (ev.type === 'postback') return postback(env, db, ev, who);
  if (ev.type !== 'message') return;

  const msg = ev.message;
  if (msg.type === 'text') {
    const t = msg.text.trim();
    if (/^(ช่วย|help|วิธีใช้)$/i.test(t)) return reply(env, ev.replyToken, [helpText()]);
    if (/^(ออเดอร์(วันนี้)?|ยังไม่จ่าย|ค้างจ่าย|บิลวันนี้)$/.test(t)) return boardSummary(env, db, ev, /จ่าย/.test(t) ? 'un' : 'new');
    const looksLikeOrder = new RegExp('\\d\\s*(' + UNITS.map(u => u.replace('.', '\\.')).join('|') + '|หิ้ว|ลูก)').test(t);
    if (!t.includes('\n') && t.length <= 30 && !/คือ|=/.test(t) && !looksLikeOrder) {
      const fix = await db.get('lineFix/' + uid).catch(() => null);
      if (fix && Date.now() - (+fix.at || 0) < 10 * 60 * 1000 && await searchForFix(env, db, ev, fix, t)) return;
    }
    return order(env, db, ev, who, { text: t, quoted: msg.quotedMessageId || '', msgId: msg.id });
  }
  if (msg.type === 'audio' || msg.type === 'image') {
    const media = await lineContent(env, msg.id);
    return order(env, db, ev, who, { media, kind: msg.type, msgId: msg.id });
  }
  return reply(env, ev.replyToken, [helpText()]);
}

async function pair(env, db, ev, uid, code) {
  const line = (await db.get('config/line')) || {};
  if (!line.pairCode || String(line.pairCode) !== code || (line.pairUntil && Date.now() > line.pairUntil)) {
    return reply(env, ev.replyToken, [{ type: 'text', text: 'รหัสไม่ถูกหรือหมดอายุ ขอรหัสใหม่ในแอป (ตั้งค่า > LINE)' }]);
  }
  let name = 'LINE';
  try { const p = await lineApi(env, 'GET', '/v2/bot/profile/' + uid); name = p.displayName || name; } catch {}
  await db.patch('config/line', { users: { ...(line.users || {}), [uid]: { name, at: Date.now() } }, pairCode: '', pairUntil: 0 }, ['users', 'pairCode', 'pairUntil']);
  await linkMenu(env, uid, line.richMenu === MENU_V && line.richMenuId);
  return reply(env, ev.replyToken, [{ type: 'text', text: `เชื่อมแล้วครับ คุณ${name}` }, helpText()]);
}

function helpText() {
  return { type: 'text', text: 'ส่งออเดอร์มาได้ 3 แบบ:\n• พิมพ์ เช่น เจ๊หนิง อายิ500 2 ลัง น้ำมะขามใหญ่ 1 ลัง\n• กดไมค์ส่งข้อความเสียง พูดแบบเดียวกัน\n• ถ่ายรูปใบสั่งที่เขียนมือ\nบอทจะส่งบิลกลับมาให้ตรวจ กด "ยืนยัน" จะได้ใบเสร็จพร้อมปุ่มพิมพ์\nผิดหลายอย่าง กด ✏️ แก้บิลนี้ ในบิลร่าง\nเมนูด้านล่าง "ออเดอร์วันนี้" = หน้ารวมงาน บอกว่าบิลไหน ①ต้องตรวจ ②รอพิมพ์ ③เสร็จแล้ว เรียงตามเวลาที่ส่งมา มาก่อนอยู่บน กด ⚡ ทำเครื่องหมายอันด่วน แตะบิลเพื่อแก้' };
}

/* ---------------- the shop's work group ----------------
   The bot sits in the family LINE group and stays quiet: order slips and order texts become drafts in the app's ออเดอร์ list,
   a photo of a printed bill marks that bill delivered (by the name written on it), chat is ignored.
   It answers only "<ลูกค้า> ส่งยัง" and the pairing code. */
const STATUS_Q = /(ส่ง|จัด|ไป|ได้|ออก)\s*(ของ)?\s*(แล้ว)?\s*(หรือ)?\s*(ยัง|รึยัง|ยังอ่ะ|ยังคะ|ยังครับ|ไหม|มั้ย)\s*[?？]*\s*$/;
const ORDER_UNIT = new RegExp('\\d\\s*(' + [...UNITS.map(u => u.replace('.', '\\.')), 'หิ้ว', 'ลูก', 'โล', 'แพค', 'ล(?![ก-ฮ])'].join('|') + ')');
function looksOrder(t) {
  const ls = String(t || '').split('\n').map(x => x.trim()).filter(Boolean);
  const num = ls.filter(l => /\d/.test(l));
  if (!ls.some(l => /[ก-๙a-z]/i.test(l.replace(/บาท|บ\.?/g, '')))) return false; // "550 / 1060" = prices, not an order
  if (num.length >= 2) return true;
  return num.length === 1 && ORDER_UNIT.test(num[0]) && ls.length <= 4;
}
/* Chat in the family group often has numbers too ("พรุ่งนี้ 8 โมง", "โอน 500 แล้ว", "เบอร์ 081..."). A message is an order only
   when its lines look like items: a number with a unit, a skewer row, or a word that is one of the shop's products / nicknames.
   Returns 'order' (sure), 'maybe' (numbers but no item evidence, no chat signs) or '' (chat). */
const CHAT_SIGN = /(โมง|ทุ่ม|นาที|ชั่วโมง|พรุ่งนี้|เมื่อวาน|วันนี้|เดี๋ยว|โอน|เงินเข้า|บัญชี|ธนาคาร|เบอร์|โทร|สลิป|ทอน|ค้าง|หนี้|กี่โมง|ที่ไหน|อะไร|ทำไม|ยังไง|ไหม|มั้ย|ครับ|ค่ะ|คะ|นะ|จ้า|555|[?？])/;
function productWords(cat) {
  if (cat && cat._pw) return cat._pw;
  const set = new Set();
  for (const p of parseCatalog(cat && cat.list)) for (const n of [p.name, ...p.aliases]) {
    const w = norm(String(n).replace(/\d+(?:\.\d+)?\s*(g|kg|ml|l|บ|บาท|กรัม|ลิตร|มล|ซีซี|cc)?/gi, ' '));
    if (w.length >= 3) set.add(w.slice(0, 6));
  }
  if (cat) cat._pw = set;
  return set;
}
function itemLine(l, cat) {
  if (ORDER_UNIT.test(l) || MAI_LINE.test(l)) return true;
  if (!/\d/.test(l)) return false;
  const w = norm(l.replace(/\d+(?:\.\d+)?/g, ' ').replace(/บาท|บ\.|@|=/g, ' '));
  if (w.length < 2) return false;
  const pw = productWords(cat);
  for (let i = 0; i + 3 <= w.length; i++) if (pw.has(w.slice(i, i + 3)) || pw.has(w.slice(i, i + 4)) || pw.has(w.slice(i, i + 6))) return true;
  return false;
}
function orderLevel(t, cat) {
  if (String(t || '').split('\n').filter(l => MAI_LINE.test(l)).length >= 2) return 'order'; // skewer rows "6 - 2"
  if (!looksOrder(t)) return '';
  const ls = String(t || '').split('\n').map(x => x.trim()).filter(Boolean);
  const num = ls.filter(l => /\d/.test(l));
  const items = num.filter(l => itemLine(l, cat)).length;
  const chatty = ls.filter(l => CHAT_SIGN.test(l) && !itemLine(l, cat)).length;
  const phone = /0\d{1,2}[-\s]?\d{3}[-\s]?\d{3,4}/.test(t.replace(/[^\d\s-]/g, ' ')) && !items;
  const time = num.length && num.every(l => /\d{1,2}[.:]\d{2}\s*(น\.?|โมง)?|\d+\s*(โมง|ทุ่ม|นาที)/.test(l)) && !items;
  if (phone || time) return '';
  if (items >= 2 || (items === 1 && num.length <= 2)) return 'order';
  if (items && items * 2 >= num.length) return 'order';
  if (!items && chatty) return '';
  return 'maybe';
}
/* "550\n1060\n1000" (or "550 1060 1000") answering a ticket: unit prices for its lines in order (dad's prices are per unit).
   Fills the lines that have no price yet when the counts match, else every line when that count matches; otherwise null. */
function addOrig(orig, who, t) {
  const add = '↩ ' + (who || '') + ': ' + String(t || '').trim();
  return (orig ? String(orig) + '\n\n' + add : add).slice(-3000);
}
/* loose = sent on its own, not as a Reply: only lines still waiting for a price (or filled in by the bot itself) may take it, never a written one. */
function priceOnly(text, draft, loose) {
  const t = String(text || '').replace(/,/g, '').replace(/บาท|บ\./g, ' ').replace(/[@=]/g, ' ').trim();
  if (!t || !/^[\d.\s]+$/.test(t) || !draft || !(draft.items || []).length) return null;
  const nums = t.split(/\s+/).map(Number).filter(n => n > 0);
  if (!nums.length) return null;
  const its = draft.items;
  const open = its.map((i, k) => (+i.price > 0 ? -1 : k)).filter(k => k >= 0);
  const idx = nums.length === open.length ? open : nums.length === its.length && (!loose || its.every(i => i.auto || !(+i.price > 0))) ? its.map((_, k) => k) : null;
  if (!idx) return null;
  const items = its.map(i => ({ ...i }));
  // the ticket also has a line the bot priced from memory: the number may have been meant for that one
  const doubt = idx === open && its.some(i => i.auto && +i.price > 0) ? 'ในตั๋วมีรายการอื่นที่บอทใส่ราคาเดิมให้ อาจหมายถึงรายการนั้น' : '';
  idx.forEach((k, j) => { const i = items[k]; for (const f of ['sum', 'auto', 'aat', 'more', 'pq', 'warn']) delete i[f]; if (doubt) i.pq = doubt; i.each = nums[j]; i.price = Math.round(nums[j] * (+i.qty || 1) * 100) / 100; });
  return items;
}
async function memberName(env, gid, uid, room) {
  if (!uid) return '';
  try { const p = await lineApi(env, 'GET', `/v2/bot/${room ? 'room' : 'group'}/${gid}/member/${uid}`); return p.displayName || ''; } catch { return ''; }
}
/* ---------------- "ไลน์วันนี้": one note per group message ----------------
   lineDay/{message id} says what happened to every message of the paired group, so the shop can see that no ticket was missed without
   scrolling through LINE. It is written twice: 'wait' when the message arrives (if the bot dies half way, the note stays on 'wait' and the
   app shows it as not done) and then the result. No AI, nothing sent to LINE, removed after LOG_DAYS days.
   {at, type, text, who, st: wait|bill|dlv|skip, draft (ticket id = tk of the draft/bill), ref (bill it answers or proves), why, sus (1 = worth a look),
    heard (voice), key (opens /img/m<message id>), ok/okBy (someone in the app said it is not a ticket)} */
const LOG_DAYS = 5;
const LOG_KEYS = ['at', 'type', 'gid', 'text', 'who', 'st', 'draft', 'ref', 'why', 'sus', 'heard', 'key'];
const SAID_QTY = new RegExp('(หนึ่ง|สอง|สาม|สี่|ห้า|หก|เจ็ด|แปด|เก้า|สิบ|ครึ่ง|คู่)\\s*(' + [...UNITS.map(u => u.replace('.', '\\.')), 'หิ้ว', 'ลูก', 'โล', 'แพค'].join('|') + ')');
/* Why a message the bot left out could still be a ticket ('' = plain chat). Clock times, phone numbers and links don't count as numbers. */
function susOf(t, cat) {
  const s = String(t || '').replace(/[๐-๙]/g, d => '๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/https?:\/\/\S+/g, ' ').replace(/0\d{1,2}[-\s]?\d{3}[-\s]?\d{3,4}/g, ' ')
    .replace(/\d{1,2}[.:]\d{2}\s*(น\.?|โมง)|\d{1,2}:\d{2}|\d+\s*(โมง|ทุ่ม|นาที|ชั่วโมง|ชม\.?)/g, ' ').replace(/5{3,}/g, ' ');
  if (/\d/.test(s)) return 'มีตัวเลข';
  if (SAID_QTY.test(s)) return 'มีจำนวนของ';
  const w = norm(s), pw = productWords(cat);
  for (let i = 0; i + 3 <= w.length; i++) if (pw.has(w.slice(i, i + 3)) || pw.has(w.slice(i, i + 4)) || pw.has(w.slice(i, i + 6))) return 'มีคำคล้ายชื่อสินค้า';
  return '';
}
let logPruneAt = 0;
async function pruneLog(db) {
  if (Date.now() - logPruneAt < 6 * 3600e3) return;
  logPruneAt = Date.now();
  const old = await db.query('lineDay', 'at', 'LESS_THAN', Date.now() - LOG_DAYS * 864e5, ['at']);
  if (old.length) await db.delMany(old.map(x => 'lineDay/' + x.id));
}
/* Turns the outcome (L, filled in along the way) into the note's fields. Anything that never said where it went counts as left out. */
function logResult(L, note) {
  const o = { st: L.st || 'skip', draft: L.draft || '', ref: L.ref || '', heard: String(L.heard || '').slice(0, 1000), why: L.st === 'bill' ? '' : L.why || '', sus: 0 };
  if (o.st === 'skip') {
    const w = susOf(note.type === 'text' ? note.text : o.heard, L.cat);
    o.sus = (L.sus ?? (w || (note.type !== 'text' && note.type !== 'sticker' && !o.heard))) ? 1 : 0;
    if (!o.why) o.why = w ? 'บอทคิดว่าเป็นข้อความคุยกัน แต่' + w : note.type === 'text' ? '' : note.type === 'sticker' ? 'สติกเกอร์' : 'บอทอ่านไฟล์แบบนี้ไม่ได้';
  }
  return o;
}
const groupKey = (gid, uid) => 'g' + gid.slice(-10) + '_' + (uid || 'x').slice(-12);
/* One ticket on several photos (rules in slip-pages.js). Runs after a photo has been read and noted; while another photo of the same sender is
   still being read it leaves the joining to that one, so the last one always sees them all. The write only goes through when none of the drafts
   changed meanwhile (someone editing in the app, another photo finishing at the same moment). */
async function joinPhotos(db, gid, u, L) {
  for (let n = 0; n < 3; n++) {
    const now = Date.now();
    const notes = await db.query('lineDay', 'at', 'GREATER_THAN_OR_EQUAL', now - 60e3);
    if (notes.some(x => x.u === u && x.type === 'image' && x.st === 'wait' && now - x.at < 45e3)) return;
    const drafts = (await db.query('inbox', 'at', 'GREATER_THAN_OR_EQUAL', now - 15 * 60e3)).filter(d => d.group === gid && Array.isArray(d.pgs) && d.pgs.length && d.pgs[0].u === u);
    const plans = drafts.length > 1 ? planPages(drafts, samePhotoCust(L.cat)) : [];
    if (!plans.length) return;
    let again = false;
    for (const list of plans) {
      const b = joinPages(list), { id, ...data } = b;
      const base = list.find(d => d.id === id), rest = list.filter(d => d !== base);
      if (!(await db.swap('inbox/' + id, { ...data, at: now }, base._ut, rest.map(d => ['inbox/' + d.id, d._ut])))) { again = true; continue; }
      // a Reply to any of the photos, or a name typed right after, finds the joined bill
      for (const m of b.srcMsgs.slice(-10)) await db.set('lineSrc/' + m, { draft: id, at: now }).catch(() => {});
      const last = await db.get('lineLast/' + u).catch(() => null);
      if (!last || rest.some(d => d.id === last.id)) await db.set('lineLast/' + u, { id, at: now }).catch(() => {});
    }
    if (!again) return;
  }
}
const samePhotoCust = cat => (a, b) => sameCust(a, b, cat);
async function handleGroup(ev, env, gid) {
  const db = fs(env);
  const room = !ev.source.groupId;
  if (ev.type === 'join') {
    return reply(env, ev.replyToken, [{ type: 'text', text: 'สวัสดีครับ บอทลงบิลโชคชู\nให้คนในร้านเปิดแอป > ตั้งค่า > LINE กดขอรหัส แล้วพิมพ์ในกลุ่มนี้ว่า "เชื่อม" ตามด้วยรหัส เช่น เชื่อม 123456\nหลังจากนั้นบอทจะเงียบ ไม่ตอบในกลุ่ม ตั๋วที่ส่งมาจะไปขึ้นในแอปแท็บ ออเดอร์ เอง' }]);
  }
  if (ev.type === 'leave') {
    const line = (await db.get('config/line')) || {};
    const g = { ...(line.groups || {}) }; delete g[gid];
    return db.patch('config/line', { groups: g }, ['groups']);
  }
  if (ev.type === 'unsend' && ev.unsend) { // taken back by the sender: keep the line, drop its words
    const p = 'lineDay/' + ev.unsend.messageId;
    if (await db.get(p).catch(() => null)) await db.patch(p, { unsent: Date.now(), text: '', heard: '' }, ['unsent', 'text', 'heard']);
    return;
  }
  if (ev.type !== 'message') return;
  const msg = ev.message;
  const orderish = () => msg.type === 'image' || msg.type === 'audio' || (msg.type === 'text' && !!(looksOrder(msg.text) || susOf(msg.text, null)));
  const line = await again(() => db.get('config/line')).catch(async e => { if (orderish()) await notIn(env, ev); throw e; }) || {};
  if (msg.type === 'text') {
    const m = msg.text.trim().match(/^(?:เชื่อม|link)\s*(\d{4,8})$/i);
    if (m) {
      if (!line.pairCode || String(line.pairCode) !== m[1] || (line.pairUntil && Date.now() > line.pairUntil)) return reply(env, ev.replyToken, [{ type: 'text', text: 'รหัสไม่ถูกหรือหมดอายุ ขอรหัสใหม่ในแอป (ตั้งค่า > LINE)' }]);
      let name = 'กลุ่ม';
      try { if (!room) { const s = await lineApi(env, 'GET', '/v2/bot/group/' + gid + '/summary'); name = s.groupName || name; } } catch {}
      await db.patch('config/line', { groups: { ...(line.groups || {}), [gid]: { name, at: Date.now() } }, pairCode: '', pairUntil: 0 }, ['groups', 'pairCode', 'pairUntil']);
      return reply(env, ev.replyToken, [{ type: 'text', text: `เชื่อมกลุ่ม "${name}" แล้วครับ\nต่อจากนี้บอทจะเงียบ:\n• ตั๋ว (ข้อความหรือรูป) → ขึ้นในแอป แท็บ ออเดอร์\n• ราคาตามมาทีหลัง → กด ตอบกลับ ที่ข้อความตั๋วนั้น แล้วพิมพ์ราคา\n• รูปบิลที่เขียนชื่อคนส่งแล้ว → แอปขึ้นว่า ส่งแล้ว โดย …\n• ถามได้ เช่น "เจ้ฝนส่งยัง"\n• ข้อความคุยกันทั่วไป บอทไม่สนใจ` }]);
    }
  }
  if (!(line.groups || {})[gid]) return; // not paired: say nothing
  const uid = ev.source.userId || '';
  const note = { at: +ev.timestamp || Date.now(), type: String(msg.type || ''), gid, u: groupKey(gid, uid), ...(msg.imageSet ? { set: String(msg.imageSet.id || '') } : {}), text: msg.type === 'text' ? String(msg.text || '').slice(0, 1000) : String(msg.fileName || '').slice(0, 200), st: 'wait' };
  const path = 'lineDay/' + msg.id;
  const [name] = await Promise.all([memberName(env, gid, uid, room), db.set(path, note).catch(e => console.log('lineDay', e))]);
  const who = name || 'กลุ่ม';
  const L = {};
  let err = null;
  try { await groupMessage(ev, env, db, gid, uid, who, L); } catch (e) { err = e; L.st = 'skip'; L.sus = 1; L.why = 'บอทอ่านไม่สำเร็จ'; }
  const done = { ...note, who, ...logResult(L, note), key: msg.type === 'image' || msg.type === 'audio' ? await editKey(env, 'img:m' + msg.id) : '' };
  const noted = await again(() => db.patch(path, done, LOG_KEYS)).then(() => true, e => { console.log('lineDay', e); return false; });
  // nothing of it reached the app, not even a line in ไลน์วันนี้: the only time the bot speaks up by itself
  if (done.st === 'skip' && (err || !noted) && (err ? orderish() || done.sus : done.sus)) await notIn(env, ev);
  if (msg.type === 'image') await joinPhotos(db, gid, note.u, L).catch(e => console.log('join photos', e && e.stack || e));
  await pruneLog(db).catch(e => console.log('lineDay prune', e));
  if (err) throw err;
}
const again = f => f().catch(async () => { await new Promise(r => setTimeout(r, 700)); return f(); });
/* Tells the group, on the message itself, that it did not get into the app (a reply is free, it doesn't use the LINE message quota). */
async function notIn(env, ev) {
  if (!ev.replyToken) return;
  const text = '⚠️ ข้อความนี้ยังไม่เข้าแอป ระบบเก็บข้อมูลไม่ตอบ\nรอสักครู่แล้วส่งใหม่อีกครั้ง หรือให้คนลงบิลพิมพ์ลงแอปเอง';
  await reply(env, ev.replyToken, [{ type: 'text', text, ...(ev.message.quoteToken ? { quoteToken: ev.message.quoteToken } : {}) }]).catch(e => console.log('notIn', e));
}
/* What the bot does with one message of the paired group. L (the note for ไลน์วันนี้) gets st/draft/ref/why whenever the message ends up somewhere. */
async function groupMessage(ev, env, db, gid, uid, who, L) {
  const msg = ev.message;
  const key = groupKey(gid, uid);
  const G = { gid, key };
  const onTicket = (id, d) => { L.st = 'bill'; L.draft = d.tk || id; };
  if (msg.type === 'text') {
    const t = msg.text.trim();
    const cat = L.cat = await db.get('config/catalog').catch(() => null);
    const asks = STATUS_Q.test(t) && !looksOrder(t), board = /^(ออเดอร์(วันนี้)?|ยังไม่จ่าย|ค้างจ่าย|บิลวันนี้)$/.test(t);
    if (asks || board) { L.sus = 0; L.why = 'คำถาม'; }
    if (asks) return statusReply(env, db, ev, t, cat);
    if (board) return boardSummary(env, db, ev, /จ่าย/.test(t) ? 'un' : 'new');
    const base = { text: t, quoted: msg.quotedMessageId || '', msgId: msg.id, group: G, log: L };
    if (msg.quotedMessageId) {
      const q = (await db.get('lineSrc/' + msg.quotedMessageId).catch(() => null)) || (await db.get('lineMsg/' + msg.quotedMessageId).catch(() => null));
      if (q && q.draft) {
        // a Reply to an order (any time later): a short one-line name sets its customer ("เจ้ใมห่", "331", "8309 ซอยไก่");
        // numbers or a fix change that draft ("550 1060 1000", "รสดี 2 ลัง ไม่ใช่ 3"); "อย่าลืมนะ" / "โอเค" is just chat
        const d = await db.get('inbox/' + q.draft).catch(() => null);
        if (!d || d.status !== 'draft') {
          // the ticket is already a bill (or was deleted): the bot can't add to it, so the app must say so
          L.ref = q.draft;
          if (susOf(t, cat) || EDIT_WORDS.test(t)) { L.sus = 1; L.why = 'ตอบกลับตั๋วที่ลงบิลไปแล้วหรือถูกลบ ที่พิมพ์มายังไม่เข้าบิล'; }
          return;
        }
        const f = cat ? findCust(t, cat.official, cat.alias, cat.officialN) : { name: '' };
        const one = !t.includes('\n') && t.length <= 30 && !EDIT_WORDS.test(t) && !ORDER_UNIT.test(t);
        const chat = /(นะ|ครับ|คะ|ค่ะ|จ้า|จ้ะ|โอเค|ok|ด่วน|รับทราบ|ขอบคุณ|ได้เลย|แล้ว|ยัง|ไหม|มั้ย|[?？]|ราคา|บาท)/i;
        const bare = /^\d+$/.test(t);
        // a bare number is the customer only when the draft has no customer yet and already has its prices (red "331" = customer)
        // "รสดี 550" is a price for a line of this bill, not a name
        const word = norm(t.replace(/[\d.,@*x×]+/g, ' '));
        const itemWord = /\d/.test(t) && word.length >= 2 && (d.items || []).some(i => { const n = norm(i.raw || i.name || ''); return n && (n.includes(word) || word.includes(n) || dice(n, word) >= 0.6); });
        const isName = one && (f.name || (!bare && /[ก-๙a-z]/i.test(t) && !itemWord && !chat.test(t) && custKey(t).length >= 2) || (bare && !d.customer && (d.items || []).every(i => +i.price > 0)));
        if (isName) {
          await db.patch('inbox/' + q.draft, { customer: f.name || cleanCust(t), orig: addOrig(d.orig, who, t) }, ['customer', 'orig']);
          await db.set('lineSrc/' + msg.id, { draft: q.draft, at: Date.now() }).catch(() => {});
          onTicket(q.draft, d);
          return;
        }
        if (/\d/.test(t) || EDIT_WORDS.test(t)) return order(env, db, ev, who, base);
        return;
      }
    }
    const lvl = orderLevel(t, cat);
    if (lvl) {
      // the same items sent again with prices ("ซันไลต์เติม 3 550 ...") fill the prices of that recent draft instead of a new bill
      const d = await samePricedDraft(db, t, gid).catch(() => null);
      if (lvl === 'maybe') base.maybe = true;
      return order(env, db, ev, who, d ? { ...base, draftId: d } : base).catch(e => groupHold(env, db, base, who, 'บอทอ่านไม่สำเร็จ (' + String(e && e.message || e).slice(0, 60) + ')'));
    }
    // prices sent on their own right after the sender's ticket (no Reply): fill that ticket when the count fits
    if (/^[\d.,@=\sบาท.]+$/.test(t) && /\d/.test(t)) {
      const last = await db.get('lineLast/' + key).catch(() => null);
      if (last && last.id && Date.now() - (+last.at || 0) < 30 * 60 * 1000) {
        const near = (await db.query('inbox', 'at', 'GREATER_THAN_OR_EQUAL', Date.now() - 30 * 60e3).catch(() => [])).filter(x => x.id !== last.id && x.group === gid && x.status === 'draft' && priceOnly(t, x, true));
        const d = await db.get('inbox/' + last.id).catch(() => null);
        if (d && d.status === 'draft' && priceOnly(t, d, true)) {
          const doubt = near.length ? 'มีตั๋วอื่นที่รอราคาอยู่ด้วย: ' + near.slice(0, 3).map(x => x.customer || 'ไม่มีชื่อ').join(', ') : !d.customer && /^\d+$/.test(t) ? 'ตั๋วยังไม่มีชื่อลูกค้า เลขนี้อาจเป็นชื่อ' : '';
          return order(env, db, ev, who, { ...base, draftId: last.id, loose: true, doubt });
        }
      }
      if (/^5{3,}$/.test(t)) return; // laughing
      L.sus = 1; L.why = 'คล้ายราคา แต่ไม่รู้ว่าของตั๋วไหน (จำนวนราคาไม่ตรงกับรายการ หรือตั๋วลงบิลไปแล้ว)';
      return;
    }
    // a customer name on its own right after the sender's draft ("เจ้ใมห่")
    if (!/\d/.test(t) && t.length <= 40 && !t.includes('\n')) {
      const f = cat ? findCust(t, cat.official, cat.alias, cat.officialN) : { name: '' };
      if (f.name || (CK_HON.test(custKey(t)) && custKey(t).length >= 3)) {
        const last = await db.get('lineLast/' + key).catch(() => null);
        if (f.name) { L.sus = 1; L.why = 'เป็นชื่อลูกค้า แต่ไม่มีตั๋วที่รอชื่ออยู่'; }
        if (last && last.id && Date.now() - (+last.at || 0) < 15 * 60 * 1000) {
          const d = await db.get('inbox/' + last.id).catch(() => null);
          if (d && d.status === 'draft' && !d.customer) {
            await db.patch('inbox/' + last.id, { customer: f.name || cleanCust(t), orig: addOrig(d.orig, who, t) }, ['customer', 'orig']);
            await db.set('lineSrc/' + msg.id, { draft: last.id, at: Date.now() }).catch(() => {});
            onTicket(last.id, d);
          }
        }
      }
    }
    return; // chat
  }
  if (msg.type === 'image' || msg.type === 'audio') {
    const set = msg.imageSet || {};
    const inp = { kind: msg.type, msgId: msg.id, group: G, log: L, page: msg.type === 'image' ? { t: +ev.timestamp || Date.now(), s: String(set.id || ''), x: +set.index || 0, u: key } : null };
    try {
      inp.media = await lineContent(env, msg.id);
      return await order(env, db, ev, who, inp);
    } catch (e) {
      console.error('group media', e && e.stack || e);
      if (msg.type === 'image') return groupHold(env, db, inp, who, 'บอทอ่านรูปไม่สำเร็จ (' + String(e && e.message || e).slice(0, 60) + ')');
      L.sus = 1; L.why = 'บอทฟังเสียงนี้ไม่สำเร็จ';
    }
  }
}
/* A group ticket the bot could not read: keep it in the app's ไม่แน่ใจ list with the photo/text, so nothing is lost. */
async function groupHold(env, db, input, who, why) {
  const id = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const now = Date.now();
  const bill = { customer: input.cust || '', items: [], tk: id, by: who, uid: input.group.key, from: 'line', status: 'draft', at: now, first: input.sentAt || now, group: input.group.gid, unsure: why,
    src: (input.kind === 'image' ? '📷 รูปตั๋ว' : input.kind === 'audio' ? '🎤 เสียงสั่งของ' : String(input.text || '').slice(0, 160)), orig: String(input.text || '').slice(0, 2000), origKind: input.kind || 'text', srcMsgs: [String(input.msgId || '')].filter(Boolean) };
  if (input.kind === 'image' && input.media) {
    bill.imgId = id; bill.imgKey = await editKey(env, 'img:' + id);
    if (input.page) bill.pgs = [{ i: id, k: bill.imgKey, n: 0, nm: '', ...input.page, ...(input.sum ? { sum: 1 } : {}) }];
    if (input.sum) { bill.sumT = input.sum.total; bill.sumN = input.sum.pages; }
    const small = input.media.body.byteLength < 700000;
    await db.set('srcImg/' + id, { msgId: String(input.msgId || ''), type: input.media.type, b64: small ? b64(input.media.body) : '', bytes: small ? b64len(input.media.body) : 0, at: now }).catch(() => {});
    pruneImgs(db).catch(() => {});
  }
  await db.set('inbox/' + id, bill);
  for (const m of bill.srcMsgs) await db.set('lineSrc/' + m, { draft: id, at: now }).catch(() => {});
  if (!input.force && !input.sum) await db.set('lineLast/' + input.group.key, { id, at: now }).catch(() => {});
  if (input.log) { input.log.st = 'bill'; input.log.draft = id; }
  return null;
}
/* "501", "No. 501", "501-A" (a number given out without internet keeps its letters) */
function docOf(s) { const m = String(s).toUpperCase().match(/(\d[\d\s]*)(?:-\s*([A-Z]{1,3})(?![A-Z]))?/); return m ? m[1].replace(/\s/g, '') + (m[2] ? '-' + m[2] : '') : ''; }
/* First line of a group photo's transcription: "ชนิด: ตั๋ว|บิลพิมพ์|ใบส่งของ|อื่นๆ". */
function imageKind(text) {
  const ls = String(text || '').split('\n');
  const m = (ls[0] || '').match(/^\s*ชนิด\s*[:：]\s*(.+)$/);
  if (!m) return { kind: ls.filter(l => /\d/.test(l)).length ? 'unknown' : 'other', text };
  const k = m[1].trim(), rest = ls.slice(1).join('\n').trim();
  if (/บิลพิมพ์/.test(k)) {
    const get = n => ((rest.match(new RegExp(n + '\\s*[:：]\\s*([^\\n]*)')) || [])[1] || '').trim();
    return { kind: 'printed', doc: docOf(get('เลขที่บิล')), customer: get('ลูกค้า'), by: get('คนส่ง'), total: +get('ยอด').replace(/[^\d.]/g, '') || 0 };
  }
  if (/ยอดรวม/.test(k)) {
    const s = sumPage(rest) || sumPage('ยอด ' + rest);
    return s ? { kind: 'sum', ...s } : { kind: rest ? 'unknown' : 'other', text: rest };
  }
  if (/ตั๋ว/.test(k)) return { kind: rest ? 'order' : 'other', text: rest };
  return { kind: 'other', slip: /ใบส่งของ/.test(k) };
}
/* A photo of a printed bill after delivery: find the bill and mark it delivered. The number alone is not enough (one digit misread is another
   customer's bill): the customer or the total must agree too. Anything else goes to a person, in the app's ออเดอร์ page. */
async function markDelivered(env, db, k, input, who) {
  const since = Date.now() - 7 * 864e5;
  const cat = await db.get('config/catalog').catch(() => null);
  const newest = l => l.sort((x, y) => (y.created || 0) - (x.created || 0))[0];
  const sum = b => k.total > 0 && Math.abs((+b.total || 0) - k.total) < 1, cust = b => !!k.customer && !!b.customer && sameCust(k.customer, b.customer, cat);
  let byDoc = [], b = null, why = '';
  if (k.doc) for (const d of [...new Set([/^\d+$/.test(k.doc) ? String(+k.doc) : k.doc, k.doc])]) { if (!byDoc.length) byDoc = (await db.query('bills', 'doc', 'EQUAL', d).catch(() => [])).filter(x => (x.created || 0) >= since && !x.void); }
  b = newest(byDoc.filter(sum));
  if (!b) {
    const name = k.customer && ((cat && findCust(k.customer, cat.official, cat.alias, cat.officialN).name) || k.customer);
    const mine = name ? (await db.query('bills', 'customer', 'EQUAL', name).catch(() => [])).filter(x => (x.created || 0) >= since && !x.void) : [];
    const exact = mine.filter(x => sum(x) && !x.deliveredAt), named = byDoc.filter(cust);
    // number + customer agree but not the total: fine (the bill was changed, or printed without prices) unless another bill of theirs has that very total
    if (named.length && !exact.length) b = newest(named);
    else if (!named.length && exact.length === 1) b = exact[0];
    else if (named.length || exact.length > 1) why = 'ลูกค้ารายนี้มีหลายบิลที่ใกล้เคียงกัน';
    else if (byDoc.length) why = `เลขบิล ${k.doc} ในแอปเป็นของ ${byDoc[0].customer || 'ลูกค้าไม่มีชื่อ'} ชื่อกับยอดไม่ตรงกับในรูป`;
  }
  const id = 'D' + Date.now().toString(36);
  const small = input.media && input.media.body.byteLength < 700000;
  if (input.media) { await db.set('srcImg/' + id, { msgId: String(input.msgId || ''), type: input.media.type, b64: small ? b64(input.media.body) : '', bytes: small ? b64len(input.media.body) : 0, at: Date.now() }).catch(() => {}); pruneImgs(db).catch(() => {}); }
  const imgKey = await editKey(env, 'img:' + id);
  const L = input.log || {};
  L.st = 'dlv'; L.ref = b ? b.id : ''; if (!b) L.why = why || 'ยังหาบิลในแอปที่ตรงกันไม่เจอ';
  if (!b) {
    // no bill in the app matches (e.g. printed from the old program, or the number was misread): keep it so the app can show it
    console.log('delivered: no bill', JSON.stringify(k));
    await db.set('dlvMiss/' + id, { at: Date.now(), doc: String(k.doc || ''), customer: String(k.customer || '').slice(0, 80), by: String(k.by || '').slice(0, 40), total: +k.total || 0, imgId: id, imgKey, postedBy: who, why }).catch(e => console.log('dlvMiss', e));
    return null;
  }
  await db.patch('bills/' + b.id, { deliveredAt: Date.now(), deliveredBy: String(k.by || '').slice(0, 40), deliveredImg: id, deliveredImgKey: imgKey, deliveredPostedBy: who }, ['deliveredAt', 'deliveredBy', 'deliveredImg', 'deliveredImgKey', 'deliveredPostedBy']);
  return null;
}
/* Same item names as a recent group draft that still lacks prices, and this message carries prices: it is the price reply. */
async function samePricedDraft(db, text, gid) {
  const lines = String(text).split('\n').map(l => l.trim()).filter(l => /\d/.test(l));
  const priced = lines.filter(l => (l.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || []).filter(n => +n >= 20).length >= 1 && (l.match(/\d+/g) || []).length >= 2);
  if (!priced.length) return null;
  const nm = s => norm(String(s).replace(/\d+(?:\.\d+)?/g, ' ').replace(new RegExp('(' + UNITS.map(u => u.replace('.', '\\.')).join('|') + '|หิ้ว|ลูก|โล|บาท|@)', 'g'), ' '));
  const names = lines.map(nm).filter(x => x.length >= 2);
  if (!names.length) return null;
  const since = Date.now() - 3 * 3600e3;
  const drafts = (await db.list('inbox')).filter(d => d.status === 'draft' && d.group === gid && (d.first || d.at || 0) >= since && (d.items || []).some(i => i.price === '' || i.price == null));
  let best = null, bestScore = 0;
  for (const d of drafts) {
    const dn = (d.items || []).map(i => nm(i.raw || i.name)).filter(Boolean);
    const hit = names.filter(n => dn.some(x => x.includes(n) || n.includes(x) || dice(x, n) >= 0.7)).length / names.length;
    if (hit >= 0.6 && (hit > bestScore || (hit === bestScore && (d.first || 0) > (best.first || 0)))) { best = d; bestScore = hit; }
  }
  return best ? best.id : null;
}
/* "<ลูกค้า> ส่งยัง": today's (or the latest) bill for that customer and where it is. */
async function statusReply(env, db, ev, t, cat) {
  const q = t.replace(STATUS_Q, '').replace(/^(บิล|ตั๋ว|ของ)\s*/, '').trim();
  if (custKey(q).length < 2) return null;
  const f = cat ? findCust(q, cat.official, cat.alias, cat.officialN) : { name: '' };
  const name = f.name || cleanCust(q);
  const since = Date.now() - 2 * 864e5;
  const bills = (await db.query('bills', 'customer', 'EQUAL', name).catch(() => [])).filter(b => (b.created || 0) >= since && !b.void).sort((a, b) => (b.created || 0) - (a.created || 0));
  const drafts = (await db.list('inbox').catch(() => [])).filter(d => d.status === 'draft' && sameCust(d.customer || '', name, cat) && d.customer);
  const hm = x => { const d = new Date(+x + 7 * 3600e3); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); };
  let out;
  if (bills.length) {
    const b = bills[0];
    out = `${name} บิล #${b.doc}: ` + (b.deliveredAt ? `ส่งแล้ว ${hm(b.deliveredAt)}${b.deliveredBy ? ' โดย ' + b.deliveredBy : ''}` : b.printedAt ? `พิมพ์แล้ว ${hm(b.printedAt)} ยังไม่มีรูปบิลส่งของ` : 'ลงบิลแล้ว ยังไม่ได้พิมพ์');
    if (bills.length > 1) out += `\n(2 วันนี้มี ${bills.length} บิล)`;
  } else if (drafts.length) out = `${name}: ได้รับตั๋วแล้ว ยังไม่ได้ลงบิล`;
  else if (f.name || bills.length) out = `${name}: ยังไม่มีบิลใน 2 วันนี้`;
  else return null; // not a customer we know: stay quiet
  return reply(env, ev.replyToken, [{ type: 'text', text: out }]);
}

/* ---------------- reading an order ---------------- */
/* พี่ต่าย's skewer orders: a line "7-5" means ไม้7 อ้วน 5 ลัง, and "6 -" with no number means none. */
// "6 - 2", "- 8 - 2" (dash = same as above), "ไม้ 7 - 2", or a slip copied as "6 | 2 | ลัง": size N, M ลัง
const MAI_LINE = /^\s*(?:\[(?:ก|✓)\]\s*)?(?:ไม้\s*|[-–—"]\s*)?(\d{1,2})\s*(?:[-–—.:]\s*(\d{0,3})|\|\s*(\d{1,3})\s*\|[^\n]*)\s*$/;
function maiLines(text) {
  const lines = String(text || '').split('\n');
  const hits = lines.filter(l => MAI_LINE.test(l)).length;
  // two or more "size - count" lines are skewers whoever the customer is; one is enough when ไม้/พี่ต่าย is written
  if (!(hits >= 2 || (hits && /พี่ต่าย|ไม้/.test(text)))) return text;
  // a lone price (100-3000) written beside the block ("230") is the price per ลัง of every size
  let price = 0;
  const out = lines.map((l, i) => {
    const m = l.match(MAI_LINE);
    if (m) { const n = +(m[2] || m[3] || 0); return n > 0 ? { mai: m[1], n } : null; }
    const pm = i > 0 && i < lines.length - 1 && lines.slice(i + 1).some(x => x.trim()) && l.match(/^\s*@?\s*(\d{3,4})\s*(?:บ\.?|บาท)?\s*$/);
    const near = [lines[i - 1], lines[i + 1]].some(x => x && MAI_LINE.test(x));
    if (pm && near && +pm[1] >= 100 && +pm[1] <= 3000) { price = +pm[1]; return null; }
    return l;
  }).filter(x => x !== null);
  return out.map(x => typeof x === 'string' ? x : `ไม้${x.mai} อ้วน ${x.n} ลัง${price ? ' @' + price : ''}`).join('\n');
}
async function order(env, db, ev, who, input) {
  // in the work group the bot never talks: drafts go to the app's ออเดอร์ list
  const G = input.group || null;
  const L = input.log || {}; // the note for ไลน์วันนี้
  const left = (why, sus = 1) => { L.st = 'skip'; L.why = why; L.sus = sus; return null; };
  const uid = G ? G.key : ev.source.userId;
  const say = msgs => G ? null : reply(env, ev.replyToken, msgs);
  const [cat, line] = await Promise.all([db.get('config/catalog'), db.get('config/line')]);
  L.cat = cat;
  const products = parseCatalog(cat && cat.list);
  const customers = (cat && cat.customers) || [];
  const byId = new Map(products.map(p => [p.id, p]));
  // Step 1: photos and voice become plain text first, so step 2 always reads the same kind of input.
  let text = input.text || '', heard = '';
  const rawText = String(input.text || '');
  if (input.media) {
    input.vocab = products.map(p => [p.name, ...p.aliases].join(' / ')).join('\n');
    input.people = customers.slice(0, 300).join(', ');
    heard = text = (await transcribe(env, input)).trim();
    if (G && input.kind === 'image' && !input.force) {
      // group photos: only order slips become drafts; a photo of a printed bill marks it delivered; anything else is ignored
      const k = imageKind(text);
      if (k.kind === 'printed') return markDelivered(env, db, k, input, who);
      const sum = k.kind === 'sum' ? k : k.kind === 'other' ? null : sumPage(k.text);
      if (sum) { input.sum = sum; return groupHold(env, db, input, who, 'หน้ายอดรวม ' + sum.total.toLocaleString('en-US') + ' บาท ยังไม่รู้ว่าเป็นของตั๋วไหน'); }
      if (k.kind === 'other') return left(k.slip ? 'บอทดูแล้วคิดว่าเป็นใบส่งของจากบริษัทอื่น' : 'บอทดูแล้วคิดว่าไม่ใช่รูปตั๋ว');
      if (k.kind === 'unknown') input.unsure = 'ไม่แน่ใจว่ารูปนี้เป็นตั๋ว';
      heard = text = k.text;
    }
    if (input.kind === 'audio') L.heard = text;
    if (G && input.kind === 'audio' && !input.force && !looksOrder(text)) return left(text ? 'บอทฟังแล้วคิดว่าไม่ใช่การสั่งของ' : 'บอทฟังเสียงนี้ไม่ออก', text ? null : 1); // a voice note that is just talk
    if (input.kind === 'image') { const w = warehouseOnly(text); heard = text = sizeWords(w.text); input.skipped = w.skipped; }
    if (!text && G && (input.kind === 'image' || input.force)) return groupHold(env, db, input, who, 'อ่านตัวหนังสือในรูปไม่ออก');
    if (!text) return say([{ type: 'text', text: input.kind === 'image' ? 'อ่านตัวหนังสือในรูปไม่ออก ลองถ่ายใหม่ให้ชัด ตรง ไม่เอียง หรือพิมพ์/พูดมาแทนได้' : 'ฟังเสียงไม่ออก ลองพูดใหม่ใกล้ๆ ไมค์ หรือพิมพ์มาแทนได้' }]);
  }
  text = bagSizes(maiLines(text), products);
  const readN = input.kind === 'image' ? slipLines(text) : 0;
  // A typed or spoken message right after a draft may be a correction of that draft ("อายิ500ไม่ใช่1000").
  let draft = null, draftId = null;
  // Replying (quote) to a draft's message always edits that draft, even when other orders came in after it.
  let quotedDraft = false;
  if (input.quoted) {
    const q = (await db.get('lineMsg/' + input.quoted).catch(() => null)) || (await db.get('lineSrc/' + input.quoted).catch(() => null));
    const d = q && q.draft ? await db.get('inbox/' + q.draft).catch(() => null) : null;
    if (d && d.status === 'draft') { draft = d; draftId = q.draft; quotedDraft = true; }
  }
  if (!draft && input.draftId) {
    const d = await db.get('inbox/' + input.draftId).catch(() => null);
    if (d && d.status === 'draft') { draft = d; draftId = input.draftId; quotedDraft = true; }
  }
  // in the group only a clear fix ("แก้" "ไม่ใช่" "เพิ่ม" ...) or a customer name sent right after goes onto the sender's last draft
  if (!draft && input.kind !== 'image' && (!G || EDIT_WORDS.test(text) || input.nameOnly)) {
    const last = await db.get('lineLast/' + uid).catch(() => null);
    if (last && last.id && Date.now() - (+last.at || 0) < 60 * 60 * 1000) {
      const d = await db.get('inbox/' + last.id).catch(() => null);
      if (d && d.status === 'draft') { draft = d; draftId = last.id; }
    }
  }
  // An order naming a different customer is a new bill, never a correction of the open draft (เจ๊แก้วกาแฟ must not join เจ้ฝน's draft).
  // A full order (2+ lines with numbers) is a new bill too unless it says it is a fix ("แก้" "ไม่ใช่" "เพิ่ม" ...), so many orders sent at once stay apart.
  if (draft && !quotedDraft && input.kind !== 'image') {
    const nc = orderCust(text, cat);
    const lines = String(text).split('\n').filter(l => /\d/.test(l)).length;
    if ((nc && !sameCust(nc, draft.customer, cat)) || (lines >= 2 && !EDIT_WORDS.test(text))) { draft = null; draftId = null; }
  }
  // Orders sent one item at a time ("รสดี 2 ลัง" … "อายิ 1 ลัง" … "เจ้ฝน"): a short message from the same person within 10 minutes
  // of their last ticket joins that ticket instead of starting a new bill, unless it names another customer.
  let joinTo = null, joinId = null;
  if (G && !draft && !input.quoted && input.kind !== 'image' && !input.nameOnly) {
    const last = await db.get('lineLast/' + uid).catch(() => null);
    if (last && last.id && Date.now() - (+last.at || 0) < 10 * 60 * 1000) {
      const d = await db.get('inbox/' + last.id).catch(() => null);
      const lines = String(text).split('\n').filter(l => /\d/.test(l)).length;
      const nc = orderCust(text, cat);
      const small = lines <= 2 || !(d && d.customer);
      if (d && d.status === 'draft' && d.group === G.gid && small && (!nc || !d.customer || sameCust(nc, d.customer, cat))) { joinTo = d; joinId = last.id; }
    }
  }
  // "ลูกค้า เจ๊หนิง" while a draft is open sets the customer straight away, no AI
  const cm = !G && draft && input.kind !== 'image' && text.match(/^\s*(?:ชื่อ)?ลูกค้า\s*(?:คือ|ชื่อ)?\s*[:=]?\s*([^\n]{1,60})\s*$/);
  if (cm) return setCustomer(env, db, ev, 'cs', draftId, cm[1].trim());
  if (!G && draft && input.kind === undefined) {
    const pairs = parseIsLines(text, draft.items);
    if (pairs) return nameItems(env, db, ev, who, pairs, draft, draftId, cat, products, line);
  }
  // Step 2: match the text against the shop's products (the draft's products always included).
  // the whole product list when it fits, so sound-alike words ("รอเรือ" = รสดี) can still be matched
  let list = products.length <= 1200 ? products.slice() : shortlist(products, text + (draft ? ' ' + draft.items.map(i => i.raw + ' ' + i.name).join(' ') : ''));
  if (draft) {
    const have = new Set(list.map(p => p.id));
    draft.items.forEach(i => { const p = i.pid && byId.get(i.pid); if (p && !have.has(p.id)) list.push(p); });
  }
  const hab = await habits(db, text, customers, draft, byId, cat).catch(e => { console.log('habits', e); return null; });
  if (hab) { const have = new Set(list.map(p => p.id)); hab.list.forEach(h => { if (!have.has(h.p.id)) list.push(h.p); }); }
  // prices only ("550 1060 1000") answering a ticket: put them on its lines in order, no AI
  const pf = quotedDraft && input.kind === undefined ? priceOnly(text, draft, input.loose) : null;
  if (pf && input.doubt) pf.forEach((i, k) => { const o = draft.items[k]; if (o.auto || +o.each !== +i.each || !(+o.price > 0)) i.pq = input.doubt; });
  const r = pf ? { mode: 'edit', customer: draft.customer || '', items: [] } : await gemini(env, { text, kind: input.kind, file: input.file, inline: input.inline, ocr: input.ocr, habits: hab, replied: quotedDraft, group: !!G && !input.force }, list, customers, draft);
  // a Reply to a ticket (or the same items re-sent with prices) is always a change of that ticket
  const isEdit = !!draft && (r.mode === 'edit' || (quotedDraft && !!G));
  const items0 = (r.items || []).filter(x => x && (x.id || x.said)).map(x => {
    const { p, see } = pickFor(products, byId, x, input, hab);
    return {
      pid: p ? p.id : null,
      see, name: p ? p.name : cleanName(see || '?'),
      raw: String(x.said || ''),
      qty: +x.qty || 1,
      unit: String(x.unit || (p && hab && (hab.list.find(h => h.p.id === p.id) || {}).unit) || (p && p.unit) || 'ลัง'),
      nou: !String(x.unit || '').trim(),
      each: calcOf(x) ? calcOf(x) : +x.each > 0 ? +x.each : '',
      price: calcOf(x) ? Math.round(calcOf(x) * (+x.qty || 1) * 100) / 100 : +x.total > 0 ? +x.total : (+x.each > 0 ? Math.round(+x.each * (+x.qty || 1) * 100) / 100 : ''),
      calc: calcOf(x) ? String(x.calc) : '',
    };
  });
  readTotals(items0, text);
  let items = pf ? pf : perUnit(fixItems(items0, text, draft, isEdit), text);
  for (const i of items) { if (i.see) i.raw = i.see; delete i.see; } // the corrected word is what the person sees and what gets learned
  await bagPick(db, items, products).catch(e => console.log('bags', e));
  try { fixUnits(items, products, text, hab); } catch (e) { console.log('units', e); }
  await unitByPrice(db, items, products, hab).catch(e => console.log('unitprice', e));
  for (const i of items) { delete i.nou; delete i.calc; delete i.grp; }
  await fillPrices(db, items, hab, draft).catch(e => console.log('prices', e));
  items.forEach(syncLine);
  const short = s => (s.length > 200 ? s.slice(0, 200) + '…' : s);
  // the AI says it is just talk and the words don't look like the shop's items: stay quiet, no draft
  if (G && !isEdit && !joinTo && !input.force && r.chat && input.kind !== 'image' && (input.maybe || (!items.some(i => i.pid) && !ORDER_UNIT.test(text)))) return left('บอทอ่านแล้วคิดว่าเป็นข้อความคุยกัน');
  if (G && !isEdit && input.maybe && !items.some(i => i.pid) && input.kind !== 'image') return left('ไม่เจอชื่อสินค้าที่รู้จักในข้อความนี้');
  if (joinTo && items.length) items = [...(joinTo.items || []), ...items];
  if (!items.length) {
    if (G && !isEdit && !input.maybe && (input.force || input.kind === 'image' || looksOrder(text))) return groupHold(env, db, { ...input, text: input.kind === 'image' ? '' : text }, who, 'อ่านรายการไม่ออก');
    if (G) return left('บอทอ่านรายการไม่ออก' + (isEdit ? ' ตั๋วเดิมยังไม่ถูกแก้' : ''));
    return say([{ type: 'text', text: 'อ่านรายการไม่ออก' + (heard ? `\nอ่าน/ได้ยินว่า: ${short(heard)}` : '') + '\nลองพิมพ์หรือพูดใหม่ เช่น เจ๊หนิง อายิ500 2 ลัง' }]);
  }
  const msgs = [];
  if (input.skipped && input.skipped.length) msgs.push({ type: 'text', text: `ลงเฉพาะบรรทัดที่มี ก (ของโกดัง) ${items.length} รายการ\nไม่ลง ${input.skipped.length} บรรทัด (ของหน้าร้าน): ${input.skipped.join(', ').slice(0, 400)}\nถ้าขาดบรรทัดไหน กด ✏️ แก้บิลนี้ เพิ่มได้` });
  if (isEdit) {
    // Remember corrections: the words they wrote now mean the product they corrected it to.
    const learned = await learnAliases(db, cat, products, draft.items, items).catch(e => { console.log('learn', e); return []; });
    if (learned.length) msgs.push({ type: 'text', text: 'จำแล้ว: ' + learned.map(x => `"${x.raw}" = ${x.name}`).join(', ') + '\nครั้งหน้าจะเลือกให้ถูกเอง' });
    await db.del('inbox/' + draftId).catch(() => {});
  }
  const id = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let guess = String(r.customer || '').trim();
  // only a name that is really in the message (photo text included); never one picked from old customers
  if (guess && !(isEdit && draft && guess === draft.customer) && !mentioned(guess, text)) guess = '';
  const said = cleanCust((isEdit && String(r.rename || '').trim()) || guess || (isEdit ? draft.customer || '' : ''));
  // the shop's name for this customer ("เจ๊ฝน" -> "เจ้ฝนลูกชิ้น") when exactly one fits
  const fc = findCust(said, cat && cat.official, cat && cat.alias, cat && cat.officialN);
  const customer = fc.name || said || (joinTo && joinTo.customer) || input.cust || '';
  // ticket id: stays the same when the draft is replaced by an edited one, and goes onto the bill
  const tk = isEdit && draft ? draft.tk || draftId : joinTo ? joinTo.tk || joinId : id;
  const bill = { customer, items, tk, by: G && isEdit && draft && draft.by ? draft.by : who, uid, from: 'line', status: 'draft', heard: input.kind === 'audio' ? short(heard) : '', at: Date.now(),
    src: isEdit && draft && draft.src ? draft.src : (input.kind === 'image' ? '📷 ' : input.kind === 'audio' ? '🎤 ' : '') + short(String(input.kind === 'audio' ? heard : text || '')).slice(0, 160),
    first: isEdit && draft ? (draft.first || draft.at || Date.now()) : input.sentAt || Date.now(), urgent: !!(isEdit && draft && draft.urgent),
    // the original order, shown on top of the editor so nobody has to remember it
    // exactly what was sent, never rewritten: the photo itself (imgId) or the text as typed, plus every Reply / fix after it
    orig: isEdit && draft && input.kind !== 'image' ? addOrig(draft.orig, who, input.kind === 'audio' ? '🎤 ' + heard : rawText) : input.kind === 'image' ? '' : String(input.kind === 'audio' ? heard : rawText).slice(0, 2000),
    origKind: isEdit && draft && draft.origKind && input.kind !== 'image' ? draft.origKind : (input.kind || 'text') };
  // the name was worked out from a short or misspelled one: the app shows what was written, with a way to change it
  const as = fc.guess ? said : isEdit && draft && draft.custAs && draft.customer === customer ? draft.custAs : '';
  if (as && as !== customer) bill.custAs = as;
  if (input.skipped && input.skipped.length) bill.skipped = input.skipped.slice(0, 40); // shown in the app: lines left off as front-shop (no ก)
  if (input.weak || (isEdit && draft && draft.weak)) bill.weak = 1; // read by the small backup model: the app asks to check every line
  if (input.readBy) bill.readBy = input.readBy;
  if (readN) bill.readN = readN; else if (isEdit && draft && draft.readN && items.length >= draft.items.length) bill.readN = draft.readN;
  if (isEdit && draft && draft.imgId) { bill.imgId = draft.imgId; bill.imgKey = draft.imgKey; }
  // a ticket on several photos stays one through edits and added messages
  const from = isEdit ? draft : joinTo;
  if (from) { for (const k of ['pgs', 'tks', 'sumT', 'sumN']) if (from[k]) bill[k] = from[k]; if (from.pgs) bill.items = keepPages(bill.items, from.items || []); }
  if (joinTo) {
    // one bill from several messages: keep the first message's time, photo and text, add this message below it
    bill.first = joinTo.first || joinTo.at || bill.first; bill.urgent = !!joinTo.urgent; bill.src = joinTo.src || bill.src; bill.by = joinTo.by || who;
    bill.orig = addOrig(joinTo.orig || (joinTo.imgId ? '' : joinTo.src), who, input.kind === 'audio' ? '🎤 ' + heard : rawText);
    bill.origKind = joinTo.origKind || bill.origKind; bill.parts = (+joinTo.parts || 1) + 1;
    if (joinTo.imgId) { bill.imgId = joinTo.imgId; bill.imgKey = joinTo.imgKey; }
    if (joinTo.clip && !bill.clip) bill.clip = joinTo.clip;
    await db.del('inbox/' + joinId).catch(() => {});
  }
  if (input.kind === 'image' && input.media) {
    bill.imgId = id; bill.imgKey = await editKey(env, 'img:' + id);
    if (input.page) { bill.pgs = [{ i: id, k: bill.imgKey, n: readN, nm: customer, ...input.page }]; bill.items = items.map(i => ({ ...i, pg: id })); }
    const small = input.media.body.byteLength < 700000;
    await db.set('srcImg/' + id, { msgId: String(input.msgId || ''), type: input.media.type, b64: small ? b64(input.media.body) : '', bytes: small ? b64len(input.media.body) : 0, at: Date.now() }).catch(e => console.log('srcImg', e));
    pruneImgs(db).catch(() => {});
  }
  if (input.kind === 'audio') bill.clip = id + '_v';
  else if (isEdit && draft.clip) bill.clip = draft.clip;
  if (G) {
    bill.group = G.gid;
    // not sure it is an order, or most lines unknown: the app lists it under "ไม่แน่ใจ" (open = make the bill, ลบ = not a bill)
    const unknown = items.filter(i => !i.pid).length;
    const why = input.unsure || (unknown * 2 >= items.length ? `ไม่รู้จักสินค้า ${unknown} จาก ${items.length} รายการ` : '');
    if (why && !(isEdit && draft && !draft.unsure)) bill.unsure = why;
    if (isEdit && draft && draft.srcMsgs) bill.srcMsgs = draft.srcMsgs;
    if (joinTo && joinTo.srcMsgs) bill.srcMsgs = joinTo.srcMsgs;
    if (joinTo && joinTo.unsure && !why) delete bill.unsure;
    if (input.maybe && !bill.unsure) bill.unsure = 'อาจเป็นข้อความคุยกัน ไม่ใช่ออเดอร์';
  }
  await db.set('inbox/' + id, bill);
  if (!input.force) await db.set('lineLast/' + uid, { id, at: Date.now() }).catch(() => {});
  L.st = 'bill'; L.draft = tk;
  // keep the voice (LINE m4a is small) to pair with the confirmed bill later
  if (input.kind === 'audio' && input.media && input.media.body.byteLength < 700000) {
    await db.set('voiceClips/' + bill.clip, { audio: b64(input.media.body), mime: input.media.type, heard, final: '', bill: id, bytes: b64len(input.media.body), at: Date.now(), from: 'line' }).catch(e => console.log('clip', e));
  }
  if (G) {
    // a later Reply (quote) to the original message, or to an earlier one of the same bill, finds this draft
    const ids = [...new Set([...(bill.srcMsgs || []), String(input.msgId || '')].filter(Boolean))].slice(-10);
    for (const m of ids) await db.set('lineSrc/' + m, { draft: id, at: Date.now() }).catch(() => {});
    if (ids.length) await db.patch('inbox/' + id, { srcMsgs: ids }, ['srcMsgs']).catch(() => {});
    return null;
  }
  msgs.unshift(await billFlex(id, bill, (line && line.shop) || '', isEdit, env));
  const sent = await reply(env, ev.replyToken, msgs);
  // remember which LINE message shows this draft, so a reply quoting it edits this one
  const mid = sent && sent.sentMessages && sent.sentMessages[0] && sent.sentMessages[0].id;
  if (mid) await db.set('lineMsg/' + mid, { draft: id, at: Date.now() }).catch(() => {});
  return sent;
}

// "รสดีหมู105บ" must not become "รสดีหมู63บ.": if both name a size and no number matches, it is not this product.
function sizeOk(said, p) {
  const nums = t => (norm(t).match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(n => n >= 10);
  if (p.aliases.some(a => norm(a) === norm(said))) return true;
  const a = nums(said), b = nums(p.name);
  if (!a.length || !b.length) return true;
  return a.some(n => b.includes(n));
}

// "20*76" written after the unit = price of ONE unit (20 kg x 76/kg); "2กะสอบ185*8" = 2 x (185x8) (user, 2026-12-21)
function calcOf(x) {
  const m = String(x.calc || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/);
  return m ? Math.round(+m[1] * +m[2] * 100) / 100 : 0;
}
// an unmatched name should not carry its quantity, unit and price ("ช้อนไก่คู่สีขาวสามหิ้ว380")
function cleanName(s) {
  const n = '(?:\\d+|หนึ่ง|สอง|สาม|สี่|ห้า|หก|เจ็ด|แปด|เก้า|สิบ)';
  const u = '(?:' + [...UNITS.filter(x => x !== 'กก.'), 'หิ้ว', 'ลูก', 'ตัว', 'อัน', 'แพ็ก', 'กะสอบ'].map(x => x.replace('.', '\\.')).join('|') + ')';
  const t = s.replace(new RegExp('\\s*' + n + '\\s*' + u + '\\s*[@=]?\\s*[\\d.,*x×]*\\s*$'), '').trim();
  return t || s;
}

// Code checks after the AI, because it is not reliable with arithmetic or with leaving other lines alone.
function fixItems(items, text, draft, isEdit) {
  const lines = String(text).split(/\n+/).map(l => l.trim()).filter(Boolean);
  const F = /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(?:บาท|ราคา|บ\.?)?\s*$/;
  const formulas = lines.map(l => { const m = l.replace(/,/g, '').match(F); return m ? { line: l.slice(0, m.index), total: Math.round(+m[1] * +m[2] * 100) / 100, a: +m[1], b: +m[2] } : null; }).filter(Boolean);
  const about = (it, t) => (it.raw && mentioned(it.raw, t)) || (it.name && mentioned(it.name, t));
  const old = isEdit && draft ? draft.items : [];
  const out = items.map(it => {
    const o = old.find(b => norm(b.raw) === norm(it.raw) || (b.pid && b.pid === it.pid));
    // an edit only changes the lines it talks about
    if (o && !about(o, text)) return { ...o };
    const f = !it.grp && formulas.find(f => about(it, f.line) || (isEdit && o && about(o, f.line)));
    const n = { ...it };
    if (f) { if (n.qty === f.a || n.qty === f.b || n.qty > 200) n.qty = o ? o.qty : 1; n.each = f.total; n.price = Math.round(f.total * (+n.qty || 1) * 100) / 100; } // A*B = ONE unit's price
    if (n.qty >= 100 && !n.price && !n.each && !o) { n.each = n.qty; n.qty = 1; n.price = n.each; } // a price read as the quantity
    if (n.qty > 200) n.qty = o ? o.qty : 1; // a quantity that big is a price read as a quantity
    // only the amount was changed: a price filled in from memory is still from memory
    if (o && o.auto && +n.each === +o.each && n.unit === o.unit && !(String(text).replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || []).some(x => +x === +o.each)) { n.auto = o.auto; if (o.aat) n.aat = o.aat; }
    return n;
  });
  if (isEdit && !/ลบ|เอาออก|ไม่เอา|ยกเลิก/.test(text)) {
    for (const o of old) if (!about(o, text) && !out.some(n => norm(n.raw) === norm(o.raw))) out.push({ ...o });
  }
  return out;
}

// "เผ่ากลางมันคือพริกเผากลางน้ำไทย" (one or more lines): name the product for a red line, without the AI.
// "เผ่ากลางมันคือพริกเผากลางน้ำไทย น้ำใสมันคือฟ้าไทยน้ำใส ..." (lines or one run-on line): pairs of draft line -> product.
function parseIsLines(text, items) {
  let t = ' ' + String(text) + ' ';
  t = t.replace(/ส่วน|แล้วก็มี|แล้วก็|แล้ว|และ/g, '\n').replace(/ไม่ใช่/g, ' ').replace(/(ครับ|ค่ะ|คับ|นะ|อะ|อ่ะ)(?=\s|$)/g, ' ');
  const segs = t.split(/\s*(?:มัน|อัน)?\s*(?:ก็)?\s*(?:คือ|หมายถึง|=)\s*/);
  if (segs.length < 2) return null;
  const score = x => Math.max(0, ...items.map(i => Math.max(dice(x, i.raw || ''), i.raw && mentioned(x, i.raw) ? 0.8 : 0)));
  const pairs = [];
  let x = segs[0].split('\n').map(s => s.trim()).filter(Boolean).pop() || '';
  for (let n = 1; n < segs.length; n++) {
    const seg = segs[n];
    let y = seg, nx = '';
    if (n < segs.length - 1) {
      const lines = seg.split('\n').map(s => s.trim()).filter(Boolean);
      if (lines.length > 1) { y = lines[0]; nx = lines[lines.length - 1]; }
      else {
        const s = seg.trim(); let best = -1;
        for (let k = 2; k <= s.length - 2; k++) { const sc = score(s.slice(k)); if (sc > best + 0.001) { best = sc; y = s.slice(0, k); nx = s.slice(k); } }
      }
    } else y = seg.split('\n').map(s => s.trim()).filter(Boolean)[0] || '';
    if (x.trim() && y.trim()) pairs.push({ x: x.trim(), y: y.trim() });
    x = nx;
  }
  return pairs.length ? pairs : null;
}
function dice(a, b) {
  const A = grams(norm(a)), B = grams(norm(b));
  const S = new Map(); B.forEach(g => S.set(g, (S.get(g) || 0) + 1));
  let c = 0; A.forEach(g => { const n = S.get(g); if (n) { c++; S.set(g, n - 1); } });
  return (2 * c) / (A.length + B.length);
}
// how much of the product's name (sizes left out) is in what they typed
function cover(name, y) {
  const n = norm(name).replace(/\d+(?:\.\d+)?(?:ml|l|g|kg|บ)?/g, '');
  if (n.length < 4) return 0;
  const T = new Set(grams(norm(y)));
  const g = grams(n);
  return g.filter(x => T.has(x)).length / g.length;
}
function rankProducts(products, y, not) {
  return products.map(p => {
    let s = 0;
    const al = p.aliases.filter(a => !not || norm(a) !== norm(not)); // the nickname being corrected does not count
    [p.name, ...al].forEach((c, k) => {
      const w = k ? 0.9 : 1;
      const lc = norm(c).length, ly = Math.max(1, norm(y).length);
      if (ly >= 3 && norm(c).includes(norm(y))) s = Math.max(s, w * (0.9 + 0.1 * ly / Math.max(ly, lc)));
      s = Math.max(s, w * dice(y, c), w * cover(c, y) * Math.min(1, Math.sqrt(lc / ly)), w * cover(y, c) * Math.min(1, Math.sqrt(ly / Math.max(1, lc))), norm(c) === norm(y) ? 2 : 0);
    });
    if (!sizeOk(y, p)) s *= 0.5;
    return [s, p];
  }).sort((a, b) => b[0] - a[0]);
}
async function nameItems(env, db, ev, who, pairs, draft, draftId, cat, products, line) {
  const uid = ev.source.userId;
  const items = draft.items.map(i => ({ ...i }));
  const done = [], ask = [];
  for (const { x, y } of pairs) {
    const sc = i => Math.max(dice(x, i.raw || ''), i.raw && mentioned(x, i.raw) ? 0.8 : 0, 0.7 * dice(x, i.name || ''));
    const top = Math.max(0, ...items.map(sc));
    const targets = top >= 0.5 ? items.filter(i => sc(i) >= top - 0.001) : [];
    if (!targets.length) { ask.push({ x, y, none: true }); continue; }
    const ranked = rankProducts(products, y, x);
    const [s1, p1] = ranked[0] || [0, null];
    const s2 = ranked[1] ? ranked[1][0] : 0;
    if (p1 && (s1 >= 2 || (s1 >= 0.7 && s1 - s2 >= 0.08))) {
      targets.forEach(t => { t.pid = p1.id; t.name = p1.name; });
      done.push({ x, p: p1 });
    } else ask.push({ x, y, cands: ranked.slice(0, 8).filter(r => r[0] > 0.35).map(r => r[1]) });
  }
  const msgs = [];
  if (done.length) {
    const learned = await learnAliases(db, cat, products, draft.items, items).catch(e => { console.log('learn', e); return []; });
    await db.del('inbox/' + draftId).catch(() => {});
    const id = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const bill = { ...draft, items, at: Date.now() };
    await db.set('inbox/' + id, bill);
    await db.set('lineLast/' + uid, { id, at: Date.now() }).catch(() => {});
    msgs.push(await billFlex(id, bill, (line && line.shop) || '', true, env));
    msgs.push({ type: 'text', text: 'จำแล้ว: ' + (learned.length ? learned.map(l => `"${l.raw}" = ${l.name}`) : done.map(d => `"${d.x}" = ${d.p.name}`)).join('\n') + '\nครั้งหน้าจะเลือกให้ถูกเอง' });
  }
  for (const a of ask.slice(0, 2)) {
    if (a.none) { msgs.push({ type: 'text', text: `ไม่เจอ "${a.x}" ในบิลร่าง ลองพิมพ์ชื่อให้ตรงกับในบิล` }); continue; }
    const m = { type: 'text', text: a.cands.length ? `หา "${a.y}" ไม่เจอตรงๆ ในรายการสินค้า ใช่ตัวไหนครับ (กดเลือกด้านล่าง)` : `หา "${a.y}" ไม่เจอในรายการสินค้า ลองพิมพ์ชื่อตามที่อยู่ในแอป หน้าสินค้า` };
    if (a.cands.length) m.quickReply = { items: a.cands.map(p => ({ type: 'action', action: { type: 'message', label: p.name.slice(0, 20), text: `${a.x} คือ ${p.name}`.slice(0, 300) } })) };
    msgs.push(m);
  }
  return reply(env, ev.replyToken, msgs.slice(0, 5));
}

/* Plastic bag sizes: "8x16" is often written with an x that looks like 8 or a circle, so a slip line "8816 1 ลูก" reads as
   a number. When "8*16" is a size the shop sells and the line is sold by ลูก/มัด/พับ/โล, write it back as "8*16". */
const BAG_UNIT = /(ลูก|มัด|พับ|โล|ถุง|แพ็ค|แพค|ห่อ)/;
function sizeSet(products) {
  const set = new Set();
  for (const p of products) { const m = String(p.name).match(/^\s*(\d{1,2})\s*[*x×]\s*(\d{1,2})/i); if (m) set.add(+m[1] + '*' + +m[2]); }
  return set;
}
function bagSizes(text, products) {
  const sizes = sizeSet(products); if (!sizes.size) return text;
  return String(text || '').split('\n').map(l => {
    const m = l.match(/^(\s*(?:\[(?:ก|✓)\]\s*)?)(\d{3,5})(?=\s|$)(.*)$/);
    if (!m || !BAG_UNIT.test(m[3])) return l;
    const d = m[2];
    const cands = [];
    for (let i = 1; i <= 2; i++) for (const gap of [0, 1]) {
      const a = d.slice(0, i), b = d.slice(i + gap);
      if (gap && !/[08]/.test(d[i])) continue; // the x read as 8 or 0
      if (b.length >= 1 && b.length <= 2 && sizes.has(+a + '*' + +b)) cands.push(+a + '*' + +b);
    }
    const u = [...new Set(cands)];
    return u.length === 1 ? m[1] + u[0] + m[3] : l;
  }).join('\n');
}
/* "8*16 1 ลูก 12*165" names only the size: many bag brands share it. The written price (1,980) picks the brand whose usual
   price for that unit matches (8*16เด็ก = 1,980/ลูก). A product outside that size family is never kept. */
async function bagPick(db, items, products) {
  const fam = items.filter(i => /^\s*\d{1,2}\s*\*\s*\d{1,2}/.test(i.raw || ''));
  if (!fam.length) return;
  const lp = (await db.get('config/lastPrices').catch(() => null)) || {};
  for (const i of fam) {
    const size = (i.raw.match(/^\s*(\d{1,2})\s*\*\s*(\d{1,2})/) || []).slice(1).map(Number).join('*');
    const rest = norm(i.raw.replace(/^\s*\d{1,2}\s*\*\s*\d{1,2}/, ''));
    const sizeOf = p => { const m = String(p.name).match(/^\s*(\d{1,2})\s*[*x×]\s*(\d{1,2})/i); return m ? +m[1] + '*' + +m[2] : ''; };
    let cands = products.filter(p => sizeOf(p) === size);
    if (rest.length >= 2) { const r = cands.filter(p => norm(p.name).includes(rest) || p.aliases.some(a => norm(a).includes(rest))); if (r.length) cands = r; }
    if (!cands.length) continue;
    const cur = cands.find(p => p.id === i.pid);
    const e = +i.each > 0 ? +i.each : +i.price > 0 ? +i.price / (+i.qty || 1) : 0;
    const unitsOf = p => [p.unit, ...String(p.units || '').split('/').map(x => x.split('=')[0])].filter(Boolean);
    let pick = null;
    if (e > 0) {
      const hits = cands.filter(p => { const g = lp[ukey(p.id, i.unit)] || unitsOf(p).map(u => lp[ukey(p.id, u)] && { ...lp[ukey(p.id, u)], unit: u }).find(x => x && Math.abs(+x.u - e) <= e * 0.015); return g && Math.abs(+g.u - e) <= e * 0.015; });
      if (hits.length === 1) pick = hits[0];
    }
    if (!pick && cur) continue;
    if (!pick && cands.length === 1) pick = cands[0];
    if (pick) {
      i.pid = pick.id; i.name = pick.name;
      const us = unitsOf(pick);
      if (!us.includes(i.unit)) { const u = us.find(u => lp[ukey(pick.id, u)] && e > 0 && Math.abs(+lp[ukey(pick.id, u)].u - e) <= e * 0.015) || us.find(u => u === 'ลูก') || i.unit; i.unit = u; }
    } else { i.pid = null; i.name = cleanName(i.raw); } // several brands, price does not tell: leave it red to choose
  }
}
/* The unit must be one the product really has (from the old program: อายิ = ลัง/แพ็ค/ห่อ, ถุง 8*16 = ลูก/มัด/พับ/โล).
   A unit that is not: the product's unit written on that line (with everyday words: ถุง/ซอง = ห่อ, แพค = แพ็ค, ล = ลัง, กิโล = โล),
   else what this customer usually takes, else the product's usual unit. */
const UNIT_SAY = { 'ถุง': ['ห่อ', 'ซอง', 'แพ็ค'], 'ซอง': ['ห่อ', 'ซอง'], 'ห่อ': ['ห่อ', 'ซอง', 'ถุง'], 'แพค': ['แพ็ค'], 'แพ็ก': ['แพ็ค'], 'ล': ['ลัง'], 'ลัง': ['ลัง'],
  'กิโล': ['โล', 'กก.'], 'โล': ['โล', 'กก.'], 'กก.': ['กก.', 'โล'], 'กก': ['กก.', 'โล'], 'ลูก': ['ลูก', 'กระสอบ'], 'กระสอบ': ['กระสอบ', 'ลูก'], 'กะสอบ': ['กระสอบ', 'ลูก'], 'กระสอบ.': ['กระสอบ', 'ลูก'], 'กล่อง': ['กล่อง', 'ลัง'], 'ห': ['ห่อ', 'หิ้ว'], 'หิ้ว': ['หิ้ว'], 'แผง': ['แผง'], 'โหล': ['โหล'] };
function unitsOfP(p) { return [...new Set([p.unit, ...String(p.units || '').split('/').map(x => x.split('=')[0])].filter(Boolean))]; }
function fixUnits(items, products, text, hab) {
  const byId = new Map(products.map(p => [p.id, p]));
  const lines = String(text || '').split('\n');
  for (const i of items) {
    const p = i.pid && byId.get(i.pid); if (!p) continue;
    const us = unitsOfP(p); if (!us.length || us.includes(i.unit)) continue;
    // a unit the product has, written on the same line ("8*16 1 ลูก 12*165")
    const r = norm(i.raw || ''); const line = r.length >= 2 ? lines.find(l => norm(l).includes(r)) : '';
    // the AI's word was really written ("อายิ 2 ถุง" = 2 ห่อ); a unit it made up does not count
    const said = UNIT_SAY[i.unit] && (!line || line.includes(i.unit)) ? UNIT_SAY[i.unit].find(u => us.includes(u)) : '';
    if (said) { i.unit = said; continue; }
    const onLine = line ? us.find(u => new RegExp('\\d\\s*' + u.replace('.', '\\.') + '|' + u.replace('.', '\\.') + '\\s*\\d').test(line)) || Object.keys(UNIT_SAY).map(k => new RegExp('\\d\\s*' + k.replace('.', '\\.') + '(?![ก-ฮ])').test(line) ? UNIT_SAY[k].find(u => us.includes(u)) : '').find(Boolean) : '';
    const h = hab && hab.list.find(x => x.p.id === p.id);
    i.unit = onLine || (h && us.includes(h.unit) ? h.unit : '') || p.unit || us[0];
  }
}
/* No unit written but a price ("อายิโล 1 2280"): the unit whose known price is closest (this customer's, the shop's last, or the
   product's list price) wins, so 2,280 is 1 ลัง, not 1 แพ็ค. */
async function unitByPrice(db, items, products, hab) {
  const todo = items.filter(i => i.nou && i.pid && (+i.each > 0 || +i.price > 0));
  if (!todo.length) return;
  const byId = new Map(products.map(p => [p.id, p]));
  const lp = (await db.get('config/lastPrices').catch(() => null)) || {};
  const its = (hab && hab.prices && hab.prices.items) || {};
  for (const i of todo) {
    const p = byId.get(i.pid); if (!p) continue;
    const e = +i.each > 0 ? +i.each : +i.price / (+i.qty || 1);
    let best = '', bd = 1e9;
    for (const part of String(p.units || '').split('/')) {
      const [u, rest] = part.split('='); if (!u) continue;
      const list = +String(rest || '').split('@')[1] || 0;
      const c = its[ikey(p.id) + '~' + u], g = lp[ukey(p.id, u)];
      for (const k of [c && +c.u, g && +g.u, list]) if (k > 0) { const d = Math.abs(Math.log(e / k)); if (d < bd) { bd = d; best = u; } }
    }
    if (best && bd <= Math.log(1.35)) i.unit = best;
  }
}
/* A name or nickname written exactly as one product (or a taught alias) wins over the AI's guess. */
/* The product for one line the AI returned, and the word it stands for. Photos have a second word (see) read while looking at the
   picture again, and must pass trust(); typed and spoken orders keep the AI's pick as before. */
function pickFor(products, byId, x, input, hab) {
  const said = String(x.said || ''), photo = input.kind === 'image' && !!input.file;
  const see = photo ? sizeWord(String(x.see || '').trim()) || said : said;
  const exact = exactPick(products, see);
  let p = exact || (x.id && byId.get(String(x.id))) || null;
  if (p && !sizeOk(see, p)) p = null; // wrong size: leave it red rather than guess
  if (p && photo && !exact && !trust(p, { see, said, sure: x.sure, usual: !!(hab && hab.list.some(h => h.p.id === p.id)) })) p = null;
  return { p, see };
}
function exactPick(products, said) {
  const n = norm(said); if (n.length < 2) return null;
  const hit = products.filter(p => norm(p.name) === n || p.aliases.some(a => norm(a) === n));
  return hit.length === 1 ? hit[0] : null;
}
/* What this customer usually buys (from their past bills), so "น้ำปลา" for เจ๊หนิง means the น้ำปลา she always takes. */
async function habits(db, text, customers, draft, byId, cat) {
  let c = draft && draft.customer;
  if (!c && cat) { const ls = String(text).split('\n').map(x => x.trim()).filter(Boolean); for (const l of [ls[0], ls[ls.length - 1]]) { const f = l && !/\d\s*(ลัง|แพ็ค|ห่อ|มัด|ลูก|โล|กล่อง|ขวด)/.test(l) ? findCust(l, cat.official, cat.alias, cat.officialN) : null; if (f && f.name) { c = f.name; break; } } }
  if (!c) {
    const t = norm(text);
    const hits = customers.filter(x => norm(x).length >= 2 && (t.includes(norm(x)) || (norm(x).length >= 4 && mentioned(x, String(text).split('\n')[0] + ' ' + String(text).split('\n').slice(-1)[0]))));
    c = hits.sort((a, b) => norm(b).length - norm(a).length)[0];
  }
  if (!c) return null;
  const [bills, pd] = await Promise.all([db.query('bills', 'customer', 'EQUAL', c, ['items', 'created', 'void']), db.get('prices/' + ckey(c)).catch(() => null)]);
  const m = new Map();
  for (const t of (pd && Array.isArray(pd.top) ? pd.top : [])) {
    const p = t && t.p && byId.get(t.p); if (!p) continue;
    m.set(p.id, { p, n: +t.n || 1, units: new Map([[t.u || '', +t.n || 1]]), said: new Set() });
  }
  for (const b of bills) if (!b.void) for (const i of b.items || []) {
    const p = i.pid && byId.get(i.pid); if (!p) continue;
    const h = m.get(p.id) || { p, n: 0, units: new Map(), said: new Set() };
    h.n++; h.units.set(i.unit || '', (h.units.get(i.unit || '') || 0) + 1); if (i.raw) h.said.add(i.raw);
    m.set(p.id, h);
  }
  const list = [...m.values()].sort((a, b) => b.n - a.n).slice(0, 40).map(h => ({ p: h.p, n: h.n, unit: [...h.units].sort((a, b) => b[1] - a[1])[0][0], said: [...h.said].slice(0, 3) }));
  return list.length ? { customer: c, bills: bills.length + (+(pd && pd.bills) || 0), list, prices: pd } : null;
}
/* One customer, many names: "เจ๊ฝน" = "เจ้ฝนลูกชิ้น", "331" = "ร้าน331". Tone marks and spaces don't count, เจ๊/เจ้/เจ are the same.
   Returns {name, list}: name set when exactly one known customer fits (or a taught nickname), list = the candidates. */
const EDIT_WORDS = /(^|\n)\s*(แก้|เพิ่ม|ลบ|เอาออก|ไม่เอา|เปลี่ยน)|ไม่ใช่|ผิด/; // a fix, not a new order ("โกดังเพิ่ม" in an order does not count)
/* "น้องครีมมาเอาที่โกดัง" -> "น้องครีม": how the goods go out is not part of the name. */
function cleanCust(s) { return String(s || '').replace(/\s*(?:มา)?(?:เอา|รับ)(?:ของ)?\s*(?:ที่|เอง)?\s*(?:โกดัง|หน้าร้าน|ร้าน|เอง)?\s*$/, '').replace(/\s*(?:ค่ะ|คะ|ครับ|นะ|จ้า)\s*$/, '').trim() || String(s || '').trim(); }
/* Same customer key as the app (prices/{key}): FNV hash of the app's normalised name. */
const ckey = c => 'c' + hkey(c);
const ikey = pid => 'p' + String(pid).replace(/[^A-Za-z0-9_-]/g, '');
const ukey = (pid, u) => String(pid).replace(/^p/, '') + '|' + (u || '');
/* No price written: use this customer's last price for the same product and unit, or the shop's latest price when that is old or missing. */
async function fillPrices(db, items, hab, draft) {
  const need = items.filter(i => i.pid && (i.price === '' || i.price == null) && !(+i.each > 0));
  const typed = items.filter(i => i.pid && !i.auto && (+i.each > 0 || +i.price > 0));
  if (!need.length && !typed.length) return;
  let pd = hab && hab.prices;
  if (!pd && draft && draft.customer) pd = await db.get('prices/' + ckey(draft.customer)).catch(() => null);
  const lp = (await db.get('config/lastPrices').catch(() => null)) || {};
  for (const i of need) {
    const its = (pd && pd.items) || {};
    const a = its[ikey(i.pid) + '~' + (i.unit || '')] || (its[ikey(i.pid)] && its[ikey(i.pid)].unit === i.unit ? its[ikey(i.pid)] : null);
    const g = lp[ukey(i.pid, i.unit)];
    const pick = pickPrice(a, g, Date.now());
    if (!pick) continue;
    i.each = pick.u; i.price = Math.round(i.each * (+i.qty || 1) * 100) / 100; i.auto = pick.from; i.aat = pick.at; // aat: the day this price was said
    if (pick.newer) i.more = pick.newer; else delete i.more;
  }
  // A written price far from what this product usually costs ("280" when it is 2,280) gets a warning, not a silent change.
  for (const i of typed) {
    const its = (pd && pd.items) || {};
    const a = its[ikey(i.pid) + '~' + (i.unit || '')] || (its[ikey(i.pid)] && its[ikey(i.pid)].unit === i.unit ? its[ikey(i.pid)] : null);
    const g = lp[ukey(i.pid, i.unit)];
    const known = a && +a.u > 0 && Date.now() - (+a.at || 0) < 180 * 864e5 ? +a.u : g && +g.u > 0 ? +g.u : 0;
    const e = +i.each > 0 ? +i.each : +i.price / (+i.qty || 1);
    delete i.warn;
    // "แป้งว่าว 20 295": 295 is the usual price per ลัง, not the line total
    const q = +i.qty || 1, written = +i.each > 0 ? +i.each * q : +i.price;
    if (known && q > 1 && written >= known * 0.8 && written <= known * 1.25) {
      i.each = Math.round(written * 100) / 100; i.price = Math.round(i.each * (+i.qty || 1) * 100) / 100; continue;
    }
    if (known && e > 0 && (e < known * 0.6 || e > known * 1.7)) i.warn = Math.round(known * 100) / 100;
  }
}
/* A confirmed LINE bill teaches the same price memory the app uses. Prices filled in from memory (au) don't count as said today.
   A failed read must stop here: writing without the old list would wipe the other prices. */
async function rememberPrices(db, b) {
  const its0 = (b.items || []).filter(i => i.pid && +i.price > 0 && +i.qty > 0);
  if (!its0.length) return;
  const lp = {};
  for (const i of its0) if (!i.au) lp[ukey(i.pid, i.unit)] = { u: Math.round(i.price / i.qty * 100) / 100, at: b.date };
  const old = (await db.get('config/lastPrices')) || {};
  if (Object.keys(lp).length) await db.set('config/lastPrices', { ...old, ...lp });
  if (!b.customer) return;
  const k = ckey(b.customer); const pd = (await db.get('prices/' + k)) || {};
  const items = { ...(pd.items || {}) };
  for (const i of its0) { const v = { u: i.price / i.qty, unit: i.unit, name: i.name }; for (const key of [ikey(i.pid), ikey(i.pid) + '~' + (i.unit || '')]) { const e = priceEntry(items[key], v, { au: i.au, now: b.date, used: b.date }); if (e) items[key] = e; } }
  await db.set('prices/' + k, { ...pd, customer: pd.customer || b.customer, items, at: Date.now(), _at: Date.now(), lastAt: Math.max(+pd.lastAt || 0, b.date) });
}
/* The customer written on the first or last line of an order that also has item lines (lines with numbers), or ''. */
function orderCust(text, cat) {
  const ls = String(text || '').split('\n').map(x => x.trim()).filter(Boolean);
  if (ls.length < 2) return '';
  for (const [l0, rest] of [[ls[ls.length - 1], ls.slice(0, -1)], [ls[0], ls.slice(1)]]) {
    const l = cleanCust(l0);
    if (!rest.some(x => /\d/.test(x)) || /\d\s*(ลัง|แพ็ค|แพค|ห่อ|มัด|ลูก|โล|กล่อง|ขวด|หิ้ว|โหล|กระสอบ|ถุง|แผง|ถัง|ปี๊บ)/.test(l) || /^(เพิ่ม|ลบ|เอาออก|ไม่เอา|แก้|เปลี่ยน|ราคา)/.test(l)) continue;
    const f = cat ? findCust(l, cat.official, cat.alias, cat.officialN) : { name: '' };
    if (f.name) return f.name;
    if (!/\d/.test(l) && CK_HON.test(custKey(l)) && custKey(l).length >= 4) return l;
  }
  return '';
}
function sameCust(a, b, cat) {
  if (!a || !b) return !b; // a draft with no customer yet can take one by correction
  const ka = custKey(a), kb = custKey(b);
  if (ka === kb) return true;
  const fa = cat ? findCust(a, cat.official, cat.alias, cat.officialN).name : '', fb = cat ? findCust(b, cat.official, cat.alias, cat.officialN).name : '';
  return !!(fa && fb && fa === fb);
}
function mentioned(name, text) {
  const g = grams(norm(name)), T = new Set(grams(norm(text)));
  return g.filter(x => T.has(x)).length / g.length >= 0.6;
}

async function learnAliases(db, cat, products, before, after) {
  const byId = new Map(products.map(p => [p.id, p]));
  const out = [];
  for (const n of after) {
    if (!n.pid || !n.raw) continue;
    const o = before.find(b => b.raw && norm(b.raw) === norm(n.raw));
    if (!o || o.pid === n.pid) continue;
    const p = byId.get(n.pid);
    if (!p || norm(p.name) === norm(n.raw) || p.aliases.some(a => norm(a) === norm(n.raw))) continue;
    const alias = n.raw.replace(/[|\n/]/g, ' ').trim();
    if (!alias || alias.length > 40) continue;
    await db.arrayAdd('products/' + p.id, 'aliases', alias);
    p.aliases.push(alias);
    // the bad match should not keep the alias either
    const bad = o.pid && byId.get(o.pid);
    if (bad) { const i = bad.aliases.findIndex(a => norm(a) === norm(alias)); if (i >= 0) { bad.aliases.splice(i, 1); await db.arrayRemove('products/' + bad.id, 'aliases', alias).catch(() => {}); } }
    out.push({ raw: alias, name: p.name });
  }
  if (out.length && cat) {
    // keep the bot's copy of the product list in step until the app rewrites it
    const list = products.map(p => [p.id, p.name, p.unit || '', p.aliases.join('/')].join('|')).join('\n');
    await db.patch('config/catalog', { list }, ['list']);
  }
  return out;
}

// After tapping a line, a short typed word is a product search for that line.
async function searchForFix(env, db, ev, fix, q) {
  const b = await db.get('inbox/' + fix.id);
  if (!b || b.status !== 'draft' || !b.items[fix.idx]) return false;
  const cat = await db.get('config/catalog');
  const products = parseCatalog(cat && cat.list);
  const said = b.items[fix.idx].raw || b.items[fix.idx].name;
  const ranked = rankProducts(products, q).filter(r => r[0] > 0.35).slice(0, 12);
  if (!ranked.length) { await reply(env, ev.replyToken, [{ type: 'text', text: `ไม่เจอสินค้าที่ชื่อมีคำว่า "${q}" ลองพิมพ์คำอื่น หรือดูชื่อในแอป หน้าสินค้า` }]); return true; }
  await reply(env, ev.replyToken, [{ type: 'text', text: `"${said}" คือตัวไหนครับ กดเลือกด้านล่าง`, quickReply: { items: ranked.map(([, p]) => ({ type: 'action', action: { type: 'postback', label: p.name.slice(0, 20), data: `st:${fix.id}:${fix.idx}:${p.id}`, displayText: `${said} = ${p.name}`.slice(0, 300) } })) } }]);
  return true;
}

// Tap a line in the draft -> buttons with the closest products -> tap one to set it (and remember the nickname).
async function fixLine(env, db, ev, act, parts) {
  const [id, idxS, ...rest] = parts;
  const idx = +idxS;
  const b = await db.get('inbox/' + id);
  if (!b || b.status !== 'draft') return reply(env, ev.replyToken, [{ type: 'text', text: 'ไม่พบบิลร่างนี้แล้ว (อาจยืนยันหรือยกเลิกไปแล้ว)' }]);
  const it = b.items[idx];
  if (!it) return;
  const [cat, line] = await Promise.all([db.get('config/catalog'), db.get('config/line')]);
  const products = parseCatalog(cat && cat.list);
  const said = it.raw || it.name;
  if (act === 'fx') {
    await db.set('lineFix/' + ev.source.userId, { id, idx, at: Date.now() }).catch(() => {});
    const ranked = rankProducts(products, said).filter(r => r[0] > 0.35).slice(0, 12);
    const tip = 'พิมพ์ชื่อสินค้าที่ถูกมาได้เลย (แค่บางคำก็ได้ เช่น "พริกเผา") แล้วบอทจะขึ้นปุ่มให้เลือก';
    const m = { type: 'text', text: ranked.length ? `"${said}" คือสินค้าไหนครับ กดปุ่มด้านล่าง\nถ้าไม่มีในปุ่ม ${tip}` : `"${said}" คือสินค้าไหนครับ\n${tip}` };
    if (ranked.length) m.quickReply = { items: ranked.map(([, p]) => ({ type: 'action', action: { type: 'postback', label: p.name.slice(0, 20), data: `st:${id}:${idx}:${p.id}`, displayText: `${said} = ${p.name}`.slice(0, 300) } })) };
    return reply(env, ev.replyToken, [m]);
  }
  await db.del('lineFix/' + ev.source.userId).catch(() => {});
  const p = products.find(x => x.id === rest.join(':'));
  if (!p) return reply(env, ev.replyToken, [{ type: 'text', text: 'ไม่พบสินค้านี้แล้ว' }]);
  const items = b.items.map(i => ({ ...i }));
  items.forEach(i => { if (i === items[idx] || (i.raw && norm(i.raw) === norm(said) && !i.pid)) { i.pid = p.id; i.name = p.name; } });
  const learned = await learnAliases(db, cat, products, b.items, items).catch(e => { console.log('learn', e); return []; });
  const bill = { ...b, items };
  await db.set('inbox/' + id, bill);
  const msgs = [await billFlex(id, bill, (line && line.shop) || '', true, env)];
  if (learned.length) msgs.push({ type: 'text', text: 'จำแล้ว: ' + learned.map(l => `"${l.raw}" = ${l.name}`).join('\n') + '\nครั้งหน้าจะเลือกให้ถูกเอง' });
  return reply(env, ev.replyToken, msgs);
}

/* Customer on a draft: tap the customer line for buttons of regular customers, or type "ลูกค้า ชื่อ". */
async function setCustomer(env, db, ev, act, id, name) {
  const b = await db.get('inbox/' + id);
  if (!b || b.status !== 'draft') return reply(env, ev.replyToken, [{ type: 'text', text: 'ไม่พบบิลร่างนี้แล้ว (อาจยืนยันหรือยกเลิกไปแล้ว)' }]);
  if (act === 'cu') {
    const cat = await db.get('config/catalog').catch(() => null);
    const people = ((cat && cat.customers) || []).filter(Boolean).slice(0, 13);
    const m = { type: 'text', text: 'ลูกค้าคือใครครับ แตะชื่อด้านล่าง หรือพิมพ์ "ลูกค้า ตามด้วยชื่อ" เช่น "ลูกค้า เจ๊หนิง"' };
    if (people.length) m.quickReply = { items: people.map(n => ({ type: 'action', action: { type: 'postback', label: String(n).slice(0, 20), data: `cs:${id}:${n}`.slice(0, 300), displayText: ('ลูกค้า ' + n).slice(0, 300) } })) };
    return reply(env, ev.replyToken, [m]);
  }
  const line = await db.get('config/line').catch(() => null);
  const cat = await db.get('config/catalog').catch(() => null);
  const nm = String(name || '').trim();
  const bill = { ...b, customer: ((cat && findCust(nm, cat.official, cat.alias, cat.officialN).name) || nm).slice(0, 80) };
  await db.set('inbox/' + id, bill);
  return reply(env, ev.replyToken, [await billFlex(id, bill, (line && line.shop) || '', true, env)]);
}

/* confirm = a real bill: next bill number, saved to history (unpaid), the draft removed */
async function confirmDraft(env, db, id, b, who) {
  const settings = (await db.get('config/settings')) || {};
  const n = await nextDocNo(env, db, +settings.nextDoc || 1);
  const now = Date.now();
  const items = (b.items || []).map(i => syncLine({ ...i })).map(i => ({ name: i.name, qty: i.qty, unit: i.unit, each: i.each || '', price: i.price === undefined ? '' : i.price, pid: i.pid || null, ...(i.auto ? { au: +i.auto.at || +i.aat || 1 } : {}), ...(i.raw && i.raw !== i.name ? { raw: String(i.raw).slice(0, 80) } : {}) }));
  const bill = { doc: String(n), customer: b.customer || '', date: now, created: now, items, total: items.reduce((a, i) => a + (+i.price || 0), 0), by: who, from: 'line', key: rnd(16), unpaid: !b.paid, ...(b.paid ? { paidAt: now } : {}), got: b.first || b.at || now, urgent: !!b.urgent };
  // keep the original order (photo / typed text / replies) with the bill, so it can still be checked after the draft is gone
  for (const k of ['imgId', 'imgKey', 'orig', 'origKind', 'src', 'parts', 'group', 'readN', 'weak', 'skipped', 'tk', 'tks', 'pgs', 'sumT', 'sumN']) if (b[k] !== undefined && b[k] !== null && b[k] !== '') bill[k] = b[k];
  if (b.by && b.by !== who) bill.sender = b.by;
  await db.set('bills/' + id, bill);
  await rememberPrices(db, bill).catch(e => console.log('remember', e));
  const said = (bill.customer ? bill.customer + ' ' : '') + items.map(i => `${i.name} ${i.qty} ${i.unit}${i.price ? ' ' + i.price : ''}`).join(' ');
  if (b.clip) await db.patch('voiceClips/' + b.clip, { final: said }, ['final']).catch(() => {});
  await db.del('inbox/' + id).catch(() => {});
  return { bill, settings };
}

/* The draft editor that opens inside LINE: no login, the link carries a key made from the channel secret. */
async function editKey(env, id) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(env.LINE_CHANNEL_SECRET || '')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const s = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode('edit:' + id)));
  return [...s.slice(0, 12)].map(x => x.toString(16).padStart(2, '0')).join('');
}
const htmlRes = (h, s = 200) => new Response(h, { status: s, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
async function editPage(env, id, key, origin) {
  if (!key || key !== await editKey(env, id)) return htmlRes('<meta charset="utf-8"><p style="font:18px sans-serif;padding:20px">ลิงก์ไม่ถูกต้อง</p>', 404);
  const db = fs(env);
  const [b, cat] = await Promise.all([db.get('inbox/' + id), db.get('config/catalog')]);
  if (!b || b.status !== 'draft') return htmlRes('<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><p style="font:18px sans-serif;padding:20px">บิลร่างนี้ยืนยันหรือยกเลิกไปแล้ว<br><br><a href="/o?k=' + await boardKey(env) + '&t=todo">← ไปหน้าออเดอร์</a></p>');
  const products = parseCatalog(cat && cat.list).map(p => [p.id, p.name, p.unit, p.aliases.join('/')]);
  const people = ((cat && cat.customers) || []).slice(0, 400);
  const data = { id, key, orig: b.orig || String(b.src || '').replace(/^[📷🎤] ?/u, ''), origKind: b.origKind || (/^📷/u.test(b.src || '') ? 'image' : /^🎤/u.test(b.src || '') ? 'audio' : ''), img: b.imgId && b.imgKey ? '/img/' + b.imgId + '?k=' + b.imgKey : '', more: (b.pgs || []).filter(p => p.i !== b.imgId).map(p => '/img/' + p.i + '?k=' + p.k), customer: b.customer || '', items: (b.items || []).map(i => ({ pid: i.pid || '', name: i.name || '', raw: i.raw || '', ...(i.pg ? { pg: i.pg } : {}), qty: +i.qty || 1, unit: i.unit || 'ลัง', each: +i.each > 0 ? +i.each : '', price: i.price === undefined ? '' : i.price })) };
  const j = x => JSON.stringify(x).replace(/</g, '\\u003c');
  const boardHref = '/o?k=' + await boardKey(env) + '&t=todo';
  return htmlRes(`<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>แก้บิล</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f2f5f3;color:#0b0f0d;font:17px/1.45 -apple-system,"Sarabun",Tahoma,sans-serif;padding-bottom:150px}
header{background:#fff;padding:12px 14px;border-bottom:1px solid #dde6e1;position:sticky;top:0;z-index:5}h1{font-size:19px;margin:0 0 8px;color:#0b7a55}
label{font-size:13px;color:#55605a;font-weight:600;display:block;margin:0 0 3px}input,select{font:inherit;width:100%;border:1px solid #cfdad4;border-radius:10px;padding:9px 10px;background:#fff;min-height:44px}
.row{background:#fff;margin:10px 10px 0;border-radius:14px;padding:10px;box-shadow:0 1px 3px rgba(0,0,0,.06)}.row.bad{background:#ffe3ea}
.g{display:grid;grid-template-columns:1.3fr 1fr;gap:6px 8px;margin-top:6px}.q{display:flex;gap:4px;align-items:center}.q input{text-align:center;padding:9px 2px;flex:1;min-width:48px;font-weight:700;font-size:19px}.q button{font-size:22px;width:46px;flex:0 0 46px}
button{font:inherit;font-weight:600;border:1px solid #cfdad4;background:#fff;border-radius:10px;min-height:44px;min-width:44px;cursor:pointer}
.top{display:flex;gap:6px;align-items:end}.top>div{flex:1}.del{color:#c0392b;border-color:#f0c0c8}.add{display:block;margin:12px 10px;width:calc(100% - 20px);border-style:dashed}
.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #dde6e1;padding:10px 12px calc(10px + env(safe-area-inset-bottom));display:flex;gap:8px;align-items:center;box-shadow:0 -3px 14px rgba(0,0,0,.08)}
.bar .t{flex:1;font-size:14px;color:#55605a}.bar .t b{display:block;font-size:19px;color:#0b0f0d}.pri{background:#0b7a55;color:#fff;border-color:#0b7a55;padding:0 14px}.sec{padding:0 12px}
.nr{display:flex;gap:6px}.nr input{flex:1}.tg{font-size:18px;padding:0}.sug{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.sug:empty{display:none}.sug .h{font-size:12px;color:#55605a;width:100%}.sug button{min-height:38px;padding:4px 12px;border-radius:999px;font-weight:500;font-size:15px;text-align:left}.sug button.on{border-color:#0b7a55;box-shadow:inset 0 0 0 1px #0b7a55}
.orig{margin-top:8px;border:1px solid #f0d58a;background:#fffbea;border-radius:12px;overflow:hidden}.orig summary{list-style:none;padding:7px 10px;font-size:14px;font-weight:700;color:#7a5b00;display:flex;justify-content:space-between;cursor:pointer}.orig summary::-webkit-details-marker{display:none}
.orig .ob{max-height:30vh;overflow:auto;padding:0 10px 8px;font-size:15px;white-space:pre-wrap}.orig img{width:100%;display:block;border-radius:8px}.orig .zm{font-size:12px;color:#7a5b00;display:block;margin-top:4px}
.msg{margin:10px;padding:12px;border-radius:12px;background:#e3f6ec;color:#0b5a40;display:none}.small{font-size:12px;color:#7a857f}</style></head><body>
<header><h1 style="display:flex;justify-content:space-between;align-items:center">✏️ ตรวจ/แก้บิล <a href="${boardHref}" style="font-size:14px;color:#0b7a55;text-decoration:none;border:1px solid #cfdad4;border-radius:8px;padding:4px 10px;font-weight:600">← ออเดอร์ทั้งหมด</a></h1><label for="cust">ชื่อลูกค้า</label><input id="cust" autocomplete="off" placeholder="พิมพ์หรือแตะชื่อลูกค้าด้านล่าง"><div class="sug" id="csug"></div><details class="orig" id="orig" open hidden><summary><span id="oh">📄 ต้นฉบับที่ส่งมา</span><span id="ot">ซ่อน ▴</span></summary><div class="ob" id="ob"></div></details></header>
<div class="msg" id="msg"></div><div id="rows"></div><button class="add" id="add">+ เพิ่มรายการ</button>
<p class="small" style="padding:0 14px">พิมพ์ชื่อสินค้าบางคำแล้วเลือกจากรายการที่ขึ้นมา · ราคา/หน่วยใส่แล้วคูณให้เอง</p>
<div class="bar"><div class="t"><span id="cnt"></span><b id="tot"></b></div><button class="sec" id="save">บันทึก</button><button class="pri" id="ok">ยืนยัน+พิมพ์</button></div>

<script>
const D=${j(data)},P=${j(products)},C=${j(people)},U=${j(UNITS)};
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),r2=n=>Math.round(n*100)/100;
function norm(s){return String(s||'').toLowerCase().replace(/[๐-๙]/g,d=>'๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/กรัม/g,'g').replace(/มล\\.?|ml/g,'ml').replace(/(?<=[\\d/]\\s*)(?:กิโลกรัม|กิโล|กก\\.?)/g,'kg').replace(/[\\s\\-_.,()\\[\\]\\/'"*x×]+/g,'')}
function grams(s){const a=[];for(let i=0;i<s.length-1;i++)a.push(s.slice(i,i+2));return a.length?a:[s]}
function dice(a,b){if(!a||!b)return 0;if(a===b)return 1;const A=grams(a),B=grams(b),m=new Map();B.forEach(g=>m.set(g,(m.get(g)||0)+1));let n=0;A.forEach(g=>{const c=m.get(g);if(c){n++;m.set(g,c-1)}});return 2*n/(A.length+B.length)}
const PN=P.map(p=>[norm(p[1]),...String(p[3]||'').split('/').filter(Boolean).map(norm)]);
function score(q,k){const nq=norm(q);if(!nq)return 0;let best=0;for(const nc of PN[k]){if(!nc)continue;let s=dice(nq,nc);if(nq===nc)s=1;else if(nc.includes(nq)||nq.includes(nc))s=Math.max(s,.72+.2*Math.min(nq.length,nc.length)/Math.max(nq.length,nc.length));best=Math.max(best,s)}return best}
function rank(qs,max){qs=qs.filter(q=>norm(q));if(!qs.length)return [];const heads=qs.map(q=>norm(q).replace(/[0-9].*$/,'')).filter(h=>h.length>=3);
 const sc=[];for(let k=0;k<P.length;k++){let s=0;for(const q of qs)s=Math.max(s,score(q,k));for(const h of heads)if(PN[k][0].includes(h))s=Math.max(s,.55+.3*h.length/Math.max(PN[k][0].length,1));if(s>=.35)sc.push([s,k])}
 sc.sort((a,b)=>b[0]-a[0]||P[a[1]][1].length-P[b[1]][1].length);return sc.slice(0,max||8).map(x=>P[x[1]])}
let openRow=-1;
function sugHtml(i,q,force){const list=rank(q!=null?[q]:[i.raw,i.name]);if(q==null&&!force&&list.length===1&&list[0][0]===i.pid)return '';
 if(!list.length)return q?'<span class="h">ไม่พบสินค้าที่คล้าย ลองพิมพ์คำอื่น</span>':'';
 return '<span class="h">ใช่ตัวไหน แตะเลือก:</span>'+list.map(p=>'<button class="pk'+(p[0]===i.pid?' on':'')+'" data-pid="'+esc(p[0])+'">'+esc(p[1])+'</button>').join('')}
function custSug(){const q=norm($('#cust').value);const l=(q?C.filter(c=>norm(c).includes(q)||dice(norm(c),q)>.5):C).slice(0,10);$('#csug').innerHTML=l.length&&!(l.length===1&&l[0]===$('#cust').value.trim())?'<span class="h">ลูกค้า แตะเลือก:</span>'+l.map(c=>'<button class="pc">'+esc(c)+'</button>').join(''):''}
$('#cust').addEventListener('input',custSug);$('#cust').addEventListener('focus',custSug);
$('#csug').addEventListener('click',e=>{const b=e.target.closest('.pc');if(!b)return;$('#cust').value=b.textContent;$('#csug').innerHTML=''});
$('#cust').value=D.customer;let items=D.items;
if(D.img||D.orig){const o=$('#orig');o.hidden=false;$('#oh').textContent=D.img?'📷 รูปต้นฉบับ':D.origKind==='image'?'📷 บอทอ่านจากรูป (บิลนี้ไม่ได้เก็บรูปไว้)':D.origKind==='audio'?'🎤 เสียงที่ได้ยิน':'📄 ข้อความต้นฉบับ';
 $('#ob').innerHTML=(D.img?'<a href="'+esc(D.img)+'" target="_blank"><img src="'+esc(D.img)+'" alt="รูปใบสั่ง"><span class="zm">แตะรูปเพื่อดูใหญ่/ซูม</span></a>'+D.more.map(u=>'<a href="'+esc(u)+'" target="_blank"><img style="margin-top:8px" src="'+esc(u)+'" alt="รูปใบถัดไป"></a>').join(''):'')+(D.orig?(D.img?'<div style="margin-top:8px">':'')+esc(D.orig)+(D.img?'</div>':''):'');
 o.addEventListener('toggle',()=>{$('#ot').textContent=o.open?'ซ่อน ▴':'ดู ▾'})}
const money=n=>Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
function each(i){return +i.each>0?i.each:(+i.qty>0&&+i.price>0?r2(i.price/i.qty):'')}
function render(){$('#rows').innerHTML=items.map((i,n)=>'<div class="row'+(i.pid?'':' bad')+'" data-n="'+n+'"><div class="top"><div><label>'+(n+1)+'. สินค้า'+(i.raw&&i.raw!==i.name?' <span class="small">(อ่านได้ว่า '+esc(i.raw)+')</span>':'')+'</label><div class="nr"><input class="nm" value="'+esc(i.name)+'" autocomplete="off"><button class="tg" aria-label="ดูสินค้าที่ใกล้เคียง">▾</button></div></div><button class="del" aria-label="ลบ">✕</button></div><div class="sug">'+((!i.pid||(i.raw&&i.raw!==i.name)||openRow===n)?sugHtml(i,null,openRow===n):'')+'</div>'
 +'<div class="g"><div><label>จำนวน</label><div class="q"><button class="mi">−</button><input class="qt" type="number" inputmode="decimal" value="'+esc(i.qty)+'"><button class="pl">+</button></div></div>'
 +'<div><label>หน่วย</label><select class="un">'+[...new Set([...U,i.unit])].map(u=>'<option'+(u===i.unit?' selected':'')+'>'+esc(u)+'</option>').join('')+'</select></div>'
 +'<div><label>ราคา/หน่วย</label><input class="ea" type="number" inputmode="decimal" value="'+esc(each(i))+'"></div><div><label>รวม</label><input class="pr" type="number" inputmode="decimal" value="'+esc(i.price)+'"></div></div></div>').join('');sum()}
function sum(){const t=items.reduce((a,i)=>a+(+i.price||0),0);$('#cnt').textContent=items.length+' รายการ'+(items.some(i=>!i.pid)?' · สีแดง = ยังไม่รู้ว่าสินค้าไหน':'');$('#tot').textContent=items.some(i=>i.price!=='')?money(t)+' บาท':'ยังไม่ใส่ราคา'}
function row(e){const r=e.target.closest('.row');return r?[r,items[+r.dataset.n]]:[]}
$('#rows').addEventListener('click',e=>{const [r,i]=row(e);if(!i)return;
 if(e.target.classList.contains('del')){items.splice(+r.dataset.n,1);openRow=-1;render();return}
 const pk=e.target.closest('.pk');if(pk){const p=P.find(p=>p[0]===pk.dataset.pid);if(p){i.pid=p[0];i.name=p[1];if(!i.unit)i.unit=p[2];i.raw=i.raw||'';i.picked=1;openRow=-1;render()}return}
 if(e.target.classList.contains('tg')){const n=+r.dataset.n;openRow=openRow===n?-1:n;render();return}
 if(e.target.classList.contains('mi')||e.target.classList.contains('pl')){i.qty=Math.max(0,(+i.qty||0)+(e.target.classList.contains('pl')?1:-1));const e1=+each(i);if(e1>0)i.price=r2(e1*i.qty);r.querySelector('.qt').value=i.qty;r.querySelector('.pr').value=i.price;sum()}});
$('#rows').addEventListener('input',e=>{const [r,i]=row(e);if(!i)return;const c=e.target.classList,v=e.target.value;
 if(c.contains('qt')){const e1=+each(i);i.qty=+v||0;if(e1>0){i.each=e1;i.price=r2(e1*i.qty);r.querySelector('.pr').value=i.price}}
 else if(c.contains('ea')){i.each=v===''?'':+v;if(+v>0){i.price=r2(+v*(+i.qty||1));r.querySelector('.pr').value=i.price}}
 else if(c.contains('pr')){i.price=v===''?'':+v;i.each=+v>0&&+i.qty>0?r2(v/i.qty):'';r.querySelector('.ea').value=i.each}
 else if(c.contains('nm')){i.name=v;const p=P.find(p=>p[1]===v.trim());i.pid=p?p[0]:'';if(p&&!i.unit)i.unit=p[2];r.classList.toggle('bad',!p);r.querySelector('.sug').innerHTML=sugHtml(i,v)}sum()});
$('#rows').addEventListener('change',e=>{const [r,i]=row(e);if(i&&e.target.classList.contains('un'))i.unit=e.target.value});
$('#add').onclick=()=>{items.push({pid:'',name:'',raw:'',qty:1,unit:'ลัง',each:'',price:''});render();const n=document.querySelectorAll('.nm');n[n.length-1].focus()};
async function send(act){const btns=[$('#save'),$('#ok')];btns.forEach(x=>x.disabled=true);
 try{const res=await fetch(location.pathname+location.search,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({act,customer:$('#cust').value.trim(),items:items.filter(i=>String(i.name).trim())})});const j=await res.json();
  if(!res.ok)throw new Error(j.error||res.status);
  if(act==='confirm'){location.href=j.print;return}
  location.href=${j(boardHref)};return}
 catch(e){alert('บันทึกไม่สำเร็จ: '+e.message)}finally{btns.forEach(x=>x.disabled=false)}}
$('#save').onclick=()=>send('save');$('#ok').onclick=()=>{if(items.some(i=>!i.pid)&&!confirm('ยังมีสินค้าสีแดงที่ไม่รู้จัก ยืนยันเลยไหม?'))return;send('confirm')};
render();
</script></body></html>`);
}
async function editSave(req, env, id, key) {
  const out = (x, s = 200) => new Response(JSON.stringify(x), { status: s, headers: { 'content-type': 'application/json' } });
  if (!key || key !== await editKey(env, id)) return out({ error: 'ลิงก์ไม่ถูกต้อง' }, 403);
  const db = fs(env);
  const [b, cat, line] = await Promise.all([db.get('inbox/' + id), db.get('config/catalog'), db.get('config/line')]);
  if (!b || b.status !== 'draft') return out({ error: 'บิลร่างนี้ยืนยันหรือยกเลิกไปแล้ว' }, 409);
  const body = await req.json().catch(() => ({}));
  const products = parseCatalog(cat && cat.list);
  const byId = new Map(products.map(p => [p.id, p]));
  // a price from memory that nobody touched on this page is still from memory
  const memo = (p, i, each) => { const o = p && (b.items || []).find(x => x.auto && x.pid === p.id && x.unit === i.unit && +x.each === +each); return o ? { auto: o.auto, ...(o.aat ? { aat: o.aat } : {}) } : {}; };
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 80).map((i, n) => {
    const p = i.pid && byId.get(String(i.pid));
    const old = b.items[n];
    const qty = Math.max(0, +i.qty || 0), each = +i.each > 0 ? +i.each : '';
    const price = i.price === '' || i.price == null ? (each ? Math.round(each * qty * 100) / 100 : '') : +i.price;
    return { pid: p ? p.id : null, name: p ? p.name : String(i.name || '').slice(0, 120), raw: String(i.raw || (old && old.raw) || '').slice(0, 120), qty, unit: String(i.unit || (p && p.unit) || 'ลัง').slice(0, 20), each, price, ...(i.pg ? { pg: String(i.pg).slice(0, 40) } : {}), ...memo(p, i, each) };
  });
  const bill = { ...b, customer: String(body.customer || '').slice(0, 80), items, at: Date.now() };
  await learnAliases(db, cat, products, b.items, items).catch(e => console.log('learn', e));
  if (body.act === 'confirm') {
    const { bill: done } = await confirmDraft(env, db, id, bill, b.by || 'LINE');
    return out({ ok: true, print: (env.ORIGIN || '') + '/r/' + id + '?k=' + done.key + '&o=1' });
  }
  await db.set('inbox/' + id, bill);
  return out({ ok: true });
}

/* The photo an order came from: kept in Firestore (small ones) or fetched again from LINE by message id. */
async function srcImage(env, id, key) {
  if (!key || key !== await editKey(env, 'img:' + id)) return new Response('not found', { status: 404 });
  if (/^m\d+$/.test(id)) { // a group message shown in ไลน์วันนี้: straight from LINE, nothing stored
    try { const m = await lineContent(env, id.slice(1)); return new Response(m.body, { headers: { 'content-type': m.type, 'cache-control': 'private, max-age=86400', 'access-control-allow-origin': '*' } }); }
    catch { return new Response('ไฟล์หมดอายุใน LINE แล้ว', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } }); }
  }
  const d = await fs(env).get('srcImg/' + id);
  if (!d) return new Response('ไม่พบรูป', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  let body, type = d.type || 'image/jpeg';
  if (d.b64) body = Uint8Array.from(atob(d.b64), c => c.charCodeAt(0));
  else if (d.msgId) { try { const m = await lineContent(env, d.msgId); body = m.body; type = m.type; } catch { return new Response('รูปหมดอายุใน LINE แล้ว', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } }); } }
  else return new Response('ไม่พบรูป', { status: 404 });
  return new Response(body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=86400', 'access-control-allow-origin': '*' } });
}
// Order/delivery photos and voice clips stay in the cloud for N days (app: ตั้งค่า > พื้นที่และโควตา, config/storage.photoDays,
// default 30), then are deleted to keep inside the free 1 GB. The app warns a few days before and can save them to the computer first.
let pruneAt = 0;
async function pruneImgs(db) {
  if (Date.now() - pruneAt < 30 * 60e3) return; // at most every half hour per worker
  pruneAt = Date.now();
  const s = await db.get('config/storage').catch(() => null);
  const days = Math.max(3, +(s && s.photoDays) || 30);
  const cut = Date.now() - days * 864e5;
  for (const c of ['srcImg', 'voiceClips']) {
    const old = await db.query(c, 'at', 'LESS_THAN', cut, ['at']);
    if (old.length) await db.delMany(old.slice(0, 200).map(x => c + '/' + x.id)).catch(e => console.log('prune', e));
  }
}
function b64len(buf) { return Math.ceil(buf.byteLength / 3) * 4; }

/* ---------- orders board: the work queue inside LINE (what still needs checking / printing / money) ---------- */
const dayStart = () => { const d = 864e5, tz = 7 * 3600e3; return Math.floor((Date.now() + tz) / d) * d - tz; };
async function boardKey(env) { return editKey(env, 'board'); }
const boardUrl = async (env, t) => (env.ORIGIN || '') + '/o?k=' + await boardKey(env) + '&t=' + (t || 'todo');
const gotAt = x => +(x.got || x.first || x.at || x.created || 0);
const needsPrint = x => x.from === 'line' && !x.printedAt;
async function boardData(env, db) {
  const t0 = dayStart();
  const [inbox, unpaid, today] = await Promise.all([db.list('inbox'), db.query('bills', 'unpaid', 'EQUAL', true), db.query('bills', 'created', 'GREATER_THAN_OR_EQUAL', t0)]).then(([a, u, t]) => [a, u, t.filter(x => !x.void)]);
  const drafts = inbox.filter(x => x.status === 'draft');
  const waiting = today.filter(needsPrint);
  // strictly the order they came in, first one on top (user); ⚡ urgent is only a mark
  const todo = [...drafts.map(x => ({ ...x, _k: 'd' })), ...waiting.map(x => ({ ...x, _k: 'w' }))]
    .sort((a, b) => gotAt(a) - gotAt(b));
  const done = today.filter(x => !needsPrint(x)).sort((a, b) => gotAt(a) - gotAt(b));
  const un = unpaid.sort((a, b) => (b.created || 0) - (a.created || 0));
  return { todo, drafts, waiting, done, un, todayCount: today.length, todayTotal: today.reduce((a, x) => a + (+x.total || 0), 0) };
}
async function boardSummary(env, db, ev, tab) {
  const d = await boardData(env, db);
  const sumUn = d.un.reduce((a, x) => a + (+x.total || 0), 0);
  const line = (label, n, color) => ({ type: 'box', layout: 'horizontal', contents: [{ type: 'text', text: label, size: 'md', flex: 5 }, { type: 'text', text: String(n), size: 'md', weight: 'bold', align: 'end', flex: 4, color }] });
  return reply(env, ev.replyToken, [{ type: 'flex', altText: 'ออเดอร์วันนี้', contents: { type: 'bubble', body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
    { type: 'text', text: 'ออเดอร์วันนี้', weight: 'bold', size: 'lg' },
    line('① ต้องตรวจ', d.drafts.length + ' บิล', d.drafts.length ? '#C0392B' : '#111111'),
    line('② รอพิมพ์', d.waiting.length + ' บิล', d.waiting.length ? '#D35400' : '#111111'),
    line('③ เสร็จวันนี้', d.done.length + ' บิล', '#0B7A55'),
    line('ยังไม่จ่าย (ทุกวัน)', d.un.length + ' บิล · ' + money(sumUn), d.un.length ? '#C0392B' : '#111111'),
  ] }, footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: '#0B7A55', action: { type: 'uri', label: 'เปิดหน้าออเดอร์', uri: await boardUrl(env, tab === 'un' ? 'un' : 'todo') } }] } } }]);
}
async function boardPage(env, key, tab, origin) {
  if (!key || key !== await boardKey(env)) return htmlRes('<meta charset="utf-8"><p style="font:18px sans-serif;padding:20px">ลิงก์ไม่ถูกต้อง</p>', 404);
  const db = fs(env);
  const d = await boardData(env, db);
  const e = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hm = t => { const x = new Date(+t + 7 * 3600e3); return String(x.getUTCHours()).padStart(2, '0') + ':' + String(x.getUTCMinutes()).padStart(2, '0'); };
  const tm = t => { const x = new Date(+t + 7 * 3600e3); return (+t >= dayStart() ? '' : x.getUTCDate() + '/' + (x.getUTCMonth() + 1) + ' ') + hm(t); };
  const ago = t => { const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'เมื่อกี้' : m < 60 ? m + ' นาทีที่แล้ว' : m < 1440 ? Math.floor(m / 60) + ' ชม.ที่แล้ว' : Math.floor(m / 1440) + ' วันที่แล้ว'; };
  const its = x => { const l = x.items || []; return l.slice(0, 4).map(i => `${i.name} ${i.qty} ${i.unit || ''}`).join(', ') + (l.length > 4 ? ` +อีก ${l.length - 4}` : ''); };
  const tot = x => (x.items || []).reduce((a, i) => a + (+i.price || 0), 0);
  const EK = {}; for (const x of d.drafts) EK[x.id] = await editKey(env, x.id);
  const pr = x => `/r/${e(x.id)}?k=${e(x.key || '')}&o=1`;
  // steps: ตรวจ -> ยืนยัน -> พิมพ์ -> จ่าย ; done steps green, the current one coloured
  const steps = x => {
    const n = x._k === 'd' ? 0 : needsPrint(x) ? 2 : 3;
    const dots = ['ตรวจ', 'ยืนยัน', 'พิมพ์'].map((nm, i) => `<span class="st ${i < n ? 'ok' : i === n ? 'now' : ''}">${i < n ? '✓' : i + 1} ${nm}</span>`).join('<i>›</i>');
    return dots + `<i>›</i><span class="st ${x._k === 'd' ? '' : x.unpaid ? 'due' : 'ok'}">${x._k !== 'd' && !x.unpaid ? '✓ จ่ายแล้ว' : '฿ ยังไม่จ่าย'}</span>`;
  };
  const label = x => x._k === 'd' ? ['ต้องตรวจ', 'r'] : needsPrint(x) ? ['ยืนยันแล้ว · รอพิมพ์', 'o'] : ['พิมพ์แล้ว', 'g'];
  const card = (x, kind) => {
    const [lb, cl] = label(x);
    const href = x._k === 'd' ? `/e/${e(x.id)}?k=${EK[x.id]}` : pr(x);
    const btns = x._k === 'd'
      ? `<button class="b" data-act="cancel" style="flex:0 0 56px;color:#c0392b">ลบ</button><a class="b" href="${href}">✏️ ตรวจ/แก้</a><button class="b g" data-act="confirm">✓ ยืนยัน+พิมพ์</button>`
      : kind === 'u' ? `<a class="b" href="${href}">🖨 ${needsPrint(x) ? 'พิมพ์' : 'พิมพ์ซ้ำ'}</a><button class="b g" data-act="paid">✓ จ่ายแล้ว</button>`
      : needsPrint(x) ? `<button class="b" data-act="printed" style="flex:0 0 auto;padding:0 10px;font-size:13px">พิมพ์แล้ว ✓</button><a class="b g" href="${href}">🖨 พิมพ์</a>`
      : `<a class="b" href="${href}">🖨 พิมพ์ซ้ำ</a>${x.unpaid ? '<button class="b g" data-act="paid">✓ จ่ายแล้ว</button>' : '<button class="b" data-act="unpaid">ยังไม่จ่าย</button>'}`;
    const urg = kind === 't' ? `<button class="ug${x.urgent ? ' on' : ''}" data-act="urgent">${x.urgent ? '⚡ ด่วน ✓' : '⚡ ทำด่วน'}</button>` : '';
    const when = x._k === 'd' ? 'รับมา ' + tm(gotAt(x)) + ' · ' + ago(gotAt(x)) : 'รับมา ' + tm(gotAt(x)) + ' · #' + e(x.doc) + (x.printedAt ? ' · พิมพ์ ' + hm(x.printedAt) : '');
    return `<div class="c${x.urgent && kind === 't' ? ' urg' : ''} k-${cl}" data-id="${e(x.id)}" data-k="${x._k === 'd' ? 'd' : 'b'}" data-href="${href}">
<div class="tp"><span class="pill ${cl}">${lb}</span>${urg}</div>
<div class="h"><b>${e(x.customer || '(ยังไม่มีชื่อลูกค้า)')}</b><em>${tot(x) ? e(money(tot(x))) : '-'}</em></div>
<div class="s">${when} · ${(x.items || []).length} รายการ${x.by ? ' · ' + e(x.by) : ''}</div>
${x._k === 'd' && x.imgId && x.imgKey ? `<img class="th" loading="lazy" src="/img/${e(x.imgId)}?k=${e(x.imgKey)}" alt="">` : ''}${x.src && x._k === 'd' ? `<div class="src">ที่ส่งมา: ${e(x.src)}</div>` : ''}<div class="i">${e(its(x))}</div><div class="steps">${steps(x)}</div><div class="a">${btns}</div></div>`;
  };
  const mark = x => ({ ...x, _k: 'b' });
  const list = (arr, kind, empty) => arr.length ? arr.map(x => card(x, kind)).join('') : `<p class="em">${empty}</p>`;
  const sumUn = d.un.reduce((a, x) => a + tot(x), 0);
  const T = ['todo', 'done', 'un'].includes(tab) ? tab : (tab === 'un' ? 'un' : tab === 'paid' ? 'done' : 'todo');
  return htmlRes(`<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ออเดอร์</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f2f5f3;color:#0b0f0d;font:16px/1.45 -apple-system,"Sarabun",Tahoma,sans-serif;padding-bottom:30px}
header{background:#fff;position:sticky;top:0;z-index:5;border-bottom:1px solid #dde6e1;padding:10px 12px 0}h1{font-size:19px;margin:0 0 6px;color:#0b7a55;display:flex;justify-content:space-between;align-items:center}h1 a{font-size:14px;color:#0b7a55;text-decoration:none;border:1px solid #cfdad4;border-radius:8px;padding:4px 10px}
.cnt{display:flex;gap:6px;margin:0 0 8px}.cnt div{flex:1;border-radius:10px;padding:5px 4px;text-align:center;font-size:12px;color:#55605a;background:#f2f5f3}.cnt b{display:block;font-size:20px;line-height:1.2;color:#0b0f0d}.cnt .r b{color:#c0392b}.cnt .o b{color:#d35400}.cnt .g b{color:#0b7a55}
.tabs{display:flex;gap:4px}.tabs button{flex:1;font:inherit;font-size:14px;font-weight:600;border:0;background:none;padding:10px 2px;border-bottom:3px solid transparent;color:#55605a}.tabs button.on{color:#0b7a55;border-color:#0b7a55}
.tabs .n{display:inline-block;min-width:22px;border-radius:999px;background:#e9efec;color:#333;font-size:12px;padding:0 6px;margin-left:3px}.tabs .n.r{background:#c0392b;color:#fff}
.p{display:none;padding:4px 10px}.p.on{display:block}.c{background:#fff;border-radius:14px;padding:10px 12px 12px;margin:10px 0;box-shadow:0 1px 3px rgba(0,0,0,.06);border-left:5px solid #ccc;cursor:pointer}
.c.k-r{border-left-color:#c0392b}.c.k-o{border-left-color:#e67e22}.c.k-g{border-left-color:#0b7a55}.c.urg{box-shadow:0 0 0 2px #f1c40f,0 1px 3px rgba(0,0,0,.06);background:#fffdf2}
.tp{display:flex;gap:6px;align-items:center;margin-bottom:4px}.pill{font-size:12px;font-weight:700;border-radius:999px;padding:2px 9px}.pill.r{background:#fde2e2;color:#a8281b}.pill.o{background:#fdebd3;color:#a04000}.pill.g{background:#dcf3e8;color:#0b6a4a}.pill.u{background:#fff1a8;color:#7a5b00}
.ug{margin-left:auto;font:inherit;font-size:14px;font-weight:700;border:1px solid #e5d68a;background:#fff;border-radius:999px;min-height:34px;min-width:44px;padding:0 10px;color:#7a5b00}.ug.on{background:#f1c40f;border-color:#f1c40f;color:#000}
.h{display:flex;justify-content:space-between;gap:10px;font-size:17px}.h em{font-style:normal;font-weight:700;white-space:nowrap}
.s{font-size:13px;color:#7a857f}.src{font-size:13px;color:#55605a;background:#f5f7f6;border-radius:8px;padding:4px 8px;margin-top:4px;white-space:pre-line;max-height:4.4em;overflow:hidden}.i{font-size:14px;margin:4px 0 6px;color:#333}
.steps{font-size:12px;color:#9aa49f;margin:0 0 8px;display:flex;flex-wrap:wrap;gap:3px;align-items:center}.steps i{font-style:normal}.st{border-radius:6px;padding:1px 6px;background:#f0f2f1}.st.ok{background:#dcf3e8;color:#0b6a4a}.st.now{background:#fde2e2;color:#a8281b;font-weight:700}.k-o .st.now{background:#fdebd3;color:#a04000}.st.due{background:#fff4e5;color:#a04000}
.a{display:flex;gap:8px}.b{flex:1;display:flex;align-items:center;justify-content:center;font:inherit;font-weight:600;font-size:15px;min-height:44px;border:1px solid #cfdad4;background:#fff;border-radius:10px;color:#0b0f0d;text-decoration:none}.b.g{background:#0b7a55;border-color:#0b7a55;color:#fff}
.em{text-align:center;color:#7a857f;padding:30px 10px}.tot{background:#fff4e5;border-radius:12px;padding:10px 12px;margin:10px 0;font-weight:600}.hint{font-size:12px;color:#7a857f;margin:8px 2px 0}.busy{opacity:.5;pointer-events:none}.th{float:right;width:64px;height:64px;object-fit:cover;border-radius:8px;margin:4px 0 4px 8px;border:1px solid #dde6e1}</style></head><body>
<header><h1>📋 ออเดอร์ <a href="">↻ รีเฟรช</a></h1>
<div class="cnt"><div class="r"><b>${d.drafts.length}</b>ต้องตรวจ</div><div class="o"><b>${d.waiting.length}</b>รอพิมพ์</div><div class="g"><b>${d.done.length}</b>เสร็จวันนี้</div><div><b style="font-size:15px;line-height:1.6">${e(money(d.todayTotal))}</b>ยอดวันนี้</div></div>
<div class="tabs"><button data-t="todo">ต้องทำ<span class="n${d.todo.length ? ' r' : ''}">${d.todo.length}</span></button><button data-t="done">เสร็จวันนี้<span class="n">${d.done.length}</span></button><button data-t="un">ยังไม่จ่าย<span class="n${d.un.length ? ' r' : ''}">${d.un.length}</span></button></div></header>
<div class="p" id="p-todo"><p class="hint">เรียงตามเวลาที่ส่งมา มาก่อนอยู่บน · กด ⚡ เพื่อทำเครื่องหมายว่าด่วน · แตะบิลเพื่อตรวจ/แก้</p>${list(d.todo, 't', 'ไม่มีงานค้าง ทำครบแล้ว 👍')}</div>
<div class="p" id="p-done">${list(d.done.map(mark), 'p', 'วันนี้ยังไม่มีบิลที่พิมพ์แล้ว')}</div>
<div class="p" id="p-un">${d.un.length ? `<div class="tot">ค้างทั้งหมด ${d.un.length} บิล · ${e(money(sumUn))} บาท</div>` : ''}${list(d.un.map(mark), 'u', 'ไม่มีบิลค้างจ่าย 🎉')}</div>
<script>
const K=${JSON.stringify(key)};let T=${JSON.stringify(T)};function show(t){T=t;document.querySelectorAll('.tabs button').forEach(b=>b.classList.toggle('on',b.dataset.t===t));document.querySelectorAll('.p').forEach(p=>p.classList.toggle('on',p.id==='p-'+t));history.replaceState(null,'','?k='+K+'&t='+t);document.querySelector('h1 a').href='?k='+K+'&t='+t}
document.querySelector('.tabs').onclick=e=>{const b=e.target.closest('[data-t]');if(b)show(b.dataset.t)};show(T);
addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
document.body.addEventListener('click',async e=>{const c=e.target.closest('.c');if(!c)return;const b=e.target.closest('button[data-act]');
 if(!b){if(!e.target.closest('a'))location.href=c.dataset.href;return}
 if(b.dataset.act==='cancel'&&!confirm('ลบบิลร่างนี้ทิ้ง?'))return;c.classList.add('busy');
 try{const r=await fetch('/o?k='+K,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({act:b.dataset.act,id:c.dataset.id,kind:c.dataset.k})});const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);
  if(j.print){location.href=j.print;return}location.reload()}catch(err){alert('ไม่สำเร็จ: '+err.message);c.classList.remove('busy')}});
</script></body></html>`);
}
async function boardAct(req, env, key) {
  const out = (x, s = 200) => new Response(JSON.stringify(x), { status: s, headers: { 'content-type': 'application/json' } });
  if (!key || key !== await boardKey(env)) return out({ error: 'ลิงก์ไม่ถูกต้อง' }, 403);
  const db = fs(env);
  const { act, id, kind } = await req.json().catch(() => ({}));
  if (!id || !/^[A-Za-z0-9_]+$/.test(id)) return out({ error: 'ไม่พบบิล' }, 400);
  if (act === 'confirm') {
    const b = await db.get('inbox/' + id);
    if (!b || b.status !== 'draft') return out({ error: 'บิลร่างนี้ยืนยันหรือยกเลิกไปแล้ว' }, 409);
    const { bill } = await confirmDraft(env, db, id, b, b.by || 'LINE');
    return out({ ok: true, print: (env.ORIGIN || '') + '/r/' + id + '?k=' + bill.key + '&o=1' });
  }
  if (act === 'cancel') { await db.del('inbox/' + id).catch(() => {}); return out({ ok: true }); }
  if (act === 'urgent') {
    const path = (kind === 'd' ? 'inbox/' : 'bills/') + id;
    const b = await db.get(path);
    if (!b) return out({ error: 'ไม่พบบิล' }, 404);
    await db.patch(path, { urgent: !b.urgent }, ['urgent']);
    return out({ ok: true });
  }
  const b = await db.get('bills/' + id);
  if (!b) return out({ error: 'ไม่พบบิล' }, 404);
  if (act === 'printed') { await db.patch('bills/' + id, { printedAt: Date.now() }, ['printedAt']); return out({ ok: true }); }
  if (act === 'paid' || act === 'unpaid') {
    // payHow (which choice was tapped in the app) no longer applies once the board changes it
    await db.patch('bills/' + id, { unpaid: act === 'unpaid', paidAt: act === 'paid' ? Date.now() : null, payHow: null }, ['unpaid', 'paidAt', 'payHow']);
    return out({ ok: true });
  }
  return out({ error: 'ไม่รู้จักคำสั่ง' }, 400);
}
/* Rich menu under the chat: ออเดอร์วันนี้ and ยังไม่จ่าย open the board page straight away, วิธีใช้ sends help.
   Linked only to paired staff, so people who just add the OA don't get the board link. */
const MENU_V = 'v2';
async function ensureMenu(env) {
  const db = fs(env);
  const line = (await db.get('config/line')) || {};
  if (line.richMenu === MENU_V || !env.ORIGIN) return;
  const H = { authorization: 'Bearer ' + env.LINE_TOKEN };
  const area = (x, action) => ({ bounds: { x, y: 0, width: 400, height: 405 }, action });
  const r = await fetch('https://api.line.me/v2/bot/richmenu', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ size: { width: 1200, height: 405 }, selected: true, name: 'main ' + MENU_V, chatBarText: 'เมนู',
    areas: [area(0, { type: 'uri', label: 'ออเดอร์วันนี้', uri: await boardUrl(env, 'todo') }), area(400, { type: 'uri', label: 'ยังไม่จ่าย', uri: await boardUrl(env, 'un') }), area(800, { type: 'message', text: 'วิธีใช้' })] }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.richMenuId) throw new Error('richmenu ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
  const png = Uint8Array.from(atob(MENU_PNG), c => c.charCodeAt(0));
  const u = await fetch('https://api-data.line.me/v2/bot/richmenu/' + j.richMenuId + '/content', { method: 'POST', headers: { ...H, 'content-type': 'image/png' }, body: png });
  if (!u.ok) throw new Error('richmenu image ' + u.status + ' ' + (await u.text()).slice(0, 200));
  await fetch('https://api.line.me/v2/bot/user/all/richmenu', { method: 'DELETE', headers: H }).catch(() => {});
  const ids = Object.keys(line.users || {});
  for (let i = 0; i < ids.length; i += 500) {
    const s = await fetch('https://api.line.me/v2/bot/richmenu/bulk/link', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ richMenuId: j.richMenuId, userIds: ids.slice(i, i + 500) }) });
    if (!s.ok) throw new Error('richmenu link ' + s.status + ' ' + (await s.text()).slice(0, 200));
  }
  if (line.richMenuId) await fetch('https://api.line.me/v2/bot/richmenu/' + line.richMenuId, { method: 'DELETE', headers: H }).catch(() => {});
  await db.patch('config/line', { richMenu: MENU_V, richMenuId: j.richMenuId }, ['richMenu', 'richMenuId']);
}
async function linkMenu(env, uid, menuId) {
  if (!menuId) return;
  await fetch('https://api.line.me/v2/bot/user/' + uid + '/richmenu/' + menuId, { method: 'POST', headers: { authorization: 'Bearer ' + env.LINE_TOKEN } }).catch(e => console.log('linkMenu', e));
}

async function postback(env, db, ev, who) {
  const [act, id, ...more] = String(ev.postback.data || '').split(':');
  if (!id) return;
  if (act === 'cu' || act === 'cs') return setCustomer(env, db, ev, act, id, more.join(':'));
  if (act === 'fx' || act === 'st') return fixLine(env, db, ev, act, [id, ...more]);
  const b = await db.get('inbox/' + id);
  if (!b) return reply(env, ev.replyToken, [{ type: 'text', text: 'ไม่พบบิลนี้แล้ว (อาจพิมพ์หรือยกเลิกไปแล้ว)' }]);
  if (act === 'ok') {
    if (b.status !== 'draft') return reply(env, ev.replyToken, [{ type: 'text', text: 'บิลนี้ยืนยันไปแล้ว' }]);
    const { bill, settings } = await confirmDraft(env, db, id, b, who);
    return reply(env, ev.replyToken, [receiptFlex(id, bill, settings, env)]);
  }
  if (act === 'pr') return; // print buttons are links; nothing to do
  if (act === 'no') {
    await db.del('inbox/' + id);
    return reply(env, ev.replyToken, [{ type: 'text', text: 'ยกเลิกบิลแล้ว ส่งออเดอร์ใหม่ได้เลย' }]);
  }
}

async function billFlex(id, b, shop, edited, env) {
  const ek = env ? await editKey(env, id) : '';
  const row = (i, n) => ({
    type: 'box', layout: 'horizontal', spacing: 'sm', action: { type: 'postback', label: 'แก้', data: `fx:${id}:${n}`, displayText: `แก้ ${i.raw || i.name}`.slice(0, 300) }, contents: [
      { type: 'text', text: String(i.qty), flex: 1, size: 'sm' },
      { type: 'text', text: `${i.name} ${uDesc(i)}${i.auto ? (i.auto === 'c' ? ' · ราคาครั้งก่อน' : ' · ราคาล่าสุดร้าน') : ''}${i.warn ? ` ⚠️ ราคาปกติ ${money(i.warn)} ตรวจด้วย` : ''}${i.more ? ` ⚠️ ราคาร้านล่าสุด ${money(i.more)}` : ''}${i.pq ? ' ⚠️ ไม่ชัวร์ว่าราคาเป็นของรายการนี้' : ''}${i.sum ? ` ⚠️ ในตั๋วเขียนยอด ${money(i.sum)} ตรวจราคา` : ''}`, flex: 7, size: 'sm', wrap: true, color: !i.pid ? '#C0392B' : i.warn || i.sum ? '#B9770E' : '#111111' },
      { type: 'text', text: i.price === '' ? '-' : Number(i.price).toLocaleString('en-US'), flex: 3, size: 'sm', align: 'end' },
    ],
  });
  const unknown = b.items.filter(i => !i.pid).length;
  const units = b.items.reduce((a, i) => a + (+i.qty || 0), 0);
  return {
    type: 'flex', altText: `บิล ${b.customer || ''} ${b.items.length} รายการ`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm', contents: [
          { type: 'text', text: edited ? 'บิลเงินสด (ร่าง แก้แล้ว)' : 'บิลเงินสด (ร่าง)', weight: 'bold', size: 'lg' },
          ...(shop ? [{ type: 'text', text: shop, size: 'xs', color: '#888888' }] : []),
          { type: 'text', text: 'ลูกค้า: ' + (b.customer || '(ไม่ได้บอก) แตะเพื่อใส่ชื่อ') + (b.customer ? '  ✎' : ''), size: 'md', weight: 'bold', wrap: true, color: b.customer ? '#111111' : '#C0392B', action: { type: 'postback', label: 'ลูกค้า', data: 'cu:' + id, displayText: 'แก้ชื่อลูกค้า' } },
          { type: 'separator', margin: 'md' },
          ...b.items.map((i, n) => row(i, n)),
          { type: 'separator', margin: 'md' },
          { type: 'text', text: `[Total Unit ${units}]`, size: 'sm' },
          ...(unknown ? [{ type: 'text', text: `สีแดง = ไม่แน่ใจว่าเป็นสินค้าไหน หรือไม่มีขนาดนี้ในรายการ ${unknown} รายการ แตะที่รายการเพื่อเลือกสินค้าที่ถูก`, size: 'xs', color: '#C0392B', wrap: true }] : []),
          { type: 'text', text: 'แก้หลายอย่าง กดปุ่ม ✏️ แก้บิลนี้ | ผิดตัวเดียว แตะที่รายการนั้น หรือกดค้างที่บิลนี้ > ตอบกลับ แล้วพิมพ์แก้ เช่น "อายิ500 ไม่ใช่ 1000" "เพิ่มน้ำปลา 2 ลัง"\nส่งออเดอร์ใหม่มาได้เลยหลายบิลพร้อมกัน แต่ละข้อความเป็นบิลใหม่\nบิลค้างทั้งหมด ดูที่เมนู 📋 ออเดอร์วันนี้', size: 'xs', color: '#888888', wrap: true, margin: 'md' },
          ...(ek && env.ORIGIN ? [{ type: 'button', style: 'primary', color: '#0B7A55', height: 'sm', margin: 'md', action: { type: 'uri', label: '✏️ แก้บิลนี้ (จำนวน/สินค้า/ราคา)', uri: env.ORIGIN + '/e/' + id + '?k=' + ek } }] : []),
          ...(b.heard ? [{ type: 'text', text: 'ได้ยินว่า: ' + b.heard, size: 'xs', color: '#888888', wrap: true }] : []),
        ],
      },
      footer: {
        type: 'box', layout: 'horizontal', spacing: 'md', contents: [
          { type: 'button', style: 'secondary', action: { type: 'postback', label: 'ยกเลิก', data: 'no:' + id, displayText: 'ยกเลิก' } },
          { type: 'button', style: 'primary', color: '#1E8E3E', action: { type: 'postback', label: 'ยืนยัน', data: 'ok:' + id, displayText: 'ยืนยัน' } },
        ],
      },
    },
  };
}

// "(800.00/ลัง)" like the shop bill, or "(ลัง)" when there is no unit price
// unit price shown on every line: the one written, or the line total divided by the quantity
function uDesc(i) { const q = +i.qty || 0; const e = +i.each > 0 ? +i.each : (q > 0 && i.price !== '' && +i.price > 0 ? Math.round(+i.price / q * 100) / 100 : 0); return e ? `(${money(e)}/${i.unit || ''})` : (i.unit ? `(${i.unit})` : ''); }
const APP_URL = 'https://tawatta.github.io/voice-bill-app/';
function rnd(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(x => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join(''); }
const money = n => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function thDate(ms) {
  const d = new Date(ms + 7 * 3600e3); const p = n => String(n).padStart(2, '0'); // Thailand time
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear() + 543} (${p(d.getUTCHours())}:${p(d.getUTCMinutes())})`;
}
function printUrl(env, id, b) { return `${env.ORIGIN}/r/${id}?k=${b.key}&openExternalBrowser=1`; }

// Receipt-looking bubble, same layout as the printed cash bill.
function receiptFlex(id, b, s, env) {
  const T = (text, o = {}) => ({ type: 'text', text: String(text || ' '), size: 'sm', wrap: true, ...o });
  const C = (text, o = {}) => T(text, { align: 'center', ...o });
  const hasP = b.items.some(i => i.price !== '');
  const units = b.items.reduce((a, i) => a + (+i.qty || 0), 0);
  const lines = String(s.lines || '').split('\n').filter(x => x.trim());
  const foot = String(s.foot || '').split('\n').filter(x => x.trim());
  const kv = (k, v) => ({ type: 'box', layout: 'horizontal', contents: [T(k, { flex: 4 }), T(v, { flex: 7 })] });
  return {
    type: 'flex', altText: `บิล ${b.doc} ${b.customer || ''} พร้อมพิมพ์`,
    contents: {
      type: 'bubble', size: 'mega',
      body: {
        type: 'box', layout: 'vertical', spacing: 'xs', contents: [
          C(s.title || 'บิลเงินสด', { weight: 'bold', size: 'md' }),
          ...(s.shop ? [C(s.shop)] : []), ...lines.map(l => C(l, { size: 'xs' })),
          C('พนักงานขาย : ' + (s.staff || 'Admin'), { size: 'xs' }),
          { type: 'separator', margin: 'sm', color: '#000000' },
          kv('Doc No.', b.doc), kv('วันที่ (เวลา)', thDate(b.date)),
          { type: 'separator', margin: 'sm', color: '#000000' },
          T('ชื่อลูกค้า : ' + (b.customer || '')),
          { type: 'separator', margin: 'sm', color: '#000000' },
          T('รายการสินค้า  (Product Description)'),
          ...b.items.map(i => ({ type: 'box', layout: 'horizontal', contents: [
            T(String(i.qty), { flex: 1 }), T(`${i.name} ${uDesc(i)}`, { flex: 7, color: i.pid ? '#000000' : '#C0392B' }),
            T(i.price === '' ? '.........' : money(i.price), { flex: 4, align: 'end' })] })),
          { type: 'separator', margin: 'sm', color: '#000000' },
          T(`[Total Unit ${units}]`),
          { type: 'box', layout: 'horizontal', contents: [T('รวมทั้งสิ้น (Grand total)', { weight: 'bold', flex: 7 }), T(hasP ? money(b.total) : '..............', { weight: 'bold', flex: 4, align: 'end' })] },
          { type: 'separator', margin: 'sm', color: '#000000' },
          ...foot.map(l => C(l, { size: 'xs', weight: 'bold' })),
        ],
      },
      footer: {
        type: 'box', layout: 'vertical', spacing: 'sm', contents: [
          { type: 'button', style: 'primary', color: '#111111', action: { type: 'uri', label: '🖨 พิมพ์บิล', uri: printUrl(env, id, b) } },
          T('บันทึกในประวัติแล้ว แก้ไขหรือพิมพ์ซ้ำได้ในแอป', { size: 'xxs', color: '#888888', align: 'center' }),
        ],
      },
    },
  };
}

// Printable 80mm receipt page (opened from the LINE button in the phone's normal browser).
async function receiptPage(env, id, key, back) {
  const db = fs(env);
  const [b, s] = await Promise.all([db.get('bills/' + id), db.get('config/settings')]);
  if (!b || !b.key || b.key !== key) return new Response('ไม่พบบิล', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  // opening the print page counts as printed, so the board moves it out of "รอพิมพ์"
  if (!b.printedAt) await db.patch('bills/' + id, { printedAt: Date.now() }, ['printedAt']).catch(e => console.log('printedAt', e));
  const backA = back ? `<div style="margin-top:12px"><a href="/o?k=${await boardKey(env)}&t=todo" style="font-size:16px;color:#0b7a55">← กลับหน้าออเดอร์</a></div>` : '';
  const st = s || {};
  // width + left/right shift on the 80mm roll, same settings as the app (ตั้งค่า)
  const pw = Math.min(80, Math.max(48, +st.pw || 72)), px = Math.max(-10, Math.min(10, st.px === '' || st.px == null ? -1.5 : +st.px || 0));
  const ml = `calc(${((80 - pw) / 2).toFixed(2)}mm + ${px}mm)`;
  const e = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hasP = b.items.some(i => i.price !== '');
  const units = b.items.reduce((a, i) => a + (+i.qty || 0), 0);
  const lines = String(st.lines || '').split('\n').filter(x => x.trim()).map(l => `<div class="c">${e(l)}</div>`).join('');
  const html = `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>บิล ${e(b.doc)}</title>
<link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;600;700&display=swap" rel="stylesheet">
<style>@page{size:80mm auto;margin:0}body{margin:0;background:#eee;color:#000}
.rc{width:${pw}mm;box-sizing:border-box;margin:0 auto;background:#fff;padding:2mm 1.5mm 8mm;font:13.5px/1.45 Sarabun,Tahoma,sans-serif}@media print{.rc{margin:0 0 0 ${ml}}}
.c{text-align:center}.t{font-weight:700;font-size:16px}hr{border:0;border-top:1px solid #111;margin:6px 0}
.l{display:flex;justify-content:space-between;gap:8px}.l span:last-child{white-space:nowrap}.kv{display:flex;gap:14px}.kv span:first-child{min-width:7.2em}
.q{display:inline-block;min-width:1.6em}.li{gap:6px;align-items:flex-start}.li .q{flex:0 0 auto;min-width:1.9em}.li .nm{flex:1;min-width:0}.li .ul{white-space:nowrap}.li .pr{flex:0 0 auto;white-space:nowrap}.big{font-weight:700;font-size:15.5px}.big span{white-space:nowrap}hr.tt{margin:5px 0 2px}.tu{line-height:1.25}.gt{align-items:baseline;line-height:1.2}.gtn{font-size:21px;font-weight:800}hr.tb{margin:3px 0 6px}
.ft{white-space:pre-line;text-align:center;margin-top:6px;font-size:15px;font-weight:600;line-height:1.55}
.bar{text-align:center;padding:14px;font:16px Tahoma,sans-serif}.bar button{font-size:20px;padding:12px 30px;border-radius:12px;border:0;background:#111;color:#fff}
@media print{body{background:#fff}.bar{display:none}}</style></head><body>
<div class="bar"><button onclick="print()">🖨 พิมพ์บิลนี้</button><div style="margin-top:8px;font-size:13px;color:#555">เลือกเครื่องพิมพ์ใบเสร็จ แล้วกดพิมพ์</div>${backA}</div>
<div class="rc"><div class="c t">${e(st.title || 'บิลเงินสด')}</div><div class="c">${e(st.shop)}</div>${lines}<div class="c">พนักงานขาย&nbsp; : ${e(st.staff || 'Admin')}</div><hr>
<div class="kv"><span>Doc No.</span><span>${e(b.doc)}</span></div><div class="kv"><span>วันที่ (เวลา)</span><span>${e(thDate(b.date))}</span></div><hr>
<div>ชื่อลูกค้า : ${e(b.customer)}</div><hr><div>รายการสินค้า&nbsp; (Product Description)</div>
${b.items.map(i => `<div class="l li"><span class="q">${e(i.qty)}</span><span class="nm">${e(i.name)} <span class="ul">${e(uDesc(i))}</span></span><span class="pr">${i.price === '' ? '.........' : e(money(i.price))}</span></div>`).join('')}
<hr class="tt"><div class="tu">[Total Unit ${units}]</div><div class="l big gt"><span>รวมทั้งสิ้น (Grand total)</span><span class="gtn">${hasP ? e(money(b.total)) : '..............'}</span></div><hr class="tb">
${st.foot ? `<div class="ft">${e(st.foot)}</div>` : ''}</div>
<script>document.fonts&&document.fonts.ready.then(()=>setTimeout(()=>print(),300))</script></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

// Unique bill number shared with the app (config/counter): one atomic increment, no read-then-write.
async function nextDocNo(env, db, suggest) {
  const root = `projects/${env.PROJECT_ID}/databases/(default)/documents`;
  const api = `https://firestore.googleapis.com/v1/${root}`;
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(api + ':commit', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' },
      body: JSON.stringify({ writes: [{ transform: { document: `${root}/config/counter`, fieldTransforms: [{ fieldPath: 'next', increment: { integerValue: '1' } }] } }] }),
    });
    const j = await res.json().catch(() => ({}));
    if (res.ok) {
      const t = j.writeResults && j.writeResults[0] && j.writeResults[0].transformResults && j.writeResults[0].transformResults[0];
      const after = t ? +fromVal(t) : NaN;
      if (after > 0) {
        let n = after - 1;
        if (n < (+suggest || 1)) { // counter missing or behind the settings number: jump to it
          n = +suggest || 1;
          await db.set('config/counter', { next: n + 1 });
        }
        return n;
      }
      last = 'no result';
    } else last = res.status + ' ' + (j.error && j.error.message || '');
  }
  throw new Error('ออกเลขบิลไม่สำเร็จ ' + last);
}

/* ---------------- /api/read: the app sends text or a voice recording, gets the same reading as the bot ---------------- */
const APP_ORIGINS = ['https://tawatta.github.io'];
function cors(req) {
  const o = req.headers.get('origin') || '';
  return { 'access-control-allow-origin': APP_ORIGINS.includes(o) ? o : APP_ORIGINS[0], 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization', 'access-control-max-age': '86400', vary: 'origin' };
}
// who is calling: a signed-in app user who is a member of the shop (null), else [message, http status]
async function notMember(req, env, db) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return ['no login', 401];
  const lr = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${env.FIREBASE_API_KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: token }) });
  const lj = await lr.json().catch(() => ({}));
  const uid = lr.ok && lj.users && lj.users[0] && lj.users[0].localId;
  if (!uid) return ['login expired', 401];
  return (await db.get('members/' + uid)) ? null : ['not a member', 403];
}
/* "ลงบิล" on a message the bot had left out: read it now as an order (this is the only place ไลน์วันนี้ uses the AI).
   Always ends as a draft in ออเดอร์, even when nothing could be read, so the person can type it in beside the original. */
async function lineMake(req, env) {
  const h = cors(req);
  const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...h, 'content-type': 'application/json' } });
  try {
    const db = fs(env);
    const no = await notMember(req, env, db);
    if (no) return out({ error: no[0] }, no[1]);
    const { id } = await req.json().catch(() => ({}));
    if (!/^\d+$/.test(String(id || ''))) return out({ error: 'ไม่พบข้อความ' }, 400);
    const path = 'lineDay/' + id, e = await db.get(path);
    if (!e || e.unsent) return out({ error: 'ไม่พบข้อความนี้แล้ว' }, 404);
    if (!['text', 'image', 'audio'].includes(e.type)) return out({ error: 'บอทอ่านไฟล์แบบนี้ไม่ได้ เปิดดูในไลน์แล้วพิมพ์เอง' }, 400);
    // pressed on two devices, or twice: one bill only
    if (+e.mk && Date.now() - e.mk < 60e3) return out({ error: 'กำลังลงให้อยู่ รอสักครู่' }, 409);
    if (e.st === 'bill' && e.draft && ((await db.query('inbox', 'tk', 'EQUAL', e.draft)).length || (await db.query('bills', 'tk', 'EQUAL', e.draft)).length || (await db.query('inbox', 'tks', 'ARRAY_CONTAINS', e.draft)).length || (await db.query('bills', 'tks', 'ARRAY_CONTAINS', e.draft)).length)) return out({ ok: true, draft: e.draft });
    await db.patch(path, { mk: Date.now() }, ['mk']);
    const L = {};
    const input = { force: true, msgId: String(id), sentAt: +e.at || Date.now(), group: { gid: e.gid || '', key: 'x' + id }, log: L };
    if (e.type === 'text') input.text = String(e.text || '');
    else {
      input.kind = e.type;
      try { input.media = await lineContent(env, id); }
      catch { await db.patch(path, { mk: 0 }, ['mk']); return out({ error: 'ไฟล์นี้หมดอายุใน LINE แล้ว ให้พิมพ์บิลเอง' }, 410); }
    }
    // an answer to a ticket that is already a bill: same customer
    if (e.ref) { const b = await db.get('bills/' + e.ref).catch(() => null); if (b) input.cust = b.customer || ''; }
    const who = e.who || 'LINE';
    try { await order({ ...env, deadline: Date.now() + 25000 }, db, { source: {} }, who, input); }
    catch (err) { console.error('line-make', err && err.stack || err); }
    if (L.st !== 'bill') await groupHold(env, db, input, who, 'บอทอ่านไม่สำเร็จ พิมพ์รายการเองจากต้นฉบับ');
    await db.patch(path, { st: 'bill', draft: L.draft, sus: 0, why: '', mk: 0, ok: 0, byHand: 1 }, ['st', 'draft', 'sus', 'why', 'mk', 'ok', 'byHand']);
    return out({ ok: true, draft: L.draft });
  } catch (e) {
    console.log('line-make', e && e.stack || e);
    return out({ error: String(e && e.message || e).slice(0, 200) }, 500);
  }
}
async function apiRead(req, env) {
  const h = cors(req);
  const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...h, 'content-type': 'application/json' } });
  try {
    const db = fs(env);
    const no = await notMember(req, env, db);
    if (no) return out({ error: no[0] }, no[1]);
    const b = await req.json();
    const env2 = { ...env, deadline: Date.now() + 25000 };
    if (b.image && String(b.image).length > 8000000) return out({ error: 'รูปใหญ่เกินไป' }, 413);
    const input = b.image ? { kind: 'image', media: { type: 'image/jpeg', body: Uint8Array.from(atob(b.image), c => c.charCodeAt(0)).buffer } } : b.audio ? { kind: 'audio', heardHint: String(b.text || '').slice(0, 1000), media: { type: 'audio/wav', body: Uint8Array.from(atob(b.audio), c => c.charCodeAt(0)).buffer } } : { text: String(b.text || '').slice(0, 4000) };
    if (b.buy && b.image) return out(await readBuy({ ...env2, deadline: Date.now() + 38000 }, String(b.image), b));
    return out(await readOnly(env2, db, input));
  } catch (e) {
    console.log('api/read', e && e.stack || e);
    return out({ error: String(e && e.message || e).slice(0, 200) }, 500);
  }
}
// A supplier's bill (what the shop bought) or an expense receipt, read from a photo for the app's ซื้อเข้า page.
async function readBuy(env, image, { bags = '', check = '' } = {}) {
  const prompt = `รูปนี้คือบิล/ใบส่งของ/ใบเสร็จที่ร้านขายส่งของชำ "จ่ายเงินออกไป" (ซื้อสินค้ามาขาย จากร้านส่ง/บริษัท หรือเป็นค่าใช้จ่าย เช่น ค่าน้ำมัน ค่าไฟ) อ่านแล้วตอบเป็น JSON เท่านั้น:
{"vendor": ชื่อร้าน/บริษัทที่ออกบิล, "docNo": เลขที่บิล, "date": วันที่ในบิล YYYY-MM-DD เป็น ค.ศ. (ถ้าเป็น พ.ศ. ให้ลบ 543), "total": ยอดรวมที่ต้องจ่ายทั้งสิ้น,
 "kind": "goods" ถ้าซื้อสินค้ามาขายต่อ หรือ "expense" ถ้าเป็นค่าใช้จ่าย, "cat": ถ้าเป็นค่าใช้จ่ายให้เลือกจาก ค่าน้ำมัน ค่าไฟ ค่าน้ำ ค่าแรง ค่าเช่า ค่าซ่อม ค่าขนส่ง อื่นๆ,
 "items": [{"name": ชื่อสินค้าตามที่เขียนในบิล, "qty": จำนวน, "unit": หน่วย เช่น ลัง แพ็ค กระสอบ โหล, "each": ราคาต่อหน่วย, "total": ยอดเงินของบรรทัด}],
 "note": สรุปสั้นๆ ว่าซื้ออะไร ไม่เกิน 60 ตัวอักษร}
ตัวเลขให้เป็นตัวเลขล้วน ไม่มีจุลภาค ถ้าอ่านค่าไหนไม่ออกให้เว้นไว้ (ไม่ต้องเดา) ส่วนลดท้ายบิลให้หักออกจาก total แล้ว

บิลถุงพลาสติกจากโรงงาน (ลายมือ มีขนาดถุงเช่น 6x14 12x26) ให้ใส่ "bag" เพิ่มในทุกบรรทัดที่เป็นถุง:
"bag": {"type": ชนิดถุงตามที่เขียนท้ายขนาด, "packs": จำนวนห่อรวมของบรรทัด (เลขหน้าคำว่า ห่อ), "sizes": [{"size": "6x14", "n": จำนวนห่อของขนาดนั้น}]}
- หนึ่งบรรทัดมักมีหลายขนาดเขียนติดกันไม่เว้นวรรค เช่น "6x147x158x16" คือ 6x14, 7x15, 8x16 ตัวคูณเขียนคล้ายตัว r หรือ n ให้แยกครบทุกขนาด
- เลขเล็กในวงโค้งที่ลอยอยู่ "เหนือ" แต่ละขนาด คือจำนวนห่อของขนาดนั้น เรียงซ้ายไปขวาตรงกับขนาด บางทีลอยไปอยู่ในช่องหรือบนเส้นของบรรทัดบน เลขพวกนี้ไม่ใช่รายการแยก ห้ามสร้างบรรทัดใหม่
- ตรวจเอง: เลขเหนือขนาดบวกกันต้องเท่ากับจำนวนห่อท้ายบรรทัด ถ้าไม่เท่าให้ดูรูปใหม่ ถ้ายังอ่านไม่ออกให้เว้น n ของตัวนั้น ห้ามแต่งเลขให้ลงตัว
- ช่องจำนวนที่ลงท้ายด้วย C (เช่น 93C) ให้ qty = 93, unit = "C" ซึ่ง 1C = 10 โล และหน่วยละเป็นราคาต่อโล ดังนั้น 93 x 10 x 50 = 46500 ถ้าเขียนว่า มัด ให้ unit = "มัด" และจำนวนมัด x หน่วยละ = จำนวนเงิน
- เครื่องหมาย " หรือ 〃 ในช่องชนิดคือเหมือนบรรทัดบน ให้ใส่ชนิดเดียวกับบรรทัดบน
- ตัวอย่าง: ช่องจำนวน "93C" เหนือขนาดมี 5 1 3 5 12 5 ขนาด "6x14 7x15 8x16 9x18 12x20 12x26 หนา" ท้ายบรรทัด "31 ห่อ" หน่วยละ 50 เงิน 46,500 → {"name":"ถุงหนา","qty":93,"unit":"C","each":50,"total":46500,"bag":{"type":"หนา","packs":31,"sizes":[{"size":"6x14","n":5},{"size":"7x15","n":1},{"size":"8x16","n":3},{"size":"9x18","n":5},{"size":"12x20","n":12},{"size":"12x26","n":5}]}}
บิลที่ไม่ใช่ถุงไม่ต้องใส่ "bag"${bags ? `\nถุงที่ร้านมีขาย (ชนิด: ขนาด) ใช้ช่วยอ่านขนาดที่ไม่ชัด:\n${String(bags).slice(0, 3000)}` : ''}${check ? `\n\nรูปนี้อ่านไปแล้วรอบหนึ่งแต่ตัวเลขไม่ลงตัวตามนี้ ให้ดูตรงนั้นใหม่อย่างละเอียด แล้วตอบทั้งบิลใหม่:\n${String(check).slice(0, 1500)}` : ''}`;
  const opt = { first: env.IMAGE_MODEL || 'gemini-3.5-flash', firstMs: 24000 };
  const txt = await callGemini(env, [{ text: prompt }, { inlineData: { mimeType: 'image/jpeg', data: image } }], { responseMimeType: 'application/json' }, opt);
  let j; try { j = JSON.parse(txt.replace(/^```(?:json)?|```$/g, '').trim()); } catch { throw new Error('AI อ่านบิลไม่ออก ลองถ่ายใหม่ให้ชัดขึ้น'); }
  const num = v => { const n = +String(v ?? '').replace(/,/g, ''); return n > 0 ? Math.round(n * 100) / 100 : ''; };
  const bagOf = b => { const l = (b && Array.isArray(b.sizes) ? b.sizes : []).slice(0, 20).map(s => ({ size: String((s && s.size) || '').slice(0, 12), n: num(s && s.n) })).filter(s => s.size); return l.length ? { bag: { type: String(b.type || '').slice(0, 40), packs: num(b.packs), sizes: l } } : {}; };
  return { vendor: String(j.vendor || '').slice(0, 80), docNo: String(j.docNo || '').slice(0, 40), date: String(j.date || ''), total: num(j.total), kind: j.kind === 'expense' ? 'expense' : 'goods', cat: String(j.cat || ''), note: String(j.note || '').slice(0, 120), weak: opt.better ? 0 : 1,
    items: (Array.isArray(j.items) ? j.items : []).slice(0, 80).map(i => ({ name: String(i.name || '').slice(0, 80), qty: num(i.qty) || 1, unit: String(i.unit || ''), each: num(i.each), total: num(i.total), ...bagOf(i.bag) })).filter(i => i.name || i.bag) };
}
// Same reading as a LINE order, without drafts or replies.
async function readOnly(env, db, input) {
  const cat = await db.get('config/catalog');
  const products = parseCatalog(cat && cat.list);
  const customers = (cat && cat.customers) || [];
  const byId = new Map(products.map(p => [p.id, p]));
  let text = input.text || '', heard = '';
  if (input.media) {
    input.vocab = products.map(p => [p.name, ...p.aliases].join(' / ')).join('\n');
    input.people = customers.slice(0, 300).join(', ');
    heard = text = (await transcribe(env, input)).trim();
    if (input.kind === 'image') { const w = warehouseOnly(text); heard = text = sizeWords(w.text); input.skipped = w.skipped; }
    if (!text) return { customer: '', items: [], heard: '' };
  }
  text = maiLines(text);
  const readN = input.kind === 'image' ? slipLines(text) : 0;
  const list = products.length <= 1200 ? products : shortlist(products, text);
  const hab = await habits(db, text, customers, null, byId).catch(() => null);
  if (hab) { const have = new Set(list.map(p => p.id)); hab.list.forEach(h => { if (!have.has(h.p.id)) list.push(h.p); }); }
  const r = await gemini(env, { text, kind: input.kind, file: input.file, inline: input.inline, habits: hab }, list, customers, null);
  const items0 = (r.items || []).filter(x => x && (x.id || x.said)).map(x => {
    const { p, see } = pickFor(products, byId, x, input, hab);
    return { pid: p ? p.id : null, see, name: p ? p.name : cleanName(see || '?'), raw: String(x.said || ''), qty: +x.qty || 1, unit: String(x.unit || (p && hab && (hab.list.find(h => h.p.id === p.id) || {}).unit) || (p && p.unit) || 'ลัง'),
      each: calcOf(x) ? calcOf(x) : +x.each > 0 ? +x.each : '', price: calcOf(x) ? Math.round(calcOf(x) * (+x.qty || 1) * 100) / 100 : +x.total > 0 ? +x.total : (+x.each > 0 ? Math.round(+x.each * (+x.qty || 1) * 100) / 100 : ''),
      calc: calcOf(x) ? String(x.calc) : '' };
  });
  readTotals(items0, text);
  const items = perUnit(fixItems(items0, text, null, false), text);
  for (const i of items) { if (i.see) i.raw = i.see; delete i.see; delete i.calc; delete i.grp; syncLine(i); }
  let customer = String(r.customer || '').trim();
  if (customer && !mentioned(customer, text)) customer = '';
  customer = cleanCust(customer);
  // a guess from a short name is left to the app, which shows it with a way back
  if (customer && cat) { const f = findCust(customer, cat.official, cat.alias, cat.officialN); if (f.name && !f.guess) customer = f.name; }
  return { customer, items, heard, readN, weak: input.weak ? 1 : 0, skipped: (input.skipped || []).slice(0, 40) };
}

/* ---------------- product list ---------------- */
function parseCatalog(s) {
  return String(s || '').split('\n').filter(Boolean).map(l => {
    const [id, name, unit, aliases, units, rank] = l.split('|');
    return { id, name, unit: unit || '', aliases: aliases ? aliases.split('/').filter(Boolean) : [], units: units || '', rank: +rank || 0 };
  });
}
function shortlist(products, text, max = 150) {
  if (products.length <= max) return products;
  const T = new Set(grams(norm(text)));
  return products.map(p => {
    let best = 0;
    for (const c of [p.name, ...p.aliases]) { const g = grams(norm(c)); let n = 0; g.forEach(x => { if (T.has(x)) n++; }); best = Math.max(best, n / g.length + n * 0.01); }
    return [best, p];
  }).sort((a, b) => b[0] - a[0]).slice(0, max).map(x => x[1]);
}

/* ---------------- Gemini ---------------- */
// Free tier (checked in AI Studio for this project, Dec 2026): Flash-Lite models 500 requests/day and 15/minute each,
// Flash models only 20/day and 5/minute each. So: photos try the Flash models first (better at handwriting), everything
// falls back through the free Flash-Lite models, and a model that said "used up" is skipped for a while.
// Optional GEMINI_PAID_KEY (a key from a second Google project WITH billing and a budget cap) is used only when every
// free model is used up, so the shop pays only for the overflow.
let backupModels = null, flashModels = [];
const tired = {}; // model -> time it may be tried again
async function modelsToTry(env) {
  if (!backupModels) {
    backupModels = [];
    try {
      const j = await (await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': env.GEMINI_KEY }, signal: AbortSignal.timeout(3000) })).json();
      const ok = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && !/image|tts|audio|live|embed|think|preview|exp/.test(m.name)).map(m => m.name.replace(/^models\//, ''));
      const newest = (a, b) => b.localeCompare(a, 'en', { numeric: true });
      backupModels = ok.filter(n => /flash-lite/.test(n) && n !== env.AI_MODEL).sort(newest).slice(0, 2);
      flashModels = ok.filter(n => /flash/.test(n) && !/lite/.test(n) && n !== env.IMAGE_MODEL).sort(newest).slice(0, 2);
    } catch (e) { console.log('models', e); }
  }
  return [env.AI_MODEL, ...backupModels];
}

async function callGemini(env, parts, cfg, opt = {}) {
  let last, quota = false;
  const lites = await modelsToTry(env);
  // the better (Flash) models get a time cap so the fast one still has time to answer before LINE gives up
  const firsts = opt.first ? [opt.first, ...flashModels.filter(m => m !== opt.first)] : [];
  const models = [...firsts, ...lites.filter(m => !firsts.includes(m))];
  let skipFirsts = false;
  for (let i = 0; i < models.length; i++) {
    const isFirst = firsts.includes(models[i]);
    if (isFirst && skipFirsts) continue;
    if ((tired[models[i]] || 0) > Date.now()) { quota = true; continue; }
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = (env.deadline || Date.now() + 23000) - Date.now();
      if (left < 2500) throw last || new Error('AI ตอบช้าเกินไป');
      const wait = isFirst ? Math.min(left - 1500, opt.firstMs || 14000) : left - 1500;
      const r = await geminiOnce(env, env.GEMINI_KEY, models[i], parts, cfg, wait);
      if (r.txt) { if (i) console.log('used backup model', models[i]); opt.used = models[i]; opt.better = isFirst; return r.txt; }
      last = r.err;
      if (r.status === 400 && cfg.thinkingConfig && /think/i.test(r.msg)) { cfg = { ...cfg }; delete cfg.thinkingConfig; attempt--; continue; } // a model without this setting
      if (r.slow) { if (isFirst) { skipFirsts = true; break; } throw last; } // the better model was too slow: use the fast one
      if (r.status === 429) { quota = true; tired[models[i]] = Date.now() + (/PerDay/i.test(r.msg) ? 60 * 60e3 : 60e3); break; } // used up: try the next model
      if (r.status === 404 || isFirst) break;
      if (r.status && r.status < 500 && r.status !== 200) throw last;
      await new Promise(res => setTimeout(res, 1000));
    }
  }
  // every free model is used up: one try on the paid key, if the owner added one
  if (quota && env.GEMINI_PAID_KEY) {
    const left = (env.deadline || Date.now() + 23000) - Date.now();
    const pparts = parts.some(p => p.fileData) ? (opt.inline ? parts.map(p => p.fileData ? { inlineData: opt.inline() } : p) : null) : parts;
    if (pparts && left > 3000) {
      const model = env.PAID_MODEL || env.AI_MODEL;
      const r = await geminiOnce(env, env.GEMINI_PAID_KEY, model, pparts, cfg, left - 1500, 'paid_');
      if (r.txt) { console.log('used paid key', model); opt.used = 'paid_' + model; return r.txt; }
      console.log('paid key failed', r.status, r.msg);
    }
  }
  throw last || new Error('AI ฟรีใช้ครบโควตาแล้ว (429) รอสักครู่แล้วส่งใหม่');
}
async function geminiOnce(env, key, model, parts, cfg, wait, tag = '') {
  let res;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      signal: AbortSignal.timeout(wait),
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, ...cfg } }),
    });
  } catch (e) {
    console.log('slow', model);
    return { slow: true, err: new Error('AI ตอบช้าเกินไป ลองส่งใหม่อีกครั้ง') };
  }
  const j = await res.json().catch(() => ({}));
  if (res.ok) {
    const m = j.usageMetadata || {};
    useAI(tag + model, { n: 1, i: m.promptTokenCount, o: (m.candidatesTokenCount || 0) + (m.thoughtsTokenCount || 0) });
    const c = j.candidates && j.candidates[0];
    const txt = c && c.content && (c.content.parts || []).map(p => p.text || '').join('');
    if (txt) return { txt };
    return { status: 200, err: new Error('AI ไม่ตอบ ' + ((c && c.finishReason) || (j.promptFeedback && j.promptFeedback.blockReason) || '')) };
  }
  const msg = (j.error && j.error.message) || '';
  console.log('gemini', tag + model, res.status, msg.slice(0, 300));
  if (res.status === 429) useAI(tag + model, { e: 1 });
  return {
    status: res.status, msg: msg + ' ' + JSON.stringify((j.error && j.error.details) || '').slice(0, 2000),
    err: new Error(res.status === 429 ? 'AI ฟรีใช้ครบโควตาแล้ว (429) รอสักครู่แล้วส่งใหม่' : res.status >= 500 ? `AI ไม่ว่าง (${res.status})` : `AI ${res.status} ${msg.slice(0, 80)}`),
  };
}

// Step 1 for photos and voice: write down exactly what is there, as plain text.
// Typhoon OCR (free Thai document reader, opentyphoon.ai). Used first for photos when TYPHOON_KEY is set.
function b64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
async function typhoonOCR(env, media) {
  const left = (env.deadline || Date.now() + 23000) - Date.now();
  if (left < 12000) throw new Error('not enough time');
  const url = `data:${media.type || 'image/jpeg'};base64,${b64(media.body)}`;
  const prompt = 'Extract all text from the image. Return the text exactly as it appears, line by line, in its original language (Thai). Keep numbers, symbols like @ * = and line order. Return JSON with a single key "natural_text".';
  for (const model of [env.TYPHOON_MODEL, 'typhoon-ocr', 'typhoon-ocr-preview'].filter(Boolean)) {
    const res = await fetch('https://api.opentyphoon.ai/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(Math.min(12000, left - 8000)),
      headers: { authorization: 'Bearer ' + env.TYPHOON_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 4096, temperature: 0.1, top_p: 0.6, repetition_penalty: 1.2,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url } }] }] }),
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 404 || (res.status === 400 && /model/i.test(JSON.stringify(j)))) continue;
    if (!res.ok) throw new Error('Typhoon ' + res.status + ' ' + JSON.stringify(j.error || j).slice(0, 120));
    let t = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
    try { const o = JSON.parse(t.replace(/^```(?:json)?\s*|\s*```$/g, '')); if (o && o.natural_text) t = o.natural_text; } catch (e) {}
    return String(t).trim();
  }
  throw new Error('Typhoon: no OCR model');
}

/* The shop writes prices PER UNIT ("ทิชชู่ สองลัง 610" = 610 a ลัง, 1,220 in all). A lone number at the end of the
   item's line is the unit price unless the line says รวม / = / ทั้งหมด. */
function perUnit(items, text) {
  const lines = String(text || '').split('\n');
  for (const i of items) {
    const q = +i.qty || 0; if (q <= 1 || !i.raw || i.calc || i.grp) continue;
    const r = norm(i.raw); if (r.length < 2) continue;
    const l = lines.find(x => norm(x).includes(r)) || lines.find(x => mentioned(i.raw, x));
    if (!l || /รวม|=|ทั้งหมด|\*|x\s*\d|×/.test(l)) continue;
    const m = l.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(?:บ\.?|บาท|-)?\s*$/); if (!m) continue;
    const n = +m[1]; if (!(n > 0) || n === q) continue;
    const e = +i.each > 0 ? +i.each : 0, pr = +i.price || 0;
    if ((!e && Math.abs(pr - n) < 0.01) || (e && Math.abs(e * q - n) < 0.6 && Math.abs(e - n) > 0.01)) {
      i.each = n; i.price = Math.round(n * q * 100) / 100;
    }
  }
  return items;
}
async function transcribe(env, input) {
  if (input.kind === 'image' && env.TYPHOON_KEY && env.USE_TYPHOON === '1') { // off: misread handwritten slips in the first real test (2026-12-16)
    try {
      const t = await typhoonOCR(env, input.media);
      if (t.length > 5) { input.ocr = 'typhoon'; return t; }
    } catch (e) { console.log('typhoon failed, using Gemini', String(e && e.message || e)); }
  }
  const f = await geminiUpload(env, input.media);
  const groupHead = input.group && !input.force && input.kind === 'image' ? `รูปนี้ส่งมาในกลุ่ม LINE ของร้าน บรรทัดแรกสุดต้องตอบชนิดของรูปก่อนเสมอ อย่างใดอย่างหนึ่ง:
"ชนิด: ตั๋ว" = รายการสินค้าที่ลูกค้าสั่ง (ใบสั่งลายมือ กระดาษจด ภาพแชทสั่งของ หรือรูปที่มีชื่อสินค้ากับจำนวน)
"ชนิด: หน้ายอดรวม" = กระดาษลายมือที่มีแค่ยอดเงินรวมของตั๋วใบอื่น ไม่มีรายการสินค้าเลย เช่น "รวม 2 ใบ ยอด 24910" (ตัวหนังสือจางๆ กลับด้านที่ทะลุมาจากอีกหน้า ไม่นับและไม่ต้องคัดลอก)
"ชนิด: บิลพิมพ์" = บิลเงินสดที่ร้านโชคชูพิมพ์ออกมาแล้ว (กระดาษใบเสร็จยาว มีหัวร้านโชคชู Doc No ชื่อลูกค้า Grand total) มักมีลายมือปากกาเขียนเพิ่ม
"ชนิด: ใบส่งของ" = บิลหรือใบส่งของจากบริษัทอื่นที่มาส่งของให้ร้าน
"ชนิด: อื่นๆ" = รูปทั่วไปที่ไม่มีรายการสินค้า เช่น รูปโกดัง รูปสินค้า รูปคน
ถ้าเป็น "บิลพิมพ์" ตอบแค่บรรทัดเหล่านี้: "ชนิด: บิลพิมพ์" / "เลขที่บิล: <เลข Doc No ตามที่พิมพ์ เช่น 501 หรือ 501-A>" / "ลูกค้า: <ชื่อลูกค้าในบิล>" / "คนส่ง: <ชื่อที่เขียนด้วยปากกา มักอยู่ด้านบนคู่กับวันที่ เช่น 'พี่ไผ่ 19/12' ไม่ใช่ชื่อลูกค้า ไม่ใช่ชื่อสินค้า ถ้าไม่มีให้เว้นว่าง>" / "ยอด: <Grand total>"
ถ้าเป็น "หน้ายอดรวม" ตอบแค่: "ชนิด: หน้ายอดรวม" / "รวม: <จำนวนใบ> ใบ" (ถ้าไม่ได้เขียนไว้ ไม่ต้องมีบรรทัดนี้) / "ยอด: <ตัวเลขยอดเงิน>"
ถ้าเป็น "ใบส่งของ" หรือ "อื่นๆ" ตอบแค่บรรทัดชนิด
ถ้าเป็น "ตั๋ว" ให้ตอบบรรทัดชนิดแล้วคัดลอกตามวิธีด้านล่าง

` : '';
  const prompt = input.kind === 'image'
    ? groupHead + `นี่คือรูปออเดอร์ของร้านขายส่งของชำในไทย อาจเป็น (ก) ใบสั่งเขียนลายมือ (ข) บิลเงินสดที่พิมพ์ออกมา (ค) ภาพแชท LINE หรือ (ง) รูปที่มีตัวเลขพิมพ์แปะทับ ให้คัดลอกออกมาเป็นข้อความทีละบรรทัดตามจริง
บรรทัดแรก: "ลูกค้า: ..." 
- บิลที่พิมพ์: ใช้ค่าในช่อง "ชื่อลูกค้า" เท่านั้น (ลายมือปากกาด้านบนบิล เช่น ชื่อคนและวันที่ ไม่ใช่ลูกค้า ไม่ต้องคัดลอก)
- ใบสั่งลายมือ: ชื่อบรรทัดบนสุด (ไม่เอาวันที่ เช่น 16/12) ถ้ามีตัวเลขเขียนอยู่กับชื่อลูกค้าด้านบน เช่น "8309" กับ "ซอยไก่" ให้รวมเป็นชื่อเดียว "8309 ซอยไก่" ห้ามตัดตัวเลขทิ้ง
- แชทหรือรูปที่มีตัวหนังสือ/ตัวเลขเขียนหรือพิมพ์แปะทับเพิ่มทีหลัง (สีต่างจากข้อความเดิม เช่น สีแดง หรืออยู่นอกกรอบแชท) สิ่งที่แปะไว้นั้นมักเป็นชื่อลูกค้า และอาจเป็นตัวเลขล้วนก็ได้ เช่น "331"
- คำว่า "สั่ง<ชื่อ>" เช่น "สั่งวินวิน" คือร้านที่ไปสั่งของมา ไม่ใช่ลูกค้า (ถ้าไม่มีชื่อลูกค้าอื่นเลยค่อยเว้นว่าง)
จากนั้นรายการสินค้าบรรทัดละรายการ ในรูปแบบ "ชื่อสินค้า | จำนวน | หน่วย | @ราคาต่อหน่วย | =ยอดรวมบรรทัด" (ช่องที่ไม่มีให้เว้นว่าง)
- บิลที่พิมพ์: แต่ละบรรทัดเป็น "จำนวน ชื่อสินค้า (ราคาต่อหน่วย/หน่วย) ยอดรวม" เช่น "3 อร่อยดีเล็ก (800.00/ลัง) 2,400.00" → "อร่อยดีเล็ก | 3 | ลัง | @800 | =2400" ถ้าบรรทัดยาวจนชื่อหรือราคาต่อหน่วยตกไปบรรทัดถัดไป ให้รวมเป็นรายการเดียว
- ลายมือ: มักเขียน "ชื่อสินค้า จำนวน หน่วย @ราคา" ตัว @ เขียนด้วยมือมักดูคล้ายเลข 8 หรือ ช/ง ที่อยู่หน้าราคา เช่น "ลัง 8865" คือ ลัง @865, "ลัง81005" คือ ลัง @1005 ตัวเลขที่อยู่หลังหน่วยคือราคาต่อหน่วย หน่วยมักเขียนย่อ เช่น "ล" "ลง" = ลัง, "กล" = กล่อง ส่วน "ล" หรือ "ญ" ตัวเดียวที่อยู่ต่อท้ายชื่อสินค้า (ก่อนจำนวน) คือขนาด ล = เล็ก, ญ = ใหญ่ เช่น "อร่อย ล  1 ลัง" → "อร่อย ล | 1 | ลัง" ต้องคัดลอกไว้กับชื่อ หน่วย "โล" เขียนหวัดมักดูเหมือน "ใบ" หรือ "ใจ" ตัวเลขที่วงกลมไว้หรือเลขไทยที่ดูเหมือนวงกลม เช่น ๕ คือจำนวน ตัวเลขไทย ๑๒๓ ให้แปลงเป็นเลขอารบิก
- ถ้าราคาเขียนเป็นสูตร เช่น "20*76" ให้คัดลอกตามที่เขียน ขนาดแบบ "6/11" ในชื่อสินค้าคือ 6*11 ไม่ใช่วันที่
- ปีกกา } วงเล็บ หรือเส้นที่ลากรวมหลายบรรทัด แล้วเขียนราคาไว้ครั้งเดียว เช่น "ถุงมือ L 3 แพ็ค" กับ "ถุงมือ M 2 แพ็ค" มีปีกการวมและเขียน 155x5 ช่องยอด 775: 155 คือราคาต่อหน่วยของทุกบรรทัดในปีกกา 5 คือจำนวนรวม และ 775 คือยอดรวมของทั้งกลุ่ม ให้เขียน @155 ทุกบรรทัดในกลุ่ม เว้นช่องยอดรวมว่าง ไม่ต้องคัดลอก "155x5" และห้ามเอา 775 ไปใส่เป็นยอดของบรรทัดใดบรรทัดหนึ่ง
- ตัวเลขคอลัมน์ขวาสุดของใบสั่ง (มักเขียนแยกบนกระดาษอีกแถบ) ที่เท่ากับ ราคาต่อหน่วย x จำนวน คือยอดรวมบรรทัด ให้ใส่ช่อง =ยอดรวม ไม่ใช่ราคาต่อหน่วย
- ขนาดถุงพลาสติกเขียนเป็น ความกว้างxความยาว เช่น "8x16" "6x14" "9x18" ตัว x มักเขียนเล็กจนดูเหมือนเลข 8 หรือวงกลม ("8816" "6814" คือ 8*16 6*14) ให้คัดลอกเป็น "8*16" ถุงขายเป็น ลูก มัด พับ โล
- บางใบเขียนราคาก่อนจำนวน เช่น "คนอร์ 120g 840 1 ห" = คนอร์ 120g | 1 | ห่อ | @840 (ตัวเลขหลักร้อยขึ้นไปมักเป็นราคา ตัวเลขน้อยๆ 1-20 มักเป็นจำนวน) "ห" มักย่อจาก ห่อ "ลก" = ลูก
- ตัวเลขที่พิมพ์แปะไว้ข้างบรรทัดสินค้า (เช่น 800, 820) คือราคาต่อหน่วยของบรรทัดนั้น ถ้าตัวเลขแปะอยู่คร่อมระหว่างสองบรรทัด ให้เป็นของบรรทัดที่อยู่ระดับเดียวกับตัวเลขมากที่สุด ห้ามใช้ราคาเดียวซ้ำสองบรรทัด (ยกเว้นมีปีกการวม) และต้องคัดลอกทุกบรรทัดสินค้าในรูปให้ครบ แม้บรรทัดนั้นไม่มีราคา
- ไม้เสียบ (ไม้ลูกชิ้น): มักเขียนเป็นแถวตัวเลข "ขนาด - จำนวน" เช่น "6 - 2" "7 - 2" "- 8 - 2" (อาจมีคำว่า ไม้ เขียนหน้าแถวแรก) ให้คัดลอกตามที่เขียนทีละบรรทัดเป็น "6 - 2" ห้ามเดาเป็นสินค้าอื่น (เช่น ถุง 6*14) และห้ามข้ามแถว ถ้ามีราคาเขียนข้างกลุ่ม (เช่น 230) ให้เขียนเป็นบรรทัดแยกหลังกลุ่มนั้น
- เส้นขีดหรือ "—" หรือ "—〃" / "〃" / ″ แทนชื่อ (เขียนสีอะไรก็ได้ รวมถึงสีแดง) แปลว่าชื่อเดียวกับบรรทัดบน ให้เขียนชื่อสินค้าเต็มซ้ำ (เช่น บรรทัดบน "รสดีหมูโล" บรรทัดนี้ "〃 13บ." = "รสดีหมู 13บ.") ขีดซ้ำชื่อไม่ใช่เครื่องหมาย ก ถ้ามีขีดฆ่าแก้ตัวเลข ให้ใช้ตัวเลขใหม่ เครื่องหมายถูก ✓ ไม่ต้องคัดลอก
- ไม่ต้องคัดลอก ชื่อร้าน ที่อยู่ เบอร์โทร เลขที่บิล วันที่ หัวตาราง Total Unit ยอดรวมทั้งบิล ข้อความท้ายบิล หรือคำสั่งอื่นๆ เช่น "รอ" "รอโทรศัพท์" "โอน"
- หัวข้อแบ่งส่วน เช่น "โกดังเพิ่ม" ไม่ใช่สินค้า ไม่ต้องคัดลอก แต่ให้คัดลอกรายการสินค้าทุกส่วนให้ครบ
- เครื่องหมาย ก ของบรรทัดสินค้า (ใบสั่งลายมือ): ดูทั้งหน้าบรรทัดและท้ายบรรทัด (หลังหน่วย) ถ้าบรรทัดไหนมีเครื่องหมายรูปตัว "ก" หรือตะขอโค้งคล้าย ก / ∩ / ᴖ (มักสีแดงหรือสีน้ำเงิน จะเขียนไว้ซ้ายหรือขวาก็ได้) ให้ขึ้นต้นบรรทัดนั้นด้วย "[ก] " เสมอ (ต้องเห็นรูปตัว ก หรือตะขอจริงๆ เส้นตรง ขีดซ้ำชื่อ หรือบรรทัดที่เขียนด้วยหมึกสีแดงเฉยๆ ไม่นับเป็น ก) ถ้ามีแค่เครื่องหมายถูก ✓ ให้ขึ้นต้นด้วย "[✓] " ถ้าไม่มีเครื่องหมายอะไรเลย ไม่ต้องใส่อะไร ดูทีละบรรทัดให้ดีว่าเครื่องหมายอยู่ระดับเดียวกับบรรทัดไหน (ก = ของโกดัง ส่วนบรรทัดอื่นเป็นของหน้าร้าน)
- นับบรรทัดสินค้าในรูปก่อน แล้วคัดลอกให้ครบเท่าจำนวนนั้น เรียงจากบนลงล่าง ห้ามข้ามบรรทัดที่อ่านยาก
- ห้ามเดา ห้ามแต่งเพิ่ม ถ้าในรูปไม่มีตัวหนังสือเลยให้ตอบว่างเปล่า`
    : 'ฟังเสียงนี้ ซึ่งเป็นคนสั่งของร้านขายส่งของชำ (ภาษาไทย) แล้วเขียนสิ่งที่พูดออกมาเป็นข้อความ ไม่ต้องอธิบายอื่น ถ้าไม่มีเสียงพูดให้ตอบว่างเปล่า\nคนพูดมักพูดเร็วและย่อชื่อสินค้า ให้เขียนชื่อสินค้าตามรายการสินค้าของร้านด้านล่างเมื่อเสียงใกล้เคียง (เช่น ได้ยิน "รอเรือ" แต่ในรายการมี "รสดี" ให้เขียน รสดี) และชื่อลูกค้าตามรายชื่อลูกค้า';
  const hints = (input.heardHint ? `\n\nโทรศัพท์ฟังได้ว่า (อาจผิด ให้เชื่อเสียงมากกว่า): ${input.heardHint}` : '') + (input.vocab ? `\n\nรายการสินค้าของร้าน (ชื่อ / ชื่อเรียกอื่น):\n${input.vocab}\n\nลูกค้าที่เคยมี: ${input.people || '-'}${input.kind === 'image' ? '\n(ใช้รายการนี้ช่วยอ่านลายมือที่ไม่ชัดเท่านั้น ให้เขียนคำตามตัวอักษรที่เห็นบนกระดาษ ไม่ต้องเติมให้เป็นชื่อเต็ม เช่น เขียนว่า "องุ่น" ให้ตอบ "องุ่น" ห้ามเปลี่ยนเป็นสินค้าอื่นที่ตัวอักษรไม่เหมือน ถ้าไม่แน่ใจให้เขียนเท่าที่อ่านได้)' : ''}` : '');
  // photos: a stronger model reads handwriting better; falls back to the fast one if it is slow or busy
  const inline = () => ({ mimeType: input.media.type || f.mimeType, data: b64(input.media.body) }); // the paid key's project can't see files uploaded with the free key
  if (input.kind !== 'image') return callGemini(env, [{ text: prompt + hints }, { fileData: { mimeType: f.mimeType, fileUri: f.uri } }], {}, { inline });
  input.file = f; input.inline = inline; // step 2 looks at the picture again
  // Flash thinks at "medium" unless told otherwise and then often missed the time cap, which left the slip to the small model.
  const opt = { first: env.IMAGE_MODEL || 'gemini-3.5-flash', firstMs: 13000, inline };
  const out = await callGemini(env, [{ text: prompt + hints }, { fileData: { mimeType: f.mimeType, fileUri: f.uri } }], { thinkingConfig: { thinkingLevel: 'low' } }, opt);
  input.readBy = opt.used || ''; input.weak = !!opt.used && !opt.better;
  return out;
}

// Step 2: turn the order text into {customer, items} using the shop's product list.
async function gemini(env, input, products, customers, draft) {
  const cat = products.map(p => `${p.id}|${p.name}|${p.unit}|${p.aliases.join('/')}${p.units ? '|' + p.units : ''}`).join('\n');
  const what = input.kind === 'image' ? 'ข้อความด้านล่างคัดลอกมาจากรูปใบสั่งของหรือบิล'
    : input.kind === 'audio' ? 'ข้อความด้านล่างถอดมาจากเสียงพูดสั่งของรวบเดียว (อาจสะกดผิดเป็นคำที่เสียงคล้าย เช่น "รอเรือ" = รสดี ให้เทียบเสียงกับรายการสินค้า)' : 'ข้อความด้านล่างเป็นออเดอร์ที่พิมพ์มา';
  let prompt = `คุณช่วยร้านขายส่งของชำในไทยลงบิล ${what} อาจมีชื่อลูกค้าอยู่ต้น เช่น "เจ๊หนิง เอา..." แล้วตามด้วยสินค้า จำนวน หน่วย และอาจมีราคา
รายการสินค้าของร้าน (id|ชื่อ|หน่วยที่ขายบ่อย|ชื่อเรียกอื่น|หน่วยใหญ่=จำนวนหน่วยเล็ก เช่น ลัง=24) เรียงจากขายบ่อยไปน้อย ถ้าชื่อคล้ายกันหลายตัวและข้อความไม่ได้บอกขนาด/ยี่ห้อชัด ให้เลือกตัวที่ขายบ่อยกว่า (อยู่ข้างบน):
${cat || '(ยังไม่มี)'}

ลูกค้าที่เคยมี: ${customers.slice(0, 300).join(', ') || '(ยังไม่มี)'}
หน่วยที่ใช้: ${UNITS.join(', ')}

ข้อความออเดอร์:
<<<
${input.text}
>>>

ตอบเป็น JSON:
- customer: ชื่อลูกค้า (ตอบเสมอ ถ้าไม่มีจริงๆ ให้เป็นค่าว่าง "") ถ้ามี "ลูกค้า:" / "ชื่อลูกค้า" ให้ใช้ค่านั้น ไม่งั้นคำที่อยู่ก่อนรายการสินค้าแรกคือชื่อลูกค้าทั้งหมด มักขึ้นต้นด้วยคำเรียก เช่น เจ๊ เฮีย ป้า พี่ น้า ลุง อา ยาย ตา ร้าน คุณ และมักมีคำต่อท้ายบอกว่าขายอะไรหรืออยู่ที่ไหน ให้รวมไว้ในชื่อด้วย เช่น "เฮียเล็กหอมกระเทียม" "พี่แจ็คโรงหมี่" "เจ๊หนิงตลาดใหม่" คำต่อท้ายพวกนี้ไม่ใช่สินค้าแม้จะคล้ายชื่อสินค้า (รายการสินค้าจริงมักมีจำนวนตามหลัง) ชื่อลูกค้าอาจอยู่บรรทัดสุดท้ายก็ได้ (บรรทัดที่ไม่มีจำนวนหรือราคา เช่น "ข้าวหมูแดงในดอกไม้") ต้องเป็นชื่อที่เขียนอยู่ในข้อความเท่านั้น ห้ามเอาชื่อจากลูกค้าที่เคยมีมาเดาเอง ถ้าไม่มีให้เป็น "" ชื่อเล่นแปลกๆ เช่น "ผีหลอก" หรือตัวเลขล้วน เช่น "331" ก็เป็นชื่อลูกค้าได้ "สั่ง<ชื่อ>" เช่น "สั่งวินวิน" คือร้านที่ไปสั่งของมา ไม่ใช่ลูกค้า ถ้าตรงหรือใกล้เคียงกับลูกค้าที่เคยมีให้ใช้ตัวสะกดแบบเดิม แต่ห้ามตัดคำหรือตัวเลขที่เขียนไว้ออก ตัวเลขที่อยู่กับชื่อเป็นส่วนของชื่อลูกค้า เช่น "8309 ซอยไก่" "331" คำบอกวิธีรับของท้ายชื่อ เช่น "มาเอาโกดัง" "มาเอาที่โกดัง" "มารับเอง" ไม่ใช่ส่วนของชื่อ (เช่น "น้องครีมมาเอาที่โกดัง" ลูกค้าคือ "น้องครีม")
- items: เฉพาะสินค้าที่สั่ง (ไม่เอาชื่อร้าน ที่อยู่ ยอดรวมท้ายบิล) แต่ละรายการมี
  said (เฉพาะชื่อสินค้าที่เขียน ไม่รวมจำนวน หน่วย ราคา เช่น "ช้อนไก่คู่สีขาวสามหิ้ว380" → said "ช้อนไก่คู่สีขาว" qty 3 unit "หิ้ว" each 380), id (id สินค้าที่ตรงที่สุดจากรายการ ถ้าไม่มั่นใจให้เป็น ""), qty (จำนวน), unit (หน่วย ถ้าไม่ได้บอกให้เป็น ""),
  each (ราคาต่อหน่วย เช่น "@800" "ลังละ 800" หรือตัวเลขเดี่ยวๆ ท้ายบรรทัดที่ไม่ได้บอกว่าเป็นยอดรวม ถ้าไม่มีให้เป็น 0),
  total (ยอดรวมของบรรทัด เฉพาะที่เขียนไว้ชัดว่าเป็นยอดรวม เช่น "=2400" หรือคอลัมน์ขวาของบิลที่พิมพ์ ถ้าไม่มีให้เป็น 0 ถ้าเป็นยอดที่รวมหลายบรรทัดให้เป็น 0),
  calc (ถ้าท้ายบรรทัดเขียนเป็นสูตรคูณ เช่น "20*76" "97x30" ให้ใส่สูตรตามที่เขียน เช่น "20*76" ไม่งั้นเป็น "") สูตรนี้คูณแล้วได้ยอดรวมของบรรทัด เช่น น้ำหนัก×ราคาต่อโล หรือ ราคาต่อแพ็ค×จำนวนแพ็คในลัง ("เห็ดหอม 1 ลัง 225*12" = qty 1 ลัง calc "225*12") ตัวเลขในสูตรไม่ใช่จำนวน เช่น "6/11 เด็ก 1 ลูก 20*76" = said "6/11 เด็ก" qty 1 unit "ลูก" calc "20*76" (1 ลูกหนัก 20 โล โลละ 76 รวม 1520) และ each เป็น 0
จำนวน: ตัวเลขไทยหรือคำ เช่น หนึ่ง สอง สาม ห้า สิบ = 1 2 3 5 10 ตัวเลขที่อยู่หลังหน่วยคือราคา ไม่ใช่จำนวน ("สามหิ้ว380" = 3 หิ้ว ราคา 380) จำนวนไม่ควรเกิน 100 ถ้าเกินน่าจะเป็นราคา บางบรรทัดเขียนราคาก่อนจำนวน ("840 1 ห่อ" = 1 ห่อ @840)
ขนาดแบบ "6/11" "3/5" ในชื่อสินค้า = "6*11" "3*5" (ไม่ใช่วันที่)
unit ต้องเป็นหน่วยที่สินค้านั้นมีในรายการ (ช่องหน่วยที่ขายบ่อยและหน่วยใหญ่=จำนวน) คนมักเรียก ห่อ ว่า "ถุง" หรือ "ซอง"
ถุงพลาสติกเรียกด้วยขนาด เช่น "8*16" "6*14" (ขายเป็น ลูก มัด พับ โล) มีหลายยี่ห้อที่ขนาดเดียวกัน ถ้าเขียนแค่ขนาด ให้ said ขึ้นต้นด้วยขนาดนั้น เช่น "8*16" และห้ามเลือกสินค้าที่ไม่ใช่ถุงขนาดนั้น (เช่น รสดี)
ระวัง: ขนาด เช่น 500 กรัม 105บ 1 ลิตร เป็นส่วนของชื่อสินค้า ไม่ใช่จำนวน และขนาดที่สั่งต้องตรงกับขนาดในชื่อสินค้า (สั่ง 500 ห้ามเลือก 1000g, สั่ง 105บ ห้ามเลือก 63บ) ถ้าในรายการไม่มีขนาดที่ตรง ให้ id เป็น "" ห้ามเดาขนาดอื่น "ไม้7" "ไม้8" (ไม้เสียบ) ถ้าไม่บอกชนิด ให้เลือกแบบอ้วน "ชูรส" = ผงชูรส (อายิโนะโมะโต๊ะ/อายิ) คำพ้องเสียงที่มักฟังผิด เช่น "ไอ" อาจหมายถึง "อายิ" ให้ดูจากรายการสินค้าประกอบ`;
  if (input.habits) prompt += `\n\nลูกค้า "${input.habits.customer}" เคยสั่ง ${input.habits.bills} บิล สินค้าที่สั่งประจำ (id|ชื่อ|หน่วยที่สั่งบ่อย|จำนวนครั้ง|คำที่เคยใช้เรียก):
${input.habits.list.map(h => [h.p.id, h.p.name, h.unit, h.n, h.said.join('/')].join('|')).join('\n')}
ถ้าคำที่พิมพ์/พูดตรงหรือใกล้เคียงกับสินค้าที่ลูกค้าคนนี้สั่งประจำ ให้เลือกตัวนั้นก่อนสินค้าอื่นที่ชื่อคล้ายกัน (เช่นพิมพ์แค่ "น้ำปลา" ให้เลือกน้ำปลาที่ลูกค้าคนนี้สั่งเป็นประจำ) และถ้าไม่ได้บอกหน่วย ให้ใช้หน่วยที่ลูกค้าสั่งบ่อย แต่ถ้าเขียนขนาดหรือยี่ห้ออื่นไว้ชัด ให้ตามที่เขียน`;
  if (input.ocr) prompt += `\n\nข้อความนี้มาจากเครื่องอ่านตัวหนังสือ (OCR) ซึ่งคัดลอกทั้งรูปมา:
- ไม่เอา ชื่อร้าน (โชคชู) ที่อยู่ เบอร์โทร เลขที่บิล Doc No วันที่ หัวตาราง Total Unit ยอดรวมทั้งบิล ข้อความท้ายบิล หรือคำว่า รอ/โอน
- บิลเงินสดที่พิมพ์: ลูกค้าคือค่าในช่อง "ชื่อลูกค้า" ข้อความลายมือด้านบนบิลไม่ใช่ลูกค้า แต่ละบรรทัดคือ "จำนวน ชื่อสินค้า (ราคาต่อหน่วย/หน่วย) ยอดรวม"
- ใบสั่งลายมือ: บรรทัดบนสุดคือชื่อลูกค้า (รวมตัวเลขที่อยู่กับชื่อ) ตัวเลขหลังหน่วยคือราคาต่อหน่วย ตัว @ มักถูกอ่านเป็นเลข 8 นำหน้าราคา เช่น "ลัง 8865" = ลัง @865 "ล" = ลัง ตัวเลขไทยให้แปลงเป็นเลขอารบิก
- ตารางแบบ markdown ให้อ่านทีละแถว`;
  if (draft) prompt += `

สำคัญ: เพิ่งส่งบิลร่างนี้ให้ลูกค้าดู
ลูกค้า: ${draft.customer || '(ว่าง)'}
รายการ (said|id|ชื่อ|qty|unit|each|total):
${draft.items.map(i => [i.raw, i.pid || '', i.name, i.qty, i.unit, i.each || 0, (i.each ? 0 : i.price) || 0].join('|')).join('\n')}
${input.replied ? 'ข้อความนี้กด "ตอบกลับ" ที่บิลร่างนี้โดยตรง จึงเป็นการแก้บิลร่างนี้แน่นอน ให้ mode เป็น "edit" เสมอ ถ้ามีแต่ตัวเลขหลายตัวคือราคาต่อหน่วยของรายการตามลำดับ\n' : ''}ข้อความออเดอร์ข้างบนอาจเป็นการแก้บิลร่างนี้ (เช่น "อายิ500ไม่ใช่1000" "เพิ่มน้ำปลา 2 ลัง" "ลบมาม่า" "น้ำมัน 3 ลัง" "ลูกค้าชื่อเจ๊หนิง" "ราคา 800") หรือเป็นออเดอร์ใหม่ของลูกค้าอีกคน
- rename: ถ้าข้อความสั่งเปลี่ยนหรือบอกชื่อลูกค้าใหม่ (เช่น "เปลี่ยนชื่อเป็น 8309 ซอยไก่" "ลูกค้าชื่อ..." หรือพิมพ์มาแค่ชื่อลูกค้าเฉยๆ เช่น "ซอยไก่8309") ให้ใส่ชื่อใหม่ตามที่พิมพ์ทุกตัวอักษรรวมตัวเลข (ตัดแค่คำสั่ง เช่น "เปลี่ยนชื่อเป็น") ไม่งั้นให้เป็น ""
- mode: "edit" ถ้าเป็นการแก้ แล้วตอบ customer และ items เป็นบิลทั้งใบหลังแก้ รายการที่ไม่ได้พูดถึงให้คงไว้เหมือนเดิมทุกช่อง (said เดิม id เดิม) รายการที่แก้ให้คง said เดิมไว้ แล้วเปลี่ยนเฉพาะช่องที่บอก
- mode: "new" ถ้าเป็นออเดอร์ใหม่ (มีรายการสินค้าหลายอย่างหรือชื่อลูกค้าใหม่) แล้วตอบเฉพาะออเดอร์ใหม่
- ถ้าข้อความมีชื่อลูกค้าที่ไม่ใช่ลูกค้าในบิลร่าง พร้อมรายการสินค้า ให้เป็น "new" เสมอ ห้ามเอาไปรวมกับบิลร่าง`;
  if (input.group && !draft) prompt += `

ข้อความนี้มาจากกลุ่ม LINE ของครอบครัวที่คุยเรื่องอื่นปนกันด้วย ถ้าข้อความเป็นการคุยกันทั่วไป (นัดเวลา เรื่องเงิน/โอน ถามตอบ เล่าเรื่อง เบอร์โทร) ไม่ใช่การสั่งของ ให้ chat เป็น true และ items เป็น [] ถ้ามีรายการสินค้าที่สั่งให้ chat เป็น false`;
  const photo = input.kind === 'image' && input.file;
  if (photo) prompt += `

แนบรูปใบสั่งจริงมาด้วย ข้อความออเดอร์ข้างบนเป็นการคัดลอกรอบแรก อาจอ่านลายมือผิด ให้ดูรูปซ้ำทีละบรรทัด:
- items ต้องมีเท่ากับบรรทัดสินค้าในข้อความออเดอร์ เรียงลำดับเดิม ห้ามเพิ่มบรรทัดที่มีในรูปแต่ไม่มีในข้อความ (บรรทัดนั้นเป็นของหน้าร้าน ตั้งใจตัดออกแล้ว)
- said: ชื่อตามข้อความออเดอร์ (คำเดิม ไม่แก้)
- see: ชื่อสินค้าที่อ่านได้จากรูปตามตัวอักษรที่เขียนจริง ถ้ารอบแรกอ่านผิดให้ใส่คำที่ถูก (เช่น รอบแรกได้ "อายิ1000g" แต่ในรูปเขียน "องุ่น" → see "องุ่น") ไม่ต้องเติมเป็นชื่อเต็มของสินค้า
- id: สินค้าที่ตรงกับ see ลายมือไม่ชัดให้เทียบกับสินค้าที่ลูกค้าคนนี้สั่งประจำก่อน (ถ้ามี) คำท้ายชื่อ ล = เล็ก, ญ = ใหญ่
- qty และ unit ให้ตรวจกับรูปด้วย
- sure: true เมื่ออ่านคำออกชัดและมั่นใจว่าเป็นสินค้าตัวนั้น ถ้าเดาให้เป็น false ถ้าอ่านไม่ออกให้ id เป็น "" (เว้นไว้ให้คนเลือกเอง ดีกว่าลงสินค้าผิด)`;
  const schema = {
    type: 'OBJECT',
    properties: {
      chat: { type: 'BOOLEAN' },
      mode: { type: 'STRING', enum: ['edit', 'new'] },
      rename: { type: 'STRING' },
      customer: { type: 'STRING' },
      items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { said: { type: 'STRING' }, id: { type: 'STRING' }, qty: { type: 'NUMBER' }, unit: { type: 'STRING' }, each: { type: 'NUMBER' }, total: { type: 'NUMBER' }, calc: { type: 'STRING' } }, required: ['said', 'id', 'qty', 'unit', 'each', 'total', 'calc'] } },
    },
    required: ['customer', 'items'],
  };
  const cfg = { responseMimeType: 'application/json', responseSchema: schema };
  const parts = [{ text: prompt }];
  if (photo) {
    const it = schema.properties.items.items;
    Object.assign(it.properties, { see: { type: 'STRING' }, sure: { type: 'BOOLEAN' } }); it.required.push('see', 'sure');
    parts.push({ fileData: { mimeType: input.file.mimeType, fileUri: input.file.uri } });
    cfg.thinkingConfig = { thinkingLevel: 'low' };
  }
  const txt = await callGemini(env, parts, cfg, photo ? { inline: input.inline } : {});
  return JSON.parse(txt || '{}');
}

// Upload the LINE file to Gemini as-is (no base64 work in the worker).
async function geminiUpload(env, media) {
  const res = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=media', {
    method: 'POST',
    headers: { 'content-type': media.type, 'x-goog-api-key': env.GEMINI_KEY },
    body: media.body,
  });
  const j = await res.json();
  if (!res.ok || !j.file) throw new Error('อัปไฟล์ไม่สำเร็จ ' + res.status + ' ' + (j.error && j.error.message || ''));
  let f = j.file;
  for (let i = 0; f.state === 'PROCESSING' && i < 10; i++) {
    await new Promise(r => setTimeout(r, 700));
    f = await (await fetch('https://generativelanguage.googleapis.com/v1beta/' + f.name, { headers: { 'x-goog-api-key': env.GEMINI_KEY } })).json();
  }
  return f;
}

/* ---------------- LINE API ---------------- */
async function validSignature(body, sig, secret) {
  if (!secret || !sig) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  let s = ''; for (const b of mac) s += String.fromCharCode(b);
  return btoa(s) === sig;
}
async function lineApi(env, method, path, body) {
  const res = await fetch('https://api.line.me' + path, {
    method, headers: { authorization: 'Bearer ' + env.LINE_TOKEN, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error('LINE ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const t = await res.text(); return t ? JSON.parse(t) : {};
}
function reply(env, token, messages) { return lineApi(env, 'POST', '/v2/bot/message/reply', { replyToken: token, messages }); }
async function lineContent(env, id) {
  const res = await fetch(`https://api-data.line.me/v2/bot/message/${id}/content`, { headers: { authorization: 'Bearer ' + env.LINE_TOKEN } });
  if (!res.ok) throw new Error('โหลดไฟล์จาก LINE ไม่ได้ ' + res.status);
  let type = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0];
  if (type === 'audio/x-m4a' || type === 'audio/m4a') type = 'audio/mp4';
  return { type, body: await res.arrayBuffer() };
}

/* ---------------- Firestore (REST, signed in as the bot user) ---------------- */
let tok = null;
async function idToken(env) {
  if (tok && tok.exp > Date.now() + 60000) return tok.id;
  const res = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + env.FIREBASE_API_KEY, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: env.BOT_EMAIL, password: env.BOT_PASSWORD, returnSecureToken: true }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error('บอทล็อกอินฐานข้อมูลไม่ได้ ' + (j.error && j.error.message || res.status));
  tok = { id: j.idToken, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
  return tok.id;
}
function fs(env) {
  const base = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/`;
  const call = async (method, path, body, qs = '') => {
    const res = await fetch(base + path + qs, {
      method, headers: { authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (method === 'GET') USE.r++; else if (method === 'DELETE') USE.d++; else USE.w++;
    if (res.status === 404 && method === 'GET') return null;
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('ฐานข้อมูล ' + res.status + ' ' + (j.error && j.error.message || ''));
    return j;
  };
  const xf = async (path, field, op, v) => {
    const root = `projects/${env.PROJECT_ID}/databases/(default)/documents`;
    const res = await fetch(`https://firestore.googleapis.com/v1/${root}:commit`, {
      method: 'POST', headers: { authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' },
      // also stamps _at so the app's copy of products picks up the change without re-reading the whole list
      body: JSON.stringify({ writes: [{ update: { name: `${root}/${path}`, fields: { _at: toVal(Date.now()) } }, updateMask: { fieldPaths: ['_at'] }, updateTransforms: [{ fieldPath: field, [op]: { values: [toVal(v)] } }], currentDocument: { exists: true } }] }),
    });
    USE.w++;
    if (!res.ok) throw new Error('ฐานข้อมูล ' + res.status);
  };
  return {
    async get(path) { const d = await call('GET', path); return d ? fromFields(d.fields || {}) : null; },
    // every write to a bill is stamped, so the app can ask for just the bills that changed
    set(path, obj) { return call('PATCH', path, { fields: toFields(path.startsWith('bills/') ? { ...obj, _at: Date.now() } : obj) }); },
    patch(path, obj, keys) { if (path.startsWith('bills/')) { obj = { ...obj, _at: Date.now() }; keys = [...keys, '_at']; } return call('PATCH', path, { fields: toFields(obj) }, '?' + keys.map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&')); },
    del(path) { return call('DELETE', path); },
    arrayAdd(path, field, v) { return xf(path, field, 'appendMissingElements', v); },
    arrayRemove(path, field, v) { return xf(path, field, 'removeAllFromArray', v); },
    async list(coll) { const d = await call('GET', coll, null, '?pageSize=300'); const l = ((d && d.documents) || []); USE.r += Math.max(0, l.length - 1); return l.map(x => ({ ...fromFields(x.fields || {}), id: x.name.split('/').pop() })); },
    // many deletes in one request (Cloudflare free allows only 50 outgoing requests per event)
    async delMany(paths) {
      if (!paths.length) return;
      const root = `projects/${env.PROJECT_ID}/databases/(default)/documents`;
      const res = await fetch(`https://firestore.googleapis.com/v1/${root}:commit`, { method: 'POST', headers: { authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' },
        body: JSON.stringify({ writes: paths.map(p => ({ delete: `${root}/${p}` })) }) });
      USE.d += paths.length;
      if (!res.ok) throw new Error('ฐานข้อมูล ' + res.status);
    },
    // write one document and delete others in one step, only if none of them changed since they were read. false = something changed, nothing written
    async swap(path, obj, ut, gone) {
      const root = `projects/${env.PROJECT_ID}/databases/(default)/documents`;
      const res = await fetch(`https://firestore.googleapis.com/v1/${root}:commit`, { method: 'POST', headers: { authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' },
        body: JSON.stringify({ writes: [{ update: { name: `${root}/${path}`, fields: toFields(obj) }, currentDocument: { updateTime: ut } }, ...gone.map(([p, t]) => ({ delete: `${root}/${p}`, currentDocument: { updateTime: t } }))] }) });
      USE.w++; USE.d += gone.length;
      if (res.ok) return true;
      const j = await res.json().catch(() => ({})), st = j.error && j.error.status;
      if (['FAILED_PRECONDITION', 'NOT_FOUND', 'ABORTED'].includes(st)) return false;
      throw new Error('ฐานข้อมูล ' + res.status + ' ' + (j.error && j.error.message || ''));
    },
    async query(coll, field, op, value, only) {
      const root = `projects/${env.PROJECT_ID}/databases/(default)/documents`;
      const res = await fetch(`https://firestore.googleapis.com/v1/${root}:runQuery`, { method: 'POST', headers: { authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' },
        body: JSON.stringify({ structuredQuery: { from: [{ collectionId: coll }], where: { fieldFilter: { field: { fieldPath: field }, op, value: toVal(value) } }, ...(only ? { select: { fields: only.map(f => ({ fieldPath: f })) } } : {}), limit: 500 } }) });
      if (!res.ok) throw new Error('ฐานข้อมูล ' + res.status);
      const j = await res.json(); const docs = (Array.isArray(j) ? j : []).filter(r => r.document); USE.r += Math.max(1, docs.length);
      // _ut (hidden from saves): the version swap() checks
      return docs.map(r => Object.defineProperty({ ...fromFields(r.document.fields || {}), id: r.document.name.split('/').pop() }, '_ut', { value: r.document.updateTime }));
    },
  };
}
function toVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  return { mapValue: { fields: toFields(v) } };
}
function toFields(o) { const f = {}; for (const [k, v] of Object.entries(o)) f[k] = toVal(v); return f; }
function fromVal(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromVal);
  if ('mapValue' in v) return fromFields(v.mapValue.fields || {});
  return null;
}
function fromFields(f) { const o = {}; for (const [k, v] of Object.entries(f)) o[k] = fromVal(v); return o; }
