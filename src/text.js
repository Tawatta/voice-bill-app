// Reading order text: cleaning names, Thai numbers, units, one-line items, customer names, and how alike two names are.
// Nothing here touches the screen or the saved data, so it is covered by tests (npm test). keyNorm/hkey must match line-bot/src/index.js.
export const UNITS=['ลัง','แพ็ค','โหล','กระสอบ','ห่อ','มัด','ถุง','ขวด','แกลลอน','ปี๊บ','กล่อง','ซอง','แผง','ถัง','กก.','โล','ลูก','หิ้ว','พับ','กระป๋อง','กระปุก','ม้วน','แผ่น','ถาด','ใบ','หลอด','ก้อน','ชุด','พวง','ชิ้น'];
export const UNIT_ALIAS={'แพค':'แพ็ค','แพ็ก':'แพ็ค','แพก':'แพ็ค','แพ๊ค':'แพ็ค','pack':'แพ็ค','แกลอน':'แกลลอน','แกลลอน':'แกลลอน','กิโลฯ':'โล','ปิ๊บ':'ปี๊บ','ปี๊ป':'ปี๊บ','กิโล':'กก.','กิโลกรัม':'กก.','กก':'กก.','ลูก':'ลูก','กะสอบ':'กระสอบ','กสอบ':'กระสอบ'};
export function norm(s){return String(s||'').toLowerCase().replace(/[๐-๙]/g,d=>'๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/กรัม|กรัมม์/g,'g').replace(/มิลลิลิตร|มล\.?|ml/g,'ml').replace(/ลิตร/g,'l').replace(/(?<=[\d/]\s*)(?:กิโลกรัม|กิโล|กก\.?)/g,'kg').replace(/[\s\-_.,()\[\]\/'"]+/g,'')}
// keyNorm = the old norm, frozen: price docs are keyed by its hash (app + LINE bot), so it must never change
export function keyNorm(s){return String(s||'').toLowerCase().replace(/[๐-๙]/g,d=>'๐๑๒๓๔๕๖๗๘๙'.indexOf(d)).replace(/กรัม|กรัมม์/g,'g').replace(/มิลลิลิตร|มล\.?|ml/g,'ml').replace(/ลิตร/g,'l').replace(/กิโลกรัม|กิโล|กก\.?/g,'kg').replace(/[\s\-_.,()\[\]\/'"]+/g,'')}
export function grams(s){const a=[];for(let i=0;i<s.length-1;i++)a.push(s.slice(i,i+2));return a.length?a:[s]}
/* ---------- how alike two names are ----------
   Every keystroke compares the typed word with ~900 products and all their nicknames. The cleaned-up form of a name never changes,
   so it is worked out once per name and kept (about 6 times faster than cleaning it again on each comparison). */
const noTone=s=>s.replace(/[็่้๊๋]/g,''); // "แม๊กกี้" typed for "แม็กกี้": counts too, a hair below an exact spelling
const form=s=>{const m=new Map(),g=grams(s);for(const x of g)m.set(x,(m.get(x)||0)+1);return {s,m,n:g.length}};
const FORMS=new Map();
function formsOf(name){let f=FORMS.get(name);if(f)return f;
  const n=norm(name),t=noTone(n);f={a:form(n)};f.b=t===n?f.a:form(t);
  if(FORMS.size>8000)FORMS.clear();FORMS.set(name,f);return f}
function dice(A,B){if(!A.s||!B.s)return 0;if(A.s===B.s)return 1;let n=0;for(const [g,c] of A.m){const d=B.m.get(g);if(d)n+=c<d?c:d}return 2*n/(A.n+B.n)}
function score1(Q,C){const nq=Q.s,nc=C.s;if(nq===nc)return 1;let s=dice(Q,C);
  if(nc.includes(nq)||nq.includes(nc))s=Math.max(s,.72+.2*Math.min(nq.length,nc.length)/Math.max(nq.length,nc.length)+(nc.startsWith(nq)?.06:0));return s}
/* 0..1: the best of the product's name and nicknames */
export function score(q,p){
  const Q=formsOf(String(q||''));if(!Q.a.s)return 0;let best=0;
  const one=c=>{const C=formsOf(String(c||''));if(!C.a.s)return;
    let s=score1(Q.a,C.a);if(s<1&&(Q.b!==Q.a||C.b!==C.a))s=Math.max(s,score1(Q.b,C.b)-.03);
    if(s>best)best=s};
  one(p.name);if(p.aliases)for(const a of p.aliases)one(a);
  return best}
export function headOf(s){return norm(s).replace(/[0-9].*$/,'')}
/* One customer, many names: "เจ๊มะลิ" = "เจ้มะลิลูกชิ้น", "777" = "ร้าน777". Tone marks and spaces don't count, เจ๊/เจ้/เจ are the same.
   Returns {name, list}: name set when exactly one known customer fits (or a taught nickname), list = the candidates. */
const CK_HON = /^(เจ|เฮีย|ปา|พี|นา|ลุง|อา|ยาย|ตา|ราน|คุณ|นอง|ครู)/;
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
/* Thai number words just before a unit or after "ราคา" */
const NW='(?:หนึ่ง|นึง|เอ็ด|สอง|สาม|สี่|ห้า|หก|เจ็ด|แปด|เก้า|ศูนย์|สิบ|ยี่|ร้อย|พัน|ครึ่ง)';
export function wordsToNum(w){const v={'ศูนย์':0,'หนึ่ง':1,'นึง':1,'เอ็ด':1,'สอง':2,'ยี่':2,'สาม':3,'สี่':4,'ห้า':5,'หก':6,'เจ็ด':7,'แปด':8,'เก้า':9};
  let total=0,cur=0;const toks=w.match(new RegExp(NW,'g'))||[];
  for(const t of toks){if(t in v)cur=v[t];else if(t==='สิบ'){total+=(cur||1)*10;cur=0}else if(t==='ร้อย'){total+=(cur||1)*100;cur=0}else if(t==='พัน'){total+=(cur||1)*1000;cur=0}else if(t==='ครึ่ง'){total+=.5}}
  return total+cur}
export const UNIT_WORDS=[...UNITS.map(u=>u.replace('.','\\.?')),...Object.keys(UNIT_ALIAS)].sort((a,b)=>b.length-a.length).join('|');
export function unitOf(u){u=u.replace(/\s/g,'');if(UNIT_ALIAS[u])return UNIT_ALIAS[u];if(u==='กก')return 'กก.';return UNITS.find(x=>x===u||x.replace('.','')===u)||u}
export function prep(t){
  t=t.replace(/[๐-๙]/g,d=>'๐๑๒๓๔๕๖๗๘๙'.indexOf(d));
  t=t.replace(new RegExp('('+NW+'+)\\s*(?=(?:'+UNIT_WORDS+'))','g'),m=>wordsToNum(m)+' ');
  t=t.replace(new RegExp('(ราคา|ละ)\\s*('+NW+'+)','g'),(m,a,b)=>a+' '+wordsToNum(b));
  return t}
const FILL=/^(?:แล้วก็|และ|กับ|เอา|ก็|อีก|แล้ว|ต่อไป|ต่อ|ครับ|ค่ะ|คะ|นะ|,|\s)+|(?:แล้วก็|และ|กับ|ครับ|ค่ะ|นะ|,|\s)+$/g;
export function cleanName(s){let p;do{p=s;s=s.replace(FILL,'').trim()}while(s!==p);return s}
/* One typed line = one item: "มาม่า 5 ลัง @160", "ไข่ 10 แผง แผงละ 110", "โค้ก 1 ลัง 380" (bare number after the unit = price per unit),
   "ทิพรส 2 ลัง ราคา 450" / "... 450 บาท" (line total), "น้ำตาล 1 ลูก 50*24" / "พริกน้ำส้มบด 2กะสอบ185*8" (price of ONE unit = 50x24, 185x8). Returns null when the line doesn't fit. */
const NUM='(\\d[\\d,]*(?:\\.\\d+)?)';
export function parseLine(seg){
  const m=seg.match(new RegExp('^(.*?)(\\d+(?:\\.\\d+)?)\\s*('+UNIT_WORDS+')(?!(?!ละ)[ก-๙])(.*)$'));if(!m)return noUnitLine(seg);
  const name=cleanName(m[1]);if(!name)return null;
  const qty=+m[2],unit=unitOf(m[3]);let rest=m[4].trim(),price='',each='';const n=x=>+String(x).replace(/,/g,'');
  if(new RegExp('\\d\\s*(?:'+UNIT_WORDS+')(?![ก-๙])').test(rest))return null; // two items on one line
  let k;
  if((k=rest.match(new RegExp('^(?:ราคา\\s*)?'+NUM+'\\s*[*xX×]\\s*'+NUM+'\\s*(?:บาท)?$'))))each=Math.round(n(k[1])*n(k[2])*100)/100; // "2กะสอบ185*8" = 185x8 for ONE กระสอบ
  else if((k=rest.match(new RegExp('^(?:@|(?:'+UNIT_WORDS+')?\\s*ละ)\\s*'+NUM+'\\s*(?:บาท)?$'))))each=n(k[1]);
  else if((k=rest.match(new RegExp('^ราคา\\s*'+NUM+'\\s*(?:บาท)?$')))||(k=rest.match(new RegExp('^'+NUM+'\\s*บาท$'))))price=n(k[1]);
  else if((k=rest.match(new RegExp('^'+NUM+'$'))))each=n(k[1]);
  else if(rest&&!/\d/.test(rest))return {raw:cleanName(name+' '+rest),qty,unit,price:''};
  else if(rest)return null;
  if(each!==''&&price==='')price=Math.round(each*qty*100)/100;
  return {raw:name,qty,unit,price,each}}
/* No unit written: "อายิ1000g 1 2280" = 1 @2,280 (the unit is guessed from the price later); "รสดี 3" = 3; a lone big number
   ("อายิโล 2280") is a price for 1, since nobody orders 2,280 of anything here. */
export function noUnitLine(seg){const n=x=>+String(x).replace(/,/g,'');let k;
  if((k=seg.match(/^(.*?[ก-๙a-z][^\s]*)\s+(\d+(?:\.\d+)?)\s+@?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:บาท|บ\.?)?$/i))){const name=cleanName(k[1]);if(!name)return null;const q=n(k[2]),e=n(k[3]);return {raw:name,qty:q,unit:'',price:Math.round(q*e*100)/100,each:e}}
  if((k=seg.match(/^(.*?[ก-๙a-z][^\s]*)\s+(\d+(?:\.\d+)?)$/i))){const name=cleanName(k[1]);if(!name)return null;const v=n(k[2]);return v>=100?{raw:name,qty:1,unit:'',price:v,each:v}:{raw:name,qty:v,unit:'',price:''}}
  return null}
export function streamParse(text){
  const t=prep(text);const out=[];
  const re=new RegExp('(\\d+(?:\\.\\d+)?)\\s*('+UNIT_WORDS+')(?:\\s*(?:ราคา|ละ)\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:บาท)?|\\s+(\\d[\\d,]*(?:\\.\\d+)?)\\s*บาท|\\s+@?(\\d[\\d,]*(?:\\.\\d+)?)(?=\\s|$)(?!\\s*(?:'+UNIT_WORDS+')))?','g');
  let last=0,m;
  while((m=re.exec(t))){
    const name=cleanName(t.slice(last,m.index));last=re.lastIndex;
    if(!name){continue}
    const pr=(m[3]||m[4]||'').replace(/,/g,'');const ea=+(m[5]||'').replace(/,/g,'');
    if(m[5]&&ea<20){last=m.index+m[0].length-m[5].length;re.lastIndex=last} // a small bare number is the next item's start, not a price
    out.push(m[5]&&ea>=20?{raw:name,qty:+m[1],unit:unitOf(m[2]),price:r2(ea*+m[1]),each:ea}:{raw:name,qty:+m[1],unit:unitOf(m[2]),price:pr?+pr:''});
  }
  const rest=t.slice(last);
  for(let seg of rest.split(/\n|,/)){seg=cleanName(seg);if(!seg)continue;
    const mm=seg.match(/^(.*?)\s+(\d+(?:\.\d+)?)$/);
    out.push(mm?{raw:cleanName(mm[1]),qty:+mm[2],unit:'',price:''}:{raw:seg,qty:1,unit:'',price:''})}
  return out}
export const r2=n=>Math.round(n*100)/100;
export function hkey(str){let h=2166136261;for(const ch of keyNorm(str)){h^=ch.codePointAt(0);h=Math.imul(h,16777619)>>>0}return h.toString(36)}
