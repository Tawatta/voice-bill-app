/* Full backup (one .zip with every collection + a README that explains it) and restore from that file.
   ตั้งค่า > สำรองข้อมูลทั้งหมด / กู้คืนจากไฟล์สำรอง
   If you add a new Firestore collection to the app or the LINE bot, add it to CORE or MEDIA below and describe it in DESC. */
import { store, cloud, quotaDay } from './store.js';
import { firebaseConfig } from './config.js';

// restore order matters a little: settings and products first, bills after, big photos last
export const CORE = ['config', 'products', 'prices', 'members', 'bills', 'inbox', 'stock', 'stockIn', 'purchases', 'custTax', 'lineLast', 'lineFix', 'lineMsg', 'lineSrc', 'lineDay', 'usage', 'dlvMiss'];
export const MEDIA = ['purchaseImg', 'srcImg', 'voiceClips'];
const FORMAT = 'chokchu-shop-backup';

const TH = {
  config: 'ตั้งค่าร้าน หัว/ท้ายบิล เลขบิล ชื่อลูกค้าที่สอน ราคาล่าสุด LINE', products: 'สินค้า + ชื่อเรียกที่สอน', prices: 'ลูกค้า + ราคาครั้งก่อน + ของที่สั่งประจำ',
  members: 'รายชื่อผู้ใช้แอป', bills: 'บิลขาย', inbox: 'ออเดอร์/บิลร่างจาก LINE', stock: 'สต็อกที่ตั้งไว้', stockIn: 'รับของเข้าสต็อก', purchases: 'บิลซื้อเข้า/ค่าใช้จ่าย',
  custTax: 'ข้อมูลภาษีลูกค้า', lineLast: 'บอท LINE: บิลร่างล่าสุดของแต่ละคน', lineFix: 'บอท LINE: งานแก้บรรทัด', lineMsg: 'บอท LINE: ข้อความที่บอทส่ง', lineSrc: 'บอท LINE: ข้อความต้นฉบับในกลุ่ม',
  lineDay: 'บอท LINE: จดว่าแต่ละข้อความในกลุ่มลงบิลหรือไม่ (เก็บ 5 วัน)', usage: 'ตัวนับโควตาฟรีรายวัน', purchaseImg: 'รูปบิลซื้อเข้า', srcImg: 'รูปตั๋ว/รูปส่งของจาก LINE', voiceClips: 'เสียงสั่งของ',
};

