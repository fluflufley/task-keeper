// Firebase Auth (Google sign-in) + Firestore store.
// Loaded from Google's CDN, so the app needs no build step.
import { DEFAULT_CONTEXTS, normalizeContexts, normalizeTask, taskFields, newId } from './store.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.4.0';

export async function initFirebase(config) {
  const [appMod, authMod, fs] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore.js`),
  ]);

  const app = appMod.initializeApp(config);
  const auth = authMod.getAuth(app);

  // Offline cache: the app works offline and syncs when back online.
  let db;
  try {
    db = fs.initializeFirestore(app, {
      localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
    });
  } catch {
    db = fs.getFirestore(app);
  }

  return {
    onUser(cb) {
      return authMod.onAuthStateChanged(auth, cb);
    },
    async signIn() {
      const provider = new authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      try {
        await authMod.signInWithPopup(auth, provider);
      } catch (e) {
        if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
          await authMod.signInWithRedirect(auth, provider);
        } else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
          throw e;
        }
      }
    },
    signOut() {
      return authMod.signOut(auth);
    },
    createStore(uid) {
      return createFirestoreStore(fs, db, uid);
    },
  };
}

function createFirestoreStore(fs, db, uid) {
  // Data lives under users/{uid}/... — see firestore.rules
  const tasksCol = fs.collection(db, 'users', uid, 'tasks');
  const settingsRef = fs.doc(db, 'users', uid, 'meta', 'settings');

  let tasks = [];
  let contexts = null;
  let gotTasks = false;
  let gotSettings = false;
  const listeners = new Set();

  const snapshot = () => ({ tasks, contexts: normalizeContexts(contexts ?? DEFAULT_CONTEXTS) });
  const emit = () => {
    if (!gotTasks || !gotSettings) return;
    const snap = snapshot();
    listeners.forEach((fn) => fn(snap));
  };
  const fail = (e) => store.onError?.(e);

  const unsubs = [
    fs.onSnapshot(
      tasksCol,
      (s) => {
        tasks = s.docs.map((d) => normalizeTask({ ...d.data(), id: d.id }));
        gotTasks = true;
        emit();
      },
      fail,
    ),
    fs.onSnapshot(
      settingsRef,
      (s) => {
        if (s.exists()) {
          contexts = s.data().contexts;
        } else if (!s.metadata.fromCache) {
          // First sign-in: seed default contexts
          contexts = DEFAULT_CONTEXTS;
          fs.setDoc(settingsRef, { contexts: DEFAULT_CONTEXTS }, { merge: true }).catch(fail);
        }
        gotSettings = true;
        emit();
      },
      fail,
    ),
  ];

  // Writes are not awaited: Firestore applies them locally at once and
  // syncs in the background (also when offline).
  const store = {
    mode: 'firebase',
    onError: null,
    subscribe(fn) {
      listeners.add(fn);
      if (gotTasks && gotSettings) fn(snapshot());
      return () => listeners.delete(fn);
    },
    addTask(data) {
      const id = data.id || newId();
      const now = Date.now();
      fs.setDoc(fs.doc(tasksCol, id), taskFields({ createdAt: now, ...data, updatedAt: now })).catch(fail);
      return id;
    },
    updateTask(id, patch) {
      const clean = { ...patch };
      delete clean.id;
      fs.updateDoc(fs.doc(tasksCol, id), { ...clean, updatedAt: Date.now() }).catch(fail);
    },
    deleteTask(id) {
      fs.deleteDoc(fs.doc(tasksCol, id)).catch(fail);
    },
    saveContexts(list) {
      contexts = normalizeContexts(list);
      fs.setDoc(settingsRef, { contexts }, { merge: true }).catch(fail);
      emit();
    },
    close() {
      unsubs.forEach((u) => u());
      listeners.clear();
    },
  };
  return store;
}
