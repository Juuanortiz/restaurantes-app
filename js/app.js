import { db, uid } from './db.js';
import {
  KINDS, CUISINES, detectPlatform, findUrl, fetchVideoMeta, thumbnailToDataUrl,
  heuristicParse, claudeExtract, friendlyApiError,
} from './extract.js';
import { gp } from './gphotos.js';
import { cloud, getConfig, setConfig, parseConfig } from './cloud.js';
import { searchPlaces, findPlace, matchPlace, sameName, distanceM, ATTRIBUTION_HTML } from './osm.js';
import { parseGoogleList } from './gmaps.js';
import { wrappedYears, computeWrapped, buildSlides, previewHtml, openStory, shareText } from './wrapped.js';
import './remind-core.js'; // self.MSRemind: recordatorios de reservas (compartido con el service worker)

// ---------- Utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euros = (n) => (n ? '€'.repeat(n) : '');
const starsTxt = (r) => (r ? '★'.repeat(r) + '☆'.repeat(5 - r) : '');
const fmtDate = (t) => (t ? new Date(t).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const KIND_EMOJI = { 'Restaurante': '🍽️', 'Bar': '🍻', 'Cafetería': '☕', 'Pastelería / Panadería': '🥐', 'Heladería': '🍦', 'Food truck': '🚚', 'Mercado': '🧺', 'Evento': '🎪', 'Otro': '📍' };
const AGAIN = { si: 'Volvería', quiza: 'Quizá volvería', no: 'No volvería' };
// Categorías de reseña: un mismo sitio puede tener varias reseñas (p. ej. una de aperitivo y otra de cena)
const CATEGORIES = {
  desayuno: ['Desayuno', '🥐'], brunch: ['Brunch', '🥞'], aperitivo: ['Aperitivo', '🫒'], comida: ['Comida', '🍽️'],
  cena: ['Cena', '🌙'], coctel: ['Cóctel', '🍸'], copas: ['Copas', '🍷'], postre: ['Postre', '🍰'], cafe: ['Café', '☕'], otro: ['Otro', '📍'],
};
const catLabel = (k) => (CATEGORIES[k] ? `${CATEGORIES[k][1]} ${CATEGORIES[k][0]}` : 'Sin categoría');
const avgTxt = (n) => n.toLocaleString('es-ES', { maximumFractionDigits: 1 });
const pad = (n) => String(n).padStart(2, '0');
/** Fecha local AAAA-MM-DD (toISOString daría la de UTC, que de madrugada es el día anterior). */
const localISO = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOffset = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localISO(d); };

// ---------- Reservas ----------
// Un sitio reservado guarda `reservation` = { date, time, people, note, by, at }. Sigue en su lista
// (normalmente Pendientes) y se muestra arriba, en «Reservados», hasta que se escribe la reseña.
const resvStart = (rv) => {
  const [y, m, d] = rv.date.split('-').map(Number);
  const [hh, mm] = (rv.time || '00:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh || 0, mm || 0);
};
/** ¿Ya ha llegado la hora? (sin hora: a partir del día siguiente). Entonces toca la reseña. */
const resvDone = (rv) => (rv.time ? Date.now() >= resvStart(rv).getTime() : rv.date < localISO());
function resvWhen(rv, long = false) {
  const rel = { [localISO()]: 'Hoy', [dayOffset(1)]: 'Mañana', [dayOffset(-1)]: 'Ayer' }[rv.date];
  const day = rel || resvStart(rv).toLocaleDateString('es-ES', long
    ? { weekday: 'long', day: 'numeric', month: 'long' }
    : { weekday: 'short', day: 'numeric', month: 'short' });
  return day + (rv.time ? ` · ${rv.time}` : '');
}
/** Categoría de reseña probable según la hora de la reserva. */
function guessCategory(time) {
  if (!time) return '';
  const [h, m] = time.split(':').map(Number);
  const t = h + (m || 0) / 60;
  return t < 11.5 ? 'desayuno' : t < 13 ? 'brunch' : t < 17 ? 'comida' : t < 20 ? 'aperitivo' : 'cena';
}
const hasResv = (p) => !!p.reservation?.date;

/** Reseñas de la más reciente a la más antigua. */
const sortReviews = (list) => [...list].sort((a, b) => (b.visitDate || '').localeCompare(a.visitDate || '') || (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0));

/**
 * Cada sitio guarda sus reseñas en `reviews` (lista). `review` NO se guarda: es un resumen calculado
 * (media de estrellas, última visita…) que usan las tarjetas, filtros, orden y mapa.
 * Los sitios del formato antiguo (una sola `review`) se convierten aquí y se guardan así al editarlos.
 */
function normalizePlace(p) {
  if (!Array.isArray(p.reviews)) {
    p.reviews = p.review?.rating ? [{ id: 'r0', category: '', ...p.review, photoIds: p.photoIds || [] }] : [];
  }
  p.review = summarize(p.reviews);
  return p;
}

function summarize(reviews) {
  const rated = reviews.filter(r => r.rating);
  if (!rated.length) return null;
  const [last] = sortReviews(rated);
  const avg = rated.reduce((s, r) => s + r.rating, 0) / rated.length;
  return {
    rating: Math.round(avg), avg, count: rated.length,
    again: last.again || '', visitDate: last.visitDate || '',
    text: rated.map(r => r.text).filter(Boolean).join(' '),
    highlights: rated.map(r => r.highlights).filter(Boolean).join(', '),
  };
}

const store = {
  get(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
};

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

function mapsUrl(p) {
  if (p.gmaps && /^https:\/\//i.test(p.gmaps)) return p.gmaps; // enlace original de la lista de Google Maps importada
  const q = [p.name, p.address, p.area, p.city].filter(Boolean).join(', ');
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
}

function safeHref(u) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('@')) return 'https://www.instagram.com/' + u.slice(1);
  return 'https://' + u;
}

const blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
const dataUrlToBlob = async (u) => (await fetch(u)).blob();

async function compressImage(file, max = 1600, quality = 0.85) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(res => c.toBlob(b => res(b || file), 'image/jpeg', quality));
  } catch {
    return file; // formato no soportado por canvas (p. ej. HEIC en algunos navegadores)
  }
}
// Miniatura que se guarda en la lista compartida (~60-100 KB) y portada de la tarjeta (~8 KB)
const makeThumb = async (blob) => blobToDataUrl(await compressImage(blob, 800, 0.72));
const makeCover = async (dataUrl) => (dataUrl ? blobToDataUrl(await compressImage(await dataUrlToBlob(dataUrl), 160, 0.7)) : '');

// ---------- Estado ----------
const emptyFilters = () => ({ cuisine: new Set(), kind: new Set(), price: new Set(), city: new Set(), minRating: 0, again: new Set(), category: new Set() });
const state = {
  phase: 'loading', // loading | setup | login | denied | app
  user: null,       // { uid, name, email }
  members: null,    // { owner, emails, albumUrl }
  places: [],
  tab: 'pendientes',
  search: { pendientes: '', probados: '' },
  sort: { pendientes: store.get('ms.sort.pendientes', 'manual'), probados: store.get('ms.sort.probados', 'rating') },
  filters: { pendientes: emptyFilters(), probados: emptyFilters() },
  filtersOpen: false,
  dragging: false,
  pendingShare: null,
  mapFilter: store.get('ms.mapFilter', 'todos'), // todos | pendientes | probados
  locating: false,
  roulette: { status: store.get('ms.roulette.status', 'pendientes'), filters: emptyFilters(), angle: 0, spinning: false, shown: [], winner: null, key: '' },
  activity: [],       // historial compartido (últimas entradas)
  activityError: '',  // p. ej. permission-denied si las reglas de Firestore no incluyen «activity»
  pendingOpen: null,  // id de sitio que abrir al arrancar (al tocar una notificación)
  queue: [],          // fotos de otras personas esperando a que el propietario las suba a su álbum
  plans: [],          // planes compartidos (colección «plans»)
  wrapped: { period: '', stats: null },
  plansError: '',     // p. ej. permission-denied si las reglas de Firestore no incluyen «plans»
  plansLoaded: false, // hasta que llegan, no se sabe si una foto pendiente de un plan sigue existiendo
  planSearch: '',
};

const me = () => ({ name: state.user?.name || '', email: state.user?.email || '' });
const myEmail = () => state.user?.email || '';
// El álbum compartido es el «Mis Sitios» del propietario: solo su móvil sube a Google Fotos; los demás usan la cola
const albumOwner = () => (state.members?.owner || '').toLowerCase();
const amAlbumOwner = () => !albumOwner() || albumOwner() === myEmail();
const personName = (who) => (who?.name || (who?.email || '').split('@')[0] || 'alguien');

const SORTS = {
  pendientes: [['manual', 'Nuestro orden'], ['recent', 'Más recientes'], ['priceAsc', 'Precio ↑'], ['priceDesc', 'Precio ↓'], ['name', 'Nombre']],
  probados: [['rating', 'Mejor valorados'], ['manual', 'Nuestro ranking'], ['visit', 'Visita reciente'], ['priceAsc', 'Precio ↑'], ['priceDesc', 'Precio ↓'], ['name', 'Nombre']],
};

function onWriteError(e) {
  console.error(e);
  toast(e?.code === 'permission-denied' ? 'Tu cuenta no tiene permiso para guardar en esta lista.' : 'Error al guardar: ' + (e?.message || e), 4500);
}

function upsertLocal(p) {
  normalizePlace(p);
  const i = state.places.findIndex(x => x.id === p.id);
  if (i >= 0) state.places[i] = p; else state.places.push(p);
}

function savePlace(p) {
  p.updatedAt = Date.now();
  p.updatedBy = me();
  upsertLocal(p);
  cloud.savePlace(p).catch(onWriteError);
}

function nextOrder(status) {
  const orders = state.places.filter(p => p.status === status).map(p => p.order ?? 0);
  return orders.length ? Math.max(...orders) + 1 : 0;
}

// ---------- Fases (configuración, acceso, app) ----------
function setPhase(phase, info = '') {
  state.phase = phase;
  const app = phase === 'app';
  $('#tabs').hidden = !app;
  $('#btn-add').hidden = !app;
  $('#btn-activity').hidden = !app;
  $('#view-gate').hidden = app;
  if (!app) {
    $('#view-list').hidden = true;
    $('#view-settings').hidden = true;
    $('#view-map').hidden = true;
    $('#view-roulette').hidden = true;
    $('#view-plans').hidden = true;
    $('#view-wrapped').hidden = true;
    renderGate(info);
  } else {
    route();
  }
}

function renderGate(info) {
  const g = $('#view-gate');
  const p = state.phase;
  if (p === 'loading') {
    g.innerHTML = `<div class="gate"><div class="status-line" style="justify-content:center"><span class="spinner"></span> Cargando…</div></div>`;
    return;
  }
  if (p === 'login') {
    g.innerHTML = `<div class="gate">
      <div class="big">🍽️</div>
      <h2>Vuestra lista de sitios</h2>
      <p class="muted">Entra con tu cuenta de Google para ver y editar la lista compartida.</p>
      ${info ? `<p class="note">${esc(info)}</p>` : ''}
      <button class="btn btn-primary" type="button" data-action="sign-in">Entrar con Google</button>
      <p class="small muted" style="margin-top:24px"><a href="#" data-action="reset-config">Cambiar la configuración de Firebase</a></p>
    </div>`;
    return;
  }
  if (p === 'denied') {
    g.innerHTML = `<div class="gate">
      <div class="big">🔒</div>
      <h2>Sin acceso a la lista</h2>
      <p>La cuenta <strong>${esc(myEmail())}</strong> no está autorizada.</p>
      <p class="muted">Si eres otra persona de la lista, pide al propietario que añada tu correo en <em>Ajustes → Lista compartida</em>.</p>
      <div class="panel small" style="text-align:left">
        <strong>Si eres el propietario</strong>, revisa en la consola de Firebase:
        <ol>
          <li>Firestore Database → <em>Reglas</em>: que <code>TU_CORREO@gmail.com</code> se haya cambiado por <strong>${esc(myEmail())}</strong> y que hayas pulsado <em>Publicar</em> (tarda hasta 1 minuto en aplicarse).</li>
          <li>Que estés en el proyecto <strong>${esc(getConfig()?.projectId || '?')}</strong>, el mismo de la configuración pegada en la app.</li>
        </ol>
        <p class="muted">Error de Firebase: ${esc(info || 'permission-denied')}</p>
      </div>
      <div class="row" style="justify-content:center">
        <button class="btn btn-primary" type="button" data-action="retry">Reintentar</button>
        <button class="btn" type="button" data-action="sign-out">Cerrar sesión</button>
      </div>
    </div>`;
    return;
  }
  // setup
  g.innerHTML = `<div class="gate">
    <div class="big">🍽️</div>
    <h2>Configurar la lista compartida</h2>
    <p class="muted">Si alguien te ha enviado un <strong>enlace de invitación</strong>, ábrelo y la app se configurará sola.</p>
    ${info ? `<p class="note">${esc(info)}</p>` : ''}
    <div class="panel">
      <p class="small">Si eres quien crea la lista, sigue los pasos del README (Firebase) y pega aquí la configuración de tu app web de Firebase:</p>
      <form id="setup-form">
        <label class="field">Configuración de Firebase
          <textarea name="config" rows="8" placeholder='const firebaseConfig = {&#10;  apiKey: "…",&#10;  authDomain: "…",&#10;  projectId: "…",&#10;  appId: "…"&#10;};' required></textarea>
        </label>
        <label class="field">ID de cliente de Google (para Google Fotos, opcional)
          <input name="clientId" placeholder="…apps.googleusercontent.com" value="${esc(gp.clientId())}" autocomplete="off">
        </label>
        <button class="btn btn-primary" type="submit">Guardar y continuar</button>
      </form>
    </div>
  </div>`;
}

let unwatch = null;
function startWatch() {
  if (unwatch) unwatch();
  unwatch = cloud.watchPlaces(list => {
    state.places = list.map(normalizePlace);
    if (state.phase !== 'app') {
      setPhase('app');
      loadMembers();
      startActivity();
      startPlans();
      flushShare();
      if (state.pendingOpen) { showDetail(state.pendingOpen); state.pendingOpen = null; }
    } else if (!state.dragging) {
      refreshView();
    }
    syncReminders();
  }, err => {
    console.error(err);
    if (err.code === 'permission-denied') setPhase('denied', `${err.code}: ${err.message}`);
    else toast('Error de conexión con la lista: ' + err.message, 5000);
  });
}

function refreshView() {
  if (state.phase !== 'app') return;
  if (state.tab === 'ajustes') renderCounts();
  else if (state.tab === 'mapa') renderMap();
  else if (state.tab === 'ruleta') renderRoulette();
  else if (state.tab === 'planes') renderPlans();
  else if (state.tab === 'wrapped') renderWrapped();
  else renderList();
}

async function loadMembers() {
  try { state.members = await cloud.getMembers(); } catch { state.members = null; }
  startQueue();
  if (state.tab === 'ajustes') { renderMembers(); renderGooglePanel(); }
}

// ---------- Navegación ----------
function route() {
  if (state.phase !== 'app') return;
  const h = (location.hash || '#pendientes').slice(1);
  state.tab = ['pendientes', 'probados', 'mapa', 'ruleta', 'planes', 'wrapped', 'ajustes'].includes(h) ? h : 'pendientes';
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === state.tab));
  $('#view-list').hidden = !['pendientes', 'probados'].includes(state.tab);
  $('#view-settings').hidden = state.tab !== 'ajustes';
  $('#view-map').hidden = state.tab !== 'mapa';
  $('#view-roulette').hidden = state.tab !== 'ruleta';
  $('#view-plans').hidden = state.tab !== 'planes';
  $('#view-wrapped').hidden = state.tab !== 'wrapped';
  if (state.tab !== 'mapa') stopGeo();
  if (state.tab === 'ajustes') renderSettings();
  else if (state.tab === 'mapa') renderMap();
  else if (state.tab === 'ruleta') renderRoulette();
  else if (state.tab === 'planes') renderPlans();
  else if (state.tab === 'wrapped') renderWrapped();
  else renderList();
}

function renderCounts() {
  $('#count-pendientes').textContent = state.places.filter(p => p.status === 'pendientes').length;
  $('#count-probados').textContent = state.places.filter(p => p.status === 'probados').length;
  $('#count-planes').textContent = state.plans.length;
}

// ---------- Lista ----------
function visiblePlaces() {
  const tab = state.tab;
  const f = state.filters[tab];
  const q = state.search[tab].trim().toLowerCase();
  let items = state.places.filter(p => p.status === tab);

  if (q) items = items.filter(p => matchesQuery(p, q));
  if (f.cuisine.size) items = items.filter(p => f.cuisine.has(p.cuisine || '—'));
  if (f.kind.size) items = items.filter(p => f.kind.has(p.kind || '—'));
  if (f.price.size) items = items.filter(p => f.price.has(String(p.price || 0)));
  if (f.city.size) items = items.filter(p => f.city.has(p.city || '—'));
  if (tab === 'probados') {
    if (f.minRating) items = items.filter(p => (p.review?.rating || 0) >= f.minRating);
    if (f.again.size) items = items.filter(p => f.again.has(p.review?.again || '—'));
    if (f.category.size) items = items.filter(p => p.reviews.some(r => f.category.has(r.category || '—')));
  }

  const s = state.sort[tab];
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
  const cmp = {
    manual: byOrder,
    recent: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
    rating: (a, b) => (b.review?.rating || 0) - (a.review?.rating || 0) || byOrder(a, b),
    visit: (a, b) => (b.review?.visitDate || '').localeCompare(a.review?.visitDate || ''),
    priceAsc: (a, b) => (a.price || 9) - (b.price || 9) || byOrder(a, b),
    priceDesc: (a, b) => (b.price || 0) - (a.price || 0) || byOrder(a, b),
    name: (a, b) => (a.name || '').localeCompare(b.name || '', 'es'),
  }[s] || byOrder;
  return items.sort(cmp);
}

function matchesQuery(p, q) {
  return [p.name, p.cuisine, p.kind, p.city, p.area, p.address, p.description, (p.dishes || []).join(' '), p.review?.text, p.review?.highlights, p.notes, p.reservation?.note]
    .join(' ').toLowerCase().includes(q);
}

/** Sitios reservados (de cualquier lista), del más próximo al más lejano. Se ven arriba de Pendientes. */
function reservedPlaces() {
  const q = state.search.pendientes.trim().toLowerCase();
  return state.places.filter(p => hasResv(p) && (!q || matchesQuery(p, q)))
    .sort((a, b) => resvStart(a.reservation) - resvStart(b.reservation));
}

function activeFilterCount(tab) {
  const f = state.filters[tab];
  return f.cuisine.size + f.kind.size + f.price.size + f.city.size + f.again.size + f.category.size + (f.minRating ? 1 : 0);
}

let sortable;
function renderList() {
  const tab = state.tab;
  renderCounts();

  const sortSel = $('#sort');
  sortSel.innerHTML = SORTS[tab].map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sortSel.value = state.sort[tab];
  if (document.activeElement !== $('#search')) $('#search').value = state.search[tab];

  const n = activeFilterCount(tab);
  $('#filter-badge').hidden = !n;
  $('#filter-badge').textContent = n;
  renderFilters();

  const reserved = tab === 'pendientes' ? reservedPlaces() : [];
  const items = tab === 'pendientes' ? visiblePlaces().filter(p => !hasResv(p)) : visiblePlaces();
  const manual = state.sort[tab] === 'manual';
  const list = $('#list');
  const total = state.places.filter(p => p.status === tab).length;

  const rbox = $('#reserved');
  rbox.hidden = !reserved.length;
  rbox.innerHTML = reserved.length
    ? `<div class="filter-label">📅 Reservados</div><ul class="cards">${reserved.map(p => cardHtml(p, null, false)).join('')}</ul>`
    : '';

  $('#drag-hint').hidden = !(manual && items.length > 1);
  list.innerHTML = items.map((p, i) => cardHtml(p, manual ? i + 1 : null, manual)).join('');

  const empty = $('#empty');
  empty.hidden = items.length > 0 || reserved.length > 0;
  if (!empty.hidden) {
    empty.innerHTML = total
      ? `<div class="big">🔎</div><p>Ningún sitio coincide con la búsqueda o los filtros.</p><button class="btn" type="button" data-action="clear-filters">Quitar filtros</button>`
      : tab === 'pendientes'
        ? `<div class="big">📲</div><p>Aún no hay sitios pendientes.<br>Pega el enlace de un reel o TikTok, o busca un sitio por su nombre.</p><button class="btn btn-primary" type="button" data-action="add">+ Añadir sitio</button>`
        : `<div class="big">⭐</div><p>Cuando probéis un sitio pendiente, escribid la reseña y aparecerá aquí.</p>`;
  }

  if (sortable) { sortable.destroy(); sortable = null; }
  if (manual && window.Sortable && items.length > 1) {
    sortable = window.Sortable.create(list, {
      handle: '.drag', animation: 150,
      onStart: () => { state.dragging = true; },
      onEnd: () => { state.dragging = false; reorderFromDom(items); },
    });
  }
}

function reorderFromDom(prevItems) {
  // Reasigna los "huecos" de orden que ocupaban los elementos visibles: funciona también con filtros activos.
  const slots = prevItems.map(p => p.order ?? 0).sort((a, b) => a - b);
  const ids = $$('#list .card').map(el => el.dataset.id);
  const changed = new Map();
  ids.forEach((id, i) => {
    const p = state.places.find(x => x.id === id);
    if (p && p.order !== slots[i]) { p.order = slots[i]; changed.set(p.id, p); }
  });
  if (new Set(slots).size !== slots.length) { // órdenes repetidos: se renumera la lista entera
    state.places.filter(p => p.status === state.tab).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .forEach((p, i) => { if (p.order !== i) { p.order = i; changed.set(p.id, p); } });
  }
  if (changed.size) cloud.savePlaces([...changed.values()]).catch(onWriteError);
  renderList();
}

