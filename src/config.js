// Paste the web app config from Firebase console > Project settings > Your apps.
// These values are not secret; access is protected by login + firestore.rules.
// Leave apiKey empty to run in demo mode (data stays in this browser only).
export const firebaseConfig = {
  apiKey: 'AIzaSyBD7VA7HlyGIO7HfI0JBKAGdnAjV1XIY6M',
  authDomain: 'chokchu-bill.firebaseapp.com',
  projectId: 'chokchu-bill',
  storageBucket: 'chokchu-bill.firebasestorage.app',
  messagingSenderId: '987980041966',
  appId: '1:987980041966:web:f52c1db8acd0307a4b2dff',
};

// Users log in with a short name such as "godang"; it becomes godang@<LOGIN_DOMAIN> in Firebase Auth.
export const LOGIN_DOMAIN = 'shop.local';
