// Integración con Google Fotos (Library API) desde el navegador.
// - Inicio de sesión con Google Identity Services (token de acceso de 1 h, sin servidor).
// - La app crea su propio álbum "Mis Sitios", sube allí las fotos de las reseñas y puede leerlas o quitarlas del álbum.
// - Limitaciones de Google (desde 2025): la app solo ve las fotos que ella ha subido, no puede borrarlas de la
//   biblioteca ni compartir el álbum por API (eso se hace a mano desde Google Fotos).

const SCOPES = [
  'https://www.googleapis.com/auth/photoslibrary.appendonly',
  'https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata',
  'https://www.googleapis.com/auth/photoslibrary.edit.appcreateddata',
];
const API = 'https://photoslibrary.googleapis.com/v1';
export const ALBUM_TITLE = 'Mis Sitios';

const ls = {
  get(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* sin almacenamiento */ } },
};

let token = '';
let tokenExp = 0;
let tokenClient = null;
let pending = null; // { resolve, reject } de la petición de token en curso
let gisPromise = null;
let albumChecked = ''; // álbum ya verificado en esta sesión

export class NeedsAuthError extends Error {
  constructor() { super('Conecta Google Fotos para continuar.'); this.name = 'NeedsAuthError'; }
}

export const gp = {
  clientId: () => ls.get('ms.gp.clientId'),
  setClientId: (v) => { ls.set('ms.gp.clientId', v.trim()); tokenClient = null; },
  /** El usuario activó Google Fotos (aunque el token haya caducado). */
  enabled: () => !!ls.get('ms.gp.clientId') && ls.get('ms.gp.connected') === '1',
  hasToken: () => !!token && Date.now() < tokenExp - 60_000,
  album: () => ({ id: ls.get('ms.gp.albumId'), url: ls.get('ms.gp.albumUrl') }),

  /** Carga la librería de Google. Llamarla con antelación para que el popup salga dentro del clic. */
  preload() {
    if (!this.clientId()) return Promise.resolve();
    return loadGis().then(initClient).catch(() => {});
  },

  /**
   * Pide un token. Debe llamarse de forma síncrona dentro de un clic (si no, el navegador bloquea la ventana).
   * prompt '' = sin preguntar si ya se dio permiso; 'consent' = mostrar la pantalla de permisos.
   */
  requestToken(prompt = '') {
    if (!tokenClient) {
      return loadGis().then(initClient).then(() => this.requestToken(prompt));
    }
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      tokenClient.requestAccessToken({ prompt });
    });
  },

  async connect() {
    await this.requestToken('consent');
    ls.set('ms.gp.connected', '1');
    await this.ensureAlbum();
  },

  disconnect() {
    if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
    token = ''; tokenExp = 0;
    ls.set('ms.gp.connected', '');
  },

  /** Busca el álbum creado por la app o lo crea. */
  async ensureAlbum() {
    const saved = this.album();
    if (saved.id && albumChecked === saved.id) return saved.id;
    if (saved.id) {
      try {
        const a = await api(`/albums/${encodeURIComponent(saved.id)}`);
        ls.set('ms.gp.albumUrl', a.productUrl || saved.url);
        albumChecked = a.id;
        return a.id;
      } catch (e) { if (e instanceof NeedsAuthError) throw e; /* el álbum ya no existe: se busca o crea otro */ }
    }
    let pageToken = '';
    do {
      const r = await api('/albums?pageSize=50' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''));
      const found = (r.albums || []).find(a => a.title === ALBUM_TITLE);
      if (found) { saveAlbum(found); return found.id; }
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    const created = await api('/albums', { method: 'POST', body: { album: { title: ALBUM_TITLE } } });
    saveAlbum(created);
    return created.id;
  },

  /**
   * Sube fotos al álbum. items: [{ blob, fileName, description }]
   * Devuelve un array (mismo orden) con el id del elemento en Google Fotos o null si falló.
   */
  async upload(items) {
    if (!items.length) return [];
    const albumId = await this.ensureAlbum();
    const tokens = await Promise.all(items.map(async it => {
      try { return await uploadBytes(it.blob); } catch (e) { if (e instanceof NeedsAuthError) throw e; return null; }
    }));
    const out = new Array(items.length).fill(null);
    const ok = items.map((it, i) => ({ it, i, t: tokens[i] })).filter(x => x.t);
    for (let k = 0; k < ok.length; k += 50) { // máximo 50 por llamada; nunca en paralelo
      const chunk = ok.slice(k, k + 50);
      const r = await api('/mediaItems:batchCreate', {
        method: 'POST',
        body: {
          albumId,
          newMediaItems: chunk.map(({ it, t }) => ({
            description: (it.description || '').slice(0, 1000),
            simpleMediaItem: { uploadToken: t, fileName: it.fileName },
          })),
        },
      });
      (r.newMediaItemResults || []).forEach((res, j) => {
        if (res.mediaItem?.id && !res.status?.code) out[chunk[j].i] = res.mediaItem.id;
      });
    }
    return out;
  },

  /** Quita fotos del álbum (siguen en la biblioteca de Google Fotos: la API no permite borrarlas). */
  async removeFromAlbum(mediaIds) {
    const ids = mediaIds.filter(Boolean);
    const albumId = this.album().id;
    if (!ids.length || !albumId) return;
    for (const id of ids) { // de una en una: si una ya no está en el álbum, la llamada entera fallaría
      try {
        await api(`/albums/${encodeURIComponent(albumId)}:batchRemoveMediaItems`, { method: 'POST', body: { mediaItemIds: [id] } });
      } catch (e) { if (e instanceof NeedsAuthError) throw e; }
    }
  },

  /** URLs temporales (60 min) de las fotos. Devuelve { mediaId: baseUrl }. */
  async baseUrls(mediaIds) {
    const ids = [...new Set(mediaIds.filter(Boolean))];
    const map = {};
    for (let k = 0; k < ids.length; k += 50) {
      const qs = ids.slice(k, k + 50).map(id => 'mediaItemIds=' + encodeURIComponent(id)).join('&');
      const r = await api('/mediaItems:batchGet?' + qs);
      (r.mediaItemResults || []).forEach(x => { if (x.mediaItem) map[x.mediaItem.id] = x.mediaItem.baseUrl; });
    }
    return map;
  },
};

