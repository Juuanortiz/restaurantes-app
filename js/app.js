import { db, uid } from './db.js';
import {
  KINDS, CUISINES, detectPlatform, findUrl, fetchVideoMeta, thumbnailToDataUrl,
  heuristicParse, claudeExtract, friendlyApiError,
} from './extract.js';
import { gp, NeedsAuthError } from './gphotos.js';

// ---------- Utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euros = (n) => (n ? '€'.repeat(n) : '');
const starsTxt = (r) => (r ? '★'.repeat(r) + '☆'.repeat(5 - r) : '');
const KIND_EMOJI = { 'Restaurante': '🍽️', 'Bar': '🍻', 'Cafetería': '☕', 'Pastelería / Panadería': '🥐', 'Heladería': '🍦', 'Food truck': '🚚', 'Mercado': '🧺', 'Evento': '🎪', 'Otro': '📍' };
const AGAIN = { si: 'Volvería', quiza: 'Quizá volvería', no: 'No volvería' };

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
  const q = [p.name, p.address, p.area, p.city].filter(Boolean).join(', ');
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
}

function safeHref(u) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('@')) return 'https://www.instagram.com/' + u.slice(1);
  return 'https://' + u;
}

// ---------- Estado ----------
const emptyFilters = () => ({ cuisine: new Set(), kind: new Set(), price: new Set(), city: new Set(), minRating: 0, again: new Set() });
const state = {
  places: [],
  tab: 'pendientes',
  search: { pendientes: '', probados: '' },
  sort: { pendientes: store.get('ms.sort.pendientes', 'manual'), probados: store.get('ms.sort.probados', 'rating') },
  filters: { pendientes: emptyFilters(), probados: emptyFilters() },
  filtersOpen: false,
};

const SORTS = {
  pendientes: [['manual', 'Mi orden'], ['recent', 'Más recientes'], ['priceAsc', 'Precio ↑'], ['priceDesc', 'Precio ↓'], ['name', 'Nombre']],
  probados: [['rating', 'Mejor valorados'], ['manual', 'Mi ranking'], ['visit', 'Visita reciente'], ['priceAsc', 'Precio ↑'], ['priceDesc', 'Precio ↓'], ['name', 'Nombre']],
};

async function loadPlaces() {
  state.places = await db.all('places');
}

async function savePlace(p) {
  p.updatedAt = Date.now();
  await db.put('places', p);
  const i = state.places.findIndex(x => x.id === p.id);
  if (i >= 0) state.places[i] = p; else state.places.push(p);
}

function nextOrder(status) {
  const orders = state.places.filter(p => p.status === status).map(p => p.order ?? 0);
  return orders.length ? Math.max(...orders) + 1 : 0;
}

// ---------- Fotos ----------
const urlCache = new Map();
async function photoUrl(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const rec = await db.get('photos', id);
  if (!rec) return '';
  const u = URL.createObjectURL(rec.blob);
  urlCache.set(id, u);
  return u;
}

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
    return file; // formato no soportado por canvas (p. ej. HEIC en algunos navegadores): se guarda tal cual
  }
}

// Registro de foto en IndexedDB:
//   { id, placeId, blob, createdAt, gid?, pending? }
//   - Sin Google Fotos: blob = foto completa (reducida a 1600 px).
//   - Subida a Google Fotos: gid = id en Google Fotos, blob = miniatura de 480 px (la original está en Google).
//   - pending = true: aún por subir (sin conexión o sesión caducada); blob = foto completa.
const makeThumb = (blob) => compressImage(blob, 480, 0.8);

function photoDescription(place) {
  const r = place.review;
  return [place.name, [place.area, place.city].filter(Boolean).join(', '), r?.rating ? starsTxt(r.rating) : '', 'Mis Sitios']
    .filter(Boolean).join(' · ');
}

/** Sube a Google Fotos los registros indicados y los actualiza. Devuelve cuántos se subieron. */
async function uploadRecords(records) {
  if (!records.length) return 0;
  const items = records.map(rec => {
    const place = state.places.find(p => p.id === rec.placeId) || {};
    const ext = (rec.blob.type || 'image/jpeg').split('/')[1] || 'jpg';
    return { blob: rec.blob, fileName: `${(place.name || 'foto').replace(/[^\p{L}\d]+/gu, '-')}-${rec.id.slice(0, 6)}.${ext}`, description: photoDescription(place) };
  });
  const ids = await gp.upload(items);
  let n = 0;
  for (let i = 0; i < records.length; i++) {
    if (!ids[i]) continue;
    const thumb = await makeThumb(records[i].blob);
    await db.put('photos', { ...records[i], gid: ids[i], pending: false, blob: thumb });
    const u = urlCache.get(records[i].id);
    if (u) { URL.revokeObjectURL(u); urlCache.delete(records[i].id); }
    n++;
  }
  return n;
}

