// Lectura de listas de Google Maps SIN usar las APIs de Google (ni Maps ni Places).
// Formatos admitidos:
//   - CSV de Google Takeout ("Guardado" → una lista por archivo: Title, Note, URL, Tags, Comment)
//   - JSON/GeoJSON de Google Takeout ("Sitios guardados.json" / "Saved Places.json", con coordenadas)
//   - KML/KMZ-descomprimido de Google My Maps (Exportar a KML)
//   - Texto pegado: un sitio por línea ("Nombre", "Nombre · Dirección", "1. Nombre", o enlaces de Google Maps)
// De cada sitio se saca el nombre, la nota y, si vienen en el enlace, las coordenadas.
// Los datos que falten (dirección, tipo, cocina…) se completan después con OpenStreetMap.

/** Lector de CSV con comillas ("a, b", "dice ""hola"""), saltos de línea dentro de campos y BOM. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim()));
}

const validCoords = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
const COORDS_RE = /^\s*(-?\d{1,2}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)\s*$/;

/** Saca coordenadas y nombre de un enlace de Google Maps (sin llamar a Google). */
export function parseMapsUrl(url) {
  const out = { lat: null, lon: null, name: '' };
  if (!url) return out;
  let u = String(url).trim();
  let dec = u;
  try { dec = decodeURIComponent(u.replace(/\+/g, ' ')); } catch { /* enlace mal codificado */ }
  // !3d<lat>!4d<lon> es la posición exacta del sitio; @lat,lon es el centro del mapa
  const pin = dec.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  const at = dec.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  const path = dec.match(/\/(?:search|place|dir)\/(-?\d+\.\d+),\s*\+?(-?\d+\.\d+)/);
  let q = '';
  try {
    const p = new URL(u).searchParams;
    q = p.get('q') || p.get('query') || p.get('ll') || p.get('destination') || '';
  } catch { /* no es una URL completa */ }
  const qc = q.match(COORDS_RE);
  for (const m of [pin, path, qc && [null, qc[1], qc[2]], at]) {
    if (m && validCoords(Number(m[1]), Number(m[2]))) { out.lat = Number(m[1]); out.lon = Number(m[2]); break; }
  }
  const placeName = dec.match(/\/maps\/place\/([^/@?]+)/);
  if (placeName && !COORDS_RE.test(placeName[1])) out.name = placeName[1].trim();
  else if (q && !qc) out.name = q.trim();
  return out;
}

const isGoogleMapsUrl = (s) => /^https?:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(s);

/** Une el nombre de un sitio de Google con "nombre, dirección" y separa ambos. */
function splitNameAddress(name) {
  const parts = name.split(/\s+·\s+/);
  return parts.length > 1 ? { name: parts[0].trim(), address: parts.slice(1).join(', ').trim() } : { name: name.trim(), address: '' };
}

function item({ name = '', address = '', note = '', url = '', lat = null, lon = null }) {
  const fromUrl = parseMapsUrl(url);
  const n = splitNameAddress(name || fromUrl.name || '');
  return {
    name: n.name,
    address: address || n.address,
    note: note.trim(),
    gurl: isGoogleMapsUrl(url) ? url.trim() : '',
    lat: validCoords(lat, lon) ? lat : fromUrl.lat,
    lon: validCoords(lat, lon) ? lon : fromUrl.lon,
  };
}

function fromCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase());
  const col = (...names) => head.findIndex(h => names.includes(h));
  const iTitle = col('title', 'título', 'titulo', 'name', 'nombre');
  const iUrl = col('url', 'google maps url', 'enlace');
  const iNote = col('note', 'nota');
  const iComment = col('comment', 'comentario');
  const iAddr = col('address', 'dirección', 'direccion');
  if (iTitle < 0 && iUrl < 0) return fromText(text); // no es el CSV de Takeout: se trata como texto
  return rows.slice(1).map(r => {
    // Enlace con comas sin comillas (".../search/40.41,-3.70"): se vuelven a unir los trozos sobrantes
    const extra = r.length - head.length;
    if (extra > 0 && iUrl >= 0) r = [...r.slice(0, iUrl), r.slice(iUrl, iUrl + extra + 1).join(','), ...r.slice(iUrl + extra + 1)];
    return r;
  }).map(r => item({
    name: r[iTitle] || '',
    url: r[iUrl] || '',
    address: iAddr >= 0 ? r[iAddr] || '' : '',
    note: [r[iNote], r[iComment]].filter(Boolean).join(' · '),
  }));
}

