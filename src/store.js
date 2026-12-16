// Data layer: Firebase (shared across devices) when config is filled in, otherwise this browser only.
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, deleteDoc, onSnapshot, query, where, orderBy, limit, getDocs, runTransaction,
} from 'firebase/firestore';
import { firebaseConfig, LOGIN_DOMAIN } from './config.js';

export const cloud = !!(firebaseConfig && firebaseConfig.apiKey);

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
    async login() {}, async logout() {},
    onProducts(cb) { subs.products.push(cb); cb(all('products')); },
    async saveProduct(p) { const a = all('products').filter(x => x.id !== p.id); a.push(p); LS.set('products', a); emit('products', a); },
    async deleteProduct(id) { const a = all('products').filter(x => x.id !== id); LS.set('products', a); emit('products', a); },
    onSettings(cb) { subs.settings.push(cb); cb(all('settings')); },
    async saveSettings(s) { LS.set('settings', s); emit('settings', s); },
    onRecentBills(cb) { subs.bills.push(cb); cb(all('bills').slice(0, 60)); },
    async saveBill(b) { const a = all('bills').filter(x => x.id !== b.id); a.push(b); a.sort((x, y) => y.created - x.created); LS.set('bills', a.slice(0, 3000)); emit('bills', a.slice(0, 60)); },
    async loadRange(from, to) { return all('bills').filter(b => b.created >= from && b.created < to); },
    onPrices(cb) { subs.prices.push(cb); cb(all('prices')); },
    async savePrice(k, d) { const o = all('prices'); o[k] = d; LS.set('prices', o); emit('prices', o); },
    async nextDocNo(suggest) { const s = all('settings') || {}; const n = Math.max(+s.nextDoc || 1, +suggest || 0); LS.set('settings', { ...s, nextDoc: n + 1 }); return n; },
  };
}

function firebaseStore() {
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  const nameOf = u => u ? (u.displayName || (u.email || '').split('@')[0]) : null;
  const unsubs = [];
  const watch = (q, cb) => { unsubs.push(onSnapshot(q, cb, e => console.error(e))); };
  return {
    user: () => auth.currentUser && { name: nameOf(auth.currentUser) },
    onAuth(cb) { onAuthStateChanged(auth, u => cb(u ? { name: nameOf(u) } : null)); },
    async login(name, pass) {
      const email = name.includes('@') ? name.trim() : name.trim().toLowerCase() + '@' + LOGIN_DOMAIN;
      await signInWithEmailAndPassword(auth, email, pass);
    },
    async logout() { unsubs.splice(0).forEach(f => f()); await signOut(auth); },
    onProducts(cb) { watch(collection(db, 'products'), s => cb(s.docs.map(d => ({ id: d.id, ...d.data() })))); },
    saveProduct(p) { const { id, ...rest } = p; return setDoc(doc(db, 'products', id), rest); },
    deleteProduct(id) { return deleteDoc(doc(db, 'products', id)); },
    onSettings(cb) { watch(doc(db, 'config', 'settings'), s => cb(s.exists() ? s.data() : null)); },
    saveSettings(s) { return setDoc(doc(db, 'config', 'settings'), s); },
    onRecentBills(cb) { watch(query(collection(db, 'bills'), orderBy('created', 'desc'), limit(60)), s => cb(s.docs.map(d => ({ ...d.data(), id: d.id })))); },
    saveBill(b) { const { id, ...rest } = b; return setDoc(doc(db, 'bills', id), rest); },
    async loadRange(from, to) {
      const s = await getDocs(query(collection(db, 'bills'), where('created', '>=', from), where('created', '<', to), orderBy('created', 'desc'), limit(2000)));
      return s.docs.map(d => ({ ...d.data(), id: d.id }));
    },
    onPrices(cb) { watch(collection(db, 'prices'), s => { const o = {}; s.docs.forEach(d => { o[d.id] = d.data(); }); cb(o); }); },
    savePrice(k, d) { return setDoc(doc(db, 'prices', k), d); },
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
    onCounter(cb) { watch(doc(db, 'config', 'counter'), s => cb(s.exists() ? +s.data().next || 1 : null)); },
  };
}

export const store = cloud ? firebaseStore() : localStore();
