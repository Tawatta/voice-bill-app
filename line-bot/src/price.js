// Unit price x quantity = line total. Used by the bot and by the app (src/main.js), tested in test/price.test.mjs.
const r2 = n => Math.round(n * 100) / 100;
const pos = v => (+v > 0 ? +v : 0);

/* A line that has a unit price always costs unit price x quantity. Only the rounding of a split total (100 / 3) is left alone. */
export function syncLine(i) {
  const e = pos(i.each), q = +i.qty || 0;
  if (!e || !q || i.price === '' || i.price == null) return i;
  if (Math.abs(e * q - +i.price) > Math.max(0.05, 0.0051 * q)) i.price = r2(e * q);
  return i;
}
export const lineOff = i => syncLine({ each: i.each, qty: i.qty, price: i.price }).price !== i.price;

const stem = s => String(s || '').toLowerCase().replace(/[\s.\-_|/]+/g, '');
const sibling = (a, b) => { const x = stem(a.raw || a.name), y = stem(b.raw || b.name); return x.length >= 4 && x.slice(0, 4) === y.slice(0, 4); };
const near = (a, b) => Math.abs(a - b) < 0.01;

/* Runs of 2-5 lines next to each other, in the same unit, that include line k. */
function* runs(items, k) {
  for (let len = 2; len <= 5; len++) for (let s = Math.max(0, k - len + 1); s <= k && s + len <= items.length; s++) {
    const g = items.slice(s, s + len);
    if (g.every(x => x.unit === g[0].unit)) yield { g, q: g.reduce((a, x) => a + (+x.qty || 0), 0) };
  }
}

/* What the AI read, right after reading: price = the total written for the line, each = the unit price, calc = "155*5".
   Slips often bracket several lines and write one sum for them ("ถุงมือ L 3" + "ถุงมือ M 2" } 155x5 = 775): that sum belongs to all of
   them, so every line gets the unit price. Any other total that disagrees with unit price x quantity is kept in .sum as a warning. */
export function readTotals(items, text = '') {
  items.forEach((it, k) => {
    const m = String(it.calc || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/);
    if (m && !it.grp) {
      const a = +m[1], b = +m[2];
      for (const { g, q } of runs(items, k)) {
        if (q !== b || !g.every(x => x === it || (sibling(x, it) && (x.calc === it.calc || (!x.calc && (!pos(x.each) || near(+x.each, a))))))) continue;
        for (const x of g) { x.each = a; x.price = r2(a * x.qty); x.grp = 1; }
        break;
      }
      return;
    }
    const T = pos(it.price), e = pos(it.each), q = +it.qty || 1;
    if (it.grp || !T || (e && near(e * q, T))) return;
    for (const { g, q: Q } of runs(items, k)) {
      const u = T / Q;
      if (!g.some(x => near(pos(x.each), u))) continue;
      if (!g.every(x => !x.calc && !x.grp && (!pos(x.each) || Math.abs(x.each - u) <= u * 0.1)
        && (x === it || !pos(x.price) || near(+x.price, T) || near(+x.price, pos(x.each) * x.qty)))) continue;
      for (const x of g) { x.each = r2(u); x.price = r2(u * x.qty); x.grp = 1; }
      break;
    }
  });
  for (const it of items) {
    const T = pos(it.price), e = pos(it.each), q = +it.qty || 1;
    if (it.grp || !T || !e) continue;
    if (q > 1 && near(e, T)) { // one number read as both: a total only when the order says so ("=1520")
      const t = String(text).replace(/,/g, ''), n = String(T).replace('.', '\\.');
      if (new RegExp('(?:=|รวม)\\s*' + n + '(?![\\d.])').test(t) && !new RegExp('@\\s*' + n + '(?![\\d.])').test(t)) { it.each = r2(T / q); continue; }
      it.price = r2(e * q); continue;
    }
    if (Math.abs(e * q - T) > T * 0.01) it.sum = T;
    syncLine(it);
  }
  return items;
}

/* ---- price memory, shared by the bot and the app ----
   A price is dated by the day someone SAID it. A price filled in by itself and left alone keeps that old date, so an old price can't renew
   itself just by being printed again.
   Customer entry {u, unit, name, at: said on, used: last billed at it, g: the higher shop price already seen and passed over}; shop entry {u, at}. */
const KEEP = 45 * 864e5;
/* The price to fill in: this customer's own while they keep buying at it (or nobody said a newer one), else the shop's latest.
   newer = the shop has since sold it for more; seen = that was already asked about once for this customer. */
export function pickPrice(c, s, now) {
  const cc = c && +c.u > 0 ? c : null, ss = s && +s.u > 0 ? s : null, at = cc ? +cc.at || 0 : 0, sat = ss ? +ss.at || 0 : 0;
  if (cc && (!ss || now - Math.max(at, +cc.used || 0) < KEEP || at >= sat)) {
    const newer = ss && sat > at && ss.u > cc.u * 1.005 ? r2(+ss.u) : 0;
    return { u: r2(+cc.u), at, from: 'c', newer, seen: !!newer && +cc.g >= newer };
  }
  return ss ? { u: r2(+ss.u), at: sat, from: 'g', newer: 0, seen: false } : null;
}
/* What to remember for a customer after a bill. au = the date the price was said when it was not said on this bill. null = something newer is known. */
export function priceEntry(old, v, { au, now, used, shop }) {
  const at = au || now;
  if (old && (+old.at || 0) > at) return null;
  const e = { u: v.u, unit: v.unit, name: v.name, at }, same = old && Math.abs(old.u - v.u) < 0.011;
  if (au) e.used = Math.max(+used || 0, (old && +old.used) || 0);
  const g = Math.max((same && +old.g) || 0, shop && (+shop.at || 0) > at && +shop.u > v.u ? +shop.u : 0);
  if (g) e.g = g;
  return e;
}
