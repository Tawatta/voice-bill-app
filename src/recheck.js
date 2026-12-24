/* ตรวจยอดบิล: looks back at saved bills for lines where unit price x quantity is not the amount that was printed.
   Reads the bill as it was saved and never changes it: which of the two numbers is right is for a person to say. */
import { syncLine, lineOff } from '../line-bot/src/price.js';
const r2 = n => Math.round(n * 100) / 100;
const pos = v => (+v > 0 ? +v : 0);
const total = b => (b.total != null ? +b.total : (b.items || []).reduce((a, i) => a + pos(i.price), 0));
const unitPrice = i => pos(i.each) || (pos(i.price) && pos(i.qty) ? i.price / i.qty : 0);
const key = i => i.pid + '|' + (i.unit || '');

/* What a product sold for on the other bills: Map(product|unit -> [{ id, u }]). */
export function priceBook(bills) {
  const m = new Map();
  for (const b of bills) if (!b.void) for (const i of b.items || []) {
    const u = pos(i.each); if (!i.pid || !u || lineOff(i)) continue; // only prices someone gave, not amount / quantity
    if (!m.has(key(i))) m.set(key(i), []);
    m.get(key(i)).push({ id: b.id, u });
  }
  return m;
}

/* off   = unit price x quantity is not the line's amount (calc = what it should be, diff = printed - calc, each = unit price that would explain the amount)
   odd   = unit price far from what the same product and unit sold for on other bills
   blind = has an amount but no unit price, so there is nothing to multiply
   sum   = the bill's total is not the sum of its lines */
export function checkBill(b, book) {
  const r = { b, off: [], odd: [], blind: [], sum: 0 };
  for (const i of b.items || []) {
    const p = pos(i.price), q = pos(i.qty); if (!p) continue;
    if (lineOff(i)) {
      const calc = syncLine({ each: i.each, qty: i.qty, price: i.price }).price, e = q ? r2(p / q) : 0;
      r.off.push({ i, calc, diff: r2(p - calc), each: e && Math.abs(e - i.each) <= i.each * 0.3 ? e : 0 });
      continue;
    }
    if (!pos(i.each)) r.blind.push({ i, each: q ? r2(p / q) : 0 });
    const u = unitPrice(i), l = (book && i.pid && book.get(key(i)) || []).filter(x => x.id !== b.id).map(x => x.u).sort((x, y) => x - y);
    if (l.length && u) { const h = l.length >> 1, m = l.length % 2 ? l[h] : (l[h - 1] + l[h]) / 2; if (u < m * 0.6 || u > m * 1.7) r.odd.push({ i, each: r2(u), usual: r2(m) }); }
  }
  const s = r2((b.items || []).reduce((a, i) => a + pos(i.price), 0)), t = total(b);
  if (Math.abs(s - t) > 0.05) r.sum = r2(t - s);
  r.diff = r2(r.off.reduce((a, x) => a + x.diff, 0) + r.sum);
  r.ok = b.chkOk != null && +b.chkOk === t; // someone said this amount is right; a later change of the amount asks again
  r.bad = !r.ok && (r.off.length > 0 || r.odd.length > 0 || r.sum !== 0);
  return r;
}
export function checkBills(bills, others = bills) {
  const book = priceBook(others), all = bills.filter(b => !b.void).map(b => checkBill(b, book));
  return { n: all.length, bad: all.filter(x => x.bad), blind: all.filter(x => x.blind.length) };
}