function cardHtml(p, rank, manual) {
  const meta = [p.kind, p.cuisine, euros(p.price), [p.area, p.city].filter(Boolean).join(', ')].filter(Boolean);
  const r = p.review;
  const img = p.cover || p.thumbnail;
  const fallback = KIND_EMOJI[p.kind] || '📍';
  const thumb = img
    ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=&quot;thumb&quot;>${fallback}</div>'">`
    : `<div class="thumb" aria-hidden="true">${fallback}</div>`;
  return `<li class="card ${manual ? '' : 'no-drag'}" data-id="${esc(p.id)}" tabindex="0">
    ${manual ? `<button class="drag" type="button" aria-label="Arrastrar para ordenar" title="Arrastrar">⠿</button>` : ''}
    ${thumb}
    <div class="card-main">
      <p class="card-title">${rank ? `<span class="rank">#${rank}</span> ` : ''}${esc(p.name || 'Sin nombre')}</p>
      <div class="card-meta">
        ${r?.rating ? `<span class="stars" aria-label="Media ${avgTxt(r.avg)} de 5">${starsTxt(r.rating)}</span>` : ''}
        ${r?.count > 1 ? `<span class="muted">${r.count} reseñas</span>` : ''}
        ${p.reviews.some(x => CATEGORIES[x.category]) ? `<span title="${esc([...new Set(p.reviews.map(x => CATEGORIES[x.category]?.[0]).filter(Boolean))].join(', '))}">${[...new Set(p.reviews.map(x => CATEGORIES[x.category]?.[1]).filter(Boolean))].join('')}</span>` : ''}
        ${meta.map(m => `<span>${esc(m)}</span>`).join('<span aria-hidden="true">·</span>')}
        ${p.eventDate ? `<span>📅 ${esc(p.eventDate)}</span>` : ''}
      </div>
      ${hasResv(p) ? (resvDone(p.reservation)
        ? `<span class="resv-chip due">⭐ Falta la reseña · ${esc(resvWhen(p.reservation))}</span>`
        : `<span class="resv-chip">📅 Reservado · ${esc(resvWhen(p.reservation))}</span>`) : ''}
    </div>
  </li>`;
}

function renderFilters() {
  const tab = state.tab;
  const box = $('#filters');
  box.hidden = !state.filtersOpen;
  $('#btn-filters').setAttribute('aria-expanded', state.filtersOpen);
  if (!state.filtersOpen) return;

  const f = state.filters[tab];
  const items = state.places.filter(p => p.status === tab);
  const uniq = (fn) => [...new Set(items.map(fn))].sort((a, b) => a.localeCompare(b, 'es'));

  const group = (key, label, values, fmt = v => v) => values.length < 1 ? '' : `
    <div class="filter-group"><div class="filter-label">${label}</div><div class="chips">
      ${values.map(v => `<button type="button" class="chip ${f[key].has(v) ? 'on' : ''}" data-filter="${key}" data-value="${esc(v)}">${esc(fmt(v))}</button>`).join('')}
    </div></div>`;

  let html = '';
  html += group('cuisine', 'Tipo de comida', uniq(p => p.cuisine || '—'));
  html += group('kind', 'Tipo de sitio', uniq(p => p.kind || '—'));
  html += group('price', 'Precio', [...new Set(items.map(p => String(p.price || 0)))].sort(), v => v === '0' ? 'Sin precio' : euros(Number(v)));
  html += group('city', 'Ciudad', uniq(p => p.city || '—'));
  if (tab === 'probados') {
    html += `<div class="filter-group"><div class="filter-label">Valoración mínima</div><div class="chips">
      ${[0, 3, 4, 5].map(v => `<button type="button" class="chip ${f.minRating === v ? 'on' : ''}" data-rating="${v}">${v ? '★'.repeat(v) + (v < 5 ? '+' : '') : 'Todas'}</button>`).join('')}
    </div></div>`;
    html += group('again', '¿Volveríais?', uniq(p => p.review?.again || '—'), v => AGAIN[v] || 'Sin indicar');
    const cats = [...new Set(items.flatMap(p => p.reviews.map(r => r.category || '—')))];
    const catOrder = Object.keys(CATEGORIES);
    cats.sort((a, b) => (catOrder.indexOf(a) + 1 || 99) - (catOrder.indexOf(b) + 1 || 99));
    html += group('category', 'Categoría de reseña', cats, catLabel);
  }
  if (!items.length) html = '<p class="muted small">Añade sitios para poder filtrarlos.</p>';
  html += `<div class="filters-foot"><button type="button" class="btn btn-ghost btn-sm" data-action="clear-filters">Quitar filtros</button></div>`;
  box.innerHTML = html;
}

// ---------- Mapa ----------
const MADRID = [40.4168, -3.7038];
const hasCoords = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && !(p.lat === 0 && p.lon === 0);
const norm = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const geoFailed = new Set(); // sitios no encontrados en esta sesión (no se reintentan)
let map = null;
let markerLayer = null;

function mapPlaces() {
  const f = state.mapFilter;
  return state.places.filter(p => f === 'todos' || p.status === f);
}

function markerIcon(p) {
  const img = p.cover || p.thumbnail;
  const fallback = KIND_EMOJI[p.kind] || '📍';
  const inner = img
    ? `<img src="${esc(img)}" alt="" referrerpolicy="no-referrer" onerror="this.outerHTML='<span>${fallback}</span>'">`
    : `<span>${fallback}</span>`;
  const badge = p.status === 'probados' && p.review?.rating ? `<b class="pin-rating">${p.review.rating}★</b>` : '';
  return window.L.divIcon({
    className: `pin pin-${p.status === 'probados' ? 'ok' : 'pend'}`,
    html: `<div class="pin-bubble">${inner}</div>${badge}`,
    iconSize: [48, 58], iconAnchor: [24, 58], popupAnchor: [0, -54],
  });
}

function popupHtml(p) {
  const img = p.thumbnail || p.cover;
  const meta = [p.kind, p.cuisine, euros(p.price), p.area].filter(Boolean);
  return `<div class="map-pop">
    ${img ? `<img src="${esc(img)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    <strong>${esc(p.name || 'Sin nombre')}</strong>
    ${p.review?.rating ? `<span class="stars">${starsTxt(p.review.rating)}</span>` : `<span class="muted small">Pendiente</span>`}
    ${meta.length ? `<span class="muted small">${esc(meta.join(' · '))}</span>` : ''}
    ${geo.pos ? `<span class="muted small">📍 A ${esc(fmtDistance(window.L.latLng(geo.pos).distanceTo([p.lat, p.lon])))} de ti</span>` : ''}
    <button class="btn btn-sm btn-primary" type="button" data-action="detail" data-id="${esc(p.id)}">Ver ficha</button>
  </div>`;
}

function renderMap() {
  renderCounts();
  $$('#map-filter [data-map-filter]').forEach(b => b.classList.toggle('on', b.dataset.mapFilter === state.mapFilter));
  const L = window.L;
  if (!L) { $('#map-hint').textContent = 'No se ha podido cargar el mapa. Comprueba la conexión y recarga la página.'; return; }
  if (!map) {
    map = L.map('map').setView(MADRID, 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    // Leaflet no deja que los clics del popup lleguen al documento: el botón necesita su propio manejador
    map.on('popupopen', e => {
      const b = e.popup.getElement()?.querySelector('[data-action="detail"]');
      if (b) b.onclick = () => showDetail(b.dataset.id);
    });
    addLocateControl(L);
  }
  requestAnimationFrame(() => map.invalidateSize()); // el contenedor estaba oculto
  autoStartGeo();

  const items = mapPlaces();
  const located = items.filter(hasCoords);
  markerLayer.clearLayers();
  // Los probados se pintan encima de los pendientes
  located.sort((a, b) => (a.status === 'probados') - (b.status === 'probados')).forEach(p => {
    L.marker([p.lat, p.lon], { icon: markerIcon(p), title: p.name || '', riseOnHover: true })
      .bindPopup(() => popupHtml(p), { minWidth: 180, maxWidth: 240 }) // función: la distancia se calcula al abrir
      .addTo(markerLayer);
  });

  const missing = items.filter(p => !hasCoords(p) && p.name && !geoFailed.has(p.id));
  const btn = $('#map-locate');
  if (!state.locating) {
    btn.hidden = !missing.length;
    btn.disabled = false;
    btn.textContent = `📍 Ubicar ${missing.length} ${missing.length === 1 ? 'sitio' : 'sitios'} sin ubicación`;
  }
  const notFound = items.filter(p => !hasCoords(p) && geoFailed.has(p.id)).length;
  $('#map-hint').textContent = !items.length
    ? 'Aún no hay sitios en esta lista.'
    : `${located.length} de ${items.length} sitios en el mapa.` + (notFound ? ` ${notFound} no se han encontrado: ponles la dirección con «Editar datos → 📍 Buscar».` : '');
}

// ---------- Mi ubicación ----------
// El navegador pide permiso la primera vez que se pulsa el botón ◎. Si ya se concedió antes,
// la ubicación se muestra sola al abrir el mapa. Se deja de seguir al salir de la pestaña (ahorra batería).
const geo = { watchId: null, pos: null, accuracy: 0, dot: null, halo: null, btn: null, centerNext: false };

function fmtDistance(m) {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 })} km`;
}

function addLocateControl(L) {
  const Ctl = L.Control.extend({
    options: { position: 'topleft' },
    onAdd() {
      const box = L.DomUtil.create('div', 'leaflet-bar');
      const a = L.DomUtil.create('a', 'geo-btn', box);
      a.href = '#';
      a.role = 'button';
      a.title = 'Mi ubicación';
      a.setAttribute('aria-label', 'Mostrar mi ubicación');
      a.textContent = '◎';
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.on(a, 'click', e => { L.DomEvent.preventDefault(e); onLocateClick(); });
      geo.btn = a;
      return box;
    },
  });
  map.addControl(new Ctl());
}

function onLocateClick() {
  if (geo.pos) map.setView(geo.pos, Math.max(map.getZoom(), 16));
  startGeo(!geo.pos); // si ya se estaba siguiendo, no hace nada más
}

function startGeo(center) {
  if (!('geolocation' in navigator)) { toast('Este navegador no permite obtener la ubicación.'); return; }
  if (!window.isSecureContext) { toast('La ubicación solo funciona con https (o en localhost).', 4000); return; }
  geo.centerNext = center;
  if (geo.watchId !== null) return;
  geo.btn?.classList.add('loading');
  geo.watchId = navigator.geolocation.watchPosition(onGeo, onGeoError, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
}

function stopGeo() {
  if (geo.watchId !== null) navigator.geolocation.clearWatch(geo.watchId);
  geo.watchId = null;
  geo.btn?.classList.remove('loading');
}

function onGeo(position) {
  const L = window.L;
  const { latitude, longitude, accuracy } = position.coords;
  geo.pos = [latitude, longitude];
  geo.accuracy = accuracy;
  store.set('ms.geo', '1');
  geo.btn?.classList.remove('loading');
  geo.btn?.classList.add('on');
  if (!map) return;
  if (!geo.dot) {
    geo.halo = L.circle(geo.pos, { radius: accuracy, className: 'geo-halo', interactive: false }).addTo(map);
    geo.dot = L.circleMarker(geo.pos, { radius: 8, className: 'geo-dot' }).bindTooltip('Estás aquí').addTo(map);
  } else {
    geo.halo.setLatLng(geo.pos).setRadius(accuracy);
    geo.dot.setLatLng(geo.pos);
  }
  if (geo.centerNext) {
    geo.centerNext = false;
    map.setView(geo.pos, Math.max(map.getZoom(), 15));
  }
}

function onGeoError(err) {
  stopGeo();
  if (err.code === err.PERMISSION_DENIED) {
    store.set('ms.geo', '');
    toast('Ubicación bloqueada. Para activarla, pulsa el candado 🔒 de la barra de direcciones y permite «Ubicación».', 6000);
  } else if (err.code === err.TIMEOUT) {
    toast('No se ha podido obtener la ubicación a tiempo. Vuelve a intentarlo.', 4000);
  } else {
    toast('No se ha podido obtener la ubicación.', 4000);
  }
}

/** Al abrir el mapa: si ya se dio permiso antes, se muestra la ubicación sin preguntar. */
async function autoStartGeo() {
  if (geo.watchId !== null || store.get('ms.geo') !== '1' || !navigator.permissions) return;
  try {
    const st = await navigator.permissions.query({ name: 'geolocation' });
    if (st.state === 'granted' && state.tab === 'mapa') startGeo(!geo.pos);
  } catch { /* navegador sin Permissions API: se espera al botón */ }
}

/** Busca en OpenStreetMap las coordenadas de los sitios que no las tienen (1 por segundo). */
async function locateMissing() {
  if (state.locating) return;
  const todo = mapPlaces().filter(p => !hasCoords(p) && p.name && !geoFailed.has(p.id));
  if (!todo.length) return;
  const btn = $('#map-locate');
  state.locating = true;
  btn.disabled = true;
  let ok = 0;
  try {
    for (let i = 0; i < todo.length; i++) {
      btn.textContent = `Buscando ${i + 1} de ${todo.length}…`;
      const p0 = todo[i];
      const city = p0.city || 'Madrid';
      let hit = null;
      try {
        const res = await searchPlaces(`${p0.name} ${city}`, { limit: 5 });
        const n = norm(p0.name);
        hit = res.find(r => r.lat && norm(r.name).includes(n))
          || res.find(r => r.lat && norm(r.name).length > 3 && n.includes(norm(r.name)));
        if (!hit && p0.address) hit = (await searchPlaces(`${p0.address}, ${city}`, { limit: 1 })).find(r => r.lat) || null;
      } catch (e) {
        console.error(e);
      }
      const cur = state.places.find(x => x.id === p0.id);
      if (hit && cur && !hasCoords(cur)) {
        savePlace({ ...cur, lat: hit.lat, lon: hit.lon, osm: cur.osm || hit.osm || '', address: cur.address || hit.address || '', area: cur.area || hit.area || '' });
        ok++;
      } else if (!hit) {
        geoFailed.add(p0.id);
      }
      if (state.tab === 'mapa') renderMap();
    }
  } finally {
    state.locating = false;
    if (state.tab === 'mapa') renderMap();
  }
  const fail = todo.length - ok;
  toast(`${ok} ${ok === 1 ? 'sitio ubicado' : 'sitios ubicados'} en el mapa.` + (fail ? ` ${fail} sin encontrar.` : ''), 3500);
}

// ---------- Ruleta ----------
const WHEEL_MAX = 16; // con más sitios la ruleta muestra una muestra al azar (el ganador siempre está en ella)
const WHEEL_R = 150;
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Sitios de la lista elegida en la ruleta (sin aplicar los filtros). */
function roulettePool() {
  const st = state.roulette.status;
  return state.places.filter(p => st === 'todos' || p.status === st);
}

function rouletteCandidates() {
  const f = state.roulette.filters;
  let items = roulettePool();
  if (f.cuisine.size) items = items.filter(p => f.cuisine.has(p.cuisine || '—'));
  if (f.kind.size) items = items.filter(p => f.kind.has(p.kind || '—'));
  if (f.price.size) items = items.filter(p => f.price.has(String(p.price || 0)));
  if (f.city.size) items = items.filter(p => f.city.has(p.city || '—'));
  if (f.minRating) items = items.filter(p => (p.review?.rating || 0) >= f.minRating);
  if (f.again.size) items = items.filter(p => f.again.has(p.review?.again || '—'));
  return items;
}

function renderRouletteFilters() {
  const r = state.roulette;
  const f = r.filters;
  const items = roulettePool();
  const uniq = (fn) => [...new Set(items.map(fn))].sort((a, b) => a.localeCompare(b, 'es'));
  const group = (key, label, values, fmt = v => v) => values.length < 2 && !f[key].size ? '' : `
    <div class="filter-group"><div class="filter-label">${label}</div><div class="chips">
      ${values.map(v => `<button type="button" class="chip ${f[key].has(v) ? 'on' : ''}" data-rfilter="${key}" data-value="${esc(v)}">${esc(fmt(v))}</button>`).join('')}
    </div></div>`;

  let html = `<div class="filter-group"><div class="filter-label">¿De qué lista?</div><div class="chips">
    ${[['pendientes', 'Pendientes'], ['probados', 'Probados'], ['todos', 'Todos']].map(([v, l]) =>
      `<button type="button" class="chip ${r.status === v ? 'on' : ''}" data-rstatus="${v}">${l}</button>`).join('')}
  </div></div>`;
  html += group('cuisine', 'Tipo de comida', uniq(p => p.cuisine || '—'), v => v === '—' ? 'Sin indicar' : v);
  html += group('kind', 'Tipo de sitio', uniq(p => p.kind || '—'), v => v === '—' ? 'Sin indicar' : `${KIND_EMOJI[v] || ''} ${v}`.trim());
  html += group('price', 'Precio', [...new Set(items.map(p => String(p.price || 0)))].sort(), v => v === '0' ? 'Sin precio' : euros(Number(v)));
  html += group('city', 'Ciudad', uniq(p => p.city || '—'), v => v === '—' ? 'Sin indicar' : v);
  if (r.status !== 'pendientes' && items.some(p => p.review?.rating)) {
    html += `<div class="filter-group"><div class="filter-label">Valoración mínima</div><div class="chips">
      ${[0, 3, 4, 5].map(v => `<button type="button" class="chip ${f.minRating === v ? 'on' : ''}" data-rrating="${v}">${v ? '★'.repeat(v) + (v < 5 ? '+' : '') : 'Todas'}</button>`).join('')}
    </div></div>`;
    html += group('again', '¿Volveríais?', uniq(p => p.review?.again || '—'), v => AGAIN[v] || 'Sin indicar');
  }
  const n = f.cuisine.size + f.kind.size + f.price.size + f.city.size + f.again.size + (f.minRating ? 1 : 0);
  if (n) html += `<div class="filters-foot"><button type="button" class="btn btn-ghost btn-sm" data-action="roulette-clear">Quitar filtros</button></div>`;
  $('#roulette-filters').innerHTML = html;
}

const shortName = (s, n = 16) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

function drawWheel() {
  const shown = state.roulette.shown;
  const svg = $('#wheel');
  const n = shown.length;
  if (!n) { svg.innerHTML = `<circle r="${WHEEL_R}" class="wheel-empty"/>`; return; }
  const seg = 360 / n;
  const pt = (deg, r) => { const a = (deg - 90) * Math.PI / 180; return [(r * Math.cos(a)).toFixed(2), (r * Math.sin(a)).toFixed(2)]; };
  const fontSize = n > 12 ? 10 : n > 8 ? 12 : 13;
  const slices = shown.map((p, i) => {
    const color = i % 2 ? 'slice-dark' : 'slice-accent'; // colores de la app, alternos
    const mid = (i + 0.5) * seg;
    const shape = n === 1
      ? `<circle r="${WHEEL_R}" class="${color}"/>`
      : (() => { const [x1, y1] = pt(i * seg, WHEEL_R); const [x2, y2] = pt((i + 1) * seg, WHEEL_R);
          return `<path d="M0 0 L${x1} ${y1} A${WHEEL_R} ${WHEEL_R} 0 ${seg > 180 ? 1 : 0} 1 ${x2} ${y2} Z" class="${color}"/>`; })();
    const label = `${KIND_EMOJI[p.kind] || '📍'} ${shortName(p.name || 'Sin nombre', n > 12 ? 13 : 16)}`;
    // El texto va a lo largo del radio, del centro hacia fuera
    return `<g>${shape}<text transform="rotate(${(mid - 90).toFixed(2)}) translate(${WHEEL_R - 10} 0)" text-anchor="end" dominant-baseline="central" font-size="${fontSize}">${esc(label)}</text></g>`;
  }).join('');
  svg.innerHTML = `<g id="wheel-rot" style="transform: rotate(${state.roulette.angle}deg)">${slices}</g><circle r="${WHEEL_R}" class="wheel-rim"/>`;
}

function renderRoulette() {
  renderCounts();
  const r = state.roulette;
  if (r.spinning) return; // no se redibuja a mitad de giro (p. ej. si llega un cambio de la lista compartida)
  renderRouletteFilters();
  const cands = rouletteCandidates();
  // Solo se vuelve a barajar si cambia el conjunto de candidatos
  const key = cands.map(p => p.id).sort().join('|');
  if (key !== r.key) {
    r.key = key;
    r.shown = shuffle([...cands]).slice(0, WHEEL_MAX);
    if (r.winner && !cands.some(p => p.id === r.winner)) r.winner = null;
  } else {
    r.shown = r.shown.map(p => state.places.find(x => x.id === p.id)).filter(Boolean); // datos actualizados
  }
  drawWheel();

  const pool = roulettePool().length;
  const btn = $('#wheel-spin');
  btn.disabled = cands.length < 1;
  $('#roulette-hint').textContent = !pool
    ? 'Aún no hay sitios en esta lista.'
    : !cands.length
      ? 'Ningún sitio cumple los filtros.'
      : cands.length > WHEEL_MAX
        ? `${cands.length} sitios posibles (la ruleta muestra ${WHEEL_MAX} al azar, pero puede tocar cualquiera).`
        : `${cands.length} ${cands.length === 1 ? 'sitio posible' : 'sitios posibles'}.`;
  renderRouletteResult();
}

function renderRouletteResult() {
  const box = $('#roulette-result');
  const p = state.places.find(x => x.id === state.roulette.winner);
  box.hidden = !p;
  if (!p) { box.innerHTML = ''; return; }
  const meta = [p.kind, p.cuisine, euros(p.price), [p.area, p.city].filter(Boolean).join(', ')].filter(Boolean);
  const img = p.thumbnail || p.cover;
  box.innerHTML = `
    <div class="filter-label">🎉 Os toca…</div>
    ${img ? `<img src="${esc(img)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    <h2>${KIND_EMOJI[p.kind] || '📍'} ${esc(p.name || 'Sin nombre')}</h2>
    <div class="card-meta">
      ${p.review?.rating ? `<span class="stars">${starsTxt(p.review.rating)}</span>` : ''}
      ${meta.map(m => `<span>${esc(m)}</span>`).join('<span aria-hidden="true">·</span>')}
    </div>
    <div class="row" style="justify-content:center;margin-top:12px">
      <button class="btn btn-primary" type="button" data-action="detail" data-id="${esc(p.id)}">Ver ficha</button>
      <a class="btn" href="${esc(mapsUrl(p))}" target="_blank" rel="noopener">📍 Cómo llegar</a>
      <button class="btn" type="button" data-action="${hasResv(p) ? 'detail' : 'reserve'}" data-id="${esc(p.id)}">${hasResv(p) ? '📅 Ver reserva' : '📅 Hemos reservado'}</button>
      <button class="btn btn-ghost" type="button" data-action="roulette-spin">🔁 Otra vez</button>
    </div>`;
}