async function pendingRecords() {
  return (await db.all('photos')).filter(r => r.pending);
}

/** Debe llamarse desde un clic: puede abrir la ventana de Google. */
async function syncPending() {
  try {
    if (!gp.hasToken()) await gp.requestToken('');
    const recs = await pendingRecords();
    const n = await uploadRecords(recs);
    toast(n === recs.length ? `${n} fotos subidas a Google Fotos` : `Subidas ${n} de ${recs.length} fotos. Vuelve a intentarlo con las demás.`);
  } catch (e) {
    toast('No se pudieron subir: ' + e.message, 4000);
  }
  if (state.tab === 'ajustes') renderSettings();
}

/** Quita del álbum de Google Fotos las fotos indicadas (si hay sesión). */
async function removeFromGoogle(records) {
  const gids = records.map(r => r?.gid).filter(Boolean);
  if (!gids.length || !gp.enabled()) return;
  try { await gp.removeFromAlbum(gids); } catch { /* sin sesión: quedan en el álbum */ }
}

// ---------- Navegación ----------
function route() {
  const h = (location.hash || '#pendientes').slice(1);
  state.tab = ['pendientes', 'probados', 'ajustes'].includes(h) ? h : 'pendientes';
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === state.tab));
  $('#view-list').hidden = state.tab === 'ajustes';
  $('#view-settings').hidden = state.tab !== 'ajustes';
  if (state.tab === 'ajustes') renderSettings();
  else renderList();
}

// ---------- Lista ----------
function visiblePlaces() {
  const tab = state.tab;
  const f = state.filters[tab];
  const q = state.search[tab].trim().toLowerCase();
  let items = state.places.filter(p => p.status === tab);

  if (q) {
    items = items.filter(p => [p.name, p.cuisine, p.kind, p.city, p.area, p.address, p.description, (p.dishes || []).join(' '), p.review?.text, p.review?.highlights]
      .join(' ').toLowerCase().includes(q));
  }
  if (f.cuisine.size) items = items.filter(p => f.cuisine.has(p.cuisine || '—'));
  if (f.kind.size) items = items.filter(p => f.kind.has(p.kind || '—'));
  if (f.price.size) items = items.filter(p => f.price.has(String(p.price || 0)));
  if (f.city.size) items = items.filter(p => f.city.has(p.city || '—'));
  if (tab === 'probados') {
    if (f.minRating) items = items.filter(p => (p.review?.rating || 0) >= f.minRating);
    if (f.again.size) items = items.filter(p => f.again.has(p.review?.again || '—'));
  }

  const s = state.sort[tab];
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
  const cmp = {
    manual: byOrder,
    recent: (a, b) => b.createdAt - a.createdAt,
    rating: (a, b) => (b.review?.rating || 0) - (a.review?.rating || 0) || byOrder(a, b),
    visit: (a, b) => (b.review?.visitDate || '').localeCompare(a.review?.visitDate || ''),
    priceAsc: (a, b) => (a.price || 9) - (b.price || 9) || byOrder(a, b),
    priceDesc: (a, b) => (b.price || 0) - (a.price || 0) || byOrder(a, b),
    name: (a, b) => (a.name || '').localeCompare(b.name || '', 'es'),
  }[s] || byOrder;
  return items.sort(cmp);
}

function activeFilterCount(tab) {
  const f = state.filters[tab];
  return f.cuisine.size + f.kind.size + f.price.size + f.city.size + f.again.size + (f.minRating ? 1 : 0);
}

