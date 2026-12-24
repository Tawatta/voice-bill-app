/* ไลน์วันนี้: every message of the shop's LINE group as the bot noted it (lineDay/{message id}, written by line-bot), in chat order, each with a mark:
   printed, waiting, proof of delivery, just talk, or "the bot did not take this one" with ลงบิล / ไม่ใช่ตั๋ว.
   Loaded only while this page or เช็กก่อนปิดร้าน is open; photos and voice only when tapped. */

/* Where a message ended up. bill = its draft or bill ({k:'d'|'b', b}), undefined = still looking, null = gone. Every message gets exactly one group g,
   so the numbers on the page always add up to all messages. */
export function noteState(n, bill, now = Date.now(), needPrint = b => !b.printedAt) {
  if (n.mk && now - n.mk < 60e3) return { g: 'todo', t: '🕐 กำลังลงบิลให้…', busy: true };
  if (n.st === 'bill') {
    if (bill === undefined) return { g: 'todo', t: 'กำลังหาบิล…' };
    if (!bill) return { g: 'chat', t: '🗑 เคยลงแล้ว แต่บิลร่างถูกลบ', del: true };
    if (bill.k === 'd') return { g: 'todo', t: '🕐 ลงแล้ว รอตรวจ' };
    if (bill.b.void) return { g: 'chat', t: '🗑 บิลถูกยกเลิก', del: true };
    return needPrint(bill.b) ? { g: 'todo', t: '🕐 ลงแล้ว ยังไม่พิมพ์' } : { g: 'done', t: '✅ พิมพ์แล้ว' };
  }
  if (n.unsent) return { g: 'chat', t: 'คนส่งยกเลิกข้อความนี้ในไลน์', gone: true };
  if (n.st === 'dlv') return { g: 'dlv', t: '🚚 รูปส่งของ' };
  if (n.ok) return { g: 'chat', t: '💬 ดูแล้ว ไม่ใช่ตั๋ว' };
  if (n.st === 'wait') return now - n.at < 3 * 60e3 ? { g: 'todo', t: '🕐 บอทกำลังอ่าน…', busy: true } : { g: 'need', t: '⚠️ บอทไม่ได้ลง', why: 'บอทอ่านไม่จบ' };
  return n.sus ? { g: 'need', t: '⚠️ บอทไม่ได้ลง', why: n.why || '' } : { g: 'chat', t: '💬 คุยกัน' };
}
const DAY_MS = 864e5, KEEP = 5; // the bot removes notes after 5 days
const KIND = { image: '📷 รูป', audio: '🎤 เสียง', sticker: 'สติกเกอร์', video: '🎬 วิดีโอ', file: '📎 ไฟล์', location: '📍 ตำแหน่ง' };
const CHIPS = [['all', 'ทั้งหมด'], ['need', '⚠️ ไม่ได้ลง'], ['todo', '🕐 รอทำ'], ['done', '✅ พิมพ์แล้ว'], ['dlv', '🚚 รูปส่งของ'], ['chat', '💬 ไม่ใช่ตั๋ว']];

