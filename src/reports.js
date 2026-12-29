/* ยอดขาย: the dashboard (last 90 days) and the summary of one day or month, both worked out on this device from saved bills.
   Only reads bills, never changes them. */
export function initReports(d0) {
  const { $, esc, money, loadRange, main, billTotal, ymd, parseDay, thDay, dayKey } = d0;
  const JOIN='<button type="button" class="golink" data-go="cust">👥 ชื่อซ้ำ? รวมชื่อลูกค้าให้เป็นคนเดียวกัน ›</button>';
  /* ---------- sales summary ---------- */
  function sumRange(){
    if($('#sumKind').value==='m'){const [y,m]=($('#sumMon').value||ymd(new Date()).slice(0,7)).split('-').map(Number);const a=new Date(y,m-1,1),b=new Date(y,m,1);return {from:a.getTime(),to:b.getTime(),label:`เดือน ${m}/${y+543}`,days:true}}
    const d=parseDay($('#sumDay').value||ymd(new Date()));return {from:d.getTime(),to:d.getTime()+864e5,label:'วันที่ '+thDay(d)}}
  function bars(rows,val,fmt,sub){const max=Math.max(...rows.map(val),1);return `<div class="bars">${rows.map(r=>`<div class="bar"><span>${esc(r.k)}${sub?`<span class="small"> · ${esc(sub(r))}</span>`:''}</span><span class="tr"><i style="width:${Math.max(2,val(r)/max*100)}%"></i></span><em>${esc(fmt(r))}</em></div>`).join('')}</div>`}
  async function runSum(){
    const r=sumRange();$('#sumOut').innerHTML='<p class="small">กำลังสรุป…</p>';
    let list;try{list=await loadRange(r.from,r.to)}catch(e){$('#sumOut').innerHTML='<p class="small">โหลดข้อมูลไม่ได้</p>';return}
    if(!list.length){$('#sumOut').innerHTML=`<p class="small">${esc(r.label)}: ยังไม่มีบิล</p>`;return}
    const tot=list.reduce((a,b)=>a+billTotal(b),0);const noP=list.filter(b=>!billTotal(b)).length;
    const prod=new Map(),cust=new Map(),day=new Map();
    for(const b of list){const ck=main(b.customer)||'(ไม่ระบุ)';const c=cust.get(ck)||{k:ck,amt:0,n:0,as:new Set()};c.amt+=billTotal(b);c.n++;c.as.add(b.customer);cust.set(ck,c);
      if(r.days){const dk=new Date(b.date).getDate();const d=day.get(dk)||{k:'วันที่ '+dk,d:dk,amt:0,n:0};d.amt+=billTotal(b);d.n++;day.set(dk,d)}
      for(const i of b.items||[]){const k=i.name+' ('+i.unit+')';const p=prod.get(k)||{k,qty:0,amt:0};p.qty+=+i.qty||0;p.amt+=+i.price||0;prod.set(k,p)}}
    const P=[...prod.values()].sort((a,b)=>b.qty-a.qty).slice(0,15);const CA=[...cust.values()].sort((a,b)=>b.amt-a.amt||b.n-a.n),cbar=l=>bars(l,x=>x.amt||x.n,x=>money(x.amt)+' บ.',x=>x.n+' บิล'+(x.as.size>1?` · รวม ${x.as.size} ชื่อ`:''));
    $('#sumOut').innerHTML=`<div class="kpis"><div class="kpi"><span>ยอดขาย ${esc(r.label)}</span><b>${esc(money(tot))}</b><span>บาท</span></div><div class="kpi"><span>จำนวนบิล</span><b>${list.length}</b><span>${noP?esc(noP+' บิลยังไม่ใส่ราคา'):'ใส่ราคาครบทุกบิล'}</span></div><div class="kpi"><span>ลูกค้า</span><b>${cust.size}</b><span>ราย</span></div></div>
    ${r.days?`<h2>ยอดขายรายวัน</h2>${bars([...day.values()].sort((a,b)=>a.d-b.d),x=>x.amt,x=>money(x.amt),x=>x.n+' บิล')}`:''}
    <h2>สินค้าขายดี (ตามจำนวน)</h2>${bars(P,x=>x.qty,x=>x.qty.toLocaleString()+' · '+money(x.amt)+' บ.')}
    <h2>ยอดตามลูกค้า</h2>${JOIN}${cbar(CA.slice(0,15))}${CA.length>15?`<details class="more"><summary>ดูลูกค้าอีก ${CA.length-15} ราย</summary>${cbar(CA.slice(15))}</details>`:''}
    ${noP?'<p class="small">ยอดเงินนับเฉพาะบิลที่ใส่ราคาไว้</p>':''}`}
  $('#sumGo').onclick=runSum;
  $('#sumDay').value=ymd(new Date());$('#sumMon').value=ymd(new Date()).slice(0,7);
  const sk=()=>{const m=$('#sumKind').value==='m';$('#sumDay').parentElement.style.display=m?'none':'';$('#sumMon').parentElement.style.display=m?'':'none'};$('#sumKind').addEventListener('change',()=>{sk();runSum()});sk();

  /* ---------- dashboard (ภาพรวม): last 90 days, computed on the device from saved bills ---------- */
  const DOW=['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสฯ','ศุกร์','เสาร์'];
  function lineAmt(i){return +i.price||0}
  function unitPrice(i){if(+i.each)return +i.each;const q=+i.qty||0;return q&&+i.price?+i.price/q:0}
  function colChart(rows,{h=150,fmt=money,label=r=>r.k,tip=r=>r.k+': '+fmt(r.v),hi}={}){
    // one series, one axis; bars anchored at 0, rounded data end, 2px gaps, title tooltip on a full-height hit area
    const n=rows.length,max=Math.max(...rows.map(r=>r.v),1),W=640,bw=W/n;
    const short=v=>v>=1e6?(v/1e6).toFixed(1)+'M':v>=1e3?Math.round(v/1e3)+'k':Math.round(v)+'';const ticks=[0,.5,1].map(f=>({y:h-f*h,t:f?short(max*f):'0'}));
    return `<div class="chart" role="img" aria-label="กราฟแท่ง"><svg viewBox="-70 -14 ${W+76} ${h+46}" style="width:100%;height:auto;display:block">
    ${ticks.map(t=>`<line x1="0" x2="${W}" y1="${t.y}" y2="${t.y}" class="gl"/><text x="-6" y="${t.y+4}" class="ax" text-anchor="end">${esc(t.t)}</text>`).join('')}
    ${rows.map((r,k)=>{const bh=r.v/max*h,x=k*bw+1,w=Math.max(bw-2,1);return `<g><title>${esc(tip(r))}</title><rect x="${k*bw}" y="0" width="${bw}" height="${h}" fill="transparent"/>${r.v?`<path d="M${x},${h}V${h-bh+Math.min(4,bh)}q0,-${Math.min(4,bh)} ${Math.min(4,w/2)},-${Math.min(4,bh)}H${x+w-Math.min(4,w/2)}q${Math.min(4,w/2)},0 ${Math.min(4,w/2)},${Math.min(4,bh)}V${h}Z" class="${hi&&hi(r)?'bk hi':'bk'}"/>`:''}</g>`}).join('')}
    ${rows.map((r,k)=>(n<=12||(k%Math.ceil(n/8)===0&&n-1-k>=Math.ceil(n/8)/2)||k===n-1)?`<text x="${k*bw+bw/2}" y="${h+30}" class="ax" text-anchor="middle">${esc(label(r))}</text>`:'').join('')}
    </svg></div>`}
  async function runDash(){
    const out=$('#dashOut');out.innerHTML='<p class="small">กำลังคำนวณ…</p>';
    const now=new Date(),today=dayKey(now),from=today-89*864e5;
    const mStart=new Date(now.getFullYear(),now.getMonth(),1).getTime(),pmStart=new Date(now.getFullYear(),now.getMonth()-1,1).getTime();
    const pmSame=Math.min(new Date(now.getFullYear(),now.getMonth()-1,now.getDate()+1).getTime(),mStart);
    let list;try{list=await loadRange(Math.min(from,pmStart),today+864e5)}catch(e){out.innerHTML='<p class="small">โหลดข้อมูลไม่ได้</p>';return}
    if(!list.length){out.innerHTML='<p class="empty">ยังไม่มีบิล พอลงบิลไปสักพัก กราฟจะขึ้นที่นี่</p>';return}
    const sum=(a,b)=>list.filter(x=>x.date>=a&&x.date<b).reduce((s,x)=>s+billTotal(x),0);
    const tToday=sum(today,today+864e5),tMonth=sum(mStart,today+864e5),tPrev=sum(pmStart,pmSame);
    const pct=tPrev?Math.round((tMonth-tPrev)/tPrev*100):null;
    const last90=list.filter(b=>b.date>=from);
    // daily, last 30 days
    const days=[];for(let k=29;k>=0;k--){const d=today-k*864e5;days.push({k:d,v:0,n:0})}
    const dIdx=new Map(days.map((d,i)=>[d.k,i]));
    for(const b of last90){const i=dIdx.get(dayKey(b.date));if(i!=null){days[i].v+=billTotal(b);days[i].n++}}
    // weekday average over 90 days (only days the shop had bills)
    const wd=DOW.map((k,i)=>({k,i,v:0,days:new Set()}));
    for(const b of last90){const d=new Date(b.date);wd[d.getDay()].v+=billTotal(b);wd[d.getDay()].days.add(dayKey(b.date))}
    const wdr=[1,2,3,4,5,6,0].map(i=>({k:wd[i].k,v:wd[i].days.size?Math.round(wd[i].v/wd[i].days.size):0,dn:wd[i].days.size}));
    const best=wdr.reduce((a,b)=>b.v>a.v?b:a,wdr[0]);
    // products: last 30 days vs the 60 before
    const p30=new Map(),pOld=new Map(),t30=today-29*864e5;
    for(const b of last90)for(const i of b.items||[]){const k=i.pid||i.name;const m=b.date>=t30?p30:pOld;const p=m.get(k)||{k:i.name,unit:i.unit,qty:0,amt:0,n:0};p.qty+=+i.qty||0;p.amt+=lineAmt(i);p.n++;m.set(k,p)}
    const top=[...p30.values()].sort((a,b)=>b.amt-a.amt||b.qty-a.qty).slice(0,20);
    // product groups (from the old program): sales per group, last 30 days
    const gm=new Map();if(d0.products().some(p=>p.group))for(const b of last90){if(b.date<t30)continue;for(const i of b.items||[]){const pp=i.pid&&d0.products().find(x=>x.id===i.pid);const g=(pp&&pp.group)||'ไม่มีกลุ่ม';const x=gm.get(g)||{k:g,amt:0,n:0};x.amt+=lineAmt(i);x.n++;gm.set(g,x)}}
    const groups=[...gm.values()].sort((a,b)=>b.amt-a.amt);
    const gone=[...pOld.entries()].filter(([k])=>!p30.has(k)).map(([,p])=>p).sort((a,b)=>b.amt-a.amt||b.n-a.n).slice(0,15);
    // customers
    const cm=new Map();
    for(const b of list){const cn=main(b.customer);if(!cn)continue;const c=cm.get(cn)||{k:cn,dates:[],amt:0,items:new Map()};c.dates.push(b.date);if(b.date>=from)c.amt+=billTotal(b);
      for(const i of b.items||[]){const k=i.pid||i.name;const x=c.items.get(k)||{k:i.name,unit:i.unit,n:0,qty:0};x.n++;x.qty+=+i.qty||0;c.items.set(k,x)}cm.set(cn,c)}
    const cust=[...cm.values()].map(c=>{const ds=[...new Set(c.dates.map(dayKey))].sort((a,b)=>a-b);const gaps=ds.slice(1).map((d,i)=>(d-ds[i])/864e5);
      const usual=gaps.length?gaps.sort((a,b)=>a-b)[Math.floor(gaps.length/2)]:null;const since=Math.round((today-ds[ds.length-1])/864e5);
      return {...c,visits:ds.length,last:ds[ds.length-1],since,usual,late:usual!=null&&ds.length>=3&&since>Math.max(usual*2,usual+3)}})
      .filter(c=>c.visits>=2).sort((a,b)=>(b.late-a.late)||b.amt-a.amt).slice(0,30);
    const late=cust.filter(c=>c.late);
    DASH={cust,list:last90};
    out.innerHTML=`<div class="dsec" data-sec="ov"><div class="kpis">
     <div class="kpi"><span>วันนี้</span><b>${esc(money(tToday))}</b><span>บาท · ${days[29].n} บิล</span></div>
     <div class="kpi"><span>เดือนนี้</span><b>${esc(money(tMonth))}</b><span>${pct==null?'ยังไม่มีข้อมูลเดือนก่อน':`${pct>=0?'▲':'▼'} ${Math.abs(pct)}% เทียบช่วงเดียวกันเดือนก่อน`}</span></div>
     <div class="kpi"><span>วันที่ขายดีสุดของสัปดาห์</span><b>${esc(best.v?best.k:'-')}</b><span>${best.v?'เฉลี่ย '+esc(money(best.v))+' บาท/วัน':'ยังมีข้อมูลน้อย'}</span></div>
     <div class="kpi"><span>ลูกค้าที่หายไปนานกว่าปกติ</span><b>${late.length}</b><span>ราย (ดูในหมวดลูกค้า)</span></div></div>
    <div class="cgrid"><div><h3>ยอดขาย 30 วันล่าสุด</h3>${colChart(days,{label:r=>new Date(r.k).getDate()+'',tip:r=>thDay(new Date(r.k))+': '+money(r.v)+' บาท ('+r.n+' บิล)',h:120,hi:r=>r.k===today})}</div>
    <div><h3>ขายดีวันไหน <span class="small">(เฉลี่ยต่อวัน 90 วัน)</span></h3>${colChart(wdr,{h:120,label:r=>({'อาทิตย์':'อา','จันทร์':'จ','อังคาร':'อ','พุธ':'พ','พฤหัสฯ':'พฤ','ศุกร์':'ศ','เสาร์':'ส'})[r.k]||r.k,tip:r=>r.k+': เฉลี่ย '+money(r.v)+' บาท ('+r.dn+' วัน)'})}</div></div>
    ${top.length?`<h3>ขายดี 5 อันดับ (30 วัน)</h3>${bars(top.slice(0,5),x=>x.amt||x.qty,x=>(x.amt?money(x.amt)+' บ.':'-'),x=>x.qty.toLocaleString()+' '+x.unit)}`:''}
    ${late.length?`<h3>ลูกค้าที่หายไปนานกว่าปกติ</h3><p class="small">${late.slice(0,8).map(c=>esc(c.k)+' ('+c.since+' วัน)').join(' · ')}</p>`:''}</div>
    <div class="dsec" data-sec="prod">
    ${groups.length?`<h3 style="margin-top:0">ยอดขายตามกลุ่มสินค้า 30 วัน</h3>${bars(groups.slice(0,12),x=>x.amt,x=>money(x.amt)+' บ.',x=>x.n+' บรรทัด')}`:''}
    <h3${groups.length?'':' style="margin-top:0"'}>สินค้าขายดี 30 วัน (ตามยอดเงิน)</h3>${top.length?bars(top,x=>x.amt||x.qty,x=>(x.amt?money(x.amt)+' บ.':'-'),x=>x.qty.toLocaleString()+' '+x.unit):'<p class="small">ยังไม่มี</p>'}
    <h3>เคยขาย แต่ 30 วันนี้ไม่มีใครซื้อ</h3>${gone.length?`<p class="small">${gone.map(p=>esc(p.k)).join(' · ')}</p>`:'<p class="small">ไม่มี</p>'}
  </div>
    <div class="dsec" data-sec="cust"><h3 style="margin-top:0">ลูกค้าประจำ</h3><p class="small">แตะชื่อเพื่อดูของที่ลูกค้าคนนั้นสั่งประจำ · สีชมพู = หายไปนานกว่าปกติ</p>${JOIN}
    <div class="clist">
    ${cust.map((c,i)=>`<div class="crow${c.late?' late':''}"><button class="lnk" data-c="${i}"><b>${esc(c.k)}</b><span>ซื้อล่าสุด ${c.since===0?'วันนี้':c.since+' วันก่อน'}${c.usual!=null?' · ปกติทุก '+Math.max(1,Math.round(c.usual))+' วัน':''}</span></button><em>${esc(money(c.amt))}</em></div><div class="cdet" id="cdet${i}" hidden><div></div></div>`).join('')||'<p class="small">ยังไม่มีลูกค้าที่ซื้อมากกว่า 1 ครั้ง</p>'}
    </div><p class="small">ตัวเลขขวา = ยอดซื้อ 90 วัน</p></div>
    <div class="dsec" data-sec="price"><div class="box"><label for="ptQ">พิมพ์ชื่อสินค้า</label><input id="ptQ" list="ptList" placeholder="เช่น รสดี"><datalist id="ptList">${[...new Set(last90.flatMap(b=>(b.items||[]).map(i=>i.name)))].slice(0,800).map(n=>`<option value="${esc(n)}">`).join('')}</datalist><div id="ptOut"></div></div></div>`;
    out.querySelectorAll('.lnk').forEach(b=>b.onclick=()=>{const c=DASH.cust[+b.dataset.c];const row=$('#cdet'+b.dataset.c);row.hidden=!row.hidden;
      const its=[...c.items.values()].sort((a,b)=>b.n-a.n).slice(0,10);
      row.firstElementChild.innerHTML=`<div class="small">สั่งมา ${c.visits} ครั้ง · ของที่สั่งบ่อย:</div>`+bars(its.map(x=>({...x,v:x.n})),x=>x.n,x=>x.n+' ครั้ง',x=>'รวม '+x.qty.toLocaleString()+' '+x.unit)});
    $('#ptQ').oninput=()=>{const q=$('#ptQ').value.trim();if(!q){$('#ptOut').innerHTML='';return}
      const pts=[];for(const b of DASH.list)for(const i of b.items||[])if(i.name===q&&unitPrice(i))pts.push({t:b.date,v:unitPrice(i),c:b.customer});
      pts.sort((a,b)=>a.t-b.t);
      $('#ptOut').innerHTML=pts.length?`<p class="small">${pts.length} บิลที่มีราคา · ต่ำสุด ${money(Math.min(...pts.map(p=>p.v)))} · สูงสุด ${money(Math.max(...pts.map(p=>p.v)))} · ล่าสุด ${money(pts[pts.length-1].v)} บาท/หน่วย</p>`+colChart(pts.slice(-40).map(p=>({k:p.t,v:p.v,c:p.c})),{h:110,label:r=>new Date(r.k).getDate()+'/'+(new Date(r.k).getMonth()+1),tip:r=>thDay(new Date(r.k))+' '+(r.c||'')+': '+money(r.v)+' บาท/หน่วย'})
        :'<p class="small">ยังไม่มีบิลที่ใส่ราคาของสินค้านี้</p>'}}
  let DASH=null;
  $('#dashGo').onclick=runDash;
  $('#dashTabs').addEventListener('click',e=>{const b=e.target.closest('[data-d]');if(!b)return;$('#v-sum').dataset.d=b.dataset.d;$('#dashTabs').querySelectorAll('[data-d]').forEach(x=>x.setAttribute('aria-selected',x===b?'true':'false'));if(b.dataset.d==='day'&&!$('#sumOut').innerHTML)runSum()});
  return { runDash, runSum };
}