let sortable;
function renderList() {
  const tab = state.tab;
  $('#count-pendientes').textContent = state.places.filter(p => p.status === 'pendientes').length;
  $('#count-probados').textContent = state.places.filter(p => p.status === 'probados').length;

  const sortSel = $('#sort');
  sortSel.innerHTML = SORTS[tab].map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sortSel.value = state.sort[tab];
  $('#search').value = state.search[tab];

  const n = activeFilterCount(tab);
  $('#filter-badge').hidden = !n;
  $('#filter-badge').textContent = n;
  renderFilters();

  const items = visiblePlaces();
  const manual = state.sort[tab] === 'manual';
  const list = $('#list');
  const total = state.places.filter(p => p.status === tab).length;

  $('#drag-hint').hidden = !(manual && items.length > 1);
  list.innerHTML = items.map((p, i) => cardHtml(p, manual ? i + 1 : null, manual)).join('');

  const empty = $('#empty');
  empty.hidden = items.length > 0;
  if (!items.length) {
    empty.innerHTML = total
      ? `<div class="big">🔎</div><p>Ningún sitio coincide con la búsqueda o los filtros.</p><button class="btn" type="button" data-action="clear-filters">Quitar filtros</button>`
      : tab === 'pendientes'
        ? `<div class="big">📲</div><p>Aún no tienes sitios pendientes.<br>Pega el enlace de un reel o TikTok para empezar.</p><button class="btn btn-primary" type="button" data-action="add">+ Añadir sitio</button>`
        : `<div class="big">⭐</div><p>Cuando pruebes un sitio pendiente, escribe tu reseña y aparecerá aquí.</p>`;
  }

  // Miniaturas: en probados se prefiere tu primera foto
  items.forEach(async p => {
    const pid = p.photoIds?.[0];
    if (!pid) return;
    const u = await photoUrl(pid);
    const img = list.querySelector(`[data-id="${p.id}"] .thumb`);
    if (u && img) img.outerHTML = `<img class="thumb" src="${u}" alt="" loading="lazy">`;
  });

  if (sortable) { sortable.destroy(); sortable = null; }
  if (manual && window.Sortable && items.length > 1) {
    sortable = window.Sortable.create(list, {
      handle: '.drag', animation: 150, delay: 0,
      onEnd: () => reorderFromDom(items),
    });
  }
}

async function reorderFromDom(prevItems) {
  // Reasigna los "huecos" de orden que ocupaban los elementos visibles: así funciona también con filtros activos.
  const slots = prevItems.map(p => p.order ?? 0).sort((a, b) => a - b);
  const ids = $$('#list .card').map(el => el.dataset.id);
  const changed = [];
  ids.forEach((id, i) => {
    const p = state.places.find(x => x.id === id);
    if (p && p.order !== slots[i]) { p.order = slots[i]; changed.push(p); }
  });
  // Evita órdenes duplicados de sitios antiguos
  if (new Set(slots).size !== slots.length) {
    state.places.filter(p => p.status === state.tab).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .forEach((p, i) => { if (p.order !== i) { p.order = i; changed.push(p); } });
  }
  await db.putMany('places', changed);
  renderList();
}

function cardHtml(p, rank, manual) {
  const meta = [p.kind, p.cuisine, euros(p.price), [p.area, p.city].filter(Boolean).join(', ')].filter(Boolean);
  const r = p.review;
  const thumb = p.thumbnail
    ? `<img class="thumb" src="${esc(p.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=&quot;thumb&quot;>${KIND_EMOJI[p.kind] || '📍'}</div>'">`
    : `<div class="thumb" aria-hidden="true">${KIND_EMOJI[p.kind] || '📍'}</div>`;
  return `<li class="card ${manual ? '' : 'no-drag'}" data-id="${p.id}" tabindex="0">
    ${manual ? `<button class="drag" type="button" aria-label="Arrastrar para ordenar" title="Arrastrar">⠿</button>` : ''}
    ${thumb}
    <div class="card-main">
      <p class="card-title">${rank ? `<span class="rank">#${rank}</span> ` : ''}${esc(p.name || 'Sin nombre')}</p>
      <div class="card-meta">
        ${r?.rating ? `<span class="stars" aria-label="${r.rating} de 5">${starsTxt(r.rating)}</span>` : ''}
        ${meta.map(m => `<span>${esc(m)}</span>`).join('<span aria-hidden="true">·</span>')}
        ${p.eventDate ? `<span>📅 ${esc(p.eventDate)}</span>` : ''}
      </div>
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
    html += group('again', '¿Volverías?', uniq(p => p.review?.again || '—'), v => AGAIN[v] || 'Sin indicar');
  }
  if (!items.length) html = '<p class="muted small">Añade sitios para poder filtrarlos.</p>';
  html += `<div class="filters-foot"><button type="button" class="btn btn-ghost btn-sm" data-action="clear-filters">Quitar filtros</button></div>`;
  box.innerHTML = html;
}

// ---------- Hoja modal ----------
const sheet = () => $('#sheet');
function openSheet(html) {
  $('#sheet-body').innerHTML = html;
  if (!sheet().open) sheet().showModal();
  $('#sheet .sheet-inner').scrollTop = 0;
}
function closeSheet() { if (sheet().open) sheet().close(); }

