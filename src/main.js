import { store, cloud } from './store.js';
import { initAI, aiReady, readOrder, startRecording } from './ai.js';
import { initBackup } from './backup.js';
import { syncLine, lineOff, pickPrice, priceEntry } from '../line-bot/src/price.js';
import { saidOn, paperSig, oldVersion, billDiff } from './edits.js';
import { bagTypes, readRow, bagIssues, bagItems, rowOff, readingIssues, bagHint } from '../line-bot/src/bag.js';
import { bagCardHtml, bagStatus, bagEdit, newBag, learned } from './bagcard.js';
import { checkBills } from './recheck.js';
import { initLineDay } from './lineday.js';
import { countUnits, looseUnits, countPlan, PER_DAY } from './count.js';
import { initCusts, joinPrices } from './custs.js';
import { initReports } from './reports.js';
import { initStorage } from './storage.js';
import { PAY_KINDS, payKind, payLabel, payPatch, oweText } from './pay.js';
import { UNITS, UNIT_WORDS, norm, grams, score, headOf, custKey, findCust, mainName, unitOf, prep, cleanName, parseLine, streamParse, r2, hkey } from './text.js';

const DEF_SET={title:'บิลเงินสด',shop:'ชื่อร้าน',lines:'',staff:'Admin',foot:'',nextDoc:1};
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>Math.random().toString(36).slice(2,10)+Date.now().toString(36);
let rec=null;
let products=[],settings={...DEF_SET},bills=[],prices={},lastP={},hist=null;
let items=[],editingBill=null,justPrinted=false;
let paidEdit=false; // the รับเงินแล้ว box was ticked/unticked by hand on the bill on screen
/* Lists on pages that are not open are not drawn, only marked: they are drawn when the page is opened (see show). */
const isOn=v=>$('#v-'+v).classList.contains('on');
const stale={};
/* Run fn once after the current burst of changes instead of on every keystroke. */
const later=(fn,ms)=>{let t=0;return()=>{clearTimeout(t);t=setTimeout(fn,ms)}};

function toast(m,ms=2600){const t=$('#toast');t.textContent=m;t.style.display='block';clearTimeout(t._h);t._h=setTimeout(()=>t.style.display='none',ms)}
function status(m){$('#status').textContent=m}

/* ---------- storage ---------- */
const fail=m=>e=>{console.error(e);toast(m)};
const thSort=new Intl.Collator('th').compare;
async function saveProduct(p){
  const i=products.findIndex(x=>x.id===p.id);if(i<0)products.push(p);else products[i]=p;
  sortProducts();renderProducts();refreshDatalist();
  await store.saveProduct({...p,aliases:p.aliases||[]}).catch(fail('บันทึกสินค้าไม่สำเร็จ'))}
async function deleteProduct(id){products=products.filter(p=>p.id!==id);renderProducts();refreshDatalist();await store.deleteProduct(id).catch(fail('ลบไม่สำเร็จ'))}
async function saveSettings(){await store.saveSettings({...settings}).catch(fail('บันทึกตั้งค่าไม่สำเร็จ'))}
function saveBill(b){const i=bills.findIndex(x=>x.id===b.id);if(i<0)bills.unshift(b);else bills[i]=b;renderBills();payPut(b);setTimeout(renderOrd);
  // with the offline cache the write is queued and syncs later, so printing never waits on it
  store.saveBill(b).catch(fail('บันทึกบิลไม่สำเร็จ'));saveVoiceClip(b)}
/* A printed bill printed again: only what this screen changed is written. Paid / delivered / cancelled belong to whoever set them last, never to
   an older copy left open here. The version before the change is kept on the bill (edits). */
function saveEdit(b,base){const now=bills.find(x=>x.id===b.id)||base,by=store.user()?.name||'',changed=paperSig(b)!==paperSig(now);
  const f={};if(!now.key)f.key=b.key;if(!now.printedAt)f.printedAt=b.printedAt;
  if(changed)Object.assign(f,{doc:b.doc,customer:b.customer,items:b.items,total:b.total,editedAt:Date.now(),editedBy:by});
  if(paidEdit)Object.assign(f,{unpaid:b.unpaid,paidAt:b.unpaid?null:Date.now(),payHow:null});
  const old=changed?oldVersion(now,by,Date.now()):null,nb={...now,...f,...(old?{edits:[...(now.edits||[]),old]}:{})};
  for(const L of [bills,hist?hist.list:[]]){const i=L.findIndex(x=>x.id===b.id);if(i>=0)L[i]=nb}
  renderBills();payPut(nb);setTimeout(renderOrd);
  if(Object.keys(f).length)store.editBill(b.id,f,old).catch(fail('บันทึกบิลไม่สำเร็จ'));
  if(changed){saveVoiceClip(nb);savePrices(nb)}
  return nb}
/* Keep the voice with the bill as it was finally saved: later these pairs can teach a speech model the shop's words. */
let lastVoice=null;
function saveVoiceClip(b){const v=lastVoice;if(!v||!store.saveClip||Date.now()-v.at>30*60e3)return;lastVoice=null;
  if(v.wav.length>900000)return; // Firestore keeps up to ~1 MB per record: skip very long recordings
  const said=(b.customer?b.customer+' ':'')+(b.items||[]).map(i=>`${i.name} ${i.qty} ${i.unit}${i.price?' '+i.price:''}`).join(' ');
  store.saveClip(b.id+'_v',{audio:v.wav,mime:'audio/wav',heard:v.heard||'',final:said,bill:b.id,at:Date.now(),from:'app'}).catch(e=>console.warn('clip',e))}
function sortProducts(){products.sort((a,b)=>thSort(a.name,b.name))}

/* ---------- text matching ---------- */
function rankFor(qs,max=8){
  qs=qs.filter(q=>norm(q));if(!qs.length)return [];
  const heads=qs.map(headOf).filter(h=>h.length>=3);
  const sc=products.map(p=>{let s=0;for(const q of qs)s=Math.max(s,score(q,p));
    const np=norm(p.name);for(const h of heads)if(np.includes(h))s=Math.max(s,.55+.3*h.length/Math.max(np.length,1)+Math.min(.1,score(qs[0],p)/10));
    return [s,p]}).filter(x=>x[0]>=.35);const top=custTop();sc.forEach(x=>{x[2]=x[0]+bonus(x[1],top)});
  sc.sort((a,b)=>b[2]-a[2]||a[1].name.length-b[1].name.length);return sc.slice(0,max).map(x=>x[1])}
let sugOpen=null;
function sugHtml(it,q){const qs=q!=null?[q]:[it.raw,it.name];const list=rankFor(qs);if(q==null&&list.length===1&&list[0].id===it.pid)return '';
  if(!list.length)return q?'<span class="small">ไม่พบสินค้าที่คล้าย ลองพิมพ์คำอื่น</span>':'';
  return '<span class="small">ใช่ตัวไหน แตะเลือก:</span>'+list.map(p=>`<button type="button" class="pick${p.id===it.pid?' on':''}" data-pid="${esc(p.id)}">${esc(p.name)}</button>`).join('')}
function setProduct(it,p){const was=it.pid;delete it.uFree;it.pid=p.id;it.name=p.name;it.sure=1;
  const learn=it.raw&&norm(it.raw)!==norm(p.name)&&!(p.aliases||[]).some(a=>norm(a)===norm(it.raw))&&was!==p.id;
  const pu=(p.units||[]).map(u=>u&&u.u).filter(Boolean);if(!it.unit||it.auto||(pu.length&&!pu.includes(it.unit)&&it.unit!==p.unit))it.unit=usualUnit(p);if(it.auto){it.price='';it.each='';delete it.auto}autoPrice(it);return learn?saveProduct({...p,aliases:[...(p.aliases||[]),it.raw]}).then(()=>toast(`จำแล้ว: "${it.raw}" = ${p.name}`)):null}
/* What the shop sells often, and what this customer buys, wins between look-alike names (data from the old program + new bills). */
let custAlias={};
/* Customers the old program knew, with how many bills each had there. */
function officialCust(){const m=new Map();for(const p of Object.values(prices))if(p&&p.customer&&+p.bills>0)m.set(p.customer,Math.max(m.get(p.customer)||0,+p.bills));return m}
const whoIs=q=>{const o=officialCust();return findCust(q,[...o.keys()],custAlias,[...o.values()])};
/* The name a bill's customer is counted under (see src/custs.js). Bills keep the name they were printed with. */
const mainCust=n=>mainName(n,custAlias);
/* After a customer name is typed or read: use the name the shop already knows (with a way back), or offer the choices. */
function resolveCust(){const box=$('#custHint');const v=$('#cust').value.trim();if(!box)return;
  if(box.innerHTML&&box.dataset.v===v)return; // same name again (the field lost focus to a tap on a choice): keep the buttons
  box.innerHTML='';box.dataset.v=v;if(!v)return;
  const r=whoIs(v);
  if(r.name&&r.name!==v){$('#cust').value=r.name;box.dataset.v=r.name;box.innerHTML=`<span class="lbl">ใช้ชื่อ <b>${esc(r.name)}</b> (พิมพ์ว่า ${esc(v)})</span><button type="button" data-keep="${esc(v)}" data-to="${esc(r.name)}">ไม่ใช่ ใช้ "${esc(v)}"</button>`+(r.guess?r.list.filter(n=>n!==r.name).map(n=>`<button type="button" data-once="1" data-from="${esc(v)}" data-pick="${esc(n)}">${esc(n)}</button>`).join(''):'');return}
  if(!r.name&&r.list.length>1)box.innerHTML=`<span class="lbl">หมายถึงคนไหน แตะเลือก:</span>`+r.list.map(n=>`<button type="button" data-from="${esc(v)}" data-pick="${esc(n)}">${esc(n)}</button>`).join('')}
/* A LINE order whose customer was worked out from a short name: say what was written, with the other choices. */
function custAsHint(b){const box=$('#custHint');if(!box||!b.custAs||$('#cust').value!==b.customer)return;const r=whoIs(b.custAs);if(!r.guess||r.name!==b.customer)return;
  box.dataset.v=b.customer;box.innerHTML=`<span class="lbl">ในใบเขียนว่า "${esc(b.custAs)}" ใช้ชื่อ <b>${esc(b.customer)}</b> ถ้าไม่ใช่ แตะเลือก:</span>`+r.list.filter(n=>n!==b.customer).map(n=>`<button type="button" data-once="1" data-from="${esc(b.custAs)}" data-pick="${esc(n)}">${esc(n)}</button>`).join('')+`<button type="button" data-keep="${esc(b.custAs)}">ใช้ "${esc(b.custAs)}"</button>`}
function teachCust(from,to){const k=custKey(from);if(!k)return;custAlias[k]=to;store.saveCustAlias&&store.saveCustAlias({[k]:to}).catch(()=>{});syncCatalog()}
let ctxCust='',maxRank=1;
function custDoc(c){c=c==null?(ctxCust||($('#cust')?$('#cust').value.trim():'')):c;return c?prices[ckey(c)]||null:null}
function custTop(c){const d=custDoc(c);const m=new Map();if(d&&Array.isArray(d.top))d.top.forEach(t=>t&&t.p&&m.set(t.p,t));return m}
function bonus(p,top){const r=+p.rank||0;let b=r>0?.04*Math.log(1+r)/Math.log(1+maxRank):(p.off?-.03:0);if(top&&top.has(p.id))b+=.05;return b}
function match(q){let best=null,bs=0,ba=-1,a2=-1;const top=custTop();for(const p of products){const s=score(q,p);if(s<.5)continue;const a=s+bonus(p,top)+(s===1?.1:0);if(a>ba){a2=ba;ba=a;bs=s;best=p}else if(a>a2)a2=a}
  // two products almost equally close ("น้ำปลา"): keep the best guess but show the choices on the line
  if(best&&bs<1&&ba-a2<.03)bs=Math.min(bs,.7);return best?{p:best,s:bs}:null}

/* Last line of a typed order with no amount and no close product = the customer ("เจ๊หมวย", "8309 ซอยไก่"). */
function custLine(seg){seg=cleanName(seg);let m;if((m=seg.match(/^ลูกค้า\s*[:：]?\s*(.+)$/)))return m[1].trim();
  if(!seg||new RegExp('\\d\\s*(?:'+UNIT_WORDS+')').test(seg)||/\s\d+(?:\.\d+)?$/.test(seg))return '';
  const mt=match(seg);return mt&&mt.s>=.75?'':seg}
function localParse(text){
  const lines=String(text).split(/\n/).map(x=>x.trim()).filter(Boolean);
  if(lines.length>1){let customer='';const cl=lines.findIndex(l=>/^ลูกค้า/.test(cleanName(l)));
    const isKnown=knownCustTest();
    if(cl<0&&isKnown(lines[0])){customer=cleanName(lines[0]);lines.shift()}
    else if(cl>=0){customer=custLine(lines[cl]);lines.splice(cl,1)}else{const c=custLine(prep(lines[lines.length-1]));if(c){customer=c;lines.pop()}
      else if(!/\d/.test(lines[0])){const f=custLine(lines[0]);if(f){customer=f;lines.shift()}}} // name on the first line, no numbers, not a product
    const out=[];for(const l of lines){const one=parseLine(prep(l));if(one)out.push(one);else out.push(...streamParse(l))}
    out.customer=customer;return out}
  // one line: "เจ้หนิง น้ำมันองุ่น 10 ลัง 613" / "... อู่ทอง1มัด เจ้แฮม": a known customer's name at the start or the end
  const isKnown=knownCustTest();let t=String(text).trim(),customer='';const w=t.split(/\s+/);
  for(let k=Math.min(3,w.length-1);k>=1;k--){const head=w.slice(0,k).join(' ');if(/\d/.test(head))continue;const mt=match(head);if(mt&&mt.s>=.75)continue;if(isKnown(head)){customer=cleanName(head);t=w.slice(k).join(' ');break}}
  const out=streamParse(t);
  if(!customer&&out.length>1){const l=out[out.length-1];if(l.qty===1&&!l.unit&&l.price===''&&!/\d/.test(l.raw)&&isKnown(l.raw)){const mt=match(l.raw);if(!(mt&&mt.s>=.75)){customer=l.raw;out.pop()}}}
  out.customer=customer;return out}
function knownCustTest(){const kc=new Set(knownCustomers().map(norm));return l=>{const c=cleanName(l);const n=norm(c);return n.length>=2&&!new RegExp('\\d\\s*(?:'+UNIT_WORDS+')').test(c)&&(kc.has(n)||!!whoIs(c).name)}}
/* Unit price and line total stay in step: a unit price set means total = unit price x qty. */
function eachOf(i){if(+i.each>0)return +i.each;const q=+i.qty||0;return q>0&&i.price!==''&&+i.price>0?r2(+i.price/q):''}
function toItem(x,pid){
  const p=pid?products.find(q=>q.id===pid):null;const mt=p?{p,s:1}:match(x.raw);
  const e=+x.each>0?+x.each:(+x.price>0?+x.price/(+x.qty||1):0);const byP=mt&&!x.unit&&e?unitByPrice(mt.p,e):'';
  return syncLine({id:uid(),raw:x.raw,...(+x.sum>0?{sum:+x.sum}:{}),pid:mt?mt.p.id:null,name:mt?mt.p.name:x.raw,qty:x.qty||1,unit:byP||(mt?fitUnit(mt.p,x.unit):x.unit)||(mt?usualUnit(mt.p):'')||'ลัง',price:x.price===''||x.price==null?'':+x.price,each:+x.each>0?+x.each:'',sure:mt?mt.s:0})}
/* No unit written but a price ("อายิโล 1 2280"): the unit whose usual price is closest (ลัง 2,280, not แพ็ค 458). */
function unitByPrice(p,e){let best='',bd=1e9;for(const u of p.units||[]){const g=+u.p>0?+u.p:0;if(!g)continue;const d=Math.abs(Math.log(e/g));if(d<bd){bd=d;best=u.u}}return bd<=Math.log(1.35)?best:''}
/* The unit this customer usually takes this product in, else the unit it usually sells in. */
function usualUnit(p,c){const t=custTop(c).get(p.id);return (t&&t.u)||p.unit||''}
/* "กิโล" said for a product sold in "โล" (and the reverse) is the same unit. */
const USYN=[['กก.','โล'],['ถุง','ห่อ','ซอง'],['ซอง','ห่อ'],['ลูก','กระสอบ'],['กล่อง','ลัง']];
function fitUnit(p,u){if(!u)return u;const us=(p.units||[]).map(x=>x.u);if(!us.length||us.includes(u))return u;for(const g of USYN)if(g.includes(u)){const o=g.find(x=>us.includes(x));if(o)return o}return usualUnit(p)} // a unit the product doesn't have: its usual one
/* Price filled in by itself when nobody said one: this customer's last price for the same product and unit, or the shop's latest price
   when the customer's is old or missing. Marked so the line shows where it came from; typing a price replaces it. */
const ukey=(pid,u)=>String(pid).replace(/^p/,'')+'|'+(u||'');
function priceGuess(it,c){if(!it.pid)return null;const d=custDoc(c);const iu=d&&d.items?(d.items[ikey(it)+'~'+(it.unit||'')]||null):null;
  const ia=d&&d.items?d.items[ikey(it)]:null;const cu=iu||(ia&&ia.unit===it.unit?ia:null);const g=lastP[ukey(it.pid,it.unit)];
  return pickPrice(cu,g,Date.now())}
/* This customer's own old price was filled in, but the shop has since sold it for more: {u, seen}, else null. */
function shopMore(it,c){if(!it.auto||it.auto.from!=='c')return null;const g=priceGuess(it,c);return g&&g.newer&&Math.abs(g.u-eachOf(it))<.011?{u:g.newer,seen:g.seen}:null}
/* A typed price far from this product's usual price ("280" when it is 2,280): returns the usual price, else 0. */
function oddPrice(it,c){if(!it.pid||it.auto)return 0;const q=+it.qty||1;const e=+it.each>0?+it.each:(+it.price>0?+it.price/q:0);if(!e)return 0;
  const g=priceGuess(it,c);if(!g||!(g.u>0))return 0;return e<g.u*.6||e>g.u*1.7?g.u:0}
function autoPrice(it,c){if(!it.pid||(it.price!==''&&it.price!=null&&!it.auto))return false;const g=priceGuess(it,c);
  if(!g){if(it.auto){it.price='';it.each='';delete it.auto}return false}
  it.each=g.u;it.price=r2(g.u*(+it.qty||1));it.auto={from:g.from,at:g.at};return true}
function autoPrices(list,c){let n=0;for(const i of list)if(autoPrice(i,c))n++;return n}

/* ---------- bill view ---------- */
function unitOpts(sel){const list=[...UNITS];if(sel&&!list.includes(sel))list.push(sel);return list.map(u=>`<option${u===sel?' selected':''}>${esc(u)}</option>`).join('')}
/* A bill line whose product is known lists only that product's units (ลัง/แพ็ค/ห่อ), plus "อื่นๆ" to type one that is missing. */
function prodUnits(p){if(!p)return [];return [...new Set([...(p.units||[]).filter(u=>u&&u.u).sort((a,b)=>(+b.n||1)-(+a.n||1)).map(u=>u.u),p.unit].filter(Boolean))]}
function lineUnitOpts(it){const p=it.pid&&products.find(x=>x.id===it.pid);const us=prodUnits(p);if(us.length<1||!p)return unitOpts(it.unit);
  const list=[...us];if(it.unit&&!list.includes(it.unit))list.push(it.unit);
  return list.map(u=>`<option${u===it.unit?' selected':''}>${esc(u)}</option>`).join('')+'<option value="__other">อื่นๆ (พิมพ์เอง)…</option>'}
function unitList(){if($('#uAll'))return;const d=document.createElement('datalist');d.id='uAll';d.innerHTML=UNITS.map(u=>`<option value="${esc(u)}">`).join('');document.body.appendChild(d)}
/* product names for the ซื้อเข้า form only */
function refreshDatalist(){if(!$('#v-buy')||!isOn('buy')){stale.buy=1;return}stale.buy=0;let d=$('#plist');if(!d){d=document.createElement('datalist');d.id='plist';document.body.appendChild(d)}d.innerHTML=products.map(p=>`<option value="${esc(p.name)}">`).join('')}
/* The lines are rebuilt after many changes; the cursor stays in the box it was in. */
function keepFocus(box,draw){const a=document.activeElement;const inBox=a&&a!==document.body&&box.contains(a);
  const id=inBox?a.id:'',card=inBox&&!id?a.closest('.it')?.dataset.i:null;let s=null,e=null;if(inBox)try{s=a.selectionStart;e=a.selectionEnd}catch{}
  draw();
  if(!inBox)return;const el=id?document.getElementById(id):card!=null?box.querySelector(`.it[data-i="${card}"]`):null;if(!el)return;
  el.focus({preventScroll:true});try{if(s!=null)el.setSelectionRange(s,e)}catch{}}
/* New prices from another device or the bot: never redraw while someone is typing in a line, wait until they leave the box. */
let redrawWaits=false;
function renderFromElsewhere(){const a=document.activeElement;if(a&&a.tagName==='INPUT'&&$('#items').contains(a)){redrawWaits=true;return}redrawWaits=false;renderItems()}
$('#items').addEventListener('focusout',()=>{if(redrawWaits)setTimeout(()=>{if(redrawWaits)renderFromElsewhere()},50)});
function renderItems(){unitList();
  const box=$('#items');keepFocus(box,()=>drawItems(box));renderPaper();quickSoon()}
function drawItems(box){
  if(!items.length){box.innerHTML='<div class="empty">ยังไม่มีรายการ กดไมค์แล้วพูด หรือพิมพ์ แล้วกด "ลงบิล"</div>';return}
  box.innerHTML=items.map((it,i)=>{
    const bad=!it.pid;const weak=it.pid&&it.sure<.75&&norm(it.raw)!==norm(it.name);
    return `<div class="it${bad?' bad':''}" data-i="${i}" tabindex="0" aria-label="รายการที่ ${i+1} ${esc(it.name||it.raw||'')}">
      <div class="pn"><label for="n${it.id}">${i+1}. สินค้า</label><div class="nrow"><span class="no" aria-hidden="true">${i+1}</span><input id="n${it.id}" class="f-name" value="${esc(it.name)}" autocomplete="off" enterkeyhint="done"><button type="button" class="f-sug" aria-label="ดูสินค้าที่ใกล้เคียง" title="ดูสินค้าที่ใกล้เคียง">▾</button><button class="del" aria-label="ลบบรรทัด" title="ลบ">×</button></div></div>
      <div><label for="q${it.id}">จำนวน</label><input id="q${it.id}" class="f-qty" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.qty)}"></div>
      <div><label for="u${it.id}">หน่วย</label>${it.uFree?`<input id="u${it.id}" class="f-unit" list="uAll" value="" placeholder="พิมพ์หน่วย${it.unit?' (เดิม '+esc(it.unit)+')':''}" autocomplete="off">`:`<select id="u${it.id}" class="f-unit">${lineUnitOpts(it)}</select>`}</div>
      <div><label for="e${it.id}">ราคา/หน่วย</label><input id="e${it.id}" class="f-each" type="text" inputmode="decimal" autocomplete="off" value="${esc(fmtIn(eachOf(it)))}" placeholder="${(()=>{const l=lastFor(it);return l?'ก่อน '+esc(money(l.u)):''})()}"></div>
      <div><label for="p${it.id}">ราคารวม</label><input id="p${it.id}" class="f-price" type="text" inputmode="decimal" autocomplete="off" value="${esc(fmtIn(it.price))}" placeholder="${(()=>{const l=lastFor(it);return l?'ครั้งก่อน '+esc(money(l.u*(+it.qty||1))):'เว้นไว้'})()}"></div>
      ${it.auto&&!bad?`<p class="note auto">${it.auto.from==='c'?'ราคาครั้งก่อนของลูกค้านี้':'ราคาล่าสุดของร้าน'}${it.auto.at?' ('+esc(thDay(new Date(it.auto.at)))+')':''} ถ้าวันนี้ราคาไม่เท่านี้ แก้ได้เลย</p>`:''}
      ${(()=>{const o=bad?null:shopMore(it,$('#cust').value.trim());return o?`<p class="note odd">⚠️ ราคาร้านล่าสุด ${esc(money(o.u))}/${esc(it.unit||'')} สูงกว่าราคาที่ใส่ให้ <button type="button" class="f-shop">ใช้ ${esc(money(o.u))}</button></p>`:''})()}
      ${it.pq&&!bad?`<p class="note odd pq">⚠️ ราคานี้บอทใส่ให้จากข้อความในกลุ่ม แต่ไม่ชัวร์ (${esc(it.pq)}) <button type="button" class="f-pqok">ถูกแล้ว</button></p>`:''}
      ${(()=>{const o=bad?0:oddPrice(it,$('#cust').value.trim());return o?`<p class="note odd">⚠️ ราคาปกติ ${esc(money(o))}/${esc(it.unit||'')} ราคาที่ใส่ต่างมาก ตรวจอีกที</p>`:''})()}
      ${it.sum?`<p class="note odd sum">⚠️ ในตั๋วเขียนยอด ${esc(money(it.sum))} แต่ ${esc(money(eachOf(it)))} × ${esc(it.qty)} = ${esc(money(it.price))} ตรวจราคาต่อหน่วยอีกที</p>`:''}
      ${(()=>{const o=oddQty(it,$('#cust').value.trim());return o?`<p class="note odd">⚠️ จำนวน ${esc(it.qty)} ${esc(it.unit||'')} ดูผิดปกติ (${esc(o)}) ตรวจอีกที</p>`:''})()}
      ${bad?`<p class="note">ไม่รู้จัก "${esc(it.raw)}" พิมพ์หรือเลือกชื่อสินค้าที่ถูก แล้วระบบจะจำไว้<button class="f-new">เพิ่มเป็นสินค้าใหม่</button></p>`:weak?`<p class="note" style="color:var(--mute)">ได้ยินว่า "${esc(it.raw)}" ถ้าไม่ใช่ แตะเลือกตัวที่ถูกข้างล่าง</p>`:''}
      ${(bad||weak||sugOpen===it.id)?`<div class="sug">${sugHtml(it)}</div>`:''}
    </div>`}).join('')}
$('#items').addEventListener('focusout',e=>{if(e.target.tagName==='INPUT'&&e.target.classList.contains('f-unit')&&!e.target.value.trim()){const it=rowOf(e.target);if(it&&it.uFree){delete it.uFree;setTimeout(renderItems,0)}}});
function rowOf(el){const r=el.closest('.it');return r?items[+r.dataset.i]:null}
$('#items').addEventListener('change',async e=>{
  if(!e.target.isConnected)return; // the card was just rebuilt (a suggestion was picked): its old box must not undo the pick
  const it=rowOf(e.target);if(!it)return;const c=e.target.classList;
  if(c.contains('f-qty')||c.contains('f-each')||c.contains('f-price')){if(!c.contains('f-qty'))handPrice(e.target,it);syncRow(e.target,it);if(!c.contains('f-qty')&&e.target.value.trim())e.target.value=fmtIn(numIn(e.target.value));renderPaper();return}
  else if(c.contains('f-unit')){if(e.target.value==='__other'){it.uFree=1;renderItems();const el=document.getElementById('u'+it.id);el&&el.focus();return}
    const v=e.target.value.trim();delete it.uFree;if(!v){renderItems();return}it.unit=v;if(it.auto||it.price===''){if(it.auto){it.price='';it.each='';delete it.auto}autoPrice(it)}renderItems();return}
  else if(c.contains('f-name')){
    const v=e.target.value.trim();if(v===it.name)return;const p=products.find(x=>x.name===v)||products.find(x=>norm(x.name)===norm(v));
    it.name=v;
    if(p){sugOpen=null;await setProduct(it,p)}
    else{it.pid=null;it.raw=v;sugOpen=it.id}
    renderItems();return}
  renderPaper()});
/* money boxes show 8,200 (typed with or without the comma) */
const numIn=v=>{const t=String(v??'').replace(/[,\s]/g,'');return t===''?'':(isNaN(+t)?'':+t)};
const fmtIn=n=>n===''||n==null||isNaN(+n)?'':Number(n).toLocaleString('en-US',{maximumFractionDigits:2});
/* A price typed by hand is no longer a guess: its notes go away. */
function handPrice(el,it){if(!it.auto&&!it.pq)return;delete it.auto;delete it.pq;el.closest('.it').querySelectorAll('.note.auto,.note.pq,.note.odd:has(.f-shop)').forEach(n=>n.remove())}
function syncRow(el,it){if(it.sum){delete it.sum;const n=el.closest('.it').querySelector('.note.sum');n&&n.remove()}const c=el.classList,r=el.closest('.it'),v=c.contains('f-qty')?el.value:String(numIn(el.value));
  if(c.contains('f-qty')){it.qty=+v||0;if(+it.each>0){it.price=r2(it.each*it.qty);r.querySelector('.f-price').value=fmtIn(it.price)}}
  else if(c.contains('f-each')){it.each=v===''?'':+v;if(+it.each>0&&it.qty){it.price=r2(it.each*(+it.qty||1));r.querySelector('.f-price').value=fmtIn(it.price)}else if(v===''){it.price='';r.querySelector('.f-price').value=''}}
  else if(c.contains('f-price')){it.price=v===''?'':+v;it.each=(+it.price>0&&+it.qty>0)?r2(it.price/it.qty):'';r.querySelector('.f-each').value=fmtIn(it.each)}}
$('#items').addEventListener('input',e=>{const it=rowOf(e.target);if(!it)return;const c=e.target.classList;
  if(c.contains('f-qty')||c.contains('f-each')||c.contains('f-price')){if(!c.contains('f-qty'))handPrice(e.target,it);syncRow(e.target,it);renderPaper();return}
  if(c.contains('f-name')){const r=e.target.closest('.it');let s=r.querySelector('.sug');if(!s){s=document.createElement('div');s.className='sug';r.appendChild(s)}s.innerHTML=sugHtml(it,e.target.value);return}
  if(c.contains('f-qty'))it.qty=+e.target.value||0;else if(c.contains('f-price'))it.price=numIn(e.target.value);else return;renderPaper()});
// a tap on a line's label or empty space selects the whole line (green frame); only a tap right on a box starts typing in it
$('#items').addEventListener('click',e=>{const l=e.target.closest('label');const card=e.target.closest('.it');if(l&&card){e.preventDefault();card.focus({preventScroll:true})}},true);
$('#items').addEventListener('click',async e=>{
  const it=rowOf(e.target);if(!it)return;
  const pk=e.target.closest('.pick');
  if(pk){const p=products.find(x=>x.id===pk.dataset.pid);if(p){sugOpen=null;const nb=document.getElementById('n'+it.id);if(nb)nb.value=p.name; // so leaving the box later doesn't put the typed text back
    const w=setProduct(it,p);renderItems();await w}return}
  if(e.target.classList.contains('f-shop')){const g=lastP[ukey(it.pid,it.unit)];if(g){it.each=r2(+g.u);it.price=r2(it.each*(+it.qty||1));it.auto={from:'g',at:+g.at||0};renderItems()}return}
  if(e.target.classList.contains('f-pqok')){delete it.pq;renderItems();return}
  if(e.target.classList.contains('f-sug')){sugOpen=sugOpen===it.id?null:it.id;renderItems();return}
  if(e.target.classList.contains('del')){items=items.filter(x=>x!==it);renderItems()}
  else if(e.target.classList.contains('f-new')){
    const name=it.name||it.raw;if(!name)return;
    const p={id:uid(),name,unit:it.unit||'ลัง',aliases:it.raw&&it.raw!==name?[it.raw]:[]};
    await saveProduct(p);it.pid=p.id;it.sure=1;renderItems();toast('เพิ่มสินค้าใหม่แล้ว: '+name)}});

function money(n){return Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}
function thDate(d){const p=n=>String(n).padStart(2,'0');return `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()+543} (${p(d.getHours())}:${p(d.getMinutes())})`}
const ORIGIN_KEYS=['readN','weak','skipped','from','got','urgent','imgId','imgKey','orig','origKind','src','parts','group','tk','tks','pgs','sumT','sumN'];
function originOf(d){const o={};if(!d)return o;for(const k of ORIGIN_KEYS)if(d[k]!==undefined&&d[k]!==null&&d[k]!=='')o[k]=d[k];if(d.by)o.sender=d.by;if(!o.got&&(d.first||d.at))o.got=d.first||d.at;return o}
function current(){return {...(editingBill||(fromInboxDraft&&fromInboxDraft.id===fromInbox?originOf(fromInboxDraft):{})),id:editingBill?.id||fromInbox||uid(),doc:$('#docno').value.trim(),customer:$('#cust').value.trim(),date:editingBill?.date||Date.now(),unpaid:!$('#paid').checked,paidAt:$('#paid').checked?(editingBill&&editingBill.paidAt||Date.now()):null,items:items.map(i=>{const {name,qty,unit,price,pid,each}=i,au=saidOn(i,editingBill);return {name,qty,unit,price,pid,each:+each>0?+each:'',...(au?{au}:{})}}),total:items.reduce((a,i)=>a+(+i.price||0),0),created:editingBill?.created||Date.now()}}
function uLabel(i){const q=+i.qty||0;const e=+i.each>0?+i.each:(q>0&&i.price!==''&&+i.price>0?Math.round(+i.price/q*100)/100:0);return e?`(${money(e)}/${i.unit||''})`:(i.unit?`(${i.unit})`:'')}
function receipt(b){
  const s=settings;const hasP=b.items.some(i=>i.price!=='');const tot=b.items.reduce((a,i)=>a+(+i.price||0),0);const units=b.items.reduce((a,i)=>a+(+i.qty||0),0);
  const lines=(s.lines||'').split('\n').filter(x=>x.trim()).map(l=>`<div class="c">${esc(l)}</div>`).join('');
  return `<div class="c t">${esc(s.title)}</div><div class="c">${esc(s.shop)}</div>${lines}<div class="c">พนักงานขาย&nbsp; : ${esc(s.staff)}</div><hr>
<div class="kv"><span>Doc No.</span><span>${esc(b.doc)}</span></div><div class="kv"><span>วันที่ (เวลา)</span><span>${esc(thDate(new Date(b.date)))}</span></div><hr>
<div>ชื่อลูกค้า : ${esc(b.customer)}</div><hr><div>รายการสินค้า&nbsp; (Product Description)</div>
${b.items.map(i=>`<div class="l li"><span class="q">${esc(i.qty)}</span><span class="nm">${esc(i.name)} <span class="ul">${esc(uLabel(i))}</span></span><span class="pr">${i.price===''?'.........':esc(money(i.price))}</span></div>`).join('')}
<hr class="tt"><div class="tu">[Total Unit ${esc(units)}]</div><div class="l big gt"><span>รวมทั้งสิ้น (Grand total)</span><span class="gtn">${hasP?esc(money(tot)):'..............'}</span></div><hr class="tb">
${s.foot?`<div class="ft">${esc(s.foot)}</div>`:''}`}
/* Bring the bill lines into view (they sit below the mic box): after reading an order and when a bill/draft is opened. */
function showItems(){requestAnimationFrame(()=>{const h=$('#itemsHead');if(!h||!$('#v-bill').classList.contains('on'))return;const r=h.getBoundingClientRect();if(r.top<70||r.top>innerHeight*.45)h.scrollIntoView({behavior:'smooth',block:'start'})})}
/* The next order waiting in ออเดอร์ › ต้องทำ (same order as that list), so a printed bill can go straight to the next one. */
function nextTodo(){const {drafts,today}=ordRows();const pk=new Set(parkedList().map(x=>x.edit).filter(Boolean)); // left on purpose (waiting for a price): not next
  const rows=[...drafts.filter(x=>x.k==='d'&&!x.b.held),...today.filter(x=>x.st==='prn')].filter(x=>x.b.id!==fromInbox&&!pk.has(x.b.id)&&!(editingBill&&x.b.id===editingBill.id));
  rows.sort((a,b)=>a.at-b.at);return rows[0]||null}
