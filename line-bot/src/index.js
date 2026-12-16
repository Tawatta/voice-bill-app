// LINE bot for the shop: staff send an order (text, voice message or a photo of a handwritten slip)
// to the shop's LINE OA, the bot reads it with Gemini against the product list and answers with a bill
// to check. "ยืนยัน" puts it in the app's "บิลจาก LINE" box (Firestore inbox/{id}), ready to print.
//
// Runs on Cloudflare Workers (free plan). Secrets: LINE_CHANNEL_SECRET, LINE_TOKEN, GEMINI_KEY, BOT_PASSWORD.

const UNITS = ['ลัง', 'แพ็ค', 'โหล', 'กระสอบ', 'ถุง', 'ขวด', 'กล่อง', 'ชิ้น', 'กก.', 'แกลลอน', 'ถัง', 'มัด', 'ห่อ', 'ซอง', 'กระป๋อง', 'ปี๊บ', 'แผง', 'ม้วน'];

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'GET') {
      const m = url.pathname.match(/^\/r\/([A-Za-z0-9]+)$/);
      if (m) return receiptPage(env, m[1], url.searchParams.get('k') || '');
      return new Response('chokchu line bot ok');
    }
    env.ORIGIN = url.origin;
    if (req.method !== 'POST' || url.pathname !== '/webhook') return new Response('not found', { status: 404 });
    const body = await req.text();
    if (!(await validSignature(body, req.headers.get('x-line-signature') || '', env.LINE_CHANNEL_SECRET))) {
      return new Response('bad signature', { status: 401 });
    }
    const data = JSON.parse(body);
    ctx.waitUntil(Promise.all((data.events || []).map(ev => handle(ev, env).catch(async e => {
      console.error('event failed', e && e.stack || e);
      if (ev.replyToken) await reply(env, ev.replyToken, [{ type: 'text', text: 'ขอโทษครับ อ่านไม่สำเร็จ (' + String(e && e.message || e).slice(0, 120) + ') ลองส่งใหม่อีกครั้ง' }]).catch(() => {});
    }))));
    return new Response('ok');
  },
};

/* ---------------- events ---------------- */
async function handle(ev, env) {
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
    return order(env, db, ev, who, { text: t });
  }
  if (msg.type === 'audio' || msg.type === 'image') {
    const media = await lineContent(env, msg.id);
    return order(env, db, ev, who, { media, kind: msg.type });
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
  return reply(env, ev.replyToken, [{ type: 'text', text: `เชื่อมแล้วครับ คุณ${name}` }, helpText()]);
}

function helpText() {
  return { type: 'text', text: 'ส่งออเดอร์มาได้ 3 แบบ:\n• พิมพ์ เช่น เจ๊หนิง อายิ500 2 ลัง น้ำมะขามใหญ่ 1 ลัง\n• กดไมค์ส่งข้อความเสียง พูดแบบเดียวกัน\n• ถ่ายรูปใบสั่งที่เขียนมือ\nบอทจะส่งบิลกลับมาให้ตรวจ กด "ยืนยัน" จะได้ใบเสร็จพร้อมปุ่มพิมพ์' };
}

/* ---------------- reading an order ---------------- */
async function order(env, db, ev, who, input) {
  const [cat, line] = await Promise.all([db.get('config/catalog'), db.get('config/line')]);
  const products = parseCatalog(cat && cat.list);
  const customers = (cat && cat.customers) || [];
  const list = input.text ? shortlist(products, input.text) : products;
  const r = await gemini(env, input, list, customers);
  const byId = new Map(products.map(p => [p.id, p]));
  const items = (r.items || []).filter(x => x && (x.id || x.said)).map(x => {
    const p = x.id && byId.get(String(x.id));
    return {
      pid: p ? p.id : null,
      name: p ? p.name : String(x.said || '?'),
      raw: String(x.said || ''),
      qty: +x.qty || 1,
      unit: String(x.unit || (p && p.unit) || 'ลัง'),
      price: x.price ? +x.price : '',
    };
  });
  if (!items.length) {
    return reply(env, ev.replyToken, [{ type: 'text', text: 'อ่านรายการไม่ออก' + (r.heard ? `\nได้ยินว่า: ${r.heard}` : '') + '\nลองพิมพ์หรือพูดใหม่ เช่น เจ๊หนิง อายิ500 2 ลัง' }]);
  }
  const id = 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const bill = { customer: String(r.customer || '').trim(), items, by: who, from: 'line', status: 'draft', heard: String(r.heard || ''), at: Date.now() };
  await db.set('inbox/' + id, bill);
  return reply(env, ev.replyToken, [billFlex(id, bill, (line && line.shop) || '')]);
}

