/* Changes to a bill after it was printed: which prices were really said this time, and what changed between two versions. */
const each = i => (+i.each > 0 ? +i.each : +i.qty > 0 && +i.price > 0 ? Math.round(+i.price / +i.qty * 100) / 100 : 0);
const key = i => (i.pid || i.name) + '|' + (i.unit || '');

/* The day a line's price was said, when that was not on this bill (0 = it was typed or read just now).
   auto = filled in by itself and left alone; a line of a printed bill whose price did not change keeps its date. */
export function saidOn(it, old) {
  if (it.auto) return +it.auto.at || 1;
  const o = old && (old.items || []).find(x => key(x) === key(it) && each(x) > 0 && Math.abs(each(x) - each(it)) < 0.011);
  return o ? +o.au || +old.date || 1 : 0;
}

const slim = b => ({ customer: b.customer || '', total: +b.total || 0, items: (b.items || []).map(i => ({ pid: i.pid || null, name: i.name || '', qty: i.qty ?? '', unit: i.unit || '', each: i.each ?? '', price: i.price ?? '' })) });
/* The part of a bill that is on the paper. */
export const paperSig = b => JSON.stringify([b.customer || '', String(b.doc ?? ''), (b.items || []).map(i => [i.pid || '', i.name || '', +i.qty || 0, i.unit || '', +i.price || 0])]);
/* The version being replaced, kept on the bill (bills.edits): what it said, who changed it and when. */
export const oldVersion = (b, by, at) => ({ at, by: by || '', ...slim(b) });

/* What changed from version a to version b, one sentence per change. */
export function billDiff(a, b, money) {
  const out = [], left = [...(b.items || [])];
  const say = i => `${i.qty} ${i.unit || ''} ${each(i) ? 'ราคา ' + money(each(i)) : 'ไม่มีราคา'}`;
  const take = f => { const k = left.findIndex(f); return k < 0 ? null : left.splice(k, 1)[0]; };
  if ((a.customer || '') !== (b.customer || '')) out.push(`ลูกค้า ${a.customer || '(ไม่มีชื่อ)'} เป็น ${b.customer || '(ไม่มีชื่อ)'}`);
  const rest = [];
  for (const o of a.items || []) { const n = take(x => key(x) === key(o)); if (!n) rest.push(o); else if (say(n) !== say(o)) out.push(`${o.name}: ${say(o)} เป็น ${say(n)}`); }
  for (const o of rest) { const n = o.pid && take(x => x.pid === o.pid); out.push(n ? `${o.name}: ${say(o)} เป็น ${say(n)}` : `เอาออก ${o.name} ${say(o)}`); }
  for (const n of left) out.push(`เพิ่ม ${n.name} ${say(n)}`);
  if (Math.abs((+a.total || 0) - (+b.total || 0)) >= 0.01) out.push(`ยอดรวม ${money(+a.total || 0)} เป็น ${money(+b.total || 0)}`);
  return out;
}

/* Bill numbers given out without internet carry this device's letter ("501-A"), so two devices can never hand out the same one. */
export const deviceTag = n => { let s = ''; for (n = Math.floor(n) + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
