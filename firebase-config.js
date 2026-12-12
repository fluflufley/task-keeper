// ─────────────────────────────────────────────────────────────
//  Firebase web-app config
//  Paste the config object from:
//  Firebase console → Project settings → General → Your apps → Web app
//
//  While apiKey is empty, the app runs in LOCAL MODE: everything is
//  stored in this browser only (handy for trying it out).
//  These values are not secrets — access is protected by
//  firestore.rules + Google sign-in.
// ─────────────────────────────────────────────────────────────
export const firebaseConfig = {
  apiKey: "AIzaSyAZy-gopCChNgx5Bzrh96gaN_ARaMMgywc",
  authDomain: "task-keeper-39aa4.firebaseapp.com",
  projectId: "task-keeper-39aa4",
  storageBucket: "task-keeper-39aa4.firebasestorage.app",
  messagingSenderId: "724406047010",
  appId: "1:724406047010:web:c8dec46018c8c26f97557b",
};

// App preferences
export const WEEK_STARTS_ON = 0; // 0 = Sunday, 1 = Monday