function openNext(){const x=nextTodo();if(!x){toast('ไม่มีออเดอร์รอแล้ว 🎉');renderDock();return}
  if(x.k==='d'){openDraft(x.b);toast(`เปิดออเดอร์ถัดไป: ${x.b.customer||'(ไม่มีชื่อ)'}`,3000)}else openBill(x.b);showItems()}
function renderNext(){let x=null;try{x=justPrinted?nextTodo():null}catch{}const t=x?`ถัดไป: ${(x.b.customer||'ออเดอร์').slice(0,12)} ›`:'';
  for(const id of ['#dockNext','#nextOrd']){const b=$(id);if(b){b.hidden=!x;b.textContent=t}}}
function renderDock(){renderNext();const d=$('#dock');if(!d)return;const on=items.length&&$('#v-bill').classList.contains('on');d.hidden=!on;document.body.classList.toggle('docked',!!on);if(!on)return;
  const tot=items.reduce((a,i)=>a+(+i.price||0),0);const bad=items.filter(i=>!i.pid).length;
  $('#dockNew').hidden=!justPrinted||!$('#dockNext').hidden;$('#dockInfo').innerHTML=(justPrinted?'<b class="ok">✓ พิมพ์แล้ว</b><br>':'')+`${items.length} รายการ${bad?` · <b class="red">ต้องเลือก ${bad}</b>`:''}<br><b>${items.some(i=>i.price!=='')?money(tot)+' บาท':'ยังไม่ใส่ราคา'}</b>`}
/* Quick picks from the last 30 days: regular customers, their last order, and the products sold most often. */
let REC=[];
/* Every bill since `from`. This device keeps its own copy and asks the server only for what changed (see store.syncBills). */
const billsSince=from=>store.syncBills?store.syncBills(from):store.loadRange(from,Date.now()+864e5);
function recentBills(){const m=new Map();for(const b of [...REC,...bills])m.set(b.id,b);return [...m.values()].filter(b=>!b.void).sort((a,b)=>(b.created||b.date)-(a.created||a.date))}
async function loadRecent(){try{REC=live(await billsSince(Date.now()-30*864e5))}catch(e){console.warn(e)}quick()}
const quickSoon=later(()=>quick(),120);
function quick(){const list=recentBills();const c=$('#cust').value.trim();
  const cc=new Map();for(const b of list){const n=mainCust(b.customer);if(n)cc.set(n,(cc.get(n)||0)+1)}
  const top=[...cc.entries()].sort((a,b)=>b[1]-a[1]).slice(0,10).map(x=>x[0]);
  if(top.length<10){const now=Date.now();const more=Object.values(prices).filter(p=>p.customer&&+p.bills>0&&now-(+p.lastAt||0)<60*864e5&&mainCust(p.customer)===p.customer&&!top.includes(p.customer)).sort((a,b)=>(+b.bills||0)-(+a.bills||0));for(const p of more){if(top.length>=10)break;top.push(p.customer)}}
  $('#custChips').innerHTML=!c&&top.length?'<span class="lbl">ลูกค้าประจำ แตะเลือก:</span>'+top.map(n=>`<button type="button" data-c="${esc(n)}">${esc(n)}</button>`).join(''):'';
  const last=c?list.find(b=>norm(mainCust(b.customer))===norm(mainCust(c))&&b.id!==(editingBill&&editingBill.id)):null;
  $('#repeatBox').hidden=!last||items.length>0;if(last)$('#repeatBtn').textContent=`↻ สั่งเหมือนครั้งก่อน (บิล #${last.doc} ${thDay(new Date(last.date))} · ${(last.items||[]).length} รายการ)`;
  const pc=new Map();for(const b of list)for(const i of b.items||[])if(i.pid)pc.set(i.pid,(pc.get(i.pid)||0)+1);
  let tp=[...pc.entries()].sort((a,b)=>b[1]-a[1]).map(x=>products.find(p=>p.id===x[0])).filter(Boolean).slice(0,12);
  const ct=c?[...custTop(c).values()].sort((a,b)=>(+b.n||0)-(+a.n||0)).map(t=>products.find(p=>p.id===t.p)).filter(Boolean).slice(0,12):[];if(ct.length)tp=ct;
  if(!tp.length)tp=byRank(products).filter(p=>+p.rank>0).slice(0,12);
  $('#topLbl')&&($('#topLbl').textContent=ct.length?`ที่ ${c} สั่งประจำ แตะเพิ่ม:`:'ขายดี แตะเพิ่ม:');$('#topBox').hidden=!tp.length;$('#topChips').innerHTML=tp.map(p=>`<button type="button" data-p="${esc(p.id)}">${esc(p.name)}</button>`).join('')}
$('#custChips').addEventListener('click',e=>{const b=e.target.closest('[data-c]');if(!b)return;$('#cust').value=b.dataset.c;$('#cust').dispatchEvent(new Event('change'));quick();renderPaper()});
$('#cust').addEventListener('input',quickSoon);
$('#cust').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.ctrlKey&&!e.metaKey&&!e.isComposing){e.preventDefault();setTimeout(()=>{$('#cust').dispatchEvent(new Event('change'));$('#txt').focus()},0)}});
$('#repeatBtn').onclick=()=>{const c=$('#cust').value.trim();const last=recentBills().find(b=>norm(mainCust(b.customer))===norm(mainCust(c)));if(!last)return;freshIfPrinted();$('#cust').value=c;
  items=(last.items||[]).map(i=>({id:uid(),raw:i.name,pid:i.pid||null,name:i.name,qty:i.qty,unit:i.unit||'ลัง',price:i.price===undefined?'':i.price,each:+i.each>0?+i.each:'',sure:i.pid?1:0,...(+i.price>0?{auto:{from:'c',at:+i.au||+last.date||1}}:{})}));renderItems();quick();toast(`ใส่รายการจากบิล #${last.doc} แล้ว แก้จำนวน/ราคาได้เลย`,4000)};
$('#topChips').addEventListener('click',e=>{const b=e.target.closest('[data-p]');if(!b)return;const p=products.find(x=>x.id===b.dataset.p);if(!p)return;const fresh=freshIfPrinted();
  const it=items.find(i=>i.pid===p.id);if(it){it.qty=(+it.qty||0)+1;if(+it.each>0)it.price=r2(it.each*it.qty)}else{const t=custTop().get(p.id);const it={id:uid(),raw:p.name,pid:p.id,name:p.name,qty:t&&+t.q>0?+t.q:1,unit:usualUnit(p)||'ลัง',each:'',price:'',sure:1};autoPrice(it);items.push(it)}
  renderItems();quick();const n=items.find(i=>i.pid===p.id);toast((fresh?'เริ่มบิลใหม่ · ':'')+`${p.name} = ${n.qty} ${n.unit}`,1800)});
/* The bill being typed is kept on this device, so a refresh, an update or a closed tab never loses it. */
let draftReady=false;
function saveDraft(){if(!draftReady)return;try{if(items.length&&!justPrinted)localStorage.setItem('draftBill',JSON.stringify({items,cust:$('#cust').value,doc:$('#docno').value,paid:$('#paid').checked,edit:editingBill?editingBill.id:null,bill:editingBill||null,fromInbox,draft:fromInboxDraft&&fromInboxDraft.id===fromInbox?fromInboxDraft:null,opened:openedAs,src:srcCur&&/^data:/.test(srcCur.img||'')?{n:srcCur.n,skipped:srcCur.skipped,weak:srcCur.weak}:null,at:Date.now()}));else localStorage.removeItem('draftBill')}catch{}}
function restoreDraft(){const pic=localStorage.getItem('draftImg');draftReady=true;try{const d=JSON.parse(localStorage.getItem('draftBill')||'null');if(!d||items.length||!d.items?.length||Date.now()-d.at>3*864e5)return;
  items=d.items;$('#cust').value=d.cust||'';$('#paid').checked=!!d.paid;openedAs=d.opened||'';if(d.edit){const b=bills.find(x=>x.id===d.edit)||d.bill;if(b){editingBill=b;paidEdit=!!d.bill&&!!d.paid===!!d.bill.unpaid;if(!paidEdit)$('#paid').checked=!b.unpaid;$('#docno').value=d.doc||b.doc;setSource((b.imgId||b.orig||b.src)?inboxSource(b):null)}}
  if(d.fromInbox){fromInbox=d.fromInbox;fromInboxDraft=d.draft||null;if(d.draft)setSource(inboxSource(d.draft));checkDraft()}if(d.src&&pic)setSource({...d.src,img:pic});renderItems();toast('เปิดบิลที่ลงค้างไว้ให้แล้ว ('+items.length+' รายการ)',4000)}catch{}}
function renderPaper(){renderDock();renderSrcCount();saveDraft();$('#paper').innerHTML=receipt(current());$('#sideTot').textContent=items.some(i=>i.price!=='')?'รวม '+$('#paper .gtn').textContent+' บาท':'';$('#lastBox').style.display=items.some(i=>i.price===''&&lastFor(i))?'flex':'none'}
/* ---------- last price per customer ---------- */
const ckey=c=>'c'+hkey(c);const ikey=i=>i.pid?('p'+String(i.pid).replace(/[^A-Za-z0-9_-]/g,'')):('n'+hkey(i.name));
function lastFor(it){const c=$('#cust').value.trim();if(!c||!it.name)return null;const d=prices[ckey(c)];if(!d||!d.items)return null;const a=d.items[ikey(it)];return d.items[ikey(it)+'~'+(it.unit||'')]||(a&&a.unit===it.unit?a:null)} // never a price of another unit
async function savePrices(b){
  if(!b.customer)return;const k=ckey(b.customer);const old=prices[k]||{items:{}};const its={...(old.items||{})};let ch=false;
  // only a price said on this bill counts as the price in use now; one filled in by itself keeps the day it was said (i.au) and never becomes the shop's price
  const now=Math.max(+b.date||0,Date.now());
  const lp={};for(const i of b.items){if(i.price===''||!(+i.qty)||!(+i.price>0))continue;const v={u:+i.price/(+i.qty),unit:i.unit,name:i.name},sk=i.pid?ukey(i.pid,i.unit):'';
    for(const k of [ikey(i),ikey(i)+'~'+(i.unit||'')]){const e=priceEntry(its[k],v,{au:i.au,now,used:b.date,shop:lastP[sk]});if(e){its[k]=e;ch=true}}
    if(sk&&!i.au&&(!lastP[sk]||(+lastP[sk].at||0)<=now)){lp[sk]={u:r2(v.u),at:now};lastP[sk]=lp[sk]}}
  if(Object.keys(lp).length&&store.saveLastPrices)store.saveLastPrices(lp).catch(()=>{});
  const doc={...old,customer:b.customer,items:its,at:Date.now(),lastAt:Math.max(+old.lastAt||0,+b.date||0)};prices[k]=doc;refreshCust();
  if(!ch&&old.customer)return;
  store.savePrice(k,doc).catch(()=>{})}
const refreshCust=later(()=>{let d=$('#clist');if(!d){d=document.createElement('datalist');d.id='clist';document.body.appendChild(d)}
  const names=new Set([...Object.values(prices).map(p=>p.customer),...bills.map(b=>b.customer)].filter(Boolean).map(mainCust));d.innerHTML=[...names].sort(thSort).map(n=>`<option value="${esc(n)}">`).join('')},150);
$('#useLast').onclick=()=>{let n=0;for(const i of items){const l=lastFor(i);if(i.price===''&&l){i.each=r2(l.u);i.price=r2(l.u*(+i.qty||1));i.auto={from:'c',at:+l.at||1};n++}}renderItems();toast(`ใส่ราคาครั้งก่อน ${n} รายการ ตรวจอีกทีก่อนพิมพ์นะ`)};
$('#cust').addEventListener('change',()=>{resolveCust();for(const i of items){if(i.auto){i.price='';i.each='';delete i.auto}}autoPrices(items);renderItems()});
function receiptText(b){const s=settings;const tot=b.items.reduce((a,i)=>a+(+i.price||0),0);
  return [s.title,s.shop,...(s.lines||'').split('\n').filter(Boolean),'Doc No. '+b.doc,'วันที่ '+thDate(new Date(b.date)),'ลูกค้า: '+b.customer,'---',...b.items.map(i=>`${i.qty} ${i.name} ${uLabel(i)}${i.price!==''?'  '+money(i.price):''}`),'---',b.items.some(i=>i.price!=='')?'รวม '+money(tot):''].filter(x=>x!=='').join('\n')}

function aiItems(r){
  return (r.items||[]).filter(x=>x&&typeof x==='object').map(x=>{
    const ok=x.id&&products.some(p=>p.id===String(x.id));
    const it=toItem({raw:String(x.said||'').trim()||'?',qty:+x.qty||1,unit:x.unit?unitOf(String(x.unit)):'',price:x.price==null||x.price===''||!(+x.price)?'':+x.price,each:+x.each>0?+x.each:'',sum:x.sum},ok?String(x.id):null);
    if(ok)it.sure=.9;return it})}
function knownCustomers(){const recent=[...Object.values(prices)].sort((a,b)=>(+b.lastAt||+b.at||0)-(+a.lastAt||+a.at||0)).map(p=>p.customer);return [...new Set([...bills.map(b=>b.customer),...recent].filter(Boolean).map(mainCust))]}
const byRank=list=>[...list].sort((a,b)=>(+b.rank||0)-(+a.rank||0));
/* For typed/heard text, send the AI only the products that look like the words (smaller request = faster answer). */
function shortlist(text,max=150){
  if(products.length<=max)return products;
  const T=new Set(grams(norm(text)));
  const sc=products.map(p=>{let best=0;for(const c of [p.name,...(p.aliases||[])]){const g=grams(norm(c));let n=0;g.forEach(x=>{if(T.has(x))n++});best=Math.max(best,n/g.length+n*0.01)}return [best,p]});
  sc.sort((a,b)=>b[0]-a[0]);return sc.slice(0,max).map(x=>x[1])}
/* The LINE bot's server reads orders with the shop's full rules (prices, sizes, nicknames); the app uses it first. */
const botReady=()=>!!(lineCfg&&lineCfg.botUrl&&store.idToken);
async function readViaBot(text,audio){
  const tok=await store.idToken();if(!tok)throw new Error('no login');
  const res=await fetch(lineCfg.botUrl+'/api/read',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify(audio?{audio,text}:{text}),signal:AbortSignal.timeout(30000)});
  const j=await res.json().catch(()=>({}));if(!res.ok)throw new Error(j.error||('bot '+res.status));
  return {customer:j.customer,heard:j.heard,items:(j.items||[]).map(i=>({id:i.pid||'',said:i.pid?i.raw||i.name:i.name,qty:i.qty,unit:i.unit,price:i.price,each:i.each,sum:i.sum}))}}
let quickRead=false;
async function parseNow(audio,fromMic){quickRead=false;
  const text=$('#txt').value.trim();if(!text&&!audio){toast('ยังไม่มีข้อความ');return}
  const btn=$('#go');btn.disabled=true;btn.textContent='AI กำลังอ่าน…';$('#mic').disabled=true;
  const fresh=freshIfPrinted(),scr=screenId,startCust=$('#cust').value.trim();let got=null,cust='',heard='';
  if(audio)lastVoice={wav:audio,heard:text,at:Date.now()};
  const asCust=()=>{ctxCust=cust||startCust};
  reading++;
  try{
    // every line starts with a product's exact name (picked from the suggestions): read it here at once, no AI wait
    if(!audio){asCust();const lp=localParse(text);const names=lp.length?new Set(products.flatMap(p=>[p.name,...(p.aliases||[])]).map(norm)):null;
      if(lp.length&&lp.every(x=>{const n=norm(x.raw);return n&&names.has(n)})){cust=lp.customer||'';asCust();got=lp.map(x=>toItem(x));quickRead=true}}
    if(!got&&botReady()&&navigator.onLine){try{const r=await readViaBot(text,audio);cust=String(r.customer||'').trim();asCust();got=aiItems(r);if(audio&&r.heard){heard=String(r.heard);lastVoice&&(lastVoice.heard=heard)}}
      catch(e){console.error(e);got=null}}
    if(!got&&aiReady()&&navigator.onLine){try{const r=await readOrder({text,audio,products:byRank(products.length<=1500?products:shortlist(text,400)),customers:knownCustomers(),units:UNITS});
        cust=String(r.customer||'').trim();asCust();got=aiItems(r);if(audio&&r.heard)heard=String(r.heard)}
      catch(e){console.error(e);toast('AI อ่านไม่สำเร็จ ('+String(e&&e.message||e).slice(0,80)+') ใช้วิธีอ่านแบบเดิมแทน',6000);got=null}}
    if(!got){cust='';asCust();const lp=text?localParse(text):[];cust=lp.customer||'';asCust();got=lp.map(x=>toItem(x))}
  }finally{reading--;ctxCust='';btn.disabled=false;btn.textContent='ลงบิล';$('#mic').disabled=false}
  if(!got.length){if(heard&&screenId===scr)$('#txt').value=heard;toast('อ่านไม่ออก ลองพูดใหม่: ชื่อลูกค้า ชื่อสินค้า จำนวน หน่วย');return}
  // clear only what was read: words typed for the next order while waiting stay
  const now=$('#txt').value;if(now.trim()===text||audio)$('#txt').value='';else if(now.trimStart().startsWith(text))$('#txt').value=now.trimStart().slice(text.length).trimStart();
  txtSug();
  addLines(got,cust,{scr,startCust,fresh,voice:!!(audio||fromMic),quick:quickRead,said:'ลงแล้ว'})}
/* Lines read from text, voice or a photo go onto the bill they were read for. Returns true when they are on the bill on screen. */
function addLines(got,cust,o){
  const bad=got.filter(i=>!i.pid).length,badMsg=bad?` (ไม่รู้จัก ${bad} รายการ ช่วยเลือกให้หน่อย)`:'';
  // another bill was opened while the AI was reading: put the lines on the bill they belong to, which is waiting in ออเดอร์
  const as=savedAs.get(o.scr);
  if(screenId!==o.scr&&!(as&&as===fromInbox)){const a=parkedList();let x=a.find(y=>y.sid===o.scr);const b=as?inbox.find(y=>y.id===as):null;autoPrices(got,(b&&b.customer)||(x&&x.cust)||cust||o.startCust||null);
    if(b||(!x&&canSaveOrder())){const c=(b&&b.customer)||cust||o.startCust||'';savedAs.set(o.scr,saveOrder(b?b.id:null,[...(b?b.items:[]),...got],c,b&&b.paid));
      toast(`อ่านเสร็จแล้ว ${got.length} รายการ เก็บไว้ในหน้าออเดอร์ ชื่อ ${c||'ไม่มีชื่อ'}`+badMsg,7000);return false}
    if(x){x.items=[...x.items,...got];if(!x.cust)x.cust=cust}else{x={id:uid(),sid:o.scr,items:got,cust:cust||o.startCust,at:Date.now()};a.push(x)}
    parkedSave(a);toast(`อ่านเสร็จแล้ว ${got.length} รายการ เก็บไว้ในหน้าออเดอร์ ชื่อ ${x.cust||'ไม่มีชื่อ'}`+badMsg,7000);return false}
  // a different customer's order while an unprinted bill is open: save that bill to ออเดอร์ instead of mixing the two
  // Only a TYPED/pasted order (or a photo) naming another KNOWN customer on a bill typed here starts a new bill. Speech, and lines added to a
  // bill opened from LINE / history, always join the bill on screen: the AI sometimes takes a number said ("6064") for a customer.
  let parkedFor='',ignored='';const curC=$('#cust').value.trim();
  if(!o.fresh&&cust&&items.length&&curC&&!sameCust(cust,curC)){
    if(!o.voice&&!fromInbox&&!editingBill&&knownCustTest()(cust)){parkedFor=curC;keepBill()}else ignored=cust}
  const priced=autoPrices(got,(ignored?curC:cust||curC)||null);
  if(cust&&!$('#cust').value.trim()){$('#cust').value=cust;$('#cust').dispatchEvent(new Event('change'))}
  items.push(...got);renderItems();showItems();if(matchMedia('(pointer:fine)').matches)kbFocus(got[0].id);
  toast((o.fresh?'เริ่มบิลใหม่ให้แล้ว · ':'')+(parkedFor?`เก็บบิลของ ${parkedFor} ไว้ในหน้าออเดอร์แล้ว · `:'')+(ignored?`(ได้ยินชื่อ "${ignored}" แต่ใส่ต่อในบิลนี้ ถ้าเป็นบิลใหม่ให้กด บิลใหม่ ก่อน) · `:'')+(o.quick?'⚡ ':'')+`${o.said} ${got.length} รายการ`+(cust&&!ignored?` ลูกค้า ${cust}`:'')+badMsg+(priced?` ใส่ราคาเดิมให้ ${priced} รายการ`:'')+' ตรวจก่อนพิมพ์นะ',4500);
  return true}
$('#go').onclick=()=>parseNow(null);
/* The original order (photo or text) stays on top of the bill while checking it, so nobody has to remember it. */
/* The original order (photo or text) stays pinned on top while scrolling the bill lines, so nobody has to scroll back up to read it.
   The whole photo fits in the box (not cut off); 🔍 opens it full screen with pinch/wheel zoom, ↻ turns a sideways photo, S/M/L sets the box height. */
let srcRot=0,srcCur=null;
const SRC_SIZES=['s','m','l'];
function srcSize(v){if(v)localStorage.setItem('srcSize',v);const z=localStorage.getItem('srcSize')||(innerWidth<=760?'s':'m');$('#srcBox').dataset.size=z;$('#srcSz').textContent={s:'เล็ก',m:'กลาง',l:'ใหญ่'}[z];return z}
/* A photo taken in the app lives only on this screen (LINE photos are kept by the bot): keep it with the unfinished bill, so closing the app doesn't lose it. */
function keepDraftImg(o){if(!draftReady)return;try{if(o&&/^data:/.test(o.img||''))localStorage.setItem('draftImg',o.img);else localStorage.removeItem('draftImg')}catch{try{localStorage.removeItem('draftImg')}catch{}}}
function setSource(o){const box=$('#srcBox');srcCur=o;keepDraftImg(o);$('#srcRead').hidden=!(o&&o.img)||!!editingBill;if(!o||(!o.img&&!o.text&&!o.pend)){box.hidden=true;$('#srcBody').innerHTML='';document.body.classList.remove('hasSrc');placeSrc();return}
  srcRot=0;$('#srcHead').textContent=o.img||o.pend?'📷 รูปตั๋ว':o.kind==='image'?'📷 ที่บอทอ่านได้จากรูป':o.kind==='audio'?'🎤 เสียงที่ได้ยิน':'📄 ข้อความต้นฉบับ';
  if(o.pages&&!o.pages.some(p=>p.img===o.img))o.img=o.pages[0].img;
  $('#srcBody').innerHTML=(o.pages?`<div class="srcpg" role="group" aria-label="รูปของตั๋วนี้">${o.pages.map((p,i)=>`<button type="button" data-pg="${i}" aria-pressed="${p.img===o.img}">${p.sum?'ยอดรวม':'รูป '+(i+1)}</button>`).join('')}<button type="button" class="pgcut" hidden>✂️ แยกรูปนี้เป็นบิลใหม่</button></div>`:'')+(o.img?`<div class="srcimg"><img src="${esc(o.img)}" alt="รูปใบสั่ง" title="แตะเพื่อดูเต็มจอ"></div>${o.text?`<div class="srctx">${esc(o.text)}</div>`:''}`:`<div class="srctx only">${esc(o.text)}</div>`);
  if(o.pages)pageBtns();
  if(o.pend)$('#srcBody').innerHTML='<div class="srctx only">กำลังโหลดรูปตั๋ว…</div>';
  const im=$('#srcBody img');if(im)im.onerror=()=>{const d=im.closest('.srcimg');if(d)d.innerHTML='<div class="srctx only">โหลดรูปไม่ได้ (เน็ตหลุดหรือรูปหมดอายุ) ลองเปิดบิลนี้ใหม่</div>'};
  if(o.skipped)$('#srcBody').insertAdjacentHTML('beforeend',`<div class="srcskip">⚠️ ไม่ได้ลง ${o.skipped.length} บรรทัด (บอทคิดว่าเป็นของหน้าร้าน เพราะไม่มีเครื่องหมาย ก): ${esc(o.skipped.join(', '))} · ถ้าต้องลง พิมพ์หรือพูดเพิ่มได้เลย</div>`);
  if(o.weak)$('#srcBody').insertAdjacentHTML('beforeend','<div class="srcskip">⚠️ รูปนี้อ่านด้วย AI ตัวสำรอง (ตัวหลักไม่ว่างหรือโควตาฟรีหมด) มักอ่านลายมือผิด ตรวจเทียบกับรูปทุกบรรทัด</div>');
  $('#srcTools').hidden=!o.img;srcSize();box.open=true;box.hidden=false;document.body.classList.add('hasSrc');pinTop();placeSrc()}
$('#srcBox').addEventListener('toggle',()=>{$('#srcTog').textContent=$('#srcBox').open?'ซ่อน ▴':'ดู ▾'});
$('#srcX').onclick=e=>{e.preventDefault();setSource(null)};
$('#srcTools').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;e.preventDefault();e.stopPropagation();
  if(b.id==='srcRead')reread();
  else if(b.id==='srcFull')openViewer(srcCur&&srcCur.img,srcRot);
  else if(b.id==='srcRotB'){srcRot=(srcRot+90)%360;const im=$('#srcBody img');if(im)im.style.transform=srcRot?`rotate(${srcRot}deg)`:'';$('#srcBody .srcimg')?.classList.toggle('side',srcRot%180!==0)}
  else if(b.id==='srcSz'){const z=srcSize();srcSize(SRC_SIZES[(SRC_SIZES.indexOf(z)+1)%3])}});
/* A ticket on several photos: one button per photo; a photo that belongs to someone else can be taken out as its own order. */
const curPage=()=>srcCur&&srcCur.pages?srcCur.pages.find(p=>p.img===srcCur.img):null;
function pageBtns(){const p=curPage(),i=srcCur.pages.indexOf(p);$('#srcRead').hidden=!!editingBill||!p||p.sum;
  const c=$('#srcBody .pgcut');if(c)c.hidden=!!editingBill||!fromInbox||i<1||p.sum||!canSaveOrder()}
function cutPage(){const p=curPage(),d=fromInboxDraft;if(!p||!d||p.sum||reading||!canSaveOrder())return;
  if(!inbox.some(x=>x.id===fromInbox)||newerDraft()){toast('ออเดอร์นี้เพิ่งเปลี่ยน เปิดใหม่แล้วลองอีกครั้ง',4000);return}
  const mine=items.filter(i=>i.pg===p.pg),rest=items.filter(i=>i.pg!==p.pg),page=d.pgs.find(x=>x.i===p.pg),pgs=d.pgs.filter(x=>x.i!==p.pg),now=Date.now(),by=store.user()?.name||'',id=uid();
  if(!rest.length){toast('บิลนี้เหลือแต่รายการของรูปนี้ แยกไม่ได้',4000);return}
  // the new order first: if saving stops halfway, lines are double, never lost
  const cut={customer:page.nm&&!sameCust(page.nm,$('#cust').value)?page.nm:'',items:mine.map(draftItem),status:'draft',from:'line',by:d.by||by,first:now,at:now,editedAt:now,editedBy:by,tk:id,imgId:page.i,imgKey:page.k,origKind:'image',orig:'',src:'📷 รูปตั๋ว',readN:+page.n||0,pgs:[page],...(d.group?{group:d.group}:{})};
  const left={items:rest.map(draftItem),customer:$('#cust').value.trim(),paid:$('#paid').checked,pgs,readN:Math.max(0,(+d.readN||0)-(+page.n||0)),sumT:0,held:now,editedAt:now,editedBy:by};
  const old=fromInbox;
  store.saveInbox(id,cut,true).then(()=>store.saveInbox(old,left,false)).then(()=>toast(`แยกแล้ว ${mine.length} รายการ เป็นออเดอร์ใหม่ในหน้าออเดอร์ ใส่ชื่อลูกค้าด้วยนะ`,6000)).catch(fail('แยกบิลไม่สำเร็จ'));
  inbox=[...inbox.map(x=>x.id===old?{...x,...left}:x).filter(x=>x.id!==id),{...cut,id}];const nb=inbox.find(x=>x.id===old);
  items=rest;fromInboxDraft=nb;setSource(inboxSource(nb));markOpened();renderItems();renderInbox()}
$('#srcBody').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
  if(b.dataset.pg){srcCur.img=srcCur.pages[+b.dataset.pg].img;const open=$('#srcBox').open;setSource(srcCur);$('#srcBox').open=open;renderSrcCount()}
  else if(b.classList.contains('pgcut')){if(!b.dataset.sure){b.dataset.sure=1;const n=items.filter(i=>i.pg===curPage()?.pg).length;b.textContent=`กดอีกครั้ง แยก ${n} รายการออก`;return}cutPage()}});
$('#srcBody').addEventListener('click',e=>{if(e.target.tagName==='IMG')openViewer(e.target.src,srcRot)});
/* the pinned box sits just under the header (which is pinned too on a computer) */
function pinTop(){const h=document.querySelector('header');const st=h&&getComputedStyle(h).position==='sticky'?h.offsetHeight:0;document.documentElement.style.setProperty('--pinTop',st+'px')}
/* On a computer the ticket gets its own column on the left (full height, always in view), lines in the middle, bill preview on the right.
   On a phone it stays pinned above the lines. */
function placeSrc(){const box=$('#srcBox'),grid=document.querySelector('#v-bill .grid');if(!box||!grid)return;
  const col=matchMedia('(min-width:1000px)').matches&&!box.hidden&&!document.body.classList.contains('easy');
  let c=grid.querySelector(':scope > .srccol');
  if(col){if(!c){c=document.createElement('div');c.className='srccol';grid.prepend(c)}if(box.parentNode!==c)c.appendChild(box);box.open=true}
  else{const items=$('#items');if(box.parentNode!==items.parentNode)items.parentNode.insertBefore(box,items);c&&c.remove()}
  document.body.classList.toggle('srcCol',col)}
addEventListener('resize',pinTop);matchMedia('(min-width:1000px)').addEventListener('change',()=>{pinTop();placeSrc()});setTimeout(pinTop,300);
/* Full-screen photo: pinch or mouse wheel to zoom, drag to move, double-tap to zoom in/out, ↻ to turn. */
function openViewer(src,rot=0){if(!src)return;let v=$('#viewer');
  if(!v){v=document.createElement('div');v.id='viewer';v.setAttribute('role','dialog');v.setAttribute('aria-label','ดูรูปเต็มจอ');
    v.innerHTML='<div class="vbar"><span class="small">ถ่างนิ้ว/ลูกกลิ้งเมาส์ = ซูม · ลาก = เลื่อน · แตะ 2 ครั้ง = ซูมเร็ว</span><span><button type="button" data-v="rot">↻ หมุน</button><button type="button" data-v="fit">พอดีจอ</button><button type="button" data-v="x" class="pri">✕ ปิด</button></span></div><div class="vstage"><img alt="รูปใบสั่ง"></div>';
    document.body.appendChild(v);
    const st=v.querySelector('.vstage'),im=v.querySelector('img');const S=v._s={z:1,x:0,y:0,r:0};
    const draw=()=>{im.style.transform=`translate(${S.x}px,${S.y}px) scale(${S.z}) rotate(${S.r}deg)`};v._draw=draw;
    const zoomAt=(nz,cx,cy)=>{nz=Math.min(8,Math.max(1,nz));const rc=st.getBoundingClientRect();const px=cx-rc.left-rc.width/2,py=cy-rc.top-rc.height/2;S.x=px-(px-S.x)*nz/S.z;S.y=py-(py-S.y)*nz/S.z;S.z=nz;if(nz===1){S.x=0;S.y=0}draw()};
    st.addEventListener('wheel',e=>{e.preventDefault();zoomAt(S.z*(e.deltaY<0?1.2:1/1.2),e.clientX,e.clientY)},{passive:false});
    const pts=new Map();let last=null,pinch=null,tapAt=0;
    st.addEventListener('pointerdown',e=>{st.setPointerCapture(e.pointerId);pts.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(pts.size===2){const [a,b]=[...pts.values()];pinch={d:Math.hypot(a.x-b.x,a.y-b.y),z:S.z}}else{last={x:e.clientX,y:e.clientY};
        const now=Date.now();if(now-tapAt<300){zoomAt(S.z>1.5?1:2.5,e.clientX,e.clientY);tapAt=0}else tapAt=now}});
    st.addEventListener('pointermove',e=>{if(!pts.has(e.pointerId))return;pts.set(e.pointerId,{x:e.clientX,y:e.clientY});
      if(pts.size===2&&pinch){const [a,b]=[...pts.values()];zoomAt(pinch.z*Math.hypot(a.x-b.x,a.y-b.y)/pinch.d,(a.x+b.x)/2,(a.y+b.y)/2)}
      else if(last&&S.z>1){S.x+=e.clientX-last.x;S.y+=e.clientY-last.y;last={x:e.clientX,y:e.clientY};draw()}});
    const up=e=>{pts.delete(e.pointerId);if(pts.size<2)pinch=null;if(!pts.size)last=null;else last=[...pts.values()][0]};
    st.addEventListener('pointerup',up);st.addEventListener('pointercancel',up);
    v.querySelector('.vbar').addEventListener('click',e=>{const b=e.target.closest('[data-v]');if(!b)return;
      if(b.dataset.v==='x')closeViewer();else if(b.dataset.v==='rot'){S.r=(S.r+90)%360;draw()}else{S.z=1;S.x=0;S.y=0;draw()}});
    addEventListener('keydown',e=>{if(e.key==='Escape'&&!v.hidden)closeViewer()})}
  const S=v._s;S.z=1;S.x=0;S.y=0;S.r=rot||0;v.querySelector('img').src=src;v._draw();v.hidden=false;document.body.classList.add('noscroll')}
