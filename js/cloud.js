// Lista compartida en Firebase (Firestore + inicio de sesión con Google).
// Estructura:
//   places/{placeId}                 un sitio (datos, orden, reseñas por categoría, miniatura de portada)
//   places/{placeId}/photos/{id}     una foto: miniatura (dataURL) + id en Google Fotos de quien la subió
//   config/members                   { owner, emails: [...], albumUrl }  (solo el propietario puede cambiarlo)
//   uploadQueue/{photoId}(/parts/n)  originales que otra persona deja para que el propietario los suba a su álbum
//   plans/{planId}                   un plan (p. ej. «Senderismo») con los días que se ha hecho
//   plans/{planId}/photos/{id}       una foto de un día del plan (igual que las de los sitios)
//   activity/{id}                    historial: quién añadió, reseñó, reservó o giró la ruleta (para las notificaciones)
// Quién puede leer/escribir lo deciden las reglas de seguridad de Firestore (ver README).
// Las escrituras no se esperan en la interfaz: Firestore las aplica al momento en local y las envía
// al servidor cuando hay conexión (funciona sin conexión gracias a la caché persistente).

const SDK = 'https://www.gstatic.com/firebasejs/13.3.0/';
let A; // módulo auth
let F; // módulo firestore
let auth;
let fs;

const ls = {
  get(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* sin almacenamiento */ } },
};

/** Configuración de Firebase guardada en este navegador (nunca en el repositorio). */
export function getConfig() {
  try { return JSON.parse(ls.get('ms.fb.config') || 'null'); } catch { return null; }
}
export function setConfig(cfg) { ls.set('ms.fb.config', cfg ? JSON.stringify(cfg) : ''); }

/**
 * Acepta el fragmento que da la consola de Firebase:
 *   const firebaseConfig = { apiKey: "…", authDomain: "…", … };
 * o un JSON. Devuelve el objeto de configuración o lanza un error.
 */
export function parseConfig(text) {
  const m = (text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('No encuentro la configuración. Pega el bloque que empieza por «{» y acaba en «}».');
  let src = m[0]
    .replace(/\/\/[^\n]*/g, '')                       // comentarios
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":') // claves sin comillas
    .replace(/'([^'\\]*)'/g, '"$1"')                   // comillas simples
    .replace(/,\s*}/g, '}');                           // coma final
  let cfg;
  try { cfg = JSON.parse(src); } catch { throw new Error('La configuración no tiene un formato válido.'); }
  for (const k of ['apiKey', 'authDomain', 'projectId', 'appId']) {
    if (!cfg[k]) throw new Error(`Falta «${k}» en la configuración.`);
  }
  return {
    apiKey: cfg.apiKey, authDomain: cfg.authDomain, projectId: cfg.projectId, appId: cfg.appId,
    ...(cfg.messagingSenderId ? { messagingSenderId: cfg.messagingSenderId } : {}),
  };
}

const QUEUE_PART = 900_000; // bytes por trozo en la cola de fotos (límite de Firestore: 1 MiB por documento)
const clean = (o) => JSON.parse(JSON.stringify(o)); // Firestore no admite "undefined"
// `review` es un resumen que la app calcula a partir de `reviews`: no se guarda
const placeDoc = ({ review, ...rest }) => clean(rest);

