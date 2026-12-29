// Data layer: Firebase (shared across devices) when config is filled in, otherwise this browser only.
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc as setDoc0, deleteDoc as deleteDoc0, onSnapshot, query, where, orderBy, limit, getDocs as getDocs0, getDoc as getDoc0,
  runTransaction as runTransaction0, writeBatch as writeBatch0, updateDoc as updateDoc0, deleteField, getDocsFromCache, increment,
  getCountFromServer, getAggregateFromServer, count, sum, startAfter, connectFirestoreEmulator,
  getDocsFromServer, documentId, arrayUnion, Timestamp, GeoPoint, Bytes, DocumentReference,
} from 'firebase/firestore';
import { firebaseConfig, LOGIN_DOMAIN } from './config.js';
import { allPages } from './pages.js';
import { deviceTag } from './edits.js';

/* The newest bills every page works from (ออเดอร์ goes back 3 days): enough for about 50 bills a day. */
const RECENT = 150;

export const cloud = !!(firebaseConfig && firebaseConfig.apiKey);

/* ---- usage counter: roughly how much of Firestore's free daily quota this device uses ----
   Free plan: 50,000 reads / 20,000 writes / 20,000 deletes a day, reset at midnight US Pacific time (15:00 Thai time in winter).
   Each device adds its share to usage/<Pacific day> every few minutes; the LINE bot adds its own. */
const U = { r: 0, w: 0, d: 0 };
const cntSnap = (s, first) => { if (!s || (s.metadata && s.metadata.fromCache)) return; U.r += 'docs' in s ? (first ? Math.max(1, s.size) : s.docChanges().length) : 1; };
const getDocs = async q => { const s = await getDocs0(q); cntSnap(s, true); return s; };
const getDoc = async r => { const s = await getDoc0(r); cntSnap(s, true); return s; };
const setDoc = (...a) => { U.w++; return setDoc0(...a); };
const updateDoc = (...a) => { U.w++; return updateDoc0(...a); };
const deleteDoc = (...a) => { U.d++; return deleteDoc0(...a); };
const runTransaction = (db, fn) => { U.r++; U.w++; return runTransaction0(db, fn); };
const writeBatch = db => {
  const b = writeBatch0(db);
  return { set: (...a) => { U.w++; return b.set(...a); }, update: (...a) => { U.w++; return b.update(...a); }, delete: (...a) => { U.d++; return b.delete(...a); }, commit: () => b.commit() };
};
/* Full backup: Firestore values that JSON can't hold are written as small tagged objects and turned back on restore.
   The app itself only stores numbers (ms since 1970), strings, booleans, arrays and maps, so these are rare. */
export const encVal = v => {
  if (v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(encVal);
  if (v instanceof Timestamp) return { $ts: v.toMillis() };
  if (v instanceof GeoPoint) return { $geo: [v.latitude, v.longitude] };
  if (v instanceof Bytes) return { $bytes: v.toBase64() };
  if (v instanceof DocumentReference) return { $ref: v.path };
  const o = {}; for (const k of Object.keys(v)) o[k] = encVal(v[k]); return o;
};
export function quotaDay(t = Date.now()) { return new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }

// A login name (Thai is fine) becomes an email Firebase accepts: plain a-z/0-9 names stay readable,
// anything else is hex-encoded so it always maps to the same address.
export function nameToEmail(name) {
  const n = name.trim();
  if (n.includes('@')) return n;
  const low = n.toLowerCase();
  if (/^[a-z0-9._-]+$/.test(low)) return low + '@' + LOGIN_DOMAIN;
  return 'u' + [...new TextEncoder().encode(low)].map(b => b.toString(16).padStart(2, '0')).join('') + '@' + LOGIN_DOMAIN;
}

const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('shop_' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('shop_' + k, JSON.stringify(v)); } catch {} },
};