function closeViewer(){const v=$('#viewer');if(v)v.hidden=true;document.body.classList.remove('noscroll')}
/* The photo wins over the words the AI read from it; until the bot's address is known the box waits for the photo. */
function inboxSource(b){const pic=b.imgId&&b.imgKey,o=pic?(lineCfg.botUrl?{img:lineCfg.botUrl+'/img/'+b.imgId+'?k='+b.imgKey,text:b.orig||''}:{pend:true,text:b.orig||''}):(b.orig||b.src)?{text:b.orig||String(b.src).replace(/^[📷🎤] ?/u,''),kind:b.origKind}:null;
  if(o&&Array.isArray(b.skipped)&&b.skipped.length)o.skipped=b.skipped;if(o){o.weak=!!b.weak;o.n=+b.readN||0;o.parts=+b.parts||1;o.sumT=+b.sumT||0;if(o.img&&(b.pgs||[]).length>1)o.pages=b.pgs.map(p=>({pg:p.i,sum:!!p.sum,img:lineCfg.botUrl+'/img/'+p.i+'?k='+p.k}))}return o}
/* How many items the original order has, to compare with the bill (0 = can't tell). Photos: counted by the bot when it read the slip.
   Text: lines with an amount; lines added later as a Reply (↩) count only when the bill was joined from several messages. */
function orderLines(text,parts){let n=0;const known=knownCustTest();
  for(let l of String(text||'').split('\n')){l=l.trim();if(/^↩/.test(l)){if(!(parts>1))break;l=l.replace(/^↩[^:]*:\s*/,'')}if(!l||known(l))continue;
    n+=parseLine(prep(l))?1:streamParse(l).filter(x=>x.unit).length}
  return n}
function srcLines(){const o=srcCur;if(!o||$('#srcBox').hidden)return 0;if(+o.n>0)return +o.n;return o.img||o.kind==='audio'?0:(o.cnt??(o.cnt=orderLines(o.text,o.parts)))}
function renderSrcCount(){renderSrcSum();const el=$('#srcCnt');if(!el)return;const n=srcLines(),have=items.length;el.hidden=!n;if(!n)return;
  const sk=srcCur.skipped?srcCur.skipped.length:0;
  el.textContent=have<n?`ต้นฉบับ ${n} · ในบิล ${have} ขาด ${n-have}`:sk?`ลง ${n} จาก ${n+sk} บรรทัด`:srcCur.img?`จำนวนครบ ${n} บรรทัด`:`ครบ ${n} รายการ ✓`;el.className='srccnt'+(have<n?' low':'')}
/* The grand total written on the ticket (its own page), against the lines on the bill. Returns the message when they differ. */
const sumOff=(t,l)=>{t=+t||0;if(!t||!l.length||l.some(i=>!(+i.price>0)))return '';const s=l.reduce((a,i)=>a+(+i.price||0),0);return Math.abs(s-t)<1?'':`ยอดที่เขียนไว้ ${money(t)} แต่ในบิลรวม ${money(s)}`};
function renderSrcSum(){let el=$('#srcSum');const t=srcCur&&!$('#srcBox').hidden&&srcCur.sumT;if(!t){if(el)el.remove();return}
  if(!el){el=document.createElement('div');el.id='srcSum'}if(el.parentNode!==$('#srcBody'))$('#srcBody').insertBefore(el,$('#srcBody .srcimg')); // above the photo, which fills the column on a computer
  const off=sumOff(t,items),wait=items.some(noP);el.className=off?'srcskip':'srcsum';el.textContent=off?'⚠️ '+off:wait?`ยอดที่เขียนไว้ ${money(t)} · ใส่ราคาครบแล้วจะเทียบให้`:`✓ ยอดตรงกับที่เขียนไว้ ${money(t)}`}
/* Photo of a slip or bill: shrink it on the phone, the bot's server reads it like a LINE photo. */
function shrinkImage(file,max=1600){return new Promise((ok,bad)=>{const img=new Image();img.onload=()=>{const s=Math.min(1,max/Math.max(img.width,img.height));const c=document.createElement('canvas');c.width=Math.round(img.width*s);c.height=Math.round(img.height*s);c.getContext('2d').drawImage(img,0,0,c.width,c.height);URL.revokeObjectURL(img.src);ok(c.toDataURL('image/jpeg',.85).split(',')[1])};img.onerror=()=>bad(new Error('เปิดรูปไม่ได้'));img.src=URL.createObjectURL(file)})}
async function readPhoto(img){const tok=await store.idToken();
  const res=await fetch(lineCfg.botUrl+'/api/read',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({image:img}),signal:AbortSignal.timeout(35000)});
  const j=await res.json().catch(()=>({}));if(!res.ok)throw new Error(j.error||('bot '+res.status));return j}
function photoItems(j,cust){ctxCust=cust;try{return aiItems({items:(j.items||[]).map(i=>({id:i.pid||'',said:i.pid?i.raw||i.name:i.name,qty:i.qty,unit:i.unit,price:i.price,each:i.each,sum:i.sum}))})}finally{ctxCust=''}}
const readInfo=j=>({n:+j.readN||0,weak:!!j.weak,skipped:Array.isArray(j.skipped)&&j.skipped.length?j.skipped:null});
/* 🔄 on the ticket photo: read it again and put the new lines in place of the ones on screen. ↩ brings the old lines back. */
let beforeRead=null;
function renderReread(){const b=$('#srcRead');b.textContent=beforeRead&&beforeRead.scr===screenId?'↩ ใช้รายการเดิม':'🔄 อ่านใหม่'}
async function reread(){const btn=$('#srcRead'),src=srcCur,scr=screenId;if(!src||!src.img||btn.disabled||(src.pages&&curPage()?.sum))return;
  const put=(list,info)=>{items=list;setSource({...src,...info});if(fromInboxDraft)fromInboxDraft={...fromInboxDraft,readN:info.n,skipped:info.skipped||[],weak:info.weak?1:0};renderItems();renderReread()};
  if(beforeRead&&beforeRead.scr===scr){const o=beforeRead;beforeRead=null;put(o.items,o.info);toast('กลับไปใช้รายการเดิมแล้ว');return}
  if(!botReady()){toast('ยังต่อกับบอทไม่ได้ ลองอีกครั้งเมื่อมีเน็ต',5000);return}
  btn.disabled=true;btn.textContent='กำลังอ่าน…';reading++;
  try{const r=await fetch(src.img);if(!r.ok)throw new Error('โหลดรูปไม่ได้');
    const j=await readPhoto(await shrinkImage(await r.blob()));
    if(screenId!==scr)return; // another bill was opened meanwhile: leave both as they are
    const cust=String(j.customer||'').trim(),got=photoItems(j,$('#cust').value.trim()||cust);
    if(!got.length){toast('อ่านรายการในรูปไม่ออก รายการเดิมยังอยู่',5000);return}
    if(cust&&!$('#cust').value.trim()){$('#cust').value=cust;$('#cust').dispatchEvent(new Event('change'))}
    autoPrices(got,$('#cust').value.trim()||null);beforeRead={scr,items,info:{n:src.n||0,weak:!!src.weak,skipped:src.skipped||null}};
    const pg=src.pages&&src.pages.find(p=>p.img===src.img),info=readInfo(j);
    if(pg){const at=items.findIndex(i=>i.pg===pg.pg),was=items.filter(i=>i.pg===pg.pg).length,k=at<0?items.length:at,keep=items.filter(i=>i.pg!==pg.pg);got.forEach(i=>{i.pg=pg.pg});
      info.n=info.n?Math.max(0,(src.n||0)-was)+info.n:0;info.weak=info.weak||!!src.weak;info.skipped=info.skipped||src.skipped||null;put([...keep.slice(0,k),...got,...keep.slice(k)],info)}
    else put(got,info);
    const bad=got.filter(i=>!i.pid).length;toast(`อ่านรูปใหม่ได้ ${got.length} รายการ`+(bad?` (ไม่แน่ใจ ${bad} รายการ สีแดง ช่วยเลือกให้หน่อย)`:'')+' ตรวจก่อนพิมพ์นะ',6000)}
  catch(err){console.error(err);toast('อ่านรูปใหม่ไม่สำเร็จ รายการเดิมยังอยู่ ('+String(err&&err.message||err).slice(0,80)+')',6000)}
  finally{reading--;btn.disabled=false;renderReread()}}
$('#photoIn').onchange=async e=>{const f=e.target.files&&e.target.files[0];e.target.value='';if(!f)return;
  if(!botReady()){toast('อ่านรูปต้องใช้บอท LINE: ส่งข้อความหาบอทหนึ่งครั้ง แล้วเปิดแอปใหม่',6000);return}
  const lb=$('#photoBtn');lb.style.opacity=.5;lb.style.pointerEvents='none';const old=lb.firstChild.textContent;lb.firstChild.textContent='AI กำลังอ่านรูป… ';
  const fresh=freshIfPrinted(),scr=screenId,startCust=$('#cust').value.trim();reading++;let done=false;const free=()=>{if(!done){done=true;reading--}};
  try{const img=await shrinkImage(f);const src={img:'data:image/jpeg;base64,'+img};if(screenId===scr)setSource(src);const j=await readPhoto(img);
    const cust=String(j.customer||'').trim();const got=photoItems(j,cust||startCust);
    free();if(!got.length){toast('อ่านรายการในรูปไม่ออก ลองถ่ายใหม่ให้ชัดและตรง',5000);return}
    Object.assign(src,readInfo(j));
    if(addLines(got,cust,{scr,startCust,fresh,said:'อ่านรูปได้'})){setSource(src);renderPaper()}}
  catch(err){console.error(err);toast('อ่านรูปไม่สำเร็จ ('+String(err&&err.message||err).slice(0,80)+')',6000)}
  finally{free();lb.style.opacity='';lb.style.pointerEvents='';lb.firstChild.textContent=old}};
$('#addRow').onclick=()=>{items.push({id:uid(),raw:'',pid:null,name:'',qty:1,unit:'ลัง',price:'',sure:0});renderItems();const ins=document.querySelectorAll('.f-name');ins[ins.length-1]?.focus()};
$('#clearTxt').onclick=()=>{$('#txt').value='';txtSug()};
/* Typing in the order box: the closest products to the word being typed show up as buttons; a tap finishes the word. */
const SUG_UNIT=new RegExp('\\d+(?:\\.\\d+)?\\s*(?:'+[...UNITS,'แพค'].map(u=>u.replace('.','\\.')).join('|')+')?\\s*(?:@\\s*\\d+(?:\\.\\d+)?)?\\s*','g');
function txtSeg(){const ta=$('#txt'),v=ta.value,end=ta.selectionEnd??v.length;const before=v.slice(0,end);const ls=before.lastIndexOf('\n')+1;const line=before.slice(ls);
  let cut=0,m;SUG_UNIT.lastIndex=0;while((m=SUG_UNIT.exec(line))){if(!m[0])break;const e=m.index+m[0].length;if(e<line.length||/\s$/.test(m[0])&&e===line.length)cut=e}
  if(/(^|\s)\d+(?:\.\d+)?\s*$/.test(line))return null;/* typing a quantity, not a name ("r2" / "อายิ500" still suggest) */const seg=line.slice(cut);if(norm(seg).length<2)return null;return {start:ls+cut,end,seg}}
function txtSug(){const box=$('#txtSug');if(!box)return;const g=txtSeg();if(!g){box.hidden=true;box.innerHTML='';return}
  const words=g.seg.trim().split(/\s+/);const qs=[g.seg.trim(),words.slice(-1)[0],words.slice(-2).join(' ')];
  const list=rankFor([...new Set(qs)],6);if(!list.length||list.length===1&&norm(list[0].name)===norm(g.seg)){box.hidden=true;box.innerHTML='';return}
  box.innerHTML='<span class="small">แตะเพื่อใส่ชื่อ:</span>'+list.map(p=>`<button type="button" class="pick" data-pid="${esc(p.id)}">${esc(p.name)}</button>`).join('');box.hidden=false}
/* Keyboard on the suggestion buttons: ↓/↑ move, Enter or Tab takes the marked one, Esc closes. */
function sugKey(e,box){if(!box||box.hidden)return false;const ps=[...box.querySelectorAll('.pick')];if(!ps.length)return false;
  let i=ps.findIndex(x=>x.classList.contains('kb'));
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();ps.forEach(x=>x.classList.remove('kb'));i=e.key==='ArrowDown'?(i+1)%ps.length:(i<=0?ps.length-1:i-1);ps[i].classList.add('kb');ps[i].scrollIntoView({block:'nearest'});return true}
  if(e.key==='Tab'&&i<0&&!e.shiftKey)i=0; // Tab with nothing marked takes the first (best) one
  if((e.key==='Enter'||e.key==='Tab')&&i>=0){e.preventDefault();ps[i].click();return true}
  if(e.key==='Escape'){box.hidden=true;box.innerHTML='';return true}
  return false}
$('#txt').addEventListener('keydown',e=>{
  const ta=$('#txt');
  if(((e.key==='Tab'&&e.shiftKey)||((e.ctrlKey||e.metaKey)&&!e.shiftKey&&e.key.toLowerCase()==='z'))&&txtUndo&&ta.value===txtUndo.after){
    e.preventDefault();ta.value=txtUndo.before;ta.setSelectionRange(txtUndo.caret,txtUndo.caret);txtUndo=null;txtSug();return}
  if(e.key==='Tab'&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&txtUndo&&ta.value===txtUndo.after&&txtUndo.list.length>1){ // Tab again: the next name in the list
    e.preventDefault();const u=txtUndo;const i=(u.idx+1)%u.list.length;const p=products.find(x=>x.id===u.list[i]);ta.value=u.before;ta.setSelectionRange(u.caret,u.caret);if(p)txtPick(p,u.list,i);return}
  if(txtUndo&&ta.value===txtUndo.after&&e.key==='Enter'&&!e.ctrlKey&&!e.metaKey){$('#txtSug').hidden=true} // Enter after a pick = a new line, as usual
  else if(sugKey(e,$('#txtSug')))return;
  if(e.key==='Tab'&&!e.ctrlKey&&!e.altKey){e.preventDefault();if(!e.shiftKey){const v=ta.value.slice(0,ta.selectionEnd);const ln=v.slice(v.lastIndexOf('\n')+1).trim();if(ln&&norm(ln).length<2)toast('พิมพ์ชื่อสินค้าอย่างน้อย 2 ตัว แล้วค่อยกด Tab',2500)}return} // Tab never leaves the box
  if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();parseNow(null)}});
$('#items').addEventListener('keydown',e=>{if(!e.target.classList.contains('f-name'))return;const s=e.target.closest('.it')?.querySelector('.sug');if(s&&!s.querySelector('.pick'))return;sugKey(e,s)});
/* Keyboard only (computer). Two ways:
   ตรวจ = the whole card is selected: Enter or ↓ next item, ↑ previous, Space or F2 go in to edit, Esc back to the order box.
   แก้ = inside a card: Enter moves สินค้า › จำนวน › หน่วย › ราคา/หน่วย › next item's สินค้า; Esc back to the card.
   Cards are rebuilt after some changes, so focus is found again by item id once the change has run. */
const KB_FIELDS=['f-name','f-qty','f-unit','f-each'];
function kbFocus(id,sel,select){const go=again=>{const i=items.findIndex(x=>x.id===id);if(i<0)return;const card=document.querySelector(`#items .it[data-i="${i}"]`);if(!card)return;
    const el=sel?card.querySelector('.'+sel):card;if(!el||(again&&document.activeElement===el))return;el.focus({preventScroll:true});kbScroll(card);if(select&&el.select)try{el.select()}catch{}};
  setTimeout(()=>go(false),0);setTimeout(()=>{const a=document.activeElement;if(!a||a===document.body||!$('#items').contains(a))go(true)},180)} // again if the cards were rebuilt meanwhile
/* Keep the line being checked in the middle of the screen, so the next lines show too (not stuck at the bottom edge or under the pinned photo / phone bar). */
function kbScroll(card){const r=card.getBoundingClientRect();let top=8;for(const x of [$('header'),$('#srcBox')]){if(!x||x.hidden)continue;const cs=getComputedStyle(x);if(cs.position!=='sticky'&&cs.position!=='fixed')continue;const b=x.getBoundingClientRect();if(b.top<=2&&b.bottom>top&&b.bottom<innerHeight*.6)top=b.bottom+8}
  let bot=innerHeight-8;const d=$('#dock');if(d&&d.offsetParent!==null){const b=d.getBoundingClientRect();if(b.top>innerHeight*.5)bot=Math.min(bot,b.top-8)}
  if(r.top>=top&&r.bottom<=bot-Math.min(160,(bot-top)*.25))return; // already well in view
  const want=top+Math.max(0,((bot-top)-r.height)*.35);window.scrollBy({top:r.top-want,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})}
function kbAfterLast(){setTimeout(()=>{const p=$('#print');if(p){p.focus();toast('ครบทุกรายการแล้ว กด Enter เพื่อพิมพ์บิล (หรือ Esc กลับไปแก้)',3500)}},0)}
$('#items').addEventListener('keydown',e=>{
  const t=e.target,card=t.closest('.it');if(!card||e.ctrlKey||e.metaKey||e.altKey)return;
  const i=+card.dataset.i,it=items[i];if(!it)return;
  if(t===card){ // ตรวจ: the whole card
    if((e.key==='Enter'&&e.shiftKey)||e.key==='ArrowUp'){e.preventDefault();if(i>0)kbFocus(items[i-1].id)}
    else if(e.key==='Enter'||e.key==='ArrowDown'){e.preventDefault();if(i+1<items.length)kbFocus(items[i+1].id);else if(e.key==='Enter')kbAfterLast()}
    else if(e.key===' '||e.key==='F2'){e.preventDefault();kbFocus(it.id,'f-name',true)}
    else if(e.key==='Escape'){e.preventDefault();$('#txt').focus()}
    return}
  const f=KB_FIELDS.find(c=>t.classList.contains(c))||(t.classList.contains('f-price')?'f-each':null);if(!f)return;
  if(e.key==='Escape'){if(e.defaultPrevented)return;e.preventDefault();t.blur();kbFocus(it.id);return}
  if(e.key!=='Enter')return;
  if(e.shiftKey){if(e.defaultPrevented)return;e.preventDefault(); // back: ราคา › หน่วย › จำนวน › สินค้า › ราคาของรายการก่อน
    const k=KB_FIELDS.indexOf(f),id=it.id;t.blur();
    if(k>0)kbFocus(id,KB_FIELDS[k-1],true);else{const j=items.findIndex(x=>x.id===id);if(j>0)kbFocus(items[j-1].id,'f-each',true);else kbFocus(id)}
    return}
  if(e.defaultPrevented){if(f==='f-name')kbFocus(it.id,'f-qty',true);return} // a suggestion was picked with Enter
  e.preventDefault();
  const k=KB_FIELDS.indexOf(f);const id=it.id;t.blur(); // blur runs the change (may rebuild the cards)
  if(t.classList.contains('f-price')||k===KB_FIELDS.length-1){const j=items.findIndex(x=>x.id===id);if(j+1<items.length)kbFocus(items[j+1].id,'f-name',true);else kbAfterLast()}
  else kbFocus(id,KB_FIELDS[k+1],true)});
$('#print').addEventListener('keydown',e=>{if(!items.length)return;if(e.key==='Escape'){e.preventDefault();kbFocus(items[items.length-1].id)}else if(e.key==='Enter'&&e.shiftKey){e.preventDefault();kbFocus(items[items.length-1].id,'f-each',true)}});
$('#txt').addEventListener('input',txtSug);$('#txt').addEventListener('click',txtSug);
$('#txt').addEventListener('keyup',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'||((e.key==='ArrowUp'||e.key==='ArrowDown')&&$('#txtSug').hidden))txtSug()});
$('#txtSug').addEventListener('pointerdown',e=>{if(e.target.closest('.pick'))e.preventDefault()}); // keep the keyboard open
$('#txtSug').addEventListener('click',e=>{const b=e.target.closest('.pick');if(!b)return;const p=products.find(x=>x.id===b.dataset.pid);if(!p)return;
  const ps=[...$('#txtSug').querySelectorAll('.pick')];txtPick(p,ps.map(x=>x.dataset.pid),ps.indexOf(b))});
/* Put a suggested name in place of what is being typed. The list stays on screen with the chosen one marked: Tab again = the next one
   (round and round), Shift+Tab / Ctrl+Z = back to what was typed. Typing anything else carries on as normal. */
function txtPick(p,list,idx){const g=txtSeg();if(!g)return;
  const ta=$('#txt'),v=ta.value;const lead=(g.seg.match(/^\s*/)||[''])[0];
  // keep a customer name typed before the product ("เจ๊หนิง รส" -> "เจ๊หนิง รสดีหมู 165g ")
  const words=g.seg.trim().split(/\s+/);let keep='';if(words.length>1&&rankFor([g.seg.trim()],6)[0]?.id!==p.id){keep=words.slice(0,-1).join(' ')+' '}
  const ins=lead+keep+p.name+' ';ta.value=v.slice(0,g.start)+ins+v.slice(g.end);const c=g.start+ins.length;ta.focus();ta.setSelectionRange(c,c);
  txtUndo={before:v,caret:g.end,after:ta.value,list,idx};
  const box=$('#txtSug');const ps=[...box.querySelectorAll('.pick')];ps.forEach((x,i)=>{x.classList.remove('kb');x.classList.toggle('cur',i===idx)});
  const lb=box.querySelector('.small');if(lb)lb.textContent=list.length>1?'ใส่แล้ว · Tab อีกที = ตัวถัดไป · Shift+Tab = ยกเลิก:':'ใส่แล้ว · Shift+Tab = ยกเลิก:';
  box.hidden=!(list.length>1)}
let txtUndo=null; // the last name put in by a suggestion: Shift+Tab / Ctrl+Z puts back what was typed
['#cust','#docno'].forEach(s=>$(s).addEventListener('input',renderPaper));
/* บิลใหม่ keeps the bill on screen (in ออเดอร์) and starts a blank one. ล้างบิลนี้ throws away what is on screen: tap twice. */
$('#newBill').onclick=()=>{const c=leaveBill();if(touched())return;clearBill();renderItems();if(c)toast('เก็บบิลของ '+c+' ไว้ในหน้าออเดอร์แล้ว ลงบิลต่อไปได้เลย',3500);if(matchMedia('(pointer:fine)').matches)$('#txt').focus()};
$('#wipe').onclick=()=>{const w=$('#wipe'),off=()=>{delete w.dataset.sure;w.textContent='ล้างบิลนี้'};if(!items.length&&!$('#cust').value){toast('ยังไม่มีอะไรให้ล้าง');return}
  if(!w.dataset.sure){w.dataset.sure=1;w.textContent='กดอีกครั้งเพื่อล้าง';setTimeout(off,3000);return}
  off();const old=!justPrinted&&fromInbox;clearBill();renderItems();toast(old?'ล้างแล้ว ออเดอร์เดิมยังอยู่ในหน้าออเดอร์ ถ้าไม่เอาให้กด ลบ ที่หน้านั้น':'ล้างแล้ว',4000)};
$('#copy').onclick=async()=>{try{await navigator.clipboard.writeText(receiptText(current()));toast('คัดลอกแล้ว วางในไลน์ได้เลย')}catch{toast('คัดลอกไม่ได้ในเครื่องนี้')}};
if($('#dockPrint'))$('#dockPrint').onclick=()=>$('#print').click();
for(const id of ['#dockNext','#nextOrd'])if($(id))$(id).onclick=openNext;
if($('#dockNew'))$('#dockNew').onclick=()=>{clearBill();renderItems();window.scrollTo(0,0)};

/* Bills not printed yet all wait in ออเดอร์. Leaving one (another order, บิลใหม่) saves it there with the changes made so far:
   a LINE order is updated in place, a bill typed here becomes an order of its own, so every device sees the same thing.
   Only what can't be saved that way stays in this browser (localStorage parkedBills), still listed in ออเดอร์: changes to a bill already
   printed, an order that LINE changed or removed meanwhile, or a save that failed. */
const PARK_KEY='parkedBills';
function parkedList(){try{const a=JSON.parse(localStorage.getItem(PARK_KEY)||'[]');return a.filter(x=>x&&x.items&&x.items.length)}catch{return []}}
function parkedSave(a){try{a.length?localStorage.setItem(PARK_KEY,JSON.stringify(a)):localStorage.removeItem(PARK_KEY)}catch{toast('ที่เก็บในเครื่องเต็ม เก็บบิลไม่สำเร็จ',5000);return false}setTimeout(renderOrd);return true}
/* Which bill is on screen: changes every time another bill (or a blank one) takes its place. An AI answer that arrives late checks it,
   so lines never land in a different customer's bill. savedAs: which order that screen was saved as. */
let screenId=uid(),reading=0;const savedAs=new Map();
/* Has anyone changed the bill since it was opened? An untouched LINE draft or old bill can simply be closed (it is still in its list). */
let openedAs='';
const billSig=()=>JSON.stringify([$('#cust').value.trim(),editingBill?paidEdit:$('#paid').checked,items.map(i=>[i.pid,i.name,+i.qty,i.unit,i.price===''?'':+i.price])]);
const markOpened=()=>{openedAs=billSig()};
const touched=()=>items.length>0&&!justPrinted&&(reading>0||(!editingBill&&!fromInbox)||billSig()!==openedAs);
/* Call before opening another bill: work not printed yet is saved to ออเดอร์ by itself, nothing is overwritten. Returns the customer, or ''. */
function leaveBill(){if(!touched())return '';const c=$('#cust').value.trim()||'ไม่มีชื่อ';return keepBill()?c:''}
function clearBill(){screenId=uid();paidEdit=false;beforeRead=null;renderReread();openedAs='';setUpd(null);setSource(null);justPrinted=false;$('#paid').checked=false;items=[];editingBill=null;fromInbox=null;fromInboxDraft=null;$('#cust').value='';$('#docno').value=settings.nextDoc;$('#custHint')&&($('#custHint').innerHTML='')}
const draftItem=i=>({name:i.name||'',raw:i.raw||i.name||'',pid:i.pid||null,qty:i.qty??'',unit:i.unit||'',price:i.price??'',each:+i.each>0?+i.each:'',...(i.sure>=1?{ok:1}:{}),...(i.sum?{sum:i.sum}:{}),...(i.pg?{pg:i.pg}:{}),...(i.pq?{pq:i.pq}:{}),...(i.auto?{auto:{from:i.auto.from||'',at:+i.auto.at||0}}:{})});
/* Save lines as an order in ออเดอร์: over the order `id`, or as a new one. held = left on purpose, so it is not the "next order" after printing. */
function saveOrder(id,list,cust,paid){const now=Date.now(),old=id?inbox.find(x=>x.id===id):null,by=store.user()?.name||'';
  const f={customer:cust||'',items:list.map(draftItem),paid:!!paid,held:now,editedAt:now,editedBy:by,...(old&&old.total!=null?{total:list.reduce((a,i)=>a+(+i.price||0),0)}:{}),...(old&&old.unsure?{unsure:''}:{})};
  const b=old?{...old,...f}:{...f,id:id||uid(),status:'draft',from:'app',by,first:now,at:now};
  inbox=old?inbox.map(x=>x===old?b:x):[...inbox,b];renderInbox();
  const {id:key,...data}=b;
  store.saveInbox(key,old?f:data,!old).catch(e=>{console.error(e);if(!old)inbox=inbox.filter(x=>x.id!==key);
    parkedSave([...parkedList(),{id:uid(),items:list,cust,paid:!!paid,fromInbox:old?key:null,draft:old||null,opened:'',at:now}]);toast('บันทึกขึ้นระบบไม่ได้ เก็บบิลไว้ในหน้าออเดอร์ของเครื่องนี้ก่อน',5000)});
  return b.id}
const canSaveOrder=()=>!!store.saveInbox&&inboxReady;
function keepBill(){if(!items.length||justPrinted)return false;const cust=$('#cust').value.trim(),paid=$('#paid').checked;
  if(!editingBill&&canSaveOrder()&&(!fromInbox||(inbox.some(x=>x.id===fromInbox)&&!newerDraft()))){savedAs.set(screenId,saveOrder(fromInbox,items,cust,paid));clearBill();return true}
  const a=parkedList();
  a.push({id:uid(),sid:screenId,items,cust,paid,edit:editingBill?editingBill.id:null,bill:editingBill||null,opened:openedAs,doc:editingBill?$('#docno').value:'',fromInbox,draft:fromInboxDraft&&fromInbox===fromInboxDraft.id?fromInboxDraft:null,at:Date.now()});
  if(!parkedSave(a))return false;clearBill();return true}
/* The copy of this LINE order kept in this browser, if any. The bot gives an order a new id on every change, so its ticket and first-seen time count too. */
const parkedOfIs=x=>b=>!!x.fromInbox&&(x.fromInbox===b.id||!!x.draft&&(!!b.tk&&x.draft.tk===b.tk||!!b.first&&x.draft.first===b.first));
const parkedOf=b=>parkedList().find(x=>parkedOfIs(x)(b));
/* Bills set aside by earlier versions lived only in this browser: move them into ออเดอร์. What can't move safely stays listed from here. */
let parkedMoved=false;
function moveParked(){if(parkedMoved||!canSaveOrder())return;parkedMoved=true;const left=[],done=new Map();let n=0;
  for(const x of parkedList()){const live=x.fromInbox?inbox.find(b=>b.id===x.fromInbox):null,sig=JSON.stringify([x.cust,x.items.map(i=>[i.pid,i.name,+i.qty,i.unit,+i.price||0])]);
    if(x.edit||x.fromInbox&&!live){left.push(x);continue}
    if(live&&done.has(live.id)){if(done.get(live.id)!==sig)left.push(x);continue} // the same LINE order set aside twice
    if(live&&x.draft&&draftSig(live)!==draftSig(x.draft)){left.push(x);continue} // LINE changed it since: ask when it is opened
    if(live)done.set(live.id,sig);else{const b={id:x.id,status:'draft',from:'app',by:store.user()?.name||'',first:x.at,at:x.at};if(!inbox.some(y=>y.id===x.id))inbox=[...inbox,b]}
    saveMoved(live||{id:x.id,first:x.at,at:x.at},x,!live);n++}
  if(n){parkedSave(left);renderInbox()}}
function saveMoved(b,x,isNew){const f={customer:x.cust||'',items:x.items.map(draftItem),paid:!!x.paid,held:x.at,editedAt:x.at,editedBy:store.user()?.name||''};
  inbox=inbox.map(y=>y.id===b.id?{...y,...f}:y);
  store.saveInbox(b.id,isNew?{...f,status:'draft',from:'app',by:f.editedBy,first:b.first,at:b.at}:f,isNew).catch(e=>{console.error(e);if(isNew)inbox=inbox.filter(y=>y.id!==b.id);if(!parkedList().some(y=>y.id===x.id))parkedSave([...parkedList(),x])})}
function unpark(id){const a=parkedList();const x=a.find(y=>y.id===id);if(!x)return;
  leaveBill();parkedSave(parkedList().filter(y=>y.id!==id));clearBill();if(x.sid)screenId=x.sid;items=x.items;$('#cust').value=x.cust||'';$('#paid').checked=!!x.paid;
  if(x.edit){const b=bills.find(y=>y.id===x.edit)||x.bill;if(b){editingBill=b;paidEdit=!!x.bill&&!!x.paid===!!x.bill.unpaid;if(!paidEdit)$('#paid').checked=!b.unpaid;$('#docno').value=x.doc||b.doc||'';if(b.imgId||b.orig||b.src)setSource(inboxSource(b))}}
  openedAs=x.opened||'';
  if(x.fromInbox){fromInbox=x.fromInbox;fromInboxDraft=x.draft||null;if(x.draft)setSource(inboxSource(x.draft))}
  $('#cust').dispatchEvent(new Event('change'));if(x.fromInbox)checkDraft();show('bill');renderItems();showItems();
  if(matchMedia('(pointer:fine)').matches&&items[0])kbFocus(items[0].id)}
/* The lines on screen belong to an order in the list (e.g. a new bill was started by mistake): put them into it, under its customer. */
const canMerge=()=>items.length>0&&!justPrinted&&!editingBill&&!reading&&(!fromInbox||fromInboxDraft?.from==='app');
function mergeInto(k,id){if(!canMerge()||id===fromInbox)return;const b=k==='d'?inbox.find(x=>x.id===id):null;if(k==='d'?!b:!parkedList().some(x=>x.id===id))return;
  const moved=items.map(i=>({...i})),gone=fromInbox;clearBill();if(b)openInbox(b);else unpark(id);
  items.push(...moved);renderItems();showItems();if(gone)dropOrder(gone).catch(fail('ลบใบเดิมไม่สำเร็จ'));
  toast(`รวม ${moved.length} รายการเข้าบิลของ ${$('#cust').value||'ไม่มีชื่อ'} แล้ว`,3500)}
function dropOrder(id){inbox=inbox.filter(x=>x.id!==id);renderInbox();return store.deleteInbox(id)}
function sameCust(a,b){const ka=custKey(a),kb=custKey(b);if(!ka||!kb)return true;if(ka===kb||(ka.length>=3&&kb.startsWith(ka))||(kb.length>=3&&ka.startsWith(kb)))return true;
  const fa=whoIs(a).name,fb=whoIs(b).name;return !!fa&&fa===(fb||b)}
function freshIfPrinted(){if(!justPrinted)return false;clearBill();return true}
let printing=false,printForce=false;
/* Before printing, everything that is easy to miss, in the order it should be fixed: [message, where to go]. */
const noP=i=>i.price===''||i.price==null||!(+i.price>0);
/* An amount far above what this customer takes ("865 ลัง" = a price read as an amount). Returns a short reason or ''. */
function oddQty(it,c){const q=+it.qty||0;if(q<=0)return 'จำนวนเป็น 0';if(!it.pid)return '';const t=custTop(c||undefined).get(it.pid);
  if(t&&+t.q>0&&(!t.u||t.u===it.unit))return q>=20&&q>=8*t.q?`ปกติสั่งราว ${t.q} ${it.unit||''}`:'';
  return q>=100&&['ลัง','กระสอบ','ลูก','มัด'].includes(it.unit)?'จำนวนเยอะมาก':''}
const billKey=l=>(l||[]).map(i=>[i.pid||norm(i.name),+i.qty,i.unit].join('|')).sort().join(';');
function printIssues(){const c=$('#cust').value.trim(),out=[];
  const line=(f,sel)=>{const k=items.findIndex(f);return()=>goToLine(k,sel)},count=f=>items.filter(f).length;let n;
  if(!editingBill&&fromInbox&&inboxReady&&!inbox.some(x=>x.id===fromInbox)){const b=bills.find(x=>x.id===fromInbox&&!x.void);
    out.push([b?`ออเดอร์นี้ออกบิลเลขที่ ${b.doc} ไปแล้ว${b.by?' โดย '+b.by:''} พิมพ์อีกจะซ้ำ`:updDraft?'ออเดอร์นี้มีข้อความใหม่จาก LINE ยังไม่ได้เลือกว่าจะใช้อันไหน':'ออเดอร์นี้ถูกลบหรือออกบิลจากเครื่องอื่นแล้ว',()=>window.scrollTo({top:0,behavior:'smooth'})])}
  if(editingBill){const l=bills.find(x=>x.id===editingBill.id);
    if(l&&l.void)out.push([`บิลเลขที่ ${l.doc} ถูกยกเลิกไปแล้ว${l.voidBy?' โดย '+l.voidBy:''}`,()=>showItems()]);
    else if(l&&paperSig(l)!==paperSig(editingBill))out.push([`บิลนี้เพิ่งถูกแก้จากเครื่องอื่น${l.editedBy?' โดย '+l.editedBy:''} ถ้าพิมพ์จะใช้ตามที่เห็นบนจอนี้แทน`,()=>showItems()])}
  if((n=count(i=>!i.pid)))out.push([`ยังไม่รู้จักสินค้า ${n} รายการ (สีแดง)`,line(i=>!i.pid,'.f-name')]);
  if((n=count(noP)))out.push([`ยังไม่ใส่ราคา ${n} รายการ`,line(noP,'.f-each')]);
  if(!c)out.push(['ยังไม่ใส่ชื่อลูกค้า',()=>{$('#cust').focus();$('#cust').scrollIntoView({block:'center'})}]);
  if(!editingBill&&(n=srcLines())>items.length)out.push([`ต้นฉบับมี ${n} รายการ แต่ในบิลมี ${items.length} อาจลงไม่ครบ`,()=>{const s=$('#srcBox');s.open=true;s.scrollIntoView({block:'start'})}]);
  if((n=count(i=>oddQty(i,c))))out.push([`จำนวนผิดปกติ ${n} รายการ`,line(i=>oddQty(i,c),'.f-qty')]);
  if((n=count(i=>!noP(i)&&oddPrice(i,c))))out.push([`ราคาต่างจากปกติมาก ${n} รายการ`,line(i=>!noP(i)&&oddPrice(i,c),'.f-each')]);
  {const up=i=>{const o=shopMore(i,c);return o&&!o.seen},k=items.findIndex(up);if(k>=0){const o=shopMore(items[k],c);n=count(up);
    out.push([`${items[k].name} ใส่ราคาเดิม ${money(eachOf(items[k]))} แต่ราคาร้านล่าสุด ${money(o.u)}${n>1?` และอีก ${n-1} รายการ`:''}`,line(up,'.f-each')])}}
  if((n=count(i=>i.pq)))out.push([`ราคาจากกลุ่ม LINE ที่บอทไม่ชัวร์ว่าเป็นของรายการไหน ${n} รายการ`,line(i=>i.pq,'.f-each')]);
  if((n=count(lineOff)))out.push([`ราคา × จำนวน ไม่ตรงกับยอด ${n} รายการ`,line(lineOff,'.f-each')]);
  if((n=count(i=>i.sum)))out.push([`ยอดในตั๋วไม่ตรงกับราคา × จำนวน ${n} รายการ`,line(i=>i.sum,'.f-each')]);
  {const o=!editingBill&&srcCur&&sumOff(srcCur.sumT,items);if(o)out.push([o+' อาจอ่านผิดหรือลงไม่ครบ',()=>{const s=$('#srcBox');s.open=true;s.scrollIntoView({block:'start'})}])}
  const seen=new Set();const twin=items.find(i=>{const k=(i.pid||norm(i.name))+'|'+i.unit;if(seen.has(k))return true;seen.add(k)});
  if(twin)out.push([`มี ${twin.name} ซ้ำ 2 บรรทัด`,line(i=>i===twin,'.f-qty')]);
  if(!editingBill&&c&&items.length){const t0=dayKey(Date.now()),k=billKey(items);const b=bills.find(b=>!b.void&&b.id!==fromInbox&&(b.created||b.date)>=t0&&custKey(b.customer)===custKey(c)&&billKey(b.items)===k);
    if(b)out.push([`วันนี้มีบิลเลขที่ ${b.doc} ของ ${c} รายการเหมือนกันทุกอย่างแล้ว`,()=>showItems()])}
  return out}
function goToLine(i,sel){const row=document.querySelector(`#items .it[data-i="${i}"]`);if(!row)return;row.scrollIntoView({block:'center'});const f=row.querySelector(sel)||row.querySelector('input');if(f){f.focus();try{f.select()}catch{}}}
function goToIssue(){const x=printIssues()[0];if(x)x[1]()}
function askPrint(list){$('#printAsk')?.remove();
  const d=document.createElement('div');d.id='printAsk';d.className='printhelp printask';d.setAttribute('role','alertdialog');d.setAttribute('aria-label','ตรวจก่อนพิมพ์');
  d.innerHTML=`<div class="pa-t"><b>ตรวจก่อนพิมพ์ ${list.length} เรื่อง</b>${list.map((x,i)=>`<button type="button" class="pa-i" data-i="${i}"><span>${esc(x[0])}</span><i aria-hidden="true">ไปดู ›</i></button>`).join('')}</div><button type="button" class="pri pa-fix">กลับไปแก้</button><button type="button" class="pa-go">พิมพ์เลย</button>`;
  d.querySelector('.pa-fix').onclick=()=>{d.remove();list[0][1]()};
  d.querySelector('.pa-go').onclick=()=>{d.remove();printForce=true;$('#print').click()};
  d.querySelectorAll('.pa-i').forEach(b=>{b.onclick=()=>{d.remove();list[+b.dataset.i][1]()}});
  d.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();d.remove();$('#print').focus()}else if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();(document.activeElement===d.querySelector('.pa-go')?d.querySelector('.pa-fix'):d.querySelector('.pa-go')).focus()}});
  document.body.appendChild(d);d.querySelector('.pa-fix').focus()}