async function postback(env, db, ev, who) {
  const [act, id] = String(ev.postback.data || '').split(':');
  if (!id) return;
  const b = await db.get('inbox/' + id);
  if (!b) return reply(env, ev.replyToken, [{ type: 'text', text: 'ไม่พบบิลนี้แล้ว (อาจพิมพ์หรือยกเลิกไปแล้ว)' }]);
  if (act === 'ok') {
    if (b.status !== 'draft') return reply(env, ev.replyToken, [{ type: 'text', text: 'บิลนี้ยืนยันไปแล้ว' }]);
    // confirm = a real bill: next bill number, saved to history, receipt with a print button
    const settings = (await db.get('config/settings')) || {};
    const n = await nextDocNo(env, db, +settings.nextDoc || 1);
    const now = Date.now();
    const items = (b.items || []).map(i => ({ name: i.name, qty: i.qty, unit: i.unit, price: i.price === undefined ? '' : i.price, pid: i.pid || null }));
    const bill = { doc: String(n), customer: b.customer || '', date: now, created: now, items, total: items.reduce((a, i) => a + (+i.price || 0), 0), by: who, from: 'line', key: rnd(16) };
    await db.set('bills/' + id, bill);
    await db.del('inbox/' + id).catch(() => {});
    return reply(env, ev.replyToken, [receiptFlex(id, bill, settings, env)]);
  }
  if (act === 'pr') return; // print buttons are links; nothing to do
  if (act === 'no') {
    await db.del('inbox/' + id);
    return reply(env, ev.replyToken, [{ type: 'text', text: 'ยกเลิกบิลแล้ว ส่งออเดอร์ใหม่ได้เลย' }]);
  }
}

