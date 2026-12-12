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
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
};

// App preferences
export const WEEK_STARTS_ON = 0; // 0 = Sunday, 1 = Monday