$('#print').onclick=async()=>{
  if(printing)return;if(!items.length){toast('ยังไม่มีรายการ');return}
  if(reading){toast('AI ยังอ่านรายการไม่เสร็จ รอสักครู่แล้วกดพิมพ์อีกที',3000);return}
  if(!printForce){const x=printIssues();if(x.length){askPrint(x);return}}
  printForce=false;$('#printAsk')?.remove();
  printing=true;
  let b=current();const base=editingBill;
  if(!base){$('#print').textContent='กำลังออกเลขบิล…';const sug=parseInt(b.doc,10);let n;const scr=screenId;
    try{n=await store.nextDocNo(isNaN(sug)?settings.nextDoc:sug)}catch(e){printing=false;console.error(e);toast('ออกเลขบิลไม่ได้ ลองกดพิมพ์อีกครั้ง',4000);return}finally{$('#print').textContent='พิมพ์บิล'}
    if(screenId!==scr){printing=false;toast('เปลี่ยนบิลระหว่างรอเลขบิล เลยยังไม่ได้พิมพ์ กดพิมพ์ใหม่อีกครั้ง',5000);return}
    b.doc=String(n);$('#docno').value=b.doc;const num=parseInt(n,10);if(num>=settings.nextDoc)settings.nextDoc=num+1}
  setTimeout(()=>{printing=false},1200); // a double tap must not print the next order too
  if(!base)b.by=store.user()?.name||'';if(!b.key)b.key=Math.random().toString(36).slice(2,10)+Math.random().toString(36).slice(2,10); // lets the LINE board reprint this bill too
  b.printedAt=(base&&base.printedAt)||Date.now();
  if(base)b=saveEdit(b,base);else{saveBill(b);savePrices(b)}
  $('#printArea').innerHTML=receipt(b);editingBill=b;paidEdit=false;
  if(fromInbox&&store.deleteInbox){const id=fromInbox;inbox=inbox.filter(x=>x.id!==id);store.deleteInbox(id).catch(fail('ลบออเดอร์จากรายการรอไม่สำเร็จ'));fromInbox=null;fromInboxDraft=null;setUpd(null);renderInbox()}
  justPrinted=true;$("#repeatBox").hidden=true;renderDock();saveDraft();doPrint(b)};
/* Print: normally opens the phone/PC print window. If no print window shows up (some phones, apps opened from the home-screen icon),
   offer a receipt page that opens in the browser, which can print from there. */
$('#sTest')&&($('#sTest').onclick=()=>{const pw=+$('#sPw').value,px=$('#sPx').value.trim();settings.pw=pw>=48&&pw<=80?pw:72;settings.px=px===''?-1.5:(+px||0);applyPrintCss();
  const b={doc:'ทดสอบ',date:new Date().toISOString(),customer:'ทดสอบระยะขอบ',items:[{qty:10,name:'ไม้8อ้วน',unit:'ลัง',each:230,price:2300},{qty:3,name:'ผักกาดดองนก 140 g',unit:'ลัง',each:780,price:2340},{qty:20,name:'รสดีหมู 800g',unit:'ลัง',each:865,price:17300}]};b.total=21940;
  $('#printArea').innerHTML=receipt(b);$('#printArea').classList.add('edge');setTimeout(()=>{try{window.print()}catch{}setTimeout(()=>$('#printArea').classList.remove('edge'),500)},50);toast('ดูบิลทดสอบ: ขอบซ้ายกับขวาควรเท่ากัน ถ้าไม่เท่า ปรับค่า "เลื่อน" แล้วบันทึก',6000)});
let printShown=false;addEventListener('beforeprint',()=>{printShown=true});
/* Where the bill sits on the 80mm roll: width and a left(-)/right(+) shift in mm, set in ตั้งค่า (the TM-T82X prints a little off centre). */
function printGeo(){const w=Math.min(80,Math.max(48,+settings.pw||72)),x=Math.max(-10,Math.min(10,settings.px===''||settings.px==null?-1.5:+settings.px||0));return {w,x,ml:`calc(${((80-w)/2).toFixed(2)}mm + ${x}mm)`}}
function applyPrintCss(){const g=printGeo();let st=document.getElementById('printGeo');if(!st){st=document.createElement('style');st.id='printGeo';document.head.appendChild(st)}
  st.textContent=`@media print{#printArea{width:${g.w}mm!important;margin:0 0 0 ${g.ml}!important}}`;
  document.documentElement.style.setProperty('--pe',((g.w-3)*96/25.4/13.5).toFixed(3))} // preview wraps where the 13.5px print does
