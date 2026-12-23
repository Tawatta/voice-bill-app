/* นับสต็อกวันละไม่กี่ตัว: which products to count today, and in which units. No screen or storage code here (tested in test/count.test.mjs). */
export const PER_DAY = 10, TOP_N = 100, MAX_RECHECK = 3, SKIP_DAYS = 7, DAY_MS = 864e5;
const r6 = v => Math.round(v * 1e6) / 1e6;

/* Units to count a product in: {unit, conv:[{u, n}]}, 1 unit = n of u. Taken from the product's own pack sizes;
   a unit the shop already set for its stock is kept. */
export function countUnits(p, s) {
  p = p || {};
  const list = (p.units || []).filter(x => x && x.u && +x.n > 0).map(x => ({ u: x.u, n: +x.n }));
  if (list.length && p.sunit && !list.some(x => x.u === p.sunit)) list.push({ u: p.sunit, n: 1 });
  const unit = (s && s.unit) || p.unit || (list[0] && list[0].u) || 'ลัง';
  const own = ((s && s.conv) || []).filter(c => c && c.u && c.u !== unit && +c.n > 0).map(c => ({ u: c.u, n: +c.n }));
  const main = list.find(x => x.u === unit);
  const more = main ? list.filter(x => x.u !== unit && !own.some(c => c.u === x.u)).map(x => ({ u: x.u, n: r6(main.n / x.n) })) : [];
  return { unit, conv: [...own, ...more] };
}
/* Smaller units that loose goods can be counted in. First = the one to suggest: single pieces when a case holds few (up to 24), else the biggest pack. */
export const looseUnits = cfg => {
  const l = (cfg.conv || []).filter(c => +c.n > 1).sort((a, b) => a.n - b.n);
  return l.length && l[l.length - 1].n <= 24 ? l.reverse() : l;
};

/* products: the shop's list; stock: {pid: {base, baseAt, low, re}}; left(pid): amount left now or null;
   skip: {pid: when}; rounds: extra lots asked for today; today: start of the day.
   -> todo [{p, why: 'new'|'neg'|'low'}], done [pid], goal, top {all, counted} */
export function countPlan({ products, stock, left, skip = {}, rounds = 0, today, now = Date.now() }) {
  const done = Object.keys(stock).filter(k => +stock[k].baseAt >= today).sort((a, b) => stock[b].baseAt - stock[a].baseAt);
  const goal = PER_DAY * (1 + rounds), room = Math.max(0, goal - done.length);
  const skipped = id => now - (+skip[id] || 0) < SKIP_DAYS * DAY_MS;
  const ranked = products.some(p => +p.rank > 0);
  const best = products.filter(p => !p.off && (!ranked || +p.rank > 0)).sort((a, b) => (+b.rank || 0) - (+a.rank || 0));
  const top = best.slice(0, TOP_N);
  const byId = new Map(products.map(p => [p.id, p]));
  // numbers that look wrong (below zero) or nearly out: a few a day, so they never push the new ones aside
  const again = [];
  for (const [id, s] of Object.entries(stock)) {
    const p = byId.get(id); if (!p || +s.baseAt >= today || skipped(id)) continue;
    const l = left(id); if (l == null) continue;
    if (l < -0.001) again.push({ p, why: 'neg' });
    else if (s.low !== '' && s.low != null && l <= +s.low && now - s.baseAt > 7 * DAY_MS) again.push({ p, why: 'low' });
  }
  const rk = (a, b) => (+b.p.rank || 0) - (+a.p.rank || 0);
  again.sort((a, b) => (a.why === b.why ? rk(a, b) : a.why === 'neg' ? -1 : 1));
  const cap = Math.max(0, MAX_RECHECK - done.filter(k => stock[k].re).length);
  const first = again.slice(0, Math.min(cap, room));
  const fresh = best.filter(p => !stock[p.id] && !skipped(p.id)).slice(0, room - first.length).map(p => ({ p, why: 'new' }));
  // same group next to each other = less walking
  fresh.sort((a, b) => String(a.p.group || '').localeCompare(String(b.p.group || ''), 'th') || rk(a, b));
  return { todo: [...first, ...fresh], done, goal, top: { all: top.length, counted: top.filter(p => stock[p.id]).length } };
}
