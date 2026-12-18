/* Tax pages: VAT on bills, full tax invoices, purchase bills, and the month reports an accountant / the Revenue Department asks for
   (รายงานเงินสดรับ-จ่าย, รายงานภาษีขาย, รายงานภาษีซื้อ, ภ.พ.30). Everything is worked out on the device from saved bills. */
import { store } from './store.js';
import { aiReady, readPurchase } from './ai.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = n => Math.round((+n || 0) * 100) / 100;
const money = n => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const thDay = d => `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear() + 543}`;
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TH_MON = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
export const EXP_CATS = ['ซื้อสินค้า', 'ค่าขนส่ง/น้ำมัน', 'ค่าไฟ', 'ค่าน้ำ', 'ค่าเช่า', 'ค่าแรง', 'ค่าโทรศัพท์/เน็ต', 'ค่าซ่อม', 'ถุง/บรรจุภัณฑ์', 'อื่นๆ'];
const PAY_TH = { cash: 'เงินสด', transfer: 'โอน', credit: 'เครดิต (ยังไม่จ่าย)' };

let C = null; // what main.js lends us: settings, products, saveSettings, saveProduct, toast, billTotal, shrinkImage, saveBill, hkey
export function initTax(ctx) { C = ctx; wire(); }

/* ---------- VAT maths ---------- */
export function taxCfg(settings) { const t = (settings && settings.tax) || {}; return { on: !!t.vat, rate: +t.rate > 0 ? +t.rate : 7, inc: t.inc !== false, name: t.name || '', id: t.id || '', branch: t.branch || 'สำนักงานใหญ่', addr: t.addr || '' }; }
/* A line is VAT-free when the product is marked so (rice, eggs, fresh food...). Saved bills keep the flag they were printed with. */
export function calcTax(items, cfg, nvOf) {
  let v = 0, ex = 0;
  for (const i of items || []) { const p = +i.price || 0; if (!p) continue; if (nvOf(i)) ex += p; else v += p; }
  v = r2(v); ex = r2(ex);
  const base = cfg.inc ? r2(v * 100 / (100 + cfg.rate)) : v;
  const vat = cfg.inc ? r2(v - base) : r2(v * cfg.rate / 100);
  return { rate: cfg.rate, inc: cfg.inc, vatable: v, ex, base, vat, total: r2(v + ex + (cfg.inc ? 0 : vat)) };
}
/* The tax of a saved bill: as printed if it was printed with VAT on, else worked out now with today's settings. */
function taxOfBill(b) {
  if (b.tax && b.tax.rate) return b.tax;
  const cfg = taxCfg(C.settings());
  return calcTax(b.items, cfg, i => i.nv != null ? !!i.nv : !!(C.products().find(p => p.id === i.pid) || {}).nv);
}

/* ---------- baht in words (for full tax invoices) ---------- */
export function bahtText(n) {
  n = r2(n); if (!n) return 'ศูนย์บาทถ้วน';
  const D = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'], P = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];
  const six = s => { let o = ''; const L = s.length; for (let i = 0; i < L; i++) { const d = +s[i], pos = L - i - 1; if (!d) continue;
    if (pos === 1 && d === 1) o += 'สิบ'; else if (pos === 1 && d === 2) o += 'ยี่สิบ'; else if (pos === 0 && d === 1 && L > 1 && +s[L - 2] !== 0) o += 'เอ็ด'; else o += D[d] + P[pos]; } return o; };
  const words = s => { s = s.replace(/^0+/, '') || '0'; if (s === '0') return ''; const parts = []; while (s.length > 6) { parts.unshift(s.slice(-6)); s = s.slice(0, -6); } parts.unshift(s);
    return parts.map((p, i) => { const w = six(p.replace(/^0+/, '') || '0'); return w + (i < parts.length - 1 ? 'ล้าน' : ''); }).join('').replace(/^เอ็ด/, 'หนึ่ง'); };
  const [b, s] = n.toFixed(2).split('.');
  const bw = words(b), sw = words(s);
  return (bw ? bw + 'บาท' : '') + (+s ? sw + 'สตางค์' : 'ถ้วน');
}