function receiptPage(b){const g=printGeo();
  const css=[...document.querySelectorAll('style')].map(x=>x.textContent).join('\n').match(/\.rc[^{]*\{[^}]*\}/g)?.join('\n')||'';
  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>บิล ${esc(b.doc)}</title>
<style>@page{size:80mm auto;margin:0}body{margin:0;background:#fff;color:#000}.rc{width:${g.w}mm;box-sizing:border-box;margin:0 0 0 ${g.ml};padding:2mm 1.5mm 8mm;font:13.5px/1.45 Sarabun,Tahoma,sans-serif}${css}
.bar{padding:10px;text-align:center;font:16px Tahoma,sans-serif}.bar button{font-size:18px;padding:10px 22px}@media print{.bar{display:none}}</style></head>
<body><div class="bar"><button onclick="print()">พิมพ์บิลนี้</button></div><div class="rc">${receipt(b)}</div><script>setTimeout(()=>print(),400)<\/script></body></html>`}
/* After printing, the bill page moves on by itself: the next waiting order (same order as ออเดอร์ ต้องทำ), else a blank bill.
   A bar keeps the bill just printed one tap away (paper jam, wrong printer, cancelled print). */
let lastPrinted=null;
function afterPrint(b){lastPrinted=b;
  let x=null;try{x=nextTodo()}catch{}
  if(x){openNext();if(matchMedia('(pointer:fine)').matches&&items[0])kbFocus(items[0].id)}else{clearBill();renderItems();quick()}
  renderJust();
  if(!x&&matchMedia('(pointer:fine)').matches)setTimeout(()=>$('#txt').focus({preventScroll:true}),0);
  if(!x)window.scrollTo(0,0)}
function renderJust(){const bar=$('#justBar');if(!bar)return;const b=lastPrinted;bar.hidden=!b;if(!b)return;
  bar.innerHTML=`<span>✓ พิมพ์บิลเลขที่ <b>${esc(b.doc)}</b>${b.customer?' · '+esc(b.customer):''} แล้ว</span><button type="button" class="jb-open">↩ เปิดบิลนี้</button><button type="button" class="jb-re">🖨 พิมพ์ซ้ำ</button><button type="button" class="jb-x" aria-label="ปิด">×</button>`}
$('#justBar')&&$('#justBar').addEventListener('click',e=>{const b=lastPrinted;if(!b)return;
  if(e.target.closest('.jb-x')){lastPrinted=null;renderJust();return}
  if(e.target.closest('.jb-re')){$('#printArea').innerHTML=receipt(b);setTimeout(()=>{try{window.print()}catch{}},50);return}
  if(e.target.closest('.jb-open')){const nb=bills.find(y=>y.id===b.id)||b;openBill(nb);showItems();lastPrinted=null;renderJust();toast('เปิดบิลที่เพิ่งพิมพ์แล้ว แก้แล้วกดพิมพ์ใหม่ได้ (เลขบิลเดิม)',3500)}});
function doPrint(b){
  printShown=false;toast('กำลังเปิดหน้าพิมพ์… เลือกเครื่องพิมพ์ใบเสร็จแล้วกดพิมพ์',4000);
  setTimeout(()=>{try{window.print()}catch(e){console.error(e)}
    afterPrint(b)},50);
  setTimeout(()=>{if(printShown)return;
    const url=URL.createObjectURL(new Blob([receiptPage(b)],{type:'text/html'}));
    $('#printHelp')?.remove();const d=document.createElement('div');d.id='printHelp';d.className='printhelp';
    d.innerHTML=`<div>หน้าพิมพ์ไม่ขึ้นในเครื่องนี้</div><a class="pri" href="${url}" target="_blank" rel="noopener">เปิดบิลเพื่อพิมพ์</a><button type="button">ปิด</button>`;
    d.querySelector('button').onclick=()=>d.remove();document.body.appendChild(d)},1500)}

/* ---------- dictation (Web Speech API) ---------- */
let listening=false,base='';
function joinTxt(a,b){return a?(a.replace(/\s+$/,'')+' '+b):b}
function setMic(on){listening=on;$('#mic').classList.toggle('live',on);$('#mic').setAttribute('aria-label',on?'หยุดฟัง':'กดแล้วพูด')}
// Opera, Brave and app windows expose speech-to-text but it never works there: use recording + AI instead.
const SR_BROKEN=/OPR\/|Opera|Electron|YaBrowser|Vivaldi/.test(navigator.userAgent)||!!window.opr||!!navigator.brave;
const SR=SR_BROKEN?null:(window.SpeechRecognition||window.webkitSpeechRecognition);

let recording=null;
async function aiMic(){
  if(recording){const r=recording;recording=null;setMic(false);$('#micHint').textContent='AI กำลังอ่าน…';let wav=null;try{wav=await r.stop()}catch(e){console.error(e);setHint();toast('อัดเสียงไม่สำเร็จ: '+(e&&e.message||e),6000);return}setHint();parseNow(wav);return}
  try{recording=await startRecording();setMic(true);$('#micHint').textContent='กำลังฟัง… พูดชื่อลูกค้าและรายการได้เลย พูดจบแล้วกดไมค์อีกครั้ง'}
  catch(e){console.error(e);recording=null;setMic(false);toast(e&&e.name==='NotFoundError'?'ไม่พบไมค์ในเครื่องนี้ ต่อไมค์หรือหูฟังที่มีไมค์ก่อน':'เปิดไมค์ไม่ได้ ไปอนุญาตไมค์ในตั้งค่าเบราว์เซอร์ ('+(e&&e.name||e)+')',6000)}}
function setHint(){$('#micHint').textContent=aiReady()?'กดไมค์แล้วพูดรวบเดียว เช่น "เจ๊หนิง เอาอายิ 500 กรัม 2 ลัง น้ำมะขาม 1 ลัง" '+(SR?'คำที่พูดจะขึ้นในช่อง ':'')+'พูดจบกดไมค์อีกครั้ง AI จะลงบิลให้ตรวจ':(SR?'กดไมค์สีเขียวแล้วพูด ชื่อสินค้า จำนวน หน่วย':'แตะช่องข้อความ แล้วกดไมค์บนคีย์บอร์ดเพื่อพูด จากนั้นกด "ลงบิล"')}
/* Mic: with live speech-to-text the words appear in the box while speaking; when speaking stops the AI reads the text.
   Without live speech-to-text (or if it fails) the voice is recorded and the AI listens to the audio. */
let srAI=false,srGot=false,srStopAsked=false;
$('#mic').onclick=()=>{
  if(dual){dualMic();return}
  if(listening&&rec){srStopAsked=true;rec.stop();return}
  if(recording){aiMic();return}
  if(!SR){if(aiReady()&&navigator.mediaDevices&&navigator.mediaDevices.getUserMedia){aiMic();return}
    $('#txt').focus();toast('เครื่องนี้ใช้ไมค์ในแอปไม่ได้ กดไมค์บนคีย์บอร์ดแล้วพูดแทน',4200);return}
  if(botReady()&&navigator.mediaDevices&&navigator.mediaDevices.getUserMedia){dualMic();return}
  rec=new SR();rec.lang='th-TH';rec.continuous=true;rec.interimResults=true;
  base=$('#txt').value;srAI=aiReady();srGot=false;srStopAsked=false;let failed='';
  $('#micHint').textContent=srAI?'กำลังฟัง… คำที่พูดจะขึ้นในช่องด้านล่าง พูดจบกดไมค์อีกครั้ง (หรือหยุดพูดสักครู่)':'กำลังฟัง…';
  rec.onresult=e=>{let fin='',part='';for(let i=e.resultIndex;i<e.results.length;i++){const r=e.results[i];if(r.isFinal)fin+=r[0].transcript;else part+=r[0].transcript}
    if(fin)base=joinTxt(base,fin.trim());const v=part?joinTxt(base,part.trim()):base;$('#txt').value=v;if(v.trim())srGot=true;
    $('#txt').scrollTop=$('#txt').scrollHeight};
  rec.onerror=e=>{failed=e.error;if(e.error==='audio-capture')toast('ไม่พบไมค์ในเครื่องนี้ ต่อไมค์หรือหูฟังที่มีไมค์ก่อน แล้วลองใหม่',6000);else if(e.error==='not-allowed'||e.error==='service-not-allowed')toast('ไม่ได้รับอนุญาตใช้ไมค์ ไปเปิดสิทธิ์ไมค์ในตั้งค่าเบราว์เซอร์',4200);else if(e.error!=='no-speech'&&e.error!=='aborted'&&!srAI)toast('ไมค์มีปัญหา: '+e.error)};
  rec.onend=()=>{setMic(false);rec=null;setHint();
    if(!srAI)return;
    if(srGot&&$('#txt').value.trim()){parseNow(null,true);return}
    // live speech-to-text gave nothing: fall back to recording the voice for the AI
    if(failed&&!['not-allowed','no-speech','aborted','audio-capture','service-not-allowed'].includes(failed)&&navigator.mediaDevices){toast('ใช้วิธีอัดเสียงแทน กดไมค์แล้วพูดอีกครั้ง',3500);useRecorder=true}
    else if(!srStopAsked&&failed==='no-speech')toast('ไม่ได้ยินเสียง ลองกดไมค์แล้วพูดอีกครั้ง',3000)};
  if(useRecorder&&srAI&&navigator.mediaDevices){rec=null;aiMic();return}
  let started=false;rec.onaudiostart=rec.onstart=()=>{started=true};
  try{rec.start();setMic(true)}catch(e){setMic(false);rec=null;if(srAI)aiMic();return}
  const me=rec;setTimeout(()=>{if(!started&&rec===me&&srAI&&navigator.mediaDevices){useRecorder=true;srAI=false;try{me.abort()}catch{}rec=null;setMic(false);aiMic()}},2500)};
let useRecorder=false;
/* Voice to the bot's AI: records the voice (the AI hears it with the shop's product list) while the phone's
   speech-to-text shows the words live as a preview. Tap the mic again to finish. */
let dual=null;
async function dualMic(){
  if(dual){const d=dual;dual=null;setMic(false);try{d.sr&&d.sr.abort()}catch{}$('#micHint').textContent='AI กำลังฟัง…';
    let wav=null;try{wav=await d.recorder.stop()}catch(e){setHint();toast('อัดเสียงไม่สำเร็จ: '+(e&&e.message||e),6000);return}
    setHint();parseNow(wav);return}
  let recorder;try{recorder=await startRecording()}catch(e){toast(e&&e.name==='NotFoundError'?'ไม่พบไมค์ในเครื่องนี้':'เปิดไมค์ไม่ได้ ไปอนุญาตไมค์ในตั้งค่าเบราว์เซอร์',6000);return}
  dual={recorder,sr:null};setMic(true);base=$('#txt').value;
  $('#micHint').textContent='กำลังฟัง… พูดชื่อลูกค้าแล้วตามด้วยรายการ พูดจบกดไมค์อีกครั้ง';
  if(SR){try{const s=new SR();s.lang='th-TH';s.continuous=true;s.interimResults=true;const me=dual;
    s.onresult=e=>{let fin='',part='';for(let i=e.resultIndex;i<e.results.length;i++){const r=e.results[i];if(r.isFinal)fin+=r[0].transcript;else part+=r[0].transcript}
      if(fin)base=joinTxt(base,fin.trim());$('#txt').value=part?joinTxt(base,part.trim()):base};
    s.onerror=()=>{};s.onend=()=>{if(dual===me&&me.sr===s){try{s.start()}catch{}}}; // keep the preview going until the mic is tapped
    s.start();dual.sr=s}catch(e){console.log('no live preview',e)}}
}


/* ---------- products view ---------- */
function renderProducts(){
  if(!isOn('prod')){stale.prod=1;return}stale.prod=0;
  const q=norm($('#pSearch').value);const list=q?products.filter(p=>norm(p.name+(p.aliases||[]).join('')+(p.group||'')).includes(q)):products;
  $('#pCount').textContent=`ทั้งหมด ${products.length} รายการ`+(q?` · พบ ${list.length}`:'');
  $('#pBody').innerHTML=list.slice(0,400).map(p=>`<tr data-id="${esc(p.id)}"><td><input class="e-name" value="${esc(p.name)}" aria-label="ชื่อสินค้า">${p.group?`<span class="uinfo">กลุ่ม ${esc(p.group)}</span>`:''}<span class="uinfo">${unitChain(p)||'ยังไม่ได้ใส่หน่วยย่อย'}${+p.rank?` · ขาย ${esc(p.rank)} ครั้ง/ปี`:''} <button type="button" class="e-units linkb">✏️ หน่วย/ราคา</button></span>${UE===p.id?unitEditor(p):''}</td><td><select class="e-unit" aria-label="หน่วย">${unitOpts(p.unit)}</select></td><td>${(p.aliases||[]).map((a,i)=>`<span class="tag">${esc(a)}<button class="e-ral" data-a="${i}" aria-label="ลบชื่อนี้">×</button></span>`).join('')}<input class="e-al" placeholder="+ ชื่อเรียกอื่น" aria-label="เพิ่มชื่อเรียกอื่น" style="margin-top:4px"></td><td><button class="e-del">ลบ</button></td></tr>`).join('')||'<tr><td colspan="4" class="small">ยังไม่มีสินค้า</td></tr>'}
/* Units of a product, biggest first: "1 ลัง = 6 แพ็ค · 1 แพ็ค = 5 ห่อ" (stored as how many of the smallest unit: ลัง 30, แพ็ค 5, ห่อ 1). */
let UE=null;
function unitRows(p){const us=(p.units||[]).filter(u=>u&&u.u).map(u=>({u:u.u,n:+u.n||1,p:+u.p||0})).sort((a,b)=>b.n-a.n);
  if(!us.length&&p.unit)us.push({u:p.unit,n:1,p:0});return us}
function unitChain(p){const us=unitRows(p);if(us.length<2)return '';const out=[];for(let i=0;i<us.length-1;i++)out.push(`1 ${esc(us[i].u)} = ${esc(+(us[i].n/us[i+1].n).toFixed(2))} ${esc(us[i+1].u)}`);return out.join(' · ')}
function unitEditor(p){const us=unitRows(p);if(!us.length)us.push({u:p.unit||'ลัง',n:1,p:0});
  const row=(x,i,nx)=>`<div class="uerow"><select class="ue-u" aria-label="หน่วย">${unitOpts(x.u)}</select>${nx?`<span>1 หน่วยนี้ =</span><input class="ue-k" type="number" inputmode="decimal" min="1" step="any" value="${esc(+(x.n/nx.n).toFixed(2))}" aria-label="จำนวนหน่วยถัดไป"><span class="ue-nx">${esc(nx.u)}</span>`:'<span class="small">หน่วยเล็กสุด</span>'}<span>· ราคา</span><input class="ue-p" type="number" inputmode="decimal" min="0" step="any" value="${x.p||''}" placeholder="ราคา/หน่วย" aria-label="ราคาต่อหน่วย"><button type="button" class="ue-del" aria-label="ลบหน่วยนี้">×</button></div>`;
  return `<div class="uedit"><p class="small">เรียงจากหน่วยใหญ่ไปเล็ก เช่น 1 ลัง = 6 แพ็ค, 1 แพ็ค = 5 ห่อ · ราคาไว้ให้ระบบเดาหน่วยเวลาไม่ได้เขียนหน่วย (เช่น "อายิโล 1 2280" = 1 ลัง)</p>${us.map((x,i)=>row(x,i,us[i+1])).join('')}<div class="acts" style="margin:6px 0 0"><button type="button" class="ue-add">+ เพิ่มหน่วยเล็กกว่า</button><button type="button" class="pri ue-save">บันทึกหน่วย</button><button type="button" class="ue-no">ปิด</button></div></div>`}
function readUnits(box){const rows=[...box.querySelectorAll('.uerow')].map(r=>({u:r.querySelector('.ue-u').value,k:+(r.querySelector('.ue-k')?.value||1)||1,p:+r.querySelector('.ue-p').value||0}));
  let n=1;const out=[];for(let i=rows.length-1;i>=0;i--){if(i<rows.length-1)n=n*(rows[i].k||1);out.unshift({u:rows[i].u,n:Math.round(n*1000)/1000,p:rows[i].p})}
  return out.filter((x,i,a)=>x.u&&a.findIndex(y=>y.u===x.u)===i)}
const pOf=el=>products.find(p=>p.id===el.closest('tr')?.dataset.id);
$('#pBody').addEventListener('change',e=>{const p=pOf(e.target);if(!p)return;const c=e.target.classList;
  if(e.target.closest('.uedit')){if(c.contains('ue-u')){const rows=[...e.target.closest('.uedit').querySelectorAll('.uerow')];rows.forEach((r,i)=>{const nx=r.querySelector('.ue-nx');if(nx&&rows[i+1])nx.textContent=rows[i+1].querySelector('.ue-u').value})}return}
  if(c.contains('e-name')&&e.target.value.trim())saveProduct({...p,name:e.target.value.trim()});
  else if(c.contains('e-unit'))saveProduct({...p,unit:e.target.value});
  else if(c.contains('e-al')){const v=e.target.value.split('/').map(s=>s.trim()).filter(Boolean);if(v.length)saveProduct({...p,aliases:[...(p.aliases||[]),...v]})}});
let delArm=null;
$('#pBody').addEventListener('click',e=>{const p=pOf(e.target);if(!p)return;
  const c=e.target.classList;
  if(c.contains('e-units')){UE=UE===p.id?null:p.id;renderProducts();return}
  const box=e.target.closest('.uedit');
  if(box){
    if(c.contains('ue-no')){UE=null;renderProducts();return}
    if(c.contains('ue-del')){if(box.querySelectorAll('.uerow').length>1)e.target.closest('.uerow').remove();return}
    if(c.contains('ue-add')){const tmp={...p,units:[...readUnits(box).map(x=>({...x,n:x.n*10})),{u:'ห่อ',n:1,p:0}]};box.outerHTML=unitEditor(tmp);return}
    if(c.contains('ue-save')){const us=readUnits(box);const sunit=us.length?us[us.length-1].u:p.sunit||'';
      saveProduct({...p,units:us,sunit,unit:us.some(x=>x.u===p.unit)?p.unit:(us[0]&&us[0].u)||p.unit}).then(()=>{UE=null;toast('บันทึกหน่วยแล้ว: '+(unitChain({units:us})||us.map(x=>x.u).join(', ')))}).catch(fail('บันทึกไม่สำเร็จ'));return}
    return}
  if(e.target.classList.contains('e-ral')){const a=[...(p.aliases||[])];a.splice(+e.target.dataset.a,1);saveProduct({...p,aliases:a})}
  else if(e.target.classList.contains('e-del')){if(delArm!==p.id){delArm=p.id;e.target.textContent='ยืนยันลบ';return}deleteProduct(p.id);delArm=null}});
$('#pSearch').addEventListener('input',renderProducts);
$('#pAdd').onclick=()=>{const name=$('#pName').value.trim();if(!name){toast('ใส่ชื่อสินค้าก่อน');return}
  if(products.some(p=>norm(p.name)===norm(name))){toast('มีสินค้านี้แล้ว');return}
  saveProduct({id:uid(),name,unit:$('#pUnit').value,aliases:$('#pAl').value.split('/').map(s=>s.trim()).filter(Boolean)});
  $('#pName').value='';$('#pAl').value='';toast('เพิ่มแล้ว: '+name)};
$('#bulkBtn').onclick=()=>{$('#bulkDlg').style.display='grid';$('#bulkTxt').focus()};
$('#bulkNo').onclick=()=>{$('#bulkDlg').style.display='none'};
async function importRows(rows){
  // rows: arrays of cells. Header row (if any) tells which column is which.
  let head=rows[0].map(c=>String(c??'').trim());let ci={id:-1,name:0,unit:-1,al:-1};
  const find=re=>head.findIndex(h=>re.test(h));
  if(head.some(h=>/ชื่อ|name|สินค้า/i.test(h))){ci={id:find(/^id$|รหัส/i),name:find(/ชื่อสินค้า|^ชื่อ$|name|สินค้า/i),unit:find(/หน่วย|unit/i),al:find(/ชื่อเรียก|ชื่อเล่น|alias/i)};rows=rows.slice(1)}
  else if(rows[0].length>=2&&/^\d+$/.test(String(rows[0][0]).trim()))ci={id:0,name:1,unit:2,al:3};
  const have=new Map(products.map(p=>[norm(p.name),p]));const list=[];
  for(const r of rows){const name=String(r[ci.name]??'').trim();if(!name)continue;
    const old=have.get(norm(name));const rid=ci.id>=0?String(r[ci.id]??'').trim().replace(/[^A-Za-z0-9_-]/g,''):'';
    const unit=ci.unit>=0&&r[ci.unit]?unitOf(String(r[ci.unit]).trim()):(old?.unit||'');
    const al=ci.al>=0&&r[ci.al]?String(r[ci.al]).split('/').map(x=>x.trim()).filter(Boolean):[];
    const keep=old||products.find(p=>rid&&p.id==='p'+rid)||{};list.push({...keep,id:old?.id||(rid?'p'+rid:uid()),name,unit,aliases:[...new Set([...(keep.aliases||[]),...al])]})}
  if(!list.length){toast('ไม่พบรายการสินค้าในไฟล์');return}
  toast(`กำลังเพิ่ม ${list.length} รายการ…`,60000);
  try{await store.saveProducts(list,n=>toast(`บันทึกแล้ว ${n}/${list.length}`,60000));toast(`เพิ่ม/อัปเดตสินค้า ${list.length} รายการแล้ว`,4000)}
  catch(e){console.error(e);toast('บันทึกไม่สำเร็จ ('+(e.code||'')+')',5000)}}
$('#bulkOk').onclick=async()=>{
  const rows=$('#bulkTxt').value.split('\n').map(l=>l.split(/\t|,/).map(s=>s.trim())).filter(r=>r[0]);
  $('#bulkDlg').style.display='none';$('#bulkTxt').value='';if(rows.length)await importRows(rows)};
$('#xlsBtn').onclick=()=>$('#xlsFile').click();
$('#xlsFile').addEventListener('change',async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;
  try{let rows;
    if(/\.(csv|txt|tsv)$/i.test(f.name)){rows=(await f.text()).split(/\r?\n/).map(l=>l.split(/\t|,/))}
    else{toast('กำลังเปิดไฟล์…',20000);const X=await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm');
      const wb=X.read(await f.arrayBuffer());rows=X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,defval:''})}
    await importRows(rows.filter(r=>r.some(c=>String(c).trim())))}
  catch(err){console.error(err);toast('เปิดไฟล์ไม่ได้ ลองบันทึกเป็น .xlsx หรือ .csv',5000)}});
/* Knowledge from the old program (SabuySoft backup, turned into a .json file): products with all their units and how often they sell,
   each customer's usual products/units/prices and the shop's latest price per product+unit. Old aliases and names typed in this app are kept. */
$('#kbBtn')&&($('#kbBtn').onclick=()=>$('#kbFile').click());
$('#kbFile')&&$('#kbFile').addEventListener('change',async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;
  let d;try{d=JSON.parse(await f.text())}catch{toast('ไฟล์นี้ไม่ใช่ไฟล์ข้อมูลร้าน (.json)',5000);return}
  if(!d||!Array.isArray(d.products)||!Array.isArray(d.customers)){toast('ไฟล์นี้ไม่ใช่ไฟล์ข้อมูลร้าน',5000);return}
  if(!confirm(`นำเข้าข้อมูลจากโปรแกรมเก่า?\nสินค้า ${d.products.length} รายการ (พร้อมหน่วย ลัง/แพ็ค/ห่อ)\nลูกค้า ${d.customers.length} ราย (ของที่สั่งประจำ + ราคาครั้งก่อน)\nจากบิลเก่า ${d.bills||'?'} ใบ\n\nชื่อเรียกที่สอนไว้แล้วจะไม่หาย`))return;
  const box=$('#kbMsg');const say=m=>{if(box)box.textContent=m;toast(m,60000)};
  try{
    const have=new Map(products.map(p=>[p.id,p]));
    const plist=d.products.map(x=>{const o=have.get(x.id)||{};return {...o,id:x.id,name:o.name||x.name,code:x.code||'',sunit:x.sunit||'',unit:x.unit||o.unit||'',
      units:(x.units||[]).map(u=>({u:u[0],n:+u[1]||1,p:+u[2]||0})),group:x.group||o.group||'',rank:+x.rank||0,last:+x.last||0,off:!!x.off,aliases:o.aliases||[]}});
    say(`กำลังบันทึกสินค้า 0/${plist.length}`);
    await store.saveProducts(plist,n=>say(`กำลังบันทึกสินค้า ${n}/${plist.length}`));
    const pname=new Map(plist.map(p=>[p.id,p.name]));const docs=[];
    for(const c of d.customers){if(!c.name)continue;const k=ckey(c.name);const old=prices[k]||{};const its={...(old.items||{})};
      const put=(key,v)=>{if(!its[key]||(+its[key].at||0)<v.at)its[key]=v};
      for(const [ku,pv] of Object.entries(c.prices||{})){const [pn,unit]=ku.split('|');const pid='p'+pn;const v={u:+pv[0],unit,name:pname.get(pid)||'',at:+pv[1]};const ik=ikey({pid});put(ik+'~'+unit,v);put(ik,v)}
      docs.push([k,{...old,customer:old.customer||c.name,items:its,at:old.at||Date.now(),top:(c.top||[]).map(t=>({p:t[0],u:t[1],n:+t[2]||0,q:+t[3]||1})),every:c.every||null,bills:+c.bills||0,lastAt:Math.max(+old.lastAt||0,+c.last||0),first:+c.first||0}])}
    say(`กำลังบันทึกลูกค้า ${docs.length} ราย…`);
    if(store.savePriceDocs)await store.savePriceDocs(docs,n=>say(`กำลังบันทึกลูกค้า ${n}/${docs.length}`));else for(const [k,v] of docs)await store.savePrice(k,v);
    const lp={};for(const [ku,v] of Object.entries(d.lastPrices||{})){const cur=lastP[ku];if(!cur||(+cur.at||0)<+v[1])lp[ku]={u:+v[0],at:+v[1]}}
    if(Object.keys(lp).length&&store.saveLastPrices){say('กำลังบันทึกราคาล่าสุด…');await store.saveLastPrices(lp);Object.assign(lastP,lp)}
    settings.kb={at:Date.now(),from:d.source||'',bills:+d.bills||0,products:plist.length,customers:docs.length};await saveSettings();
    say(`นำเข้าเสร็จแล้ว: สินค้า ${plist.length} รายการ ลูกค้า ${docs.length} ราย ราคา ${Object.keys(d.lastPrices||{}).length} รายการ`);renderKb()}
  catch(err){console.error(err);say('นำเข้าไม่สำเร็จ ('+(err.code||err.message||'')+') ลองใหม่อีกครั้ง ข้อมูลที่บันทึกไปแล้วไม่หาย')}});
function renderKb(){const b=$('#kbMsg');if(!b)return;const k=settings.kb;b.textContent=k?`นำเข้าล่าสุด ${thDay(new Date(k.at))}: สินค้า ${k.products} รายการ ลูกค้า ${k.customers} ราย (จากบิลเก่า ${k.bills} ใบ)`:'ยังไม่ได้นำเข้า'}
$('#exportBtn').onclick=async()=>{try{await navigator.clipboard.writeText(products.map(p=>[p.name,p.unit,(p.aliases||[]).join('/')].join('\t')).join('\n'));toast('คัดลอกแล้ว วางใน Excel ได้')}catch{toast('คัดลอกไม่ได้')}};

/* ---------- history ---------- */
const dayKey=t=>{const d=new Date(t);d.setHours(0,0,0,0);return d.getTime()};
const ymd=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const parseDay=v=>{const [y,m,d]=v.split('-').map(Number);return new Date(y,m-1,d)};
const noPrice=b=>(b.items||[]).filter(i=>i.price===''||i.price==null||!(+i.price>0)).length;
const billTotal=b=>b.total!=null?+b.total:(b.items||[]).reduce((a,i)=>a+(+i.price||0),0);
/* Cancelled bills (void) stay in history but never count in sales, stock, habits or money owed. */
const live=l=>(l||[]).filter(b=>!b.void);
async function loadRange(from,to,keepVoid){
  const l=await store.loadRange(from,to);return keepVoid?l:live(l)}
const custHas=(b,q)=>norm(b.customer).includes(q)||norm(mainCust(b.customer)).includes(q);
function hFilter(list){const q=norm($('#hQ').value);if(!q)return list;return list.filter(b=>custHas(b,q)||norm(b.doc)===q||norm(String(b.doc)).startsWith(q)||(b.items||[]).some(i=>norm(i.name).includes(q)))}
/* Cancel a printed bill (or bring it back). The bill keeps its number and lines; who/when is recorded. */
function setVoid(b,on){const nb={...b,void:on||null,voidAt:on?Date.now():null,voidBy:on?(store.user()?.name||''):null};
  if(on){nb.wasUnpaid=!!b.unpaid;nb.unpaid=false}else{nb.unpaid=!!b.wasUnpaid;delete nb.wasUnpaid}
  for(const L of [bills,hist?hist.list:[]]){const i=L.findIndex(x=>x.id===b.id);if(i>=0)L[i]=nb}
  if(typeof payPut==='function')payPut(nb);if(editingBill&&editingBill.id===b.id){editingBill=null;justPrinted=true;renderDock()}
  store.patchBill(b.id,{void:nb.void,voidAt:nb.voidAt,voidBy:nb.voidBy,unpaid:nb.unpaid,wasUnpaid:on?nb.wasUnpaid:null}).catch(fail('บันทึกไม่สำเร็จ'));renderBills();renderOrd();quick();toast(on?`ยกเลิกบิล #${b.doc} แล้ว (ไม่นับในยอดขาย)`:`คืนบิล #${b.doc} แล้ว`)}
function renderBills(){
  refreshCust();if(!isOn('hist')){stale.hist=1;return}stale.hist=0;const src=hist?hist.list:bills;const list=hFilter(src);
  const tot=live(list).reduce((a,b)=>a+billTotal(b),0);
  $('#hInfo').textContent=(hist?hist.label:'บิลล่าสุด')+` · ${list.length} บิล · ยอดรวม ${money(tot)} บาท`;
  const owe=$('#owe');if(owe){if(hist&&hist.unpaid){const g=new Map();for(const b of list){const k=mainCust(b.customer)||'(ไม่ระบุ)';const x=g.get(k)||{k,amt:0,n:0};x.amt+=billTotal(b);x.n++;g.set(k,x)}
    owe.innerHTML=g.size?`<div class="owe clist">${[...g.values()].sort((a,b)=>b.amt-a.amt).map(x=>`<div class="crow late"><span style="flex:1"><b>${esc(x.k)}</b> <span class="small">${x.n} บิล</span></span><em>${esc(money(x.amt))}</em></div>`).join('')}</div>`:''}else owe.innerHTML=''}
  $('#bills').innerHTML=list.slice(0,300).map(b=>`<div class="b hb${hOpen===b.id?' open':''}${b.void?' void':''}" data-id="${esc(b.id)}"><div class="hh"><div class="who"><b>${esc(b.customer||'(ไม่มีชื่อลูกค้า)')}</b>${b.void?' <span class="badge vd">ยกเลิกแล้ว</span>':b.unpaid?` <span class="badge">${payKind(b)==='slip'?'ตั๋วกลับ · ยังไม่จ่าย':'ค้างจ่าย'}</span>`:payKind(b)?` <span class="st ok">${esc(payLabel(b))}</span>`:''}${b.deliveredAt?` <span class="st dlv">${esc(dlvText(b))}</span>`:''}<div class="small">#${esc(b.doc)} · ${esc(thDate(new Date(b.date)))} · ${esc((b.items||[]).length)} รายการ</div></div><span class="amt">${billTotal(b)?esc(money(billTotal(b))):'<span class="small">ไม่มีราคา</span>'}</span><span class="chev" aria-hidden="true">›</span></div>
   <div class="hd">${dlvImg(b)?`<a class="dlvph" href="${esc(dlvImg(b))}" target="_blank" rel="noopener">📷 ดูรูปบิลตอนส่งของ</a>`:''}${(b.items||[]).map(i=>`<div class="l"><span>${esc(i.qty)} ${esc(i.unit||'')} · ${esc(i.name)}</span><span>${i.price===''||i.price==null?'—':esc(money(i.price))}</span></div>`).join('')}${b.void?`<p class="small vdnote">ยกเลิกโดย ${esc(b.voidBy||'-')} · ${esc(thDate(new Date(b.voidAt||b.date)))}</p>`:''}${editLog(b)}${b.void?'':`<div class="dvedit"><input class="dv-by" placeholder="ชื่อคนส่ง" value="${esc(b.deliveredBy||'')}" aria-label="ชื่อคนส่ง"><button type="button" class="dv-save">${b.deliveredAt?'แก้ชื่อคนส่ง':'🚚 บันทึกว่าส่งแล้ว'}</button>${b.deliveredAt?'<button type="button" class="dv-clear">ยังไม่ได้ส่ง</button>':''}</div>`}<div class="acts">${b.void?'<button class="h-unvoid">คืนบิลนี้</button>':`<button class="pri h-open">เปิด / พิมพ์ซ้ำ</button><button class="h-void">ยกเลิกบิล</button>`}</div>${b.void?'':payBtns(b)}</div></div>`).join('')||'<p class="empty">ไม่พบบิล</p>';
  document.querySelectorAll('#v-hist .seg button').forEach(x=>x.setAttribute('aria-selected',String(x.id===hSel)))}
/* ประวัติการแก้บิล: every version is compared with the one after it, newest change first. */
function editLog(b){const v=[...(b.edits||[])].sort((x,y)=>x.at-y.at);if(!v.length)return '';
  return `<details class="hmore"><summary>✏️ แก้หลังพิมพ์ ${v.length} ครั้ง</summary>${v.map((x,i)=>`<p class="small" style="margin:6px 0"><b>${esc(thDate(new Date(x.at)))} น. โดย ${esc(x.by||'-')}</b><br>${billDiff(x,v[i+1]||b,money).map(esc).join('<br>')||'เปลี่ยนเลขบิล'}</p>`).reverse().join('')}</details>`}
let hOpen=null,hSel='hRecent';
async function hLoad(){
  const f=$('#hFrom').value,t=$('#hTo').value;if(!f||!t){hist=null;renderBills();return}
  const from=parseDay(f).getTime(),to=parseDay(t).getTime()+864e5;$('#hInfo').textContent='กำลังโหลด…';
  try{hist={list:await loadRange(from,to,true),label:f===t?'วันที่ '+thDay(parseDay(f)):`${thDay(parseDay(f))} ถึง ${thDay(parseDay(t))}`}}catch(e){toast('โหลดบิลไม่ได้ ('+(e.code||'')+')');return}
  renderBills()}
function thDay(d){return `${d.getDate()}/${d.getMonth()+1}/${d.getFullYear()+543}`}
$('#hGo').onclick=()=>{hSel='';hLoad()};$('#hRecent').onclick=()=>{hSel='hRecent';$('#hFrom').value='';$('#hTo').value='';hist=null;renderBills()};
$('#hUnpaid').onclick=async()=>{$('#hInfo').textContent='กำลังโหลด…';try{const l=live(await store.loadUnpaid());l.sort((a,b)=>(b.created||b.date)-(a.created||a.date));hist={list:l,label:'ค้างจ่ายทั้งหมด',unpaid:true};hSel='hUnpaid'}catch(e){toast('โหลดไม่ได้ ('+(e.code||'')+')');return}$('#hQ').value='';renderBills()};
$('#hToday').onclick=()=>{hSel='hToday';const d=ymd(new Date());$('#hFrom').value=d;$('#hTo').value=d;hLoad()};
$('#hMonth').onclick=()=>{hSel='hMonth';const n=new Date();$('#hFrom').value=ymd(new Date(n.getFullYear(),n.getMonth(),1));$('#hTo').value=ymd(new Date(n.getFullYear(),n.getMonth()+1,0));hLoad()};
$('#hQ').addEventListener('input',renderBills);
/* fix "ส่งแล้ว" by hand: set/change who delivered, or take it off (the bot reads it from the delivered-bill photo and can be wrong) */
function setDelivered(b,f){const nb={...b,...f};for(const L of [bills,hist?hist.list:[],PAY.un||[],PAY.paid||[]]){const i=L.findIndex(x=>x.id===b.id);if(i>=0)L[i]=nb}
  store.patchBill(b.id,f).catch(fail('บันทึกไม่สำเร็จ'));renderBills();renderOrd();return nb}
$('#bills').addEventListener('click',e=>{
  if(e.target.classList.contains('dv-save')||e.target.classList.contains('dv-clear')){const id=e.target.closest('.b').dataset.id;const b=(hist?hist.list:[]).concat(bills).find(x=>x.id===id);if(!b)return;
    if(e.target.classList.contains('dv-clear')){setDelivered(b,{deliveredAt:null,deliveredBy:null,deliveredImg:null,deliveredImgKey:null});toast(`#${b.doc}: เอาสถานะส่งแล้วออก`);return}
    const by=e.target.parentElement.querySelector('.dv-by').value.trim().slice(0,40);setDelivered(b,{deliveredAt:b.deliveredAt||Date.now(),deliveredBy:by,deliveredFixBy:store.user()?.name||''});toast(`#${b.doc}: ส่งแล้ว${by?' โดย '+by:''}`);return}
  const hh=e.target.closest('.hh');if(hh){const r=hh.closest('.hb');hOpen=r.classList.contains('open')?null:r.dataset.id;document.querySelectorAll('#bills .hb').forEach(x=>x.classList.toggle('open',x.dataset.id===hOpen));return}
  if(e.target.classList.contains('h-void')||e.target.classList.contains('h-unvoid')){const btn=e.target;const id=btn.closest('.b').dataset.id;const b=(hist?hist.list:[]).concat(bills).find(x=>x.id===id);if(!b)return;
    const un=btn.classList.contains('h-unvoid');
    if(!un&&!btn.dataset.sure){btn.dataset.sure=1;btn.textContent='กดอีกครั้งเพื่อยกเลิกบิล #'+b.doc;setTimeout(()=>{if(btn.isConnected){delete btn.dataset.sure;btn.textContent='ยกเลิกบิล'}},4000);return}
    setVoid(b,!un);return}
  const pk=e.target.closest('.pk-b');if(pk){const b=(hist?hist.list:[]).concat(bills).find(x=>x.id===pk.closest('.b').dataset.id);if(b)setPay(b,pk.dataset.k);return}
  if(!e.target.classList.contains('h-open'))return;const id=e.target.closest('.b').dataset.id;const b=(hist?hist.list:[]).concat(bills).find(x=>x.id===id);if(!b)return;
  openBill(b)});
function billRows(list){const rows=[['เลขที่บิล','วันที่','เวลา','ลูกค้า','สินค้า','จำนวน','หน่วย','ราคาต่อหน่วย','ราคารวม','สถานะ','จ่ายเงิน','ลูกค้า (รวมชื่อแล้ว)']];
  for(const b of [...list].sort((x,y)=>(x.created||x.date)-(y.created||y.date))){const d=new Date(b.date);const st=b.void?'ยกเลิก':'ปกติ';const pd=b.void?'':payKind(b)==='slip'?'ยังไม่จ่าย (ตั๋วกลับ)':payLabel(b);
    for(const i of b.items||[])rows.push([b.doc,thDay(d),d.toTimeString().slice(0,5),b.customer,i.name,i.qty,i.unit,eachOf(i),i.price,st,pd,mainCust(b.customer)])}
  return rows}
function saveCsv(rows,name){const csv='\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000)}
$('#bkAll')&&($('#bkAll').onclick=async()=>{const m=$('#bkMsg');const btn=$('#bkAll');btn.disabled=true;m.textContent='กำลังโหลดบิลทั้งหมด…';
  try{const l=await loadRange(0,Date.now()+864e5,true);if(!l.length){m.textContent='ยังไม่มีบิล';return}
    saveCsv(billRows(l),`chokchu-bills-${ymd(new Date())}.csv`);
    m.textContent=`บันทึกแล้ว ${l.length} บิล · ${thDate(new Date())}`}catch(e){console.error(e);m.textContent='โหลดไม่สำเร็จ ('+(e.code||e.message||'')+')'}finally{btn.disabled=false}});
const csvCell=v=>{v=String(v??'');return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v};
$('#hCsv').onclick=async()=>{
  const list=hFilter(hist?hist.list:bills);if(!list.length){toast('ไม่มีบิลให้ส่งออก');return}
  const rows=billRows(list);
  saveCsv(rows,`บิล-${$('#hFrom').value||'ล่าสุด'}.csv`);toast('บันทึกไฟล์แล้ว เปิดด้วย Excel ได้')};

/* ---------- ยอดขาย (src/reports.js) ---------- */
const CUSTS=initCusts({$,esc,money,toast,billsSince,billTotal,alias:()=>custAlias,official:officialCust,
  save:async m=>{if(!store.saveCustAlias)throw new Error('no store');await store.saveCustAlias(m);custAlias={...custAlias,...m};refreshCust();quick();syncCatalog()},
  movePrices:(from,to)=>{const a=prices[ckey(from)],k=ckey(to);if(!a||k===ckey(from))return;const doc=joinPrices(a,prices[k],to);prices[k]=doc;store.savePrice(k,doc).catch(fail('รวมราคาเดิมไม่สำเร็จ'));syncCatalog()}});
const REPORTS=initReports({main:mainCust,$,esc,money,loadRange,billTotal,ymd,parseDay,thDay,dayKey,products:()=>products});

/* ---------- stock (rough): count once, add what comes in, bills take it out ----------
   stock/{pid} {base, baseAt, low, unit}: the count at baseAt. stockIn/{id} {pid, qty, at}. Left = base + in after baseAt - sold after baseAt.
   Only bill lines in the same unit as the count are taken out. */
let stockCfg={},stockIns=[],stockSold=new Map(),stockReady=false;
/* Bills since the oldest count (each bill read from the server counts against the free quota, see billsSince). */
let stkBills=null;
async function refreshSold(){
  const ts=Object.values(stockCfg).map(s=>+s.baseAt||0).filter(Boolean);if(!ts.length){stockSold=new Map();stockReady=true;renderStock();return}
  const from=Math.min(...ts);
  try{stkBills={from,map:new Map(live(await billsSince(from)).map(b=>[b.id,b]))}}catch(e){console.warn(e)}
  sumSold()}
function sumSold(){const all=new Map(stkBills?stkBills.map:[]);for(const b of bills){if(b.void)all.delete(b.id);else all.set(b.id,b)}
  const m=new Map();for(const b of all.values())for(const i of b.items||[]){if(!i.pid||!stockCfg[i.pid])continue;const a=m.get(i.pid)||[];a.push({t:b.created||b.date,q:+i.qty||0,u:i.unit||''});m.set(i.pid,a)}
  stockSold=m;stockReady=true;renderStock()}
/* Units: s.unit is the main unit (e.g. ลัง); s.conv=[{u:'แพ็ค',n:12}] means 1 ลัง = 12 แพ็ค. Amounts are kept in the main unit. */
function unitFactor(s,u){if(!u||u===s.unit)return 1;const c=(s.conv||[]).find(c=>c.u===u);return c&&+c.n>0?1/+c.n:null}
function fmtStock(s,t){const r=v=>Math.round(v*100)/100;const conv=(s.conv||[]).filter(c=>+c.n>1).sort((a,b)=>b.n-a.n)[0];
  if(!conv)return `${r(t)} ${s.unit||''}`;const neg=t<0,a=Math.abs(t);let w=Math.floor(a+1e-9),rest=Math.round((a-w)*conv.n*100)/100;if(rest>=conv.n){w++;rest=0}
  return (neg?'−':'')+(w?`${w} ${s.unit}`:'')+(rest?`${w?' ':''}${rest} ${conv.u}`:'')+(!w&&!rest?`0 ${s.unit}`:'')}
/* "3", "3 ลัง 5 แพ็ค", "5 แพ็ค", "3ลัง5แพ็ค" -> amount in the main unit; null when a unit is unknown */
function parseStockQty(s,txt){const t=String(txt||'').trim();if(!t)return null;if(/^-?\d+(\.\d+)?$/.test(t))return +t;
  const re=/(\d+(?:\.\d+)?)\s*([^\d\s]*)/g;let m,sum=0,any=false;while((m=re.exec(t))){const f=unitFactor(s,m[2].trim());if(f==null)return null;sum+=+m[1]*f;any=true}return any?sum:null}
function stockLeft(pid){const s=stockCfg[pid];if(!s)return null;const at=+s.baseAt||0;
  const inn=stockIns.filter(r=>r.pid===pid&&r.at>=at).reduce((a,r)=>a+(+r.qty||0),0);
  let out=0,other=0;for(const x of (stockSold.get(pid)||[])){if(x.t<at)continue;const f=unitFactor(s,x.u);if(f==null)other++;else out+=x.q*f}
  return {left:(+s.base||0)+inn-out,inn,out,other}}
function renderStock(){
  renderCount();
  const box=$('#stkList');if(!box)return;const q=norm($('#stkQ').value||'');
  const rows=Object.entries(stockCfg).map(([pid,s])=>{const p=products.find(x=>x.id===pid);return {pid,s,name:p?p.name:(s.name||pid),...stockLeft(pid)}})
    .filter(r=>!q||norm(r.name).includes(q)).sort((a,b)=>((a.left<=(+a.s.low||0))===(b.left<=(+b.s.low||0))?a.name.localeCompare(b.name,'th'):(a.left<=(+a.s.low||0)?-1:1)));
  const lowN=rows.filter(r=>r.s.low!==''&&r.s.low!=null&&r.left<=+r.s.low).length;
  $('#stkSum').textContent=rows.length?`ติดตาม ${rows.length} รายการ`+(lowN?` · ใกล้หมด ${lowN} รายการ`:''):'';
  box.innerHTML=rows.length?`<table class="stack"><thead><tr><th>สินค้า</th><th>เหลือ</th><th>เตือนเมื่อเหลือ</th><th></th></tr></thead><tbody>${rows.map(r=>{const low=r.s.low!==''&&r.s.low!=null&&r.left<=+r.s.low;const s=r.s;const cv=(s.conv||[]).filter(c=>+c.n>1);
    const unitTxt=cv.length?cv.map(c=>`1 ${s.unit} = ${c.n} ${c.u}`).join(', '):'นับเป็น '+(s.unit||'');
    return `<tr class="${low?'late':''}" data-p="${esc(r.pid)}"><td data-l="สินค้า">${esc(r.name)}<div class="small">${esc(unitTxt)} · นับไว้ ${esc(fmtStock(s,+s.base||0))} เมื่อ ${esc(thDay(new Date(+s.baseAt)))} · เข้า +${esc(fmtStock(s,r.inn))} · ขาย −${esc(fmtStock(s,r.out))}${r.other?` · <span style="color:#c0392b">${r.other} บรรทัดหน่วยอื่น ยังไม่ได้หัก (กด หน่วย เพื่อเพิ่ม)</span>`:''}</div></td>
    <td data-l="เหลือ"><b>${esc(fmtStock(s,r.left))}</b>${cv.length?`<div class="small">= ${esc(String(Math.round(r.left*Math.max(...cv.map(c=>+c.n))*100)/100))} ${esc(cv.sort((a,b)=>b.n-a.n)[0].u)}</div>`:''}${r.left<-.001?'<div class="small" style="color:#c0392b">ติดลบ น่าจะลืมลงของเข้า ควรนับใหม่</div>':low?' ⚠ ใกล้หมด':''}</td>
    <td data-l="เตือนเมื่อเหลือ"><input class="s-low" type="number" inputmode="decimal" value="${esc(r.s.low??'')}" style="max-width:90px" aria-label="เตือนเมื่อเหลือ"> <span class="small">${esc(s.unit||'')}</span></td>
    <td data-l=""><button class="s-in">+ ของเข้า</button> <button class="s-cnt">นับใหม่</button> <button class="s-unit">หน่วย</button> <button class="s-del" aria-label="เลิกติดตาม">×</button></td></tr>`}).join('')}</tbody></table>`
    :'<p class="empty">ยังไม่ได้ติดตามสินค้าตัวไหน นับจากรายการด้านบนได้เลย</p>'}
function askQty(s,what){const ex=(s.conv||[]).length?` (เช่น 3 หรือ 3 ${s.unit} 5 ${s.conv[0].u} หรือ 5 ${s.conv[0].u})`:'';
  const v=prompt(`${what} กี่ ${s.unit||''}?${ex}`);if(v===null||v.trim()==='')return null;const q=parseStockQty(s,v);if(q==null){toast('ไม่รู้จักหน่วยนี้ ใช้ '+[s.unit,...(s.conv||[]).map(c=>c.u)].join(' / '));return null}return q}
function stockProduct(name){const n=norm(name);return products.find(p=>norm(p.name)===n)||products.find(p=>(p.aliases||[]).some(a=>norm(a)===n))}
$('#stkAdd').onclick=async()=>{const p=stockProduct($('#stkName').value);
  if(!p){toast('ไม่พบสินค้านี้ เลือกจากรายการที่ขึ้นมา');return}
  const old=stockCfg[p.id];const sub=$('#stkSub').value.trim(),n=+$('#stkN').value;
  const cu=countUnits(p,old),unit=cu.unit;let conv=cu.conv;
  if(sub&&sub!==unit){if(!(n>0)){toast(`ใส่ด้วยว่า 1 ${unit} มีกี่ ${sub}`);return}conv=[...conv.filter(c=>c.u!==sub),{u:sub,n}]}
  const cfg={unit,conv};const qty=parseStockQty(cfg,$('#stkQty').value);
  if(qty==null||qty<0){toast('ใส่จำนวนที่มีอยู่ตอนนี้ เช่น 3 หรือ 3 '+unit+(conv[0]?' 5 '+conv[0].u:''));return}
  await store.saveStock(p.id,{base:qty,baseAt:Date.now(),low:old?old.low??'':'',unit,conv,name:p.name}).catch(fail('บันทึกไม่สำเร็จ'));
  $('#stkName').value='';$('#stkQty').value='';$('#stkSub').value='';$('#stkN').value='';toast(`ตั้งยอด ${p.name} = ${fmtStock(cfg,qty)}`)};
$('#stkList').addEventListener('click',async e=>{const tr=e.target.closest('tr[data-p]');if(!tr)return;const pid=tr.dataset.p,s=stockCfg[pid];if(!s)return;
  if(e.target.classList.contains('s-in')){const q=askQty(s,'ของเข้า');if(!(q>0))return;
    await store.addStockIn({id:uid(),pid,qty:q,at:Date.now(),by:(store.user()||{}).name||''}).catch(fail('บันทึกไม่สำเร็จ'));toast(`รับเข้า ${fmtStock(s,q)}`)}
  else if(e.target.classList.contains('s-cnt')){const q=askQty(s,'นับได้');if(q==null||q<0)return;await store.saveStock(pid,{...s,base:q,baseAt:Date.now()}).catch(fail('บันทึกไม่สำเร็จ'))}
  else if(e.target.classList.contains('s-unit')){const cur=(s.conv||[])[0];const u=prompt(`หน่วยย่อยของ ${s.unit} คืออะไร? (เช่น แพ็ค โหล ชิ้น · เว้นว่างเพื่อลบหน่วยย่อย)`,cur?cur.u:'');if(u===null)return;
    if(!u.trim()){await store.saveStock(pid,{...s,conv:[]}).catch(fail('บันทึกไม่สำเร็จ'));return}
    const n=+prompt(`1 ${s.unit} มีกี่ ${u.trim()}?`,cur&&cur.u===u.trim()?cur.n:'');if(!(n>0)){toast('ใส่จำนวนเป็นตัวเลข');return}
    await store.saveStock(pid,{...s,conv:[...(s.conv||[]).filter(c=>c.u!==u.trim()),{u:u.trim(),n}]}).catch(fail('บันทึกไม่สำเร็จ'));toast(`ตั้งแล้ว 1 ${s.unit} = ${n} ${u.trim()}`)}
  else if(e.target.classList.contains('s-del')){if(!confirm('เลิกติดตามสต็อกสินค้านี้?'))return;await store.saveStock(pid,null).catch(fail('ลบไม่สำเร็จ'))}});
$('#stkList').addEventListener('change',async e=>{if(!e.target.classList.contains('s-low'))return;const pid=e.target.closest('tr').dataset.p;const s=stockCfg[pid];
  await store.saveStock(pid,{...s,low:e.target.value===''?'':+e.target.value}).catch(fail('บันทึกไม่สำเร็จ'))});
$('#stkQ').addEventListener('input',renderStock);
function fillStockNames(){const dl=$('#stkNames');if(dl)dl.innerHTML=products.slice(0,2000).map(p=>`<option value="${esc(p.name)}">`).join('')}

/* ---------- นับวันนี้: a short daily list, best sellers first (which ones: src/count.js). Saving a count starts that product's stock from this moment. ---------- */
const CNT={edit:null,focus:null};
const cntLocal=()=>{let o={};try{o=JSON.parse(localStorage.getItem('stockCount')||'{}')}catch{}return {day:o.day===dayKey(Date.now())?o.day:dayKey(Date.now()),rounds:o.day===dayKey(Date.now())?+o.rounds||0:0,skip:o.skip||{}}};
const setCntLocal=o=>{try{localStorage.setItem('stockCount',JSON.stringify(o))}catch{}};
function cntPlan(){const o=cntLocal();return countPlan({products,stock:stockCfg,left:id=>{const l=stockLeft(id);return l&&l.left},skip:o.skip,rounds:o.rounds,today:o.day})}
function cntRow(p,why){const s=stockCfg[p.id],cfg=countUnits(p,s),lo=looseUnits(cfg);
  const note=why==='neg'?'<span class="cwhy">ยอดในแอปติดลบ นับใหม่หน่อย</span>':why==='low'?'<span class="cwhy">ใกล้หมด นับยืนยัน</span>':why==='edit'?'<span class="cwhy">แก้จำนวนที่นับวันนี้</span>':'';
  return `<div class="crow2" data-p="${esc(p.id)}" data-why="${why}"><div class="cn"><b>${esc(p.name)}</b><span>${note}${lo.length?`1 ${esc(cfg.unit)} = ${[...lo].sort((a,b)=>a.n-b.n).map(c=>esc(Math.round(c.n*100)/100+' '+c.u)).join(' = ')}`:''}</span></div>
   <div class="cq"><label><input class="c-a" inputmode="decimal" autocomplete="off" enterkeyhint="next" aria-label="${esc(p.name)} กี่${esc(cfg.unit)}"><span>${esc(cfg.unit)}</span></label>
   ${lo.length?`<label><input class="c-b" inputmode="decimal" autocomplete="off" enterkeyhint="done" aria-label="${esc(p.name)} เศษ">${lo.length>1?`<select class="c-u" aria-label="หน่วยของเศษ">${lo.map(c=>`<option>${esc(c.u)}</option>`).join('')}</select>`:`<span>${esc(lo[0].u)}</span>`}</label>`:''}
   <button class="pri c-ok">บันทึก</button><button class="c-skip">${why==='edit'?'ยกเลิก':'ข้าม'}</button></div></div>`}
function renderCount(){const box=$('#cntBox');if(!box||!$('#v-stk').classList.contains('on'))return;
  if(!products.length||!stockReady){box.innerHTML='<p class="small">กำลังเตรียมรายการ…</p>';return}
  const keep={};box.querySelectorAll('.crow2').forEach(r=>{keep[r.dataset.p]=[...r.querySelectorAll('input,select')].map(x=>x.value)});
  const act=document.activeElement,fr=act&&act.closest&&act.closest('#cntBox .crow2'),fc=fr&&act.matches('input')?[fr.dataset.p,act.className]:null;
  const pl=cntPlan(),n=Math.min(pl.done.length,pl.goal),total=Math.min(pl.goal,pl.done.length+pl.todo.length);
  const ed=CNT.edit&&stockCfg[CNT.edit]&&pById(CNT.edit);
  box.innerHTML=`<div class="chead"><h3>นับวันนี้ ${total||PER_DAY} ตัว</h3><b>${n}/${total||0}</b></div><div class="cbar"><i style="width:${total?n/total*100:0}%"></i></div>
   <p class="small">ตัวขายดีนับแล้ว ${pl.top.counted} จาก ${pl.top.all} ตัว · นับตอนเช้าก่อนของเข้า ของที่พิมพ์บิลแล้วแต่ยังไม่ออกรถ ไม่ต้องนับ · ไม่มีของเลยใส่ 0</p>
   ${pl.todo.map(x=>cntRow(x.p,x.why)).join('')}
   ${pl.todo.length?'':`<div class="cdone"><b>${pl.done.length?'วันนี้นับครบแล้ว':'ไม่มีตัวที่ต้องนับวันนี้'}</b> <button class="c-more">นับต่ออีก ${PER_DAY} ตัว</button></div>`}
   ${pl.done.length?`<div class="cok"><div class="small">นับแล้ววันนี้</div>${pl.done.map(id=>{const s=stockCfg[id],p=pById(id);return ed&&id===CNT.edit?cntRow(ed,'edit'):`<div class="cokr" data-p="${esc(id)}"><span>✓ ${esc(p?p.name:s.name||id)}</span><b>${esc(fmtStock(s,+s.base||0))}</b><button class="c-edit">แก้</button></div>`}).join('')}</div>`:''}`;
  box.querySelectorAll('.crow2').forEach(r=>{const v=keep[r.dataset.p];if(v)[...r.querySelectorAll('input,select')].forEach((x,i)=>{if(v[i]!=null)x.value=v[i]})});
  const go=CNT.focus?[CNT.focus,'c-a']:fc;CNT.focus=null;if(go){const r=[...box.querySelectorAll('.crow2')].find(r=>r.dataset.p===go[0]);const i=r&&r.querySelector('.'+go[1]);if(i)i.focus()}}
function saveCount(row){const pid=row.dataset.p,p=pById(pid),old=stockCfg[pid],why=row.dataset.why;if(!p)return;const cfg=countUnits(p,old);
  const a=row.querySelector('.c-a').value.trim(),bi=row.querySelector('.c-b'),b=bi?bi.value.trim():'';
  if(!a&&!b){toast('ใส่จำนวนก่อน ถ้าไม่มีของเลยใส่ 0');row.querySelector('.c-a').focus();return}
  const lo=looseUnits(cfg),u=row.querySelector('.c-u')?row.querySelector('.c-u').value:lo[0]&&lo[0].u;
  const qa=a?parseStockQty(cfg,a):0,qb=b?(/^\d+(\.\d+)?$/.test(b)?+b*unitFactor(cfg,u):null):0;
  if(qa==null||qb==null||!(qa>=0)){toast('จำนวนไม่ถูก ใส่เป็นตัวเลข เช่น 3');return}
  const base=Math.round((qa+qb)*1e6)/1e6;const rows=[...$('#cntBox').querySelectorAll('.crow2')],nx=rows[rows.indexOf(row)+1]||rows.find(r=>r!==row);
  if(why!=='edit'&&nx&&nx.dataset.why!=='edit')CNT.focus=nx.dataset.p;else if(document.activeElement)document.activeElement.blur();
  CNT.edit=null;
  // fixing a typo keeps the time of the count, so what was sold since then is still taken out
  store.saveStock(pid,{...(old||{}),base,baseAt:why==='edit'?old.baseAt:Date.now(),low:old?old.low??'':'',unit:cfg.unit,conv:cfg.conv,name:p.name,re:why==='edit'?!!old.re:!!old}).catch(fail('บันทึกไม่สำเร็จ'));
  toast(`${p.name} = ${fmtStock(cfg,base)}`)}
$('#cntBox').addEventListener('click',e=>{const row=e.target.closest('.crow2'),c=e.target.classList;
  if(c.contains('c-ok'))saveCount(row);
  else if(c.contains('c-skip')){if(row.dataset.why==='edit')CNT.edit=null;else{const o=cntLocal();o.skip[row.dataset.p]=Date.now();setCntLocal(o);toast('ข้ามไว้ก่อน จะถามอีกทีใน 7 วัน')}renderCount()}
  else if(c.contains('c-more')){const o=cntLocal();o.rounds=Math.max(o.rounds+1,Math.ceil((cntPlan().done.length+1)/PER_DAY)-1);setCntLocal(o);renderCount()}
  else if(c.contains('c-edit')){CNT.edit=CNT.focus=e.target.closest('[data-p]').dataset.p;renderCount()}});
$('#cntBox').addEventListener('keydown',e=>{if(e.key!=='Enter'||e.isComposing||!e.target.matches('.crow2 input'))return;e.preventDefault();const row=e.target.closest('.crow2'),b=row.querySelector('.c-b');if(e.target.classList.contains('c-a')&&b)b.focus();else saveCount(row)});

/* ---------- เก็บเงิน: every bill starts unpaid; tick when the money comes in. Grouped by bill day. ---------- */
/* The four choices of the shop's paper book (see pay.js). Tapping the lit one again takes it off. */
function payBtns(b){const on=payKind(b);return `<div class="pk" role="group" aria-label="การเก็บเงิน">${PAY_KINDS.filter(x=>x.paid||b.unpaid).map(x=>`<button type="button" class="pk-b pk-${x.k}" data-k="${x.k}" aria-pressed="${x.k===on}">${x.k===on?'✓ ':''}${x.t}</button>`).join('')}${b.unpaid?'':'<button type="button" class="pk-b pk-no" data-k="">ยังไม่จ่าย</button>'}</div>`}
let PAY={un:[],paid:[],mode:'un',loaded:false,open:new Set()};
function payItems(b){const its=b.items||[];const head=its.slice(0,3).map(i=>`${i.name} ${i.qty} ${i.unit||''}`).join(', ');return head+(its.length>3?` และอีก ${its.length-3} รายการ`:'')}
function payDetail(b){return `<div class="pdet">${(b.items||[]).map(i=>`<div class="l"><span><span class="q">${esc(i.qty)}</span>${esc(i.name)} ${esc(uLabel(i))}</span><span>${i.price===''||i.price==null?'—':esc(money(i.price))}</span></div>`).join('')}<div class="l big"><span>รวม</span><span>${esc(money(billTotal(b)))}</span></div><button class="p-open">เปิดบิลนี้ / พิมพ์ซ้ำ</button></div>`}
function payPut(b){if(!PAY.loaded)return;PAY.un=PAY.un.filter(x=>x.id!==b.id);PAY.paid=PAY.paid.filter(x=>x.id!==b.id);if(b.void){}else if(b.unpaid)PAY.un.push(b);else if(b.paidAt)PAY.paid.push(b);if($('#v-pay').classList.contains('on'))renderPay()}
async function loadPay(){$('#payList').innerHTML='<p class="small">กำลังโหลด…</p>';
  try{const [u,p]=await Promise.all([store.loadUnpaid(),store.loadPaid(Date.now()-7*864e5)]);PAY.un=live(u);PAY.paid=live(p);PAY.loaded=true}catch(e){console.error(e);$('#payList').innerHTML='<p class="small">โหลดไม่ได้ ('+esc(e.code||e.message||'')+')</p>';return}
  renderPay()}
function paidSplit(list){const g=new Map();for(const b of list){const k=payKind(b);const x=g.get(k)||{n:0,amt:0};x.n++;x.amt+=billTotal(b);g.set(k,x)}
  return `<div class="psplit">${[...PAY_KINDS.filter(x=>x.paid),{k:'',t:'ไม่ได้ระบุ'}].filter(x=>g.has(x.k)).map(x=>`<span>${x.t} <b>${esc(money(g.get(x.k).amt))}</b> (${g.get(x.k).n} บิล)</span>`).join('')}</div>`}
function renderPay(){const q=norm($('#payQ').value);const src=PAY.mode==='un'?PAY.un:PAY.paid;
  const np=src.filter(b=>noPrice(b)).length;if(!np)PAY.np=false;
  const slips=PAY.un.filter(b=>payKind(b)==='slip');if(!slips.length)PAY.slip=false;const slipOnly=PAY.mode==='un'&&PAY.slip;
  const list=src.filter(b=>(!q||custHas(b,q)||norm(String(b.doc))===q||String(parseInt(b.doc,10))===q)&&(!PAY.np||noPrice(b))&&(!slipOnly||payKind(b)==='slip')).sort((a,b)=>(b.created||b.date)-(a.created||a.date));
  const tot=list.reduce((a,b)=>a+billTotal(b),0);
  const cust=new Map();for(const b of list){const k=mainCust(b.customer)||'(ไม่ระบุ)';const x=cust.get(k)||{k,amt:0,n:0};x.amt+=billTotal(b);x.n++;cust.set(k,x)}
  $('#paySum').innerHTML=(np&&PAY.mode==='un'?`<button type="button" class="p-np${PAY.np?' on':''}" aria-pressed="${!!PAY.np}">${PAY.np?'✕ ดูทุกบิล':`⚠ รอใส่ราคา ${np} บิล (ต้องใส่ก่อนส่งของ)`}</button>`:'')+(slips.length&&PAY.mode==='un'?`<button type="button" class="p-slip${PAY.slip?' on':''}" aria-pressed="${!!PAY.slip}">${PAY.slip?'✕ ดูทุกบิล':`ตั๋วกลับ ต้องไปเก็บเงิน ${slips.length} บิล · ${esc(money(slips.reduce((a,b)=>a+billTotal(b),0)))} บาท`}</button>`:'')+(PAY.mode==='un'?`<div class="paybig"><div class="kpi"><span>ยังไม่จ่าย</span><b>${esc(money(tot))}</b><span>บาท · ${list.length} บิล · ${cust.size} ราย</span></div></div>${q&&cust.size===1?`<div class="acts">${oweBtn([...cust.keys()][0],1)}</div>`:''}${cust.size>1?`<details class="more"${PAY.cOpen?' open':''}><summary>ดูยอดค้างแยกตามลูกค้า</summary><div class="clist">${[...cust.values()].sort((a,b)=>b.amt-a.amt).map(x=>`<div class="crow"><button class="lnk p-cust" data-c="${esc(x.k)}"><b>${esc(x.k)}</b><span>${x.n} บิล</span></button><em>${esc(money(x.amt))}</em>${oweBtn(x.k)}</div>`).join('')}</div></details>`:''}`
    :`<div class="paybig"><div class="kpi"><span>รับเงินแล้ว 7 วันล่าสุด</span><b>${esc(money(tot))}</b><span>บาท · ${list.length} บิล</span></div></div>${paidSplit(list)}`);
  const days=new Map();for(const b of list){const k=dayKey(b.date);const d=days.get(k)||[];d.push(b);days.set(k,d)}
  const today=dayKey(Date.now());
  $('#payList').innerHTML=list.length?[...days.entries()].sort((a,b)=>b[0]-a[0]).map(([k,bs])=>`<div class="pday"><b>${k===today?'วันนี้':k===today-864e5?'เมื่อวาน':esc(thDay(new Date(k)))}</b><span>${bs.length} บิล · ${esc(money(bs.reduce((a,b)=>a+billTotal(b),0)))} บาท</span></div>`+bs.map(b=>`<div class="prow" data-id="${esc(b.id)}"><button class="p-tog" aria-expanded="${PAY.open.has(b.id)}" aria-label="ดูรายการในบิล">${PAY.open.has(b.id)?'▴':'▾'}</button><div class="who p-tog2"><b>${esc(b.customer||'(ไม่ระบุชื่อ)')}</b><span>#${esc(b.doc)} · ${esc(new Date(b.date).toTimeString().slice(0,5))} น. · ${(b.items||[]).length} รายการ</span><span class="pit">${esc(payItems(b))}</span>${noPrice(b)?`<button type="button" class="p-fixp">ใส่ราคา${billTotal(b)?` (ขาด ${noPrice(b)})`:''}</button>`:''}<span>${b.paidAt&&!b.unpaid?'รับเงิน '+esc(thDay(new Date(b.paidAt))):''}</span>${b.deliveredAt?`<span class="st dlv" style="margin-left:0">${esc(dlvText(b))}</span>`:''}</div><em>${billTotal(b)?esc(money(billTotal(b))):'<span class="small">ไม่มีราคา</span>'}</em>${payBtns(b)}</div>${PAY.open.has(b.id)?payDetail(b):''}`).join('')).join('')
    :`<p class="empty">${q||PAY.np||slipOnly?'ไม่พบบิล':PAY.mode==='un'?'ไม่มีบิลค้างจ่าย 🎉':'ยังไม่มีบิลที่รับเงินใน 7 วันนี้'}</p>`}
const oweBtn=(k,big)=>k==='(ไม่ระบุ)'?'':`<button type="button" class="p-owe${big?' pri':''}" data-c="${esc(k)}" title="คัดลอกยอดค้างของ ${esc(k)}">📋 ${big?'คัดลอกยอดค้าง ไปวางในไลน์':'คัดลอก'}</button>`;
/* Every unpaid bill of this customer, also when the list on screen is filtered */
async function copyOwe(name){const l=PAY.un.filter(b=>mainCust(b.customer)===name);
  try{await navigator.clipboard.writeText(oweText(name,l,{shop:settings.shop,money,day:thDay,total:billTotal,noPrice}));toast(`คัดลอกยอดค้างของ ${name} แล้ว วางในไลน์ได้เลย`)}catch{toast('คัดลอกไม่ได้ในเครื่องนี้')}}
function setPay(b,k){if(k&&k===payKind(b))k='';const f=payPatch(b,k,Date.now()),nb={...b,...f};
  const i=bills.findIndex(x=>x.id===b.id);if(i>=0)bills[i]=nb;if(hist){const j=hist.list.findIndex(x=>x.id===b.id);if(j>=0){if(hist.unpaid&&!nb.unpaid)hist.list.splice(j,1);else hist.list[j]=nb}}
  if(editingBill&&editingBill.id===b.id){editingBill={...editingBill,...f};paidEdit=false;$('#paid').checked=!nb.unpaid;renderPaper()}
  payPut(nb);renderBills();renderOrd();store.patchBill(b.id,f).catch(fail('บันทึกไม่สำเร็จ'));
  const who=`${b.customer||''} #${b.doc}`.trim();toast(k==='slip'?`ตั๋วกลับ ยังไม่จ่าย: ${who}`:k?`${payLabel(nb)}: ${who}`:`ยังไม่จ่าย: ${who}`)}
$('#payList').addEventListener('click',e=>{
  if(e.target.classList.contains('p-open')||e.target.classList.contains('p-fixp')){const id=e.target.classList.contains('p-fixp')?e.target.closest('.prow').dataset.id:e.target.closest('.pdet').previousElementSibling.dataset.id;const b=[...PAY.un,...PAY.paid].find(x=>x.id===id);if(!b)return;openBill(b);if(e.target.classList.contains('p-fixp'))setTimeout(goToIssue,50);return}
  const r=e.target.closest('.prow');if(!r)return;
  if(e.target.closest('.p-tog,.p-tog2')){const id=r.dataset.id;if(PAY.open.has(id))PAY.open.delete(id);else PAY.open.add(id);renderPay();return}const pk=e.target.closest('.pk-b');if(pk){const b=[...PAY.un,...PAY.paid].find(x=>x.id===r.dataset.id);if(b)setPay(b,pk.dataset.k)}});
$('#paySum').addEventListener('toggle',e=>{if(e.target.matches('details'))PAY.cOpen=e.target.open},true);
$('#paySum').addEventListener('click',e=>{const ow=e.target.closest('.p-owe');if(ow){copyOwe(ow.dataset.c);return}if(e.target.closest('.p-slip')){PAY.slip=!PAY.slip;renderPay();return}if(e.target.closest('.p-np')){PAY.np=!PAY.np;renderPay();return}const b=e.target.closest('.p-cust');if(!b)return;$('#payQ').value=b.dataset.c;renderPay()});
$('#payTabs').addEventListener('click',e=>{const b=e.target.closest('[data-p]');if(!b)return;PAY.mode=b.dataset.p;$('#payTabs').querySelectorAll('[data-p]').forEach(x=>x.setAttribute('aria-selected',x===b?'true':'false'));renderPay()});
$('#payGo').onclick=loadPay;$('#payQ').addEventListener('input',renderPay);

/* ---------- settings ---------- */
function fillSettings(){applyPrintCss();$('#sPw')&&($('#sPw').value=printGeo().w);$('#sPx')&&($('#sPx').value=printGeo().x);$('#sTitle').value=settings.title||'';$('#sShop').value=settings.shop||'';$('#sLines').value=settings.lines||'';$('#sStaff').value=settings.staff||'';$('#sFoot').value=settings.foot||'';if(!editingBill&&!$('#docno').value)$('#docno').value=settings.nextDoc||1}
$('#sSave').onclick=async()=>{const pw=+$('#sPw').value,px=$('#sPx').value.trim();Object.assign(settings,{pw:pw>=48&&pw<=80?pw:72,px:px===''?-1.5:(+px||0)});applyPrintCss();Object.assign(settings,{title:$('#sTitle').value,shop:$('#sShop').value,lines:$('#sLines').value,staff:$('#sStaff').value,foot:$('#sFoot').value});await saveSettings();renderPaper();toast('บันทึกแล้ว')};

/* ---------- nav ---------- */
const SEC=['hist','prod','stk','set','more','buy','use','day','line','chk','cust'];
function show(v){setTimeout(renderDock);if(v!=='line'&&v!=='day')LDAY.stop();document.querySelectorAll('.view').forEach(x=>x.classList.toggle('on',x.id==='v-'+v));document.querySelectorAll('nav button').forEach(x=>{if(x.dataset.v===v||(x.dataset.v==='more'&&SEC.includes(v)))x.setAttribute('aria-current','page');else x.removeAttribute('aria-current')});window.scrollTo(0,0);
  if(v==='prod'&&stale.prod)renderProducts();if(v==='hist'&&stale.hist)renderBills();if(v==='buy'&&stale.buy)refreshDatalist()}
function go(v){show(v);if(v==='sum'){REPORTS.runDash();REPORTS.runSum()}if(v==='stk'){fillStockNames();refreshSold()}if(v==='pay')loadPay();if(v==='ord')renderOrd();if(v==='buy'){if(BUY.tab==='pl')runPL();else loadBuy()}if(v==='more')renderMore();if(v==='use')loadUse();if(v==='day'){LDAY.load();loadDay()}if(v==='line')LDAY.load();if(v==='chk')loadChk();if(v==='cust')CUSTS.load()}
function renderMore(){{const c=cntPlan(),t=c.done.length+c.todo.length;$('#mStk').textContent=products.length&&c.todo.length?`นับวันนี้ ${c.done.length}/${Math.min(c.goal,t)} ตัว · ของเหลือ ของเข้า`:'ของเหลือ ของเข้า หลายหน่วย'}$('#mWho').textContent=($('#whoName').textContent||'').replace(/^ผู้ใช้:\s*/,'')||'ร้านโชคชู';$('#mStatus').textContent=$('#status').textContent;$('#mInstall').hidden=$('#install').hidden;$('#mLogout').hidden=$('#logout').hidden;
  $('#v-more [data-act=easy] small').textContent=document.body.classList.contains('easy')?'เปิดอยู่ · แตะเพื่อปิด':'ปุ่มใหญ่ ไมค์ใหญ่ สำหรับแม่'}
document.querySelector('nav').addEventListener('click',e=>{const v=e.target.closest('[data-v]')?.dataset.v;if(v)go(v)});
document.addEventListener('click',e=>{const g=e.target.closest('[data-go]');if(g){go(g.dataset.go);return}const a=e.target.closest('#v-more [data-act]');if(!a)return;
  const t={easy:'#easyBtn',install:'#install',logout:'#logout'}[a.dataset.act];if(t){$(t).click();if(a.dataset.act==='easy')go('bill')}});

/* Never a dead screen: unexpected errors show a short note instead (at most one every 10 s). */
let lastErr=0;const oops=e=>{console.error(e);if(Date.now()-lastErr<1e4)return;lastErr=Date.now();toast('มีบางอย่างผิดพลาด ลองกดใหม่อีกครั้ง ถ้ายังไม่ได้ให้ปิดแล้วเปิดแอปใหม่ (บิลที่ลงไว้ไม่หาย)',5000)};
addEventListener('error',e=>{if(e.message&&!/ResizeObserver|Script error/.test(e.message))oops(e.error||e.message)});addEventListener('unhandledrejection',e=>oops(e.reason));
const net=()=>{$('#net').hidden=navigator.onLine};addEventListener('online',()=>{net();toast('เน็ตกลับมาแล้ว บิลที่ค้างอยู่กำลังส่งขึ้น')});addEventListener('offline',net);net();
/* Easy mode: big mic and photo, print from the bottom bar, everything else hidden. Kept per device. */
function setEasy(on){document.body.classList.toggle('easy',on);$('#easyBtn').textContent=on?'ออกจากโหมดง่าย':'โหมดง่าย';try{localStorage.setItem('easyMode',on?'1':'')}catch{}if(on)show('bill');placeSrc()}
$('#easyBtn').onclick=()=>setEasy(!document.body.classList.contains('easy'));
setEasy(localStorage.getItem('easyMode')==='1');
$('#paid').addEventListener('change',()=>{if(editingBill)paidEdit=true;renderPaper()});
$('#pUnit').innerHTML=unitOpts('ลัง');
renderItems();renderProducts();renderBills();fillSettings();refreshDatalist();

/* ---------- พื้นที่และโควตาฟรี (src/storage.js) ---------- */
const {loadUse,checkHealth,startStorageCfg,STORE_CFG,fmtN,fmtMB}=initStorage({$,esc,toast,fail,store,ymd,parseDay,thDate,loadRange,billRows,csvCell,onCfg:()=>checkBackup()});
/* Reminder to keep a copy of the shop's data on a computer: shown on the bill page when the last full backup (from any device) is over 7 days old. */
function checkBackup(){const el=$('#bkWarn');if(!el)return;const me=store.user&&store.user();
  if(!cloud||!me||me.name==='linebot'){el.hidden=true;return}
  const t=+STORE_CFG.lastBackupAt||+localStorage.getItem('fullBackupAt')||0,days=t?Math.floor((Date.now()-t)/864e5):-1;
  const snooze=+localStorage.getItem('bkSnooze')||0;
  el.hidden=!(days<0||days>=7)||Date.now()<snooze;
  el.textContent=days<0?'💾 ยังไม่เคยสำรองข้อมูลร้านเก็บไว้ในเครื่อง กดเพื่อสำรอง (ทำสัปดาห์ละครั้ง) ›':`💾 ไม่ได้สำรองข้อมูลมา ${days} วันแล้ว กดเพื่อสำรอง ›`}
$('#bkWarn')&&($('#bkWarn').onclick=()=>{localStorage.setItem('bkSnooze',String(Date.now()+864e5));$('#bkWarn').hidden=true;go('set');setTimeout(()=>{const f=$('#fullBox');if(f)f.scrollIntoView({block:'start',behavior:'smooth'})},150)});
setInterval(checkBackup,60*60e3);

/* ---------- start-up ---------- */
let started=false;
function startData(){
  if(started)return;started=true;
  initAI();setHint();
  store.onProducts(list=>{const focused=document.activeElement&&document.activeElement.closest('#pBody');
    products=list.map(p=>({...p,aliases:[...(p.aliases||[])]}));maxRank=Math.max(1,...products.map(p=>+p.rank||0));sortProducts();if(!focused)renderProducts();refreshDatalist();
    syncCatalog();status((cloud?'ข้อมูลเชื่อมกันทุกเครื่อง':'โหมดทดลอง: ข้อมูลอยู่ในเครื่องนี้เท่านั้น')+` · สินค้า ${products.length} รายการ`)});
  startStorageCfg();setTimeout(()=>checkHealth(),4000);
  store.onSettings(s=>{if(s){const keep=settings.nextDoc;settings={...DEF_SET,...s};if(keep>settings.nextDoc)settings.nextDoc=keep}fillSettings();renderKb();renderPaper()});
  store.onCounter&&store.onCounter(n=>{if(n&&n>settings.nextDoc){settings.nextDoc=n;if(!editingBill&&!items.length)$('#docno').value=n}});
  if(store.onCustAlias)store.onCustAlias(o=>{custAlias=o||{};refreshCust();quick();if(isOn('cust'))CUSTS.render()});
  store.onPrices(o=>{prices=o||{};refreshCust();quick();syncCatalog();if(items.length)renderFromElsewhere()});
  if(store.onLastPrices)store.onLastPrices(o=>{lastP=o||{}});
  if(store.onStock)store.onStock((s,ins)=>{const newBase=Object.keys(s).some(k=>!stockCfg[k]||stockCfg[k].baseAt!==s[k].baseAt);stockCfg=s||{};stockIns=ins||[];if(newBase&&$('#v-stk').classList.contains('on')){const from=Math.min(...Object.values(stockCfg).map(s=>+s.baseAt||0).filter(Boolean));if(stkBills&&stkBills.from<=from)sumSold();else refreshSold()}else setTimeout(renderStock)});
  let drafted=false;store.onRecentBills(list=>{bills=list;if(editingBill&&!paidEdit){const l=list.find(x=>x.id===editingBill.id);if(l)$('#paid').checked=!l.unpaid}if($('#v-stk').classList.contains('on')&&stockReady)setTimeout(sumSold);renderBills();setTimeout(renderOrd);quick();if(!drafted){drafted=true;restoreDraft()}});setTimeout(loadRecent,1500);
  if(store.onMembers){$('#userBox').hidden=false;store.onMembers(list=>{members=list;renderMembers()})}
  openInboxFromLink();
  if(store.onInbox){$('#lineBox').hidden=false;store.onInbox(list=>{inbox=list;inboxReady=true;renderInbox();checkDraft();moveParked()});if(store.onDlvMiss)store.onDlvMiss(l=>{dlvMiss=l;renderDlvMiss()});store.onLine(o=>{const had=lineCfg.botUrl;lineCfg=o||{};try{lineCfg.botUrl?localStorage.setItem('botUrl',lineCfg.botUrl):localStorage.removeItem('botUrl')}catch{}renderLine();if(lineCfg.botUrl!==had){renderDlvMiss();renderBills();const b=fromInboxDraft||editingBill;if(b&&b.imgId&&($('#srcBox').hidden||(srcCur&&srcCur.pend))){setSource(inboxSource(b));renderPaper()}}})}
}
/* ---------- LINE bot: bills sent from LINE wait here ---------- */
let inbox=[],lineCfg={botUrl:localStorage.getItem('botUrl')||''},fromInbox=null,fromInboxDraft=null,catTimer=null;
function syncCatalog(){if(!store.syncCatalog)return;clearTimeout(catTimer);catTimer=setTimeout(()=>{
  const list=byRank(products).map(p=>[p.id,p.name,p.unit||'',(p.aliases||[]).join('/'),(p.units||[]).filter(u=>u&&u.u&&+u.n>=1).map(u=>u.u+'='+u.n+(+u.p>0?'@'+u.p:'')).join('/'),+p.rank||0].map(x=>String(x).replace(/[|\n]/g,' ')).join('|')).join('\n');
  store.syncCatalog(list,knownCustomers().slice(0,500),{official:[...officialCust().keys()],officialN:[...officialCust().values()],alias:custAlias}).catch(e=>console.warn('catalog',e))},4000)}
$('#custHint')&&$('#custHint').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
  if(b.dataset.once)$('#cust').value=b.dataset.pick; // the rarer customer of that short name: this bill only, the short name keeps meaning the usual one
  else if(b.dataset.pick){$('#cust').value=b.dataset.pick;teachCust(b.dataset.from,b.dataset.pick);toast(`จำแล้ว: "${b.dataset.from}" = ${b.dataset.pick}`)}
  else if(b.dataset.keep){$('#cust').value=b.dataset.keep;teachCust(b.dataset.keep,b.dataset.keep);toast(`ใช้ชื่อ "${b.dataset.keep}" ครั้งหน้าจะไม่เปลี่ยนให้`)}
  $('#custHint').innerHTML='';for(const i of items){if(i.auto){i.price='';i.each='';delete i.auto}}autoPrices(items);renderItems();quick()});
/* "✏️ แก้หลายรายการในแอป" in LINE opens ?inbox=<draft id>: load that draft into the bill editor. */
function openInbox(b){const kept=leaveBill();clearBill();items=(b.items||[]).map(i=>syncLine({id:uid(),raw:i.raw||i.name,...(+i.sum>0?{sum:+i.sum}:lineOff(i)&&Math.abs(i.each*i.qty-i.price)>i.price*.01?{sum:+i.price}:{}),pid:i.pid||null,name:i.name,qty:i.qty,unit:i.unit||'ลัง',price:i.price===undefined?'':i.price,each:+i.each>0?+i.each:'',sure:i.pid?(i.ok?1:.9):0,...(i.pg?{pg:i.pg}:{}),...(i.pq?{pq:i.pq}:{}),...(i.auto?{auto:typeof i.auto==='string'?{from:i.auto,at:+i.aat||0}:i.auto}:{})}));
  $('#paid').checked=!!b.paid;fromInbox=b.id;fromInboxDraft=b;setSource(inboxSource(b));$('#cust').value=b.customer||'';$('#cust').dispatchEvent(new Event('change'));custAsHint(b);markOpened();show('bill');saidParked(kept);return kept}
async function openInboxFromLink(){const id=new URLSearchParams(location.search).get('inbox');if(!id)return;history.replaceState(null,'',location.pathname);
  if(!store.getInbox){toast('เปิดบิลจาก LINE ได้เมื่อเข้าสู่ระบบแล้ว');return}
  try{const b=await store.getInbox(id);if(!b){toast('ไม่พบบิลร่างนี้แล้ว (อาจยืนยันหรือยกเลิกไปแล้ว)',5000);return}openDraft(b);toast('เปิดบิลร่างจาก LINE แล้ว แก้ได้เลย ▾ เลือกสินค้า แล้วกดพิมพ์บิล',5000)}catch(e){console.error(e);toast('เปิดบิลจาก LINE ไม่ได้ ('+(e.code||'')+')',5000)}}
/* The LINE order on screen got new words (dad replied with prices, or someone fixed it in LINE). The bot then replaces the draft with a new
   one that keeps the same first-seen time. Not edited here yet: show the new one. Edited here: ask which to keep. */
let inboxReady=false,updDraft=null;
const draftSig=b=>JSON.stringify([b.customer||'',(b.items||[]).map(i=>[i.pid,i.name,+i.qty,i.unit,i.price,i.each]),b.orig||'',(b.pgs||[]).length>1?b.pgs.length:0]);
function newerDraft(){if(!fromInbox||!inboxReady||!fromInboxDraft)return null;const d=fromInboxDraft;const same=inbox.find(x=>x.id===fromInbox);
  if(same)return draftSig(same)!==draftSig(d)?same:null;
  return (d.first&&inbox.find(x=>x.first===d.first))||(d.tk&&inbox.find(x=>(x.tks||[]).includes(d.tk)))||null}
function setUpd(b){updDraft=b;const el=$('#updBar');if(!el)return;el.hidden=!b;if(b)el.innerHTML='<span>📩 ออเดอร์นี้มีข้อความใหม่จาก LINE (เช่น ส่งราคามาเพิ่ม)</span><button type="button" class="pri ub-new">ใช้ข้อมูลใหม่</button><button type="button" class="ub-keep">ใช้ที่แก้ไว้บนจอ</button>'}
function checkDraft(){const nb=newerDraft();if(!nb){setUpd(null);return}
  const a=document.activeElement,typing=a&&a.tagName==='INPUT'&&(a.id==='cust'||$('#items').contains(a));
  if(!touched()&&!typing&&!justPrinted&&!$('#printAsk')){const on=isOn('bill');const v=document.querySelector('.view.on')?.id.slice(2);openInbox(nb);if(!on)show(v);toast(nb.from==='app'?'อัปเดตบิลตามที่แก้จากอีกเครื่องแล้ว ตรวจอีกที':'📩 อัปเดตบิลตามข้อความใหม่จาก LINE แล้ว ตรวจอีกที',5000)}
  else setUpd(nb)}
$('#updBar')&&$('#updBar').addEventListener('click',e=>{const nb=updDraft;if(!nb)return;
  if(e.target.closest('.ub-new')){openedAs=billSig();openInbox(nb);toast('ใช้ข้อมูลใหม่จาก LINE แล้ว ตรวจอีกที',4000)}
  else if(e.target.closest('.ub-keep')){fromInbox=nb.id;fromInboxDraft=nb;setSource(inboxSource(nb));setUpd(null);renderPaper()}});
function renderInbox(){const box=$('#inbox');box.hidden=!inbox.length;
  renderNext();box.innerHTML=inbox.length?`<button type="button" class="golink" data-go2="ord">📋 ออเดอร์รอตรวจ ${inbox.length} ใบ · ดูรายชื่อ ›</button>`:'';renderOrd()}
$('#inbox').addEventListener('click',e=>{if(e.target.closest('[data-go2]'))go('ord')});
/* Load a LINE draft into the bill editor (printing deletes the draft and saves the bill). */
function openDraft(b){if(fromInbox===b.id&&items.length){show('bill');showItems();return} // already on screen, with the changes made so far
  const pk=parkedOf(b);if(pk){unpark(pk.id);return} // changed earlier in this browser: carry on with that one
  const kept=openInbox(b);showItems();if(!kept)toast('เปิดบิลแล้ว ตรวจแล้วกดพิมพ์บิล',3500)}
function openBill(b){if(editingBill&&editingBill.id===b.id&&touched()){show('bill');return}const pk=parkedList().find(x=>x.edit===b.id);if(pk){unpark(pk.id);return}const kept=leaveBill();clearBill();editingBill=b;setSource((b.imgId||b.orig||b.src)?inboxSource(b):null);$('#paid').checked=!b.unpaid;$('#cust').value=b.customer||'';$('#docno').value=b.doc||'';items=(b.items||[]).map(i=>({...i,id:uid(),raw:i.raw||i.name,sure:1}));markOpened();renderItems();show('bill');saidParked(kept)}
const saidParked=c=>{if(c)toast(`เก็บบิลของ ${c} ที่ยังไม่พิมพ์ไว้ในหน้าออเดอร์แล้ว`,4500)};
/* ออเดอร์: today's orders as one list of names, like the LINE board. ต้องทำ = LINE drafts to check + LINE bills not printed yet. */
let ORD={mode:'todo',open:new Set()};
function ordRows(){const t0=dayKey(Date.now());
  // the bill on screen shows as it is now, not as it was when opened; bills kept only in this browser (k 'p') take the place of their LINE order
  const cur=touched()?{customer:$('#cust').value.trim(),items,total:items.reduce((a,i)=>a+(+i.price||0),0),now:true}:null;
  const drafts=inbox.filter(b=>!parkedOf(b)).map(b=>({k:'d',b:cur&&b.id===fromInbox?{...b,...cur}:b,at:b.okAt||b.first||b.at||0,st:'chk'}));
  for(const x of parkedList()){const o=x.draft||x.bill||{};drafts.push({k:'p',st:x.edit?'edt':'chk',at:x.edit?x.at:o.first||o.at||x.at,b:{...o,id:x.id,customer:x.cust,items:x.items,total:null,unsure:'',only:true,billed:x.fromInbox?bills.find(b=>b.id===x.fromInbox&&!b.void)?.doc:''}})}
  if(cur&&!inbox.some(b=>b.id===fromInbox))drafts.push({k:'s',st:editingBill?'edt':'chk',at:Date.now(),b:{...(editingBill||fromInboxDraft||{}),id:screenId,...cur,unsure:''}});
  const today=bills.filter(b=>!b.void&&((b.created||b.date)>=t0||(b.deliveredAt||0)>=t0)).map(b=>({k:'b',b,at:b.got||b.created||b.date,st:needPrint(b)?'prn':'ok'}));
  // not printed yesterday = still to do today (it used to drop off the list at midnight)
  const old=bills.filter(b=>!b.void&&(b.created||b.date)<t0&&(b.created||b.date)>=t0-3*864e5&&!(b.deliveredAt>=t0)&&needPrint(b)).map(b=>({k:'b',b,at:b.got||b.created||b.date,st:'prn'}));
  return {drafts,today:[...old,...today]}}
const needPrint=b=>b.from==='line'&&!b.printedAt&&!b.deliveredAt;
/* Printed today or yesterday, not marked as delivered yet. */
function toDeliver(){const t0=dayKey(Date.now())-864e5;return bills.filter(b=>!b.void&&!b.deliveredAt&&!needPrint(b)&&(b.printedAt||b.created||b.date)>=t0).map(b=>({k:'b',b,at:b.printedAt||b.created||b.date,st:'snd'}))}
/* The day's work as four steps, always in the same order: ตรวจ › พิมพ์ › ส่งของ › เก็บเงิน. */
function renderFlow(){const el=$('#flow');if(!el)return;const {drafts,today}=ordRows();const t0=dayKey(Date.now());
  const st=[['chk','ตรวจ',drafts.length],['prn','พิมพ์',today.filter(x=>x.st==='prn').length],['dlv','ส่งของ',toDeliver().length],['pay','เก็บเงิน',bills.filter(b=>!b.void&&b.unpaid&&(b.created||b.date)>=t0).length]];
  el.innerHTML=st.map(([k,t,n],i)=>`<button type="button" data-f="${k}" class="${n?'has':'ok'}" aria-pressed="${ORD.mode===k}"><small>${i+1}. ${t}</small><b>${n||'✓'}</b></button>`).join('')}
$('#flow')&&$('#flow').addEventListener('click',e=>{const b=e.target.closest('[data-f]');if(!b)return;if(b.dataset.f==='pay'){go('pay');return}ordMode(ORD.mode===b.dataset.f?'todo':b.dataset.f)});
function ordMode(v){ORD.mode=v;ORD.dlv=null;$('#ordTabs').querySelectorAll('[data-o]').forEach(x=>x.setAttribute('aria-selected',String(x.dataset.o===v)));renderOrd()}
/* who delivers: the names used lately, most often first */
function drivers(){const c=new Map();for(const b of recentBills())if(b.deliveredBy)c.set(b.deliveredBy,(c.get(b.deliveredBy)||0)+1);return [...c].sort((a,b)=>b[1]-a[1]).slice(0,6).map(x=>x[0])}
function dlvPick(b){return `<div class="dlvpick" data-id="${esc(b.id)}"><span>ใครไปส่ง?</span>${drivers().map(n=>`<button type="button" class="dp-n" data-n="${esc(n)}">${esc(n)}</button>`).join('')}<input class="dp-in" placeholder="พิมพ์ชื่อคนส่ง" aria-label="ชื่อคนส่ง" enterkeyhint="done"><button type="button" class="pri dp-ok">บันทึก</button><button type="button" class="dp-n" data-n="">ไม่ใส่ชื่อ</button></div>`}
function markSent(id,by){const b=bills.find(x=>x.id===id);if(!b)return;ORD.dlv=null;by=String(by||'').trim().slice(0,40);setDelivered(b,{deliveredAt:Date.now(),deliveredBy:by||null,deliveredFixBy:store.user()?.name||''});toast(`🚚 ${b.customer||''} #${b.doc} ส่งแล้ว${by?' โดย '+by:''}`)}
/* ▾ on an order: the original (photo or text) beside what the bot read, to check without opening the bill.
   The photo is fetched only when a row is opened, so the list itself costs nothing extra. */
const dlvText=b=>b.deliveredAt?`🚚 ส่งแล้ว ${new Date(b.deliveredAt).toTimeString().slice(0,5)}${dayKey(b.deliveredAt)!==dayKey(Date.now())?' '+thDay(new Date(b.deliveredAt)):''}${b.deliveredBy?' · '+b.deliveredBy:''}`:'';
const dlvImg=b=>b.deliveredImg&&b.deliveredImgKey&&lineCfg.botUrl?lineCfg.botUrl+'/img/'+b.deliveredImg+'?k='+b.deliveredImgKey:'';
function ordExp(x){const b=x.b,o=inboxSource(b),its=b.items||[];
  const left=o&&o.img?`${(o.pages||[o]).map(p=>`<img src="${esc(p.img)}" alt="รูปตั๋ว" loading="lazy" title="แตะเพื่อดูเต็มจอ">`).join('')}${o.text?`<div class="srctx">${esc(o.text)}</div>`:''}`:o&&o.text?`<div class="srctx only">${esc(o.text)}</div>`:'<p class="small">ไม่มีต้นฉบับเก็บไว้</p>';
  const right=its.length?'<ol>'+its.map(i=>`<li class="${i.pid?'':'bad'}"><span>${esc(i.name||i.raw||'?')}</span><b>${esc(i.qty)} ${esc(i.unit||'')}</b><em>${+i.price>0?esc(money(i.price)):'–'}</em>${!i.pid&&i.raw?`<small>อ่านได้ว่า "${esc(i.raw)}" ยังไม่รู้จัก</small>`:''}</li>`).join('')+'</ol>':'<p class="small">บอทยังอ่านรายการไม่ได้</p>';
  return `<div class="oexp" data-id="${esc(b.id)}" data-k="${x.k}"><div class="oorig"><h4>${o&&o.img?'📷 ต้นฉบับ':'📄 ต้นฉบับ'}</h4>${left}</div><div class="oread"><h4>${b.held||b.now||b.only||b.from==='app'?'ในบิลตอนนี้':'🤖 บอทอ่านได้'} ${its.length} รายการ</h4>${right}${x.k==='b'&&b.deliveredAt?`<p class="small dlvline">${esc(dlvText(b))}${dlvImg(b)?` · <a href="${esc(dlvImg(b))}" target="_blank" rel="noopener">ดูรูปบิลตอนส่ง</a>`:''}</p>`:''}<button type="button" class="pri o-open">เปิดแก้บิลนี้ ›</button>${(x.k==='d'||x.k==='p')&&!b.now&&b.id!==fromInbox&&canMerge()?` <button type="button" class="o-merge">＋ เอา ${items.length} รายการบนหน้าลงบิลมารวมใบนี้</button>`:''}</div></div>`}
let dlvMiss=[];
function renderDlvMiss(){const box=$('#dlvMiss');if(!box)return;box.hidden=!dlvMiss.length;if(!dlvMiss.length){box.innerHTML='';return}
  box.innerHTML=`<details${dmDet?' open':''}><summary>🚚 รูปบิลส่งของที่ยังไม่รู้ว่าเป็นบิลไหน ${dlvMiss.length} รูป (7 วันล่าสุด)</summary><p class="small" style="margin:6px 0">บอทเห็นรูปบิลที่ส่งของแล้วในกลุ่ม แต่เลขบิลกับชื่อลูกค้าหรือยอดไม่ตรงกัน (อ่านเลขผิด หรือพิมพ์จากสบายซอฟต์) กด เลือกบิล เพื่อเลือกเอง</p>${dlvMiss.map(d=>{const img=d.imgId&&d.imgKey&&lineCfg.botUrl?lineCfg.botUrl+'/img/'+d.imgId+'?k='+d.imgKey:'';
    return `<div class="dmrow" data-id="${esc(d.id)}"><div><b>${esc(d.customer||'(อ่านชื่อลูกค้าไม่ได้)')}</b> <span class="small">${d.doc?'#'+esc(d.doc)+' · ':''}${d.total?esc(money(d.total))+' บาท · ':''}${d.by?'คนส่ง '+esc(d.by)+' · ':''}${esc(new Date(d.at).toTimeString().slice(0,5))} ${esc(thDay(new Date(d.at)))}</span>${d.why?`<br><span class="small">⚠️ ${esc(d.why)}</span>`:''}</div><div>${img?`<a href="${esc(img)}" target="_blank" rel="noopener">ดูรูป</a> `:''}<button type="button" class="dm-pick">เลือกบิล</button> <button type="button" class="dm-del">ลบ</button></div></div>${dmOpen===d.id?dmPicker(d):''}`}).join('')}</details>`}
let dmOpen=null,dmDet=false;
$('#dlvMiss')&&$('#dlvMiss').addEventListener('toggle',e=>{if(e.target.tagName==='DETAILS')dmDet=e.target.open},true);
/* the bills it could be: last 7 days, not cancelled, same customer / same total first */
function dmPicker(d){const since=Date.now()-7*864e5,c=norm(d.customer||'');
  const list=bills.filter(b=>!b.void&&(b.created||b.date)>=since).map(b=>({b,s:(c&&norm(b.customer||'').includes(c)?2:0)+(d.total&&Math.abs(billTotal(b)-d.total)<1?2:0)+(b.deliveredAt?-3:0)})).sort((x,y)=>y.s-x.s||(y.b.created||0)-(x.b.created||0)).slice(0,30);
  return `<div class="dmpick" data-id="${esc(d.id)}"><input class="dm-by" placeholder="ชื่อคนส่ง" value="${esc(d.by||'')}"><select class="dm-bill">${list.map(({b})=>`<option value="${esc(b.id)}">${esc(b.customer||'(ไม่มีชื่อ)')} · #${esc(b.doc)} · ${esc(money(billTotal(b)))}${b.deliveredAt?' (ส่งแล้ว)':''}</option>`).join('')||'<option value="">ไม่มีบิลใน 7 วัน</option>'}</select><button type="button" class="pri dm-save">บันทึก</button></div>`}
$('#dlvMiss')&&$('#dlvMiss').addEventListener('click',e=>{
  if(e.target.closest('.dm-pick')){const id=e.target.closest('.dmrow').dataset.id;dmOpen=dmOpen===id?null:id;renderDlvMiss();return}
  if(e.target.closest('.dm-save')){const p=e.target.closest('.dmpick');const d=dlvMiss.find(x=>x.id===p.dataset.id);const b=bills.find(x=>x.id===p.querySelector('.dm-bill').value);if(!d||!b){toast('เลือกบิลก่อน');return}
    const by=p.querySelector('.dm-by').value.trim().slice(0,40);setDelivered(b,{deliveredAt:d.at||Date.now(),deliveredBy:by,deliveredImg:d.imgId||null,deliveredImgKey:d.imgKey||null,deliveredFixBy:store.user()?.name||''});
    dlvMiss=dlvMiss.filter(x=>x.id!==d.id);dmOpen=null;renderDlvMiss();store.deleteDlvMiss(d.id).catch(()=>{});toast(`จับคู่แล้ว: ${b.customer||''} #${b.doc} ส่งแล้ว${by?' โดย '+by:''}`);return}
  const b=e.target.closest('.dm-del');if(!b)return;const id=b.closest('.dmrow').dataset.id;dlvMiss=dlvMiss.filter(x=>x.id!==id);renderDlvMiss();store.deleteDlvMiss(id).catch(fail('ลบไม่สำเร็จ'))});
function renderOrd(){const n=$('#ordN');const {drafts,today}=ordRows();const todo=drafts.filter(x=>x.k!=='s').length+today.filter(x=>x.st==='prn').length;
  if(n){n.hidden=!todo;n.textContent=todo}
  const uns=drafts.filter(x=>x.b.unsure);const ut=$('#ordUnsT');if(ut){ut.hidden=!uns.length&&ORD.mode!=='uns';ut.textContent='ไม่แน่ใจ'+(uns.length?' ('+uns.length+')':'')}
  LDAY.render();if(isOn('day'))renderDay();if(isOn('chk'))renderChk();if(!isOn('ord'))return;renderFlow();
  const q=norm($('#ordQ').value);
  let rows=ORD.mode==='todo'?[...drafts,...today.filter(x=>x.st==='prn')]:ORD.mode==='done'?today.filter(x=>x.st==='ok'):ORD.mode==='uns'?uns:ORD.mode==='chk'?drafts:ORD.mode==='prn'?today.filter(x=>x.st==='prn'):ORD.mode==='dlv'?toDeliver():[...drafts,...today];const same=new Map();for(const x of drafts){x.key=(x.b.items||[]).length?custKey(x.b.customer)+'#'+billKey(x.b.items):'';if(x.key)same.set(x.key,(same.get(x.key)||0)+1)}
  if(q)rows=rows.filter(x=>norm(x.b.customer).includes(q));
  rows.sort((a,b)=>a.at-b.at); // strictly in the order they came in (user); ⚡ is only a mark
  const lbl={chk:'ต้องตรวจ',edt:'แก้บิลเดิมค้างไว้',prn:'รอพิมพ์',ok:'พิมพ์แล้ว',snd:'รอส่ง'};
  const tot=rows.reduce((a,x)=>a+billTotal(x.b),0);
  $('#ordList').innerHTML=(ORD.mode==='dlv'&&rows.length>1&&!q?`<button type="button" class="sentall">🚚 ส่งครบทุกบิลแล้ว (${rows.length} บิล)</button>`:'')+(rows.length?`<p class="small" style="margin:0 0 6px">${rows.length} บิล${tot?` · ${esc(money(tot))} บาท`:''} · เรียงตามเวลาที่ส่งมา มาก่อนอยู่บน</p>`:'')+(rows.length?rows.map((x,qi)=>{const b=x.b;const its=b.items||[];const tm=(x.at&&x.at<dayKey(Date.now())?thDay(new Date(x.at))+' ':'')+new Date(x.at||Date.now()).toTimeString().slice(0,5);
    return `<div class="orow" data-k="${x.k}" data-id="${esc(b.id)}" role="button" tabindex="0"><span class="qn">${qi+1}</span><div class="who"><b>${esc(b.customer||'(ไม่มีชื่อลูกค้า)')}</b>${b.urgent?'<span class="st un">⚡ ด่วน</span>':''}<span class="st ${x.st}">${lbl[x.st]}</span>${b.now?'<span class="st pkd">อยู่บนหน้าลงบิล</span>':x.k==='d'&&b.held&&b.from!=='app'?'<span class="st pkd">✏️ แก้แล้ว</span>':''}${b.billed?`<span class="st un">ออกบิล #${esc(b.billed)} ไปแล้ว</span>`:''}${x.key&&same.get(x.key)>1?'<span class="st un">⚠️ อาจซ้ำ</span>':''}${x.k==='d'&&b.unsure?`<span class="st uns" title="${esc(b.unsure)}">⚠️ ไม่แน่ใจว่าเป็นตั๋ว</span>`:''}${x.k==='d'&&+b.parts>1?`<span class="st src" title="บอทรวมข้อความที่ส่งทีละรายการไว้ในบิลเดียว">รวม ${+b.parts} ข้อความ</span>`:''}${x.k==='d'&&(b.pgs||[]).length>1?`<span class="st src" title="รูปที่ส่งมาพร้อมกันอยู่ในบิลเดียว">📷 รวม ${b.pgs.length} รูป</span>`:''}${x.k==='d'&&its.some(i=>i.pq)?'<span class="st un">⚠️ ราคาไม่ชัวร์</span>':''}${x.k==='d'&&sumOff(b.sumT,its)?'<span class="st un">⚠️ ยอดไม่ตรง</span>':''}${x.k==='b'&&b.deliveredAt?`<span class="st dlv">${esc(dlvText(b))}</span>`:''}${x.k==='b'&&b.unpaid?'<span class="st un">ยังไม่จ่าย</span>':''}${b.from==='line'||(x.k!=='b'&&(b.orig||b.imgId||b.src||x.k==='d')&&b.from!=='app')?'<span class="st src">LINE</span>':''}<span><b class="tm">มา ${tm} น.</b> · ${x.k==='b'?'#'+esc(b.doc)+' · ':''}${its.length} รายการ${b.only?' · เฉพาะเครื่องนี้':x.k==='d'&&(b.okBy||b.by)?(b.from==='app'?' · ลงในแอปโดย ':' · ส่งโดย ')+esc(b.okBy||b.by):''}</span><span class="pit">${esc(x.k==='d'&&b.unsure&&!its.length?b.unsure+' · กดเปิดดูรูป/ข้อความแล้วลงเอง':payItems(b))}</span></div><em>${billTotal(b)?esc(money(billTotal(b))):'<span class="small">ไม่มีราคา</span>'}</em><button type="button" class="o-exp" aria-expanded="${ORD.open.has(b.id)}" aria-label="ดูต้นฉบับกับรายการที่บอทอ่าน" title="ดูต้นฉบับ">${ORD.open.has(b.id)?'▴':'▾'}</button>${x.st==='snd'?'<button type="button" class="o-sent pri">🚚 ส่งแล้ว</button>':''}<button type="button" class="o-del" aria-label="${x.k!=='b'?'ลบบิลร่างนี้':'ยกเลิกบิลนี้'}">${x.k!=='b'?'ลบ':'ยกเลิก'}</button></div>${ORD.dlv===b.id?dlvPick(b):''}${ORD.open.has(b.id)?ordExp(x):''}`}).join('')
    :`<p class="empty">${ORD.mode==='todo'?'ไม่มีงานค้าง 🎉':ORD.mode==='uns'?'ไม่มีรายการที่บอทไม่แน่ใจ':ORD.mode==='chk'?'ตรวจครบแล้ว 🎉':ORD.mode==='prn'?'พิมพ์ครบแล้ว 🎉':ORD.mode==='dlv'?'ส่งของครบแล้ว 🎉':'ยังไม่มีบิลวันนี้'}</p>`)+(ORD.mode==='uns'&&rows.length?'<p class="small" style="margin-top:8px">ข้อความ/รูปจากกลุ่มที่บอทไม่แน่ใจว่าเป็นตั๋ว: ถ้าใช่ กดเปิดแล้วพิมพ์บิล ถ้าไม่ใช่ กด ลบ</p>':'')}
$('#ordTabs').addEventListener('click',e=>{const b=e.target.closest('[data-o]');if(b)ordMode(b.dataset.o)});
$('#ordQ').addEventListener('input',renderOrd);
$('#ordList').addEventListener('click',e=>{
  const ex=e.target.closest('.oexp');if(ex){if(e.target.tagName==='IMG')openViewer(e.target.src);else if(e.target.closest('.o-merge'))mergeInto(ex.dataset.k,ex.dataset.id);else if(e.target.closest('.o-open')){const r=ex.previousElementSibling;r&&r.click()}return}
  const all=e.target.closest('.sentall');if(all){const l=toDeliver();
    if(!all.dataset.sure){all.dataset.sure=1;all.textContent=`กดอีกครั้งเพื่อบันทึกว่าส่งแล้วทั้ง ${l.length} บิล`;setTimeout(()=>{if(all.isConnected)renderOrd()},4000);return}
    const f={deliveredAt:Date.now(),deliveredFixBy:store.user()?.name||''};for(const {b} of l){const i=bills.findIndex(x=>x.id===b.id);if(i>=0)bills[i]={...bills[i],...f};store.patchBill(b.id,f).catch(fail('บันทึกไม่สำเร็จ'))}
    renderBills();renderOrd();toast(`🚚 บันทึกว่าส่งแล้ว ${l.length} บิล`);return}
  const dp=e.target.closest('.dlvpick');if(dp){const n=e.target.closest('.dp-n');if(n)markSent(dp.dataset.id,n.dataset.n);else if(e.target.closest('.dp-ok'))markSent(dp.dataset.id,dp.querySelector('.dp-in').value);return}
  const r=e.target.closest('.orow');if(!r)return;
  if(e.target.closest('.o-sent')){e.stopPropagation();ORD.dlv=ORD.dlv===r.dataset.id?null:r.dataset.id;renderOrd();return}
  if(e.target.closest('.o-exp')){e.stopPropagation();const id=r.dataset.id;ORD.open.has(id)?ORD.open.delete(id):ORD.open.add(id);renderOrd();return}
  // ลบ (LINE draft) / ยกเลิก (bill): tap twice, the first tap only arms the button
  const del=e.target.closest('.o-del');if(del){e.stopPropagation();
    if(!del.dataset.sure){del.dataset.sure=1;del.classList.add('sure');del.textContent=r.dataset.k!=='b'?'กดอีกครั้งเพื่อลบ':'กดอีกครั้งเพื่อยกเลิก';setTimeout(()=>{if(del.isConnected){delete del.dataset.sure;del.classList.remove('sure');del.textContent=r.dataset.k!=='b'?'ลบ':'ยกเลิก'}},4000);return}
    if(r.dataset.k==='d'){const id=r.dataset.id;const b=inbox.find(x=>x.id===id);if(fromInbox===id){clearBill();renderItems()}
      dropOrder(id).then(()=>toast(`ลบบิลร่าง ${b&&b.customer||''} แล้ว`)).catch(fail('ลบไม่สำเร็จ'))}
    else if(r.dataset.k==='p'){const a=parkedList(),x=a.find(y=>y.id===r.dataset.id);parkedSave(a.filter(y=>y!==x));toast(x&&x.fromInbox&&inbox.some(parkedOfIs(x))?'ลบใบที่แก้ไว้แล้ว ออเดอร์เดิมจาก LINE ยังอยู่':'ลบแล้ว')}
    else if(r.dataset.k==='s'){clearBill();renderItems();renderOrd();toast('ลบแล้ว')}
    else{const b=bills.find(x=>x.id===r.dataset.id);if(b)setVoid(b,true)}
    return}
  if(r.dataset.k==='s'){show('bill');showItems()}else if(r.dataset.k==='p')unpark(r.dataset.id);else if(r.dataset.k==='d'){const b=inbox.find(x=>x.id===r.dataset.id);if(b)openDraft(b)}else{const b=bills.find(x=>x.id===r.dataset.id);if(b){openBill(b);showItems()}}});
$('#ordList').addEventListener('keydown',e=>{if(e.key!=='Enter')return;if(e.target.classList.contains('dp-in')){markSent(e.target.closest('.dlvpick').dataset.id,e.target.value);return}if(e.target.classList.contains('orow'))e.target.click()});

/* ---------- เช็กก่อนปิดร้าน: one page that says what is still open today, so nothing is forgotten ---------- */
let DAY=null;
/* ไลน์วันนี้ (src/lineday.js) */
const LDAY=initLineDay({$,esc,toast,store,dayKey,thDay,openViewer,isOn,openDraft,openBill:b=>{openBill(b);showItems()},needPrint,fail,inbox:()=>inbox,bills:()=>bills,line:()=>lineCfg,userName:()=>store.user()?.name||'',onChange:()=>{if(isOn('day'))renderDay()}});
async function loadDay(){DAY=null;renderDay();try{DAY=await loadRange(dayKey(Date.now()),Date.now()+864e5)}catch(e){console.warn(e)}renderDay()}
function dayBills(){const t0=dayKey(Date.now());const m=new Map();for(const b of [...(DAY||[]),...bills])if((b.created||b.date)>=t0)m.set(b.id,b);return live([...m.values()])}
function renderDay(){const el=$('#dayOut');if(!el||!isOn('day'))return;const l=dayBills(),{drafts,today}=ordRows();
  const sum=f=>l.filter(f).reduce((a,b)=>a+billTotal(b),0),np=l.filter(b=>noPrice(b)),prn=today.filter(x=>x.st==='prn'),snd=toDeliver(),un=l.filter(b=>b.unpaid),chk=checkBills(l,[...new Map([...CHK.list,...bills,...l].map(b=>[b.id,b])).values()]).bad;
  const names=(a,f)=>{const n=a.map(f).map(x=>x||'ไม่มีชื่อ');return n.slice(0,4).join(', ')+(n.length>4?` และอีก ${n.length-4}`:'')};
  const last=+STORE_CFG.lastBackupAt||+localStorage.getItem('fullBackupAt')||0,bk=!cloud||Date.now()-last<7*864e5;
  const ln=LDAY.summary();
  const rows=[
    ...(ln.on?[['ดูข้อความในไลน์ครบ ไม่มีตั๋วตกหล่น',ln.need||(ln.ready?0:'…'),ln.need?'ในไลน์ที่บอทไม่ได้ลง':ln.err?'จากไลน์ยังโหลดไม่ได้':'จากไลน์กำลังโหลด',ln.last,'line']]:[]),
    ['ตรวจออเดอร์ครบ',drafts.length,'ยังไม่ได้ตรวจ',names(drafts,x=>x.b.customer),'chk'],
    ['พิมพ์บิลครบ',prn.length,'ยังไม่พิมพ์',names(prn,x=>x.b.customer),'prn'],
    ['ใส่ราคาครบทุกบิล',np.length,'ยังไม่ใส่ราคา',names(np,b=>b.customer),'np'],
    ['ไม่มีบิลที่คูณเงินไม่ตรง',chk.length,'ยอดน่าสงสัย',names(chk,x=>x.b.customer),'chkp'],
    ['ส่งของครบ',snd.length,'ยังไม่บันทึกว่าส่ง',names(snd,x=>x.b.customer),'dlv'],
    ['เก็บเงินบิลวันนี้ครบ',un.length,`ยังไม่จ่าย รวม ${money(sum(b=>b.unpaid))} บาท`,names(un,b=>b.customer),'pay'],
    ['สำรองข้อมูลใน 7 วันนี้แล้ว',bk?0:1,'',last?'สำรองล่าสุด '+thDay(new Date(last)):'ยังไม่เคยสำรอง','bk']];
  const left=rows.filter(x=>x[1]).length;
  el.innerHTML=`<div class="paybig"><div class="kpi"><span>บิลวันนี้</span><b>${l.length} ใบ</b><span>รวม ${esc(money(sum(()=>true)))} บาท</span></div><div class="kpi"><span>รับเงินแล้ว</span><b>${esc(money(sum(b=>!b.unpaid)))}</b><span>ยังไม่จ่าย ${esc(money(sum(b=>b.unpaid)))} บาท</span></div></div>
   <p class="daysum ${left?'':'ok'}">${left?`เหลืออีก ${left} เรื่อง แตะเพื่อไปทำ`:'ครบทุกอย่างแล้ว ปิดร้านได้เลย 🎉'}</p>
   <div class="mlist daylist">${rows.map(([ok,n,bad,who,k])=>n?`<button type="button" data-day="${k}"><span class="dck no" aria-hidden="true">!</span><span class="mt"><b>${k==='bk'?'ยังไม่ได้สำรองข้อมูลสัปดาห์นี้':`${n} ${k==='line'?'ข้อความ':k==='chk'?'ออเดอร์':'บิล'} ${esc(bad)}`}</b><small>${esc(who)}</small></span><span aria-hidden="true">›</span></button>`:`<div class="dayok"><span class="dck" aria-hidden="true">✓</span><span class="mt"><b>${esc(ok)}</b>${k==='line'?`<small>${esc(who)}</small>`:''}</span></div>`).join('')}</div>`}
$('#dayOut')&&$('#dayOut').addEventListener('click',e=>{const b=e.target.closest('[data-day]');if(!b)return;const k=b.dataset.day;
  if(k==='line'){go('line');LDAY.showNeed()}else if(k==='chkp'){CHK.days=1;go('chk')}else if(k==='chk'||k==='prn'||k==='dlv'){go('ord');ordMode(k)}else if(k==='np'){PAY.mode='un';PAY.np=true;go('pay')}else if(k==='pay')go('pay');
  else{go('set');setTimeout(()=>$('#fullBox')?.scrollIntoView({block:'start',behavior:'smooth'}),150)}});
/* ตรวจยอดบิล (src/recheck.js): the app multiplies every saved bill again and lists only the ones that don't add up.
   The last 14 days are read so a line can also be compared with what the product sold for on other bills. */
const CHK={days:1,list:[],at:0,busy:false,err:false};
async function loadChk(){renderChk();if(CHK.busy)return;CHK.busy=true;CHK.err=false;renderChk();
  try{const from=dayKey(Date.now())-13*864e5,fresh=Date.now()-CHK.at<3e5;const l=await loadRange(fresh?dayKey(Date.now()):from,Date.now()+864e5,true);
    if(fresh){const m=new Map(CHK.list.map(b=>[b.id,b]));for(const b of l)m.set(b.id,b);CHK.list=[...m.values()]}else{CHK.list=l;CHK.at=Date.now()}}
  catch(e){console.warn(e);CHK.err=true}
  CHK.busy=false;renderChk()}
function renderChk(){const el=$('#chkOut');if(!el||!isOn('chk'))return;
  document.querySelectorAll('#chkTabs [data-c]').forEach(x=>x.setAttribute('aria-selected',+x.dataset.c===CHK.days?'true':'false'));
  if(CHK.busy&&!CHK.at){el.innerHTML='<p class="empty">กำลังตรวจทุกบิล…</p>';return}
  if(CHK.err){el.innerHTML='<p class="empty">โหลดบิลไม่ครบ เลยยังบอกไม่ได้ว่าถูกทุกใบไหม เช็กเน็ตแล้วลองใหม่</p><div class="acts"><button type="button" class="pri" data-chk="again">ลองใหม่</button></div>';return}
  const m=new Map(CHK.list.map(b=>[b.id,b]));for(const b of bills)m.set(b.id,b);const all=[...m.values()],from=dayKey(Date.now())-(CHK.days-1)*864e5;
  const r=checkBills(all.filter(b=>(b.created||b.date)>=from).sort((a,b)=>(b.created||b.date)-(a.created||a.date)),all);
  const head=b=>`<div class="who"><b>${esc(b.customer||'(ไม่มีชื่อลูกค้า)')}</b><div class="small">#${esc(b.doc)} · ${esc(thDate(new Date(b.date)))} · ${b.unpaid?'ยังไม่จ่าย':'จ่ายแล้ว'}</div></div>`;
  const pc=(i,e)=>`${esc(i.name)}: ${esc(i.qty)} ${esc(i.unit||'')} × ${esc(money(e))}`;
  const card=x=>{const b=x.b,d=x.diff;return `<div class="ckb" data-id="${esc(b.id)}"><div class="ckh">${head(b)}<span class="amt">${esc(money(billTotal(b)))}${d?`<small>${d>0?'เกิน':'ขาด'} ${esc(money(Math.abs(d)))}</small>`:''}</span></div>
    ${x.off.map(o=>`<p class="note odd">⚠️ ${pc(o.i,o.i.each)} = <b>${esc(money(o.calc))}</b> แต่ในบิลเป็น <b>${esc(money(o.i.price))}</b>${o.each?` (ถ้ายอดนี้ถูก ราคาต่อหน่วยต้องเป็น ${esc(money(o.each))})`:''}</p>`).join('')}
    ${x.odd.map(o=>`<p class="note odd">⚠️ ${pc(o.i,o.each)} ราคาต่างจากบิลอื่นมาก (บิลอื่นราว ${esc(money(o.usual))})</p>`).join('')}
    ${x.sum?`<p class="note odd">⚠️ ยอดรวมท้ายบิล${x.sum>0?'มากกว่า':'น้อยกว่า'}ผลบวกทุกบรรทัด ${esc(money(Math.abs(x.sum)))}</p>`:''}
    <div class="acts"><button type="button" class="pri" data-chk="open">เปิดบิลไปแก้</button><button type="button" data-chk="ok">ถูกอยู่แล้ว ไม่ต้องแก้</button></div></div>`};
  const bn=r.blind.reduce((a,x)=>a+x.blind.length,0);
  el.innerHTML=`<p class="daysum ${r.bad.length?'':'ok'}">${!r.n?'ยังไม่มีบิล':r.bad.length?`ตรวจแล้ว ${r.n} บิล มี ${r.bad.length} บิลที่ต้องดู`:`ตรวจแล้ว ${r.n} บิล ไม่เจอยอดผิด`}</p>
    ${r.bad.length?'<p class="small">เกิน/ขาด คิดจากราคาต่อหน่วยในบิล ถ้าราคาต่อหน่วยผิดเอง ยอดอาจถูกอยู่แล้ว ให้เทียบกับตั๋ว</p>':''}
    ${r.bad.map(card).join('')}
    ${bn?`<details class="hmore ckblind"><summary>ตรวจด้วยการคูณไม่ได้ ${bn} รายการ (มีแต่ยอดรวม ไม่มีราคาต่อหน่วย)</summary>${r.blind.map(x=>`<div class="ckb" data-id="${esc(x.b.id)}"><div class="ckh">${head(x.b)}<button type="button" data-chk="open">เปิดบิล</button></div>${x.blind.map(o=>`<div class="l"><span>${esc(o.i.qty)} ${esc(o.i.unit||'')} · ${esc(o.i.name)}</span><span>${esc(money(o.i.price))}${+o.i.qty>1?` <small>(ตกหน่วยละ ${esc(money(o.each))})</small>`:''}</span></div>`).join('')}</div>`).join('')}</details>`:''}`}
$('#v-chk').addEventListener('click',e=>{const t=e.target.closest('[data-c]');if(t){CHK.days=+t.dataset.c;renderChk();return}
  const k=e.target.closest('[data-chk]');if(!k)return;if(k.dataset.chk==='again'){loadChk();return}
  const id=k.closest('.ckb').dataset.id,b=bills.find(x=>x.id===id)||CHK.list.find(x=>x.id===id);if(!b)return;
  if(k.dataset.chk==='open'){openBill(b);showItems();return}
  const f={chkOk:billTotal(b),chkBy:store.user()?.name||''};for(const L of [bills,CHK.list]){const i=L.findIndex(x=>x.id===id);if(i>=0)L[i]={...L[i],...f}}
  store.patchBill(id,f).catch(fail('บันทึกไม่สำเร็จ'));renderChk()});
function renderLine(){const u=lineCfg.users||{};const ids=Object.keys(u);
  const live=lineCfg.pairCode&&lineCfg.pairUntil>Date.now();
  $('#lineCode').innerHTML=live?`ส่งข้อความนี้ในแชท LINE ของบอท: <b style="font-size:22px">เชื่อม ${esc(lineCfg.pairCode)}</b> <span class="small">(ใช้ได้ 15 นาที)</span>`:'';
  $('#lineUsers').innerHTML=ids.length?ids.map(k=>`<div class="b" data-k="${esc(k)}"><div><b>${esc(u[k].name||'LINE')}</b></div><button class="l-del">เอาออก</button></div>`).join(''):'<p class="small">ยังไม่มีใครเชื่อม LINE</p>'}
$('#linePair').onclick=async()=>{const code=String(Math.floor(100000+Math.random()*900000));
  await store.saveLine({pairCode:code,pairUntil:Date.now()+15*60000}).then(()=>toast('สร้างรหัสแล้ว')).catch(()=>toast('สร้างรหัสไม่สำเร็จ'))};
$('#lineUsers').addEventListener('click',e=>{if(!e.target.classList.contains('l-del'))return;const b=e.target;if(!b.dataset.sure){b.dataset.sure=1;b.textContent='ยืนยันเอาออก';return}
  store.removeLineUser(b.closest('.b').dataset.k).then(()=>toast('เอาออกแล้ว')).catch(()=>toast('เอาออกไม่สำเร็จ'))});

/* ---------- ซื้อเข้า: supplier bills (photo → AI → check → save), goods go into stock, costs feed กำไรขาดทุน ---------- */
const BUY_CATS=['ค่าน้ำมัน','ค่าไฟ','ค่าน้ำ','ค่าแรง','ค่าเช่า','ค่าซ่อม','ค่าขนส่ง','อื่นๆ'];
let BUY={list:[],mon:'',form:null,img:null,tab:'list'};
const pById=id=>products.find(p=>p.id===id);
/* How many of the product's smallest unit are in one `u` (from the old program's unit table). null = unknown unit. */
function pUnitN(p,u){if(!p)return null;u=String(u||'').trim();if(!u)return 1;if(p.sunit&&u===p.sunit)return 1;
  const x=(p.units||[]).find(x=>x.u===u);if(x&&+x.n>0)return +x.n;if(!(p.units||[]).length&&(!p.unit||u===p.unit))return 1;return null}
const monStart=m=>{const [y,mo]=m.split('-').map(Number);return new Date(y,mo-1,1).getTime()};
const monEnd=m=>{const [y,mo]=m.split('-').map(Number);return new Date(y,mo,1).getTime()};
const curMon=()=>ymd(new Date()).slice(0,7);
async function loadBuy(){const m=$('#buyMon').value||curMon();$('#buyMon').value=m;BUY.mon=m;$('#buyList').innerHTML='<p class="small">กำลังโหลด…</p>';
  try{BUY.list=await store.loadPurchases(monStart(m),monEnd(m))}catch(e){console.error(e);$('#buyList').innerHTML='<p class="small">โหลดไม่ได้ ('+esc(e.code||e.message||'')+')</p>';return}
  renderBuy()}
function renderBuy(){const l=[...BUY.list].sort((a,b)=>b.date-a.date);const g=l.filter(x=>x.kind!=='expense'),e=l.filter(x=>x.kind==='expense');const sum=a=>a.reduce((t,x)=>t+(+x.total||0),0);
  $('#buySum').innerHTML=l.length?`<div class="paybig"><div class="kpi"><span>จ่ายออกเดือนนี้</span><b>${esc(money(sum(l)))}</b><span>บาท · ซื้อสินค้า ${esc(money(sum(g)))} · ค่าใช้จ่าย ${esc(money(sum(e)))}</span></div></div>`:'';
  $('#buyList').innerHTML=l.length?l.map(x=>`<div class="buyrow" data-id="${esc(x.id)}" role="button" tabindex="0"><div class="who"><b>${esc(x.vendor||'(ไม่มีชื่อร้าน)')}</b><span>${esc(thDay(new Date(x.date)))}${x.docNo?' · #'+esc(x.docNo):''} · ${x.kind==='expense'?esc(x.cat||'ค่าใช้จ่าย'):`${(x.items||[]).length} รายการ`}${x.note?' · '+esc(x.note):''}</span></div><em>${esc(money(+x.total||0))}</em></div>`).join('')
    :'<p class="empty">ยังไม่มีบิลซื้อเข้าในเดือนนี้</p>'}
function buyRowHtml(it,i){const p=it.pid?pById(it.pid):null;const bad=!p&&!!it.name;
  return `<div class="brow${bad?' bad':''}${rowOff(it)?' off':''}" data-i="${i}"><input class="b-name" list="plist" value="${esc(it.name)}" placeholder="สินค้า" aria-label="สินค้า"><input class="b-qty" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.qty)}" aria-label="จำนวน"><select class="b-unit" aria-label="หน่วย">${unitOpts(it.unit)}</select><input class="b-each" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.each)}" placeholder="ราคา/หน่วย" aria-label="ราคาต่อหน่วย"><input class="b-tot" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.total)}" placeholder="รวม" aria-label="รวม"><button type="button" class="del b-del" aria-label="ลบบรรทัด">×</button></div>`}
function renderBuyForm(){const f=BUY.form,box=$('#buyForm');if(!f){box.hidden=true;box.innerHTML='';return}box.hidden=false;refreshDatalist();
  const vend=[...new Set(BUY.list.map(x=>x.vendor).filter(Boolean))];
  const bad=f.items.filter(i=>!i.pid&&i.name).length;const bags=f.bags||[],types=f.kind==='expense'?[]:bagTypes(products);
  box.innerHTML=`<b>${f.id&&BUY.list.some(x=>x.id===f.id)?'แก้บิลซื้อเข้า':'บิลซื้อเข้าใหม่'}</b>
   ${BUY.img?`<img class="bimg" src="data:image/jpeg;base64,${BUY.img}" alt="รูปบิล แตะเพื่อดูเต็มจอ">`:f.hasImg?'<button type="button" class="b-showimg">ดูรูปบิล</button>':''}
   <div class="bf2"><div><label>วันที่</label><input id="bDate" type="date" value="${esc(ymd(new Date(f.date)))}"></div><div><label>ร้านที่ซื้อ</label><input id="bVendor" list="bVendors" value="${esc(f.vendor)}" placeholder="เช่น แม็คโคร"><datalist id="bVendors">${vend.map(v=>`<option value="${esc(v)}">`).join('')}</datalist></div>
   <div><label>เลขที่บิล</label><input id="bDoc" value="${esc(f.docNo)}"></div><div><label>ประเภท</label><select id="bKind"><option value="goods"${f.kind!=='expense'?' selected':''}>ซื้อสินค้ามาขาย</option><option value="expense"${f.kind==='expense'?' selected':''}>ค่าใช้จ่าย</option></select></div>
   ${f.kind==='expense'?`<div><label>หมวด</label><select id="bCat">${BUY_CATS.map(c=>`<option${c===f.cat?' selected':''}>${esc(c)}</option>`).join('')}</select></div>`:''}</div>
   ${f.kind==='expense'?'':`${bags.map((g,i)=>bagCardHtml(g,i,types,esc,money)).join('')}<div class="bhead brow"${f.items.length?'':' hidden'}><span>สินค้า</span><span>จำนวน</span><span>หน่วย</span><span>ราคา/หน่วย</span><span>รวม</span><span></span></div><div id="bRows">${f.items.map(buyRowHtml).join('')}</div>
   <div class="acts"><button type="button" id="bAddRow">+ เพิ่มบรรทัด</button>${types.length?'<button type="button" id="bAddBag">+ ถุงหลายขนาด</button>':''}${bad?`<span class="bnote" style="color:var(--pkink)">ยังไม่รู้จักสินค้า ${bad} บรรทัด (สีแดง) พิมพ์หรือเลือกชื่อให้ตรง ไม่งั้นจะไม่เข้าสต็อก/ต้นทุน</span>`:''}</div>`}
   <div class="bf2"><div><label>ยอดรวมทั้งบิล (บาท)</label><input id="bTotal" type="number" inputmode="decimal" min="0" step="any" value="${esc(f.total)}" placeholder="${f.kind==='expense'?'':esc(money(buySum(f)))}"></div><div><label>หมายเหตุ</label><input id="bNote" value="${esc(f.note)}"></div></div>
   ${f.kind==='expense'?'':`<p id="bSumChk"></p>`}
   <div class="acts"><button class="pri" id="bSave">บันทึก</button><button id="bCancel">ปิด</button>${f.id&&BUY.list.some(x=>x.id===f.id)?'<button id="bDel" class="h-void">ลบบิลนี้</button>':''}</div>`;buySumChk()}
/* every line of the form, with the bag cards opened into one line per size */
const buyLines=f=>[...(f.bags||[]).flatMap(g=>bagItems(g,bagTypes(products))),...f.items];
const buySum=f=>Math.round(buyLines(f).reduce((a,i)=>a+(+i.total||0),0)*100)/100;
/* all lines together against the total written on the bill */
function buySumChk(){const f=BUY.form,el=$('#bSumChk');if(!f||!el)return;const s=buySum(f),t=$('#bTotal').value===''?0:+$('#bTotal').value;$('#bTotal').placeholder=money(s);
  const d=Math.round((s-t)*100)/100;el.className=!t||!s?'':Math.abs(d)<=1?'ok':'no';el.textContent=!s?'':!t?`รวมทุกบรรทัด ${money(s)} บาท`:Math.abs(d)<=1?`✓ รวมทุกบรรทัดได้ ${money(s)} บาท ตรงกับยอดในบิล`:`⚠️ รวมทุกบรรทัดได้ ${money(s)} บาท ${d>0?'มากกว่า':'น้อยกว่า'}ยอดในบิล ${money(Math.abs(d))} บาท`}
function newBuy(o={}){BUY.form={id:uid(),date:Date.now(),vendor:'',docNo:'',kind:'goods',cat:'',items:[],total:'',note:'',...o};if(BUY.form.kind!=='expense'&&!BUY.form.items.length&&!(BUY.form.bags||[]).length)BUY.form.items.push({name:'',pid:null,qty:1,unit:'ลัง',each:'',total:''});renderBuyForm();$('#buyForm').scrollIntoView({behavior:'smooth',block:'start'})}
function buyMatch(name,unit){const mt=name?match(name):null;const p=mt&&mt.s>=.6?mt.p:null;return p?{pid:p.id,name:p.name,unit:unit||p.unit||'ลัง'}:{pid:null,name,unit:unit||'ลัง'}}
function readBuyForm(){const f=BUY.form;if(!f||$('#buyForm').hidden)return;const d=$('#bDate').value;if(d)f.date=parseDay(d).getTime()+12*36e5;f.vendor=$('#bVendor').value.trim();f.docNo=$('#bDoc').value.trim();f.kind=$('#bKind').value;f.cat=$('#bCat')?$('#bCat').value:'';
  f.total=$('#bTotal').value===''?'':+$('#bTotal').value;f.note=$('#bNote').value.trim()}
$('#buyForm').addEventListener('input',e=>{const f=BUY.form;if(!f)return;if(e.target.id==='bTotal'){buySumChk();return}
  const bc=e.target.closest('.bag');if(bc){if(e.target.classList.contains('bg-type'))return;const g=f.bags[+bc.dataset.g];if(bagEdit(g,e.target)){const st=bagStatus(g,bagTypes(products),money),el=bc.querySelector('.bagst');el.className='bagst '+st.cls;el.textContent=st.text;buySumChk()}return}
  const r=e.target.closest('.brow[data-i]');if(!r)return;const it=f.items[+r.dataset.i];const c=e.target.classList;
  if(c.contains('b-qty')||c.contains('b-each')){it.qty=+r.querySelector('.b-qty').value||0;it.each=r.querySelector('.b-each').value===''?'':+r.querySelector('.b-each').value;if(it.each!==''){it.total=Math.round(it.each*it.qty*100)/100;r.querySelector('.b-tot').value=it.total}}
  else if(c.contains('b-tot')){it.total=e.target.value===''?'':+e.target.value;if(it.total!==''&&+it.qty>0){it.each=Math.round(it.total/it.qty*100)/100;r.querySelector('.b-each').value=it.each}}
  if(!c.contains('b-name')){r.classList.toggle('off',!!rowOff(it));buySumChk()}});
$('#buyForm').addEventListener('change',e=>{const f=BUY.form;if(!f)return;const c=e.target.classList;
  if(e.target.id==='bKind'){readBuyForm();if(f.kind==='expense'&&!f.cat)f.cat=BUY_CATS[0];if(f.kind!=='expense'&&!f.items.length)f.items.push({name:'',pid:null,qty:1,unit:'ลัง',each:'',total:''});renderBuyForm();return}
  if(c.contains('bg-type')){readBuyForm();bagEdit(f.bags[+e.target.closest('.bag').dataset.g],e.target);renderBuyForm();return}
  const r=e.target.closest('.brow[data-i]');if(!r)return;const it=f.items[+r.dataset.i];
  if(c.contains('b-name')){readBuyForm();const v=e.target.value.trim();const ex=products.find(p=>p.name===v);Object.assign(it,ex?{pid:ex.id,name:ex.name,unit:it.unit||ex.unit}:buyMatch(v,it.unit));renderBuyForm()}
  else if(c.contains('b-unit'))it.unit=e.target.value});
$('#buyForm').addEventListener('click',async e=>{const f=BUY.form;if(!f)return;const t=e.target;
  if(t.classList.contains('bimg')){openViewer(t.src);return}
  if(t.classList.contains('b-del')){readBuyForm();f.items.splice(+t.closest('.brow').dataset.i,1);renderBuyForm();return}
  if(t.classList.contains('bg-del')){readBuyForm();f.bags.splice(+t.closest('.bag').dataset.g,1);renderBuyForm();return}
  if(t.id==='bAddBag'){readBuyForm();f.items=f.items.filter(i=>i.name||i.total!=='');(f.bags=f.bags||[]).push(newBag());renderBuyForm();const l=document.querySelectorAll('#buyForm .bag');l[l.length-1].querySelector('select').focus();return}
  if(t.id==='bAddRow'){readBuyForm();f.items.push({name:'',pid:null,qty:1,unit:'ลัง',each:'',total:''});renderBuyForm();const rs=document.querySelectorAll('#bRows .b-name');rs[rs.length-1]&&rs[rs.length-1].focus();return}
  if(t.classList.contains('b-showimg')){try{BUY.img=await store.getPurchaseImg(f.id);renderBuyForm()}catch{toast('เปิดรูปไม่ได้')}return}
  if(t.id==='bCancel'){BUY.form=null;BUY.img=null;renderBuyForm();return}
  if(t.id==='bDel'){if(!t.dataset.sure){t.dataset.sure=1;t.textContent='กดอีกครั้งเพื่อลบ';return}
    try{await store.deletePurchase(f.id);for(const k of f.stockIds||[])await store.removeStockIn(k).catch(()=>{});BUY.list=BUY.list.filter(x=>x.id!==f.id);BUY.form=null;BUY.img=null;renderBuyForm();renderBuy();toast('ลบแล้ว')}catch(err){fail('ลบไม่สำเร็จ')(err)}return}
  if(t.id==='bSave')saveBuy()});
async function saveBuy(){readBuyForm();const f=BUY.form;const btn=$('#bSave');
  const items=f.kind==='expense'?[]:buyLines(f).filter(i=>i.name&&(+i.qty>0));
  const total=f.total!==''?+f.total:buySum({items});if(!(total>0)){toast('ใส่ยอดเงินก่อน');return}
  // a card that doesn't fit the bill goes into stock and cost wrong: say so once, a second press saves it anyway
  const odd=f.kind==='expense'?[]:(f.bags||[]).flatMap(g=>bagIssues(g,bagTypes(products))),key=odd.join('|');
  if(odd.length&&f.sure!==key){f.sure=key;toast('ถุงยังไม่ลงตัว: '+odd[0]+(odd.length>1?` และอีก ${odd.length-1} จุด`:'')+' ถ้าถูกแล้วกดบันทึกอีกครั้ง',6000);return}
  btn.disabled=true;
  try{const old=BUY.list.find(x=>x.id===f.id);
    // stock: one "ของเข้า" record per line for products whose stock is tracked (amount in the stock's main unit)
    for(const k of (old&&old.stockIds)||[])await store.removeStockIn(k).catch(()=>{});
    const stockIds=[];let inStock=0;
    // counted on the same day as this bill: only the shop knows if these goods were already in that count
    const same=items.filter(i=>i.pid&&stockCfg[i.pid]&&dayKey(+stockCfg[i.pid].baseAt)===dayKey(f.date));
    const after=!same.length||confirm(`${same.slice(0,5).map(i=>i.name).join(', ')}${same.length>5?' และอีก '+(same.length-5)+' ตัว':''} นับสต็อกไปแล้วในวันเดียวกับบิลนี้\n\nของบิลนี้มาหลังจากนับใช่ไหม?\nตกลง = มาหลังนับ บวกเพิ่มในสต็อก\nยกเลิก = นับรวมไปแล้ว ไม่บวกซ้ำ`);
    if(store.addStockIn)for(const [n,i] of items.entries()){const s=i.pid&&stockCfg[i.pid];if(!s)continue;let fac=unitFactor(s,i.unit);
      if(fac==null){const p=pById(i.pid),a=pUnitN(p,i.unit),b=pUnitN(p,s.unit);if(a&&b)fac=a/b}if(fac==null)continue;
      const id='buy_'+f.id+'_'+n;await store.addStockIn({id,pid:i.pid,qty:Math.round(+i.qty*fac*1000)/1000,at:same.includes(i)?+s.baseAt+(after?1:-1):Math.min(f.date,Date.now()),by:store.user()?.name||'',buy:f.id});stockIds.push(id);inStock++}
    const rec={id:f.id,date:f.date,vendor:f.vendor,docNo:f.docNo,kind:f.kind,cat:f.kind==='expense'?(f.cat||'อื่นๆ'):'ซื้อสินค้า',total,note:f.note,items:items.map(i=>({pid:i.pid||null,name:i.name,qty:+i.qty,unit:i.unit,each:i.each===''?'':+i.each,total:i.total===''?'':+i.total})),stockIds,hasImg:!!(BUY.img||f.hasImg),by:store.user()?.name||'',at:(old&&old.at)||Date.now()};
    if(BUY.img&&!f.hasImg)await store.savePurchaseImg(f.id,BUY.img).catch(e=>console.warn('img',e));
    await store.savePurchase(rec);
    const m=ymd(new Date(rec.date)).slice(0,7);if(m===BUY.mon){BUY.list=BUY.list.filter(x=>x.id!==rec.id);BUY.list.push(rec)}
    BUY.form=null;BUY.img=null;renderBuyForm();renderBuy();COST=null;
    toast(`บันทึกแล้ว ${money(total)} บาท`+(inStock?` · เข้าสต็อก ${inStock} รายการ`:''),4000)}
  catch(err){fail('บันทึกไม่สำเร็จ')(err)}finally{if(btn.isConnected)btn.disabled=false}}
$('#buyNew').onclick=()=>{BUY.img=null;newBuy()};
$('#buyMon').addEventListener('change',loadBuy);
$('#buyList').addEventListener('click',e=>{const r=e.target.closest('.buyrow');if(!r)return;const x=BUY.list.find(b=>b.id===r.dataset.id);if(!x)return;BUY.img=null;
  BUY.form={...x,items:(x.items||[]).map(i=>({...i})),total:x.total};renderBuyForm();$('#buyForm').scrollIntoView({behavior:'smooth',block:'start'})});
$('#buyList').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.closest('.buyrow'))e.target.click()});
$('#buyPhoto').onchange=async e=>{const file=e.target.files&&e.target.files[0];e.target.value='';if(!file)return;
  const lb=$('#buyPhotoBtn');const old=lb.firstChild.textContent;lb.style.pointerEvents='none';lb.style.opacity=.6;lb.firstChild.textContent='AI กำลังอ่านบิล… ';
  let img,big;try{img=await shrinkImage(file,1600);big=await shrinkImage(file,2400)}catch{toast('เปิดรูปไม่ได้');lb.firstChild.textContent=old;lb.style.pointerEvents='';lb.style.opacity='';return}
  let r=null;
  const types=bagTypes(products);
  const ask=async check=>{const tok=await store.idToken();const res=await fetch(lineCfg.botUrl+'/api/read',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({image:big,buy:true,bags:bagHint(types),check}),signal:AbortSignal.timeout(45000)});
    const j=await res.json().catch(()=>({}));if(!res.ok)throw new Error(j.error||('bot '+res.status));return j};
  if(botReady()){try{r=await ask();
    // bag bills carry their own checks (ลูก per size, โล x price, total): when something doesn't fit, look at the photo once more and keep the better reading
    const odd=(r.items||[]).some(i=>i.bag)?readingIssues(r.items,r.total):[];
    if(odd.length){lb.firstChild.textContent='กำลังอ่านซ้ำตรงที่บวกไม่ลงตัว… ';const r2=await ask(odd.slice(0,12).join('\n')).catch(e=>{console.warn(e);return null});if(r2&&(r2.items||[]).length>=r.items.length&&readingIssues(r2.items,r2.total).length<odd.length)r=r2}
   }catch(err){console.error(err);toast('AI อ่านบิลไม่สำเร็จ ('+String(err.message||err).slice(0,60)+') กรอกเองได้ รูปเก็บไว้ให้แล้ว',6000)}}
  else toast('AI อ่านรูปต้องใช้บอท LINE ตอนนี้กรอกเองไปก่อน รูปเก็บไว้ให้แล้ว',5000);
  lb.firstChild.textContent=old;lb.style.pointerEvents='';lb.style.opacity='';
  BUY.img=img;const d=r&&/^\d{4}-\d{2}-\d{2}$/.test(r.date||'')?parseDay(r.date).getTime()+12*36e5:Date.now();
  const rows=((r&&r.items)||[]).map(i=>readRow(i,types,learned()));
  newBuy(r?{bags:rows.filter(x=>x.bag).map(x=>x.bag),date:Math.abs(d-Date.now())<400*864e5?d:Date.now(),vendor:r.vendor||'',docNo:r.docNo||'',kind:r.kind==='expense'?'expense':'goods',cat:r.kind==='expense'?(BUY_CATS.includes(r.cat)?r.cat:'อื่นๆ'):'',total:+r.total>0?+r.total:'',note:r.note||'',
    items:rows.filter(x=>x.item).map(x=>x.item).map(i=>({...(i.pid?{pid:i.pid,name:i.pname,unit:i.unit||'ลูก'}:buyMatch(i.name,i.unit)),qty:+i.qty||1,each:+i.each>0?+i.each:(+i.total>0&&+i.qty>0?Math.round(i.total/i.qty*100)/100:''),total:+i.total>0?+i.total:(+i.each>0?Math.round(i.each*(+i.qty||1)*100)/100:'')}))}:{});
  if(r){const all=buyLines(BUY.form),bad=all.filter(i=>!i.pid).length,odd=BUY.form.bags.filter(g=>bagIssues(g,types).length).length;toast(`อ่านแล้ว ${all.length} รายการ`+(bad?` · ไม่รู้จัก ${bad} รายการ (สีแดง)`:'')+(odd?` · บวกไม่ลงตัว ${odd} ชุด`:'')+(r.weak?' · AI ตัวสำรองอ่าน ดูให้ละเอียดหน่อย':'')+' ตรวจก่อนบันทึก',6000)}};
