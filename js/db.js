// Almacenamiento local con IndexedDB (sitios + fotos como Blob).
const DB_NAME = 'mis-sitios';
const DB_VERSION = 1;
let dbPromise;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('places')) db.createObjectStore('places', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('photos')) {
          const s = db.createObjectStore('photos', { keyPath: 'id' });
          s.createIndex('placeId', 'placeId');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function run(storeName, mode, fn) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    const req = fn(store);
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export const db = {
  all: (store) => run(store, 'readonly', s => s.getAll()),
  get: (store, id) => run(store, 'readonly', s => s.get(id)),
  put: (store, value) => run(store, 'readwrite', s => s.put(value)),
  del: (store, id) => run(store, 'readwrite', s => s.delete(id)),
  clear: (store) => run(store, 'readwrite', s => s.clear()),
  putMany: (store, values) => run(store, 'readwrite', s => { values.forEach(v => s.put(v)); }),
  photosOf: (placeId) => run('photos', 'readonly', s => s.index('placeId').getAll(placeId)),
  delPhotosOf: (placeId) => run('photos', 'readwrite', s => {
    const req = s.index('placeId').openKeyCursor(IDBKeyRange.only(placeId));
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) { s.delete(cur.primaryKey); cur.continue(); }
    };
  }),
};

export function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
}