function spinRoulette() {
  const r = state.roulette;
  if (r.spinning) return;
  const cands = rouletteCandidates();
  if (!cands.length) return;
  const prev = r.winner;
  // Se elige al azar entre TODOS los candidatos (si hay más de uno, evita repetir el anterior)
  const options = cands.length > 1 ? cands.filter(p => p.id !== prev) : cands;
  const win = options[Math.floor(Math.random() * options.length)];
  if (!r.shown.some(p => p.id === win.id)) {
    r.shown[Math.floor(Math.random() * r.shown.length)] = win;
    drawWheel();
  }
  const n = r.shown.length;
  const seg = 360 / n;
  const idx = r.shown.findIndex(p => p.id === win.id);
  const jitter = (Math.random() - 0.5) * seg * 0.7;
  const want = ((360 - ((idx + 0.5) * seg + jitter)) % 360 + 360) % 360; // ángulo final para que quede bajo la flecha
  const cur = ((r.angle % 360) + 360) % 360;
  const fast = reduceMotion();
  r.angle += (fast ? 0 : 360 * (5 + Math.floor(Math.random() * 3))) + ((want - cur + 360) % 360);
  r.winner = null;
  r.spinning = true;
  renderRouletteResult();
  $('#wheel-spin').disabled = true;

  const rot = $('#wheel-rot');
  const ms = fast ? 0 : 4200;
  void rot.getBoundingClientRect(); // fuerza a aplicar el ángulo anterior antes de animar
  rot.style.transition = fast ? 'none' : `transform ${ms}ms cubic-bezier(.12,.6,.12,1)`;
  rot.style.transform = `rotate(${r.angle}deg)`;
  setTimeout(() => {
    rot.style.transition = '';
    r.spinning = false;
    r.winner = win.id;
    logActivity('roulette', win);
    if (state.tab === 'ruleta') {
      renderRoulette();
      $('#roulette-result').scrollIntoView({ behavior: fast ? 'auto' : 'smooth', block: 'nearest' });
    }
    navigator.vibrate?.(60);
  }, ms + 50);
}

// ---------- Wrapped ----------
function renderWrapped() {
  renderCounts();
  const w = state.wrapped;
  const years = wrappedYears(state.places, state.plans);
  const thisYear = String(new Date().getFullYear());
  if (w.period !== 'todo' && !years.includes(w.period)) w.period = years.includes(thisYear) ? thisYear : (years[0] || '');
  const opts = years.length > 1 ? [...years, 'todo'] : years;
  $('#wrapped-years').innerHTML = opts.length > 1
    ? opts.map(y => `<button type="button" class="chip ${w.period === y ? 'on' : ''}" data-wyear="${esc(y)}">${y === 'todo' ? 'Desde siempre' : esc(y)}</button>`).join('')
    : '';
  w.stats = w.period ? computeWrapped(state.places, w.period, { plans: state.plans }) : null;
  $('#wrapped-body').innerHTML = w.stats
    ? previewHtml(w.stats) + '<p class="hint">Cuenta como visita cada sitio con reseña en su «Fecha de la visita» y cada sitio enlazado en un día de un plan (el mismo sitio el mismo día es una sola visita). La distancia es la suma en línea recta entre sitios visitados uno detrás de otro.</p>'
    : `<div class="empty"><div class="big">✨</div><p>Aún no hay visitas para hacer vuestro Wrapped.</p><p class="small">Cuando escribáis reseñas o apuntéis días en vuestros planes, aquí aparecerá vuestro resumen del año: kilómetros recorridos, sitio de confianza, planes, personalidad…</p></div>`;
}

function openWrapped() {
  const s = state.wrapped.stats;
  if (s) openStory(buildSlides(s, { categories: CATEGORIES, kindEmoji: KIND_EMOJI }));
}

async function shareWrapped() {
  const s = state.wrapped.stats;
  if (!s) return;
  const text = shareText(s);
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (e) {
    if (e?.name === 'AbortError') return;
  }
  try { await navigator.clipboard.writeText(text); toast('Resumen copiado. Pégalo donde quieras.'); } catch { prompt('Copia el resumen:', text); }
}

// ---------- Planes ----------
// Un plan es una lista de actividades del mismo tipo («Senderismo», «Ruta de tapas», «Cine»…) y guarda
// cada día que se ha hecho (o que se va a hacer). Colección «plans»:
//   { id, title, emoji, description, links: [...], notes, cover, createdAt, createdBy, updatedAt, updatedBy,
//     entries: [{ id, date, time, place, rating, notes, placeIds: [...], photoIds: [...], by, at, updatedBy, updatedAt }] }
// Las fotos de los días van en plans/{planId}/photos, como las de las reseñas; `cover` es la miniatura de la tarjeta.
// `place` es texto libre (p. ej. «Peñalara»); `placeIds` enlaza, si se quiere, con sitios de la lista.
const PLAN_EMOJIS = ['📋', '🥾', '🏔️', '🚴', '🏊', '🏖️', '✈️', '🍽️', '🍻', '🍷', '☕', '🎉', '🎂', '💑', '🎭', '🎬', '🎶', '🎳', '🛍️', '🚶', '🧘', '⚽', '🎮', '📚'];
const entryFuture = (e) => e.date > localISO() || (e.date === localISO() && !!e.time && Date.now() < resvStart(e).getTime());
const entryWhen = (e, long = false) => resvWhen({ date: e.date, time: e.time || '' }, long);
const entryKey = (e) => `${e.date} ${e.time || ''}`;
const entryPlaces = (e) => (e.placeIds || []).map(id => state.places.find(p => p.id === id)).filter(Boolean);
/** Días hechos (del más reciente al más antiguo) y próximos (del más cercano al más lejano). */
function planStats(pl) {
  const done = pl.entries.filter(e => !entryFuture(e)).sort((a, b) => entryKey(b).localeCompare(entryKey(a)));
  const next = pl.entries.filter(entryFuture).sort((a, b) => entryKey(a).localeCompare(entryKey(b)));
  return { done, next, last: done[0] || null, upcoming: next[0] || null };
}
const plansWith = (placeId) => state.plans.filter(pl => pl.entries.some(e => (e.placeIds || []).includes(placeId)));
const timesTxt = (n) => (n === 1 ? '1 vez' : `${n} veces`);

function normalizePlan(pl) {
  if (!Array.isArray(pl.entries)) {
    // Primera versión de los planes: un plan con una sola fecha y sus sitios. Se convierte en un día.
    pl.entries = (pl.date || pl.placeIds?.length)
      ? [{ id: 'e-' + pl.id, date: pl.date || localISO(new Date(pl.createdAt || Date.now())), time: pl.time || '', place: '', rating: 0, notes: '', placeIds: pl.placeIds || [], by: pl.createdBy, at: pl.createdAt }]
      : [];
  }
  for (const k of ['date', 'time', 'placeIds', 'status', 'doneAt']) delete pl[k];
  return pl;
}

let unwatchPlans = null;
function startPlans() {
  if (unwatchPlans) unwatchPlans();
  unwatchPlans = cloud.watchPlans(list => {
    state.plans = list.map(normalizePlan);
    state.plansError = '';
    if (!state.plansLoaded) {
      state.plansLoaded = true;
      // Fotos de planes que esperaban a saber si su plan sigue existiendo
      if (!amAlbumOwner()) localUploadsToQueue().catch(console.error);
      else processQueue().catch(console.error);
    }
    renderCounts();
    if (state.tab === 'planes') renderPlans();
    else if (state.tab === 'wrapped') renderWrapped();
  }, err => {
    console.warn(err);
    state.plansError = err.code || err.message || 'error';
    if (state.tab === 'planes') renderPlans();
  });
}
function stopPlans() {
  if (unwatchPlans) { unwatchPlans(); unwatchPlans = null; }
  state.plans = [];
  state.plansLoaded = false;
}

function savePlan(pl) {
  normalizePlan(pl);
  pl.updatedAt = Date.now();
  pl.updatedBy = me();
  const i = state.plans.findIndex(x => x.id === pl.id);
  if (i >= 0) state.plans[i] = pl; else state.plans.push(pl);
  cloud.savePlan(pl).catch(onWriteError);
  if (state.tab === 'planes') renderPlans(); else renderCounts();
}

async function loadPlanPhotos(pl) {
  const ids = new Set(pl.entries.flatMap(e => e.photoIds || []));
  if (!ids.size) return [];
  try { return (await cloud.photos(pl.id, 'plans')).filter(ph => ids.has(ph.id)); } catch (e) { console.error(e); return []; }
}

/** Portada de la tarjeta: la primera foto del día más reciente que tenga fotos. */
async function setPlanCover(pl, base, known = []) {
  const e = [...pl.entries].filter(x => x.photoIds?.length).sort((a, b) => entryKey(b).localeCompare(entryKey(a)))[0];
  const first = e?.photoIds[0] || '';
  if (!first) { pl.cover = ''; pl.coverId = ''; return; }
  if (first === base?.coverId && base.cover) { pl.cover = base.cover; pl.coverId = first; return; }
  let thumb = known.find(x => x.id === first)?.thumb;
  if (!thumb) { try { thumb = (await cloud.photos(pl.id, 'plans')).find(x => x.id === first)?.thumb; } catch { /* sin portada */ } }
  pl.cover = thumb ? await makeCover(thumb) : '';
  pl.coverId = pl.cover ? first : '';
}

function visiblePlans() {
  const q = norm(state.planSearch);
  let items = state.plans;
  if (q) {
    items = items.filter(pl => norm([pl.title, pl.description, pl.notes,
      ...pl.entries.flatMap(e => [e.place, e.notes, ...entryPlaces(e).map(p => p.name)])].join(' ')).includes(q));
  }
  // Primero los que tienen un día próximo (el más cercano arriba); luego, el último que se hizo
  return items.map(pl => ({ pl, s: planStats(pl) })).sort((a, b) =>
    (!a.s.upcoming - !b.s.upcoming)
    || (a.s.upcoming && b.s.upcoming ? entryKey(a.s.upcoming).localeCompare(entryKey(b.s.upcoming)) : 0)
    || (b.s.last ? entryKey(b.s.last) : '').localeCompare(a.s.last ? entryKey(a.s.last) : '')
    || (b.pl.createdAt || 0) - (a.pl.createdAt || 0)).map(x => x.pl);
}

function renderPlans() {
  renderCounts();
  if (document.activeElement !== $('#plan-search')) $('#plan-search').value = state.planSearch;
  const err = $('#plans-error');
  err.hidden = !state.plansError;
  err.innerHTML = state.plansError
    ? `No se pueden leer los planes (${esc(state.plansError)}). Si eres el propietario, vuelve a pegar <code>firestore.rules</code> en Firebase → Firestore Database → Reglas y pulsa <em>Publicar</em>: hay una sección nueva para los planes.`
    : '';
  const items = visiblePlans();
  $('#plan-list').innerHTML = items.map(planCardHtml).join('');
  const empty = $('#plans-empty');
  empty.hidden = items.length > 0 || !!state.plansError;
  if (!empty.hidden) {
    empty.innerHTML = state.plans.length
      ? `<div class="big">🔎</div><p>Ningún plan coincide con la búsqueda.</p>`
      : `<div class="big">📋</div><p>Cread un plan por cada cosa que os guste hacer (🥾 Senderismo, 🎬 Cine, 🍻 Ruta de tapas…)<br>y apuntad en él cada día que lo hagáis.</p><button class="btn btn-primary" type="button" data-action="plan-new">+ Nuevo plan</button>`;
  }
}

function planCardHtml(pl) {
  const s = planStats(pl);
  const meta = [
    s.done.length ? `🔁 ${timesTxt(s.done.length)}` : 'Aún sin días',
    s.last ? `Última: ${fmtDate(resvStart(s.last))}` : '',
    (n => (n ? `📷 ${n}` : ''))(pl.entries.reduce((t, e) => t + (e.photoIds?.length || 0), 0)),
  ].filter(Boolean);
  return `<li class="card no-drag plan-card" data-action="plan" data-id="${esc(pl.id)}" tabindex="0">
    ${pl.cover ? `<div class="thumb plan-thumb"><img src="${esc(pl.cover)}" alt=""><span aria-hidden="true">${esc(pl.emoji || '📋')}</span></div>` : `<div class="thumb" aria-hidden="true">${esc(pl.emoji || '📋')}</div>`}
    <div class="card-main">
      <p class="card-title">${esc(pl.title || 'Plan sin nombre')}</p>
      <div class="card-meta">${meta.map(m => `<span>${esc(m)}</span>`).join('<span aria-hidden="true">·</span>')}</div>
      ${s.upcoming ? `<span class="resv-chip">📅 Próximo: ${esc(entryWhen(s.upcoming))}</span>` : ''}
    </div>
  </li>`;
}

function entryHtml(pl, e) {
  const future = entryFuture(e);
  const places = entryPlaces(e);
  const pid = esc(pl.id);
  return `<div class="review-box plan-entry ${future ? 'future' : ''}">
    <div class="row" style="justify-content:space-between">
      <strong>${esc(entryWhen(e, true))}</strong>
      ${e.rating ? `<span class="stars" aria-label="${e.rating} de 5">${starsTxt(e.rating)}</span>` : ''}
    </div>
    ${e.place ? `<div class="card-meta" style="margin-top:2px"><span>📍 ${esc(e.place)}</span></div>` : ''}
    ${e.notes ? `<p class="review-text">${esc(e.notes)}</p>` : ''}
    ${places.length ? `<div class="tagline">${places.map(p => `<button type="button" class="chip" data-action="detail" data-id="${esc(p.id)}">${esc(KIND_EMOJI[p.kind] || '📍')} ${esc(p.name)}</button>`).join('')}</div>` : ''}
    ${e.photoIds?.length ? `<div class="gallery" data-entry-gallery="${esc(e.id)}">${e.photoIds.map(() => '<div class="ph ph-loading"></div>').join('')}</div>` : ''}
    <div class="row" style="justify-content:space-between;margin-top:6px">
      <span class="edited-by" style="margin:0">${e.by ? `Apuntado por ${esc(personName(e.by))}` : ''}${e.updatedBy && e.updatedAt !== e.at ? ` · editado por ${esc(personName(e.updatedBy))}` : ''}</span>
      <span class="row">
        ${future ? `<a class="btn btn-ghost btn-sm" href="${esc(entryGcalUrl(pl, e))}" target="_blank" rel="noopener" title="Añadir a Google Calendar">📆</a>` : ''}
        <button class="btn btn-ghost btn-sm" type="button" data-action="plan-entry-edit" data-id="${pid}" data-entry="${esc(e.id)}">✏️ Editar</button>
      </span>
    </div>
  </div>`;
}

async function showPlan(id) {
  const pl = state.plans.find(x => x.id === id);
  if (!pl) { toast('Ese plan ya no existe'); closeSheet(); return; }
  const s = planStats(pl);
  const thisYear = String(new Date().getFullYear());
  const yearCount = s.done.filter(e => e.date.startsWith(thisYear)).length;
  const sinceLast = s.last ? Math.round((resvStart({ date: localISO() }) - resvStart({ date: s.last.date })) / 864e5) : null;
  // Días hechos agrupados por año
  let doneHtml = '';
  let year = '';
  for (const e of s.done) {
    const y = e.date.slice(0, 4);
    if (y !== year) {
      year = y;
      const n = s.done.filter(x => x.date.startsWith(y)).length;
      doneHtml += `<div class="filter-label plan-year">${esc(y)} · ${timesTxt(n)}</div>`;
    }
    doneHtml += entryHtml(pl, e);
  }
  openSheet(`
    <h2>${esc(pl.emoji || '📋')} ${esc(pl.title || 'Plan sin nombre')}</h2>
    ${pl.description ? `<p class="review-text">${esc(pl.description)}</p>` : ''}
    <div class="plan-stats">
      <div><strong>${s.done.length}</strong><span>${s.done.length === 1 ? 'vez' : 'veces'}</span></div>
      <div><strong>${yearCount}</strong><span>en ${thisYear}</span></div>
      <div><strong>${sinceLast === null ? '—' : sinceLast || 'Hoy'}</strong><span>${sinceLast === null ? 'sin días aún' : sinceLast === 0 ? 'la última vez' : sinceLast === 1 ? 'día desde la última' : 'días desde la última'}</span></div>
    </div>
    <div class="sheet-actions" style="margin-top:12px">
      <button class="btn btn-primary" type="button" data-action="plan-entry-new" data-id="${esc(pl.id)}">+ Apuntar un día</button>
    </div>
    ${s.next.length ? `<div class="filter-label" style="margin-top:16px">📅 Próximos</div>${s.next.map(e => entryHtml(pl, e)).join('')}` : ''}
    ${s.done.length ? `<div class="filter-label" style="margin-top:16px">Días que lo habéis hecho</div>${doneHtml}`
      : `<p class="muted" style="margin-top:14px">Aún no habéis apuntado ningún día. Pulsad <em>+ Apuntar un día</em> cada vez que lo hagáis.</p>`}
    ${pl.links?.length ? `<div class="filter-label" style="margin-top:16px">Enlaces</div>
      <ul class="plan-links">${pl.links.map(u => `<li><a href="${esc(safeHref(u))}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\/(www\.)?/, ''))}</a></li>`).join('')}</ul>` : ''}
    ${pl.notes ? `<div class="filter-label" style="margin-top:16px">Notas</div><p class="review-text">${esc(pl.notes)}</p>` : ''}
    <p class="edited-by">Creado por ${esc(personName(pl.createdBy))}${pl.createdAt ? ' · ' + esc(fmtDate(pl.createdAt)) : ''}</p>
    <div class="sheet-actions">
      <button class="btn" type="button" data-action="plan-edit" data-id="${esc(pl.id)}">Editar plan</button>
      <span class="spacer"></span>
      <button class="btn btn-danger" type="button" data-action="plan-delete" data-id="${esc(pl.id)}">Eliminar plan</button>
    </div>`);

  if (pl.entries.some(e => e.photoIds?.length)) {
    const byId = new Map((await loadPlanPhotos(pl)).map(ph => [ph.id, ph]));
    pl.entries.forEach(e => {
      const g = $(`[data-entry-gallery="${CSS.escape(e.id)}"]`);
      if (g) g.innerHTML = (e.photoIds || []).map(x => byId.get(x)).filter(Boolean).map(ph => photoImg(ph, `Foto de ${pl.title}`)).join('');
    });
  }
}

function entryGcalUrl(pl, e) {
  const [a, b] = calRange({ date: e.date, time: e.time || '' });
  const places = entryPlaces(e);
  const details = [e.notes, places.length ? 'Sitios: ' + places.map(p => p.name).join(', ') : '', 'Plan guardado en Mis Sitios'].filter(Boolean).join('\n\n');
  const where = e.place || (places.length === 1 ? calWhere(places[0]) : '');
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE'
    + '&text=' + encodeURIComponent(`${pl.emoji || '📋'} ${pl.title || 'Plan'}${e.place ? ': ' + e.place : ''}`)
    + '&dates=' + a + '/' + b
    + '&details=' + encodeURIComponent(details)
    + (where ? '&location=' + encodeURIComponent(where) : '');
}

