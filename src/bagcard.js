/* การ์ด "ถุงหลายขนาด" on the ซื้อเข้า form: one kind of plastic bag, a box per size for the number of ลูก, checked against the bill's own numbers.
   The rules are in line-bot/src/bag.js; this file only draws and reads the boxes. */
import { bagIssues, bagPacks, bagTotal, typeKey } from '../line-bot/src/bag.js';
const KEY = 'bagWords';
export const learned = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const learn = (word, key) => { const k = typeKey(word); if (!k) return; try { localStorage.setItem(KEY, JSON.stringify({ ...learned(), [k]: key })); } catch {} };
export const newBag = () => ({ word: '', type: '', guess: false, packs: '', each: '', amount: '', kg: 30, sizes: [], filled: false });
const show = s => s.replace('*', '×').replace('.5', '½');

export function bagStatus(g, types, money) {
  if (!g.type && !g.word && !bagPacks(g)) return { cls: '', text: 'เลือกชนิดถุง แล้วใส่จำนวนลูกใต้แต่ละขนาด' };
  const bad = bagIssues(g, types), n = bagPacks(g), sum = `${n} ลูก · ${(n * (+g.kg || 0)).toLocaleString('en-US')} โล · ${money(bagTotal(g))} บาท`;
  if (bad.length) return { cls: 'no', text: '⚠️ ' + bad.join(' · ') };
  const checked = g.packs && g.amount;
  return { cls: 'ok', text: (checked ? '✓ ' : '') + sum + (checked ? ' ตรงกับบิล' : '') + (g.filled ? ' · บางขนาดอ่านเลขไม่ออก แอปเติมให้จากยอดรวม ช่วยดูอีกที' : '') };
}
export function bagCardHtml(g, i, types, esc, money) {
  const t = types.find(t => t.key === g.type), known = t ? t.sizes.map(s => s.size) : [];
  const sizes = [...known, ...g.sizes.map(s => s.size).filter(s => !known.includes(s))], st = bagStatus(g, types, money);
  const num = (f, label, ph = '') => `<label>${label}<input data-f="${f}" type="number" inputmode="decimal" min="0" step="any" value="${esc(g[f])}" placeholder="${ph}"></label>`;
  return `<div class="bag" data-g="${i}"><div class="bagh"><select class="bg-type" aria-label="ชนิดถุง"><option value="">เลือกชนิดถุง</option>${types.map(x => `<option value="${esc(x.key)}"${x.key === g.type ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select><button type="button" class="del bg-del" aria-label="ลบถุงชุดนี้">×</button></div>
   ${g.word && (g.guess || !t) ? `<p class="bagq">บิลเขียนว่า “${esc(g.word)}” ${t ? `แอปเดาว่าคือ ${esc(t.label)} ถ้าไม่ใช่ เลือกใหม่แล้วแอปจะจำไว้` : 'เลือกชนิดให้ตรง แล้วแอปจะจำไว้'}</p>` : ''}
   ${sizes.length ? `<div class="bags">${sizes.map(s => { const n = (g.sizes.find(x => x.size === s) || {}).n || ''; return `<label class="${n ? 'on' : ''}${known.includes(s) ? '' : ' un'}"><span>${esc(show(s))}</span><input class="bg-n" data-s="${esc(s)}" type="number" inputmode="numeric" min="0" step="any" value="${esc(n)}" aria-label="${esc(show(s))} กี่ลูก"></label>`; }).join('')}</div>
   <div class="bagn">${num('each', 'ราคาต่อโล')}${num('kg', '1 ลูก = กี่โล')}${num('packs', 'บิลเขียนกี่ลูก', 'ไม่ใส่ก็ได้')}${num('amount', 'บิลเขียนกี่บาท', 'ไม่ใส่ก็ได้')}</div>` : ''}
   <p class="bagst ${st.cls}" aria-live="polite">${esc(st.text)}</p></div>`;
}
/* A box on the card changed. Returns 'draw' when the card needs drawing again, 'sum' when only the numbers changed, '' when it wasn't ours. */
export function bagEdit(g, el) {
  const v = el.value === '' ? '' : Math.max(0, +el.value || 0);
  if (el.classList.contains('bg-type')) { g.type = el.value; g.guess = false; if (g.type) learn(g.word, g.type); return 'draw'; }
  if (el.classList.contains('bg-n')) {
    const s = g.sizes.find(x => x.size === el.dataset.s); if (s) s.n = v; else g.sizes.push({ size: el.dataset.s, n: v });
    g.filled = false; el.closest('label').classList.toggle('on', !!v); return 'sum';
  }
  if (['each', 'kg', 'packs', 'amount'].includes(el.dataset.f)) { g[el.dataset.f] = v; return 'sum'; }
  return '';
}