function fromJson(text) {
  const data = JSON.parse(text);
  const feats = Array.isArray(data) ? data : data.features || [];
  return feats.map(f => {
    const pr = f.properties || f;
    const loc = pr.location || pr.Location || {};
    const [lon, lat] = f.geometry?.coordinates || [];
    return item({
      name: loc.name || loc['Business Name'] || pr.Title || pr.name || '',
      address: loc.address || loc.Address || pr.address || '',
      url: pr.google_maps_url || pr['Google Maps URL'] || pr.url || '',
      note: pr.Comment || pr.comment || pr.note || '',
      lat: Number(lat), lon: Number(lon),
    });
  });
}

function fromKml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('El archivo KML no es válido.');
  const plain = (html) => {
    const d = new DOMParser().parseFromString(html || '', 'text/html');
    return (d.body.textContent || '').replace(/\s+/g, ' ').trim();
  };
  return [...doc.getElementsByTagName('Placemark')].map(pm => {
    const get = (tag) => pm.getElementsByTagName(tag)[0]?.textContent?.trim() || '';
    const [lon, lat] = get('coordinates').split(/[\s,]+/).map(Number);
    return item({ name: get('name'), address: get('address'), note: plain(get('description')), lat, lon });
  });
}

/** Texto pegado: un sitio por línea. Un enlace suelto se une al sitio de la línea anterior. */
export function fromText(text) {
  const out = [];
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.trim();
    if (!raw) continue;
    const urlMatch = raw.match(/https?:\/\/\S+/);
    const url = urlMatch ? urlMatch[0] : '';
    const rest = raw.replace(url, '').replace(/^\s*(?:\d+[.)-]|[-*•·])\s+/, '').replace(/[\s:–-]+$/, '').trim();
    if (!rest && url) {
      const prev = out[out.length - 1];
      if (prev && !prev.gurl) {
        const u = parseMapsUrl(url);
        prev.gurl = isGoogleMapsUrl(url) ? url : '';
        if (prev.lat == null && u.lat != null) Object.assign(prev, { lat: u.lat, lon: u.lon });
        continue;
      }
    }
    // Línea de dirección justo debajo del nombre (texto de "Compartir" de Google Maps)
    const prev = out[out.length - 1];
    if (!url && prev && !prev.address && !prev.gurl && /\d{5}|\bC\/|\bcalle\b|\bc\. de\b|\bavda?\.?\b|\bplaza\b|\bpaseo\b/i.test(rest) && !/^\d+[.)]/.test(raw)) {
      prev.address = rest;
      continue;
    }
    const it = item({ name: rest, url });
    if (it.name || it.lat != null) out.push(it);
  }
  return out;
}

/** Lee el contenido de un archivo o texto pegado y devuelve los sitios encontrados (sin repetidos). */
export function parseGoogleList(text, filename = '') {
  const t = text.replace(/^﻿/, '').trim();
  const ext = (filename.split('.').pop() || '').toLowerCase();
  let items;
  if (ext === 'json' || ext === 'geojson' || /^[[{]/.test(t)) items = fromJson(t);
  else if (ext === 'kml' || /^<\?xml|<kml[\s>]/i.test(t)) items = fromKml(t);
  else if (ext === 'csv' || /^"?(title|título|titulo|name|nombre)"?\s*,/i.test(t)) items = fromCsv(t);
  else items = fromText(t);

  const seen = new Set();
  return items.filter(it => {
    if (!it.name && it.lat == null) return false;
    const key = (it.name.toLowerCase() || `${it.lat},${it.lon}`);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