const DESC = {
  config: `One document per setting (document id = name):
- settings: bill header/footer text {title, shop, lines, staff, foot}, nextDoc (fallback bill number), optional tax {vat, rate, inc, name, id, branch, addr}.
- counter: {next} = the next bill number (doc no.). Bills get numbers from a transaction on this document. Restore only ever raises it.
- catalog: compact product list the LINE bot reads instead of 900 product documents {list (one text block), customers[], official[], alias{}}. The app rewrites it by itself.
- custAlias: map typed customer name -> the real customer name.
- lastPrices: the shop's latest selling price per product+unit, key "<product number>|<unit>" -> {u: price per unit, at}.
- line: LINE bot links {users{lineUserId: {...}}, groups{groupId: {...}}, pairCode, pairUntil, richMenu, richMenuId, botUrl, shop, me}. botUrl is written by the bot itself on its first message.
- storage: {photoDays (photos/voice older than this are removed from the cloud), archivedTo, lastBackupAt}.
- sync: {epoch} bumped when products/prices change in bulk so other devices reload their saved copy (not restored; bumped after a restore).`,
  products: `Products. id = "p<old program product number>" for products from the old POS (SabuySoft), random for ones added in the app.
{name, unit (main unit), units[{u: unit name, n: how many small pieces, p: price}], sunit (smallest unit), code, group, rank (how often it sells, higher = more), last (last sold, ms), off (not sold any more), aliases[] (nicknames people typed or said that were taught to mean this product), _at (last change, ms)}.`,
  prices: `One document per customer, id = "c" + FNV-1a hash of the normalised customer name.
{customer (name), items{ key: {u: price per unit, unit, name, at} } where key = "p<id>" or "p<id>~<unit>" (or "n<hash of name>" for unknown products), top[{p: product id, u: unit, n: times ordered, q: usual qty}] (usual order), every (usual days between orders), bills (how many bills), first, lastAt, at, _at}.`,
  members: 'Who may use the app (Firestore rules allow only these). id = Firebase Auth uid. {name, created, by}. Logins are name@shop.local (ascii names) or "u"+hex(utf8 name)@shop.local; passwords live in Firebase Authentication, NOT in this file.',
  bills: `Sales bills (receipts). {doc (bill number shown on paper), date, created (ms), customer, items[{name, qty, unit, each (price per unit or ''), price (line total, '' = not known yet), pid (product id)}], total, unpaid (true = not paid yet), paidAt, payHow ('slip' = slip came back, still owed; 'cash' | 'transfer' = received; 'prepaid' = paid when ordering; ignore it when it disagrees with unpaid), printedAt, by (who made it),
void/voidAt/voidBy/wasUnpaid (cancelled bill; not counted in sales), from ('line' when it came from the LINE bot), key (secret for the bot's print link), got, urgent, deliveredAt/deliveredBy/deliveredImg (photo of the delivered bill posted in the LINE group), imgId (photo of the original ticket in srcImg), raw/orig (original order text), pgs (photos when the ticket had several: i = srcImg id), sumT (grand total written on the ticket)}.`,
  inbox: 'Orders from LINE that are not bills yet. {status: new|draft|done, items[...] (same as bill items), customer, orig (raw order text + later replies), origKind, imgId/imgKey (photo in srcImg), unsure, first/at/okAt (ms), from LINE user/group ids, ...}.',
  stock: 'Rough stock per tracked product, id = product id. {base (count at baseAt, in main unit), baseAt, low (warn below), unit, conv[{u: sub unit, n: sub units per main unit}], re (true = this was a repeat count)}. Left = base + stockIn since baseAt - sold in bills since baseAt.',
  stockIn: 'Goods received into stock. {pid, qty (main unit), at, by}. Ids "buy_<purchase id>_<n>" come from a purchase bill.',
  purchases: 'Money paid out: supplier bills and expenses. {date, vendor, docNo, kind: goods|expense, cat, total, note, items[{pid, name, qty, unit, each, total}], stockIds[], hasImg}. Used for profit and loss (cost = latest purchase price per small unit).',
  custTax: 'Customer tax details for full tax invoices (only if the tax feature is used).',
  lineLast: 'LINE bot memory: the latest open draft per LINE user / group member (so "แก้ ..." edits it).',
  lineFix: 'LINE bot memory: pending "fix this line" choices.',
  lineMsg: 'LINE bot memory: message id the bot sent -> draft id (a quote-reply on it edits that draft).',
  lineSrc: 'LINE bot memory: group message id -> draft id (a reply on the original ticket edits that draft).',
  lineDay: 'What the bot did with each message of the LINE group, id = LINE message id, removed after 5 days. {at, type, text, who, st: wait|bill|dlv|skip, draft (= tk of the draft/bill), ref (bill id it answers or proves), why, sus (1 = could be a ticket), heard, key, ok/okBy (checked in the app: not a ticket)}.',
  usage: 'Daily counters of Firestore reads/writes and AI calls, id = US Pacific day (quota resets at midnight Pacific = 15:00 Thai time in winter). Not restored by default.',
  purchaseImg: 'Photo of a purchase bill, id = purchase id. {img (base64 JPEG), bytes, at}.',
  srcImg: 'Photos from LINE (order tickets, delivered-bill proof), id = imgId used by inbox/bills. {b64 (base64 image) or msgId when too big, type, bytes, at}. Removed from the cloud after config/storage.photoDays.',
  voiceClips: 'Voice orders kept to improve speech reading later. {audio (base64), mime, heard (what speech-to-text heard), final (the bill text after fixing), bytes, at}.',
};

