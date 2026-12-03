// Búsqueda de sitios en OpenStreetMap (Nominatim), gratis y sin clave.
// Normas de uso (https://operations.osmfoundation.org/policies/nominatim/):
//   - máximo 1 petición por segundo  -> cola con espera
//   - solo búsquedas que lanza el usuario; prohibido el autocompletado -> se busca al pulsar "Buscar"
//   - guardar en caché los resultados -> caché en memoria
//   - mostrar la atribución "© OpenStreetMap" -> ATTRIBUTION_HTML junto a los resultados
// El navegador envía el Referer de la web, que identifica la aplicación.

const BASE = 'https://nominatim.openstreetmap.org/search';
export const ATTRIBUTION_HTML = 'Datos de lugares © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">colaboradores de OpenStreetMap</a>';

// Solo se buscan sitios en Madrid: la búsqueda se limita al rectángulo de la Comunidad de Madrid
// (viewbox + bounded) y luego se descartan los resultados de provincias vecinas que caen dentro del rectángulo.
const MADRID_VIEWBOX = '-4.5790,41.1658,-3.0529,39.8847'; // oeste,norte,este,sur
const MADRID_ISO = 'ES-MD';

function inMadrid(r) {
  const a = r.address || {};
  if (a['ISO3166-2-lvl4']) return a['ISO3166-2-lvl4'] === MADRID_ISO;
  return !a.state || /madrid/i.test(a.state);
}

/** Quita un "Madrid" final ("Casa Lucio, Madrid"): ya se busca solo en Madrid y sobra en la consulta. */
function stripMadrid(q) {
  return q.replace(/[,\s]+(comunidad de )?madrid[\s,.]*$/i, '').trim();
}

const cache = new Map();
let lastCall = 0;
let queue = Promise.resolve();

function throttled(fn) {
  const run = queue.then(async () => {
    const wait = lastCall + 1100 - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastCall = Date.now();
    return fn();
  });
  queue = run.catch(() => {});
  return run;
}

const KIND_MAP = {
  restaurant: 'Restaurante', fast_food: 'Restaurante', food_court: 'Restaurante',
  bar: 'Bar', pub: 'Bar', biergarten: 'Bar', nightclub: 'Bar',
  cafe: 'Cafetería', coffee: 'Cafetería',
  bakery: 'Pastelería / Panadería', pastry: 'Pastelería / Panadería', confectionery: 'Pastelería / Panadería',
  ice_cream: 'Heladería', marketplace: 'Mercado',
};

const CUISINE_MAP = {
  spanish: 'Española', tapas: 'Tapas', mediterranean: 'Mediterránea', italian: 'Italiana', pizza: 'Pizza',
  japanese: 'Japonesa', sushi: 'Sushi', ramen: 'Ramen', chinese: 'China', korean: 'Coreana', thai: 'Tailandesa',
  vietnamese: 'Vietnamita', indian: 'India', mexican: 'Mexicana', peruvian: 'Peruana', argentinian: 'Argentina',
  american: 'Americana', burger: 'Hamburguesas', breakfast: 'Brunch', brunch: 'Brunch', lebanese: 'Árabe / Libanesa',
  arab: 'Árabe / Libanesa', kebab: 'Árabe / Libanesa', turkish: 'Árabe / Libanesa', greek: 'Griega', seafood: 'Marisco',
  fish: 'Marisco', steak_house: 'Asador / Brasa', grill: 'Asador / Brasa', barbecue: 'Asador / Brasa',
  vegan: 'Vegetariana / Vegana', vegetarian: 'Vegetariana / Vegana', coffee_shop: 'Café', ice_cream: 'Postres / Dulces',
  cake: 'Postres / Dulces', dessert: 'Postres / Dulces', churros: 'Postres / Dulces', fusion: 'Fusión',
};

function cuisineFrom(tag) {
  if (!tag) return '';
  const parts = tag.split(/[;,]/).map(s => s.trim().toLowerCase()).filter(Boolean);
  for (const p of parts) if (CUISINE_MAP[p]) return CUISINE_MAP[p];
  return parts[0] ? parts[0].charAt(0).toUpperCase() + parts[0].slice(1).replace(/_/g, ' ') : '';
}

/** Convierte un resultado de Nominatim a los campos de un sitio de la app. */
export function toPlace(r) {
  const a = r.address || {};
  const x = r.extratags || {};
  const street = [a.road || a.pedestrian || a.square || a.footway, a.house_number].filter(Boolean).join(', ');
  const insta = x['contact:instagram'] || '';
  return {
    name: r.name || (r.display_name || '').split(',')[0],
    kind: KIND_MAP[r.type] || (r.category === 'amenity' || r.category === 'shop' ? 'Otro' : ''),
    cuisine: cuisineFrom(x.cuisine),
    address: street,
    area: a.neighbourhood || a.suburb || a.quarter || a.city_district || '',
    city: a.city || a.town || a.village || a.municipality || a.county || '',
    website: x.website || x['contact:website'] || '',
    social: insta ? (insta.startsWith('http') ? insta : '@' + insta.replace(/^@/, '')) : '',
    lat: Number(r.lat) || null,
    lon: Number(r.lon) || null,
    osm: r.osm_type && r.osm_id ? `https://www.openstreetmap.org/${r.osm_type}/${r.osm_id}` : '',
    label: r.display_name || '',
    osmType: r.type || '',
  };
}