export const cloud = {
  ready: false,

  async init(config) {
    const [appM, authM, fsM] = await Promise.all([
      import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js'),
    ]);
    A = authM; F = fsM;
    const app = appM.initializeApp(config);
    auth = A.getAuth(app);
    try {
      fs = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
    } catch {
      fs = F.getFirestore(app); // navegador sin IndexedDB: funciona sin caché persistente
    }
    this.ready = true;
  },

  onAuth(cb) { return A.onAuthStateChanged(auth, cb); },

  async signIn() {
    const provider = new A.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await A.signInWithPopup(auth, provider);
  },

  signOut() { return A.signOut(auth); },

  /** Escucha la lista de sitios en tiempo real. */
  watchPlaces(onData, onError) {
    return F.onSnapshot(F.collection(fs, 'places'),
      snap => onData(snap.docs.map(d => ({ ...d.data(), id: d.id }))),
      onError);
  },

  savePlace(p) { return F.setDoc(F.doc(fs, 'places', p.id), placeDoc(p)); },

  /** Guarda varios sitios a la vez (p. ej. al reordenar). */
  async savePlaces(list) {
    for (let i = 0; i < list.length; i += 400) {
      const b = F.writeBatch(fs);
      list.slice(i, i + 400).forEach(p => b.set(F.doc(fs, 'places', p.id), placeDoc(p)));
      await b.commit();
    }
  },

  async deletePlace(id) {
    const snap = await F.getDocs(F.collection(fs, 'places', id, 'photos'));
    const b = F.writeBatch(fs);
    snap.docs.forEach(d => b.delete(d.ref));
    b.delete(F.doc(fs, 'places', id));
    await b.commit();
    return snap.docs.map(d => d.data());
  },

  // Fotos de un sitio (col = 'places') o de un plan (col = 'plans')
  async photos(ownerId, col = 'places') {
    const snap = await F.getDocs(F.collection(fs, col, ownerId, 'photos'));
    return snap.docs.map(d => ({ ...d.data(), id: d.id }));
  },

  savePhoto(ownerId, photo, col = 'places') { return F.setDoc(F.doc(fs, col, ownerId, 'photos', photo.id), clean(photo)); },
  updatePhoto(ownerId, id, data, col = 'places') { return F.setDoc(F.doc(fs, col, ownerId, 'photos', id), clean(data), { merge: true }); },
  deletePhoto(ownerId, id, col = 'places') { return F.deleteDoc(F.doc(fs, col, ownerId, 'photos', id)); },

  /** Escucha los planes en tiempo real. */
  watchPlans(onData, onError) {
    return F.onSnapshot(F.collection(fs, 'plans'),
      snap => onData(snap.docs.map(d => ({ ...d.data(), id: d.id }))),
      onError);
  },
  savePlan(plan) { return F.setDoc(F.doc(fs, 'plans', plan.id), clean(plan)); },
  /** Borra el plan y sus fotos. Devuelve los datos de las fotos borradas. */
  async deletePlan(id) {
    const snap = await F.getDocs(F.collection(fs, 'plans', id, 'photos'));
    const b = F.writeBatch(fs);
    snap.docs.forEach(d => b.delete(d.ref));
    b.delete(F.doc(fs, 'plans', id));
    await b.commit();
    return snap.docs.map(d => d.data());
  },

  /** Últimas entradas del historial de actividad, en tiempo real. */
  watchActivity(onData, onError, max = 40) {
    const q = F.query(F.collection(fs, 'activity'), F.orderBy('at', 'desc'), F.limit(max));
    return F.onSnapshot(q, snap => onData(snap.docs.map(d => ({ ...d.data(), id: d.id }))), onError);
  },

  logActivity(a) { return F.setDoc(F.doc(fs, 'activity', a.id), clean(a)); },

  // ---- Cola de originales para el álbum del propietario ----
  // Google Fotos solo deja subir al álbum de la propia cuenta. Por eso los demás dejan aquí el original
  // (troceado: un documento de Firestore no puede pasar de 1 MiB) y el móvil del propietario lo sube a su álbum.

  /** Deja una foto en la cola. item: { id, placeId | planId, by, createdAt } */
  async enqueueUpload(item, blob) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    const n = Math.max(1, Math.ceil(buf.length / QUEUE_PART));
    const b = F.writeBatch(fs);
    for (let i = 0; i < n; i++) {
      b.set(F.doc(fs, 'uploadQueue', item.id, 'parts', String(i)),
        { data: F.Bytes.fromUint8Array(buf.slice(i * QUEUE_PART, (i + 1) * QUEUE_PART)) });
    }
    // En el mismo lote: el propietario nunca ve la entrada sin sus trozos
    b.set(F.doc(fs, 'uploadQueue', item.id), clean({ ...item, parts: n, type: blob.type || 'image/jpeg' }));
    return b.commit();
  },

  /** Escucha la cola (solo los datos de cada entrada, sin la foto). */
  watchQueue(onData, onError) {
    return F.onSnapshot(F.collection(fs, 'uploadQueue'),
      snap => onData(snap.docs.map(d => ({ ...d.data(), id: d.id }))), onError);
  },

  /** Reconstruye la foto de una entrada de la cola. */
  async queuedBlob(entry) {
    const snap = await F.getDocs(F.collection(fs, 'uploadQueue', entry.id, 'parts'));
    const parts = snap.docs.sort((a, b) => Number(a.id) - Number(b.id)).map(d => d.data().data.toUint8Array());
    if (parts.length !== entry.parts) throw new Error('Foto incompleta en la cola');
    return new Blob(parts, { type: entry.type || 'image/jpeg' });
  },

  async dequeue(id) {
    const snap = await F.getDocs(F.collection(fs, 'uploadQueue', id, 'parts'));
    const b = F.writeBatch(fs);
    snap.docs.forEach(d => b.delete(d.ref));
    b.delete(F.doc(fs, 'uploadQueue', id));
    await b.commit();
  },

  async getMembers() {
    const s = await F.getDoc(F.doc(fs, 'config', 'members'));
    return s.exists() ? s.data() : null;
  },
  saveMembers(data) { return F.setDoc(F.doc(fs, 'config', 'members'), clean(data)); },

  /** Borra la caché local de Firestore de este dispositivo (no toca los datos de la nube). */
  async clearLocalCache() {
    try { await F.terminate(fs); await F.clearIndexedDbPersistence(fs); } catch { /* sin caché */ }
  },
};