const json = docs => '[\n' + docs.map(d => JSON.stringify(d)).join(',\n') + '\n]\n';
const pad = n => String(n).padStart(4, '0');
const isMapKey = k => /[|~\s]|^[pnc]?\d|[^\x00-\x7f]|^[A-Za-z0-9_-]{16,}$/.test(k);

// which fields really exist (so the README is right even for fields added after this was written)
function shape(acc, v, path, depth) {
  const t = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
  if (path) (acc[path] = acc[path] || new Set()).add(t);
  if (depth >= 3 || !v || typeof v !== 'object') return;
  if (Array.isArray(v)) { for (const x of v.slice(0, 40)) if (x && typeof x === 'object' && !Array.isArray(x)) shape(acc, x, path + '[]', depth + 1); return; }
  const ks = Object.keys(v);
  if (path && (ks.length > 25 || ks.some(isMapKey))) { for (const k of ks.slice(0, 30)) shape(acc, v[k], path + '{*}', depth + 1); return; }
  for (const k of ks) shape(acc, v[k], path ? path + '.' + k : k, depth + 1);
}
const shapeText = acc => Object.entries(acc).slice(0, 90).map(([k, s]) => `  ${k}: ${[...s].join('|')}`).join('\n');
const cut = v => typeof v === 'string' ? (v.length > 160 ? v.slice(0, 120) + `…(${v.length} chars)` : v) : Array.isArray(v) ? v.slice(0, 3).map(cut).concat(v.length > 3 ? [`…(${v.length} items)`] : []) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 25).map(([k, x]) => [k, cut(x)])) : v;

