// Shared by the app (src/text.js) and the LINE bot: who a customer name belongs to, and the key their prices are saved under.
/* One customer, many names: "เจ๊มะลิ" = "เจ้มะลิลูกชิ้น", "777" = "ร้าน777". Tone marks and spaces don't count, เจ๊/เจ้/เจ are the same.
   Returns {name, list}: name set when exactly one known customer fits (or a taught nickname), list = the candidates. */
export const CK_HON = /^(เจ|เฮีย|ปา|พี|นา|ลุง|อา|ยาย|ตา|ราน|คุณ|นอง|ครู)/;
export function custKey(s) { return String(s || '').toLowerCase().replace(/[\s.\-_,()'"]/g, '').replace(/[่-๋็์]/g, ''); }
/* The same name by ear: silent letters (ทองษ์ = ทอง), ศ/ษ/ส, กระเทียม = เทียม, and the word ตลาด don't count, so "โรงสีตลาดทองษ์" is a short form of "โรงสีทองศักดิ์". */
export function soundKey(s) {
  const k = custKey(String(s || '').replace(/[ก-ฮ][ิุ]?์/g, '')).replace(/[ศษ]/g, 'ส').replace(/ณ/g, 'น').replace(/กระ/g, '');
  const m = k.replace(/ตลาด/g, ''); return m.length >= 4 ? m : k;
}
/* The one name a customer is counted under: names joined in the app (รวมชื่อลูกค้า) or taught on a bill lead to it. Bills themselves keep the name they were printed with. */
export function mainName(name, alias) {
  let n = String(name || '').trim(); const seen = new Set();
  for (let k = custKey(n); alias && alias[k] && !seen.has(k); k = custKey(n)) { seen.add(k); n = alias[k]; }
  return n;
}
const BIG = 20; // a short name that fits several customers means the one who buys this many times more often than all the others together
/* counts[i] = bills of official[i] (optional). guess: true = picked by that rule, worth showing to a person. */
export function findCust(q, official, alias, counts) {
  const k = custKey(q); if (k.length < 2) return { name: '', list: [] };
  if (alias && alias[k]) { const n = mainName(q, alias); return { name: n, list: [n], taught: true }; }
  // every spelling the shop has, each with the name it counts under: a name that was joined into another still leads there
  const bills = new Map(), names = new Map(), uniq = l => [...new Set(l.map(x => x[0]))];
  const add = (o, n) => { const m = mainName(o, alias); if (!names.has(o)) names.set(o, m); if (!names.has(m)) names.set(m, m); bills.set(m, (bills.get(m) || 0) + n); };
  (official || []).forEach((o, i) => { if (o) add(o, +(counts && counts[i]) || 0); });
  for (const [a, to] of Object.entries(alias || {})) if (to && a !== custKey(to)) add(to, 0); // a name others were joined into is a known name too
  const offs = [...names].map(([o, m]) => [m, custKey(o)]);
  const same = offs.filter(x => x[1] === k), ex = same.find(x => x[0] === String(q).trim()) || same[0]; if (ex) return { name: ex[0], list: [ex[0]] };
  const hq = (k.match(CK_HON) || [''])[0], kb = k.slice(hq.length);
  const dig = (k.match(/\d{2,}/) || [''])[0], onlyDig = dig && !kb.replace(/\d/g, '');
  let list = uniq(offs.filter(([, ko]) => {
    const ho = (ko.match(CK_HON) || [''])[0], kob = ko.slice(ho.length);
    if (ko.startsWith(k) && k.length >= 3) return true;
    if (kb.length >= 2 && kob.startsWith(kb) && (!hq || hq === ho)) return true;
    if (onlyDig && ko.includes(dig)) return true;
    return kob.length >= 4 && k.startsWith(ko);
  }));
  if (!list.length && !dig) {
    const sq = soundKey(q), snd = [...names].map(([o, m]) => [m, soundKey(o)]);
    list = uniq(snd.filter(x => x[1] === sq));
    if (!list.length && sq.length >= 6) list = uniq(snd.filter(x => x[1].startsWith(sq)));
    if (list.length === 1) return { name: list[0], list, guess: true };
  }
  if (list.length > 1 && !dig && kb.length >= 3) {
    const by = [...list].sort((a, b) => bills.get(b) - bills.get(a)), top = bills.get(by[0]), rest = by.slice(1).reduce((s, n) => s + bills.get(n), 0);
    if (top >= BIG && top >= rest * BIG) return { name: by[0], list: by.slice(0, 8), guess: true };
  }
  return { name: list.length === 1 ? list[0] : '', list: list.slice(0, 8) };
}
// keyNorm = the old norm, frozen: price docs are keyed by its hash (app + LINE bot), so it must never change
export function keyNorm(s){return String(s||'').toLowerCase().replace(/[๐-๙]/g,d=>'๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/กรัม|กรัมม์/g,'g').replace(/มิลลิลิตร|มล\.?|ml/g,'ml').replace(/ลิตร/g,'l').replace(/กิโลกรัม|กิโล|กก\.?/g,'kg').replace(/[\s\-_.,()\[\]\/'"]+/g,'')}
export function hkey(str){let h=2166136261;for(const ch of keyNorm(str)){h^=ch.codePointAt(0);h=Math.imul(h,16777619)>>>0}return h.toString(36)}