/** Formulario del plan (la lista): título, icono, descripción, enlaces y notas. */
function showPlanForm(pl = null, withPlace = '') {
  const v = pl || { emoji: '📋', links: [] };
  openSheet(`
    <h2>${pl ? 'Editar plan' : 'Nuevo plan'}</h2>
    ${pl ? '' : `<p class="muted small">Un plan es algo que hacéis a menudo (🥾 Senderismo, 🎬 Cine, 🍻 Ruta de tapas…). Después, dentro, apuntaréis cada día que lo hagáis.</p>`}
    <form id="plan-form" data-id="${pl ? esc(pl.id) : ''}" data-with-place="${esc(withPlace)}">
      <div class="field-row plan-title-row">
        <label class="field">Icono
          <select name="emoji">${[...new Set([v.emoji || '📋', ...PLAN_EMOJIS])].map(e => `<option ${e === v.emoji ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select>
        </label>
        <label class="field">Nombre *<input name="title" required value="${esc(v.title)}" placeholder="Senderismo, cine, ruta de tapas…" autocomplete="off"></label>
      </div>
      <label class="field">Descripción<textarea name="description" placeholder="Rutas por la sierra, con quién vamos…">${esc(v.description)}</textarea></label>
      <label class="field">Enlaces <span class="help">Uno por línea: rutas, webs, listas…</span><textarea name="links" rows="3" inputmode="url">${esc((v.links || []).join('\n'))}</textarea></label>
      <label class="field">Notas<textarea name="notes" placeholder="Qué llevar, ideas para la próxima vez…">${esc(v.notes)}</textarea></label>
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">${pl ? 'Guardar' : 'Crear plan'}</button>
        <button class="btn btn-ghost" type="button" ${pl ? `data-action="plan" data-id="${esc(pl.id)}"` : 'data-close'}>Cancelar</button>
      </div>
    </form>`);
}

function submitPlan(form) {
  const fd = new FormData(form);
  const id = form.dataset.id;
  const existing = id ? state.plans.find(x => x.id === id) : null;
  const title = fd.get('title').trim();
  if (!title) { toast('Ponle un nombre al plan'); return; }
  const pl = existing ? { ...existing } : { id: uid(), entries: [], createdAt: Date.now(), createdBy: me() };
  Object.assign(pl, {
    title,
    emoji: fd.get('emoji') || '📋',
    description: fd.get('description').trim(),
    links: fd.get('links').split(/\s*\n\s*/).map(s => s.trim()).filter(Boolean),
    notes: fd.get('notes').trim(),
  });
  savePlan(pl);
  if (existing) { showPlan(pl.id); toast('Plan guardado'); return; }
  logActivity('plan', null, { planId: pl.id, planTitle: pl.title });
  toast('Plan creado');
  // Recién creado: directamente a apuntar el primer día (con el sitio, si se creó desde su ficha)
  showEntryForm(pl.id, '', form.dataset.withPlace || '');
}

function deletePlan(id) {
  const pl = state.plans.find(x => x.id === id);
  if (!pl) return;
  const n = pl.entries.length;
  const nPhotos = pl.entries.reduce((t, e) => t + (e.photoIds?.length || 0), 0);
  if (!confirm(`¿Eliminar el plan «${pl.title}»${n ? ` y sus ${n} ${n === 1 ? 'día apuntado' : 'días apuntados'}` : ''}${nPhotos ? `, con ${nPhotos} ${nPhotos === 1 ? 'foto' : 'fotos'}` : ''}? Se borrará para todos. Los sitios de la lista no se tocan.`)) return;
  state.plans = state.plans.filter(x => x.id !== id);
  closeSheet();
  if (state.tab === 'planes') renderPlans(); else renderCounts();
  cloud.deletePlan(id).then(photos => forgetPhotos(photos.map(ph => ph.id), photos)).catch(onWriteError);
  toast('Plan eliminado');
}

// ---- Días de un plan ----
function ratingSeg(value) {
  return `<div class="seg" role="radiogroup" aria-label="Valoración">
    ${[0, 1, 2, 3, 4, 5].map(v => `<input type="radio" id="erating-${v}" name="rating" value="${v}" ${Number(value || 0) === v ? 'checked' : ''}><label for="erating-${v}">${v ? v + '★' : '—'}</label>`).join('')}
  </div>`;
}

async function showEntryForm(planId, entryId = '', withPlace = '') {
  const pl = state.plans.find(x => x.id === planId);
  if (!pl) return;
  const e = (entryId && pl.entries.find(x => x.id === entryId)) || { date: localISO(), placeIds: withPlace ? [withPlace] : [] };
  const ids = new Set(e.photoIds || []);
  const existing = ids.size ? (await loadPlanPhotos(pl)).filter(ph => ids.has(ph.id)).sort((a, b) => e.photoIds.indexOf(a.id) - e.photoIds.indexOf(b.id)) : [];
  reviewDraft = { planId: pl.id, entryId, photos: existing, removed: [] };
  const chosen = new Set(e.placeIds || []);
  // Los elegidos primero; luego pendientes y probados por nombre
  const places = [...state.places].sort((a, b) => (chosen.has(b.id) - chosen.has(a.id))
    || (a.status === b.status ? 0 : a.status === 'pendientes' ? -1 : 1)
    || (a.name || '').localeCompare(b.name || '', 'es'));
  // Sugerencias de lugar: los que ya se han usado en este plan
  const usedPlaces = [...new Set(pl.entries.map(x => x.place).filter(Boolean))];
  openSheet(`
    <h2>${esc(pl.emoji || '📋')} ${entryId ? 'Editar día' : 'Apuntar un día'}: ${esc(pl.title)}</h2>
    <form id="entry-form" data-plan="${esc(pl.id)}" data-entry="${esc(entryId)}">
      <div class="grid-2">
        <label class="field">Día *<input type="date" name="date" required value="${esc(e.date)}"></label>
        <label class="field">Hora<input type="time" name="time" value="${esc(e.time || '')}"></label>
      </div>
      <p class="muted small" style="margin-top:-6px">Si la fecha es futura, queda como «Próximo» y podéis añadirlo al calendario.</p>
      <label class="field">Dónde / qué <input name="place" list="entry-places" value="${esc(e.place)}" placeholder="Peñalara, Cascadas del Purgatorio…" autocomplete="off">
        <datalist id="entry-places">${usedPlaces.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
      </label>
      <div class="field">Valoración ${ratingSeg(e.rating)}</div>
      <label class="field">Notas<textarea name="notes" placeholder="Cómo fue, distancia, con quién…">${esc(e.notes)}</textarea></label>
      <div class="field">Fotos
        <div class="row">
          <label class="btn btn-sm" for="photo-input">📷 Añadir fotos</label>
          <input id="photo-input" type="file" accept="image/*" multiple hidden>
        </div>
        <div class="gallery" id="review-gallery"></div>
        ${!amAlbumOwner() ? `<span class="help">Las fotos originales se suben al álbum compartido desde el móvil de ${esc(albumOwner().split('@')[0])}.</span>`
          : gp.enabled() ? '' : `<span class="help">Sin Google Fotos conectado solo se guarda la versión reducida de las fotos (Ajustes).</span>`}
      </div>
      ${places.length ? `<details class="plan-picker-wrap" ${chosen.size ? 'open' : ''}>
        <summary>Sitios de la lista <span class="muted small">(opcional${chosen.size ? ` · ${chosen.size} elegido${chosen.size === 1 ? '' : 's'}` : ''})</span></summary>
        <input type="search" id="plan-place-q" placeholder="Buscar sitio…" autocomplete="off">
        <div class="plan-picker" id="plan-picker">${places.map(p => `<label class="check" data-q="${esc(norm([p.name, p.cuisine, p.area, p.city].join(' ')))}">
          <input type="checkbox" name="placeIds" value="${esc(p.id)}" ${chosen.has(p.id) ? 'checked' : ''}>
          <span>${esc(KIND_EMOJI[p.kind] || '📍')} ${esc(p.name || 'Sin nombre')}<span class="muted small"> · ${p.status === 'probados' ? 'Probado' : 'Pendiente'}${p.city ? ' · ' + esc(p.city) : ''}</span></span>
        </label>`).join('')}</div>
      </details>` : ''}
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Guardar</button>
        <button class="btn btn-ghost" type="button" data-action="plan" data-id="${esc(pl.id)}">Cancelar</button>
        ${entryId ? `<span class="spacer"></span><button class="btn btn-danger" type="button" data-action="plan-entry-delete" data-id="${esc(pl.id)}" data-entry="${esc(entryId)}">Borrar día</button>` : ''}
      </div>
    </form>`);
  paintReviewGallery();
}

function filterPlanPicker(q) {
  const n = norm(q);
  $$('#plan-picker .check').forEach(el => { el.hidden = !!n && !el.dataset.q.includes(n) && !el.querySelector('input').checked; });
}

async function submitEntry(form) {
  const base = state.plans.find(x => x.id === form.dataset.plan);
  const draft = reviewDraft;
  if (!base || draft?.planId !== base.id) return;
  const fd = new FormData(form);
  const date = fd.get('date');
  if (!date) { toast('Elige el día'); return; }
  const saving = beginPhotoSave(draft, { col: 'plans', id: base.id }); // antes de cualquier await
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  await saving.store();
  const entryId = form.dataset.entry;
  const prev = entryId ? base.entries.find(x => x.id === entryId) : null;
  const now = Date.now();
  const e = {
    ...(prev || { id: uid(), by: me(), at: now }),
    date,
    time: fd.get('time') || '',
    place: fd.get('place').trim(),
    rating: Number(fd.get('rating')) || 0,
    notes: fd.get('notes').trim(),
    placeIds: fd.getAll('placeIds'),
    photoIds: draft.photos.map(x => x.id),
    updatedBy: me(), updatedAt: now, // en un día nuevo, igual que `at`: no se muestra «editado por»
  };
  const pl = { ...base, entries: [...base.entries.filter(x => x.id !== e.id), e] };
  await setPlanCover(pl, base, draft.photos);
  savePlan(pl);
  if (!prev) logActivity('plan', null, { planId: base.id, planTitle: base.title, entry: true, date: e.date, time: e.time, entryPlace: e.place, future: entryFuture(e), photos: e.photoIds.length });
  reviewDraft = null;
  const msgs = [prev ? 'Día guardado.' : entryFuture(e) ? `📅 Apuntado para ${entryWhen(e).toLowerCase()}.` : `🔁 ¡${timesTxt(planStats(pl).done.length)}!`, ...await saving.upload(btn)];
  toast(msgs.join(' '), msgs.length > 1 ? 4500 : 2600);
  showPlan(base.id);
}

async function deleteEntry(planId, entryId) {
  const base = state.plans.find(x => x.id === planId);
  const e = base?.entries.find(x => x.id === entryId);
  const ids = e?.photoIds || [];
  if (!e || !confirm(`¿Borrar el día ${entryWhen(e, true)}${e.place ? ` (${e.place})` : ''}${ids.length ? ` y sus ${ids.length} ${ids.length === 1 ? 'foto' : 'fotos'}` : ''} de «${base.title}»? Se borrará para todos.`)) return;
  if (ids.length) {
    const photos = (await loadPlanPhotos(base)).filter(ph => ids.includes(ph.id));
    for (const id of ids) cloud.deletePhoto(planId, id, 'plans').catch(onWriteError);
    forgetPhotos(ids, photos);
  }
  const pl = { ...base, entries: base.entries.filter(x => x.id !== entryId) };
  await setPlanCover(pl, base);
  savePlan(pl);
  reviewDraft = null;
  showPlan(planId);
  toast('Día borrado');
}

/** Desde la ficha de un sitio: apuntar un día de un plan con ese sitio. */
function showAddToPlan(placeId) {
  const p = state.places.find(x => x.id === placeId);
  if (!p) return;
  const plans = visiblePlansAll();
  openSheet(`
    <h2>📋 ${esc(p.name)}: apuntar en un plan</h2>
    ${state.plansError ? `<p class="note small">No se pueden leer los planes (${esc(state.plansError)}).</p>` : ''}
    ${plans.length ? `<p class="muted small">Elige el plan: se apuntará un día con este sitio.</p>
      <ul class="activity">${plans.map(pl => `<li><button type="button" class="act" data-action="plan-entry-new" data-id="${esc(pl.id)}" data-place="${esc(p.id)}">
        <span class="act-ico">${esc(pl.emoji || '📋')}</span>
        <span class="act-body"><span>${esc(pl.title)}</span><span class="muted small">${pl.entries.length ? timesTxt(planStats(pl).done.length) : 'Aún sin días'}</span></span>
      </button></li>`).join('')}</ul>` : '<p class="muted">Aún no tenéis planes.</p>'}
    <div class="sheet-actions">
      <button class="btn btn-primary" type="button" data-action="plan-new-with" data-id="${esc(p.id)}">+ Nuevo plan</button>
      <button class="btn btn-ghost" type="button" data-action="detail" data-id="${esc(p.id)}">Volver</button>
    </div>`);
}
const visiblePlansAll = () => { const q = state.planSearch; state.planSearch = ''; const r = visiblePlans(); state.planSearch = q; return r; };

// ---------- Hoja modal ----------
const sheet = () => $('#sheet');
function openSheet(html) {
  sheet()._activity = false;
  $('#sheet-body').innerHTML = html;
  if (!sheet().open) sheet().showModal();
  $('#sheet .sheet-inner').scrollTop = 0;
}
function closeSheet() { if (sheet().open) sheet().close(); }

// ---------- Añadir ----------
let lastResults = [];

function showAdd(mode = 'video', prefillUrl = '', prefillText = '') {
  const tabs = `<div class="mode-tabs" role="tablist">
    <button type="button" class="${mode === 'video' ? 'on' : ''}" data-mode="video">🎬 Vídeo</button>
    <button type="button" class="${mode === 'name' ? 'on' : ''}" data-mode="name">🔎 Por nombre</button>
    <button type="button" class="${mode === 'gmaps' ? 'on' : ''}" data-mode="gmaps">📋 Lista de Google Maps</button>
  </div>`;
  gImport = null; // al cambiar de pestaña o volver a empezar se detiene una importación en curso

  if (mode === 'gmaps') { showGmapsImport(tabs); return; }

  if (mode === 'name') {
    openSheet(`
      <h2>Añadir sitio</h2>${tabs}
      <form id="name-form">
        <label class="field">Nombre del sitio y ciudad
          <div class="search-row">
            <input name="q" required placeholder="Casa Lucio" autocomplete="off" value="${esc(prefillText)}">
            <button class="btn btn-primary" type="submit">Buscar</button>
          </div>
        </label>
      </form>
      <div id="name-status" class="status-line" hidden><span class="spinner"></span><span>Buscando…</span></div>
      <ul id="results" class="results"></ul>
      <div id="name-foot" class="sheet-actions" hidden></div>
      <p class="attrib">${ATTRIBUTION_HTML}</p>`);
    setTimeout(() => $('#name-form [name=q]')?.focus(), 50);
    return;
  }

  openSheet(`
    <h2>Añadir sitio</h2>${tabs}
    <form id="add-form">
      <label class="field">Enlace del vídeo (Reel, TikTok, Short…)
        <input type="url" name="url" required placeholder="https://www.instagram.com/reel/…" value="${esc(prefillUrl)}" inputmode="url" autocomplete="off">
      </label>
      <label class="field">Descripción del vídeo <span class="help">Opcional. Útil en Instagram, que no deja leerla: cópiala y pégala aquí.</span>
        <textarea name="caption" placeholder="📍 Nombre del sitio, Ciudad…">${esc(prefillText)}</textarea>
      </label>
      <div id="add-status" class="status-line" hidden><span class="spinner"></span><span></span></div>
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Analizar vídeo</button>
        <button class="btn btn-ghost" type="button" data-action="manual">Rellenar a mano</button>
      </div>
    </form>`);
  setTimeout(() => $('#add-form [name=url]')?.focus(), 50);
}

async function searchByName(form) {
  const q = form.q.value.trim();
  const status = $('#name-status');
  const list = $('#results');
  const foot = $('#name-foot');
  status.hidden = false;
  list.innerHTML = '';
  try {
    lastResults = await searchPlaces(q);
    list.innerHTML = lastResults.length
      ? lastResults.map((r, i) => `<li><button type="button" class="result" data-result="${i}">
          <span class="r-name">${KIND_EMOJI[r.kind] || '📍'} ${esc(r.name)}</span>
          <span class="r-meta">${esc([r.kind, r.cuisine].filter(Boolean).join(' · '))}</span>
          <span class="r-addr">${esc(r.label)}</span>
        </button></li>`).join('')
      : `<li class="muted">No se ha encontrado nada. Prueba a añadir la ciudad o revisa el nombre.</li>`;
  } catch (e) {
    list.innerHTML = `<li class="note">${esc(e.message)}</li>`;
  } finally {
    status.hidden = true;
  }
  foot.hidden = false;
  foot.innerHTML = `
    <a class="btn btn-sm" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}" target="_blank" rel="noopener">¿No aparece? Buscar en Google Maps</a>
    <button class="btn btn-ghost btn-sm" type="button" data-action="manual-name">Rellenar a mano</button>`;
}

function setStatus(msg) {
  const s = $('#add-status');
  if (!s) return;
  s.hidden = !msg;
  s.lastElementChild.textContent = msg || '';
}

function getApiKey() { return store.get('ms.apiKey', ''); }
function getModel() { return store.get('ms.model', 'claude-opus-5-5'); }

/** Completa con OpenStreetMap los datos que falten. Devuelve true si encontró el sitio. */
async function completeWithOsm(data) {
  if (!data.name || data.address) return false;
  const o = await findPlace(data.name, data.city);
  if (!o) return false;
  for (const k of ['address', 'area', 'city', 'website', 'social', 'cuisine']) if (!data[k] && o[k]) data[k] = o[k];
  if ((!data.kind || data.kind === 'Restaurante') && o.kind) data.kind = o.kind;
  Object.assign(data, { lat: o.lat, lon: o.lon, osm: o.osm });
  return true;
}

async function analyze(form) {
  const url = form.url.value.trim();
  const pasted = form.caption.value.trim();
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;

  const dup = state.places.find(p => p.url && p.url === url);
  try {
    setStatus('Leyendo el vídeo…');
    const meta = await fetchVideoMeta(url);
    const caption = pasted || meta.caption;
    let data;
    const notes = [];

    if (getApiKey()) {
      setStatus('Buscando el sitio con IA… (puede tardar un poco)');
      try {
        data = await claudeExtract({ url, caption, author: meta.author }, { apiKey: getApiKey(), model: getModel() });
        if (data.confidence === 'baja') notes.push('La IA no está segura de estos datos: revísalos.');
      } catch (e) {
        console.error(e);
        notes.push('No se pudo usar la IA: ' + friendlyApiError(e));
        data = heuristicParse(caption, meta.author);
      }
    } else {
      data = heuristicParse(caption, meta.author);
      if (!caption) notes.push('No se pudo leer la descripción del vídeo. Pégala en el paso anterior o completa los datos a mano.');
      else notes.push('Datos sacados de la descripción del vídeo: revísalos.');
    }

    if (data.name && !data.address) {
      setStatus('Buscando la dirección en OpenStreetMap…');
      if (await completeWithOsm(data)) notes.push('Dirección encontrada en OpenStreetMap.');
    }
    if (dup) notes.unshift(`Ojo: ya tenéis guardado este vídeo como «${dup.name}».`);

    setStatus('Guardando miniatura…');
    const thumbnail = await thumbnailToDataUrl(meta.thumbnail);
    showForm(null, { ...data, url, caption, author: meta.author, thumbnail, platform: detectPlatform(url) }, notes.join(' '));
  } catch (e) {
    console.error(e);
    setStatus('');
    btn.disabled = false;
    toast('Algo ha fallado: ' + (e.message || e));
  }
}

// ---------- Importar una lista de Google Maps ----------
// Sin APIs de Google: se lee el archivo de Google Takeout / My Maps o el texto pegado (js/gmaps.js)
// y cada sitio se busca en OpenStreetMap (1 búsqueda por segundo, como pide Nominatim).
let gImport = null; // { items, running, stopped }

function showGmapsImport(tabs) {
  openSheet(`
    <h2>Añadir sitio</h2>${tabs}
    <form id="gmaps-form">
      <details class="howto">
        <summary>¿Cómo saco mi lista de Google Maps?</summary>
        <ol>
          <li><strong>Listas guardadas</strong> (Favoritos, Quiero ir, las tuyas): entra en <a href="https://takeout.google.com/" target="_blank" rel="noopener">Google Takeout</a>, pulsa «Anular selección», marca solo <em>Guardado</em> y crea la exportación. Cada lista viene como un archivo <code>.csv</code>.</li>
          <li><strong>Sitios destacados</strong> (⭐): en Takeout, marca <em>Maps (tus sitios)</em>. Sube el archivo <code>.json</code> de sitios guardados, que trae las coordenadas.</li>
          <li><strong>Mapa de My Maps</strong>: menú ⋮ → <em>Exportar a KML/KMZ</em> → marca «Exportar como KML».</li>
          <li><strong>O copia los nombres</strong>: abre la lista en Google Maps y pega aquí los sitios, uno por línea. También valen enlaces largos de Google Maps (los cortos <code>maps.app.goo.gl</code> no se pueden leer sin la API: pon el nombre delante).</li>
        </ol>
      </details>
      <label class="field">Archivo de la lista <span class="help">.csv, .json o .kml</span>
        <input type="file" name="file" accept=".csv,.json,.geojson,.kml,text/csv,application/json,application/vnd.google-earth.kml+xml">
      </label>
      <label class="field">…o pega los sitios <span class="help">Uno por línea: «Casa Lucio», «Sala de Despiece · Calle de Ponzano, 11» o un enlace de Google Maps.</span>
        <textarea name="text" rows="5" placeholder="Casa Lucio&#10;Sala de Despiece&#10;https://www.google.com/maps/place/…"></textarea>
      </label>
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Leer lista</button>
      </div>
    </form>
    <div id="gmaps-status" class="status-line" hidden><span class="spinner"></span><span></span></div>
    <ul id="gmaps-results" class="results"></ul>
    <div id="gmaps-foot" class="sheet-actions" hidden></div>
    <p class="attrib">${ATTRIBUTION_HTML}</p>`);
}

/** ¿Ya está en la lista? Mismo nombre y, si ambos tienen coordenadas, a menos de 300 m. */
function findDuplicate(it) {
  if (!it.name) return null;
  return state.places.find(p => sameName(p.name, it.name)
    && (!hasCoords(p) || it.lat == null || distanceM(p, it) < 300)) || null;
}

async function readGmapsList(form) {
  const file = form.file.files[0];
  const text = form.text.value.trim();
  if (!file && !text) { toast('Elige un archivo o pega los sitios'); return; }
  let items;
  try {
    const parts = [];
    if (file) {
      if (/\.kmz$/i.test(file.name)) throw new Error('Los .kmz van comprimidos: exporta el mapa marcando «Exportar como KML».');
      parts.push(...parseGoogleList(await file.text(), file.name));
    }
    if (text) parts.push(...parseGoogleList(text));
    items = parts;
  } catch (e) {
    console.error(e);
    toast('No se pudo leer la lista: ' + (e.message || e), 4500);
    return;
  }
  if (!items.length) { toast('No se ha encontrado ningún sitio en la lista.', 3500); return; }

  form.hidden = true;
  const run = gImport = {
    items: items.map(it => {
      const dup = findDuplicate(it);
      return { ...it, dup, checked: !dup, state: dup ? 'dup' : 'queued', match: null, how: null };
    }),
    running: true,
    stopped: false,
  };
  paintGmapsList();

  const todo = run.items.filter(it => it.state === 'queued');
  for (let i = 0; i < todo.length; i++) {
    if (gImport !== run || run.stopped) break;
    const it = todo[i];
    setGmapsStatus(`Buscando en OpenStreetMap ${i + 1} de ${todo.length}… (1 por segundo)`);
    it.state = 'searching';
    paintGmapsRow(it);
    try {
      const { place, how } = await matchPlace(it);
      Object.assign(it, { match: place, how, state: place ? 'found' : 'notfound' });
      if (!it.name && place?.name) it.name = place.name;
      if (!it.dup && it.name) { it.dup = findDuplicate({ ...it, lat: place?.lat ?? it.lat, lon: place?.lon ?? it.lon }); if (it.dup) it.checked = false; }
    } catch (e) {
      console.error(e);
      it.state = 'error';
    }
    if (gImport !== run) return; // se cerró la hoja
    paintGmapsRow(it);
  }
  if (gImport !== run) return;
  run.items.forEach(it => { if (it.state === 'queued' || it.state === 'searching') it.state = 'skipped'; });
  run.running = false;
  setGmapsStatus('');
  paintGmapsList();
}

function setGmapsStatus(msg) {
  const s = $('#gmaps-status');
  if (!s) return;
  s.hidden = !msg;
  s.lastElementChild.textContent = msg;
}

function gmapsRowHtml(it, i) {
  const o = it.match || {};
  const name = it.name || o.name || 'Sitio sin nombre';
  let st;
  switch (it.state) {
    case 'queued': st = 'En cola'; break;
    case 'searching': st = 'Buscando…'; break;
    case 'skipped': st = 'Sin buscar: se guardará con los datos de Google'; break;
    case 'error': st = '⚠️ Error al buscar: se guardará con los datos de Google'; break;
    case 'notfound': st = 'No está en OpenStreetMap: se guardará solo con el nombre'; break;
    case 'dup': st = ''; break;
    default: st = {
      nombre: '✓ Encontrado en OpenStreetMap',
      coordenadas: '✓ Encontrado en OpenStreetMap',
      zona: '📍 Ubicado con el punto de Google (dirección de la zona)',
      google: '📍 Ubicado con el punto de Google',
      direccion: '📍 Ubicado por su dirección',
    }[it.how] || '';
  }
  if (it.dup) st = `Ya lo tenéis en ${it.dup.status === 'probados' ? 'Probados' : 'Pendientes'}${st && it.state !== 'dup' ? ' · ' + st : ''}`;
  const meta = [o.kind, o.cuisine].filter(Boolean).join(' · ');
  const addr = [o.address || it.address, o.area, o.city].filter(Boolean).join(', ');
  return `<li id="gm-${i}"><label class="result gm-row${it.dup ? ' gm-dup' : ''}">
      <input type="checkbox" data-gm="${i}" ${it.checked ? 'checked' : ''}>
      <span class="gm-body">
        <span class="r-name">${KIND_EMOJI[o.kind] || '📍'} ${esc(name)}</span>
        <span class="r-meta">${esc([st, meta].filter(Boolean).join(' — '))}</span>
        ${addr ? `<span class="r-addr">${esc(addr)}</span>` : ''}
        ${it.note ? `<span class="r-addr">📝 ${esc(it.note)}</span>` : ''}
      </span>
    </label></li>`;
}

function paintGmapsRow(it) {
  const i = gImport?.items.indexOf(it);
  const li = i >= 0 && $('#gm-' + i);
  if (li) li.outerHTML = gmapsRowHtml(it, i);
}

function paintGmapsList() {
  const list = $('#gmaps-results');
  if (!list || !gImport) return;
  list.innerHTML = gImport.items.map(gmapsRowHtml).join('');
  paintGmapsFoot();
}

function paintGmapsFoot() {
  const foot = $('#gmaps-foot');
  if (!foot || !gImport) return;
  const n = gImport.items.filter(it => it.checked).length;
  const dups = gImport.items.filter(it => it.dup).length;
  foot.hidden = false;
  foot.innerHTML = gImport.running
    ? `<button class="btn" type="button" data-action="gmaps-stop">Dejar de buscar</button>
       <span class="muted small">${gImport.items.length} sitios en la lista${dups ? `, ${dups} ya los tenéis` : ''}.</span>`
    : `<button class="btn btn-primary" type="button" data-action="gmaps-import" ${n ? '' : 'disabled'}>Añadir ${n} ${n === 1 ? 'sitio' : 'sitios'} a Pendientes</button>
       <button class="btn btn-ghost" type="button" data-action="gmaps-again">Otra lista</button>`;
}

async function importGmaps() {
  if (!gImport || gImport.running) return;
  const chosen = gImport.items.filter(it => it.checked);
  if (!chosen.length) return;
  const now = Date.now();
  const base = nextOrder('pendientes');
  const places = chosen.map((it, k) => {
    const o = it.match || {};
    const lat = o.lat ?? it.lat ?? null;
    const lon = o.lon ?? it.lon ?? null;
    return {
      id: uid(), createdAt: now, createdBy: me(), updatedAt: now, updatedBy: me(),
      status: 'pendientes', order: base + k,
      caption: '', author: '', thumbnail: '', photoIds: [], cover: '', review: null,
      name: it.name || o.name || 'Sitio sin nombre',
      kind: o.kind || 'Restaurante',
      cuisine: o.cuisine || '',
      price: null,
      address: o.address || it.address || '',
      area: o.area || '',
      city: o.city || '',
      description: '', dishes: [], eventDate: '',
      social: o.social || '',
      website: o.website || '',
      url: '', platform: '',
      notes: it.note || '',
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      osm: o.osm || '',
      gmaps: it.gurl || '',
    };
  });
  const btn = $('[data-action="gmaps-import"]');
  if (btn) btn.disabled = true;
  places.forEach(upsertLocal);
  try {
    await cloud.savePlaces(places);
  } catch (e) {
    onWriteError(e);
    return;
  }
  gImport = null;
  if (places.length === 1) logActivity('add', places[0]);
  else logActivity('import', null, { count: places.length });
  closeSheet();
  if (location.hash !== '#pendientes') location.hash = '#pendientes'; else renderList();
  const noCoords = places.filter(p => !hasCoords(p)).length;
  toast(`${places.length} ${places.length === 1 ? 'sitio añadido' : 'sitios añadidos'} a Pendientes.` + (noCoords ? ` ${noCoords} sin ubicación: complétalos con «Editar datos → 📍 Buscar».` : ''), 4500);
}

// ---------- Formulario de sitio ----------
function priceSeg(name, value) {
  return `<div class="seg" role="radiogroup" aria-label="Precio">
    ${[0, 1, 2, 3, 4].map(v => `<input type="radio" id="${name}-${v}" name="${name}" value="${v}" ${Number(value || 0) === v ? 'checked' : ''}><label for="${name}-${v}">${v ? euros(v) : '¿?'}</label>`).join('')}
  </div>`;
}

function showForm(place, prefill = {}, note = '') {
  const p = place || { ...prefill };
  const isNew = !place;
  openSheet(`
    <h2>${isNew ? 'Revisa y guarda' : 'Editar sitio'}</h2>
    ${note ? `<p class="note">${esc(note)}</p>` : ''}
    <form id="place-form" data-id="${isNew ? '' : esc(p.id)}">
      ${p.thumbnail ? `<img class="detail-hero" src="${esc(p.thumbnail)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
      <input type="hidden" name="lat" value="${esc(p.lat ?? '')}"><input type="hidden" name="lon" value="${esc(p.lon ?? '')}"><input type="hidden" name="osm" value="${esc(p.osm ?? '')}">
      <label class="field">Nombre *<input name="name" required value="${esc(p.name)}" autocomplete="off"></label>
      <div class="grid-2">
        <label class="field">Tipo de sitio
          <select name="kind">${KINDS.map(k => `<option ${k === (p.kind || 'Restaurante') ? 'selected' : ''}>${k}</option>`).join('')}</select>
        </label>
        <label class="field">Tipo de comida
          <input name="cuisine" list="cuisines" value="${esc(p.cuisine)}" placeholder="Japonesa, Brunch…" autocomplete="off">
          <datalist id="cuisines">${CUISINES.map(c => `<option value="${c}">`).join('')}</datalist>
        </label>
      </div>
      <div class="field">Precio por persona <span class="help">€ &lt;15 · €€ 15-30 · €€€ 30-60 · €€€€ &gt;60</span>${priceSeg('price', p.price)}</div>
      <div class="field-row">
        <label class="field">Dirección<input name="address" value="${esc(p.address)}" autocomplete="off"></label>
        <button class="btn btn-sm" type="button" data-action="osm-fill" style="margin-bottom:12px" title="Buscar la dirección en OpenStreetMap a partir del nombre y la ciudad">📍 Buscar</button>
      </div>
      <div class="grid-2">
        <label class="field">Barrio / zona<input name="area" value="${esc(p.area)}" autocomplete="off"></label>
        <label class="field">Ciudad<input name="city" value="${esc(p.city)}" autocomplete="off"></label>
      </div>
      <label class="field">Descripción<textarea name="description">${esc(p.description)}</textarea></label>
      <label class="field">Platos a probar <span class="help">Separados por comas</span><input name="dishes" value="${esc((p.dishes || []).join(', '))}"></label>
      <div class="grid-2">
        <label class="field">Fecha (si es un evento)<input name="eventDate" value="${esc(p.eventDate)}" placeholder="12-14 dic"></label>
        <label class="field">Instagram<input name="social" value="${esc(p.social)}" placeholder="@sitio"></label>
      </div>
      <div class="grid-2">
        <label class="field">Web<input name="website" value="${esc(p.website)}" inputmode="url"></label>
        <label class="field">Enlace del vídeo<input name="url" value="${esc(p.url)}" inputmode="url"></label>
      </div>
      <label class="field">Notas<textarea name="notes" placeholder="Reservar con antelación, ir con…">${esc(p.notes)}</textarea></label>
      ${isNew ? `<label class="row small"><input type="checkbox" name="tried" style="width:auto"> Ya lo hemos probado (escribir reseña ahora)</label>` : ''}
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Guardar</button>
        <button class="btn btn-ghost" type="button" data-close>Cancelar</button>
      </div>
      ${p.osm || p.lat ? `<p class="attrib">${ATTRIBUTION_HTML}</p>` : ''}
    </form>`);
  sheet()._prefill = isNew ? prefill : null;
}

async function osmFill(btn) {
  const form = btn.closest('form');
  const name = form.name.value.trim();
  if (!name) { toast('Escribe primero el nombre del sitio'); return; }
  btn.disabled = true;
  const o = await findPlace(name, form.city.value.trim());
  btn.disabled = false;
  if (!o) { toast('No se ha encontrado en OpenStreetMap. Prueba a escribir la ciudad.', 3500); return; }
  form.address.value = o.address || form.address.value;
  form.area.value = o.area || form.area.value;
  form.city.value = o.city || form.city.value;
  if (!form.website.value && o.website) form.website.value = o.website;
  if (!form.cuisine.value && o.cuisine) form.cuisine.value = o.cuisine;
  form.lat.value = o.lat ?? ''; form.lon.value = o.lon ?? ''; form.osm.value = o.osm || '';
  if (!form.querySelector('.attrib')) form.insertAdjacentHTML('beforeend', `<p class="attrib">${ATTRIBUTION_HTML}</p>`);
  toast('Dirección de OpenStreetMap: ' + (o.label || '').split(',').slice(0, 4).join(','), 4000);
}

function submitPlace(form) {
  const fd = new FormData(form);
  const id = form.dataset.id;
  const existing = id ? state.places.find(x => x.id === id) : null;
  const prefill = sheet()._prefill || {};
  const tried = fd.get('tried') === 'on';
  const p = existing ? { ...existing } : {
    id: uid(), createdAt: Date.now(), createdBy: me(), status: tried ? 'probados' : 'pendientes',
    caption: prefill.caption || '', author: prefill.author || '', thumbnail: prefill.thumbnail || '',
    photoIds: [], cover: '', review: null,
  };
  if (!existing) p.order = nextOrder(p.status);
  Object.assign(p, {
    name: fd.get('name').trim(),
    kind: fd.get('kind'),
    cuisine: fd.get('cuisine').trim(),
    price: Number(fd.get('price')) || null,
    address: fd.get('address').trim(),
    area: fd.get('area').trim(),
    city: fd.get('city').trim(),
    description: fd.get('description').trim(),
    dishes: fd.get('dishes').split(',').map(s => s.trim()).filter(Boolean),
    eventDate: fd.get('eventDate').trim(),
    social: fd.get('social').trim(),
    website: fd.get('website').trim(),
    url: fd.get('url').trim(),
    notes: fd.get('notes').trim(),
    lat: Number(fd.get('lat')) || null,
    lon: Number(fd.get('lon')) || null,
    osm: fd.get('osm') || '',
  });
  p.platform = p.url ? detectPlatform(p.url) : '';
  savePlace(p);
  if (!existing) logActivity('add', p);
  if (tried && !existing) {
    location.hash = '#probados';
    showReview(p.id);
  } else {
    closeSheet();
    if (!existing) {
      if (location.hash !== '#pendientes') location.hash = '#pendientes'; else renderList();
      toast('Guardado en Pendientes');
    } else {
      renderList();
      showDetail(p.id);
    }
  }
}

// ---------- Detalle ----------
function photoImg(ph, alt) {
  return `<div class="ph"><img src="${esc(ph.thumb || ph.url)}" alt="${esc(alt)}" data-zoom data-gid="${esc(ph.gid || '')}" data-owner="${esc(ph.gOwner || '')}"></div>`;
}

async function loadPhotos(place) {
  if (!place.photoIds?.length) return [];
  let list = [];
  try { list = await cloud.photos(place.id); } catch (e) { console.error(e); }
  const order = new Map(place.photoIds.map((id, i) => [id, i]));
  return list.filter(x => order.has(x.id)).sort((a, b) => order.get(a.id) - order.get(b.id));
}

async function showDetail(id) {
  const p = state.places.find(x => x.id === id);
  if (!p) return;
  const r = p.review;
  const reviews = sortReviews(p.reviews || []);
  const rows = [
    ['Tipo', [p.kind, p.cuisine].filter(Boolean).join(' · ')],
    ['Precio', euros(p.price)],
    ['Dirección', [p.address, p.area, p.city].filter(Boolean).join(', ')],
    ['Fecha', p.eventDate],
    ['Instagram', p.social ? `<a href="${esc(safeHref(p.social))}" target="_blank" rel="noopener">${esc(p.social)}</a>` : '', true],
    ['Web', p.website ? `<a href="${esc(safeHref(p.website))}" target="_blank" rel="noopener">${esc(p.website.replace(/^https?:\/\//, ''))}</a>` : '', true],
  ].filter(([, v]) => v);
  const albumUrl = state.members?.albumUrl;

  openSheet(`
    ${p.thumbnail ? `<img class="detail-hero" src="${esc(p.thumbnail)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    <h2>${esc(p.name || 'Sin nombre')}</h2>
    ${hasResv(p) ? resvBoxHtml(p) : ''}
    ${p.description ? `<p>${esc(p.description)}</p>` : ''}
    <dl class="kv">${rows.map(([k, v, html]) => `<dt>${k}</dt><dd>${html ? v : esc(v)}</dd>`).join('')}</dl>
    ${p.dishes?.length ? `<div class="filter-label">Platos a probar</div><div class="tagline">${p.dishes.map(d => `<span class="tag">${esc(d)}</span>`).join('')}</div>` : ''}
    ${p.notes ? `<div class="filter-label" style="margin-top:10px">Notas</div><p class="review-text">${esc(p.notes)}</p>` : ''}
    ${plansWith(p.id).length ? `<div class="filter-label" style="margin-top:10px">En planes</div><div class="tagline">${plansWith(p.id).map(pl => `<button type="button" class="chip" data-action="plan" data-id="${esc(pl.id)}">${esc(pl.emoji || '📋')} ${esc(pl.title)}</button>`).join('')}</div>` : ''}
    <div class="row" style="margin-top:12px">
      <a class="btn btn-sm" href="${esc(mapsUrl(p))}" target="_blank" rel="noopener">🗺️ Google Maps</a>
      ${p.url ? `<a class="btn btn-sm" href="${esc(safeHref(p.url))}" target="_blank" rel="noopener">▶️ Ver vídeo (${esc(p.platform || 'enlace')})</a>` : ''}
    </div>
    ${reviews.length ? `<div class="reviews-head">
        <strong>${reviews.length === 1 ? 'Nuestra reseña' : `Nuestras reseñas (${reviews.length})`}</strong>
        ${r && reviews.length > 1 ? `<span class="muted small">Media <span class="stars">${starsTxt(r.rating)}</span> ${esc(avgTxt(r.avg))}</span>` : ''}
      </div>` : ''}
    ${reviews.map(rv => `<div class="review-box">
      <div class="row" style="justify-content:space-between">
        <span class="cat-tag">${esc(catLabel(rv.category))}</span>
        <span class="stars" aria-label="${rv.rating} de 5">${starsTxt(rv.rating)}</span>
      </div>
      <div class="card-meta" style="margin-top:4px">
        ${rv.visitDate ? `<span>Visitado el ${esc(new Date(rv.visitDate).toLocaleDateString('es-ES'))}</span>` : ''}
        ${rv.spent ? `<span>${esc(rv.spent)} € por persona</span>` : ''}
        ${rv.again ? `<span>${AGAIN[rv.again]}</span>` : ''}
      </div>
      ${rv.highlights ? `<div class="tagline">${rv.highlights.split(',').map(s => s.trim()).filter(Boolean).map(d => `<span class="tag">👍 ${esc(d)}</span>`).join('')}</div>` : ''}
      ${rv.text ? `<p class="review-text">${esc(rv.text)}</p>` : ''}
      <div class="gallery" data-review-gallery="${esc(rv.id)}"></div>
      <div class="row" style="justify-content:space-between;margin-top:6px">
        <span class="edited-by" style="margin:0">${rv.updatedBy ? `Última edición: ${esc(personName(rv.updatedBy))} · ${esc(fmtDate(rv.updatedAt))}` : ''}</span>
        <button class="btn btn-ghost btn-sm" type="button" data-action="review" data-id="${esc(p.id)}" data-rid="${esc(rv.id)}">✏️ Editar</button>
      </div>
    </div>`).join('')}
    ${albumUrl && p.photoIds?.length ? `<p class="small"><a href="${esc(safeHref(albumUrl))}" target="_blank" rel="noopener">Ver fotos originales en el álbum compartido</a></p>` : ''}
    <p class="edited-by">Añadido por ${esc(personName(p.createdBy))}${p.createdAt ? ' · ' + esc(fmtDate(p.createdAt)) : ''}</p>
    <div class="sheet-actions">
      <button class="btn btn-primary" type="button" data-action="review" data-id="${esc(p.id)}">${reviews.length ? '➕ Nueva reseña' : '⭐ Ya lo hemos probado'}</button>
      ${hasResv(p) ? '' : `<button class="btn" type="button" data-action="reserve" data-id="${esc(p.id)}">📅 Reservado</button>`}
      <button class="btn" type="button" data-action="edit" data-id="${esc(p.id)}">Editar datos</button>
      <button class="btn" type="button" data-action="plan-add" data-id="${esc(p.id)}">📋 A un plan</button>
      ${p.status === 'probados' ? `<button class="btn btn-ghost" type="button" data-action="to-pending" data-id="${esc(p.id)}">Mover a pendientes</button>` : ''}
      <span class="spacer"></span>
      <button class="btn btn-danger" type="button" data-action="delete" data-id="${esc(p.id)}">Eliminar</button>
    </div>`);

  if (reviews.length && p.photoIds?.length) {
    const photos = await loadPhotos(p);
    const byId = new Map(photos.map(ph => [ph.id, ph]));
    reviews.forEach(rv => {
      const g = $(`[data-review-gallery="${CSS.escape(rv.id)}"]`);
      if (g) g.innerHTML = (rv.photoIds || []).map(id => byId.get(id)).filter(Boolean).map(ph => photoImg(ph, 'Foto de la reseña')).join('');
    });
  }
}

// ---------- Reservas ----------
function resvBoxHtml(p) {
  const rv = p.reservation;
  const done = resvDone(rv);
  const id = esc(p.id);
  return `<div class="resv-box ${done ? 'due' : ''}">
    <div class="resv-title">📅 Reservado · ${esc(resvWhen(rv, true))}</div>
    <div class="card-meta">
      ${rv.people ? `<span>${rv.people} ${rv.people === 1 ? 'persona' : 'personas'}</span>` : ''}
      ${rv.by ? `<span>Reservó ${esc(personName(rv.by))}</span>` : ''}
    </div>
    ${rv.note ? `<p class="review-text">${esc(rv.note)}</p>` : ''}
    ${done ? `<p class="small" style="margin:6px 0 0">¿Qué tal fue? Al escribir la reseña, la fecha de la visita ya estará puesta.</p>` : ''}
    <div class="row" style="margin-top:8px">
      ${done ? `<button class="btn btn-sm btn-primary" type="button" data-action="review" data-id="${id}">⭐ Escribir reseña</button>` : ''}
      <a class="btn btn-sm" href="${esc(gcalUrl(p))}" target="_blank" rel="noopener">📆 Google Calendar</a>
      <button class="btn btn-sm" type="button" data-action="ics" data-id="${id}" title="Para el calendario del iPhone u Outlook">📥 Calendario (.ics)</button>
      <button class="btn btn-sm btn-ghost" type="button" data-action="reserve" data-id="${id}">✏️ Cambiar</button>
      <button class="btn btn-sm btn-ghost" type="button" data-action="unreserve" data-id="${id}">Anular</button>
    </div>
  </div>`;
}

function showReserve(id) {
  const p = state.places.find(x => x.id === id);
  if (!p) return;
  const rv = p.reservation || {};
  openSheet(`
    <h2>📅 ${hasResv(p) ? 'Cambiar la reserva' : 'Hemos reservado'}: ${esc(p.name)}</h2>
    <p class="muted small">El sitio queda arriba de Pendientes, en «Reservados», hasta que escribáis la reseña. Si tenéis las notificaciones activadas, os avisa ese día, un rato antes y después para la reseña.</p>
    <form id="resv-form" data-id="${esc(p.id)}">
      <div class="grid-2">
        <label class="field">Día *<input type="date" name="date" required value="${esc(rv.date || localISO())}"></label>
        <label class="field">Hora<input type="time" name="time" value="${esc(rv.time || '')}"></label>
      </div>
      <div class="grid-2">
        <label class="field">Personas<input type="number" name="people" min="1" max="99" step="1" inputmode="numeric" value="${esc(rv.people ?? '')}"></label>
        <label class="field">Notas<input name="note" value="${esc(rv.note || '')}" placeholder="A nombre de…, terraza…" autocomplete="off"></label>
      </div>
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Guardar reserva</button>
        <button class="btn btn-ghost" type="button" data-action="detail" data-id="${esc(p.id)}">Cancelar</button>
      </div>
    </form>`);
}

function submitReserve(form) {
  const base = state.places.find(x => x.id === form.dataset.id);
  if (!base) return;
  const fd = new FormData(form);
  const date = fd.get('date');
  if (!date) { toast('Elige el día de la reserva'); return; }
  const prev = base.reservation;
  const reservation = {
    date, time: fd.get('time') || '',
    people: Number(fd.get('people')) || null,
    note: fd.get('note').trim(),
    by: prev?.by || me(), at: prev?.at || Date.now(),
  };
  savePlace({ ...base, reservation });
  logActivity('reserve', base, { date, time: reservation.time, changed: !!prev });
  refreshView();
  showDetail(base.id);
  toast(`Reserva guardada: ${resvWhen(reservation)}` + (notifOn() ? '' : '. Activa las notificaciones en Ajustes para que te la recuerde.'), 4000);
}

function cancelReserve(id) {
  const base = state.places.find(x => x.id === id);
  if (!base || !confirm(`¿Anular la reserva en «${base.name}»?`)) return;
  const p = { ...base };
  delete p.reservation;
  savePlace(p);
  refreshView();
  showDetail(id);
  toast('Reserva anulada');
}

const calStamp = (d, withTime) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` + (withTime ? `T${pad(d.getHours())}${pad(d.getMinutes())}00` : '');
/** Inicio y fin del evento de calendario: 2 horas, o el día entero si no hay hora. */
function calRange(rv) {
  const s = resvStart(rv);
  const e = rv.time ? new Date(s.getTime() + 2 * 3600e3) : new Date(s.getFullYear(), s.getMonth(), s.getDate() + 1);
  return [calStamp(s, !!rv.time), calStamp(e, !!rv.time)];
}
const calWhere = (p) => [p.name, p.address, p.area, p.city].filter(Boolean).join(', ');
const calDetails = (p) => [p.reservation.people ? `${p.reservation.people} personas` : '', p.reservation.note, 'Reserva guardada en Mis Sitios'].filter(Boolean).join('\n');

function gcalUrl(p) {
  const [a, b] = calRange(p.reservation);
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE'
    + '&text=' + encodeURIComponent('Reserva: ' + (p.name || ''))
    + '&dates=' + a + '/' + b
    + '&details=' + encodeURIComponent(calDetails(p))
    + '&location=' + encodeURIComponent(calWhere(p));
}

/** Descarga la reserva como .ics, con un aviso 1 hora antes (o a las 10:00 si no hay hora). */
function downloadIcs(id) {
  const p = state.places.find(x => x.id === id);
  if (!hasResv(p)) return;
  const icsEsc = (t) => String(t).replace(/[\\;,]/g, c => '\\' + c).replace(/\n/g, '\\n');
  const [a, b] = calRange(p.reservation);
  const timed = !!p.reservation.time;
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mis Sitios//ES', 'BEGIN:VEVENT',
    `UID:resv-${p.id}-${a}@mis-sitios`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')}`,
    timed ? `DTSTART:${a}` : `DTSTART;VALUE=DATE:${a}`,
    timed ? `DTEND:${b}` : `DTEND;VALUE=DATE:${b}`,
    `SUMMARY:${icsEsc('Reserva: ' + p.name)}`,
    `LOCATION:${icsEsc(calWhere(p))}`,
    `DESCRIPTION:${icsEsc(calDetails(p))}`,
    'BEGIN:VALARM', `TRIGGER:${timed ? '-PT1H' : 'PT10H'}`, 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc('Reserva en ' + p.name)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ];
  const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar' });
  const el = document.createElement('a');
  el.href = URL.createObjectURL(blob);
  el.download = `reserva-${(p.name || 'sitio').replace(/[^\p{L}\d]+/gu, '-')}.ics`;
  el.click();
  setTimeout(() => URL.revokeObjectURL(el.href), 5000);
}

// ---------- Visor ----------
// Muestra la miniatura y, si la foto la subiste tú a Google Fotos y hay sesión, la cambia por la original.
async function openLightbox(img) {
  const box = $('#lightbox-img');
  const thumb = img.src;
  box.src = thumb;
  $('#lightbox').showModal();
  const gid = img.dataset.gid;
  if (!gid || img.dataset.owner !== myEmail() || !gp.enabled() || !gp.hasToken()) return;
  try {
    const urls = await gp.baseUrls([gid]);
    if (!urls[gid] || !$('#lightbox').open) return;
    const hi = new Image();
    hi.onload = () => { if (box.src === thumb) box.src = hi.src; };
    hi.src = urls[gid] + '=w2048-h2048';
  } catch { /* se queda la miniatura */ }
}

// ---------- Reseña conjunta ----------
// Borrador de fotos del formulario abierto: una reseña { placeId, reviewId, rating, photos, removed }
// o un día de un plan { planId, entryId, photos, removed }. Lo usan la galería y «📷 Añadir fotos».
let reviewDraft = null;

/** Abre el formulario de una reseña: la indicada por `rid` (editar) o una nueva. */
async function showReview(id, rid = '') {
  const p = state.places.find(x => x.id === id);
  if (!p) return;
  const r = (rid && p.reviews.find(x => x.id === rid)) || {};
  const editing = !!r.id;
  const ids = new Set(r.photoIds || []);
  const existing = editing && ids.size ? (await loadPhotos(p)).filter(ph => ids.has(ph.id)) : [];
  reviewDraft = { placeId: id, reviewId: r.id || '', rating: r.rating || 0, photos: existing, removed: [] };
  const today = localISO();
  const used = new Set(p.reviews.map(x => x.category));
  // Reseña nueva de un sitio reservado: la fecha (y la categoría probable) salen de la reserva
  const resv = !editing && hasResv(p) ? p.reservation : null;
  const cat = r.category || (resv ? guessCategory(resv.time) : '');

  openSheet(`
    <h2>${editing ? 'Reseña' : 'Nueva reseña'}: ${esc(p.name)}</h2>
    ${r.updatedBy ? `<p class="edited-by">Última edición: ${esc(personName(r.updatedBy))} · ${esc(fmtDate(r.updatedAt))}</p>` : ''}
    ${resv ? `<p class="note">📅 Reserva de ${esc(resvWhen(resv, true).toLowerCase())}: la fecha ya está puesta. Al guardar, la reserva se da por hecha.</p>` : ''}
    <form id="review-form">
      <div class="field">Categoría *
        <div class="seg">
          ${Object.entries(CATEGORIES).map(([k, [l, e]]) => `<input type="radio" id="cat-${k}" name="category" value="${k}" ${cat === k ? 'checked' : ''}><label for="cat-${k}">${e} ${l}${!editing && used.has(k) ? ' ✓' : ''}</label>`).join('')}
        </div>
        ${!editing && used.size ? `<span class="help">✓ = ya tiene reseña de esa categoría (podéis añadir otra, p. ej. de otra visita).</span>` : ''}
      </div>
      <div class="field">Valoración *
        <div class="star-input" id="star-input" role="radiogroup" aria-label="Valoración">
          ${[1, 2, 3, 4, 5].map(v => `<button type="button" data-star="${v}" aria-label="${v} estrellas">★</button>`).join('')}
        </div>
      </div>
      <div class="grid-2">
        <label class="field">Fecha de la visita<input type="date" name="visitDate" value="${esc(r.visitDate || resv?.date || today)}"></label>
        <label class="field">Gasto por persona (€)<input type="number" name="spent" min="0" step="1" inputmode="numeric" value="${esc(r.spent ?? '')}"></label>
      </div>
      <div class="field">¿Volveríais?
        <div class="seg">
          ${Object.entries(AGAIN).map(([k, l]) => `<input type="radio" id="again-${k}" name="again" value="${k}" ${r.again === k ? 'checked' : ''}><label for="again-${k}">${{ si: 'Sí', quiza: 'Quizá', no: 'No' }[k]}</label>`).join('')}
        </div>
      </div>
      <label class="field">Lo mejor <span class="help">Platos o cosas destacadas, separadas por comas</span>
        <input name="highlights" value="${esc(r.highlights || '')}" placeholder="Croquetas, el servicio…">
      </label>
      <label class="field">Reseña<textarea name="text" rows="5" placeholder="¿Qué tal fue?">${esc(r.text || '')}</textarea></label>
      <div class="field">Fotos
        <div class="row">
          <label class="btn btn-sm" for="photo-input">📷 Añadir fotos</label>
          <input id="photo-input" type="file" accept="image/*" multiple hidden>
        </div>
        <div class="gallery" id="review-gallery"></div>
        ${!amAlbumOwner() ? `<span class="help">Las fotos originales se suben al álbum compartido desde el móvil de ${esc(albumOwner().split('@')[0])}.</span>`
          : gp.enabled() ? '' : `<span class="help">Sin Google Fotos conectado solo se guarda la versión reducida de las fotos (Ajustes).</span>`}
      </div>
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Guardar reseña</button>
        <button class="btn btn-ghost" type="button" data-action="detail" data-id="${esc(p.id)}">Cancelar</button>
        ${editing ? `<span class="spacer"></span><button class="btn btn-danger" type="button" data-action="delete-review" data-id="${esc(p.id)}" data-rid="${esc(r.id)}">Borrar reseña</button>` : ''}
      </div>
    </form>`);
  paintStars();
  paintReviewGallery();
}

function paintStars() {
  $$('#star-input [data-star]').forEach(b => {
    b.classList.toggle('on', Number(b.dataset.star) <= reviewDraft.rating);
    b.setAttribute('aria-checked', Number(b.dataset.star) === reviewDraft.rating);
  });
}

function paintReviewGallery() {
  const g = $('#review-gallery');
  if (!g) return;
  g.innerHTML = reviewDraft.photos.map((ph, i) => `
    <div class="ph"><img src="${esc(ph.url || ph.thumb)}" alt="Foto ${i + 1}" data-zoom data-gid="${esc(ph.gid || '')}" data-owner="${esc(ph.gOwner || '')}">
    <button type="button" class="rm" data-rm-photo="${i}" aria-label="Quitar foto">×</button></div>`).join('');
}

async function addReviewPhotos(files) {
  for (const f of files) {
    const full = await compressImage(f, 1600, 0.85);
    reviewDraft.photos.push({ id: uid(), url: URL.createObjectURL(full), blob: full, thumb: await makeThumb(full), isNew: true });
  }
  paintReviewGallery();
}

/**
 * Empieza a guardar las fotos de un borrador (reseña o día de un plan). Hay que llamarla al principio del
 * envío, antes de cualquier await: puede pedir el token de Google, y el navegador solo abre su ventana si
 * viene directamente del clic. target = { col: 'places' | 'plans', id }.
 */
function beginPhotoSave(draft, target) {
  const newPhotos = draft.photos.filter(x => x.isNew);
  const myRemoved = draft.removed.filter(x => x.gid && x.gOwner === myEmail());
  const viaQueue = !amAlbumOwner(); // no soy el propietario: el original va a la cola para su álbum
  const useGoogle = !viaQueue && gp.enabled() && (newPhotos.length || myRemoved.length);
  const tokenReady = useGoogle && !gp.hasToken() ? gp.requestToken('').catch(e => e) : Promise.resolve();
  const key = target.col === 'plans' ? 'planId' : 'placeId';
  return {
    newPhotos,
    /** Guarda las miniaturas en la lista compartida y deja los originales en la cola o pendientes de subir. */
    async store() {
      for (const ph of newPhotos) {
        cloud.savePhoto(target.id, { id: ph.id, thumb: ph.thumb, gid: '', gOwner: '', by: me(), createdAt: Date.now() }, target.col).catch(onWriteError);
        if (viaQueue) cloud.enqueueUpload({ id: ph.id, [key]: target.id, by: me(), createdAt: Date.now() }, ph.blob).catch(onWriteError);
        else if (gp.enabled()) await db.put('uploads', { id: ph.id, [key]: target.id, blob: ph.blob });
      }
      for (const ph of draft.removed) {
        cloud.deletePhoto(target.id, ph.id, target.col).catch(onWriteError);
        db.del('uploads', ph.id).catch(() => {});
        if (!ph.gid && !ph.isNew) cloud.dequeue(ph.id).catch(() => {});
      }
    },
    /** Después de guardar los datos: sube los originales a Google Fotos. Devuelve los mensajes del aviso. */
    async upload(btn) {
      newPhotos.forEach(ph => URL.revokeObjectURL(ph.url));
      const msgs = [];
      if (viaQueue && newPhotos.length) msgs.push(`Los originales se subirán al álbum compartido cuando ${albumOwner().split('@')[0]} abra la app.`);
      if (!useGoogle) return msgs;
      btn.textContent = 'Subiendo fotos…';
      const tokErr = await tokenReady;
      if (tokErr instanceof Error) {
        if (newPhotos.length) msgs.push('Las fotos originales se subirán a Google Fotos al sincronizar (Ajustes).');
        return msgs;
      }
      try {
        if (myRemoved.length) await gp.removeFromAlbum(myRemoved.map(x => x.gid)).catch(() => {});
        const n = await uploadPending(newPhotos.map(x => x.id));
        processQueue().catch(console.error); // de paso, las fotos que hayan dejado los demás
        if (n < newPhotos.length) msgs.push(`Subidas ${n} de ${newPhotos.length} fotos a Google Fotos; el resto queda pendiente (Ajustes).`);
        else if (n) msgs.push(`${n} ${n === 1 ? 'foto subida' : 'fotos subidas'} a Google Fotos.`);
      } catch (e) {
        msgs.push(`No se pudieron subir las fotos (${e.message}). Quedan pendientes en Ajustes.`);
      }
      return msgs;
    },
  };
}

/** Tras borrar fotos de la lista: quita sus originales pendientes, de la cola y (las mías) del álbum. */
function forgetPhotos(ids, photos) {
  for (const id of ids) {
    db.del('uploads', id).catch(() => {});
    if (!photos.find(ph => ph.id === id)?.gid) cloud.dequeue(id).catch(() => {});
  }
  const mine = photos.filter(ph => ph.gid && ph.gOwner === myEmail()).map(ph => ph.gid);
  if (mine.length && gp.enabled() && gp.hasToken()) gp.removeFromAlbum(mine).catch(() => {});
}

async function submitReview(form) {
  if (!new FormData(form).get('category')) { toast('Elige la categoría (aperitivo, comida, cóctel…)'); return; }
  if (!reviewDraft.rating) { toast('Elige una valoración de 1 a 5 estrellas'); return; }
  const draft = reviewDraft;
  const base = state.places.find(x => x.id === draft.placeId);
  if (!base) return;
  const saving = beginPhotoSave(draft, { col: 'places', id: base.id }); // antes de cualquier await
  const p = { ...base };
  const fd = new FormData(form);
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  await saving.store();
  const prev = base.reviews.find(x => x.id === draft.reviewId);
  const review = {
    id: prev?.id || uid(),
    category: fd.get('category'),
    rating: draft.rating,
    visitDate: fd.get('visitDate') || '',
    spent: fd.get('spent') ? Number(fd.get('spent')) : null,
    again: fd.get('again') || '',
    highlights: fd.get('highlights').trim(),
    text: fd.get('text').trim(),
    photoIds: draft.photos.map(x => x.id),
    ...(prev?.reserved ? { reserved: prev.reserved } : {}),
    createdBy: prev?.createdBy || me(),
    createdAt: prev?.createdAt || Date.now(),
    updatedBy: me(),
    updatedAt: Date.now(),
  };
  p.reviews = prev ? base.reviews.map(x => (x.id === prev.id ? review : x)) : [...base.reviews, review];
  // La reseña de la visita reservada cierra la reserva (una reseña de una visita anterior no)
  if (!prev && hasResv(p) && review.visitDate >= p.reservation.date) {
    // Se guarda en la reseña que la visita fue con reserva (lo usa el Wrapped)
    const rv = p.reservation;
    review.reserved = { date: rv.date, time: rv.time || '', people: rv.people || null, at: rv.at || null };
    delete p.reservation;
  }
  await setPhotosAndCover(p, base, draft.photos);
  const wasPending = p.status !== 'probados';
  if (wasPending) { p.status = 'probados'; p.order = nextOrder('probados'); }
  savePlace(p);
  if (!prev) logActivity('review', p, { rating: review.rating, category: review.category });
  reviewDraft = null;

  const msgs = [...(wasPending ? ['¡Movido a Probados!'] : []), ...await saving.upload(btn)];
  if (msgs.length) toast(msgs.join(' '), msgs.length > 1 ? 4500 : 2600);
  if (location.hash !== '#probados') location.hash = '#probados'; else renderList();
  showDetail(p.id);
}

/**
 * Recalcula las fotos del sitio (todas las de sus reseñas, de la más reciente a la más antigua)
 * y la portada (primera foto). `known` son fotos con miniatura ya en memoria.
 */
async function setPhotosAndCover(p, base, known = []) {
  p.photoIds = sortReviews(p.reviews).flatMap(r => r.photoIds || []);
  const first = p.photoIds[0];
  if (!first) { p.cover = ''; return; }
  if (first === base.photoIds?.[0] && base.cover) { p.cover = base.cover; return; }
  let thumb = known.find(x => x.id === first)?.thumb;
  if (!thumb) { try { thumb = (await cloud.photos(p.id)).find(x => x.id === first)?.thumb; } catch { /* sin portada */ } }
  p.cover = thumb ? await makeCover(thumb) : '';
}

async function deleteReview(id, rid) {
  const base = state.places.find(x => x.id === id);
  const rv = base?.reviews.find(x => x.id === rid);
  if (!rv) return;
  if (!confirm(`¿Borrar la reseña de ${catLabel(rv.category).toLowerCase()}${rv.photoIds?.length ? ' y sus fotos' : ''}? Se borrará para todos.`)) return;
  const p = { ...base, reviews: base.reviews.filter(x => x.id !== rid) };
  const ids = new Set(rv.photoIds || []);
  let photos = [];
  if (ids.size) { try { photos = (await cloud.photos(id)).filter(ph => ids.has(ph.id)); } catch { /* nada */ } }
  for (const phId of ids) cloud.deletePhoto(id, phId).catch(onWriteError);
  forgetPhotos(ids, photos);
  await setPhotosAndCover(p, base);
  savePlace(p);
  reviewDraft = null;
  toast('Reseña borrada');
  renderList();
  showDetail(id);
}

// ---------- Google Fotos ----------
function photoDescription(place) {
  const r = place.review;
  return [place.name, [place.area, place.city].filter(Boolean).join(', '), r?.rating ? starsTxt(r.rating) : '', 'Mis Sitios']
    .filter(Boolean).join(' · ');
}

function photoFileName(name, id, blob) {
  const ext = ((blob.type || 'image/jpeg').split('/')[1] || 'jpg').replace('jpeg', 'jpg');
  return `${(name || 'foto').replace(/[^\p{L}\d]+/gu, '-')}-${id.slice(0, 6)}.${ext}`;
}

/**
 * A quién pertenece una foto pendiente de subir o de la cola: a un sitio (placeId) o a un plan (planId).
 * Devuelve null si ya no existe, y undefined si aún no se sabe (los planes no han llegado): no hay que tocarla.
 */
function photoOwner(rec) {
  if (rec.planId) {
    if (!state.plansLoaded) return undefined;
    const pl = state.plans.find(x => x.id === rec.planId);
    if (!pl) return null;
    const e = pl.entries.find(x => (x.photoIds || []).includes(rec.id));
    return {
      col: 'plans', id: pl.id, has: !!e, name: pl.title,
      description: [`${pl.emoji || ''} ${pl.title}`.trim(), e?.place, e ? fmtDate(resvStart(e)) : '', 'Mis Sitios'].filter(Boolean).join(' · '),
    };
  }
  const place = state.places.find(p => p.id === rec.placeId);
  if (!place) return null;
  return { col: 'places', id: place.id, has: !!place.photoIds?.includes(rec.id), name: place.name, description: photoDescription(place) };
}

// ---- Cola para el álbum compartido ----
// Google Fotos no deja que una app suba fotos al álbum de otra cuenta. Quien no es el propietario deja el
// original en Firestore (uploadQueue) y el móvil del propietario lo sube a su «Mis Sitios» (el álbum compartido)
// y lo borra de la cola. Así todas las fotos acaban en el mismo álbum.
let unwatchQueue = null;
let queueBusy = false;
let queueNoticeShown = false;

function stopQueue() {
  if (unwatchQueue) { unwatchQueue(); unwatchQueue = null; }
  state.queue = [];
}

function startQueue() {
  stopQueue();
  if (!state.user) return;
  if (!amAlbumOwner()) { localUploadsToQueue().catch(console.error); return; }
  unwatchQueue = cloud.watchQueue(list => {
    state.queue = list;
    if (state.tab === 'ajustes') renderGooglePanel();
    if (!list.length) return;
    if (gp.enabled() && gp.hasToken()) processQueue().catch(console.error);
    else if (!queueNoticeShown) {
      queueNoticeShown = true;
      toast(`Hay ${list.length} ${list.length === 1 ? 'foto' : 'fotos'} de otras personas para el álbum compartido. Súbelas en Ajustes → Fotos en Google Fotos.`, 5000);
    }
  }, err => console.warn('Cola de fotos:', err));
}

/** Quien no es el propietario: las fotos que tuviera pendientes para su propio Google Fotos pasan a la cola. */
async function localUploadsToQueue() {
  for (const rec of await db.all('uploads')) {
    const owner = photoOwner(rec);
    if (owner === undefined) continue;
    if (!owner) { await db.del('uploads', rec.id); continue; }
    await cloud.enqueueUpload({ id: rec.id, [owner.col === 'plans' ? 'planId' : 'placeId']: owner.id, by: me(), createdAt: Date.now() }, rec.blob);
    await db.del('uploads', rec.id);
  }
}

/** Propietario con sesión en Google Fotos: sube a su álbum las fotos de la cola. Devuelve cuántas subió. */
async function processQueue() {
  if (queueBusy || !amAlbumOwner() || !gp.enabled() || !gp.hasToken()) return 0;
  queueBusy = true;
  let n = 0;
  try {
    for (const e of [...state.queue]) {
      const owner = photoOwner(e);
      if (owner === undefined) continue; // los planes aún no han llegado
      if (!owner) { await cloud.dequeue(e.id); continue; } // el sitio o el plan ya no existe
      if (!owner.has) {
        // La reseña (o el día del plan) puede no haber llegado aún; si pasa un día, la foto se quitó y se descarta
        if (Date.now() - (e.createdAt || 0) > 86_400_000) await cloud.dequeue(e.id);
        continue;
      }
      try {
        const blob = await cloud.queuedBlob(e);
        const [gid] = await gp.upload([{ blob, fileName: photoFileName(owner.name, e.id, blob), description: owner.description }]);
        if (!gid) continue;
        await cloud.updatePhoto(owner.id, e.id, { gid, gOwner: myEmail() }, owner.col);
        await cloud.dequeue(e.id);
        n++;
      } catch (err) {
        if (err?.name === 'NeedsAuthError') throw err;
        console.error('No se pudo subir la foto de la cola', e.id, err);
      }
    }
  } finally {
    queueBusy = false;
  }
  return n;
}

/** Sube a Google Fotos las fotos pendientes de este dispositivo (todas o las indicadas). Devuelve cuántas subió. */
async function uploadPending(onlyIds = null) {
  let recs = await db.all('uploads');
  if (onlyIds) recs = recs.filter(r => onlyIds.includes(r.id));
  // Fotos de sitios o planes que ya no existen: se descartan
  for (const r of recs.filter(r => photoOwner(r) === null)) await db.del('uploads', r.id);
  recs = recs.filter(r => photoOwner(r));
  if (!recs.length) return 0;
  const owners = recs.map(photoOwner);
  const items = recs.map((rec, i) => ({ blob: rec.blob, fileName: photoFileName(owners[i].name, rec.id, rec.blob), description: owners[i].description }));
  const ids = await gp.upload(items);
  let n = 0;
  for (let i = 0; i < recs.length; i++) {
    if (!ids[i]) continue;
    cloud.updatePhoto(owners[i].id, recs[i].id, { gid: ids[i], gOwner: myEmail() }, owners[i].col).catch(onWriteError);
    await db.del('uploads', recs[i].id);
    n++;
  }
  return n;
}

/** Debe llamarse desde un clic: puede abrir la ventana de Google. */
async function syncPending() {
  try {
    if (!gp.hasToken()) await gp.requestToken('');
    const total = (await db.all('uploads')).length + state.queue.length;
    const n = await uploadPending() + await processQueue();
    toast(n === total ? `${n} fotos subidas a Google Fotos` : `Subidas ${n} de ${total} fotos. Vuelve a intentarlo con las demás.`);
  } catch (e) {
    toast('No se pudieron subir: ' + e.message, 4000);
  }
  if (state.tab === 'ajustes') renderGooglePanel();
}

async function renderGooglePanel() {
  const clientInput = $('#gp-client-id');
  if (document.activeElement !== clientInput) clientInput.value = gp.clientId();
  const enabled = gp.enabled();
  const album = gp.album();
  if (!amAlbumOwner()) {
    // Los demás no necesitan Google Fotos: sus originales van a la cola y los sube el propietario
    $('#gp-status').textContent = `Tus fotos originales se envían a ${albumOwner()}, y su móvil las sube al álbum compartido. No hace falta que conectes nada.`;
    $('#gp-connect').hidden = true;
    $('#gp-sync').hidden = true;
    $('#gp-album').hidden = true;
    $('#gp-disconnect').hidden = !enabled;
    return;
  }
  const local = (await db.all('uploads')).length;
  const queued = state.queue.length;
  const pendingCount = local + queued;
  const status = !gp.clientId() ? 'Sin configurar.'
    : !enabled ? 'No conectado. Solo se guardan las miniaturas en la lista.'
      : gp.hasToken() ? '✅ Conectado.' : '✅ Activado. Al subir fotos puede pedirte iniciar sesión de nuevo.';
  $('#gp-status').textContent = status
    + (local ? ` ${local} ${local === 1 ? 'foto tuya pendiente' : 'fotos tuyas pendientes'} de subir.` : '')
    + (queued ? ` ${queued} ${queued === 1 ? 'foto de otra persona espera' : 'fotos de otras personas esperan'} a que las subas a tu álbum.` : '')
    + (enabled ? ' Comparte este álbum («Abrir mi álbum») para que sea el álbum común.' : '');
  $('#gp-connect').hidden = enabled;
  $('#gp-disconnect').hidden = !enabled;
  $('#gp-sync').hidden = !enabled || !pendingCount;
  $('#gp-album').hidden = !enabled || !album.url;
  if (album.url) $('#gp-album').href = album.url;
}

async function connectGoogle() {
  const id = $('#gp-client-id').value.trim();
  if (!/\.apps\.googleusercontent\.com$/.test(id)) { toast('Pega el ID de cliente (termina en .apps.googleusercontent.com)', 4000); return; }
  if (id !== gp.clientId()) gp.setClientId(id);
  const btn = $('#gp-connect');
  btn.disabled = true;
  try {
    await gp.connect();
    const n = await uploadPending() + await processQueue();
    toast(n ? `Conectado. ${n} fotos subidas al álbum «Mis Sitios».` : 'Google Fotos conectado. Álbum «Mis Sitios» listo.', 4000);
  } catch (e) {
    toast('No se pudo conectar: ' + e.message, 5000);
  } finally {
    btn.disabled = false;
    renderGooglePanel();
  }
}

// ---------- Actividad y notificaciones ----------
// Cada acción (añadir, reseñar, reservar, girar la ruleta) deja una entrada en `activity`. Los demás
// dispositivos la reciben en tiempo real y la muestran en 🔔 y como notificación (si es de otra persona).
// No hay servidor que envíe notificaciones push: con la app cerrada solo llegan los recordatorios de
// reservas, y solo donde el navegador permite Periodic Background Sync (Chrome en Android, app instalada).
const NOTIF_TYPES = [
  ['add', '📍 Sitios nuevos'], ['review', '⭐ Reseñas'], ['roulette', '🎲 Ruleta'], ['reserve', '📅 Reservas que hace otra persona'], ['plan', '📋 Planes nuevos'],
  ['remind', '⏰ Recordatorios de reservas (ese día, un rato antes y después para la reseña)'],
];
const notifSupported = () => 'Notification' in window;
function notifPrefs() {
  const all = Object.fromEntries(NOTIF_TYPES.map(([k]) => [k, true]));
  try { return { ...all, ...JSON.parse(store.get('ms.notif.types', '{}')) }; } catch { return all; }
}
const notifOn = () => notifSupported() && Notification.permission === 'granted' && store.get('ms.notif.on') === '1';

function logActivity(type, p, extra = {}) {
  const a = { id: uid(), type, at: Date.now(), by: me(), placeId: p?.id || '', placeName: p?.name || '', ...extra };
  // Si las reglas de Firestore aún no incluyen «activity», falla sin molestar: lo demás funciona igual
  cloud.logActivity(a).catch(e => console.warn('No se pudo guardar la actividad', e));
}

function activityMsg(a) {
  const who = personName(a.by);
  const name = a.placeName || 'un sitio';
  switch (a.type) {
    case 'add': return { icon: '📍', title: 'Sitio nuevo', body: `${who} ha añadido ${name}` };
    case 'import': return { icon: '📋', title: 'Sitios nuevos', body: `${who} ha importado ${a.count || 'varios'} sitios de Google Maps` };
    case 'review': return { icon: '⭐', title: 'Nueva reseña', body: `${who} ha reseñado ${name}${a.rating ? ' ' + starsTxt(a.rating) : ''}${CATEGORIES[a.category] ? ` (${CATEGORIES[a.category][0].toLowerCase()})` : ''}` };
    case 'roulette': return { icon: '🎲', title: 'Ruleta', body: `${who} ha girado la ruleta y ha tocado ${name}` };
    case 'reserve': return { icon: '📅', title: a.changed ? 'Reserva cambiada' : 'Reserva', body: `${who} ha ${a.changed ? 'cambiado la reserva de' : 'reservado en'} ${name}${a.date ? ': ' + resvWhen(a).toLowerCase() : ''}` };
    case 'plan': return a.entry
      ? { icon: '📋', title: a.planTitle || 'Plan', body: `${who} ha apuntado «${a.planTitle || 'un plan'}» ${a.future ? 'para' : 'el'} ${resvWhen(a).toLowerCase()}${a.entryPlace ? ` (${a.entryPlace})` : ''}${a.photos ? ` 📷 ${a.photos}` : ''}` }
      : { icon: '📋', title: 'Plan nuevo', body: `${who} ha creado el plan «${a.planTitle || 'sin nombre'}»` };
    default: return { icon: '🔔', title: 'Mis Sitios', body: `${who}: ${name}` };
  }
}

function timeAgo(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'ahora';
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d < 7 ? `hace ${d} ${d === 1 ? 'día' : 'días'}` : fmtDate(t);
}

/** Notificación del sistema (a través del service worker, como exige Android). */
async function sysNotify({ title, body, tag, placeId }) {
  if (!notifOn()) return false;
  const opts = { body, tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { open: placeId || '' } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) { await reg.showNotification(title, opts); return true; }
  } catch { /* se prueba sin service worker */ }
  try {
    const n = new Notification(title, opts);
    n.onclick = () => { window.focus(); if (placeId) showDetail(placeId); };
    return true;
  } catch { return false; }
}

let unwatchActivity = null;
function startActivity() {
  if (unwatchActivity) unwatchActivity();
  if (!store.get('ms.activity.read')) store.set('ms.activity.read', String(Date.now()));
  unwatchActivity = cloud.watchActivity(list => {
    state.activity = list;
    state.activityError = '';
    notifyActivity(list);
    paintActivityBadge();
    if (sheet().open && sheet()._activity) renderActivitySheet();
  }, err => {
    console.warn(err);
    state.activityError = err.code || err.message || 'error';
    paintActivityBadge();
  });
}

/** Avisa de lo que han hecho otras personas desde la última vez que este dispositivo miró. */
function notifyActivity(list) {
  const last = Number(store.get('ms.notif.last', '0'));
  const newest = Math.max(0, ...list.map(a => a.at || 0));
  if (!last) { store.set('ms.notif.last', String(newest || Date.now())); return; } // primera vez: no avisar de lo antiguo
  if (newest <= last) return;
  store.set('ms.notif.last', String(newest));
  const prefs = notifPrefs();
  const fresh = list.filter(a => a.at > last && a.by?.email !== myEmail() && prefs[a.type === 'import' ? 'add' : a.type]).reverse();
  if (!fresh.length) return;
  if (document.visibilityState === 'visible') {
    const m = activityMsg(fresh[fresh.length - 1]);
    toast(fresh.length === 1 ? `${m.icon} ${m.body}` : `🔔 ${fresh.length} novedades: míralas en la campana`, 4000);
    return;
  }
  fresh.slice(-5).forEach(a => {
    const m = activityMsg(a);
    sysNotify({ title: `${m.icon} ${m.title}`, body: m.body, tag: 'act-' + a.id, placeId: a.placeId });
  });
}

function paintActivityBadge() {
  const read = Number(store.get('ms.activity.read', '0'));
  const n = state.activity.filter(a => a.at > read && a.by?.email !== myEmail()).length;
  const b = $('#activity-badge');
  b.hidden = !n;
  b.textContent = n > 9 ? '9+' : n;
}

function showActivity() {
  store.set('ms.activity.read', String(Date.now()));
  paintActivityBadge();
  renderActivitySheet();
}

function renderActivitySheet() {
  const upcoming = state.places.filter(hasResv).sort((a, b) => resvStart(a.reservation) - resvStart(b.reservation));
  const list = state.activity;
  openSheet(`
    <h2>🔔 Actividad</h2>
    ${upcoming.length ? `<div class="filter-label">Reservas</div>
      <ul class="activity">${upcoming.map(p => `<li><button type="button" class="act" data-action="detail" data-id="${esc(p.id)}">
        <span class="act-ico">${resvDone(p.reservation) ? '⭐' : '📅'}</span>
        <span class="act-body"><span>${esc(p.name)}</span><span class="muted small">${esc(resvWhen(p.reservation, true))}${resvDone(p.reservation) ? ' · falta la reseña' : ''}</span></span>
      </button></li>`).join('')}</ul>
      <div class="filter-label" style="margin-top:14px">Últimos movimientos</div>` : ''}
    ${state.activityError ? `<p class="note small">No se puede leer el historial (${esc(state.activityError)}). Si eres el propietario, vuelve a pegar <code>firestore.rules</code> en Firebase → Firestore Database → Reglas y pulsa <em>Publicar</em>: hay una sección nueva para la actividad.</p>` : ''}
    ${list.length ? `<ul class="activity">${list.map(a => { const m = activityMsg(a); return `<li><button type="button" class="act" ${a.placeId ? `data-action="detail" data-id="${esc(a.placeId)}"` : a.planId ? `data-action="plan" data-id="${esc(a.planId)}"` : ''}>
        <span class="act-ico">${m.icon}</span>
        <span class="act-body"><span>${esc(m.body)}</span><span class="muted small">${esc(timeAgo(a.at))}</span></span>
      </button></li>`; }).join('')}</ul>` : (state.activityError ? '' : '<p class="muted">Aún no hay actividad. Aquí veréis lo que añade, reseña, reserva o sortea cada uno.</p>')}
    ${notifOn() ? '' : `<p class="small muted">Para recibir avisos en este móvil, actívalos en <a href="#ajustes" data-close>⚙️ Ajustes → Notificaciones</a>.</p>`}`);
  sheet()._activity = true;
}

// Recordatorios: la lista de reservas se copia a la caché para que el service worker la vea con la app cerrada
let remindChain = Promise.resolve();
let remindKey = '';
function syncReminders() {
  if (!self.MSRemind || !('caches' in window)) return;
  const items = state.places.filter(hasResv).map(p => ({
    id: p.id, name: p.name || 'Sitio', date: p.reservation.date, time: p.reservation.time || '', people: p.reservation.people || null,
  }));
  const on = notifOn() && notifPrefs().remind;
  const key = JSON.stringify([items, on]);
  if (key !== remindKey) {
    remindKey = key;
    remindChain = remindChain.then(() => self.MSRemind.setItems(items, on)).catch(() => {});
  }
  checkReminders();
}
function checkReminders() {
  if (!self.MSRemind || !('caches' in window)) return;
  remindChain = remindChain.then(() => self.MSRemind.check(n => sysNotify(n))).catch(() => {});
}

async function setPeriodicSync(on) {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg?.periodicSync) return;
    if (!on) { await reg.periodicSync.unregister('ms-reminders'); return; }
    const st = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (st.state === 'granted') await reg.periodicSync.register('ms-reminders', { minInterval: 3600e3 });
  } catch { /* no disponible en este navegador */ }
}

