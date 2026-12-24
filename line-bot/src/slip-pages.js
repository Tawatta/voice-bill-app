// One ticket on several photos: pure rules, no AI and no network, so test/slip-pages.test.mjs can check them.
// The shop's rule (2026-12-24): photos sent in one go = one bill, separate bills are sent separately. Two safety nets:
// pages of one send that name different customers stay apart, and a page with only the grand total never becomes a bill.
//
// A draft made from photos carries pgs, one entry per photo:
// {i: photo id, k: photo key, n: lines read, nm: customer written on it, t: sent at, s: image set id, x: place in the set, u: sender, sum: 1 on a total-only page}

import { norm } from './slip.js';

const TOGETHER = 3000;          // LINE may leave the image set out (e.g. forwarded photos): the same sender's photos this close were one send
const NEAR = 5 * 60e3;          // how far back a total page sent on its own looks for its tickets
const num = s => { const n = +String(s || '').replace(/[,\s]/g, ''); return n > 0 ? n : 0; };

/* "รวม 2 ใบ / ยอด 24,910" -> {total, pages}. null when the text has item lines or no total. */
export function sumPage(text) {
  const ls = String(text || '').split('\n').map(l => l.replace(/[|=@]/g, ' ').trim()).filter(l => l && !/^ลูกค้า\s*:/.test(l));
  if (!ls.length || ls.length > 6 || ls.some(l => /\d\s*(ลัง|แพ็?ค|โหล|กระสอบ|ถุง|ขวด|กล่อง|ชิ้น|กก|ถัง|มัด|ห่อ|ซอง|ลูก|โล|หิ้ว|แผง|ม้วน)/.test(l))) return null;
  if (!ls.some(l => /รวม|ยอด/.test(l))) return null;
  // every line with a number must be about the total or how many slips, else it is an item
  if (ls.some(l => /\d/.test(l) && !/รวม|ยอด|ใบ|แผ่น|หน้า|ทั้งหมด|บาท/.test(l) && /[ก-๙a-z]{2}/i.test(l))) return null;
  const all = ls.join('\n'), pages = +((all.match(/(\d{1,2})\s*(?:ใบ|แผ่น|หน้า)/) || [])[1] || 0);
  const rest = all.replace(/\d{1,2}\s*(?:ใบ|แผ่น|หน้า)/g, ' ');
  const total = num((rest.match(/ยอด[^\d\n]*([\d,]+(?:\.\d+)?)/) || [])[1]) || Math.max(0, ...(rest.match(/\d[\d,]*(?:\.\d+)?/g) || []).map(num));
  return total ? { total, pages } : null;
}

const first = d => d.pgs[0], last = d => d.pgs[d.pgs.length - 1];
const byPage = (a, b) => (a.s && a.s === b.s && a.x && b.x ? a.x - b.x : (a.t || 0) - (b.t || 0) || (a.x || 0) - (b.x || 0));
const isSum = d => d.pgs.every(p => p.sum);
const nameOf = d => d.customer || (d.pgs.find(p => p.nm) || {}).nm || '';
const money = d => (d.items || []).reduce((a, i) => a + (+i.price || 0), 0);
const priced = d => (d.items || []).length > 0 && d.items.every(i => +i.price > 0);

