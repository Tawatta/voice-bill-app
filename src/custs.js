/* รวมชื่อลูกค้า: one customer written several ways ("เฮียเอก" / "เฮียเอกพริก") counts as one. Joining only records "this name means that one"
   (config/custAlias, also used by the LINE bot), so saved bills are never rewritten and a join can be undone at any time. */
import { custKey, soundKey, mainName, findCust, CK_HON } from '../line-bot/src/names.js';
import { grams } from './text.js';

function alike(a, b) {
  const x = soundKey(a), y = soundKey(b); if (x === y) return 1;
  if ((x.match(/\d+/g) || []).join() !== (y.match(/\d+/g) || []).join()) return 0; // รถ 8309 and รถ 8306 are two customers
  const hx = (x.match(CK_HON) || [''])[0], hy = (y.match(CK_HON) || [''])[0]; if (hx && hy && hx !== hy) return 0;
  const p = x.slice(hx.length), q = y.slice(hy.length); if (Math.min(p.length, q.length) < 3) return 0;
  const A = grams(p), B = new Set(grams(q)); return 2 * A.filter(g => B.has(g)).length / (A.length + grams(q).length);
}
/* Names on bills that look like another customer: [{from, n, amt, to: [names, best first]}]. used: Map name -> {n, amt}; official: Map name -> old bills.
   Left out: names the old program already had, names already joined, and names a person said are someone else. */
export function sameNames(used, official, alias) {
  const out = [], offs = [...official.keys()], cnt = [...official.values()];
  const weight = n => (official.get(n) || 0) * 1000 + ((used.get(n) || {}).n || 0);
  const mains = [...new Set([...offs, ...used.keys()].map(n => mainName(n, alias)))];
  for (const [from, u] of used) {
    if (official.get(from) > 0 || alias[custKey(from)] || custKey(from).length < 2) continue;
    const r = findCust(from, offs, alias, cnt), to = r.name ? [r.name, ...r.list] : [...r.list].sort((a, b) => weight(b) - weight(a));
    const near = mains.map(m => [m, m === from ? 0 : alike(from, m)]).filter(x => x[1] >= .62).sort((a, b) => b[1] - a[1]).map(x => x[0]);
    const list = [...new Set([...to, ...near])].filter(m => m !== from && (official.get(m) > 0 || weight(m) > weight(from) || (weight(m) === weight(from) && m > from))).slice(0, 6);
    if (list.length) out.push({ from, ...u, to: list });
  }
  return out.sort((a, b) => b.n - a.n);
}
/* What to record so that `from` counts as `to` (`to` stays the name on new bills). */
export function joinPatch(from, to, alias) {
  from = String(from || '').trim(); to = String(to || '').trim(); const kf = custKey(from), kt = custKey(to), m = {};
  if (kf.length < 2 || kt.length < 2 || from === to) return null;
  if (mainName(to, alias) !== to) { if (mainName(to, alias) === mainName(from, alias)) m[kt] = to; else to = mainName(to, alias); }
  m[kf] = to; return m;
}
/* Undo: the name stands on its own again. Two spellings with the same key (เจ้ออน / เจ้อ้อน) can only be told apart with no record at all. */
export const splitPatch = (from, alias) => ({ [custKey(from)]: custKey(mainName(from, alias)) === custKey(from) ? '' : from });
/* Price memory of the joined customer: the newest price of each product from either name. */
export function joinPrices(a, b, to) {
  a = a || {}; b = b || {}; const items = { ...(b.items || {}) };
  for (const [k, v] of Object.entries(a.items || {})) if (!items[k] || (+v.at || 0) > (+items[k].at || 0)) items[k] = v;
  const big = (+a.bills || 0) > (+b.bills || 0) ? a : b, o = { ...a, ...b, customer: to, items, at: Date.now() };
  for (const k of ['top', 'every', 'bills']) if (big[k] != null) o[k] = big[k];
  o.lastAt = Math.max(+a.lastAt || 0, +b.lastAt || 0); return o;
}