function renderNotifPanel() {
  const sup = notifSupported();
  const perm = sup ? Notification.permission : '';
  const on = notifOn();
  const ios = /iphone|ipad/i.test(navigator.userAgent);
  $('#notif-status').textContent = !sup
    ? (ios ? 'En iPhone, las notificaciones solo funcionan con la app instalada: Compartir → «Añadir a pantalla de inicio», y ábrela desde el icono.' : 'Este navegador no permite notificaciones.')
    : perm === 'denied' ? '🚫 Bloqueadas en este navegador. Permítelas en los ajustes del sitio (el candado junto a la dirección) y vuelve aquí.'
      : on ? '✅ Activadas en este dispositivo.' : 'Desactivadas en este dispositivo.';
  if (state.activityError) $('#notif-status').textContent += ' ⚠️ Los avisos de actividad necesitan las reglas nuevas de Firestore (ver README).';
  const btn = $('#notif-enable');
  btn.hidden = !sup || perm === 'denied';
  btn.textContent = on ? 'Desactivar' : 'Activar notificaciones';
  btn.classList.toggle('btn-primary', !on);
  $('#notif-test').hidden = !on;
  const prefs = notifPrefs();
  $('#notif-types').innerHTML = NOTIF_TYPES.map(([k, l]) =>
    `<label class="check"><input type="checkbox" data-notif-type="${k}" ${prefs[k] ? 'checked' : ''} ${on ? '' : 'disabled'}> ${l}</label>`).join('');
}