function readme(man, info) {
  const d = new Date(man.createdAt);
  const rows = Object.entries(man.collections).map(([c, x]) => `| ${c} | ${x.count} | ${x.files.length > 1 ? x.files[0].replace(/part-0001/, 'part-*') : x.files[0] || '-'} | ${TH[c] || ''} |`).join('\n');
  const per = Object.keys(man.collections).map(c => {
    const i = info[c] || {};
    return `### ${c} (${man.collections[c].count})\n${DESC[c] || '(no description yet)'}\n\nFields seen in this backup:\n\`\`\`\n${i.fields || '  (empty)'}\n\`\`\`\n${i.sample ? `Example (long text cut):\n\`\`\`json\n${i.sample}\n\`\`\`\n` : ''}`;
  }).join('\n');
  return `# ไฟล์สำรองข้อมูลร้านโชคชู (ทั้งหมด)

สร้างเมื่อ ${d.toLocaleString('th-TH')} โดย ${man.by || '-'} จากแอป ${man.app.url}

## สำหรับคนในร้าน
- ไฟล์นี้คือข้อมูลทุกอย่างของแอปลงบิล: บิลขาย ออเดอร์จาก LINE สินค้าและชื่อเรียกที่สอนไว้ ลูกค้าและราคาครั้งก่อน สต็อก ซื้อเข้า ผู้ใช้ ตั้งค่าหัว/ท้ายบิล${man.includesMedia ? ' รูปและเสียง' : ''}
- เก็บไว้หลายที่ (คอม + Google Drive) และกดสำรองใหม่เดือนละครั้ง
- ดูง่ายๆ ด้วย Excel: โฟลเดอร์ "อ่านง่าย" (บิลทั้งหมด.csv, สินค้า.csv)
- กู้คืน: เปิดแอป > เมนู > ตั้งค่า > "กู้คืนจากไฟล์สำรอง" แล้วเลือกไฟล์ .zip นี้ (ไม่ต้องแตกไฟล์)
- ถ้าแอปหายทั้งหมดหรืออยากทำแอปใหม่: ส่งไฟล์ .zip นี้ให้ Claude แล้วบอกว่า "นี่คือไฟล์สำรองร้านโชคชู ช่วยอ่าน README แล้วทำแอปลงบิลกลับมา/กู้ข้อมูลให้"
- ในไฟล์ไม่มีรหัสผ่านและกุญแจลับ (LINE, Gemini) ต้องใส่ใหม่เองถ้าย้ายไปที่ใหม่ (ดูหัวข้อ "Not in this file")

---

# For Claude / a developer: how to read and rebuild

## What the app is
A family grocery wholesale shop in Thailand${info.shop ? ` ("${info.shop}")` : ''}. The warehouse ships by case (ลัง) and the front shop sells pieces.
Orders arrive as LINE messages (typed text, voice, photos of handwritten tickets) and by voice/typing in the app. The app turns them into
80 mm thermal "บิลเงินสด" receipts, tracks paid/unpaid, sales summaries, rough stock, purchases and profit. UI language is Thai; users are non-technical.

- Web app (PWA): ${man.app.url} , source ${man.app.repo} (public repo, version ${man.app.version}). Plain JS bundled with esbuild, Firebase JS SDK.
- Database: Google Firebase project "${man.firebaseProjectId}", Cloud Firestore (asia-southeast1), free Spark plan (50k reads / 20k writes / 20k deletes per day).
- Login: Firebase Authentication email/password. Users type only a name; it maps to name@shop.local. Firestore rules allow only uids listed in \`members\`.
- LINE bot: Cloudflare Worker (folder line-bot/ in the repo) for the shop\'s own LINE Official Account. It reads orders with Google Gemini and writes \`inbox\`/\`bills\`.
- Old POS program "สบายซอฟต์" (SabuySoft) history was imported once: product units/pack sizes, customers' usual orders and last prices are already inside \`products\`, \`prices\` and \`config/lastPrices\`.

## Files in this zip
- \`manifest.json\`: format "${FORMAT}" v${man.formatVersion}, time, counts per collection, file list.
- \`data/<collection>.json\`: a JSON array, one Firestore document per line: \`{"id": "<document id>", "data": { ...fields }}\`.
- \`data/<collection>/part-0001.json\` …: same format, split in parts (photos and voice, which are big base64 strings).
- \`อ่านง่าย/บิลทั้งหมด.csv\`, \`อ่านง่าย/สินค้า.csv\`: human-readable copies for Excel (not used by restore).

Value conventions: times are numbers in ms since 1970 (JavaScript Date.now(); the shop is in UTC+7). Money is Thai baht as plain numbers.
An empty string '' for a price means "not known yet". Rare Firestore types are tagged: \`{"$ts": ms}\` timestamp, \`{"$geo": [lat, lng]}\`, \`{"$bytes": base64}\`, \`{"$ref": "path"}\`.

| collection | documents | file | meaning |
|---|---|---|---|
${rows}

## Collections
${per}

## Not in this file (must be set up again when moving to a new place)
- Passwords of app users (Firebase Authentication). The \`members\` list has names and old uids only; in a new Firebase project create the users again (app > ตั้งค่า > ผู้ใช้) — new accounts get new uids.
- Cloudflare Worker secrets: LINE_CHANNEL_SECRET, LINE_TOKEN (LINE Developers console, channel of the bot), GEMINI_KEY (Google AI Studio), BOT_PASSWORD (password of app user "linebot"), optional GEMINI_PAID_KEY, TYPHOON_KEY. Worker vars: PROJECT_ID, FIREBASE_API_KEY, AI_MODEL, IMAGE_MODEL.
- Firebase web config (public, in the repo at src/config.js), App Check / reCAPTCHA key, GitHub Pages and Cloudflare settings, LINE OA settings (webhook URL = <worker>/webhook).
- Firestore security rules: firestore.rules in the repo.

## Restore
- Same Firebase project: app > เมนู > ตั้งค่า > "กู้คืนจากไฟล์สำรอง", pick this .zip. Documents with the same id are replaced by the file's version; nothing is deleted.
  Writes go in batches and stop before the daily free limit; open the same file again the next day (after 15:00 Thai time) and it continues where it stopped.
  \`members\` and \`usage\` are skipped unless ticked. \`config/counter\` only goes up. \`config/sync\` is bumped so every device reloads products and prices.
- New Firebase project: create project + Firestore + Email/Password auth, paste firestore.rules, register a web app and put its config in src/config.js,
  create your own user and add a document \`members/<your uid>\` {name} by hand in the console, deploy the app (GitHub Pages workflow in the repo), add the site domain
  to Auth authorized domains, log in, then restore from this file. Recreate other users in the app. Set up the LINE bot Worker with the secrets above
  (also create app user "linebot" with BOT_PASSWORD), set the LINE webhook, then re-pair the LINE group/users from app > ตั้งค่า > LINE if needed.
- Without the repo: everything the shop knows is in this file; the repo only holds code. Rebuild an app that reads these collections with the meanings above.
`;
}

export function initBackup(ctx) {
  const { $, toast, esc, fmtN, fmtMB, billRows, csvCell, canRestore, version } = ctx;
  const say = (el, m) => { el.innerHTML = m; };
  const dl = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 8000); };
  const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };
  const csv = rows => '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');

  function showLast() {
    const t = +localStorage.getItem('fullBackupAt') || 0, el = $('#fbLast'); if (!el) return;
    if (!t) { el.textContent = 'ยังไม่เคยสำรองทั้งหมดจากเครื่องนี้'; return; }
    const days = Math.floor((Date.now() - t) / 864e5);
    el.textContent = `สำรองล่าสุดจากเครื่องนี้: ${new Date(t).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}${days >= 30 ? ` (${days} วันแล้ว ควรสำรองใหม่)` : ''}`;
  }

  async function runBackup(withMedia, msg) {
    const f = await import('fflate');
    const chunks = []; let zipErr = null;
    const zip = new f.Zip((err, d) => { if (err) zipErr = err; else chunks.push(d); });
    const add = (path, data, deflate = true) => { const e = deflate ? new f.ZipDeflate(path, { level: 6 }) : new f.ZipPassThrough(path); zip.add(e); e.push(typeof data === 'string' ? new TextEncoder().encode(data) : data, true); };
    const u = store.user && store.user();
    const man = { format: FORMAT, formatVersion: 1, createdAt: Date.now(), by: (u && u.name) || '', app: { url: location.origin + location.pathname, repo: 'https://github.com/Tawatta/voice-bill-app', version },
      firebaseProjectId: (firebaseConfig && firebaseConfig.projectId) || '(demo, this browser only)', includesMedia: !!withMedia, collections: {} };
    const info = {}; let reads = 0, bills = [], products = [];
    for (const c of CORE) {
      say(msg, `กำลังอ่าน${TH[c] ? ` <b>${esc(TH[c])}</b>` : ''}…`);
      const docs = await store.dumpCollection(c, { onPage: n => { reads += Math.max(1, n); } });
      const acc = {}; for (const x of docs) shape(acc, x.data, '', 0);
      info[c] = { fields: shapeText(acc), sample: docs[0] ? JSON.stringify(cut(docs[0]), null, 1) : '' };
      man.collections[c] = { count: docs.length, files: [`data/${c}.json`] };
      add(`data/${c}.json`, json(docs));
      if (c === 'bills') bills = docs.map(x => ({ ...x.data, id: x.id }));
      if (c === 'products') products = docs;
      if (c === 'config') { const st = docs.find(x => x.id === 'settings'); info.shop = st && st.data && [st.data.shop, ...(String(st.data.lines || '').split('\n').slice(0, 1))].filter(Boolean).join(', '); }
    }
    let mediaBytes = 0;
    if (withMedia) for (const c of MEDIA) {
      let part = 0, n = 0; const acc = {}; let sample = '';
      man.collections[c] = { count: 0, files: [] };
      await store.dumpCollection(c, { n: 20, onPage: k => { reads += Math.max(1, k); }, each: async page => {
        if (!page.length) return;
        part++; n += page.length; const s = json(page); mediaBytes += s.length;
        for (const x of page) shape(acc, x.data, '', 0);
        if (!sample) sample = JSON.stringify(cut(page[0]), null, 1);
        const path = `data/${c}/part-${pad(part)}.json`; man.collections[c].files.push(path); add(path, s, false);
        say(msg, `กำลังอ่าน <b>${esc(TH[c])}</b>… ${fmtN(n)} รายการ (${fmtMB(mediaBytes)})`);
      } });
      man.collections[c].count = n; info[c] = { fields: shapeText(acc), sample };
    }
    say(msg, 'กำลังรวมไฟล์…');
    if (bills.length) add('อ่านง่าย/บิลทั้งหมด.csv', csv(billRows(bills)));
    if (products.length) add('อ่านง่าย/สินค้า.csv', csv([['รหัส', 'ชื่อสินค้า', 'หน่วยหลัก', 'หน่วยทั้งหมด', 'กลุ่ม', 'ชื่อเรียกที่สอน', 'เลิกขาย']].concat(
      products.map(({ id, data: p }) => [id, p.name, p.unit, (p.units || []).map(x => `${x.u}=${x.n}${x.p ? ' @' + x.p : ''}`).join(' / '), p.group || '', (p.aliases || []).join(' / '), p.off ? 'ใช่' : '']))));
    man.reads = reads;
    add('manifest.json', JSON.stringify(man, null, 1));
    add('README.md', readme(man, info));
    zip.end();
    if (zipErr) throw zipErr;
    const blob = new Blob(chunks, { type: 'application/zip' });
    const name = `chokchu-backup-${stamp()}.zip`;
    dl(blob, name);
    localStorage.setItem('fullBackupAt', String(man.createdAt));
    if (cloud && store.saveStorageCfg) store.saveStorageCfg({ lastBackupAt: man.createdAt, lastBackupBy: man.by }).catch(() => {});
    const total = Object.values(man.collections).reduce((s, x) => s + x.count, 0);
    return { name, size: blob.size, total, man };
  }

  const fbGo = $('#fbGo');
  if (fbGo) fbGo.onclick = async () => {
    const msg = $('#fbMsg'); fbGo.disabled = true;
    try {
      const r = await runBackup($('#fbMedia').checked, msg);
      const c = r.man.collections;
      say(msg, `✅ ดาวน์โหลดแล้ว <b>${esc(r.name)}</b> (${fmtMB(r.size)}) ดูในโฟลเดอร์ดาวน์โหลด<br>บิล ${fmtN(c.bills.count)} · สินค้า ${fmtN(c.products.count)} · ลูกค้า ${fmtN(c.prices.count)} · ออเดอร์ LINE ${fmtN(c.inbox.count)}${c.srcImg ? ` · รูป ${fmtN(c.srcImg.count + c.purchaseImg.count)} · เสียง ${fmtN(c.voiceClips.count)}` : ''} · รวม ${fmtN(r.total)} รายการ<br>เก็บไฟล์นี้ไว้ในคอมและ Google Drive`);
      showLast();
    } catch (e) { console.error(e); say(msg, 'สำรองไม่สำเร็จ (' + esc(e.code || e.message || e) + ') ลองใหม่อีกครั้ง หรือเอาติ๊ก "รวมรูปและเสียง" ออก'); }
    finally { fbGo.disabled = false; }
  };
  showLast();

  /* ---------- restore ---------- */
  const DAY_CAP = 15000;               // most writes one restore run may use per day (free limit is 20,000; leave room for the shop's own work)
  let plan = null;
  const box = $('#restoreBox');
  const showBox = () => { if (box) box.hidden = !canRestore(); };
  showBox();

  async function openFile(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf[0] === 0x7b || /\.json$/i.test(file.name)) { // older small backup (.json made before "เริ่มใหม่")
      const o = JSON.parse(new TextDecoder().decode(buf));
      const cols = {};
      for (const c of ['bills', 'inbox', 'stock', 'stockIn', 'prices', 'purchases']) if (Array.isArray(o[c])) cols[c] = o[c].map(({ id, ...d }) => ({ id: String(id), data: d }));
      if (!Object.keys(cols).length) throw new Error('ไม่ใช่ไฟล์สำรองของแอปนี้');
      return { key: 'json|' + (o.at || 0) + '|' + file.size, created: o.at || 0, by: '', counter: o.counter && +o.counter.next || 0, get: async c => cols[c] || [], counts: Object.fromEntries(Object.entries(cols).map(([c, d]) => [c, d.length])), media: false };
    }
    const f = await import('fflate');
    const files = await new Promise((res, rej) => f.unzip(buf, (e, r) => e ? rej(e) : res(r)));
    if (!files['manifest.json']) throw new Error('ไม่ใช่ไฟล์สำรองของแอปนี้ (ไม่มี manifest.json)');
    const man = JSON.parse(new TextDecoder().decode(files['manifest.json']));
    if (man.format !== FORMAT) throw new Error('ไม่ใช่ไฟล์สำรองของแอปนี้');
    const cache = {};
    const get = async c => {
      if (cache[c]) return cache[c];
      const out = [];
      for (const p of (man.collections[c] || {}).files || []) { if (files[p]) out.push(...JSON.parse(new TextDecoder().decode(files[p]))); }
      return (cache[c] = out);
    };
    const counts = Object.fromEntries(Object.entries(man.collections).map(([c, x]) => [c, x.count]));
    return { key: man.createdAt + '|' + file.size, created: man.createdAt, by: man.by, project: man.firebaseProjectId, get, counts, media: MEDIA.some(c => counts[c] > 0) };
  }

  const job = () => { try { return JSON.parse(localStorage.getItem('restoreJob') || 'null'); } catch { return null; } };
  const chosen = () => {
    if (!plan) return [];
    const off = new Set();
    if (!$('#rcMembers').checked) off.add('members');
    if (!$('#rcUsage').checked) off.add('usage');
    if (!$('#rcMedia').checked) MEDIA.forEach(c => off.add(c));
    return [...CORE, ...MEDIA].filter(c => plan.counts[c] > 0 && !off.has(c));
  };
  function renderPlan() {
    const el = $('#rcPlan'); if (!plan) { el.hidden = true; return; }
    const j = job(), same = j && j.key === plan.key;
    const list = chosen(), done = c => same ? Math.min(j.done[c] || 0, plan.counts[c]) : 0;
    const left = list.reduce((s, c) => s + plan.counts[c] - done(c), 0);
    const days = Math.max(1, Math.ceil(left / DAY_CAP));
    $('#rcSum').innerHTML = `<b>ไฟล์สำรองวันที่ ${plan.created ? new Date(plan.created).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' }) : '-'}</b>${plan.by ? ` โดย ${esc(plan.by)}` : ''}`
      + (plan.project && firebaseConfig && plan.project !== firebaseConfig.projectId ? `<br>⚠️ ไฟล์นี้มาจากฐานข้อมูลอื่น (${esc(plan.project)})` : '')
      + `<div class="clist" style="margin-top:6px">${[...CORE, ...MEDIA].filter(c => plan.counts[c] > 0).map(c => `<div class="crow"><span style="flex:1">${list.includes(c) ? '' : '<s>'}${esc(TH[c] || c)}${list.includes(c) ? '' : '</s>'}</span><em>${fmtN(plan.counts[c])}${done(c) ? ` (ทำแล้ว ${fmtN(done(c))})` : ''}</em></div>`).join('')}</div>`
      + `<p class="small" style="margin:6px 0 0">${same && left < list.reduce((s, c) => s + plan.counts[c], 0) ? 'จะทำต่อจากที่ค้างไว้ · ' : ''}ต้องบันทึก ${fmtN(left)} รายการ${days > 1 ? ` · โควตาฟรีวันละไม่เกิน ${fmtN(DAY_CAP)} จึงต้องทำ ${days} วัน (วันต่อไปเปิดไฟล์เดิมแล้วกดอีกครั้ง หลัง 15:00 น.)` : ' · เสร็จได้ในวันนี้'}</p>`;
    $('#rcMediaRow').hidden = !plan.media;
    el.hidden = false;
    $('#rcGo').disabled = $('#rcWord').value.trim() !== 'กู้คืน' || !left;
  }

  if (box) {
    $('#rcPick').onclick = () => $('#rcFile').click();
    $('#rcFile').addEventListener('change', async e => {
      const file = e.target.files[0]; e.target.value = ''; if (!file) return;
      const msg = $('#rcMsg'); say(msg, 'กำลังเปิดไฟล์…'); plan = null; renderPlan();
      try { plan = await openFile(file); say(msg, ''); renderPlan(); }
      catch (err) { console.error(err); say(msg, 'เปิดไฟล์ไม่ได้: ' + esc(err.message || err)); }
    });
    for (const id of ['#rcMembers', '#rcUsage', '#rcMedia']) $(id).addEventListener('change', renderPlan);
    $('#rcWord').addEventListener('input', renderPlan);
    $('#rcGo').onclick = async () => {
      if (!plan || $('#rcWord').value.trim() !== 'กู้คืน') return;
      const btn = $('#rcGo'), msg = $('#rcMsg'); btn.disabled = true; $('#rcPick').disabled = true;
      try {
        let j = job(); if (!j || j.key !== plan.key) j = { key: plan.key, done: {} };
        const saveJob = () => localStorage.setItem('restoreJob', JSON.stringify(j));
        if ($('#rcFirst').checked && !j.backedUp) { await runBackup(false, msg); j.backedUp = true; saveJob(); }
        // how many writes are still free today (the app and the LINE bot count their own use in usage/<day>)
        let usedToday = 0;
        try { if (cloud && store.usageDays) { await store.flushUsage?.(); const [t] = await store.usageDays(1); usedToday = +t.w || 0; } } catch {}
        const allow = cloud ? Math.max(0, Math.min(DAY_CAP, 19000 - usedToday)) : Infinity;
        let wrote = 0, counter = plan.counter || 0, stopped = false;
        for (const c of chosen()) {
          let docs = await plan.get(c);
          if (c === 'config') { const ctr = docs.find(x => x.id === 'counter'); if (ctr) counter = Math.max(counter, +ctr.data.next || 0); docs = docs.filter(x => x.id !== 'counter' && x.id !== 'sync'); }
          const step = MEDIA.includes(c) ? 20 : 300;
          for (let i = Math.min(j.done[c] || 0, docs.length); i < docs.length; i += step) {
            const part = docs.slice(i, i + step);
            if (wrote + part.length > allow) { stopped = true; break; }
            await store.restoreDocs(c, part);
            wrote += part.length; j.done[c] = i + part.length; saveJob();
            say(msg, `กำลังกู้คืน <b>${esc(TH[c] || c)}</b> ${fmtN(j.done[c])}/${fmtN(docs.length)} · บันทึกไปแล้ว ${fmtN(wrote)} รายการ`);
          }
          if (stopped) break;
          j.done[c] = Math.max(j.done[c] || 0, plan.counts[c]); saveJob();
        }
        if (counter) await store.raiseCounter(counter);
        await store.bumpSync();
        await store.flushUsage?.();
        if (stopped) {
          say(msg, `⏸ วันนี้กู้คืนไปแล้ว ${fmtN(wrote)} รายการ หยุดไว้ก่อนไม่ให้เกินโควตาฟรี<br><b>พรุ่งนี้หลัง 15:00 น.</b> เข้าหน้านี้ เลือกไฟล์เดิม พิมพ์ กู้คืน แล้วกดอีกครั้ง จะทำต่อจากที่ค้าง`);
          renderPlan();
        } else {
          localStorage.removeItem('restoreJob');
          say(msg, `✅ กู้คืนเสร็จแล้ว (${fmtN(wrote)} รายการ) · กำลังโหลดแอปใหม่…`);
          toast('กู้คืนเสร็จแล้ว', 4000);
          setTimeout(() => location.reload(), 2500);
        }
      } catch (e) { console.error(e); say(msg, 'กู้คืนไม่สำเร็จ (' + esc(e.code || e.message || e) + ') ที่ทำไปแล้วไม่หาย กดอีกครั้งจะทำต่อจากที่ค้าง'); renderPlan(); }
      finally { $('#rcPick').disabled = false; }
    };
  }
  return { showBox };
}
