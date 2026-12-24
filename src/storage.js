/* พื้นที่และโควตาฟรี: how much of the free limits is used, the warning on the bill page, how long photos are kept,
   and saving old bills, photos and voice to this device. */
export function initStorage(d0) {
  const { $, esc, toast, fail, store, ymd, parseDay, thDate, loadRange, billRows, csvCell, onCfg } = d0;
  /* ---------- space and free quotas (เมนู > พื้นที่และโควตาฟรี) ----------
     Free limits (checked Dec 2026): Firestore 1 GiB stored, 50,000 reads / 20,000 writes / 20,000 deletes a day (reset at
     midnight US Pacific = 15:00 Thai time in winter). Gemini free tier for this project (AI Studio): Flash-Lite 500 a day,
     Flash 20 a day, per model. The app and the LINE bot both add what they used to usage/<day>. */
  const LIM={r:50000,w:20000,d:20000,gb:1024*1024*1024};
  const AI_USD={lite:[0.30,2.50],flash:[1.50,7.50]}; // paid price per 1M tokens in/out (Flash = Gemini 3.6 Flash price from 1 Jan 2027)
  const THB=33; // baht per US dollar, rough
  const aiLimit=k=>/^paid_/.test(k)?0:/lite/.test(k)?500:20;
  const aiCost=(k,a)=>{const p=/lite/.test(k)?AI_USD.lite:AI_USD.flash;return ((+a.i||0)*p[0]+(+a.o||0)*p[1])/1e6};
  const STORE_COLS=[['srcImg',1,250e3,'รูปตั๋ว/รูปส่งของ (จาก LINE)'],['voiceClips',1,120e3,'เสียงสั่งของ'],['purchaseImg',1,300e3,'รูปบิลซื้อเข้า'],['bills',0,1500,'บิล'],['inbox',0,2500,'บิลร่างจาก LINE'],['products',0,600,'สินค้า'],['prices',0,4000,'ลูกค้า/ราคาล่าสุด'],['purchases',0,1500,'รายการซื้อเข้า'],['stockIn',0,400,'ของเข้าสต็อก'],['usage',0,800,'บันทึกการใช้งาน']];
  const STORE_CFG={photoDays:30,archivedTo:0};
  const fmtN=n=>Math.round(+n||0).toLocaleString('th-TH');
  const fmtMB=b=>(b/1048576<10?(b/1048576).toFixed(1):fmtN(b/1048576))+' MB';
  const lvl=p=>p>=.9?'r':p>=.7?'y':'';
  const bar=(label,used,lim,txt)=>{const p=lim?used/lim:0;return `<div class="urow"><div class="ut"><span>${label}</span><b>${txt||fmtN(used)+' / '+fmtN(lim)}</b></div><div class="ubar"><i class="${lvl(p)}" style="width:${Math.min(100,Math.max(1,p*100)).toFixed(1)}%"></i></div></div>`};
  function storageSum(st){let total=0;const rows=[];for(const [c,withB,avg,label] of STORE_COLS){const x=st[c]||{n:0,bytes:0,known:0};const b=withB?x.bytes+(x.n-x.known)*avg:x.n*avg;total+=b;rows.push({c,label,n:x.n,b})}return {total,rows}}
  function cachedStorage(){try{const o=JSON.parse(localStorage.getItem('storageStats')||'null');return o&&Date.now()-o.at<24*36e5?o:null}catch{return null}}
  async function freshStorage(){const st=await store.storageStats(STORE_COLS.map(([c,b])=>[c,b]));const o={at:Date.now(),st};try{localStorage.setItem('storageStats',JSON.stringify(o))}catch{}return o}
  let PERDAY=0;
  async function loadUse(force){
    const box=$('#uBody');if(!store.usageDays){box.innerHTML='<p class="small">ใช้ได้เมื่อเชื่อมฐานข้อมูลออนไลน์</p>';return}
    box.innerHTML='<p class="small">กำลังโหลด…</p>';
    try{
      await store.flushUsage().catch(()=>{});
      const [days,stg]=await Promise.all([store.usageDays(7),(!force&&cachedStorage())||freshStorage()]);
      const t=days[0]||{};
      try{const now=Date.now();PERDAY=(await store.countOlder('srcImg',now,now-864e5))+(await store.countOlder('voiceClips',now,now-864e5))}catch{}
      const {total,rows}=storageSum(stg.st);
      let h=`<div class="box" style="display:grid;gap:10px"><b>ฐานข้อมูล (Firebase) วันนี้</b>`+bar('อ่านข้อมูล',+t.r||0,LIM.r)+bar('บันทึก',+t.w||0,LIM.w)+bar('ลบ',+t.d||0,LIM.d)
        +`<p class="small" style="margin:0">ตัวที่มักเต็มก่อนคือ "อ่านข้อมูล" (ทุกครั้งที่เปิดแอปหรือเปิดหน้ารายการ) ตัวเลขเริ่มใหม่ทุกวัน 15:00 น.</p></div>`;
      h+=`<div class="box" style="display:grid;gap:10px"><b>พื้นที่เก็บข้อมูล (Firebase) ประมาณ</b>`+bar('ใช้ไป',total,LIM.gb,fmtMB(total)+' / 1,024 MB')
        +`<table class="utbl"><tr><th>เก็บอะไร</th><th>จำนวน</th><th>ขนาด</th></tr>${rows.filter(r=>r.n).map(r=>`<tr><td>${esc(r.label)}</td><td>${fmtN(r.n)}</td><td>${fmtMB(r.b)}</td></tr>`).join('')}</table>`
        +`<p class="small" style="margin:0">นับเมื่อ ${new Date(stg.at).toTimeString().slice(0,5)} น. ${new Date(stg.at).toDateString()===new Date().toDateString()?'':thDate(new Date(stg.at))} (กด "ดูตัวเลขล่าสุด" เพื่อนับใหม่)</p></div>`;
      const ai=t.ai||{};const ks=Object.keys(ai).sort();let cost=0;
      h+=`<div class="box" style="display:grid;gap:10px"><b>AI อ่านออเดอร์ (Gemini ฟรี) วันนี้</b>`;
      if(!ks.length)h+=`<p class="small" style="margin:0">วันนี้ยังไม่ได้ใช้ AI (หรือบอทยังไม่ได้อัปเดต)</p>`;
      for(const k of ks){const a=ai[k];cost+=aiCost(k,a);const lim=aiLimit(k);const name=k.replace(/^paid_/,'💳 จ่ายเงิน ').replace(/_/g,'-').replace(/-(\d+)-(\d+)/,'-$1.$2');
        h+=lim?bar(esc(name)+(a.e?` <span style="color:#a8281b">· ครบโควตา ${fmtN(a.e)} ครั้ง</span>`:''),+a.n||0,lim,`${fmtN(a.n)} / ${fmtN(lim)} ครั้ง`):`<div class="urow"><div class="ut"><span>${esc(name)}</span><b>${fmtN(a.n)} ครั้ง ≈ ${(aiCost(k,a)*THB).toFixed(1)} บาท</b></div></div>`}
      const wk=days.reduce((s,d)=>s+Object.entries(d.ai||{}).reduce((x,[k,a])=>x+aiCost(k,a),0),0),nd=days.filter(d=>d.ai&&Object.keys(d.ai).length).length||1;
      h+=`<p class="small" style="margin:0">รุ่น Flash อ่านลายมือดีกว่าแต่ฟรีแค่วันละ 20 ครั้ง พอครบระบบจะสลับไปรุ่น Flash-Lite (ฟรีวันละ 500 ครั้งต่อรุ่น) ให้เอง<br>ถ้าวันนี้ต้องจ่ายเงินจะประมาณ <b>${(cost*THB).toFixed(1)} บาท</b> · เฉลี่ยถ้าจ่ายเงิน ≈ <b>${fmtN(wk/nd*30*THB)} บาท/เดือน</b> (คิด 1 ดอลลาร์ ≈ ${THB} บาท)</p></div>`;
      h+=`<div class="box"><b>ย้อนหลัง 7 วัน</b><table class="utbl"><tr><th>วัน</th><th>อ่าน</th><th>บันทึก</th><th>AI (ครั้ง)</th><th>ครบโควตา</th></tr>${days.map(d=>{const a=Object.values(d.ai||{});return `<tr><td>${d.day.slice(5).split('-').reverse().join('/')}</td><td>${fmtN(d.r)}</td><td>${fmtN(d.w)}</td><td>${fmtN(a.reduce((s,x)=>s+(+x.n||0),0))}</td><td>${fmtN(a.reduce((s,x)=>s+(+x.e||0),0))||'-'}</td></tr>`}).join('')}</table><p class="small" style="margin:6px 0 0">วันตัดรอบตอน 15:00 น. ของแต่ละวัน</p></div>`;
      box.innerHTML=h;renderDaysInfo(stg.st);
    }catch(e){console.error(e);box.innerHTML=`<p class="small">โหลดไม่สำเร็จ (${esc(e.code||e.message||'')})</p>`}
  }
  function renderDaysInfo(st){
    const s=st||(cachedStorage()||{}).st;const el=$('#uDaysInfo');if(!s){el.textContent='';return}
    const x=s.srcImg||{n:0,bytes:0,known:0},v=s.voiceClips||{n:0,bytes:0,known:0};
    const avg=x.known?x.bytes/x.known:250e3;
    // photos a day: from the oldest kept day to now, at most the keep period
    const perDay=Math.max(1,PERDAY||(x.n+v.n)/Math.max(1,Math.min(STORE_CFG.photoDays,7))); // photos + voice in the last 24 hours
    const other=storageSum(s).total-(x.bytes+(x.n-x.known)*250e3)-(v.bytes+(v.n-v.known)*120e3);
    const need=other+perDay*avg*STORE_CFG.photoDays;
    el.innerHTML=`รูปเฉลี่ยรูปละ ${fmtMB(avg)} · ตอนนี้มี ${fmtN(x.n)} รูป ${fmtN(v.n)} เสียง<br>ถ้าเก็บ ${STORE_CFG.photoDays} วัน (ประมาณวันละ ${fmtN(perDay)} รูป) จะใช้พื้นที่ราว <b>${fmtMB(need)}</b> จาก 1,024 MB ${need>LIM.gb*.9?'<b style="color:#a8281b">เกินที่ปลอดภัย ลดจำนวนวันลง</b>':need>LIM.gb*.7?'<b style="color:#7a5b00">ค่อนข้างเต็ม</b>':'✅ ยังพอ'}`;
  }
  $('#uRefresh').onclick=()=>{loadUse(true);checkHealth(true)};
  $('#uDays').onchange=async e=>{const n=+e.target.value;try{await store.saveStorageCfg({photoDays:n});toast(`ตั้งให้เก็บรูปบนคลาวด์ ${n} วันแล้ว`)}catch(err){fail('บันทึกไม่สำเร็จ')(err)}};
  function startStorageCfg(){if(!store.onStorageCfg)return;store.onStorageCfg(o=>{Object.assign(STORE_CFG,{photoDays:30,archivedTo:0},o);$('#uDays').value=String(STORE_CFG.photoDays);renderDaysInfo();fillArchiveDates();checkHealth();onCfg()})}
  function fillArchiveDates(){if($('#aFrom').value)return;const to=new Date();const from=STORE_CFG.archivedTo?new Date(STORE_CFG.archivedTo):new Date(Date.now()-STORE_CFG.photoDays*864e5);$('#aFrom').value=ymd(from);$('#aTo').value=ymd(to)}
  /* warning on the bill page: checked when the app opens and every 30 minutes (a few reads each time) */
  let healthAt=0;
  async function checkHealth(force){
    if(!store.usageDays||(!force&&Date.now()-healthAt<30*60e3))return;healthAt=Date.now();
    const warn=[];let red=false;
    try{const [t]=await store.usageDays(1);for(const [k,lim,name] of [['r',LIM.r,'อ่าน'],['w',LIM.w,'บันทึก'],['d',LIM.d,'ลบ']]){const p=(+t[k]||0)/lim;if(p>=.7){warn.push(`${name}ข้อมูลวันนี้ใช้ไป ${Math.round(p*100)}%`);if(p>=.9)red=true}}
      const e=Object.values(t.ai||{}).reduce((s,a)=>s+(+a.e||0),0),lite=Object.entries(t.ai||{}).filter(([k])=>/lite/.test(k)&&!/^paid_/.test(k));
      if(lite.some(([k,a])=>(+a.n||0)>=400)){warn.push('AI ฟรีใกล้ครบวันนี้');red=red||lite.every(([k,a])=>(+a.n||0)>=480)}
      else if(e>=5)warn.push(`AI ตอบว่าครบโควตา ${e} ครั้งวันนี้ (ระบบสลับรุ่นให้แล้ว)`);
    }catch(e){console.warn(e)}
    try{const o=cachedStorage()||(Date.now()-(+localStorage.getItem('storageTry')||0)>6*36e5?(localStorage.setItem('storageTry',Date.now()),await freshStorage()):null);
      if(o){const p=storageSum(o.st).total/LIM.gb;if(p>=.7){warn.push(`พื้นที่เก็บข้อมูล ${Math.round(p*100)}% แล้ว`);if(p>=.9)red=true}}}catch(e){console.warn(e)}
    try{const soon=Date.now()-(STORE_CFG.photoDays-3)*864e5;if(soon>(STORE_CFG.archivedTo||0)){const n=await store.countOlder('srcImg',soon,STORE_CFG.archivedTo||0);if(n>0)warn.push(`รูป ${fmtN(n)} รูปจะถูกลบจากคลาวด์ใน 3 วัน กดเพื่อเก็บลงเครื่องก่อน`)}}catch(e){console.warn(e)}
    const el=$('#quotaWarn');el.hidden=!warn.length;el.classList.toggle('red',red);el.textContent='⚠️ '+warn.join(' · ')+' ›';$('#useDot').hidden=!warn.length;$('#useDot2').hidden=!warn.length;
  }
  setInterval(()=>checkHealth(),5*60e3);
  /* save old data to this device: bills (csv) + photos + voice, then optionally delete those photos/voice from the cloud */
  let ARCH=null;
  const safeName=s=>String(s||'').replace(/[\\/:*?"<>|\n\r]+/g,' ').trim().slice(0,60);
  $('#aGo').onclick=async()=>{
    const m=$('#aMsg'),btn=$('#aGo');if(!$('#aFrom').value||!$('#aTo').value){toast('เลือกวันที่ก่อน');return}
    const from=parseDay($('#aFrom').value).getTime(),to=parseDay($('#aTo').value).getTime()+864e5;if(to<=from){toast('วันที่ไม่ถูก');return}
    const want={bills:$('#aBills').checked,imgs:$('#aImgs').checked,clips:$('#aClips').checked};
    let dir=null;const label=`โชคชู ${$('#aFrom').value} ถึง ${$('#aTo').value}`;
    if(window.showDirectoryPicker){try{const root=await window.showDirectoryPicker({id:'chokchu-archive',mode:'readwrite'});dir=await root.getDirectoryHandle(label,{create:true})}catch(e){if(e&&e.name==='AbortError')return;console.warn(e);dir=null}}
    btn.disabled=true;$('#aDelBox').hidden=true;ARCH=null;
    const ids={srcImg:[],voiceClips:[]};let files=0,bytes=0,skipped=0;const chunks=[];let zip=null,ZP=null;
    try{
      if(!dir){const f=await import('fflate');ZP=f.ZipPassThrough;zip=new f.Zip((err,d)=>{if(err)throw err;chunks.push(d)})}
      const put=async(path,data)=>{files++;bytes+=data.length||data.size||0;
        if(dir){const seg=path.split('/');let d=dir;for(const s of seg.slice(0,-1))d=await d.getDirectoryHandle(s,{create:true});const w=await (await d.getFileHandle(seg[seg.length-1],{create:true})).createWritable();await w.write(data);await w.close()}
        else{const f=new ZP(path);zip.add(f);f.push(typeof data==='string'?new TextEncoder().encode(data):data,true)}};
      m.textContent='กำลังโหลดบิล…';
      const near=await loadRange(from-3*864e5,to+7*864e5,true);
      const who={};for(const b of near){for(const i of [b.imgId,...(b.pgs||[]).map(p=>p.i)])if(i)who[i]={k:'ตั๋ว',b};if(b.deliveredImg)who[b.deliveredImg]={k:'ส่งของ',b}}
      const fname={};
      if(want.imgs){let after=null;for(;;){const pg=await store.mediaPage('srcImg',from,to,after);for(const x of pg.list){
          if(!x.b64){skipped++;continue}const w=who[x.id];const d=new Date(x.at);
          const name=`${ymd(d)} ${d.toTimeString().slice(0,5).replace(':','')} ${w?w.k+' '+safeName(w.b.customer)+(w.b.doc?' #'+w.b.doc:''):'รูป'} ${x.id}.${/png/.test(x.type||'')?'png':'jpg'}`;
          await put('รูป/'+name,Uint8Array.from(atob(x.b64),c=>c.charCodeAt(0)));fname[x.id]=name;ids.srcImg.push(x.id)}
          m.textContent=`บันทึกรูปแล้ว ${fmtN(ids.srcImg.length)} รูป…`;if(!pg.last||pg.list.length<25)break;after=pg.last}}
      if(want.clips){let after=null;for(;;){const pg=await store.mediaPage('voiceClips',from,to,after);for(const x of pg.list){
          if(!x.audio){continue}const d=new Date(x.at);const ext=/wav/.test(x.mime||'')?'wav':/mp4|m4a|aac/.test(x.mime||'')?'m4a':'audio';
          await put(`เสียง/${ymd(d)} ${d.toTimeString().slice(0,5).replace(':','')} ${safeName(x.final||x.heard||'').slice(0,30)} ${x.id}.${ext}`,Uint8Array.from(atob(x.audio),c=>c.charCodeAt(0)));ids.voiceClips.push(x.id)}
          m.textContent=`บันทึกเสียงแล้ว ${fmtN(ids.voiceClips.length)} ไฟล์…`;if(!pg.last||pg.list.length<25)break;after=pg.last}}
      if(want.bills){const list=near.filter(b=>(b.created||b.date)>=from&&(b.created||b.date)<to);const rows=billRows(list);rows[0].push('รูปตั๋ว','รูปส่งของ');
        const byDoc={};for(const b of list)byDoc[b.doc]=b;
        for(const r of rows.slice(1)){const b=byDoc[r[0]];r.push(b&&fname[b.imgId]||'',b&&fname[b.deliveredImg]||'')}
        await put(`บิล ${$('#aFrom').value} ถึง ${$('#aTo').value}.csv`,'\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'))}
      if(!files){m.textContent='ช่วงนี้ไม่มีข้อมูลให้บันทึก';return}
      if(!dir){zip.end();const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(chunks,{type:'application/zip'}));a.download=label+'.zip';document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},5000)}
      if(to>(STORE_CFG.archivedTo||0)&&want.imgs&&want.clips)await store.saveStorageCfg({archivedTo:Math.min(to,Date.now())}).catch(()=>{});
      m.innerHTML=`✅ บันทึกแล้ว ${fmtN(files)} ไฟล์ (${fmtMB(bytes)}) ${dir?`ในโฟลเดอร์ "<b>${esc(label)}</b>"`:'เป็นไฟล์ .zip (ดูในโฟลเดอร์ดาวน์โหลด)'}${skipped?` · ${skipped} รูปใหญ่เกินที่ระบบเก็บไว้ (ดูได้แค่ใน LINE)`:''}`;
      const n=ids.srcImg.length+ids.voiceClips.length;if(n){ARCH=ids;$('#aDel').textContent=`🗑 ลบรูปและเสียง ${fmtN(n)} รายการนี้ออกจากคลาวด์ (เปิดไฟล์เช็คก่อนนะ)`;$('#aDelBox').hidden=false;delArm2=false}
    }catch(e){console.error(e);m.textContent='บันทึกไม่สำเร็จ ('+(e.code||e.message||e)+') ลองช่วงวันที่สั้นลง'}finally{btn.disabled=false}};
  let delArm2=false;
  $('#aDel').onclick=async()=>{if(!ARCH)return;if(!delArm2){delArm2=true;$('#aDel').textContent='กดอีกครั้งเพื่อยืนยันลบจากคลาวด์';return}
    const btn=$('#aDel');btn.disabled=true;try{let n=0;for(const c of ['srcImg','voiceClips'])n+=await store.deleteIds(c,ARCH[c],k=>{btn.textContent=`กำลังลบ… ${fmtN(n+k)}`});
      ARCH=null;$('#aDelBox').hidden=true;$('#aMsg').textContent+=` · ลบจากคลาวด์แล้ว ${fmtN(n)} รายการ`;localStorage.removeItem('storageStats');checkHealth(true)}catch(e){fail('ลบไม่สำเร็จ')(e)}finally{btn.disabled=false}};
  return { loadUse, checkHealth, startStorageCfg, STORE_CFG, fmtN, fmtMB };
}
