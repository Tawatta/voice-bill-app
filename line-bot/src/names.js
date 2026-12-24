// Shared by the app (src/text.js) and the LINE bot: who a customer name belongs to, and the key their prices are saved under.
/* One customer, many names: "เจ๊มะลิ" = "เจ้มะลิลูกชิ้น", "777" = "ร้าน777". Tone marks and spaces don't count, เจ๊/เจ้/เจ are the same.
   Returns {name, list}: name set when exactly one known customer fits (or a taught nickname), list = the candidates. */
export const CK_HON = /^(เจ|เฮีย|ปา|พี|นา|ลุง|อา|ยาย|ตา|ราน|คุณ|นอง|ครู)/;
export function custKey(s) { return String(s || '').toLowerCase().replace(/[\s.\-_,()'"]/g, '').replace(/[่-๋็์]/g, ''); }
export function findCust(q, official, alias) {
  const k = custKey(q); if (k.length < 2) return { name: '', list: [] };
  if (alias && alias[k]) return { name: alias[k], list: [alias[k]], taught: true };
  const offs = (official || []).filter(Boolean).map(o => [o, custKey(o)]);
  const ex = offs.find(x => x[1] === k); if (ex) return { name: ex[0], list: [ex[0]] };
  const hq = (k.match(CK_HON) || [''])[0], kb = k.slice(hq.length);
  const dig = (k.match(/\d{2,}/) || [''])[0], onlyDig = dig && !kb.replace(/\d/g, '');
  const list = offs.filter(([, ko]) => {
    const ho = (ko.match(CK_HON) || [''])[0], kob = ko.slice(ho.length);
    if (ko.startsWith(k) && k.length >= 3) return true;
    if (kb.length >= 2 && kob.startsWith(kb) && (!hq || hq === ho)) return true;
    if (onlyDig && ko.includes(dig)) return true;
    return kob.length >= 4 && k.startsWith(ko);
  }).map(x => x[0]).filter((n, i, a) => a.indexOf(n) === i);
  return { name: list.length === 1 ? list[0] : '', list: list.slice(0, 8) };
}
// keyNorm = the old norm, frozen: price docs are keyed by its hash (app + LINE bot), so it must never change
export function keyNorm(s){return String(s||'').toLowerCase().replace(/[๐-๙]/g,d=>'๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/กรัม|กรัมม์/g,'g').replace(/มิลลิลิตร|มล\.?|ml/g,'ml').replace(/ลิตร/g,'l').replace(/กิโลกรัม|กิโล|กก\.?/g,'kg').replace(/[\s\-_.,()\[\]\/'"]+/g,'')}
export function hkey(str){let h=2166136261;for(const ch of keyNorm(str)){h^=ch.codePointAt(0);h=Math.imul(h,16777619)>>>0}return h.toString(36)}