document.querySelectorAll('#buyTabs [data-b]').forEach(b=>b.onclick=()=>{BUY.tab=b.dataset.b;document.querySelectorAll('#buyTabs [data-b]').forEach(x=>x.setAttribute('aria-selected',String(x===b)));
  $('#buyListV').hidden=BUY.tab!=='list';$('#buyPLV').hidden=BUY.tab!=='pl';if(BUY.tab==='pl')runPL()});
/* ---------- กำไรขาดทุน (rough, per month): sales − cost of what was sold − expenses ---------- */
let COST=null;
async function costMap(){if(COST)return COST;const l=await store.loadPurchases(Date.now()-400*864e5,Date.now()+864e5);const m=new Map();
  for(const x of l.sort((a,b)=>a.date-b.date)){if(x.kind==='expense')continue;for(const i of x.items||[]){if(!i.pid)continue;const p=pById(i.pid);const n=pUnitN(p,i.unit);const each=+i.each>0?+i.each:(+i.total>0&&+i.qty>0?i.total/i.qty:0);if(n&&each>0)m.set(i.pid,{c:each/n,at:x.date})}}
  return COST=m}
async function runPL(){const m=$('#plMon').value||curMon();$('#plMon').value=m;const out=$('#plOut');out.innerHTML='<p class="small">กำลังคำนวณ…</p>';
  try{const [bl,pl,cost]=await Promise.all([loadRange(monStart(m),monEnd(m)),store.loadPurchases(monStart(m),monEnd(m)),costMap()]);
    let sales=0,cogs=0,known=0;const miss=new Map();
    for(const b of bl){sales+=billTotal(b);for(const i of b.items||[]){const amt=+i.price||0;const c=i.pid&&cost.get(i.pid);const n=c&&pUnitN(pById(i.pid),i.unit);
      if(c&&n){cogs+=c.c*n*(+i.qty||0);known+=amt}else if(amt>0){const k=i.name||'?';miss.set(k,(miss.get(k)||0)+amt)}}}
    const goods=pl.filter(x=>x.kind!=='expense').reduce((a,x)=>a+(+x.total||0),0);const ex=new Map();for(const x of pl.filter(x=>x.kind==='expense'))ex.set(x.cat||'อื่นๆ',(ex.get(x.cat||'อื่นๆ')||0)+(+x.total||0));
    const exT=[...ex.values()].reduce((a,b)=>a+b,0);const cov=sales?known/sales:0;const gross=known-cogs;const net=gross-exT;
    const R=(k,v,cl='')=>`<div class="r ${cl}${v<0?' neg':''}"><span>${k}</span><em>${esc(money(v))}</em></div>`;
    out.innerHTML=`${cov<.8?`<p class="bnote" style="color:#8a4b00;background:#fff4e5;border:1px solid #f0b46a;border-radius:10px;padding:8px 12px">⚠ รู้ต้นทุนแค่ ${Math.round(cov*100)}% ของยอดขาย กำไรข้างล่างนับเฉพาะส่วนนั้น ลงบิลซื้อเข้าให้ครบก่อน ตัวเลขถึงจะใช้ได้</p>`:''}<div class="pl">${R('ยอดขาย (ไม่นับบิลที่ยกเลิก)',sales,'t')}
      ${R('ยอดขายที่รู้ต้นทุน',known,'sub')}${R('ต้นทุนของที่ขาย (จากบิลซื้อเข้า)',-cogs,'sub')}${R('กำไรขั้นต้น (เฉพาะสินค้าที่รู้ต้นทุน)',gross,'t')}
      ${[...ex.entries()].map(([k,v])=>R(k,-v,'sub')).join('')}${R('ค่าใช้จ่ายรวม',-exT)}${R('กำไรสุทธิโดยประมาณ',net,'t')}
      ${R('ซื้อสินค้าเข้าเดือนนี้ (เงินที่จ่ายออก)',goods,'sub')}</div>
      <p class="small">รู้ต้นทุนแล้ว ${Math.round(cov*100)}% ของยอดขาย${cov<.95?' ยิ่งลงบิลซื้อเข้าครบ ตัวเลขยิ่งตรง':''} · ต้นทุนใช้ราคาซื้อล่าสุดของแต่ละสินค้า (ไม่เกิน 13 เดือน) เป็นตัวเลขคร่าวๆ ไว้ดูแนวโน้ม ไม่ใช่งบที่ใช้ยื่นภาษี</p>
      ${miss.size?`<details class="more"><summary>สินค้าขายดีที่ยังไม่รู้ต้นทุน (${miss.size})</summary><div class="clist">${[...miss.entries()].sort((a,b)=>b[1]-a[1]).slice(0,30).map(([k,v])=>`<div class="crow"><span style="flex:1">${esc(k)}</span><em>${esc(money(v))}</em></div>`).join('')}</div></details>`:''}`}
  catch(e){console.error(e);out.innerHTML='<p class="small">คำนวณไม่ได้ ('+esc(e.code||e.message||'')+')</p>'}}