async function toggleNotifications() {
  if (notifOn()) {
    store.set('ms.notif.on', '0');
    setPeriodicSync(false);
    toast('Notificaciones desactivadas en este dispositivo');
  } else {
    let perm = Notification.permission;
    if (perm !== 'granted') perm = await Notification.requestPermission();
    if (perm === 'granted') {
      store.set('ms.notif.on', '1');
      setPeriodicSync(true);
      sysNotify({ title: '🔔 Notificaciones activadas', body: 'Así os avisará Mis Sitios.', tag: 'test' });
    } else {
      toast('Sin permiso, no se pueden mostrar notificaciones.', 3500);
    }
  }
  syncReminders();
  renderNotifPanel();
}

// ---------- Ajustes ----------
function renderSettings() {
  renderCounts();
  $('#account-line').textContent = state.user ? `Conectado como ${state.user.name ? state.user.name + ' · ' : ''}${state.user.email}` : '';
  $('#api-key').value = getApiKey();
  $('#api-model').value = getModel();
  renderMembers();
  renderNotifPanel();
  renderGooglePanel();
  renderLegacy();
}

function inviteLink() {
  const payload = { f: getConfig(), g: gp.clientId() || undefined };
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return location.origin + location.pathname + '#join=' + b64;
}

function renderMembers() {
  const body = $('#members-body');
  if (!body) return;
  const m = state.members;
  const mine = myEmail().toLowerCase();
  const isOwner = !m || (m.owner || '').toLowerCase() === mine;
  const emails = m?.emails || [];
  body.innerHTML = `
    <p class="small">Propietario: <strong>${esc(m?.owner || (isOwner ? mine + ' (tú)' : '—'))}</strong></p>
    ${!m ? `<p class="note small">Aún no hay lista de miembros. Si eres el propietario (el correo que pusiste en las reglas de Firestore), añade aquí a las demás personas.</p>` : ''}
    <ul class="members">
      ${emails.length ? emails.map(e => `<li><span>${esc(e)}</span>${isOwner ? `<button type="button" class="btn btn-ghost btn-sm" data-rm-member="${esc(e)}">Quitar</button>` : ''}</li>`).join('') : '<li class="muted">Nadie más todavía.</li>'}
    </ul>
    ${isOwner ? `
      <form id="member-form" class="inline-field">
        <input type="email" name="email" placeholder="correo@gmail.com" required autocomplete="off">
        <button class="btn" type="submit">Añadir</button>
      </form>
      <label class="field">Enlace del álbum compartido de Google Fotos <span class="help">Compártelo desde Google Fotos y pega aquí el enlace para que aparezca en las reseñas.</span>
        <div class="inline-field" style="margin:0">
          <input id="album-url" value="${esc(m?.albumUrl || '')}" placeholder="https://photos.app.goo.gl/…" inputmode="url">
          <button class="btn" type="button" data-action="save-album">Guardar</button>
        </div>
      </label>` : (m?.albumUrl ? `<p><a href="${esc(safeHref(m.albumUrl))}" target="_blank" rel="noopener">Abrir el álbum compartido</a></p>` : '')}
    <div class="row">
      <button class="btn btn-primary" type="button" data-action="copy-invite">Copiar enlace de invitación</button>
    </div>
    <p class="help small muted">El enlace configura la app en el otro móvil. No da acceso por sí solo: la persona tiene que estar en esta lista (y en «Usuarios de prueba» de Google Cloud).</p>`;
}