function saveAlbum(a) {
  albumChecked = a.id;
  ls.set('ms.gp.albumId', a.id);
  ls.set('ms.gp.albumUrl', a.productUrl || '');
}

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { gisPromise = null; reject(new Error('No se pudo cargar el inicio de sesión de Google.')); };
      document.head.appendChild(s);
    });
  }
  return gisPromise;
}

function initClient() {
  if (tokenClient) return;
  const clientId = gp.clientId();
  if (!clientId) throw new Error('Falta el ID de cliente de Google (Ajustes).');
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: SCOPES.join(' '),
    callback: (resp) => {
      const p = pending; pending = null;
      if (!p) return;
      if (resp.error) return p.reject(new Error(resp.error_description || resp.error));
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, ...SCOPES)) {
        return p.reject(new Error('Hay que marcar todos los permisos de Google Fotos para que funcione.'));
      }
      token = resp.access_token;
      tokenExp = Date.now() + Number(resp.expires_in || 3600) * 1000;
      p.resolve(token);
    },
    error_callback: (err) => {
      const p = pending; pending = null;
      if (!p) return;
      p.reject(new Error(err?.type === 'popup_closed' ? 'Se cerró la ventana de Google.'
        : err?.type === 'popup_failed_to_open' ? 'El navegador bloqueó la ventana de Google. Permite las ventanas emergentes.'
          : 'No se pudo iniciar sesión en Google.'));
    },
  });
}

async function api(path, { method = 'GET', body } = {}) {
  if (!gp.hasToken()) throw new NeedsAuthError();
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { token = ''; throw new NeedsAuthError(); }
  if (!r.ok) {
    let msg = `Google Fotos respondió ${r.status}`;
    try { msg = (await r.json()).error?.message || msg; } catch { /* sin cuerpo */ }
    const e = new Error(msg); e.status = r.status; throw e;
  }
  const text = await r.text();
  return text ? JSON.parse(text) : {};
}

async function uploadBytes(blob) {
  if (!gp.hasToken()) throw new NeedsAuthError();
  const r = await fetch(API + '/uploads', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-type': 'application/octet-stream',
      'X-Goog-Upload-Content-Type': blob.type || 'image/jpeg',
      'X-Goog-Upload-Protocol': 'raw',
    },
    body: blob,
  });
  if (r.status === 401) { token = ''; throw new NeedsAuthError(); }
  if (!r.ok) throw new Error('Error al subir la foto (' + r.status + ')');
  return r.text(); // token de subida (texto plano)
}