$('#plMon').addEventListener('change',runPL);
/* ---------- reset test data (owner only; backup file first) ---------- */
const OWNER_UID='0ih9Gp5pqPdz1uKCPAFHueytriA3';
const canReset=()=>{const u=store.user&&store.user();return !cloud||(store.myUid&&store.myUid()===OWNER_UID)||!!(u&&u.name&&u.name!=='linebot')};
let BK=null;
function showReset(){$('#resetBox').hidden=!canReset();if(!BK)BK=initBackup({$,toast,esc,fmtN,fmtMB,billRows,csvCell,canRestore:canReset,version:'web '+(document.querySelector('meta[name=app-version]')?.content||'')});BK.showBox()}
$('#rsWord').addEventListener('input',()=>{$('#rsGo').disabled=$('#rsWord').value.trim()!=='ลบ'});
$('#rsGo').onclick=async()=>{if($('#rsWord').value.trim()!=='ลบ')return;
  const opt={prices:$('#rsPrices').checked,clips:$('#rsClips').checked,stock:$('#rsStock').checked},msg=$('#rsMsg');$('#rsGo').disabled=true;
  try{msg.textContent='กำลังสำรองข้อมูล…';const bk=await store.backupData();
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(bk)],{type:'application/json'}));a.download=`chokchu-backup-${new Date().toISOString().slice(0,10)}.json`;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1500);
    msg.textContent='กำลังลบ…';await store.resetData(opt,(n)=>{msg.textContent='กำลังลบ… '+n+' รายการ'});
    try{localStorage.removeItem('draftBill')}catch{}
    msg.textContent='ล้างเสร็จแล้ว เริ่มเลขบิลที่ 1 · กำลังโหลดใหม่';setTimeout(()=>location.reload(),1500)}
  catch(e){console.error(e);msg.textContent='ล้างไม่สำเร็จ: '+(e.message||e);$('#rsGo').disabled=false}};
