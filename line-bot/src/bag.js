// Plastic-bag bills from the factory: one handwritten line holds many sizes, with the number of ลูก (written "ห่อ") above each size:
//     5     1     3     5     12     5
//   6x14  7x15  8x16  9x18  12x20  12x26  หนา   31 ห่อ   50   46,500        (93C = 93 x 10 โล, 50 = price per โล)
// The numbers check each other: 5+1+3+5+12+5 = 31 ลูก, 31 x 30 โล x 50 = 46,500. Pure rules, no AI and no screen (test/bag.test.mjs).
const r2 = n => Math.round(n * 100) / 100;
const pos = v => { const n = +String(v ?? '').replace(/,/g, ''); return n > 0 ? n : 0; };
export const KG = 30; // โล in one ลูก, unless the bill says otherwise

/* "6 x 14", "6×14" -> "6*14"; "4 1/2*7", "4ครึ่ง*7" -> "4.5*7"; '' when it is not a size */
export function sizeKey(s) {
  const t = String(s || '').replace(/\s*(?:1\s*\/\s*2|½|ครึ่ง)/g, '.5').replace(/\s+/g, '');
  const m = t.match(/^(\d+(?:\.5)?)[*x×X](\d+(?:\.5)?)$/);
  return m ? m[1] + '*' + m[2] : '';
}
/* "6*14บาง1/2" -> {size: '6*14', type: 'บาง1/2'}. Sticks ("ไม้10*4อ้วน") don't start with the size, so they are left out. */
export function splitName(name) {
  const m = String(name || '').trim().match(/^(\d+\s*(?:1\/2|ครึ่ง)?\s*[*x×X]\s*\d+)\s*(\D.*)$/);
  const size = m && sizeKey(m[1]);
  return size ? { size, type: m[2].trim() } : null;
}
export function typeKey(s) {
  return String(s || '').toLowerCase().replace(/[\s.\-_"'()〃]+/g, '').replace(/ถุง|หูหิ้ว|หิ้ว|ตรา/g, '').replace(/บาง(?:1\/2|½|ครึ่ง)$/, 'บาง');
}
/* The shop's bags by kind: [{key, label, sizes: [{size, p}]}], best sellers first. The same bag entered twice: the one sold more. */
export function bagTypes(products) {
  const T = new Map();
  for (const p of products || []) {
    if (p.off) continue;
    const s = splitName(p.name), key = s && typeKey(s.type); if (!key) continue;
    const t = T.get(key) || T.set(key, { key, labels: {}, rank: 0, sizes: new Map() }).get(key);
    t.rank += +p.rank || 0; t.labels[s.type] = (t.labels[s.type] || 0) + 1;
    const old = t.sizes.get(s.size); if (!old || (+p.rank || 0) > (+old.rank || 0)) t.sizes.set(s.size, p);
  }
  const area = s => s.split('*').map(Number);
  return [...T.values()].sort((a, b) => b.rank - a.rank).map(t => ({
    key: t.key, label: Object.entries(t.labels).sort((a, b) => b[1] - a[1])[0][0],
    sizes: [...t.sizes].map(([size, p]) => ({ size, p })).sort((a, b) => area(a.size)[0] - area(b.size)[0] || area(a.size)[1] - area(b.size)[1]),
  }));
}
/* Words the factory writes -> the shop's kind. guess = worked out from the price level, not confirmed by the shop: the screen says so.
   learned = {word key: kind key}, picked by the shop on this device. */
const WORDS = [[/^(?:ll|l1|li|แอลแอล)$/, 'll'], [/^(?:แดง|มะม่วงแดง|มวงแดง)$/, 'มะม่วงแดง'], [/^hd/, 'hdมะม่วง'], [/^(?:p|pp|พี)$/, 'ไฮโซ', 1], [/^pe$/, 'เย็น', 1]];
export function findType(types, word, learned = {}) {
  const k = typeKey(word); if (!k) return null;
  const has = x => types.find(t => t.key === x);
  if (learned[k] && has(learned[k])) return { t: has(learned[k]), guess: false };
  if (has(k)) return { t: has(k), guess: false };
  for (const [re, to, g] of WORDS) if (re.test(k) && has(to)) return { t: has(to), guess: !!g };
  return null;
}

const isKg = u => /^(?:c|โล|กก\.?|กิโล|กิโลกรัม|kg)$/i.test(String(u || '').trim());
/* One line as the AI read it -> {bag} (sold by weight, many sizes: shown as a card) or {item} (one ordinary line).
   row = {name, qty, unit, each, total, bag: {type, packs, sizes: [{size, n}]}} */
export function readRow(row, types, learned) {
  const b = row && row.bag, sizes = ((b && b.sizes) || []).map(s => ({ size: sizeKey(s && s.size), n: pos(s && s.n) || '' })).filter(s => s.size);
  if (!b || !sizes.length) return { item: row };
  const f = findType(types, b.type, learned), packs = pos(b.packs) || '', each = pos(row.each) || '', amount = pos(row.total) || '';
  if (sizes.length === 1 && !isKg(row.unit)) { // "50 มัด 6x11 มะม่วงแดง 60": counted in มัด, an ordinary line
    const hit = f && f.t.sizes.find(s => s.size === sizes[0].size);
    return { item: { ...row, name: sizes[0].size + (f ? f.t.label : ' ' + (b.type || '')), pid: hit ? hit.p.id : null, pname: hit ? hit.p.name : '' } };
  }
  const g = { word: String(b.type || ''), type: f ? f.t.key : '', guess: !!(f && f.guess), packs, each, amount, kg: KG, sizes, filled: false };
  // โล per ลูก, from the bill's own numbers
  const kg = packs && (each && amount ? amount / each / packs : isKg(row.unit) && pos(row.qty) ? pos(row.qty) * (/^c$/i.test(row.unit) ? 10 : 1) / packs : 0);
  if (kg && Number.isInteger(r2(kg)) && kg >= 5 && kg <= 60) g.kg = r2(kg);
  // numbers above the sizes that were not read, where only one answer is possible
  const none = sizes.filter(s => !s.n), sum = sizes.reduce((a, s) => a + (+s.n || 0), 0);
  if (packs && none.length) {
    if (none.length === 1 && packs - sum > 0) { none[0].n = packs - sum; g.filled = sizes.length > 1; }
    else if (packs - sum === none.length) { none.forEach(s => { s.n = 1; }); g.filled = true; }
  }
  return { bag: g };
}
export const bagPacks = g => g.sizes.reduce((a, s) => a + (+s.n || 0), 0);
export const bagTotal = g => r2(bagPacks(g) * (+g.kg || 0) * (+g.each || 0));
/* What does not add up on a card, in the shop's words. Empty = everything fits. */
export function bagIssues(g, types) {
  const out = [], n = bagPacks(g), sum = bagTotal(g), t = types && types.find(t => t.key === g.type);
  if (types && !t) out.push('ยังไม่ได้เลือกชนิดถุง');
  if (!n) out.push('ยังไม่ได้ใส่จำนวนลูก');
  else if (g.packs && n !== +g.packs) out.push(`บวกได้ ${n} ลูก แต่บิลเขียน ${g.packs} ลูก`);
  if (!+g.each) out.push('ยังไม่มีราคาต่อโล');
  else if (n && g.amount && Math.abs(sum - g.amount) > 0.5 && !(g.packs && n !== +g.packs)) out.push(`คิดได้ ${sum.toLocaleString('en-US')} บาท แต่บิลเขียน ${(+g.amount).toLocaleString('en-US')} บาท`);
  if (t) for (const s of g.sizes) if (+s.n && !t.sizes.some(x => x.size === s.size)) out.push(`ไม่มี ${s.size} ${t.label} ในรายการสินค้า`);
  return out;
}
/* The card as ordinary purchase lines, one per size, in ลูก */
export function bagItems(g, types) {
  const t = (types || []).find(t => t.key === g.type), each = r2((+g.kg || 0) * (+g.each || 0));
  return g.sizes.filter(s => +s.n > 0).map(s => {
    const hit = t && t.sizes.find(x => x.size === s.size);
    return { pid: hit ? hit.p.id : null, name: hit ? hit.p.name : s.size + (t ? t.label : ' ' + g.word), qty: +s.n, unit: 'ลูก', each: each || '', total: each ? r2(each * s.n) : '' };
  });
}
/* Does unit price x quantity give the amount written on an ordinary line? */
export const rowOff = i => pos(i.each) && pos(i.qty) && pos(i.total) && Math.abs(pos(i.each) * pos(i.qty) - pos(i.total)) > Math.max(0.5, pos(i.total) * 0.005);
/* Problems in a whole reading: used to decide on a second look at the photo, and which of two readings to keep.
   Returns the lines in words, so the second look knows where to look. */
export function readingIssues(rows, total) {
  const out = []; let sum = 0;
  (rows || []).forEach((row, i) => {
    const at = `บรรทัดที่ ${i + 1} (${String(row.name || (row.bag && row.bag.type) || '').slice(0, 60)}): `;
    const g = row.bag && readRow(row, []).bag;
    if (g) { sum += pos(row.total) || bagTotal(g); bagIssues(g).forEach(x => out.push(at + x)); return; }
    sum += pos(row.total) || pos(row.each) * pos(row.qty);
    if (rowOff(row)) out.push(at + `${row.qty} x ${row.each} ไม่เท่ากับ ${row.total}`);
  });
  if (pos(total) && Math.abs(sum - total) > 1) out.push(`ทุกบรรทัดรวมได้ ${r2(sum)} แต่ยอดท้ายบิลคือ ${total}`);
  return out;
}
/* One line per kind for the AI: "หนา: 6x11 6x14 ..." */
export const bagHint = types => types.filter(t => t.sizes.length > 1).slice(0, 40).map(t => t.label + ': ' + t.sizes.map(s => s.size.replace('*', 'x')).join(' ')).join('\n').slice(0, 3000);