function saveMembers(next, okMsg) {
  const data = { owner: state.members?.owner || myEmail(), emails: [], albumUrl: '', ...state.members, ...next };
  state.members = data;
  renderMembers();
  cloud.saveMembers(data).then(() => toast(okMsg)).catch(e => {
    toast(e?.code === 'permission-denied' ? 'Solo el propietario puede cambiar la lista de miembros.' : 'Error: ' + e.message, 4500);
    loadMembers();
  });
}

async function renderLegacy() {
  const n = (await db.all('places')).length;
  $('#legacy-panel').hidden = !n;
  if (n) $('#legacy-text').textContent = `Hay ${n} ${n === 1 ? 'sitio guardado' : 'sitios guardados'} solo en este dispositivo (versión anterior de la app). Súbelos a la lista compartida para que los veáis los dos.`;
}

/** Convierte sitios y fotos del formato antiguo (solo local) a la lista compartida. */
async function importLegacy(places, photos) {
  let count = 0;
  for (const old of places) {
    const recs = photos.filter(r => r.placeId === old.id);
    const order = new Map((old.photoIds || []).map((id, i) => [id, i]));
    recs.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
    const docs = [];
    for (const r of recs) {
      const thumb = await makeThumb(r.blob);
      docs.push({ id: r.id, thumb, gid: r.gid || '', gOwner: r.gid ? myEmail() : '', by: me(), createdAt: r.createdAt || Date.now() });
      if (r.pending || (!r.gid && r.blob.size > 200_000)) await db.put('uploads', { id: r.id, placeId: old.id, blob: r.blob });
    }
    docs.forEach(d => cloud.savePhoto(old.id, d).catch(onWriteError));
    const p = {
      ...old,
      photoIds: docs.map(d => d.id),
      cover: docs[0] ? await makeCover(docs[0].thumb) : '',
      createdBy: old.createdBy || me(),
      order: state.places.some(x => x.id === old.id) ? old.order : nextOrder(old.status),
    };
    if (p.review && !p.review.updatedBy) p.review.updatedBy = me();
    savePlace(p);
    count++;
  }
  return count;
}