/* ---------- full tax invoice (A4, opens a page to print or save as PDF) ---------- */
function invoicePage(b, inv) {
  const cfg = taxCfg(C.settings()), t = taxOfBill(b), s = C.settings();
  const rows = (b.items || []).map((i, k) => { const each = +i.each > 0 ? +i.each : (+i.qty ? r2((+i.price || 0) / +i.qty) : 0); const nv = i.nv != null ? i.nv : (C.products().find(p => p.id === i.pid) || {}).nv;
    return `<tr><td class="c">${k + 1}</td><td>${esc(i.name)}${nv ? ' *' : ''}</td><td class="r">${esc(i.qty)} ${esc(i.unit || '')}</td><td class="r">${each ? money(each) : ''}</td><td class="r">${i.price === '' || i.price == null ? '' : money(i.price)}</td></tr>`; }).join('');
  const d = new Date(inv.at || b.date);
  const seller = cfg.name || s.shop || '';
  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ใบกำกับภาษี ${esc(inv.no)}</title>
<style>@page{size:A4;margin:14mm}body{font:14px/1.5 Sarabun,Tahoma,sans-serif;color:#000;margin:0;padding:16px;max-width:800px}h1{font-size:22px;margin:0 0 2px;text-align:center}.sub{text-align:center;margin:0 0 12px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:0 0 12px}.box{border:1px solid #000;border-radius:6px;padding:8px 10px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #000;padding:4px 6px;vertical-align:top}th{background:#eee}.r{text-align:right}.c{text-align:center}
.tot td{border:0;padding:2px 6px}.tot .r{min-width:120px}.sig{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:48px;text-align:center}.sig div{border-top:1px dotted #000;padding-top:4px}.bar{text-align:center;margin:0 0 12px}.bar button{font-size:18px;padding:8px 20px}@media print{.bar{display:none}body{padding:0}}</style></head><body>
<div class="bar"><button onclick="print()">พิมพ์ / บันทึกเป็น PDF</button></div>
<h1>ใบกำกับภาษี${b.unpaid ? '' : ' / ใบเสร็จรับเงิน'}</h1><p class="sub">ต้นฉบับ (สำหรับลูกค้า)</p>
<div class="two"><div class="box"><b>ผู้ขาย:</b> ${esc(seller)}<br>${esc(cfg.addr || (s.lines || '').replace(/\n/g, ' '))}<br>เลขประจำตัวผู้เสียภาษี ${esc(cfg.id)}<br>${esc(cfg.branch)}</div>
<div class="box"><b>เลขที่:</b> ${esc(inv.no)}<br><b>วันที่:</b> ${esc(thDay(d))}<br><b>อ้างอิงบิล:</b> #${esc(b.doc)}</div></div>
<div class="box" style="margin:0 0 12px"><b>ผู้ซื้อ:</b> ${esc(inv.name)}<br>${esc(inv.addr)}<br>เลขประจำตัวผู้เสียภาษี ${esc(inv.taxId)} &nbsp; ${esc(inv.branch || 'สำนักงานใหญ่')}</div>
<table><thead><tr><th style="width:40px">ลำดับ</th><th>รายการ</th><th style="width:110px">จำนวน</th><th style="width:100px">ราคา/หน่วย</th><th style="width:110px">จำนวนเงิน</th></tr></thead><tbody>${rows}</tbody></table>
<table class="tot" style="margin-top:6px"><tbody>
${t.ex ? `<tr><td class="r">มูลค่าสินค้าที่ได้รับยกเว้นภาษี (*)</td><td class="r">${money(t.ex)}</td></tr>` : ''}
<tr><td class="r">มูลค่าสินค้าที่ต้องเสียภาษี (ก่อน VAT)</td><td class="r">${money(t.base)}</td></tr>
<tr><td class="r">ภาษีมูลค่าเพิ่ม ${esc(t.rate)}%</td><td class="r">${money(t.vat)}</td></tr>
<tr><td class="r"><b>รวมทั้งสิ้น</b></td><td class="r"><b>${money(t.total)}</b></td></tr>
<tr><td class="r" colspan="2">(${esc(bahtText(t.total))})</td></tr></tbody></table>
<div class="sig"><div>ผู้รับสินค้า / วันที่</div><div>ผู้รับเงิน / ผู้มีอำนาจลงนาม</div></div>
<script>setTimeout(()=>print(),500)<\/script></body></html>`;
}
function openPage(html) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const w = window.open(url, '_blank');
  if (!w) { const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }
}
let invBill = null;
export async function askFullInvoice(b) {
  const cfg = taxCfg(C.settings());
  if (!cfg.on) { C.toast('เปิด "จด VAT แล้ว" ในหน้า ภาษี ก่อน'); return; }
  if (!cfg.id) { C.toast('ใส่เลขประจำตัวผู้เสียภาษีของร้านในหน้า ภาษี > ตั้งค่า VAT ก่อน', 5000); return; }
  if (!C.billTotal(b)) { C.toast('บิลนี้ยังไม่มีราคา ใส่ราคาก่อนออกใบกำกับภาษี', 4000); return; }
  invBill = b;
  const f = b.fullInv || (b.customer ? await store.getCustTax(C.ckey(b.customer)).catch(() => null) : null) || {};
  $('#ivName').value = f.name || b.customer || ''; $('#ivTax').value = f.taxId || ''; $('#ivBr').value = f.branch || 'สำนักงานใหญ่'; $('#ivAddr').value = f.addr || '';
  $('#ivNo').textContent = b.fullInv ? 'ใบกำกับเลขที่ ' + b.fullInv.no + ' (ออกไปแล้ว จะพิมพ์ซ้ำด้วยเลขเดิม)' : 'จะได้เลขใบกำกับใหม่ต่อจากใบล่าสุด';
  $('#invDlg').style.display = 'grid'; $('#ivName').focus();
}
async function issueInvoice() {
  const b = invBill; if (!b) return;
  const taxId = $('#ivTax').value.replace(/\D/g, '');
  const f = { name: $('#ivName').value.trim(), taxId, branch: $('#ivBr').value.trim() || 'สำนักงานใหญ่', addr: $('#ivAddr').value.trim() };
  if (!f.name) { C.toast('ใส่ชื่อผู้ซื้อ'); return; }
  if (taxId && taxId.length !== 13) { C.toast('เลขประจำตัวผู้เสียภาษีต้องมี 13 หลัก'); return; }
  const btn = $('#ivOk'); btn.disabled = true;
  try {
    let inv = b.fullInv;
    if (!inv) { const n = await store.nextTaxNo(); const d = new Date(); inv = { no: `IV${String(d.getFullYear() + 543).slice(-2)}-${String(n).padStart(5, '0')}`, n, at: Date.now() }; }
    inv = { ...inv, ...f };
    const t = taxOfBill(b);
    const nb = { ...b, fullInv: inv, tax: b.tax && b.tax.rate ? b.tax : t };
    C.saveBill(nb);
    if (b.customer) store.saveCustTax(C.ckey(b.customer), { ...f, customer: b.customer, at: Date.now() }).catch(() => {});
    $('#invDlg').style.display = 'none'; invBill = null;
    openPage(invoicePage(nb, inv));
    C.toast('ออกใบกำกับภาษี ' + inv.no + ' แล้ว');
  } catch (e) { console.error(e); C.toast('ออกใบกำกับไม่สำเร็จ: ' + (e.message || e), 5000); }
  finally { btn.disabled = false; }
}

/* ---------- month data ---------- */
const T = { mon: null, bills: [], paid: [], pur: [], sec: 'sum', loaded: false };
function monRange() { const v = $('#txMon').value; const [y, m] = v.split('-').map(Number); return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime(), y, m }; }
async function loadMonth() {
  const { from, to } = monRange();
  $('#txOut').innerHTML = '<p class="small">กำลังโหลด…</p>';
  try {
    const [bills, paid, pur] = await Promise.all([store.loadRange(from, to), store.loadPaid(from), store.loadPurchases(from, to)]);
    T.bills = bills; T.pur = pur;
    // money that came in this month: bills ticked paid this month, and bills from before the paid/unpaid feature (no flag) by their date
    const seen = new Set(); T.paid = [];
    for (const b of paid) if (b.paidAt < to && !b.unpaid) { T.paid.push(b); seen.add(b.id); }
    for (const b of bills) if (!seen.has(b.id) && !b.unpaid && !b.paidAt) T.paid.push(b);
    T.loaded = true; T.key = $('#txMon').value;
  } catch (e) { console.error(e); $('#txOut').innerHTML = `<p class="small">โหลดไม่ได้ (${esc(e.code || e.message || '')})</p>`; return; }
  render();
}
function payOf(b) { return b.pay === 'transfer' ? 'transfer' : 'cash'; }
function summary() {
  const cfg = taxCfg(C.settings());
  const sales = T.bills.reduce((a, b) => a + C.billTotal(b), 0);
  const inCash = T.paid.filter(b => payOf(b) === 'cash').reduce((a, b) => a + C.billTotal(b), 0);
  const inTr = T.paid.filter(b => payOf(b) === 'transfer').reduce((a, b) => a + C.billTotal(b), 0);
  const owe = T.bills.filter(b => b.unpaid).reduce((a, b) => a + C.billTotal(b), 0);
  const goods = T.pur.filter(p => p.kind === 'goods').reduce((a, p) => a + (+p.amount || 0), 0);
  const exp = T.pur.filter(p => p.kind !== 'goods').reduce((a, p) => a + (+p.amount || 0), 0);
  const credit = T.pur.filter(p => p.pay === 'credit').reduce((a, p) => a + (+p.amount || 0), 0);
  let sv = { base: 0, vat: 0, ex: 0 };
  for (const b of T.bills) { const t = taxOfBill(b); sv.base += t.base; sv.vat += t.vat; sv.ex += t.ex; }
  const pv = T.pur.filter(p => p.taxInv && +p.vat > 0);
  const pVat = pv.reduce((a, p) => a + (+p.vat || 0), 0), pBase = pv.reduce((a, p) => a + (+p.amount || 0) - (+p.vat || 0), 0);
  return { cfg, sales, inCash, inTr, owe, goods, exp, credit, sv: { base: r2(sv.base), vat: r2(sv.vat), ex: r2(sv.ex) }, pVat: r2(pVat), pBase: r2(pBase), noPrice: T.bills.filter(b => !C.billTotal(b)).length };
}
const kpi = (label, v, sub = '') => `<div class="kpi"><span>${esc(label)}</span><b>${esc(money(v))}</b><span>${sub}</span></div>`;
function render() {
  if (!T.loaded) return;
  const { y, m } = monRange(); const S = summary(); const cfg = S.cfg; const mname = `${TH_MON[m - 1]} ${y + 543}`;
  const sec = T.sec; let h = '';
  if (sec === 'sum') {
    const net = S.inCash + S.inTr - S.goods - S.exp + S.credit;
    h = `<h3 class="sm">${esc(mname)}</h3><div class="kpis">${kpi('ยอดขายทั้งเดือน (ตามบิล)', S.sales, `${T.bills.length} บิล${S.noPrice ? ` · ไม่มีราคา ${S.noPrice} บิล` : ''}`)}${kpi('รับเงินแล้ว เงินสด', S.inCash)}${kpi('รับเงินแล้ว เงินโอน', S.inTr)}${kpi('ยังค้างรับ (บิลเดือนนี้)', S.owe)}</div>
<div class="kpis">${kpi('ซื้อสินค้ามาขาย', S.goods, `${T.pur.filter(p => p.kind === 'goods').length} บิล`)}${kpi('ค่าใช้จ่ายอื่น', S.exp, `${T.pur.filter(p => p.kind !== 'goods').length} บิล`)}${kpi('เงินเข้า - เงินออก', net, 'ไม่นับที่ซื้อเครดิตยังไม่จ่าย')}</div>`;
    if (cfg.on) {
      const due = r2(S.sv.vat - S.pVat);
      h += `<h3 class="sm">ภาษีมูลค่าเพิ่ม (ภ.พ.30) เดือน${esc(mname)}</h3><div class="box pp30">
<div class="l"><span>ยอดขายที่ต้องเสียภาษี (ก่อน VAT)</span><b>${money(S.sv.base)}</b></div>
<div class="l"><span>ยอดขายที่ได้รับยกเว้น</span><b>${money(S.sv.ex)}</b></div>
<div class="l"><span>ภาษีขาย</span><b>${money(S.sv.vat)}</b></div>
<div class="l"><span>ยอดซื้อที่มีใบกำกับภาษี (ก่อน VAT)</span><b>${money(S.pBase)}</b></div>
<div class="l"><span>ภาษีซื้อ</span><b>${money(S.pVat)}</b></div>
<div class="l big"><span>${due >= 0 ? 'ภาษีที่ต้องชำระ' : 'ภาษีชำระเกิน (ขอคืน/ยกไป)'}</span><b>${money(Math.abs(due))}</b></div>
<p class="small" style="margin:6px 0 0">ยื่นภายในวันที่ 15 ของเดือนถัดไป (ยื่นออนไลน์ได้ถึงวันที่ 23) ตัวเลขนี้คำนวณจากบิลในแอป ให้นักบัญชีตรวจก่อนยื่นจริง</p></div>`;
    } else h += `<p class="small">ยังไม่ได้เปิดระบบ VAT ถ้าร้านจดทะเบียนภาษีมูลค่าเพิ่มแล้ว ไปที่ "ตั้งค่า VAT" ด้านบน (ต้องจด VAT เมื่อรายได้เกิน 1.8 ล้านบาทต่อปี)</p>`;
    h += `<div class="acts"><button class="pri" id="txXls">📥 ส่งออก Excel ทั้งเดือน (ให้นักบัญชี)</button></div>`;
  } else if (sec === 'cash') {
    const rows = cashRows();
    const ti = rows.reduce((a, r) => a + (r.in || 0), 0), to = rows.reduce((a, r) => a + (r.out || 0), 0);
    h = `<p class="small">รายงานเงินสดรับ-จ่าย เดือน${esc(mname)}: เงินที่รับจริง (บิลที่กดรับเงินแล้ว) และเงินที่จ่ายจริง (บิลซื้อที่ไม่ใช่เครดิต) ใช้ประกอบการยื่นภาษีเงินได้บุคคลธรรมดา</p>
<div class="scroll"><table class="stack"><thead><tr><th>วันที่</th><th>รายการ</th><th class="r">รายรับ</th><th class="r">รายจ่าย</th></tr></thead><tbody>
${rows.map(r => `<tr><td>${esc(thDay(new Date(r.d)))}</td><td>${esc(r.t)}</td><td class="r">${r.in ? money(r.in) : ''}</td><td class="r">${r.out ? money(r.out) : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="small">ไม่มีรายการ</td></tr>'}
<tr class="tt"><td></td><td><b>รวม</b></td><td class="r"><b>${money(ti)}</b></td><td class="r"><b>${money(to)}</b></td></tr></tbody></table></div>`;
  } else if (sec === 'pur') {
    h = purForm() + `<div id="purList">${purList()}</div>`;
  } else if (sec === 'sv') {
    if (!cfg.on) h = '<p class="small">เปิด "จด VAT แล้ว" ในตั้งค่า VAT ก่อน</p>';
    else { const rows = salesVatRows(); h = `<p class="small">รายงานภาษีขาย เดือน${esc(mname)} · ใบกำกับอย่างย่อรวมเป็นวันละ 1 บรรทัด ใบกำกับเต็มรูปแยกบรรทัด</p>
<div class="scroll"><table class="stack"><thead><tr><th>วันที่</th><th>เลขที่</th><th>ผู้ซื้อ</th><th>เลขผู้เสียภาษี</th><th class="r">มูลค่า</th><th class="r">VAT</th></tr></thead><tbody>
${rows.map(r => `<tr><td>${esc(thDay(new Date(r.d)))}</td><td>${esc(r.no)}</td><td>${esc(r.name)}</td><td>${esc(r.taxId)}</td><td class="r">${money(r.base)}</td><td class="r">${money(r.vat)}</td></tr>`).join('') || '<tr><td colspan="6" class="small">ไม่มีรายการ</td></tr>'}
<tr class="tt"><td colspan="4"><b>รวม</b></td><td class="r"><b>${money(rows.reduce((a, r) => a + r.base, 0))}</b></td><td class="r"><b>${money(rows.reduce((a, r) => a + r.vat, 0))}</b></td></tr></tbody></table></div>`; }
  } else if (sec === 'pv') {
    if (!cfg.on) h = '<p class="small">เปิด "จด VAT แล้ว" ในตั้งค่า VAT ก่อน</p>';
    else { const rows = T.pur.filter(p => p.taxInv && +p.vat > 0); h = `<p class="small">รายงานภาษีซื้อ เดือน${esc(mname)} · เฉพาะบิลซื้อที่ติ๊ก "มีใบกำกับภาษี" (ต้องเก็บใบกำกับตัวจริงไว้)</p>
<div class="scroll"><table class="stack"><thead><tr><th>วันที่</th><th>เลขที่</th><th>ผู้ขาย</th><th>เลขผู้เสียภาษี</th><th class="r">มูลค่า</th><th class="r">VAT</th></tr></thead><tbody>
${rows.map(p => `<tr><td>${esc(thDay(new Date(p.date)))}</td><td>${esc(p.docNo)}</td><td>${esc(p.vendor)}</td><td>${esc(p.taxId)}</td><td class="r">${money(+p.amount - +p.vat)}</td><td class="r">${money(p.vat)}</td></tr>`).join('') || '<tr><td colspan="6" class="small">ไม่มีรายการ</td></tr>'}
<tr class="tt"><td colspan="4"><b>รวม</b></td><td class="r"><b>${money(rows.reduce((a, p) => a + +p.amount - +p.vat, 0))}</b></td><td class="r"><b>${money(rows.reduce((a, p) => a + +p.vat, 0))}</b></td></tr></tbody></table></div>`; }
  } else if (sec === 'set') h = setForm();
  $('#txOut').innerHTML = h;
  if (sec === 'set') fillSet();
  if (sec === 'pur') fillPurForm();
}
function cashRows() {
  const days = new Map();
  for (const b of T.paid) { const d = new Date(b.paidAt || b.date); const k = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); const x = days.get(k) || { cash: 0, tr: 0, nc: 0, nt: 0 }; if (payOf(b) === 'transfer') { x.tr += C.billTotal(b); x.nt++; } else { x.cash += C.billTotal(b); x.nc++; } days.set(k, x); }
  const rows = [];
  for (const [k, x] of days) { if (x.cash) rows.push({ d: k, t: `ขายสินค้า รับเงินสด (${x.nc} บิล)`, in: r2(x.cash) }); if (x.tr) rows.push({ d: k, t: `ขายสินค้า รับเงินโอน (${x.nt} บิล)`, in: r2(x.tr) }); }
  for (const p of T.pur) if (p.pay !== 'credit') rows.push({ d: p.date, t: `${p.cat || (p.kind === 'goods' ? 'ซื้อสินค้า' : 'ค่าใช้จ่าย')}: ${p.vendor || ''}${p.docNo ? ' #' + p.docNo : ''}${p.pay === 'transfer' ? ' (โอน)' : ''}`, out: +p.amount || 0 });
  return rows.sort((a, b) => a.d - b.d || (b.in || 0) - (a.in || 0));
}
function salesVatRows() {
  const rows = [], days = new Map();
  for (const b of [...T.bills].sort((a, b) => a.date - b.date)) {
    if (!C.billTotal(b)) continue; const t = taxOfBill(b);
    if (b.fullInv) { rows.push({ d: b.date, no: b.fullInv.no, name: b.fullInv.name, taxId: b.fullInv.taxId + (b.fullInv.branch ? ' ' + b.fullInv.branch : ''), base: t.base, vat: t.vat }); continue; }
    const d = new Date(b.date); const k = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const x = days.get(k) || { d: k, docs: [], base: 0, vat: 0 }; x.docs.push(+b.doc || b.doc); x.base += t.base; x.vat += t.vat; days.set(k, x);
  }
  for (const x of days.values()) { const nums = x.docs.filter(n => typeof n === 'number').sort((a, b) => a - b); rows.push({ d: x.d, no: nums.length ? `อย่างย่อ ${nums[0]}-${nums[nums.length - 1]}` : 'อย่างย่อ', name: `ขายปลีก (${x.docs.length} ใบ)`, taxId: '', base: r2(x.base), vat: r2(x.vat) }); }
  return rows.sort((a, b) => a.d - b.d);
}

/* ---------- purchases / expenses ---------- */
let PE = null; // purchase being edited
function purForm() {
  return `<details class="more" id="purBox"${PE ? ' open' : ''}><summary>${PE && PE.id ? '✏️ แก้บิลซื้อ' : '+ บันทึกบิลซื้อ / ค่าใช้จ่าย'}</summary><div class="box purf">
<div class="acts" style="margin:0"><label class="btn" style="display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;font-size:inherit;color:inherit;font-weight:600">📷 ถ่ายรูปบิล ให้ AI อ่าน<input type="file" id="puImg" accept="image/*" hidden></label><span class="small" id="puMsg"></span></div>
<div id="puThumb"></div>
<div class="filt">
<div><label for="puDate">วันที่ในบิล</label><input type="date" id="puDate"></div>
<div><label for="puKind">ประเภท</label><select id="puKind"><option value="goods">ซื้อสินค้ามาขาย</option><option value="expense">ค่าใช้จ่าย</option></select></div>
<div><label for="puCat">หมวด</label><input id="puCat" list="puCats" placeholder="เช่น ค่าไฟ"><datalist id="puCats">${EXP_CATS.map(c => `<option value="${esc(c)}">`).join('')}</datalist></div>
<div class="wide"><label for="puVendor">ผู้ขาย / จ่ายให้ใคร</label><input id="puVendor" placeholder="เช่น บริษัท แม็คโคร"></div>
<div><label for="puDoc">เลขที่บิล</label><input id="puDoc"></div>
<div><label for="puAmt">ยอดรวมที่จ่าย (บาท)</label><input id="puAmt" type="number" inputmode="decimal" step="any" min="0"></div>
<div><label for="puPay">จ่ายด้วย</label><select id="puPay"><option value="cash">เงินสด</option><option value="transfer">โอน</option><option value="credit">เครดิต (ยังไม่จ่าย)</option></select></div>
</div>
<label class="chk" style="width:fit-content"><input type="checkbox" id="puTI"> มีใบกำกับภาษี (ขอคืน VAT ได้)</label>
<div class="filt" id="puVatRow"><div><label for="puTax">เลขผู้เสียภาษีผู้ขาย</label><input id="puTax" inputmode="numeric" maxlength="17"></div><div><label for="puVat">VAT ในบิล</label><input id="puVat" type="number" inputmode="decimal" step="any" min="0"></div></div>
<div><label for="puNote">หมายเหตุ</label><input id="puNote" placeholder="ซื้ออะไร"></div>
<div class="acts" style="margin:0"><button class="pri" id="puSave">บันทึก</button>${PE && PE.id ? '<button id="puDel">ลบบิลนี้</button>' : ''}<button id="puCancel">ยกเลิก</button></div>
</div></details>`;
}
function fillPurForm() {
  const p = PE || {}; const { from, to } = monRange();
  const today = Date.now(); const d = p.date || (today >= from && today < to ? today : from);
  $('#puDate').value = ymd(new Date(d)); $('#puKind').value = p.kind || 'goods'; $('#puCat').value = p.cat || ''; $('#puVendor').value = p.vendor || ''; $('#puDoc').value = p.docNo || '';
  $('#puAmt').value = p.amount ?? ''; $('#puPay').value = p.pay || 'cash'; $('#puTI').checked = !!p.taxInv; $('#puTax').value = p.taxId || ''; $('#puVat').value = p.vat || ''; $('#puNote').value = p.note || '';
  $('#puVatRow').hidden = !p.taxInv;
  $('#puThumb').innerHTML = p._img ? `<img src="data:image/jpeg;base64,${p._img}" class="puimg" alt="รูปบิล">` : p.hasImg ? '<button id="puSeeImg" type="button">ดูรูปบิล</button>' : '';
}
function purList() {
  if (!T.pur.length) return '<p class="empty">ยังไม่มีบิลซื้อในเดือนนี้ กด "+ บันทึกบิลซื้อ" หรือถ่ายรูปบิลให้ AI อ่าน</p>';
  const tot = T.pur.reduce((a, p) => a + (+p.amount || 0), 0);
  return `<p class="small">${T.pur.length} บิล · รวม ${money(tot)} บาท</p>` + [...T.pur].sort((a, b) => b.date - a.date).map(p => `<div class="prow" data-id="${esc(p.id)}"><div class="who pu-edit"><b>${esc(p.vendor || '(ไม่ระบุผู้ขาย)')}</b><span>${esc(thDay(new Date(p.date)))} · ${esc(p.cat || (p.kind === 'goods' ? 'ซื้อสินค้า' : 'ค่าใช้จ่าย'))} · ${esc(PAY_TH[p.pay] || 'เงินสด')}${p.taxInv ? ' · มีใบกำกับ VAT ' + esc(money(p.vat)) : ''}${p.hasImg ? ' · 📷' : ''}</span>${p.note ? `<span class="pit">${esc(p.note)}</span>` : ''}</div><em>${esc(money(p.amount))}</em><button class="pu-edit">แก้</button></div>`).join('');
}
let puBusy = false;
async function onPurImg(f) {
  if (!f) return; const msg = $('#puMsg');
  try {
    const img = await C.shrinkImage(f, 1400, 0.7);
    PE = { ...(PE || {}), ...readForm(), _img: img };
    $('#puThumb').innerHTML = `<img src="data:image/jpeg;base64,${img}" class="puimg" alt="รูปบิล">`;
    if (!aiReady()) { msg.textContent = 'AI ยังไม่พร้อม กรอกเองได้เลย รูปจะเก็บไว้กับบิล'; return; }
    msg.textContent = 'AI กำลังอ่านบิล…'; puBusy = true;
    const r = await readPurchase(img, EXP_CATS);
    const d = r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? new Date(r.date + 'T12:00:00') : null;
    PE = { ...PE, vendor: r.vendor || PE.vendor || '', taxId: String(r.taxId || '').replace(/\D/g, '') || PE.taxId || '', docNo: r.docNo || PE.docNo || '', amount: +r.total > 0 ? r2(r.total) : PE.amount, vat: +r.vat > 0 ? r2(r.vat) : '', taxInv: !!r.taxInvoice && +r.vat > 0,
      kind: r.kind === 'expense' ? 'expense' : 'goods', cat: r.cat || '', note: r.note || '', date: d && !isNaN(d) ? d.getTime() : PE.date };
    fillPurForm(); $('#puMsg').textContent = 'อ่านแล้ว ตรวจตัวเลขก่อนกดบันทึก';
  } catch (e) { console.error(e); $('#puMsg').textContent = 'อ่านไม่สำเร็จ กรอกเองได้เลย (' + String(e.message || e).slice(0, 60) + ')'; }
  finally { puBusy = false; }
}
function readForm() {
  if (!$('#puDate')) return {};
  const [y, m, d] = $('#puDate').value.split('-').map(Number);
  return { date: y ? new Date(y, m - 1, d, 12).getTime() : Date.now(), kind: $('#puKind').value, cat: $('#puCat').value.trim(), vendor: $('#puVendor').value.trim(), docNo: $('#puDoc').value.trim(),
    amount: $('#puAmt').value === '' ? '' : r2($('#puAmt').value), pay: $('#puPay').value, taxInv: $('#puTI').checked, taxId: $('#puTax').value.replace(/\D/g, ''), vat: $('#puVat').value === '' ? 0 : r2($('#puVat').value), note: $('#puNote').value.trim() };
}
async function savePur() {
  if (puBusy) { C.toast('รอ AI อ่านบิลก่อน'); return; }
  const f = readForm(); if (!(+f.amount > 0)) { C.toast('ใส่ยอดเงินก่อน'); return; }
  if (f.taxInv && !(+f.vat > 0)) f.vat = r2(+f.amount * 7 / 107);
  if (!f.taxInv) f.vat = 0;
  const id = (PE && PE.id) || uid(); const img = PE && PE._img;
  const rec = { ...f, id, hasImg: !!(img || (PE && PE.hasImg)), by: C.user(), created: (PE && PE.created) || Date.now() };
  T.pur = T.pur.filter(x => x.id !== id); const { from, to } = monRange(); if (rec.date >= from && rec.date < to) T.pur.push(rec);
  PE = null; render();
  try { if (img) await store.savePurchaseImg(id, img); await store.savePurchase(rec); C.toast('บันทึกบิลซื้อแล้ว'); }
  catch (e) { console.error(e); C.toast('บันทึกไม่สำเร็จ (' + (e.code || e.message || '') + ')', 5000); }
}

/* ---------- VAT settings + VAT-free products ---------- */
function setForm() {
  const nv = C.products().filter(p => p.nv);
  return `<div class="box" style="display:grid;gap:12px;max-width:640px">
<label class="chk" style="width:fit-content"><input type="checkbox" id="tvOn"> ร้านจดทะเบียนภาษีมูลค่าเพิ่ม (VAT) แล้ว</label>
<p class="small" style="margin:0">เมื่อเปิด บิลที่พิมพ์จะเป็น "ใบกำกับภาษีอย่างย่อ" แสดงเลขผู้เสียภาษีและ VAT และออกใบกำกับภาษีเต็มรูปได้จากหน้าประวัติ</p>
<div class="filt"><div><label for="tvRate">อัตรา VAT (%)</label><input id="tvRate" type="number" inputmode="decimal" step="any" min="0"></div>
<div><label for="tvInc">ราคาที่ใส่ในบิล</label><select id="tvInc"><option value="1">รวม VAT แล้ว</option><option value="0">ยังไม่รวม VAT (บวกเพิ่มท้ายบิล)</option></select></div></div>
<div><label for="tvName">ชื่อผู้ประกอบการ (ตามที่จดทะเบียน)</label><input id="tvName" placeholder="ว่างไว้ = ใช้ชื่อร้าน"></div>
<div class="filt"><div><label for="tvId">เลขประจำตัวผู้เสียภาษี 13 หลัก</label><input id="tvId" inputmode="numeric" maxlength="17"></div>
<div><label for="tvBr">สาขา</label><input id="tvBr" placeholder="สำนักงานใหญ่"></div></div>
<div><label for="tvAddr">ที่อยู่ตามทะเบียน (พิมพ์บนใบกำกับเต็มรูป)</label><textarea id="tvAddr" rows="2"></textarea></div>
<div><button class="pri" id="tvSave">บันทึก</button></div></div>
<h3 class="sm" style="margin-top:18px">สินค้าที่ได้รับยกเว้น VAT (${nv.length} รายการ)</h3>
<p class="small">เช่น ข้าวสาร ไข่ ผักผลไม้สด เนื้อสัตว์สด ปุ๋ย สินค้าในรายการนี้จะไม่คิด VAT และมี * บนบิล (ถ้าไม่แน่ใจ ถามนักบัญชี)</p>
<div class="filt"><div class="wide"><label for="tvNvAdd">เพิ่มสินค้า</label><input id="tvNvAdd" list="plist" placeholder="พิมพ์ชื่อสินค้าแล้วเลือก"></div><div style="align-self:end"><button id="tvNvGo" style="width:100%">เพิ่ม</button></div></div>
<div class="chips" id="tvNvList" style="margin-top:10px">${nv.map(p => `<button class="tv-nv" data-id="${esc(p.id)}" title="เอาออก">${esc(p.name)} ✕</button>`).join('')}</div>`;
}
function fillSet() {
  const c = taxCfg(C.settings());
  $('#tvOn').checked = c.on; $('#tvRate').value = c.rate; $('#tvInc').value = c.inc ? '1' : '0'; $('#tvName').value = c.name; $('#tvId').value = c.id; $('#tvBr').value = (C.settings().tax || {}).branch || ''; $('#tvAddr').value = c.addr;
}
async function saveSet() {
  const id = $('#tvId').value.replace(/\D/g, '');
  if ($('#tvOn').checked && id.length !== 13) { C.toast('เลขประจำตัวผู้เสียภาษีต้องมี 13 หลัก'); return; }
  const tax = { vat: $('#tvOn').checked, rate: +$('#tvRate').value || 7, inc: $('#tvInc').value === '1', name: $('#tvName').value.trim(), id, branch: $('#tvBr').value.trim(), addr: $('#tvAddr').value.trim() };
  await C.setTax(tax); C.toast(tax.vat ? 'บันทึกแล้ว บิลต่อไปจะเป็นใบกำกับภาษีอย่างย่อ' : 'บันทึกแล้ว');
}

/* ---------- Excel for the accountant: one file, one sheet per report ---------- */
async function exportXls() {
  C.toast('กำลังสร้างไฟล์…', 15000);
  let X; try { X = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm'); } catch { C.toast('โหลดตัวสร้าง Excel ไม่ได้ ต้องต่อเน็ต'); return; }
  const { y, m } = monRange(); const S = summary(); const cfg = S.cfg; const mname = `${TH_MON[m - 1]} ${y + 543}`; const s = C.settings();
  const wb = X.utils.book_new(); const add = (name, rows, cols) => { const ws = X.utils.aoa_to_sheet(rows); if (cols) ws['!cols'] = cols.map(w => ({ wch: w })); X.utils.book_append_sheet(wb, ws, name); };
  const head = t => [[t], ['ผู้ประกอบการ: ' + (cfg.name || s.shop || '')], ...(cfg.id ? [['เลขประจำตัวผู้เสียภาษี: ' + cfg.id + ' ' + cfg.branch]] : []), ['เดือน ' + mname], []];
  add('สรุป', [...head('สรุปประจำเดือน'), ['ยอดขายทั้งเดือน (ตามบิล)', r2(S.sales)], ['รับเงินแล้ว เงินสด', r2(S.inCash)], ['รับเงินแล้ว เงินโอน', r2(S.inTr)], ['ค้างรับ (บิลเดือนนี้)', r2(S.owe)], ['ซื้อสินค้ามาขาย', r2(S.goods)], ['ค่าใช้จ่ายอื่น', r2(S.exp)],
    ...(cfg.on ? [[], ['ภ.พ.30'], ['ยอดขายที่ต้องเสียภาษี', S.sv.base], ['ยอดขายที่ได้รับยกเว้น', S.sv.ex], ['ภาษีขาย', S.sv.vat], ['ยอดซื้อที่มีใบกำกับภาษี', S.pBase], ['ภาษีซื้อ', S.pVat], [S.sv.vat - S.pVat >= 0 ? 'ภาษีที่ต้องชำระ' : 'ภาษีชำระเกิน', r2(Math.abs(S.sv.vat - S.pVat))]] : [])], [34, 16]);
  const cr = cashRows();
  add('เงินสดรับ-จ่าย', [...head('รายงานเงินสดรับ-จ่าย'), ['วัน เดือน ปี', 'รายการ', 'รายรับ', 'รายจ่าย'], ...cr.map(r => [thDay(new Date(r.d)), r.t, r.in || '', r.out || '']), ['', 'รวม', r2(cr.reduce((a, r) => a + (r.in || 0), 0)), r2(cr.reduce((a, r) => a + (r.out || 0), 0))]], [12, 50, 14, 14]);
  if (cfg.on) {
    const sv = salesVatRows();
    add('ภาษีขาย', [...head('รายงานภาษีขาย'), ['ลำดับ', 'วัน เดือน ปี', 'เลขที่ใบกำกับภาษี', 'ชื่อผู้ซื้อ', 'เลขประจำตัวผู้เสียภาษีผู้ซื้อ/สาขา', 'มูลค่าสินค้า', 'จำนวนเงินภาษี'], ...sv.map((r, i) => [i + 1, thDay(new Date(r.d)), r.no, r.name, r.taxId, r.base, r.vat]), ['', '', '', '', 'รวม', r2(sv.reduce((a, r) => a + r.base, 0)), r2(sv.reduce((a, r) => a + r.vat, 0))]], [6, 12, 20, 28, 26, 14, 14]);
    const pv = T.pur.filter(p => p.taxInv && +p.vat > 0).sort((a, b) => a.date - b.date);
    add('ภาษีซื้อ', [...head('รายงานภาษีซื้อ'), ['ลำดับ', 'วัน เดือน ปี', 'เลขที่ใบกำกับภาษี', 'ชื่อผู้ขาย', 'เลขประจำตัวผู้เสียภาษีผู้ขาย', 'มูลค่าสินค้า', 'จำนวนเงินภาษี'], ...pv.map((p, i) => [i + 1, thDay(new Date(p.date)), p.docNo, p.vendor, p.taxId, r2(+p.amount - +p.vat), +p.vat]), ['', '', '', '', 'รวม', S.pBase, S.pVat]], [6, 12, 20, 28, 22, 14, 14]);
  }
  add('บิลซื้อ-ค่าใช้จ่าย', [['วันที่', 'ประเภท', 'หมวด', 'ผู้ขาย', 'เลขที่บิล', 'ยอดรวม', 'VAT', 'มีใบกำกับภาษี', 'จ่ายด้วย', 'หมายเหตุ'], ...[...T.pur].sort((a, b) => a.date - b.date).map(p => [thDay(new Date(p.date)), p.kind === 'goods' ? 'ซื้อสินค้า' : 'ค่าใช้จ่าย', p.cat, p.vendor, p.docNo, +p.amount || 0, +p.vat || 0, p.taxInv ? 'มี' : '', PAY_TH[p.pay] || 'เงินสด', p.note])], [12, 12, 16, 28, 14, 12, 10, 10, 14, 30]);
  add('บิลขาย', [['เลขที่บิล', 'วันที่', 'ลูกค้า', 'ยอดรวม', 'สถานะ', 'จ่ายด้วย', 'วันที่รับเงิน', ...(cfg.on ? ['มูลค่าก่อน VAT', 'VAT', 'ยกเว้น VAT', 'ใบกำกับเต็มรูป'] : [])],
    ...[...T.bills].sort((a, b) => a.date - b.date).map(b => { const t = taxOfBill(b); return [b.doc, thDay(new Date(b.date)), b.customer || '', C.billTotal(b), b.unpaid ? 'ค้างจ่าย' : 'จ่ายแล้ว', b.unpaid ? '' : (payOf(b) === 'transfer' ? 'โอน' : 'เงินสด'), b.paidAt ? thDay(new Date(b.paidAt)) : '', ...(cfg.on ? [t.base, t.vat, t.ex, b.fullInv ? b.fullInv.no : ''] : [])]; })], [10, 12, 22, 12, 10, 10, 12, 14, 10, 12, 14]);
  X.writeFile(wb, `ภาษี-${y + 543}-${String(m).padStart(2, '0')}.xlsx`);
  C.toast('บันทึกไฟล์ Excel แล้ว ส่งให้นักบัญชีได้เลย', 4000);
}

/* ---------- wiring ---------- */
export function openTax() { if (!$('#txMon').value) { const n = new Date(); $('#txMon').value = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`; } if (!T.loaded || T.key !== $('#txMon').value) loadMonth(); else render(); }
function wire() {
  $('#txTabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; T.sec = b.dataset.t; $('#txTabs').querySelectorAll('[data-t]').forEach(x => x.setAttribute('aria-selected', x === b ? 'true' : 'false')); render(); });
  $('#txMon').addEventListener('change', loadMonth); $('#txGo').onclick = loadMonth;
  const out = $('#txOut');
  out.addEventListener('click', async e => {
    const t = e.target;
    if (t.id === 'txXls') { exportXls().catch(err => { console.error(err); C.toast('สร้างไฟล์ไม่สำเร็จ'); }); return; }
    if (t.id === 'tvSave') { saveSet(); return; }
    if (t.id === 'tvNvGo') { const v = $('#tvNvAdd').value.trim(); const p = C.products().find(x => x.name === v); if (!p) { C.toast('ไม่พบสินค้านี้ เลือกจากรายการ'); return; } await C.saveProduct({ ...p, nv: true }); render(); return; }
    if (t.classList.contains('tv-nv')) { const p = C.products().find(x => x.id === t.dataset.id); if (p) { const { nv, ...rest } = p; await C.saveProduct(rest); render(); } return; }
    if (t.id === 'puSave') { savePur(); return; }
    if (t.id === 'puCancel') { PE = null; render(); return; }
    if (t.id === 'puDel') { if (!t.dataset.sure) { t.dataset.sure = 1; t.textContent = 'กดอีกครั้งเพื่อลบ'; return; } const id = PE.id; T.pur = T.pur.filter(x => x.id !== id); PE = null; render(); store.deletePurchase(id).then(() => C.toast('ลบแล้ว')).catch(() => C.toast('ลบไม่สำเร็จ')); return; }
    if (t.id === 'puSeeImg') { t.textContent = 'กำลังโหลด…'; const img = await store.getPurchaseImg(PE.id).catch(() => null); if (img) { PE._img = img; $('#puThumb').innerHTML = `<img src="data:image/jpeg;base64,${img}" class="puimg" alt="รูปบิล">`; } else t.textContent = 'ไม่พบรูป'; return; }
    if (t.classList.contains('puimg')) { t.classList.toggle('big'); return; }
    const row = t.closest('.prow'); if (row && t.closest('.pu-edit')) { PE = { ...T.pur.find(x => x.id === row.dataset.id) }; render(); $('#purBox')?.scrollIntoView({ block: 'start' }); }
  });
  out.addEventListener('change', e => {
    if (e.target.id === 'puImg') { const f = e.target.files && e.target.files[0]; e.target.value = ''; onPurImg(f); }
    if (e.target.id === 'puTI') { $('#puVatRow').hidden = !e.target.checked; if (e.target.checked && !$('#puVat').value && +$('#puAmt').value > 0) $('#puVat').value = r2(+$('#puAmt').value * 7 / 107); }
    if (e.target.id === 'puKind' && e.target.value === 'goods' && !$('#puCat').value) $('#puCat').value = 'ซื้อสินค้า';
  });
  out.addEventListener('toggle', e => { if (e.target.id === 'purBox' && e.target.open && !PE) { PE = {}; } }, true);
  $('#ivOk').onclick = issueInvoice; $('#ivNo2').onclick = () => { $('#invDlg').style.display = 'none'; invBill = null; };
}