/* docs = one sender's drafts made from photos. Returns the bills to join: [[draft, draft, ...], ...], pages in order, the first one is kept. */
export function planPages(docs, same = (a, b) => a === b) {
  const all = docs.filter(d => d && d.status === 'draft' && Array.isArray(d.pgs) && d.pgs.length && !d.editedAt && !d.held).sort((a, b) => byPage(first(a), first(b)));
  const out = [], used = new Set();
  // 1. what was sent in one go
  const sends = [];
  for (const d of all) {
    const g = sends.find(g => g.some(o => o.pgs.some(p => p.s && d.pgs.some(q => q.s === p.s))));
    const prev = sends[sends.length - 1], p = prev && last(prev[prev.length - 1]);
    if (g) g.push(d);
    else if (p && !p.s && !first(d).s && first(d).t - p.t <= TOGETHER) prev.push(d);
    else sends.push([d]);
  }
  for (const send of sends) {
    if (send.length < 2) continue;
    const slips = send.filter(d => !isSum(d)), bills = [];
    const names = []; for (const d of slips) { const n = nameOf(d); if (n && !names.some(x => same(x, n))) names.push(n); }
    for (const d of slips) {
      const n = nameOf(d);
      // one customer (or none) in the whole send: one bill. Several: each name starts its own, a page without a name follows the one before it
      const b = names.length < 2 ? bills[0] : n ? bills.find(b => b.some(o => nameOf(o) && same(nameOf(o), n))) : bills[bills.length - 1];
      if (b) b.push(d); else bills.push([d]);
    }
    for (const s of send.filter(isSum)) {
      if (!bills.length) continue;
      const t = s.sumT, hit = bills.find(b => b.every(priced) && Math.abs(b.reduce((a, d) => a + money(d), 0) - t) < 1);
      const before = bills.filter(b => byPage(first(b[0]), first(s)) < 0);
      const to = hit || (bills.length === 1 ? bills[0] : before[before.length - 1]);
      if (to) to.push(s);
    }
    for (const b of bills) if (b.length > 1) { b.forEach(d => used.add(d)); out.push(b); }
  }
  // 2. a total page sent on its own: only when the slips just before it add up to exactly that amount
  for (const s of all) {
    if (!isSum(s) || used.has(s)) continue;
    const run = []; let sum = 0, name = '';
    for (let i = all.indexOf(s) - 1; i >= 0; i--) {
      const d = all[i], n = nameOf(d);
      if (isSum(d) || used.has(d) || d.sumT || !priced(d) || first(s).t - last(d).t > NEAR || (n && name && !same(n, name))) break;
      run.unshift(d); sum += money(d); name = name || n;
      if (Math.abs(sum - s.sumT) < 1) { const b = [...run, s]; b.forEach(x => used.add(x)); out.push(b); break; }
      if (sum > s.sumT) break;
    }
  }
  return out;
}

/* The drafts of one bill put together. The first one keeps its id; every other ticket id goes into tks, so their messages still find the bill. */
export function joinPages(list) {
  const base = list.find(d => !isSum(d)) || list[0], S = list.find(d => d.sumT);
  const slips = list.filter(d => !isSum(d));
  const tag = d => (d.items || []).map(i => (i.pg || d.pgs.length > 1 ? i : { ...i, pg: first(d).i }));
  const b = { ...base, customer: slips.map(nameOf).find(Boolean) || '', items: slips.flatMap(tag), pgs: list.flatMap(d => d.pgs).sort(byPage) };
  // the slips first, the total last, whatever order they came in
  b.pgs = [...b.pgs.filter(p => !p.sum), ...b.pgs.filter(p => p.sum)];
  b.tks = [...new Set(list.flatMap(d => [d.tk, d.id, ...(d.tks || [])]))].filter(t => t && t !== b.tk);
  b.srcMsgs = [...new Set(list.flatMap(d => d.srcMsgs || []))];
  b.readN = slips.reduce((a, d) => a + (+d.readN || 0), 0);
  const skipped = slips.flatMap(d => d.skipped || []); if (skipped.length) b.skipped = skipped;
  if (slips.some(d => d.weak)) b.weak = 1;
  if (slips.some(d => d.urgent)) b.urgent = true;
  const orig = slips.map(d => d.orig).filter(Boolean).join('\n'); b.orig = orig;
  const unsure = slips.map(d => d.unsure).find(Boolean); if (unsure) b.unsure = unsure; else delete b.unsure;
  if (S) { b.sumT = S.sumT; if (S.sumN) b.sumN = S.sumN; }
  return b;
}

/* An edit by Reply makes a new draft from the AI's lines: give each line back the photo it came from. */
export function keepPages(items, old) {
  const key = i => norm(i.raw || i.name);
  return items.map(i => { if (i.pg) return i; const o = old.find(x => x.pg && (key(x) === key(i) || (x.pid && x.pid === i.pid))); return o ? { ...i, pg: o.pg } : i; });
}
