// Data layer: Firebase (shared across devices) when config is filled in, otherwise this browser only.
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, deleteDoc, onSnapshot, query, where, orderBy, limit, getDocs, getDoc, runTransaction, writeBatch, updateDoc, deleteField,
} from 'firebase/firestore';
import { firebaseConfig, LOGIN_DOMAIN } from './config.js';

export const cloud = !!(firebaseConfig && firebaseConfig.apiKey);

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
    onRecentBills(cb) { subs.bills.push(cb); cb(all('bills').slice(0, 60)); },
    async saveBill(b) { const a = all('bills').filter(x => x.id !== b.id); a.push(b); a.sort((x, y) => y.created - x.created); LS.set('bills', a.slice(0, 3000)); emit('bills', a.slice(0, 60)); },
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
    async nextDocNo(suggest) { const s = all('settings') || {}; const n = Math.max(+s.nextDoc || 1, +suggest || 0); LS.set('settings', { ...s, nextDoc: n + 1 }); return n; },
  };
}

function firebaseStore() {
  const app = initializeApp(firebaseConfig);
  firebaseApp = app;
  const auth = getAuth(app);
  const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  let myName = null;
  const nameOf = u => u ? (myName || u.displayName || (u.email || '').split('@')[0]) : null;
  const unsubs = [];
  const watch = (q, cb) => { unsubs.push(onSnapshot(q, cb, e => console.error(e))); };
  return {
    user: () => auth.currentUser && { name: nameOf(auth.currentUser) },
    onAuth(cb) {
      onAuthStateChanged(auth, async u => {
        if (!u) { cb(null); return; }
        let m = null;
        try { const s = await getDoc(doc(db, 'members', u.uid)); m = s.exists() ? s.data() : null; } catch { m = { name: null }; } // offline: let the cached session in; the server rules still guard the data
        myName = m && m.name;
        cb({ name: nameOf(u), member: !!m });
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
    onProducts(cb) { watch(collection(db, 'products'), s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })))); },
    saveProduct(p) { const { id, ...rest } = p; return setDoc(doc(db, 'products', id), rest); },
    deleteProduct(id) { return deleteDoc(doc(db, 'products', id)); },
    async saveProducts(list, onProgress) {
      for (let i = 0; i < list.length; i += 400) {
        const b = writeBatch(db);
        list.slice(i, i + 400).forEach(({ id, ...rest }) => b.set(doc(db, 'products', id), rest));
        await b.commit(); onProgress && onProgress(Math.min(list.length, i + 400));
      }
    },
    onSettings(cb) { watch(doc(db, 'config', 'settings'), s => cb(s.exists() ? s.data() : null)); },
    saveSettings(s) { return setDoc(doc(db, 'config', 'settings'), s); },
    onRecentBills(cb) { watch(query(collection(db, 'bills'), orderBy('created', 'desc'), limit(60)), s => cb(s.docs.map(d => ({ ...d.data(), id: d.id })))); },
    saveBill(b) { const { id, ...rest } = b; return setDoc(doc(db, 'bills', id), rest); },
    saveClip(id, c) { return setDoc(doc(db, 'voiceClips', id), c); },
    async loadPaid(from) { const s = await getDocs(query(collection(db, 'bills'), where('paidAt', '>=', from), limit(1000))); return s.docs.map(d => ({ ...d.data(), id: d.id })); },
    async loadUnpaid() { const s = await getDocs(query(collection(db, 'bills'), where('unpaid', '==', true), limit(1000))); return s.docs.map(d => ({ ...d.data(), id: d.id })); },
    async loadRange(from, to) {
      const s = await getDocs(query(collection(db, 'bills'), where('created', '>=', from), where('created', '<', to), orderBy('created', 'desc'), limit(2000)));
      return s.docs.map(d => ({ ...d.data(), id: d.id }));
    },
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
    savePurchaseImg(id, img) { return setDoc(doc(db, 'purchaseImg', id), { img, at: Date.now() }); },
    async getPurchaseImg(id) { const d = await getDoc(doc(db, 'purchaseImg', id)); return d.exists() ? d.data().img : null; },
    removeStockIn(id) { return deleteDoc(doc(db, 'stockIn', id)); },

    onPrices(cb) { watch(collection(db, 'prices'), s => { const o = {}; s.docs.forEach(d => { o[d.id] = d.data(); }); cb(o); }); },
    savePrice(k, d) { return setDoc(doc(db, 'prices', k), d); },
    async savePriceDocs(list, onProgress) {
      for (let i = 0; i < list.length; i += 100) {
        const b = writeBatch(db);
        list.slice(i, i + 100).forEach(([k, d]) => b.set(doc(db, 'prices', k), d));
        await b.commit(); onProgress && onProgress(Math.min(list.length, i + 100));
      }
    },
    // Shop-wide latest price per product+unit ("123|ลัง": {u, at}) in one document, merged so devices don't overwrite each other.
    // Customer nicknames taught in the app: custKey(typed) -> the shop's name for that customer
    onCustAlias(cb) { watch(doc(db, 'config', 'custAlias'), s => cb(s.exists() ? s.data() : {})); },
    saveCustAlias(m) { return setDoc(doc(db, 'config', 'custAlias'), m, { merge: true }); },
    onLastPrices(cb) { watch(doc(db, 'config', 'lastPrices'), s => cb(s.exists() ? s.data() : {})); },
    saveLastPrices(m) { return setDoc(doc(db, 'config', 'lastPrices'), m, { merge: true }); },
    // Unique bill numbers across all devices; falls back to the suggestion when offline.
    async nextDocNo(suggest) {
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
      } catch { return suggest; }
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
      const cols = ['bills', 'inbox', 'lineLast', 'lineFix', 'lineMsg', 'lineSrc', 'srcImg'];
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
      return n;
    },
    onCounter(cb) { watch(doc(db, 'config', 'counter'), s => cb(s.exists() ? +s.data().next || 1 : null)); },
    /* ---- LINE bot ---- */
    onInbox(cb) { watch(query(collection(db, 'inbox'), where('status', 'in', ['new', 'draft'])), s => cb(s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => (a.okAt || a.first || a.at || 0) - (b.okAt || b.first || b.at || 0)))); },
    deleteInbox(id) { return deleteDoc(doc(db, 'inbox', id)); },
    async getInbox(id) { const d = await getDoc(doc(db, 'inbox', id)); return d.exists() ? { ...d.data(), id: d.id } : null; },
    onLine(cb) { watch(doc(db, 'config', 'line'), s => cb(s.exists() ? s.data() : {})); },
    saveLine(o) { return setDoc(doc(db, 'config', 'line'), o, { merge: true }); },
    removeLineUser(uid) { return updateDoc(doc(db, 'config', 'line'), { ['users.' + uid]: deleteField() }); },
    // Compact product list (one document) that the LINE bot reads instead of 800+ product documents.
    async syncCatalog(list, customers, extra = {}) {
      const ref = doc(db, 'config', 'catalog');
      const old = await getDoc(ref).catch(() => null);
      const d = old && old.exists() ? old.data() : {};
      const official = extra.official || [], alias = extra.alias || {};
      if (d.list === list && (d.customers || []).join('|') === customers.join('|') && (d.official || []).join('|') === official.join('|') && JSON.stringify(d.alias || {}) === JSON.stringify(alias)) return;
      await setDoc(ref, { list, customers, official, alias, at: Date.now() });
    },
  };
}

export let firebaseApp = null;
export const store = cloud ? firebaseStore() : localStore();