function billFlex(id, b, shop) {
  const row = i => ({
    type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
      { type: 'text', text: String(i.qty), flex: 1, size: 'sm' },
      { type: 'text', text: `${i.name} (${i.unit})`, flex: 7, size: 'sm', wrap: true, color: i.pid ? '#111111' : '#C0392B' },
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
          { type: 'text', text: 'บิลเงินสด (ร่าง)', weight: 'bold', size: 'lg' },
          ...(shop ? [{ type: 'text', text: shop, size: 'xs', color: '#888888' }] : []),
          { type: 'text', text: 'ลูกค้า: ' + (b.customer || '(ไม่ได้บอก)'), size: 'md', weight: 'bold', wrap: true },
          { type: 'separator', margin: 'md' },
          ...b.items.map(row),
          { type: 'separator', margin: 'md' },
          { type: 'text', text: `[Total Unit ${units}]`, size: 'sm' },
          ...(unknown ? [{ type: 'text', text: `สีแดง = ไม่แน่ใจว่าเป็นสินค้าไหน ${unknown} รายการ แก้ในแอปก่อนพิมพ์ได้`, size: 'xs', color: '#C0392B', wrap: true }] : []),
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
            T(String(i.qty), { flex: 1 }), T(`${i.name} (${i.unit})`, { flex: 7, color: i.pid ? '#000000' : '#C0392B' }),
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
async function receiptPage(env, id, key) {
  const db = fs(env);
  const [b, s] = await Promise.all([db.get('bills/' + id), db.get('config/settings')]);
  if (!b || !b.key || b.key !== key) return new Response('ไม่พบบิล', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const st = s || {};
  const e = x => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hasP = b.items.some(i => i.price !== '');
  const units = b.items.reduce((a, i) => a + (+i.qty || 0), 0);
  const lines = String(st.lines || '').split('\n').filter(x => x.trim()).map(l => `<div class="c">${e(l)}</div>`).join('');
  const html = `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>บิล ${e(b.doc)}</title>
<link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;600;700&display=swap" rel="stylesheet">
<style>@page{size:80mm auto;margin:0}body{margin:0;background:#eee;color:#000}
.rc{width:72mm;margin:0 auto;background:#fff;padding:3mm 4mm 8mm;font:13px/1.45 Sarabun,Tahoma,sans-serif}
.c{text-align:center}.t{font-weight:700;font-size:16px}hr{border:0;border-top:1px solid #111;margin:6px 0}
.l{display:flex;justify-content:space-between;gap:8px}.l span:last-child{white-space:nowrap}.kv{display:flex;gap:14px}.kv span:first-child{min-width:7.2em}
.q{display:inline-block;min-width:1.6em}.big{font-weight:700;font-size:15.5px}.big span{white-space:nowrap}
.ft{white-space:pre-line;text-align:center;margin-top:6px;font-size:15px;font-weight:600;line-height:1.55}
.bar{text-align:center;padding:14px;font:16px Tahoma,sans-serif}.bar button{font-size:20px;padding:12px 30px;border-radius:12px;border:0;background:#111;color:#fff}
@media print{body{background:#fff}.bar{display:none}.rc{margin:0}}</style></head><body>
<div class="bar"><button onclick="print()">🖨 พิมพ์บิลนี้</button><div style="margin-top:8px;font-size:13px;color:#555">เลือกเครื่องพิมพ์ใบเสร็จ แล้วกดพิมพ์</div></div>
<div class="rc"><div class="c t">${e(st.title || 'บิลเงินสด')}</div><div class="c">${e(st.shop)}</div>${lines}<div class="c">พนักงานขาย&nbsp; : ${e(st.staff || 'Admin')}</div><hr>
<div class="kv"><span>Doc No.</span><span>${e(b.doc)}</span></div><div class="kv"><span>วันที่ (เวลา)</span><span>${e(thDate(b.date))}</span></div><hr>
<div>ชื่อลูกค้า : ${e(b.customer)}</div><hr><div>รายการสินค้า&nbsp; (Product Description)</div>
${b.items.map(i => `<div class="l"><span><span class="q">${e(i.qty)}</span>${e(i.name)}${i.unit ? ` (${e(i.unit)})` : ''}</span><span>${i.price === '' ? '.........' : e(money(i.price))}</span></div>`).join('')}
<hr><div>[Total Unit ${units}]</div><div class="l big"><span>รวมทั้งสิ้น (Grand total)</span><span>${hasP ? e(money(b.total)) : '..............'}</span></div><hr>
${st.foot ? `<div class="ft">${e(st.foot)}</div>` : ''}</div>
<script>document.fonts&&document.fonts.ready.then(()=>setTimeout(()=>print(),300))</script></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

// Unique bill number shared with the app (config/counter), via a Firestore transaction.
async function nextDocNo(env, db, suggest) {
  const root = `projects/${env.PROJECT_ID}/databases/(default)/documents`;
  const api = `https://firestore.googleapis.com/v1/${root}`;
  const h = async () => ({ authorization: 'Bearer ' + (await idToken(env)), 'content-type': 'application/json' });
  for (let attempt = 0; attempt < 3; attempt++) {
    const t = await (await fetch(api + ':beginTransaction', { method: 'POST', headers: await h(), body: '{}' })).json();
    if (!t.transaction) break;
    const r = await fetch(`${api}/config/counter?transaction=${encodeURIComponent(t.transaction)}`, { headers: await h() });
    const cur = r.ok ? fromFields((await r.json()).fields || {}) : {};
    const n = Math.max(+cur.next || 1, +suggest || 0);
    const c = await fetch(api + ':commit', { method: 'POST', headers: await h(), body: JSON.stringify({ transaction: t.transaction, writes: [{ update: { name: `${root}/config/counter`, fields: toFields({ next: n + 1 }) } }] }) });
    if (c.ok) return n;
  }
  throw new Error('ออกเลขบิลไม่สำเร็จ');
}

/* ---------------- product list ---------------- */
function parseCatalog(s) {
  return String(s || '').split('\n').filter(Boolean).map(l => {
    const [id, name, unit, aliases] = l.split('|');
    return { id, name, unit: unit || '', aliases: aliases ? aliases.split('/').filter(Boolean) : [] };
  });
}
function norm(s) {
  return String(s || '').toLowerCase().replace(/[๐-๙]/g, d => '๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/กรัม/g, 'g')
    .replace(/มิลลิลิตร|มล\.?|ml/g, 'ml').replace(/ลิตร/g, 'l').replace(/กิโลกรัม|กิโล|กก\.?/g, 'kg').replace(/[\s\-_.,()\[\]\/'"]+/g, '');
}
function grams(s) { const a = []; for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2)); return a.length ? a : [s]; }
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
async function gemini(env, input, products, customers) {
  const cat = products.map(p => `${p.id}|${p.name}|${p.unit}|${p.aliases.join('/')}`).join('\n');
  const what = input.kind === 'image' ? 'อ่านรูปใบสั่งของที่เขียนด้วยลายมือที่แนบมา (บรรทัดบนสุดมักเป็นชื่อลูกค้า แต่ละบรรทัดคือ ชื่อสินค้า จำนวน หน่วย และอาจมีราคารวมของบรรทัด ถ้ามีขีดฆ่าให้ใช้ตัวเลขใหม่)'
    : input.kind === 'audio' ? 'ฟังเสียงที่แนบมา ซึ่งเป็นออเดอร์ที่พูดรวบเดียว' : 'อ่านข้อความด้านล่าง ซึ่งเป็นออเดอร์ที่พิมพ์หรือพูดรวบเดียว';
  const prompt = `คุณช่วยร้านขายส่งของชำในไทยลงบิล ${what} อาจมีชื่อลูกค้าอยู่ต้น เช่น "เจ๊หนิง เอา..." แล้วตามด้วยสินค้า จำนวน หน่วย และอาจมีราคา
รายการสินค้าของร้าน (id|ชื่อ|หน่วยหลัก|ชื่อเรียกอื่น):
${cat || '(ยังไม่มี)'}

ลูกค้าที่เคยมี: ${customers.slice(0, 300).join(', ') || '(ยังไม่มี)'}
หน่วยที่ใช้: ${UNITS.join(', ')}
${input.text ? `ข้อความ: """${input.text}"""` : ''}

ตอบเป็น JSON:
- heard: สิ่งที่ได้ยินหรืออ่านได้ทั้งหมดเป็นข้อความ
- customer: ชื่อลูกค้า (ตอบเสมอ ถ้าไม่มีจริงๆ ให้เป็นค่าว่าง "") วิธีหา: คำที่อยู่ก่อนรายการสินค้าแรกคือชื่อลูกค้าทั้งหมด มักขึ้นต้นด้วยคำเรียก เช่น เจ๊ เฮีย ป้า พี่ น้า ลุง อา ยาย ตา ร้าน คุณ และมักมีคำต่อท้ายบอกว่าขายอะไรหรืออยู่ที่ไหน ให้รวมไว้ในชื่อด้วย เช่น "เฮียเล็กหอมกระเทียม" "พี่แจ็คโรงหมี่" "เจ๊หนิงตลาดใหม่" คำต่อท้ายพวกนี้ไม่ใช่สินค้าแม้จะคล้ายชื่อสินค้า (รายการสินค้าจริงมักมีจำนวนตามหลัง) ชื่อเล่นแปลกๆ เช่น "ผีหลอก" ก็เป็นชื่อลูกค้าได้ ถ้ามีช่องหรือคำว่า "ชื่อลูกค้า" / "ลูกค้า:" ให้ใช้ค่าในช่องนั้น และถ้าตรงหรือใกล้เคียงกับลูกค้าที่เคยมีให้ใช้ชื่อนั้นแบบเดิม
- items: แต่ละรายการมี said (คำที่พูดหรือเขียนถึงสินค้านั้น), id (id สินค้าที่ตรงที่สุด ถ้าไม่มั่นใจให้เว้นไว้), qty, unit (เว้นถ้าไม่ได้บอก), price (ราคารวมของบรรทัด เฉพาะถ้ามี)
ระวัง: ขนาด เช่น 500 กรัม หรือ 1 ลิตร เป็นส่วนของชื่อสินค้า ไม่ใช่จำนวน คำพ้องเสียงที่มักฟังผิด เช่น "ไอ" อาจหมายถึง "อายิ" ให้ดูจากรายการสินค้าประกอบ`;
  const parts = [{ text: prompt }];
  if (input.media) {
    const f = await geminiUpload(env, input.media);
    parts.push({ fileData: { mimeType: f.mimeType, fileUri: f.uri } });
  }
  const schema = {
    type: 'OBJECT',
    properties: {
      heard: { type: 'STRING' }, customer: { type: 'STRING' },
      items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { said: { type: 'STRING' }, id: { type: 'STRING' }, qty: { type: 'NUMBER' }, unit: { type: 'STRING' }, price: { type: 'NUMBER' } }, required: ['said', 'qty'] } },
    },
    required: ['customer', 'items'],
  };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${env.AI_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0 } }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error('AI ' + res.status + ' ' + (j.error && j.error.message || ''));
  const txt = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts.map(p => p.text || '').join('');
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
    if (res.status === 404 && method === 'GET') return null;
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('ฐานข้อมูล ' + res.status + ' ' + (j.error && j.error.message || ''));
    return j;
  };
  return {
    async get(path) { const d = await call('GET', path); return d ? fromFields(d.fields || {}) : null; },
    set(path, obj) { return call('PATCH', path, { fields: toFields(obj) }); },
    patch(path, obj, keys) { return call('PATCH', path, { fields: toFields(obj) }, '?' + keys.map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&')); },
    del(path) { return call('DELETE', path); },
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