// ---------- Añadir ----------
function showAdd(prefillUrl = '', prefillText = '') {
  openSheet(`
    <h2>Añadir sitio</h2>
    <form id="add-form">
      <label class="field">Enlace del vídeo (Reel, TikTok, Short…)
        <input type="url" name="url" required placeholder="https://www.instagram.com/reel/…" value="${esc(prefillUrl)}" inputmode="url" autocomplete="off">
      </label>
      <label class="field">Descripción del vídeo <span class="help">Opcional. Útil en Instagram, que no deja leerla: cópiala y pégala aquí.</span>
        <textarea name="caption" placeholder="📍 Nombre del sitio, Ciudad…">${esc(prefillText)}</textarea>
      </label>
      ${getApiKey() ? '' : `<p class="note">Sin clave de API la app solo lee la descripción y tú completas el resto. Puedes añadir una clave en <a href="#ajustes" data-close>Ajustes</a> para que la IA busque el sitio por ti.</p>`}
      <div id="add-status" class="status-line" hidden><span class="spinner"></span><span></span></div>
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Analizar vídeo</button>
        <button class="btn btn-ghost" type="button" data-action="manual">Rellenar a mano</button>
      </div>
    </form>`);
  setTimeout(() => $('#add-form [name=url]')?.focus(), 50);
}

function setStatus(msg) {
  const s = $('#add-status');
  if (!s) return;
  s.hidden = !msg;
  s.lastElementChild.textContent = msg || '';
}

function getApiKey() { return store.get('ms.apiKey', ''); }
function getModel() { return store.get('ms.model', 'claude-opus-5-5'); }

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
    let note = '';

    if (getApiKey()) {
      setStatus('Buscando el sitio con IA… (puede tardar un poco)');
      try {
        data = await claudeExtract({ url, caption, author: meta.author }, { apiKey: getApiKey(), model: getModel() });
        if (data.confidence === 'baja') note = 'La IA no está segura de estos datos: revísalos.';
      } catch (e) {
        console.error(e);
        note = 'No se pudo usar la IA: ' + friendlyApiError(e) + ' Se han rellenado los datos a partir de la descripción.';
        data = heuristicParse(caption, meta.author);
      }
    } else {
      data = heuristicParse(caption, meta.author);
      note = caption ? 'Datos sacados de la descripción del vídeo: revísalos y completa lo que falte.'
        : 'No se pudo leer la descripción del vídeo. Pégala en el paso anterior o completa los datos a mano.';
    }
    if (dup) note = `Ojo: ya tienes guardado este vídeo como «${dup.name}». ` + note;

    setStatus('Guardando miniatura…');
    const thumbnail = await thumbnailToDataUrl(meta.thumbnail);
    showForm(null, { ...data, url, caption, author: meta.author, thumbnail, platform: detectPlatform(url) }, note);
  } catch (e) {
    console.error(e);
    setStatus('');
    btn.disabled = false;
    toast('Algo ha fallado: ' + (e.message || e));
  }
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
    <form id="place-form" data-id="${isNew ? '' : p.id}">
      ${p.thumbnail ? `<img class="detail-hero" src="${esc(p.thumbnail)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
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
      <label class="field">Dirección<input name="address" value="${esc(p.address)}" autocomplete="off"></label>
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
      <label class="field">Notas personales<textarea name="notes" placeholder="Reservar con antelación, ir con…">${esc(p.notes)}</textarea></label>
      ${isNew ? `<label class="row small"><input type="checkbox" name="tried" style="width:auto"> Ya lo he probado (escribir reseña ahora)</label>` : ''}
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Guardar</button>
        <button class="btn btn-ghost" type="button" data-close>Cancelar</button>
      </div>
    </form>`);
  sheet()._prefill = isNew ? prefill : null;
}

