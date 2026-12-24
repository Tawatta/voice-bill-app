// Handwritten slips: pure rules, no AI and no network, so test/slip.test.mjs can check them.

export function norm(s) {
  return String(s || '').toLowerCase().replace(/(\d)\s*[x×*\/]\s*(\d)/g, '$1$2').replace(/[๐-๙]/g, d => '๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/กรัม/g, 'g')
    .replace(/มิลลิลิตร|มล\.?|ml/g, 'ml').replace(/ลิตร/g, 'l').replace(/(?<=[\d/]\s*)(?:กิโลกรัม|กิโล|กก\.?)/g, 'kg').replace(/[\s\-_.,()\[\]\/'"]+/g, '');
}
export function grams(s) { const a = []; for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2)); return a.length ? a : [s]; }

/* How many item lines the slip has, as written: the app compares it with the bill, so a line that was read but not entered is noticed. */
export function slipLines(text) { return String(text || '').split('\n').filter(l => /\|/.test(l) && /\d/.test(l) && !/^\s*ลูกค้า\s*:/.test(l)).length; }

/* Lines marked with a ก are warehouse items; unmarked (or only ✓) lines are front-shop items and stay off the bill.
   Only when at least one line has the ก mark; otherwise every line is kept. The mark is drawn left or right of the line
   (right: รถ7507, 2026-12-24), so "[ก]" counts at either end. */
const MARK_L = /^\s*\[(ก|✓|✔)\]\s*/, MARK_R = /[\s|]*\[(ก|✓|✔)\]\s*$/;
export function warehouseOnly(text) {
  const ls = String(text || '').split('\n');
  const marks = l => [l.match(MARK_L), l.match(MARK_R)].filter(Boolean).map(m => m[1]);
  const isK = l => marks(l).includes('ก');
  const isItem = l => /\|/.test(l) || /\d/.test(l);
  const strip = l => l.replace(MARK_L, '').replace(MARK_R, '');
  const nK = ls.filter(isK).length, nT = ls.filter(l => !isK(l) && marks(l).length).length, nI = ls.filter(l => !/^\s*ลูกค้า\s*:/.test(l) && isItem(l)).length;
  // one "ก" on a long slip with no ✓ ticks at all is almost always a misread (a red ditto dash "—〃" before a line, 2026-12-23 รถ8119):
  // a real mixed slip ticks the front-shop lines. Keep every line then.
  if (!nK || (nK === 1 && nT === 0 && nI >= 5)) return { text: ls.map(strip).join('\n'), skipped: [] };
  const keep = [], skipped = [];
  for (const l of ls) {
    if (isK(l) || /^\s*ลูกค้า\s*:/.test(l) || !isItem(l)) keep.push(strip(l));
    else skipped.push(strip(l).split('|')[0].trim());
  }
  return { text: keep.join('\n'), skipped: skipped.filter(Boolean) };
}

/* "อร่อย ล | 1 | ลัง" = small, "ทิพรส ญ" = big: a lone ล / ญ after the NAME is the size (after the number ล is ลัง). */
export function sizeWord(name) {
  return String(name || '').replace(/(\S)\s+\(?(ล|ญ)\)?\.?\s*$/, (m, a, z) => a + ' ' + (z === 'ล' ? 'เล็ก' : 'ใหญ่'));
}
export function sizeWords(text) {
  return String(text || '').split('\n').map(l => { const i = l.indexOf('|'); return i < 1 || /^\s*ลูกค้า\s*:/.test(l) ? l : sizeWord(l.slice(0, i).trim()) + ' ' + l.slice(i); }).join('\n');
}

const plain = s => norm(s).replace(/[่-์]/g, ''); // tone marks are the first thing lost in handwriting
function share(a, b) { const g = grams(plain(a)), T = new Set(grams(plain(b))); return g.filter(x => T.has(x)).length / g.length; }
/* Do the words on the slip look like this product's name or one of its nicknames? */
export function resembles(word, p) {
  if (plain(word).length < 2) return false;
  return [p.name, ...(p.aliases || [])].some(n => plain(n) === plain(word) || share(word, n) >= 0.5 || (plain(n).length >= 4 && share(n, word) >= 0.6));
}
/* May the product the AI picked for a handwritten line go on the bill? A wrong product with a price on it looks right and gets
   printed, so when the word on the slip doesn't look like the product the line stays red with the word that was read.
   see = the word read from the photo the second time, said = the word from the first reading, usual = this customer buys it. */
export function trust(p, { see, said, sure, usual }) {
  const w = String(see), n = String(p.name);
  if ((/เล็ก/.test(w) && !/เล็ก/.test(n) && /ใหญ่/.test(n)) || (/ใหญ่/.test(w) && !/ใหญ่/.test(n) && /เล็ก/.test(n))) return false; // small asked, big picked
  if (resembles(see, p)) return sure !== false || !!usual;
  // a nickname that shares no letters with the name ("ชูรส" = อายิ): only when both readings saw the same word and the AI is sure
  return sure === true && plain(see) === plain(said);
}