async function migrateLegacy() {
  const btn = $('#legacy-migrate');
  btn.disabled = true;
  try {
    const places = await db.all('places');
    const photos = await db.all('photos');
    const n = await importLegacy(places, photos);
    await db.clear('places'); await db.clear('photos');
    toast(`${n} sitios subidos a la lista compartida`);
  } catch (e) {
    toast('No se pudieron subir: ' + e.message, 4000);
  } finally {
    btn.disabled = false;
    renderSettings();
  }
}

async function exportData() {
  const photos = [];
  for (const p of state.places.filter(x => x.photoIds?.length)) {
    (await loadPhotos(p)).forEach(ph => photos.push({ ...ph, placeId: p.id }));
  }
  for (const pl of state.plans.filter(x => x.entries.some(e => e.photoIds?.length))) {
    (await loadPlanPhotos(pl)).forEach(ph => photos.push({ ...ph, planId: pl.id }));
  }
  const data = { app: 'mis-sitios', version: 2, exportedAt: new Date().toISOString(), places: state.places, photos, plans: state.plans };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `mis-sitios-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importData(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'mis-sitios' || !Array.isArray(data.places)) throw new Error('El archivo no es una copia de Mis Sitios.');
    const plans = Array.isArray(data.plans) ? data.plans : [];
    if (!confirm(`¿Importar ${data.places.length} sitios${plans.length ? ` y ${plans.length} planes` : ''} a la lista compartida? Los que ya existan se sobrescribirán.`)) return;
    plans.forEach(pl => cloud.savePlan(normalizePlan(pl)).catch(onWriteError));
    if (data.version === 2) {
      (data.photos || []).forEach(ph => {
        const { placeId, planId, ...doc } = ph;
        (planId ? cloud.savePhoto(planId, doc, 'plans') : cloud.savePhoto(placeId, doc)).catch(onWriteError);
      });
      data.places.forEach(upsertLocal); // normaliza las copias antiguas («review» → «reviews») antes de guardarlas
      await cloud.savePlaces(data.places);
    } else {
      // Copia de la versión anterior (fotos completas en base64)
      const photos = await Promise.all((data.photos || []).map(async ph => ({
        id: ph.id, placeId: ph.placeId, createdAt: ph.createdAt, gid: ph.gid || '', pending: !!ph.pending, blob: await dataUrlToBlob(ph.data),
      })));
      await importLegacy(data.places, photos);
    }
    toast(`Importados ${data.places.length} sitios` + (plans.length ? ` y ${plans.length} planes` : ''));
    refreshView();
  } catch (e) {
    toast('No se pudo importar: ' + e.message, 4000);
  }
}

async function wipeDevice() {
  const pending = (await db.all('uploads')).length;
  const warn = pending ? `\n\nOjo: hay ${pending} fotos que aún no se han subido a Google Fotos y se perderán sus originales.` : '';
  if (!confirm('Se borrarán de ESTE dispositivo la caché, los ajustes y las claves. La lista compartida no se toca.' + warn)) return;
  for (const s of ['uploads', 'places', 'photos']) await db.clear(s).catch(() => {});
  gp.disconnect();
  try { Object.keys(localStorage).filter(k => k.startsWith('ms.')).forEach(k => localStorage.removeItem(k)); } catch { /* nada */ }
  try { await cloud.signOut(); } catch { /* nada */ }
  await cloud.clearLocalCache();
  location.replace(location.pathname);
}

// ---------- Eventos ----------
function bind() {
  window.addEventListener('hashchange', () => {
    if (location.hash.startsWith('#join=')) { handleJoinLink(); location.reload(); return; } // invitación con la app ya abierta
    state.filtersOpen = false;
    route();
  });
  $('#btn-add').addEventListener('click', () => showAdd());
  $('#btn-activity').addEventListener('click', showActivity);
  $('#notif-enable').addEventListener('click', toggleNotifications);
  $('#notif-test').addEventListener('click', () => sysNotify({ title: '🔔 Prueba', body: 'Las notificaciones de Mis Sitios funcionan.', tag: 'test' }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || state.phase !== 'app') return;
    checkReminders();
    if (!state.dragging && !state.roulette.spinning) refreshView(); // «Hoy», «Mañana»… cambian con el día
  });
  setInterval(() => { if (state.phase === 'app') checkReminders(); }, 60e3);
  // Al tocar una notificación con la app ya abierta, el service worker pide abrir la ficha
  navigator.serviceWorker?.addEventListener('message', e => {
    if (e.data?.open && state.phase === 'app') showDetail(e.data.open);
  });

  $('#search').addEventListener('input', e => { state.search[state.tab] = e.target.value; renderList(); });
  $('#sort').addEventListener('change', e => {
    state.sort[state.tab] = e.target.value;
    store.set('ms.sort.' + state.tab, e.target.value);
    renderList();
  });
  $('#btn-filters').addEventListener('click', () => { state.filtersOpen = !state.filtersOpen; renderList(); });
  $('#map-filter').addEventListener('click', e => {
    const b = e.target.closest('[data-map-filter]');
    if (!b) return;
    state.mapFilter = b.dataset.mapFilter;
    store.set('ms.mapFilter', state.mapFilter);
    renderMap();
  });
  $('#map-locate').addEventListener('click', locateMissing);

  $('#roulette-filters').addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    const r = state.roulette;
    if (!chip || r.spinning) return;
    if (chip.dataset.rstatus) {
      r.status = chip.dataset.rstatus;
      store.set('ms.roulette.status', r.status);
      r.filters = emptyFilters(); // los valores posibles cambian con la lista
    } else if (chip.dataset.rrating !== undefined) {
      r.filters.minRating = Number(chip.dataset.rrating);
    } else {
      const set = r.filters[chip.dataset.rfilter];
      const v = chip.dataset.value;
      set.has(v) ? set.delete(v) : set.add(v);
    }
    renderRoulette();
  });
  $('#wheel-spin').addEventListener('click', spinRoulette);
  $('#wrapped-years').addEventListener('click', e => {
    const chip = e.target.closest('[data-wyear]');
    if (!chip) return;
    state.wrapped.period = chip.dataset.wyear;
    renderWrapped();
  });

  $('#plan-search').addEventListener('input', e => { state.planSearch = e.target.value; renderPlans(); });
  $('#view-plans').addEventListener('keydown', e => {
    const card = e.target.closest('.plan-card');
    if (card && e.key === 'Enter') showPlan(card.dataset.id);
  });

  $('#filters').addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    const f = state.filters[state.tab];
    if (chip.dataset.rating !== undefined) f.minRating = Number(chip.dataset.rating);
    else {
      const set = f[chip.dataset.filter];
      const v = chip.dataset.value;
      set.has(v) ? set.delete(v) : set.add(v);
    }
    renderList();
  });

  document.addEventListener('click', async e => {
    const a = e.target.closest('[data-action]');
    if (a) {
      const id = a.dataset.id;
      switch (a.dataset.action) {
        case 'sign-in':
          a.disabled = true;
          cloud.signIn().catch(err => {
            a.disabled = false;
            if (err?.code !== 'auth/popup-closed-by-user' && err?.code !== 'auth/cancelled-popup-request') {
              toast('No se pudo entrar: ' + (err?.code === 'auth/unauthorized-domain' ? 'este dominio no está autorizado en Firebase (ver README).' : err.message), 5000);
            }
          });
          break;
        case 'sign-out': await cloud.signOut(); break;
        case 'retry': setPhase('loading'); startWatch(); break;
        case 'reset-config':
          e.preventDefault();
          if (confirm('¿Cambiar la configuración de Firebase de este dispositivo?')) { setConfig(null); location.replace(location.pathname); }
          break;
        case 'add': showAdd(); break;
        case 'manual': {
          const url = $('#add-form [name=url]')?.value.trim() || '';
          const caption = $('#add-form [name=caption]')?.value.trim() || '';
          showForm(null, { ...(caption ? heuristicParse(caption) : {}), url, caption, platform: detectPlatform(url) });
          break;
        }
        case 'manual-name': showForm(null, { name: $('#name-form [name=q]')?.value.trim() || '' }); break;
        case 'osm-fill': osmFill(a); break;
        case 'gmaps-stop': if (gImport) gImport.stopped = true; break;
        case 'gmaps-import': importGmaps(); break;
        case 'gmaps-again': showAdd('gmaps'); break;
        case 'roulette-spin': spinRoulette(); break;
        case 'wrapped-open': openWrapped(); break;
        case 'wrapped-share': shareWrapped(); break;
        case 'roulette-clear': if (!state.roulette.spinning) { state.roulette.filters = emptyFilters(); renderRoulette(); } break;
        case 'clear-filters': state.filters[state.tab] = emptyFilters(); state.search[state.tab] = ''; renderList(); break;
        case 'edit': showForm(state.places.find(p => p.id === id)); break;
        case 'review': showReview(id, a.dataset.rid || ''); break;
        case 'delete-review': deleteReview(id, a.dataset.rid); break;
        case 'detail': showDetail(id); break;
        case 'reserve': showReserve(id); break;
        case 'unreserve': cancelReserve(id); break;
        case 'ics': downloadIcs(id); break;
        case 'plan': showPlan(id); break;
        case 'plan-new': showPlanForm(); break;
        case 'plan-new-with': showPlanForm(null, id); break;
        case 'plan-edit': showPlanForm(state.plans.find(x => x.id === id)); break;
        case 'plan-delete': deletePlan(id); break;
        case 'plan-entry-new': showEntryForm(id, '', a.dataset.place || ''); break;
        case 'plan-entry-edit': showEntryForm(id, a.dataset.entry); break;
        case 'plan-entry-delete': deleteEntry(id, a.dataset.entry); break;
        case 'plan-add': showAddToPlan(id); break;
        case 'to-pending': {
          const p = { ...state.places.find(x => x.id === id), status: 'pendientes' };
          p.order = nextOrder('pendientes');
          savePlace(p);
          closeSheet(); renderList(); toast('Movido a Pendientes (las reseñas se conservan)');
          break;
        }
        case 'delete': {
          const p = state.places.find(x => x.id === id);
          if (!confirm(`¿Eliminar «${p.name}» de la lista? Se borrará para todos, con sus reseñas y fotos.`)) return;
          state.places = state.places.filter(x => x.id !== id);
          closeSheet(); renderList(); toast('Eliminado');
          cloud.deletePlace(id).then(photos => {
            photos.forEach(ph => {
              db.del('uploads', ph.id).catch(() => {});
              if (!ph.gid) cloud.dequeue(ph.id).catch(() => {});
            });
            const mine = photos.filter(ph => ph.gid && ph.gOwner === myEmail()).map(ph => ph.gid);
            if (mine.length && gp.enabled() && gp.hasToken()) gp.removeFromAlbum(mine).catch(() => {});
          }).catch(onWriteError);
          break;
        }
        case 'copy-invite': {
          const link = inviteLink();
          try { await navigator.clipboard.writeText(link); toast('Enlace copiado. Envíaselo a la otra persona.'); } catch { prompt('Copia este enlace:', link); }
          break;
        }
        case 'save-album': saveMembers({ albumUrl: $('#album-url').value.trim() }, 'Enlace del álbum guardado'); break;
      }
      return;
    }
    const mode = e.target.closest('[data-mode]');
    if (mode) { showAdd(mode.dataset.mode); return; }
    const res = e.target.closest('[data-result]');
    if (res) {
      const r = lastResults[Number(res.dataset.result)];
      if (r) showForm(null, { ...r }, 'Datos de OpenStreetMap: revísalos y completa el tipo de comida o el precio si faltan.');
      return;
    }
    const rmMember = e.target.closest('[data-rm-member]');
    if (rmMember) {
      const em = rmMember.dataset.rmMember;
      if (confirm(`¿Quitar el acceso a ${em}?`)) saveMembers({ emails: (state.members?.emails || []).filter(x => x !== em) }, 'Acceso retirado');
      return;
    }
    if (e.target.closest('[data-close]')) {
      const d = e.target.closest('dialog');
      if (d) d.close(); else closeSheet();
      return;
    }
    const zoom = e.target.closest('[data-zoom]');
    if (zoom) { openLightbox(zoom); return; }
    const star = e.target.closest('[data-star]');
    if (star && reviewDraft) { reviewDraft.rating = Number(star.dataset.star); paintStars(); return; }
    const rm = e.target.closest('[data-rm-photo]');
    if (rm && reviewDraft) {
      const [ph] = reviewDraft.photos.splice(Number(rm.dataset.rmPhoto), 1);
      if (ph.isNew) URL.revokeObjectURL(ph.url); else reviewDraft.removed.push(ph);
      paintReviewGallery();
      return;
    }
    const card = e.target.closest('.card');
    if (card && !e.target.closest('.drag')) showDetail(card.dataset.id);
  });

  $('#view-list').addEventListener('keydown', e => {
    const card = e.target.closest('.card');
    if (card && e.key === 'Enter') showDetail(card.dataset.id);
  });

  document.addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'add-form') analyze(f);
    if (f.id === 'name-form') searchByName(f);
    if (f.id === 'gmaps-form') readGmapsList(f);
    if (f.id === 'place-form') submitPlace(f);
    if (f.id === 'review-form') submitReview(f);
    if (f.id === 'resv-form') submitReserve(f);
    if (f.id === 'plan-form') submitPlan(f);
    if (f.id === 'entry-form') submitEntry(f);
    if (f.id === 'setup-form') submitSetup(f);
    if (f.id === 'member-form') {
      const em = f.email.value.trim().toLowerCase();
      const list = state.members?.emails || [];
      if (em && !list.includes(em)) saveMembers({ emails: [...list, em] }, `${em} ya puede ver y editar la lista`);
      f.reset();
    }
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'photo-input' && e.target.files.length) { addReviewPhotos([...e.target.files]); e.target.value = ''; }
    if (e.target.id === 'import-file' && e.target.files[0]) { importData(e.target.files[0]); e.target.value = ''; }
    if (e.target.dataset.notifType) {
      store.set('ms.notif.types', JSON.stringify({ ...notifPrefs(), [e.target.dataset.notifType]: e.target.checked }));
      syncReminders();
    }
    if (e.target.dataset.gm !== undefined && gImport) { gImport.items[Number(e.target.dataset.gm)].checked = e.target.checked; paintGmapsFoot(); }
  });

  document.addEventListener('input', e => { if (e.target.id === 'plan-place-q') filterPlanPicker(e.target.value); });

  [$('#sheet'), $('#lightbox')].forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
  $('#sheet').addEventListener('close', () => { gImport = null; sheet()._activity = false; }); // cerrar la hoja detiene la búsqueda en OpenStreetMap

  $('#save-settings').addEventListener('click', () => {
    store.set('ms.apiKey', $('#api-key').value.trim());
    store.set('ms.model', $('#api-model').value);
    toast('Ajustes guardados');
  });
  $('#sign-out').addEventListener('click', () => cloud.signOut());
  $('#export').addEventListener('click', exportData);
  $('#legacy-migrate').addEventListener('click', migrateLegacy);
  $('#gp-client-id').addEventListener('change', e => {
    const v = e.target.value.trim();
    if (v && v !== gp.clientId()) { gp.setClientId(v); gp.preload(); }
  });
  $('#gp-connect').addEventListener('click', connectGoogle);
  $('#gp-sync').addEventListener('click', syncPending);
  $('#gp-disconnect').addEventListener('click', () => {
    gp.disconnect();
    toast('Google Fotos desconectado. Las fotos ya subidas siguen en tu álbum.', 3500);
    renderGooglePanel();
  });
  $('#wipe').addEventListener('click', wipeDevice);
}

function submitSetup(form) {
  try {
    const cfg = parseConfig(form.config.value);
    setConfig(cfg);
    const cid = form.clientId.value.trim();
    if (cid) gp.setClientId(cid);
    location.replace(location.pathname);
  } catch (e) {
    toast(e.message, 5000);
  }
}

// Enlace de invitación: #join=<configuración en base64>
function handleJoinLink() {
  const m = location.hash.match(/^#join=([A-Za-z0-9_-]+)/);
  if (!m) return;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(decodeURIComponent(escape(atob(b64 + '='.repeat((4 - b64.length % 4) % 4)))));
    const cfg = parseConfig(JSON.stringify(payload.f));
    setConfig(cfg);
    if (payload.g) gp.setClientId(payload.g);
    toast('App configurada. Entra con tu cuenta de Google.', 4000);
  } catch {
    toast('El enlace de invitación no es válido.', 4000);
  }
  history.replaceState(null, '', location.pathname + location.search + '#pendientes');
}

// Compartir desde otras apps (Android, app instalada): ?url=…&text=…
function captureShareTarget() {
  const q = new URLSearchParams(location.search);
  if (!q.has('url') && !q.has('text') && !q.has('title')) return;
  const text = [q.get('title'), q.get('text')].filter(Boolean).join('\n');
  const url = q.get('url') || findUrl(text);
  state.pendingShare = { url, text: text.replace(url, '').trim() };
  history.replaceState(null, '', location.pathname + (location.hash || '#pendientes'));
}
// Notificación tocada con la app cerrada: ?open=<id de sitio>
function captureOpen() {
  const q = new URLSearchParams(location.search);
  if (!q.has('open')) return;
  state.pendingOpen = q.get('open');
  q.delete('open');
  history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + (location.hash || '#pendientes'));
}

function flushShare() {
  if (!state.pendingShare) return;
  const { url, text } = state.pendingShare;
  state.pendingShare = null;
  showAdd('video', url, text);
}

async function init() {
  bind();
  handleJoinLink();
  captureOpen();
  captureShareTarget();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  const cfg = getConfig();
  if (!cfg) { setPhase('setup'); return; }
  setPhase('loading');
  try {
    await cloud.init(cfg);
  } catch (e) {
    console.error(e);
    setPhase('setup', 'No se pudo conectar con Firebase: ' + e.message);
    return;
  }
  cloud.onAuth(user => {
    if (!user) {
      if (unwatch) { unwatch(); unwatch = null; }
      if (unwatchActivity) { unwatchActivity(); unwatchActivity = null; }
      stopQueue();
      stopPlans();
      state.activity = [];
      state.user = null;
      state.places = [];
      setPhase('login');
      return;
    }
    state.user = { uid: user.uid, name: user.displayName || '', email: (user.email || '').toLowerCase() };
    startWatch();
  });
  gp.preload(); // así la ventana de Google puede abrirse justo al pulsar "Guardar reseña"
  if (notifOn()) setPeriodicSync(true);
}

init();