async function submitPlace(form) {
  const fd = new FormData(form);
  const id = form.dataset.id;
  const existing = id ? state.places.find(x => x.id === id) : null;
  const prefill = sheet()._prefill || {};
  const tried = fd.get('tried') === 'on';
  const p = existing ? { ...existing } : {
    id: uid(), createdAt: Date.now(), status: tried ? 'probados' : 'pendientes',
    caption: prefill.caption || '', author: prefill.author || '', thumbnail: prefill.thumbnail || '',
    photoIds: [], review: null,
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
  });
  p.platform = detectPlatform(p.url);
  await savePlace(p);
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
async function showDetail(id) {
  const p = state.places.find(x => x.id === id);
  if (!p) return;
  const r = p.review;
  const rows = [
    ['Tipo', [p.kind, p.cuisine].filter(Boolean).join(' · ')],
    ['Precio', euros(p.price)],
    ['Dirección', [p.address, p.area, p.city].filter(Boolean).join(', ')],
    ['Fecha', p.eventDate],
    ['Instagram', p.social ? `<a href="${esc(safeHref(p.social))}" target="_blank" rel="noopener">${esc(p.social)}</a>` : '', true],
    ['Web', p.website ? `<a href="${esc(safeHref(p.website))}" target="_blank" rel="noopener">${esc(p.website.replace(/^https?:\/\//, ''))}</a>` : '', true],
  ].filter(([, v]) => v);

  openSheet(`
    ${p.thumbnail ? `<img class="detail-hero" src="${esc(p.thumbnail)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    <h2>${esc(p.name || 'Sin nombre')}</h2>
    ${p.description ? `<p>${esc(p.description)}</p>` : ''}
    <dl class="kv">${rows.map(([k, v, html]) => `<dt>${k}</dt><dd>${html ? v : esc(v)}</dd>`).join('')}</dl>
    ${p.dishes?.length ? `<div class="filter-label">Platos a probar</div><div class="tagline">${p.dishes.map(d => `<span class="tag">${esc(d)}</span>`).join('')}</div>` : ''}
    ${p.notes ? `<div class="filter-label" style="margin-top:10px">Notas</div><p class="review-text">${esc(p.notes)}</p>` : ''}
    <div class="row" style="margin-top:12px">
      <a class="btn btn-sm" href="${esc(mapsUrl(p))}" target="_blank" rel="noopener">🗺️ Ver en mapa</a>
      ${p.url ? `<a class="btn btn-sm" href="${esc(safeHref(p.url))}" target="_blank" rel="noopener">▶️ Ver vídeo (${esc(p.platform || 'enlace')})</a>` : ''}
    </div>
    ${r ? `<div class="review-box">
      <div class="row" style="justify-content:space-between">
        <strong>Mi reseña</strong>
        <span class="stars" aria-label="${r.rating} de 5">${starsTxt(r.rating)}</span>
      </div>
      <div class="card-meta" style="margin-top:4px">
        ${r.visitDate ? `<span>Visitado el ${esc(new Date(r.visitDate).toLocaleDateString('es-ES'))}</span>` : ''}
        ${r.spent ? `<span>${esc(r.spent)} € por persona</span>` : ''}
        ${r.again ? `<span>${AGAIN[r.again]}</span>` : ''}
      </div>
      ${r.highlights ? `<div class="tagline">${r.highlights.split(',').map(s => s.trim()).filter(Boolean).map(d => `<span class="tag">👍 ${esc(d)}</span>`).join('')}</div>` : ''}
      ${r.text ? `<p class="review-text">${esc(r.text)}</p>` : ''}
      <div class="gallery" id="detail-gallery"></div>
    </div>` : ''}
    <div class="sheet-actions">
      <button class="btn btn-primary" type="button" data-action="review" data-id="${p.id}">${r ? '✏️ Editar reseña' : '⭐ Ya lo he probado'}</button>
      <button class="btn" type="button" data-action="edit" data-id="${p.id}">Editar datos</button>
      ${p.status === 'probados' ? `<button class="btn btn-ghost" type="button" data-action="to-pending" data-id="${p.id}">Mover a pendientes</button>` : ''}
      <span class="spacer"></span>
      <button class="btn btn-danger" type="button" data-action="delete" data-id="${p.id}">Eliminar</button>
    </div>`);

  if (r && p.photoIds?.length) {
    const urls = await Promise.all(p.photoIds.map(photoUrl));
    const g = $('#detail-gallery');
    if (g) g.innerHTML = p.photoIds.map((pid, i) => urls[i] ? `<div class="ph"><img src="${urls[i]}" alt="Foto de la reseña" data-zoom data-photo="${pid}"></div>` : '').join('');
  }
}

// ---------- Visor ----------
// Muestra al momento la copia local y, si la foto está en Google Fotos y hay sesión, la cambia por la original.
async function openLightbox(localSrc, photoId) {
  const img = $('#lightbox-img');
  img.onerror = null;
  img.src = localSrc;
  $('#lightbox').showModal();
  if (!photoId || !gp.enabled() || !gp.hasToken()) return;
  try {
    const rec = await db.get('photos', photoId);
    if (!rec?.gid) return;
    const urls = await gp.baseUrls([rec.gid]);
    if (!urls[rec.gid] || !$('#lightbox').open) return;
    const hi = new Image();
    hi.onload = () => { if (img.src === localSrc) img.src = hi.src; };
    hi.src = urls[rec.gid] + '=w2048-h2048';
  } catch { /* se queda la copia local */ }
}

// ---------- Reseña ----------
let reviewDraft = null; // { placeId, rating, photos: [{id, url, blob?, isNew}], removed: [] }

async function showReview(id) {
  const p = state.places.find(x => x.id === id);
  if (!p) return;
  const r = p.review || {};
  const existing = await Promise.all((p.photoIds || []).map(async pid => ({ id: pid, url: await photoUrl(pid) })));
  reviewDraft = { placeId: id, rating: r.rating || 0, photos: existing.filter(x => x.url), removed: [] };
  const today = new Date().toISOString().slice(0, 10);

  openSheet(`
    <h2>Reseña: ${esc(p.name)}</h2>
    <form id="review-form">
      <div class="field">Valoración *
        <div class="star-input" id="star-input" role="radiogroup" aria-label="Valoración">
          ${[1, 2, 3, 4, 5].map(v => `<button type="button" data-star="${v}" aria-label="${v} estrellas">★</button>`).join('')}
        </div>
      </div>
      <div class="grid-2">
        <label class="field">Fecha de la visita<input type="date" name="visitDate" value="${esc(r.visitDate || today)}"></label>
        <label class="field">Gasto por persona (€)<input type="number" name="spent" min="0" step="1" inputmode="numeric" value="${esc(r.spent ?? '')}"></label>
      </div>
      <div class="field">¿Volverías?
        <div class="seg">
          ${Object.entries(AGAIN).map(([k, l]) => `<input type="radio" id="again-${k}" name="again" value="${k}" ${r.again === k ? 'checked' : ''}><label for="again-${k}">${l.replace(' volvería', '').replace('Volvería', 'Sí')}</label>`).join('')}
        </div>
      </div>
      <label class="field">Lo mejor <span class="help">Platos o cosas destacadas, separadas por comas</span>
        <input name="highlights" value="${esc(r.highlights || '')}" placeholder="Croquetas, el servicio…">
      </label>
      <label class="field">Tu reseña<textarea name="text" rows="5" placeholder="¿Qué tal fue?">${esc(r.text || '')}</textarea></label>
      <div class="field">Fotos
        <div class="row">
          <label class="btn btn-sm" for="photo-input">📷 Añadir fotos</label>
          <input id="photo-input" type="file" accept="image/*" multiple hidden>
        </div>
        <div class="gallery" id="review-gallery"></div>
      </div>
      <div class="sheet-actions">
        <button class="btn btn-primary" type="submit">Guardar reseña</button>
        <button class="btn btn-ghost" type="button" data-action="detail" data-id="${p.id}">Cancelar</button>
      </div>
    </form>`);
  paintStars();
  paintReviewGallery();
}

function paintStars() {
  $$('#star-input [data-star]').forEach(b => {
    const on = Number(b.dataset.star) <= reviewDraft.rating;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', Number(b.dataset.star) === reviewDraft.rating);
  });
}

function paintReviewGallery() {
  const g = $('#review-gallery');
  if (!g) return;
  g.innerHTML = reviewDraft.photos.map((ph, i) => `
    <div class="ph"><img src="${ph.url}" alt="Foto ${i + 1}" data-zoom data-photo="${ph.isNew ? '' : ph.id}">
    <button type="button" class="rm" data-rm-photo="${i}" aria-label="Quitar foto">×</button></div>`).join('');
}

async function addReviewPhotos(files) {
  for (const f of files) {
    const blob = await compressImage(f);
    reviewDraft.photos.push({ id: uid(), url: URL.createObjectURL(blob), blob, isNew: true });
  }
  paintReviewGallery();
}

async function submitReview(form) {
  if (!reviewDraft.rating) { toast('Elige una valoración de 1 a 5 estrellas'); return; }
  const newPhotos = reviewDraft.photos.filter(x => x.isNew);
  // Pedir el token ANTES de cualquier await para que el navegador no bloquee la ventana de Google.
  const useGoogle = gp.enabled() && (newPhotos.length || reviewDraft.removed.length);
  const tokenReady = useGoogle && !gp.hasToken() ? gp.requestToken('').catch(e => e) : Promise.resolve();

  const p = { ...state.places.find(x => x.id === reviewDraft.placeId) };
  const fd = new FormData(form);
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;

  const newRecords = newPhotos.map(ph => ({ id: ph.id, placeId: p.id, blob: ph.blob, createdAt: Date.now(), pending: gp.enabled() }));
  for (const rec of newRecords) await db.put('photos', rec);
  newPhotos.forEach(ph => urlCache.set(ph.id, ph.url));

  const removedRecords = await Promise.all(reviewDraft.removed.map(pid => db.get('photos', pid)));
  for (const pid of reviewDraft.removed) {
    await db.del('photos', pid);
    const u = urlCache.get(pid);
    if (u) URL.revokeObjectURL(u);
    urlCache.delete(pid);
  }
  p.photoIds = reviewDraft.photos.map(x => x.id);
  p.review = {
    rating: reviewDraft.rating,
    visitDate: fd.get('visitDate') || '',
    spent: fd.get('spent') ? Number(fd.get('spent')) : null,
    again: fd.get('again') || '',
    highlights: fd.get('highlights').trim(),
    text: fd.get('text').trim(),
    updatedAt: Date.now(),
  };
  const wasPending = p.status !== 'probados';
  if (wasPending) { p.status = 'probados'; p.order = nextOrder('probados'); }
  await savePlace(p);
  reviewDraft = null;

  const msgs = wasPending ? ['¡Movido a Probados!'] : [];
  if (useGoogle) {
    btn.textContent = 'Subiendo fotos…';
    const tokErr = await tokenReady;
    if (tokErr instanceof Error) {
      if (newRecords.length) msgs.push('Las fotos se subirán a Google Fotos al sincronizar (Ajustes).');
    } else {
      try {
        await removeFromGoogle(removedRecords);
        const n = await uploadRecords(newRecords);
        if (n < newRecords.length) msgs.push(`Subidas ${n} de ${newRecords.length} fotos; el resto queda pendiente (Ajustes).`);
        else if (n) msgs.push(`${n} ${n === 1 ? 'foto subida' : 'fotos subidas'} a Google Fotos.`);
      } catch (e) {
        msgs.push(`No se pudieron subir las fotos (${e.message}). Quedan pendientes en Ajustes.`);
      }
    }
  }
  if (msgs.length) toast(msgs.join(' '), msgs.length > 1 ? 4500 : 2600);
  if (location.hash !== '#probados') location.hash = '#probados'; else renderList();
  showDetail(p.id);
}

// ---------- Ajustes / copias ----------
function renderSettings() {
  $('#count-pendientes').textContent = state.places.filter(p => p.status === 'pendientes').length;
  $('#count-probados').textContent = state.places.filter(p => p.status === 'probados').length;
  $('#api-key').value = getApiKey();
  $('#api-model').value = getModel();
  renderGooglePanel();
}

async function renderGooglePanel() {
  const clientInput = $('#gp-client-id');
  if (document.activeElement !== clientInput) clientInput.value = gp.clientId();
  const enabled = gp.enabled();
  const album = gp.album();
  const pendingCount = (await pendingRecords()).length;
  const status = !gp.clientId() ? 'Sin configurar.'
    : !enabled ? 'No conectado. Las fotos se guardan solo en este dispositivo.'
      : gp.hasToken() ? '✅ Conectado.' : '✅ Activado. Al subir fotos puede pedirte iniciar sesión de nuevo.';
  $('#gp-status').textContent = status + (pendingCount ? ` ${pendingCount} ${pendingCount === 1 ? 'foto pendiente' : 'fotos pendientes'} de subir.` : '');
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
    // Las fotos que ya tenías solo en el dispositivo pasan a la cola de subida
    const local = (await db.all('photos')).filter(r => !r.gid && !r.pending);
    for (const r of local) await db.put('photos', { ...r, pending: true });
    const pend = await pendingRecords();
    const n = pend.length ? await uploadRecords(pend) : 0;
    toast(n ? `Conectado. ${n} fotos subidas al álbum «Mis Sitios».` : 'Google Fotos conectado. Álbum «Mis Sitios» listo.', 4000);
  } catch (e) {
    toast('No se pudo conectar: ' + e.message, 5000);
  } finally {
    btn.disabled = false;
    renderGooglePanel();
  }
}

const blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });

async function exportData() {
  const photos = await db.all('photos');
  const data = {
    app: 'mis-sitios', version: 1, exportedAt: new Date().toISOString(),
    places: state.places,
    // Las fotos subidas a Google Fotos solo llevan su miniatura: la copia es mucho más ligera
    photos: await Promise.all(photos.map(async ph => ({
      id: ph.id, placeId: ph.placeId, createdAt: ph.createdAt, gid: ph.gid || '', pending: !!ph.pending, data: await blobToDataUrl(ph.blob),
    }))),
  };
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
    if (!confirm(`Importar ${data.places.length} sitios? Los que ya existan se actualizarán.`)) return;
    const photos = await Promise.all((data.photos || []).map(async ph => ({
      id: ph.id, placeId: ph.placeId, createdAt: ph.createdAt, gid: ph.gid || undefined, pending: !!ph.pending,
      blob: await (await fetch(ph.data)).blob(),
    })));
    await db.putMany('places', data.places);
    if (photos.length) await db.putMany('photos', photos);
    await loadPlaces();
    toast(`Importados ${data.places.length} sitios`);
    route();
  } catch (e) {
    toast('No se pudo importar: ' + e.message, 4000);
  }
}

// ---------- Eventos ----------
function bind() {
  window.addEventListener('hashchange', () => { state.filtersOpen = false; route(); });
  $('#btn-add').addEventListener('click', () => showAdd());

  $('#search').addEventListener('input', e => { state.search[state.tab] = e.target.value; renderList(); });
  $('#sort').addEventListener('change', e => {
    state.sort[state.tab] = e.target.value;
    store.set('ms.sort.' + state.tab, e.target.value);
    renderList();
  });
  $('#btn-filters').addEventListener('click', () => { state.filtersOpen = !state.filtersOpen; renderList(); });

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
        case 'add': showAdd(); break;
        case 'manual': {
          const url = $('#add-form [name=url]')?.value.trim() || '';
          const caption = $('#add-form [name=caption]')?.value.trim() || '';
          showForm(null, { ...(caption ? heuristicParse(caption) : {}), url, caption, platform: detectPlatform(url) });
          break;
        }
        case 'clear-filters': state.filters[state.tab] = emptyFilters(); state.search[state.tab] = ''; renderList(); break;
        case 'edit': showForm(state.places.find(p => p.id === id)); break;
        case 'review': showReview(id); break;
        case 'detail': showDetail(id); break;
        case 'to-pending': {
          const p = { ...state.places.find(x => x.id === id), status: 'pendientes' };
          p.order = nextOrder('pendientes');
          await savePlace(p);
          closeSheet(); renderList(); toast('Movido a Pendientes (la reseña se conserva)');
          break;
        }
        case 'delete': {
          const p = state.places.find(x => x.id === id);
          if (!confirm(`¿Eliminar «${p.name}» y sus fotos?`)) return;
          const recs = await db.photosOf(id);
          await db.del('places', id);
          await db.delPhotosOf(id);
          removeFromGoogle(recs);
          state.places = state.places.filter(x => x.id !== id);
          closeSheet(); renderList(); toast('Eliminado');
          break;
        }
      }
      return;
    }
    if (e.target.closest('[data-close]')) {
      const d = e.target.closest('dialog');
      if (d) d.close(); else closeSheet();
      return;
    }
    const zoom = e.target.closest('[data-zoom]');
    if (zoom) {
      openLightbox(zoom.src, zoom.dataset.photo);
      return;
    }
    const star = e.target.closest('[data-star]');
    if (star && reviewDraft) { reviewDraft.rating = Number(star.dataset.star); paintStars(); return; }
    const rm = e.target.closest('[data-rm-photo]');
    if (rm && reviewDraft) {
      const [ph] = reviewDraft.photos.splice(Number(rm.dataset.rmPhoto), 1);
      if (!ph.isNew) reviewDraft.removed.push(ph.id); else URL.revokeObjectURL(ph.url);
      paintReviewGallery();
      return;
    }
    const card = e.target.closest('.card');
    if (card && !e.target.closest('.drag')) showDetail(card.dataset.id);
  });

  $('#list').addEventListener('keydown', e => {
    const card = e.target.closest('.card');
    if (card && e.key === 'Enter') showDetail(card.dataset.id);
  });

  document.addEventListener('submit', e => {
    e.preventDefault();
    if (e.target.id === 'add-form') analyze(e.target);
    if (e.target.id === 'place-form') submitPlace(e.target);
    if (e.target.id === 'review-form') submitReview(e.target);
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'photo-input' && e.target.files.length) { addReviewPhotos([...e.target.files]); e.target.value = ''; }
    if (e.target.id === 'import-file' && e.target.files[0]) { importData(e.target.files[0]); e.target.value = ''; }
  });

  // Cerrar diálogos al pulsar fuera
  [$('#sheet'), $('#lightbox')].forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));

  $('#save-settings').addEventListener('click', () => {
    store.set('ms.apiKey', $('#api-key').value.trim());
    store.set('ms.model', $('#api-model').value);
    toast('Ajustes guardados');
  });
  $('#export').addEventListener('click', exportData);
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
  $('#wipe').addEventListener('click', async () => {
    if (!confirm('¿Seguro? Se borrarán TODOS los sitios, reseñas y fotos de este dispositivo.')) return;
    await db.clear('places'); await db.clear('photos');
    state.places = [];
    toast('Datos borrados');
    route();
  });
}

// Compartir desde otras apps (Android, app instalada): ?url=…&text=…
function handleShareTarget() {
  const q = new URLSearchParams(location.search);
  if (!q.has('url') && !q.has('text') && !q.has('title')) return;
  const text = [q.get('title'), q.get('text')].filter(Boolean).join('\n');
  const url = q.get('url') || findUrl(text);
  history.replaceState(null, '', location.pathname + (location.hash || '#pendientes'));
  showAdd(url, text.replace(url, '').trim());
}

async function init() {
  bind();
  await loadPlaces();
  route();
  handleShareTarget();
  gp.preload(); // así la ventana de Google puede abrirse justo al pulsar "Guardar reseña"
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