export function initLineDay(d) {
  const { $, esc, toast, store, dayKey, thDay } = d;
  const S = { sel: 0, mode: 'all', list: null, fresh: false, err: false, from: 0, stop: null, open: new Set(), extra: new Map(), looked: new Set(), making: new Set() };
  const hm = t => new Date(t).toTimeString().slice(0, 5);
  const can = () => !!store.onLineDay;
  // the draft or bill of a ticket: what the app already has first, then the bills loaded for this page
  function find(id) {
    if (!id) return null;
    const is = b => b.tk === id || b.id === id || (b.tks || []).includes(id);
    const dr = d.inbox().find(is); if (dr) return { k: 'd', b: dr };
    const b = d.bills().find(is) || S.extra.get(id); if (b) return { k: 'b', b };
    return S.looked.has(id) ? null : undefined;
  }
  const state = n => noteState(S.making.has(n.id) ? { ...n, mk: Date.now() } : n, n.st === 'bill' ? find(n.draft) : null, Date.now(), d.needPrint);
  // bills not among the latest ones on this device: one read of that day's bills, only when something is missing
  let looking = false;
  async function lookup() {
    if (looking || !S.list || !S.fresh) return;
    const miss = S.list.flatMap(n => [n.draft, n.ref]).filter(id => id && find(id) === undefined);
    if (!miss.length) return;
    looking = true;
    try {
      const l = await store.loadRange(S.from, Date.now() + DAY_MS);
      for (const b of l) { S.extra.set(b.id, b); for (const t of [b.tk, ...(b.tks || [])]) if (t) S.extra.set(t, b); }
      miss.forEach(id => S.looked.add(id));
    } catch (e) { console.warn('line bills', e); }
    looking = false; changed();
  }
  function changed() { render(); d.onChange(); }
  // today and yesterday come together: something sent after closing time must still show up the next day
  function load(sel) {
    if (!can()) return;
    const t0 = dayKey(Date.now()), y = dayKey(t0 - DAY_MS / 2);
    S.sel = sel || t0;
    const from = S.sel >= y ? y : S.sel, to = S.sel >= y ? t0 + 2 * DAY_MS : S.sel + DAY_MS;
    if (S.stop && S.from === from) { render(); return; }
    stop(); Object.assign(S, { from, list: null, fresh: false, err: false });
    S.stop = store.onLineDay(from, to, (list, fresh) => { S.list = list; S.fresh = S.fresh || fresh; changed(); lookup(); }, () => { S.err = true; changed(); });
  }
  function stop() { if (S.stop) S.stop(); S.stop = null; }
  const ofDay = t => (S.list || []).filter(n => dayKey(n.at) === t);
  const needs = l => l.filter(n => state(n).g === 'need').length;
  /* for เช็กก่อนปิดร้าน: messages of today and yesterday nobody has looked at yet */
  function summary() {
    const t0 = dayKey(Date.now()), l = (S.list || []).filter(n => n.at >= dayKey(t0 - DAY_MS / 2)), last = l[l.length - 1];
    return { on: can() && Object.keys(d.line().groups || {}).length > 0, ready: S.fresh, err: S.err, need: needs(l), last: last ? `ข้อความล่าสุดที่ได้รับ ${dayKey(last.at) === t0 ? '' : 'เมื่อวาน '}${hm(last.at)} จาก${last.who || 'กลุ่ม'}` : 'ยังไม่ได้รับข้อความ' };
  }
  const link = n => n.key && d.line().botUrl ? d.line().botUrl + '/img/m' + n.id + '?k=' + n.key : '';
  function rowHtml(n) {
    const s = state(n), url = link(n), f = n.st === 'bill' ? find(n.draft) : n.ref ? find(n.ref) : null;
    const words = n.type === 'text' ? n.text : n.type === 'audio' ? n.heard : n.type === 'file' ? n.text : '';
    const what = (n.type === 'text' ? '' : `<span class="ldk">${esc(KIND[n.type] || 'อื่นๆ')}</span> `) + (words ? `<span class="ldx">${esc(words)}</span>` : '');
    const media = !url || n.unsent ? '' : n.type === 'image' ? '<button type="button" class="ld-img">ดูรูป</button>' : n.type === 'audio' ? '<button type="button" class="ld-aud">▶ ฟังเสียง</button>' : '';
    const who = f ? `<button type="button" class="ld-open" title="เปิดบิลนี้">${esc(f.b.customer || 'ไม่มีชื่อลูกค้า')}${f.k === 'b' && f.b.doc ? ' #' + esc(f.b.doc) : ''} ›</button>` : '';
    const canMake = ['text', 'image', 'audio'].includes(n.type) && !n.unsent && !s.busy;
    const why = s.why || (n.st === 'dlv' && !n.ref ? n.why : '');
    const foot = s.g === 'need'
      ? `<p class="ldwhy">${esc(why)}${f ? ` · ตั๋วเดิม ${who}` : ''}</p><div class="ldact">${canMake ? `<button type="button" class="pri ld-make">${n.ref ? 'ลงเป็นบิลใหม่' : 'ลงบิล'}</button>` : ''}<button type="button" class="ld-ok">${n.ref ? 'เรียบร้อยแล้ว' : 'ไม่ใช่ตั๋ว'}</button></div>${canMake ? '' : '<p class="small">บอทอ่านแบบนี้ไม่ได้ ถ้าเป็นตั๋ว เปิดดูในไลน์แล้วพิมพ์ในหน้าลงบิล</p>'}`
      : `<div class="ldst"><span>${esc(s.t)}</span>${s.g === 'dlv' && !f ? `<small>${esc(why)}</small>` : who}${s.g === 'chat' && canMake ? '<button type="button" class="ld-make quiet">ลงบิล</button>' : ''}</div>`;
    return `<div class="ldrow ${s.g}" data-id="${esc(n.id)}"><div class="ldh"><b>${esc(n.who || 'กลุ่ม')}</b><span>${hm(n.at)}</span></div><div class="ldm">${what}${media}</div>${foot}</div>`;
  }
  function listHtml(l) {
    if (S.mode !== 'all') return l.filter(n => state(n).g === S.mode).map(rowHtml).join('');
    // runs of plain talk fold into one line, so what matters is not lost between them
    let out = '';
    for (let i = 0; i < l.length;) {
      let j = i; while (j < l.length && state(l[j]).g === 'chat') j++;
      if (j - i >= 3) {
        const id = l[i].id, op = S.open.has(id);
        out += `<button type="button" class="ldfold" data-fold="${esc(id)}" aria-expanded="${op}">💬 ไม่ใช่ตั๋ว ${j - i} ข้อความ · ${hm(l[i].at)}–${hm(l[j - 1].at)} ${op ? '▴' : '▾'}</button>` + (op ? l.slice(i, j).map(rowHtml).join('') : '');
        i = j;
      } else { j = Math.max(j, i + 1); out += l.slice(i, j).map(rowHtml).join(''); i = j; }
    }
    return out;
  }
  function render() {
    const el = $('#lineOut'); if (!el || !d.isOn('line')) return;
    const t0 = dayKey(Date.now()), days = [t0]; for (let i = 1; i < KEEP; i++) days.push(dayKey(days[i - 1] - DAY_MS / 2));
    const l = ofDay(S.sel), last = l[l.length - 1], cnt = { all: l.length }; for (const n of l) { const g = state(n).g; cnt[g] = (cnt[g] || 0) + 1; }
    const tabs = `<div class="seg ldays">${days.map((t, i) => { const w = i === 1 && S.fresh && S.sel >= t ? needs(ofDay(t)) : 0; return `<button type="button" data-day="${t}" aria-selected="${t === S.sel}">${i === 0 ? 'วันนี้' : i === 1 ? 'เมื่อวาน' : esc(thDay(new Date(t)))}${w ? ` ⚠️${w}` : ''}</button>`; }).join('')}</div>`;
    let body;
    if (!can()) body = '<p class="empty">ใช้ได้เมื่อเข้าสู่ระบบแล้ว</p>';
    else if (S.err) body = '<p class="empty">โหลดรายการไม่ได้ ลองปิดแล้วเปิดหน้านี้ใหม่</p>';
    else if (!S.list || (!S.fresh && !l.length)) body = `<p class="empty">${navigator.onLine ? 'กำลังโหลด…' : 'ไม่มีเน็ต ยังดูรายการไม่ได้'}</p>`;
    else if (!l.length) body = `<p class="empty">${Object.keys(d.line().groups || {}).length ? 'ยังไม่มีข้อความที่บอทจดไว้ในวันนี้' : 'ยังไม่ได้เชื่อมกลุ่มไลน์ (ตั้งค่า > LINE)'}</p>`;
    else {
      const need = cnt.need || 0, rows = listHtml(l);
      body = `<div class="ldtop ${need ? 'no' : 'ok'}"><b>${need ? `⚠️ มี ${need} ข้อความที่บอทไม่ได้ลง ช่วยดูหน่อย` : '✓ ดูครบแล้ว ไม่มีข้อความตกค้าง'}</b><span>ได้รับล่าสุด <b>${hm(last.at)}</b> จาก${esc(last.who || 'กลุ่ม')}${S.fresh && navigator.onLine ? '' : ' (ไม่มีเน็ต อาจยังไม่ใช่ล่าสุด)'} · ถ้าในไลน์มีข้อความใหม่กว่านี้ แปลว่ายังมาไม่ครบ</span></div>
        <div class="ldchips" role="group" aria-label="เลือกดู">${CHIPS.filter(([k]) => k === 'all' || cnt[k] || S.mode === k).map(([k, t]) => `<button type="button" data-m="${k}" aria-pressed="${S.mode === k}">${t} <b>${cnt[k] || 0}</b></button>`).join('')}</div>
        ${S.mode === 'need' && need > 1 ? `<button type="button" class="ld-all">ที่เหลือไม่ใช่ตั๋วทั้งหมด (${need})</button>` : ''}
        <div class="ldlist">${rows || '<p class="empty">ไม่มีรายการ 🎉</p>'}</div>`;
    }
    // a voice being played must not be cut off by a refresh
    const a = el.querySelector('audio'); if (a && !a.paused && !a.ended) { a.onended = a.onpause = () => render(); return; }
    el.innerHTML = tabs + body;
  }
  const notTicket = ids => { const f = { ok: Date.now(), okBy: d.userName() }; for (const id of ids) { const n = S.list.find(x => x.id === id); if (n) Object.assign(n, f); store.patchLineDay(id, f).catch(d.fail('บันทึกไม่สำเร็จ')); } changed(); };
  async function make(id) {
    const bot = d.line().botUrl;
    if (!bot || !store.idToken) { toast('ยังไม่ได้เชื่อมกับบอท'); return; }
    if (S.making.has(id)) return;
    S.making.add(id); render();
    try {
      const res = await fetch(bot + '/api/line-make', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await store.idToken() }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(50000) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'ลองใหม่อีกครั้ง');
      const n = S.list && S.list.find(x => x.id === id); if (n) Object.assign(n, { st: 'bill', draft: j.draft, mk: 0 });
      toast('ลงบิลร่างให้แล้ว อยู่ในออเดอร์ แตะชื่อลูกค้าเพื่อตรวจ', 4000);
    } catch (e) { console.warn('line-make', e); toast('ลงบิลไม่สำเร็จ: ' + (e.name === 'TimeoutError' || e.name === 'TypeError' ? 'ต่อบอทไม่ได้ ลองใหม่อีกครั้ง' : e.message), 5000); }
    S.making.delete(id); changed();
  }
  $('#lineOut').addEventListener('click', e => {
    const t = e.target, q = s => t.closest(s);
    let b;
    if ((b = q('[data-day]'))) { S.mode = 'all'; load(+b.dataset.day); return; }
    if ((b = q('[data-m]'))) { S.mode = S.mode === b.dataset.m ? 'all' : b.dataset.m; render(); return; }
    if ((b = q('[data-fold]'))) { const k = b.dataset.fold; S.open.has(k) ? S.open.delete(k) : S.open.add(k); render(); return; }
    if ((b = q('.ld-all'))) {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'กดอีกครั้งเพื่อยืนยันว่าไม่ใช่ตั๋วทั้งหมด'; setTimeout(() => { if (b.isConnected) render(); }, 4000); return; }
      notTicket(ofDay(S.sel).filter(n => state(n).g === 'need').map(n => n.id)); return;
    }
    const r = q('.ldrow'); if (!r) return;
    const n = (S.list || []).find(x => x.id === r.dataset.id); if (!n) return;
    if (q('.ld-ok')) notTicket([n.id]);
    else if (q('.ld-make')) make(n.id);
    else if (q('.ld-img')) d.openViewer(link(n));
    else if ((b = q('.ld-aud'))) { const a = document.createElement('audio'); a.controls = true; a.src = link(n); a.onerror = () => toast('เปิดเสียงไม่ได้ ไฟล์อาจหมดอายุในไลน์แล้ว'); b.replaceWith(a); a.play().catch(() => {}); }
    else if (q('.ld-open')) { const f = find(n.st === 'bill' ? n.draft : n.ref); if (f) f.k === 'd' ? d.openDraft(f.b) : d.openBill(f.b); }
  });
  return { load, stop, render, summary, 
    // from เช็กก่อนปิดร้าน: straight to what is left, yesterday's first if today has none
    showNeed() { S.mode = 'need'; const y = dayKey(S.sel - DAY_MS / 2); if (S.list && !needs(ofDay(S.sel)) && needs(ofDay(y))) S.sel = y; render(); }  };
}