/* ---------- users ---------- */
let members=[];
function renderMembers(){const me=store.myUid&&store.myUid();
  $('#mList').innerHTML=members.sort((a,b)=>String(a.name).localeCompare(String(b.name),'th')).map(m=>`<div class="b" data-uid="${esc(m.uid)}"><div><b>${esc(m.name)}</b>${m.uid===me?' <span class="small">(คุณ)</span>':''}</div>${m.uid===me?'':'<button class="m-del">เอาออก</button>'}</div>`).join('')}
$('#mList').addEventListener('click',async e=>{if(!e.target.classList.contains('m-del'))return;const b=e.target;
  if(!b.dataset.sure){b.dataset.sure=1;b.textContent='ยืนยันเอาออก';return}
  await store.removeMember(b.closest('.b').dataset.uid).then(()=>toast('เอาออกแล้ว คนนี้จะเข้าแอปไม่ได้อีก')).catch(()=>toast('เอาออกไม่สำเร็จ'))});
$('#mAdd').onclick=async()=>{const n=$('#mName').value.trim(),p=$('#mPass').value;
  if(!n){toast('ใส่ชื่อผู้ใช้ก่อน');return}if(p.length<6){toast('รหัสผ่านต้องมีอย่างน้อย 6 ตัว');return}
  if(members.some(m=>String(m.name).toLowerCase()===n.toLowerCase())){toast('มีชื่อนี้แล้ว');return}
  $('#mAdd').disabled=true;
  try{await store.addMember(n,p);$('#mName').value='';$('#mPass').value='';toast('เพิ่มแล้ว: '+n+' เข้าแอปด้วยชื่อนี้ได้เลย',4000)}
  catch(err){const c=err&&err.code||'';toast(c.includes('email-already-in-use')?'มีชื่อนี้แล้ว':c.includes('weak-password')?'รหัสผ่านง่ายเกินไป':'เพิ่มไม่สำเร็จ ('+c+')',4000)}
  $('#mAdd').disabled=false};
store.onAuth(u=>{
  $('#login').hidden=!!u&&u.member!==false;
  if(u&&u.member===false){$('#lErr').textContent='บัญชีนี้ยังไม่ได้รับอนุญาต ให้คนที่ใช้แอปอยู่แล้วเพิ่มชื่อให้ในหน้าตั้งค่า';store.logout();return}
  if(!u){$('#who').style.visibility='hidden';return}
  $('#whoName').textContent='ผู้ใช้: '+u.name;showReset();$('#who').style.visibility='visible';$('#logout').hidden=!cloud;
  startData()});
$('#loginForm').addEventListener('submit',async e=>{e.preventDefault();$('#lErr').textContent='กำลังเข้าใช้…';
  try{await store.login($('#lUser').value,$('#lPass').value);$('#lErr').textContent=''}catch(err){$('#lErr').textContent='ชื่อผู้ใช้หรือรหัสผ่านไม่ถูก'}});
$('#logout').onclick=async()=>{await store.logout();location.reload()};
/* install as an app */
let deferred=null;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;$('#install').hidden=false});
$('#install').onclick=async()=>{if(!deferred)return;deferred.prompt();await deferred.userChoice;deferred=null;$('#install').hidden=true};
/* Updates show by themselves: check for a new version when the app opens or comes back to the front, and reload once when it takes over (not while a bill is being typed). */
if('serviceWorker' in navigator&&location.protocol!=='file:'){const had=!!navigator.serviceWorker.controller;let reloaded=false;
  navigator.serviceWorker.register('sw.js',{updateViaCache:'none'}).then(reg=>{const chk=()=>reg.update().catch(()=>{});setInterval(chk,30*60e3);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')chk()})}).catch(()=>{});
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!had||reloaded)return;const go=()=>{if(reloaded)return;if(items.length||reading||recording||dual||BUY.form||$('#txt').value.trim()||/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')&&document.activeElement.id!=='txt'){setTimeout(go,5000);return}reloaded=true;location.reload()};go()})}
/* Link to send to another person (copy, or the phone's share sheet). */
const APP_LINK=/github\.io$/.test(location.hostname)?location.origin+location.pathname.replace(/index\.html$/,''):'https://tawatta.github.io/voice-bill-app/';
document.querySelectorAll('.shareUrl').forEach(i=>{i.value=APP_LINK;i.addEventListener('focus',()=>i.select())});
document.addEventListener('click',async e=>{const c=e.target.closest('.shareCopy,.shareSend');if(!c)return;
  const text='แอปลงบิลร้านโชคชู: '+APP_LINK+'\nเข้าด้วยชื่อผู้ใช้และรหัสผ่านที่ได้รับ';
  if(c.classList.contains('shareSend')&&navigator.share){try{await navigator.share({title:'แอปลงบิลโชคชู',text,url:APP_LINK})}catch{}return}
  try{await navigator.clipboard.writeText(APP_LINK);toast('คัดลอกลิงก์แล้ว วางในแชท LINE ได้เลย')}catch{const i=c.parentNode.querySelector('.shareUrl');i.select();document.execCommand('copy');toast('คัดลอกลิงก์แล้ว')}});