function localStore() {
  const subs = { products: [], settings: [], bills: [], prices: [] };
  const emit = (k, v) => subs[k].forEach(f => f(v));
  const all = k => LS.get(k, k === 'settings' ? null : (k === 'prices' ? {} : []));
  return {
    user: () => ({ name: 'เครื่องนี้' }),
    onAuth(cb) { cb({ name: 'เครื่องนี้' }); },
    async login() {}, async logout() {}, isMember: async () => true,
    onProducts(cb) { subs.products.push(cb); cb(all('products')); },
    async saveProduct(p) { const a = all('products').filter(x => x.id !== p.id); a.push(p); LS.set('products', a); emit('products', a); },
    async saveProducts(list) { const ids = new Set(list.map(p => p.id)); const a = all('products').filter(x => !ids.has(x.id)).concat(list); LS.set('products', a); emit('products', a); },
    async deleteProduct(id) { const a = all('products').filter(x => x.id !== id); LS.set('products', a); emit('products', a); },
    onSettings(cb) { subs.settings.push(cb); cb(all('settings')); },
    async saveSettings(s) { LS.set('settings', s); emit('settings', s); },
    onRecentBills(cb) { subs.bills.push(cb); cb(all('bills').slice(0, RECENT)); },
    async saveBill(b) { const a = all('bills').filter(x => x.id !== b.id); a.push(b); a.sort((x, y) => y.created - x.created); LS.set('bills', a.slice(0, 3000)); emit('bills', a.slice(0, RECENT)); },
    async patchBill(id, f) { const a = all('bills'); const i = a.findIndex(x => x.id === id); if (i >= 0) { a[i] = { ...a[i], ...f }; LS.set('bills', a); emit('bills', a.slice(0, RECENT)); } },
    async editBill(id, f, old) { const b = all('bills').find(x => x.id === id) || {}; return this.patchBill(id, { ...f, ...(old ? { edits: [...(b.edits || []), old] } : {}) }); },
    async loadRange(from, to) { return all('bills').filter(b => b.created >= from && b.created < to); },
    async loadUnpaid() { return all('bills').filter(b => b.unpaid); },
    async loadPaid(from) { return all('bills').filter(b => b.paidAt >= from); },
    onPrices(cb) { subs.prices.push(cb); cb(all('prices')); },
    onStock(cb) { (subs.stock = subs.stock || []).push(cb); cb(LS.get('stock', {}), LS.get('stockIn', [])); },
    async saveStock(pid, d) { const o = LS.get('stock', {}); if (d) o[pid] = d; else delete o[pid]; LS.set('stock', o); (subs.stock || []).forEach(f => f(o, LS.get('stockIn', []))); },
    async addStockIn(r) { const a = LS.get('stockIn', []).filter(x => !r.id || x.id !== r.id); a.push(r); LS.set('stockIn', a); (subs.stock || []).forEach(f => f(LS.get('stock', {}), a)); },
    async savePrice(k, d) { const o = all('prices'); o[k] = d; LS.set('prices', o); emit('prices', o); },
    onCustAlias(cb) { (subs.ca = subs.ca || []).push(cb); cb(LS.get('custAlias', {})); },
    async saveCustAlias(m) { const o = { ...LS.get('custAlias', {}), ...m }; LS.set('custAlias', o); (subs.ca || []).forEach(f => f(o)); },
    async savePriceDocs(list) { const o = all('prices'); for (const [k, d] of list) o[k] = d; LS.set('prices', o); emit('prices', o); },
    onLastPrices(cb) { (subs.lastP = subs.lastP || []).push(cb); cb(LS.get('lastPrices', {})); },
    async saveLastPrices(m) { const o = { ...LS.get('lastPrices', {}), ...m }; LS.set('lastPrices', o); (subs.lastP || []).forEach(f => f(o)); },
    async backupData() { const o = {}; for (const k of ['bills', 'prices', 'stock', 'stockIn', 'settings']) o[k] = LS.get(k, null); return o; },
    async resetData(opt = {}) {
      LS.set('bills', []); if (opt.stock) { LS.set('stock', {}); LS.set('stockIn', []); }
      if (opt.prices) LS.set('prices', {});
      const s = all('settings') || {}; LS.set('settings', { ...s, nextDoc: 1 });
    },
    /* ---- purchases (bills the shop pays: goods from suppliers, expenses) ---- */
    async loadPurchases(from, to) { return LS.get('purchases', []).filter(p => p.date >= from && p.date < to).sort((a, b) => a.date - b.date); },
    async savePurchase(p) { const a = LS.get('purchases', []).filter(x => x.id !== p.id); a.push(p); LS.set('purchases', a); },
    async deletePurchase(id) { LS.set('purchases', LS.get('purchases', []).filter(x => x.id !== id)); const o = LS.get('purchaseImg', {}); delete o[id]; LS.set('purchaseImg', o); },
    async savePurchaseImg(id, img) { const o = LS.get('purchaseImg', {}); o[id] = img; LS.set('purchaseImg', o); },
    async getPurchaseImg(id) { return LS.get('purchaseImg', {})[id] || null; },
    async removeStockIn(id) { const a = LS.get('stockIn', []).filter(x => x.id !== id); LS.set('stockIn', a); (subs.stock || []).forEach(f => f(LS.get('stock', {}), a)); },
    // full backup in demo mode: this browser's saved data in the same shape as the cloud collections
    async dumpCollection(c, opt = {}) {
      const arr = k => LS.get(k, []).map(({ id, ...d }) => ({ id: String(id), data: d }));
      const obj = k => Object.entries(LS.get(k, {}) || {}).map(([id, d]) => ({ id, data: typeof d === 'object' ? d : { img: d } }));
      const m = { bills: () => arr('bills'), products: () => arr('products'), purchases: () => arr('purchases'), stockIn: () => arr('stockIn'),
        prices: () => obj('prices'), stock: () => obj('stock'), purchaseImg: () => obj('purchaseImg'),
        config: () => [['settings', all('settings')], ['custAlias', LS.get('custAlias', null)], ['lastPrices', LS.get('lastPrices', null)]].filter(x => x[1]).map(([id, data]) => ({ id, data })) };
      const out = m[c] ? m[c]() : [];
      if (opt.each) { await opt.each(out); return []; }
      return out;
    },
    async restoreDocs(c, docs) {
      const put = (k, isObj) => { if (isObj) { const o = LS.get(k, {}) || {}; for (const x of docs) o[x.id] = k === 'purchaseImg' ? x.data.img : x.data; LS.set(k, o); } else { const ids = new Set(docs.map(x => x.id)); LS.set(k, LS.get(k, []).filter(x => !ids.has(String(x.id))).concat(docs.map(x => ({ ...x.data, id: x.id })))); } };
      if (['bills', 'products', 'purchases', 'stockIn'].includes(c)) put(c, false);
      else if (['prices', 'stock', 'purchaseImg'].includes(c)) put(c, true);
      else if (c === 'config') for (const x of docs) if (['settings', 'custAlias', 'lastPrices'].includes(x.id)) LS.set(x.id, x.data);
      return docs.length;
    },
    async raiseCounter() {},
    async bumpSync() {},
    onInbox(cb) { (subs.inbox = subs.inbox || []).push(cb); cb(LS.get('inbox', [])); },
    async deleteInbox(id) { const a = LS.get('inbox', []).filter(x => x.id !== id); LS.set('inbox', a); (subs.inbox || []).forEach(f => f(a)); },
    async saveInbox(id, f, isNew) { const a = LS.get('inbox', []); const i = a.findIndex(x => x.id === id); if (i < 0 && !isNew) throw new Error('not-found'); const n = i < 0 ? [...a, { ...f, id }] : a.map((x, j) => j === i ? { ...x, ...f } : x); LS.set('inbox', n); (subs.inbox || []).forEach(cb => cb(n)); },
    async getInbox(id) { return LS.get('inbox', []).find(x => x.id === id) || null; },
    onLine(cb) { cb(LS.get('line', {})); },
    onLineDay(from, to, cb) { cb(LS.get('lineDay', []).filter(n => n.at >= from && n.at < to).sort((a, b) => a.at - b.at), true); return () => {}; },
    async patchLineDay(id, f) { LS.set('lineDay', LS.get('lineDay', []).map(n => n.id === id ? { ...n, ...f } : n)); },
    async nextDocNo(suggest) { const s = all('settings') || {}; const n = Math.max(+s.nextDoc || 1, +suggest || 0); LS.set('settings', { ...s, nextDoc: n + 1 }); return n; },
  };
}