/** Busca sitios en Madrid por texto libre ("nombre", "nombre barrio", "calle"…). Devuelve una lista de sitios. */
export async function searchPlaces(query, { limit = 8 } = {}) {
  const q = stripMadrid(query.trim()) || query.trim();
  if (!q) return [];
  const key = q.toLowerCase() + '|' + limit;
  if (cache.has(key)) return cache.get(key);
  const params = new URLSearchParams({
    q, format: 'jsonv2', addressdetails: '1', extratags: '1', limit: String(limit), 'accept-language': 'es',
    countrycodes: 'es', viewbox: MADRID_VIEWBOX, bounded: '1',
  });
  const results = await throttled(async () => {
    const r = await fetch(`${BASE}?${params}`);
    if (!r.ok) throw new Error(r.status === 429 ? 'Demasiadas búsquedas seguidas. Espera un momento.' : 'No se pudo buscar en OpenStreetMap.');
    return r.json();
  });
  // Primero los establecimientos (restaurantes, bares…) y luego el resto (calles, ciudades…)
  const places = results.filter(inMadrid).map(toPlace).sort((a, b) => (KIND_MAP[b.osmType] ? 1 : 0) - (KIND_MAP[a.osmType] ? 1 : 0));
  cache.set(key, places);
  return places;
}

/** Intenta encontrar la dirección de un sitio a partir de su nombre y ciudad. Devuelve un sitio o null. */
export async function findPlace(name, city = '') {
  if (!name) return null;
  try {
    const res = await searchPlaces([name, city].filter(Boolean).join(' '), { limit: 5 });
    const n = name.toLowerCase();
    return res.find(r => KIND_MAP[r.osmType] && r.name.toLowerCase().includes(n))
      || res.find(r => KIND_MAP[r.osmType]) || null;
  } catch {
    return null;
  }
}

const REVERSE = 'https://nominatim.openstreetmap.org/reverse';
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Distancia aproximada en metros entre dos puntos. */
export function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** ¿Se parecen los nombres? ("Casa Lucio" ~ "Restaurante Casa Lucio") */
export function sameName(a, b) {
  const x = fold(a), y = fold(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.length >= 4 && (` ${l} `).includes(` ${s} `);
}

/** Sitio de OpenStreetMap en unas coordenadas (búsqueda inversa). Devuelve un sitio o null. */
export async function reversePlace(lat, lon) {
  const key = `rev|${lat.toFixed(5)},${lon.toFixed(5)}`;
  if (cache.has(key)) return cache.get(key);
  const params = new URLSearchParams({
    lat: String(lat), lon: String(lon), format: 'jsonv2', addressdetails: '1', extratags: '1', zoom: '18', 'accept-language': 'es',
  });
  const r = await throttled(async () => {
    const res = await fetch(`${REVERSE}?${params}`);
    if (!res.ok) throw new Error(res.status === 429 ? 'Demasiadas búsquedas seguidas. Espera un momento.' : 'No se pudo buscar en OpenStreetMap.');
    return res.json();
  });
  const place = r && !r.error ? toPlace(r) : null;
  cache.set(key, place);
  return place;
}

/**
 * Empareja un sitio importado (nombre y, si las hay, coordenadas/dirección) con OpenStreetMap.
 * Devuelve { place, how } donde how es 'nombre' | 'coordenadas' | 'direccion' | null.
 */
export async function matchPlace({ name, lat, lon, address }) {
  const coords = Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
  if (name) {
    const res = await searchPlaces(name, { limit: 8 });
    const named = res.filter(r => r.lat && sameName(r.name, name));
    // Con coordenadas de Google, el resultado tiene que estar cerca (hay cadenas con muchos locales)
    const hit = coords
      ? named.filter(r => distanceM(coords, r) < 400).sort((a, b) => distanceM(coords, a) - distanceM(coords, b))[0]
      : named.find(r => KIND_MAP[r.osmType]) || named[0];
    if (hit) return { place: hit, how: 'nombre' };
  }
  if (coords) {
    const rev = await reversePlace(coords.lat, coords.lon);
    if (rev) {
      // La búsqueda inversa puede devolver el local de al lado: sus datos (tipo, web…) solo se usan si el nombre coincide.
      // Si no, se aprovechan la dirección y el barrio, que sí son los del punto de Google.
      if (name ? sameName(rev.name, name) : KIND_MAP[rev.osmType]) return { place: { ...rev, lat: coords.lat, lon: coords.lon }, how: 'coordenadas' };
      return { place: { name, address: rev.address, area: rev.area, city: rev.city, label: rev.label, lat: coords.lat, lon: coords.lon }, how: 'zona' };
    }
    return { place: { name, lat: coords.lat, lon: coords.lon }, how: 'google' };
  }
  if (address) {
    const res = await searchPlaces(address, { limit: 1 });
    if (res[0]?.lat) return { place: { ...res[0], name }, how: 'direccion' };
  }
  return { place: null, how: null };
}