export function initCusts(d) {
  const { $, esc, money, toast, billsSince, billTotal } = d;
  let used = null;
  async function load() {
    render(); let l;
    try { l = await billsSince(Date.now() - 90 * 864e5); } catch (e) { console.warn(e); $('#cjList').innerHTML = '<p class="small">โหลดบิลไม่ได้ ลองใหม่อีกครั้ง</p>'; return; }
    used = new Map(); for (const b of l) { if (b.void || !b.customer) continue; const n = String(b.customer).trim(), x = used.get(n) || { n: 0, amt: 0 }; x.n++; x.amt += billTotal(b); used.set(n, x); }
    render();
  }
  const sum = x => `${x.n} บิล · ${money(x.amt)} บาท`;
  function render() {
    if (!used) { $('#cjList').innerHTML = '<p class="small">กำลังหาชื่อที่น่าจะซ้ำ…</p>'; return; }
    const al = d.alias(), off = d.official(), sug = sameNames(used, off, al);
    $('#cjList').innerHTML = sug.length ? `<div class="clist">${sug.map(s => `<div class="cj" data-from="${esc(s.from)}"><div><b>${esc(s.from)}</b> <span class="small">${esc(sum(s))}</span></div>
      <label>คือคนเดียวกับ <select>${s.to.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select></label>
      <div class="acts"><button type="button" class="pri cj-yes">รวมเป็นคนเดียวกัน</button><button type="button" class="cj-no">คนละคน</button></div></div>`).join('')}</div>` : '<p class="empty">ไม่มีชื่อที่น่าจะซ้ำแล้ว 🎉</p>';
    const all = [...new Set([...used.keys(), ...off.keys()])], g = new Map();
    for (const n of all) { const m = mainName(n, al); if (m !== n) g.set(m, [...(g.get(m) || []), n]); }
    $('#cjDone').innerHTML = g.size ? `<h3>รวมไว้แล้ว</h3><div class="clist">${[...g].map(([m, ns]) => { const t = [m, ...ns].reduce((a, n) => { const u = used.get(n); return u ? { n: a.n + u.n, amt: a.amt + u.amt } : a; }, { n: 0, amt: 0 });
      return `<div class="cj"><div><b>${esc(m)}</b> <span class="small">รวม ${esc(sum(t))} (90 วัน)</span></div>${ns.map(n => `<div class="cjn" data-from="${esc(n)}"><span>= ${esc(n)}${used.get(n) ? ` <span class="small">${esc(sum(used.get(n)))}</span>` : ''}</span><button type="button" class="cj-out">แยกออก</button></div>`).join('')}</div>`; }).join('')}</div>` : '';
    $('#cjNames').innerHTML = all.sort((a, b) => a.localeCompare(b, 'th')).map(n => `<option value="${esc(n)}">`).join('');
  }
  async function join(from, to) {
    const p = joinPatch(from, to, d.alias()); if (!p) { toast('ใส่ชื่อให้ครบ และต้องเป็นคนละชื่อกัน'); return false; }
    const main = p[custKey(from)];
    try { await d.save(p); } catch (e) { console.error(e); toast('รวมชื่อไม่สำเร็จ ลองใหม่อีกครั้ง', 4000); return false; }
    d.movePrices(from, main); render(); toast(`รวมแล้ว: "${from}" นับเป็น ${main}`, 3500); return true;
  }
  $('#v-cust').addEventListener('click', async e => {
    const r = e.target.closest('[data-from]'), from = r && r.dataset.from;
    if (e.target.closest('.cj-yes')) return join(from, r.querySelector('select').value);
    const no = e.target.closest('.cj-no'), out = e.target.closest('.cj-out');
    if (no || out) { try { await d.save(no ? { [custKey(from)]: from } : splitPatch(from, d.alias())); render(); toast(no ? `จำแล้วว่า "${from}" เป็นอีกคน` : `แยก "${from}" ออกแล้ว`); } catch (err) { console.error(err); toast('บันทึกไม่สำเร็จ'); } }
  });
  $('#cjGo').onclick = async () => { if (await join($('#cjFrom').value, $('#cjTo').value)) { $('#cjFrom').value = ''; $('#cjTo').value = ''; } };
  return { load, render };
}