function firebaseStore() {
  const app = initializeApp(firebaseConfig);
  firebaseApp = app;
  const auth = getAuth(app);
  const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }), ...(typeof __EMU__ !== 'undefined' && __EMU__ ? { experimentalForceLongPolling: true } : {}) });
  if (typeof __EMU__ !== 'undefined' && __EMU__) { connectFirestoreEmulator(db, '127.0.0.1', 8080); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); } // local tests only
  let myName = null;
  const nameOf = u => u ? (myName || u.displayName || (u.email || '').split('@')[0]) : null;
  const unsubs = [];
  // every listener counts its reads: the first answer from the server reads every document, later ones only the changes
  const watch = (q, cb) => { let first = true; unsubs.push(onSnapshot(q, s => { if (!(s.metadata && s.metadata.fromCache)) { cntSnap(s, first); first = false; } cb(s); }, e => console.error(e))); };
  const flushUse = async () => {
    if (!auth.currentUser || (!U.r && !U.w && !U.d)) return;
    const u = { ...U }; U.r = U.w = U.d = 0;
    try { await setDoc0(doc(db, 'usage', quotaDay()), { r: increment(u.r), w: increment(u.w + 1), d: increment(u.d), app: { r: increment(u.r), w: increment(u.w + 1), d: increment(u.d) } }, { merge: true }); }
    catch (e) { console.warn('usage', e); U.r += u.r; U.w += u.w; U.d += u.d; }
  };
  setInterval(flushUse, 3 * 60e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushUse(); });
  /* Big lists that rarely change (products ~900, customer prices ~300): the first open on a device reads them all,
     later opens use this device's saved copy and fetch only what changed (_at newer). A full re-read happens once a week,
     or when someone deleted something (config/sync.epoch). Saves about 1,200 reads every time the app is opened. */
  let syncEpoch = null;
  const epoch = () => syncEpoch || (syncEpoch = getDoc(doc(db, 'config', 'sync')).then(s => (s.exists() && +s.data().epoch) || 0).catch(() => 0));
  const bumpEpoch = () => setDoc(doc(db, 'config', 'sync'), { epoch: Date.now() }, { merge: true }).catch(() => {});
  // every bill that fits, however many there are
  const billsWhere = async (...parts) => (await allPages(async (after, n) => (await getDocs(query(collection(db, 'bills'), ...parts, ...(after ? [startAfter(after)] : []), limit(n)))).docs)).map(d => ({ ...d.data(), id: d.id }));
  const synced = {};
  function syncColl(name, cb) {
    const K = 'sync:' + (firebaseConfig.projectId || '') + ':' + name;
    let st = {}; try { st = JSON.parse(localStorage.getItem(K) || '{}') || {}; } catch {}
    const save = () => { try { localStorage.setItem(K, JSON.stringify(st)); } catch {} };
    const map = new Map();
    const emit = () => cb([...map.values()]);
    synced[name] = { drop: id => { map.delete(id); emit(); }, map };
    (async () => {
      const ep = await epoch();
      let since = 0;
      if (st.full && Date.now() - st.full < 7 * 864e5 && st.full > ep) {
        try {
          const c = await getDocsFromCache(collection(db, name));
          if (c.size > 0 && c.size >= (st.n || 0) * 0.95) { c.docs.forEach(d => map.set(d.id, { id: d.id, ...d.data() })); since = st.last || st.full; }
        } catch {}
      }
      if (!since) {
        const s = await getDocs(collection(db, name));
        map.clear(); s.docs.forEach(d => map.set(d.id, { id: d.id, ...d.data() }));
        since = Date.now(); st = { full: since, last: since, n: s.size }; save();
      }
      emit();
      // a day of overlap covers devices whose clock runs a little behind
      watch(query(collection(db, name), where('_at', '>', since - 864e5)), s => {
        let ch = false;
        s.docChanges().forEach(c => { if (c.type === 'removed') map.delete(c.doc.id); else map.set(c.doc.id, { id: c.doc.id, ...c.doc.data() }); ch = true; });
        if (!s.metadata.fromCache) { st.last = Date.now(); st.n = map.size; save(); }
        if (ch) emit();
      });
    })().catch(e => {
      console.error('sync ' + name, e);
      watch(collection(db, name), s => { map.clear(); s.docs.forEach(d => map.set(d.id, { id: d.id, ...d.data() })); emit(); }); // fall back to the plain way
    });
  }
  /* Bills since `from` (quick picks: 30 days, stock: since the oldest count). Same idea for bills: this device's saved copy plus the bills written
     since the last look (_at). Read in full once a week, after a reset or restore, or when the browser dropped part of the saved copy. */
  let billQueue = Promise.resolve();
  function syncBills(from) { const p = billQueue.then(() => billsFrom(from)); billQueue = p.catch(() => {}); return p; }
  async function billsFrom(from) {
    const K = 'sync:' + (firebaseConfig.projectId || '') + ':bills', now = Date.now(), map = new Map(), coll = collection(db, 'bills');
    let st = {}; try { st = JSON.parse(localStorage.getItem(K) || '{}') || {}; } catch {}
    const add = docs => docs.forEach(d => map.set(d.id, { ...d.data(), id: d.id }));
    const since = () => [...map.values()].filter(b => +b.created >= from);
    const server = async (...parts) => add(await allPages(async (after, n) => { const s = await getDocsFromServer(query(coll, ...parts, ...(after ? [startAfter(after)] : []), limit(n))); cntSnap(s, true); return s.docs; }));
    const old = () => [...map.values()].filter(b => +b.created < st.last).length;
    try {
      const ep = await epoch();
      let ok = st.from > 0 && now - st.full < 7 * 864e5 && st.full > ep;
      if (ok) { add((await getDocsFromCache(query(coll, where('created', '>=', st.from)))).docs); ok = old() >= st.n; }
      if (ok) {
        await server(where('_at', '>', st.last - 2 * 36e5)); // two hours of overlap: clocks that differ, bills sent late
        for (const [id, b] of map) if (!(+b.created >= st.from)) map.delete(id);
        if (from < st.from) { await server(where('created', '>=', from), where('created', '<', st.from), orderBy('created')); st.from = from; }
      } else { map.clear(); await server(where('created', '>=', from), orderBy('created')); st = { from, full: now }; }
      st.last = now; st.n = old();
      try { localStorage.setItem(K, JSON.stringify(st)); } catch {}
    } catch (e) { // no internet: what this device has
      console.warn('bills', e); map.clear(); add((await getDocsFromCache(query(coll, where('created', '>=', from)))).docs);
    }
    return since();
  }
  /* This device's letter for bill numbers given out without internet: handed out once, one after the other, and kept on the device. */
  const getTag = () => runTransaction(db, async t => {
    const ref = doc(db, 'config', 'devices'), s = await t.get(ref), n = (s.exists() && +s.data().n) || 0;
    t.set(ref, { n: n + 1 }); return n;
  }).then(n => LS.set('tag', deviceTag(n))).catch(e => console.warn('tag', e));
  // never online since this version: two random letters after X, so it can't be another device's
  const myTag = () => { let t = LS.get('tag', '') || LS.get('tagX', ''); if (!t) { t = 'X' + [0, 0].map(() => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join(''); LS.set('tagX', t); } return t; };
  return {
    user: () => auth.currentUser && { name: nameOf(auth.currentUser) },
    onAuth(cb) {
      onAuthStateChanged(auth, async u => {
        if (!u) { cb(null); return; }
        let m = null;
        try { const s = await getDoc(doc(db, 'members', u.uid)); m = s.exists() ? s.data() : null; } catch { m = { name: null }; } // offline: let the cached session in; the server rules still guard the data
        myName = m && m.name;
        cb({ name: nameOf(u), member: !!m });
        if (m && !LS.get('tag', '')) getTag();
      });
    },
    async login(name, pass) { await signInWithEmailAndPassword(auth, nameToEmail(name), pass); },
    onMembers(cb) { watch(collection(db, 'members'), s => cb(s.docs.map(d => ({ uid: d.id, ...d.data() })))); },
    // Creates the login on a second app instance so the person adding it stays signed in.
    async addMember(name, pass) {
      const second = initializeApp(firebaseConfig, 'add-' + Date.now());
      const a2 = getAuth(second);
      try {
        const cred = await createUserWithEmailAndPassword(a2, nameToEmail(name), pass);
        await setDoc(doc(db, 'members', cred.user.uid), { name: name.trim(), created: Date.now(), by: myName || '' });
      } finally { await signOut(a2).catch(() => {}); }
    },
    removeMember(uid) { return deleteDoc(doc(db, 'members', uid)); },
    myUid: () => auth.currentUser && auth.currentUser.uid,
    idToken: () => auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve(null),
    async logout() { unsubs.splice(0).forEach(f => f()); await signOut(auth); },
    onProducts(cb) { syncColl('products', cb); },
    saveProduct(p) { const { id, ...rest } = p; return setDoc(doc(db, 'products', id), { ...rest, _at: Date.now() }); },
    async deleteProduct(id) { await deleteDoc(doc(db, 'products', id)); synced.products && synced.products.drop(id); await bumpEpoch(); },
    async saveProducts(list, onProgress) {
      for (let i = 0; i < list.length; i += 400) {
        const b = writeBatch(db);
        list.slice(i, i + 400).forEach(({ id, ...rest }) => b.set(doc(db, 'products', id), { ...rest, _at: Date.now() }));
        await b.commit(); onProgress && onProgress(Math.min(list.length, i + 400));
      }
    },
    onSettings(cb) { watch(doc(db, 'config', 'settings'), s => cb(s.exists() ? s.data() : null)); },
    saveSettings(s) { return setDoc(doc(db, 'config', 'settings'), s); },
    onRecentBills(cb) { watch(query(collection(db, 'bills'), orderBy('created', 'desc'), limit(RECENT)), s => cb(s.docs.map(d => ({ ...d.data(), id: d.id })))); },
    // merge: fields this device doesn't know about (delivered photo set by the LINE bot, etc.) are never wiped by an edit
    saveBill(b) { const { id, ...rest } = b; return setDoc(doc(db, 'bills', id), { ...rest, _at: Date.now() }, { merge: true }); }, // _at: see syncBills
    // a printed bill that was changed: the version before the change is added to edits, whatever other devices added meanwhile
    editBill(id, f, old) { return setDoc(doc(db, 'bills', id), { ...f, _at: Date.now(), ...(old ? { edits: arrayUnion(old) } : {}) }, { merge: true }); },
    // change only a few fields (paid / cancelled) so an older copy of the bill on this device can't undo someone else's change
    patchBill(id, f) { return setDoc(doc(db, 'bills', id), { ...f, _at: Date.now() }, { merge: true }); },
    syncBills,
    saveClip(id, c) { return setDoc(doc(db, 'voiceClips', id), { ...c, bytes: String(c.audio || '').length }); },
    loadPaid(from) { return billsWhere(where('paidAt', '>=', from)); },
    loadUnpaid() { return billsWhere(where('unpaid', '==', true)); },
    loadRange(from, to) { return billsWhere(where('created', '>=', from), where('created', '<', to), orderBy('created', 'desc')); },
    onStock(cb) {
      let st = {}, ins = [], a = false, b = false;
      const go = () => { if (a && b) cb(st, ins); };
      watch(collection(db, 'stock'), s => { st = {}; s.docs.forEach(d => { st[d.id] = d.data(); }); a = true; go(); });
      watch(collection(db, 'stockIn'), s => { ins = s.docs.map(d => ({ ...d.data(), id: d.id })); b = true; go(); });
    },
    saveStock(pid, d) { return d ? setDoc(doc(db, 'stock', pid), d) : deleteDoc(doc(db, 'stock', pid)); },
    addStockIn(r) { const { id, ...rest } = r; return setDoc(doc(db, 'stockIn', id), rest); },
    /* ---- purchases (bills the shop pays: goods from suppliers, expenses) ---- */
    async loadPurchases(from, to) {
      const s = await getDocs(query(collection(db, 'purchases'), where('date', '>=', from), where('date', '<', to), orderBy('date'), limit(3000)));
      return s.docs.map(d => ({ ...d.data(), id: d.id }));
    },
    savePurchase(p) { const { id, ...rest } = p; return setDoc(doc(db, 'purchases', id), rest); },
    async deletePurchase(id) { await deleteDoc(doc(db, 'purchases', id)); await deleteDoc(doc(db, 'purchaseImg', id)).catch(() => {}); },
    // the photo sits in its own record so the month list stays light; opened only when asked
    savePurchaseImg(id, img) { return setDoc(doc(db, 'purchaseImg', id), { img, bytes: String(img || '').length, at: Date.now() }); },
    async getPurchaseImg(id) { const d = await getDoc(doc(db, 'purchaseImg', id)); return d.exists() ? d.data().img : null; },
    removeStockIn(id) { return deleteDoc(doc(db, 'stockIn', id)); },

    onPrices(cb) { syncColl('prices', list => { const o = {}; list.forEach(({ id, ...d }) => { o[id] = d; }); cb(o); }); },
    savePrice(k, d) { return setDoc(doc(db, 'prices', k), { ...d, _at: Date.now() }); },
    async savePriceDocs(list, onProgress) {
      for (let i = 0; i < list.length; i += 100) {
        const b = writeBatch(db);
        list.slice(i, i + 100).forEach(([k, d]) => b.set(doc(db, 'prices', k), { ...d, _at: Date.now() }));
        await b.commit(); onProgress && onProgress(Math.min(list.length, i + 100));
      }
    },
    // Shop-wide latest price per product+unit ("123|ลัง": {u, at}) in one document, merged so devices don't overwrite each other.
    // Customer nicknames taught in the app: custKey(typed) -> the shop's name for that customer
    onCustAlias(cb) { watch(doc(db, 'config', 'custAlias'), s => cb(s.exists() ? s.data() : {})); },
    saveCustAlias(m) { return setDoc(doc(db, 'config', 'custAlias'), m, { merge: true }); },
    onLastPrices(cb) { watch(doc(db, 'config', 'lastPrices'), s => cb(s.exists() ? s.data() : {})); },
    saveLastPrices(m) { return setDoc(doc(db, 'config', 'lastPrices'), m, { merge: true }); },
    // Unique bill numbers across all devices. Without internet: the suggestion plus this device's letter ("501-A"), which no other device uses.
    async nextDocNo(suggest) {
      const alone = () => (parseInt(suggest, 10) || 1) + '-' + myTag();
      if (!navigator.onLine) return alone(); // no point waiting 6 seconds
      const ref = doc(db, 'config', 'counter');
      try {
        return await Promise.race([
          runTransaction(db, async t => {
            const s = await t.get(ref);
            const n = Math.max(s.exists() ? +s.data().next || 1 : 1, +suggest || 0);
            t.set(ref, { next: n + 1 });
            return n;
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('offline')), 6000)),
        ]);
      } catch { return alone(); }
    },
    /* Reset test data. Products, settings text, users and LINE links stay. */
    async backupData(opt = {}) {
      const o = { at: Date.now() };
      for (const c of ['bills', 'inbox', 'stock', 'stockIn', 'prices', 'purchases']) {
        const q = await getDocs(collection(db, c)); o[c] = q.docs.map(d => ({ id: d.id, ...d.data() }));
      }
      const ctr = await getDoc(doc(db, 'config', 'counter')); o.counter = ctr.exists() ? ctr.data() : null;
      return o;
    },
    async resetData(opt = {}, onProgress) {
      const cols = ['bills', 'inbox', 'lineLast', 'lineFix', 'lineMsg', 'lineSrc', 'lineDay', 'srcImg'];
      if (opt.stock) cols.push('stock', 'stockIn');
      if (opt.prices) cols.push('prices');
      if (opt.clips) cols.push('voiceClips');
      let n = 0;
      for (const c of cols) {
        for (;;) {
          const q = await getDocs(query(collection(db, c), limit(300)));
          if (q.empty) break;
          const b = writeBatch(db); q.docs.forEach(d => b.delete(d.ref)); await b.commit();
          n += q.size; onProgress && onProgress(n, c);
          if (q.size < 300) break;
        }
      }
      await setDoc(doc(db, 'config', 'counter'), { next: 1 });
      await setDoc(doc(db, 'config', 'settings'), { nextDoc: 1 }, { merge: true });
      await bumpEpoch(); // other devices drop their saved copies
      return n;
    },
    onCounter(cb) { watch(doc(db, 'config', 'counter'), s => cb(s.exists() ? +s.data().next || 1 : null)); },
    /* ---- space and free quotas (เมนู > ตั้งค่า > พื้นที่และโควตา) ---- */
    flushUsage: flushUse,
    async usageDays(n = 7) {
      const out = [];
      for (let i = 0; i < n; i++) { const k = quotaDay(Date.now() - i * 864e5); const s = await getDoc(doc(db, 'usage', k)).catch(() => null); out.push({ day: k, ...(s && s.exists() ? s.data() : {}) }); }
      return out;
    },
    // how many records each part holds and, for photos/voice, their size (counting costs 1 read per 1,000 records)
    async storageStats(cols) {
      const out = {};
      for (const [c, withBytes] of cols) {
        try {
          const n = (await getCountFromServer(collection(db, c))).data().count; U.r += Math.max(1, Math.ceil(n / 1000));
          let bytes = 0, known = 0;
          if (withBytes && n) { const a = (await getAggregateFromServer(query(collection(db, c), where('bytes', '>', 0)), { k: count(), b: sum('bytes') })).data(); known = a.k || 0; bytes = a.b || 0; U.r += 1; }
          out[c] = { n, bytes, known };
        } catch (e) { console.warn('count', c, e); out[c] = { n: 0, bytes: 0, known: 0, err: true }; }
      }
      return out;
    },
    async countOlder(c, before, after = 0) {
      const q = after ? query(collection(db, c), where('at', '<', before), where('at', '>=', after)) : query(collection(db, c), where('at', '<', before));
      const n = (await getCountFromServer(q)).data().count; U.r += 1; return n;
    },
    onStorageCfg(cb) { watch(doc(db, 'config', 'storage'), s => cb(s.exists() ? s.data() : {})); },
    saveStorageCfg(o) { return setDoc(doc(db, 'config', 'storage'), o, { merge: true }); },
    // photos / voice clips between two times, a page at a time (each one is up to ~1 MB, so never all at once)
    async mediaPage(c, from, to, after, n = 25) {
      const parts = [collection(db, c), where('at', '>=', from), where('at', '<', to), orderBy('at')];
      if (after) parts.push(startAfter(after));
      parts.push(limit(n));
      const s = await getDocs(query(...parts));
      return { list: s.docs.map(d => ({ id: d.id, ...d.data() })), last: s.docs[s.docs.length - 1] || null };
    },
    // delete by id (the ids come from the archive run, so nothing big has to be read again)
    async deleteIds(c, ids, onProgress) {
      let n = 0;
      for (let i = 0; i < ids.length; i += 300) {
        const b = writeBatch(db); ids.slice(i, i + 300).forEach(id => b.delete(doc(db, c, id))); await b.commit();
        n += Math.min(300, ids.length - i); onProgress && onProgress(n);
      }
      return n;
    },
    /* ---- full backup / restore (ตั้งค่า > สำรองทั้งหมด). Reads straight from the server so an offline device can't make a half backup. ---- */
    async dumpCollection(c, opt = {}) {
      const n = opt.n || 400, out = [];
      let after = null;
      for (;;) {
        const parts = [collection(db, c), orderBy(documentId())];
        if (after) parts.push(startAfter(after));
        parts.push(limit(n));
        const s = await getDocsFromServer(query(...parts)); U.r += Math.max(1, s.size);
        const page = s.docs.map(d => ({ id: d.id, data: encVal(d.data()) }));
        if (opt.each) await opt.each(page); else out.push(...page);
        opt.onPage && opt.onPage(page.length);
        if (s.size < n) break;
        after = s.docs[s.docs.length - 1];
      }
      return out;
    },
    // write documents back (same id = replaced by the file's version; nothing else is deleted). Batches stay small enough for photos.
    async restoreDocs(c, docs) {
      const dec = v => {
        if (v == null || typeof v !== 'object') return v;
        if (Array.isArray(v)) return v.map(dec);
        const k = Object.keys(v);
        if (k.length === 1) {
          if (k[0] === '$ts') return Timestamp.fromMillis(+v.$ts);
          if (k[0] === '$geo') return new GeoPoint(+v.$geo[0], +v.$geo[1]);
          if (k[0] === '$bytes') return Bytes.fromBase64String(v.$bytes);
          if (k[0] === '$ref') return doc(db, v.$ref);
        }
        const o = {}; for (const x of k) o[x] = dec(v[x]); return o;
      };
      // device letters already handed out are never handed out again
      const dv = c === 'config' && docs.find(x => x.id === 'devices');
      if (dv) { const cur = await getDoc(doc(db, 'config', 'devices')); if (cur.exists() && +cur.data().n >= +dv.data.n) docs = docs.filter(x => x !== dv); }
      let i = 0;
      while (i < docs.length) {
        const b = writeBatch(db); let size = 0, k = 0;
        while (i < docs.length && k < 400 && (k === 0 || size < 3e6)) {
          const x = docs[i++]; k++;
          size += JSON.stringify(x.data).length;
          if (c === 'config') b.set(doc(db, c, x.id), dec(x.data || {}), { merge: true }); // settings docs: keep keys added after the backup (new LINE links etc.)
          else b.set(doc(db, c, x.id), dec(x.data || {}));
        }
        await b.commit();
      }
      return docs.length;
    },
    // the bill number never goes backwards (bills made after the backup keep their numbers)
    async raiseCounter(n) {
      const ref = doc(db, 'config', 'counter');
      await runTransaction(db, async t => { const s = await t.get(ref); const cur = s.exists() ? +s.data().next || 1 : 1; if (+n > cur) t.set(ref, { next: +n }); });
    },
    bumpSync: bumpEpoch,
    /* ---- LINE bot ---- */
    onInbox(cb) { watch(query(collection(db, 'inbox'), where('status', 'in', ['new', 'draft'])), s => cb(s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => (a.okAt || a.first || a.at || 0) - (b.okAt || b.first || b.at || 0)))); },
    deleteInbox(id) { return deleteDoc(doc(db, 'inbox', id)); },
    // changes to an order that is gone (printed or replaced meanwhile) must fail, not bring it back
    async saveInbox(id, f, isNew) { return isNew ? setDoc(doc(db, 'inbox', id), f) : updateDoc(doc(db, 'inbox', id), f); },
    // photos of delivered bills the bot couldn't match to a bill (last 7 days)
    onDlvMiss(cb) { watch(query(collection(db, 'dlvMiss'), where('at', '>', Date.now() - 7 * 864e5)), s => cb(s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => b.at - a.at))); },
    deleteDlvMiss(id) { return deleteDoc(doc(db, 'dlvMiss', id)); },
    /* What the bot did with each message of the LINE group (page ไลน์วันนี้). Returns a function that stops listening: only read while the page is open.
       cb(list, fresh): fresh = the list really came from the server, not just this device's saved copy. */
    onLineDay(from, to, cb, onErr) {
      let first = true;
      const stop = onSnapshot(query(collection(db, 'lineDay'), where('at', '>=', from), where('at', '<', to), orderBy('at')), { includeMetadataChanges: true }, s => {
        if (!s.metadata.fromCache) { cntSnap(s, first); first = false; }
        cb(s.docs.map(d => ({ ...d.data(), id: d.id })), !s.metadata.fromCache);
      }, e => { console.error(e); onErr && onErr(e); });
      unsubs.push(stop);
      return stop;
    },
    patchLineDay(id, f) { return updateDoc(doc(db, 'lineDay', id), f); },
    async getInbox(id) { const d = await getDoc(doc(db, 'inbox', id)); return d.exists() ? { ...d.data(), id: d.id } : null; },
    onLine(cb) { watch(doc(db, 'config', 'line'), s => cb(s.exists() ? s.data() : {})); },
    saveLine(o) { return setDoc(doc(db, 'config', 'line'), o, { merge: true }); },
    removeLineUser(uid) { return updateDoc(doc(db, 'config', 'line'), { ['users.' + uid]: deleteField() }); },
    // Compact product list (one document) that the LINE bot reads instead of 800+ product documents.
    async syncCatalog(list, customers, extra = {}) {
      const ref = doc(db, 'config', 'catalog');
      const old = await getDoc(ref).catch(() => null);
      const d = old && old.exists() ? old.data() : {};
      const official = extra.official || [], alias = extra.alias || {}, officialN = extra.officialN || [];
      if (d.list === list && (d.customers || []).join('|') === customers.join('|') && (d.official || []).join('|') === official.join('|') && (d.officialN || []).join('|') === officialN.join('|') && JSON.stringify(d.alias || {}) === JSON.stringify(alias)) return;
      await setDoc(ref, { list, customers, official, officialN, alias, at: Date.now() });
    },
  };
}

export let firebaseApp = null;
export const store = cloud ? firebaseStore() : localStore();
if (typeof __EMU__ !== 'undefined' && __EMU__) window.__store = store; // local tests only
