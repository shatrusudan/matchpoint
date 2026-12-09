// Lazily loads the Firebase SDK only in LIVE mode, so demo mode needs no config.
const env = import.meta.env;
export const firebaseEnabled = Boolean(env.VITE_FIREBASE_PROJECT_ID);

let cached;
export function getFirebase() {
  if (cached) return cached;
  cached = (async () => {
    const [{ initializeApp }, fs, st] = await Promise.all([
      import('firebase/app'), import('firebase/firestore'), import('firebase/storage'),
    ]);
    const app = initializeApp({
      apiKey: env.VITE_FIREBASE_API_KEY,
      authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: env.VITE_FIREBASE_PROJECT_ID,
      storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
      appId: env.VITE_FIREBASE_APP_ID,
    });
    const db = fs.getFirestore(app), storage = st.getStorage(app);
    if (env.VITE_USE_EMULATORS === 'true') {
      fs.connectFirestoreEmulator(db, '127.0.0.1', 8080);
      st.connectStorageEmulator(storage, '127.0.0.1', 9199);
    }
    return { app, db, storage, ...fs, ...st };
  })();
  return cached;
}
