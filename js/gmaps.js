// Búsqueda de sitios en Google Maps (Places API "New", Text Search). Opcional: necesita una clave de API.
// Coste: Google da 1.000 búsquedas gratis al mes con estos campos (SKU "Text Search Enterprise",
// porque pedimos web y precio). Por encima cobra, así que conviene poner un límite diario en Google Cloud (ver README).
// Condiciones de Google: solo se guarda el ID del sitio (permitido) y los datos que el usuario revisa y guarda;
// no se guardan coordenadas, y se muestra la atribución "Google Maps" junto a los resultados.

const URL_SEARCH = 'https://places.googleapis.com/v1/places:searchText';
export const GOOGLE_ATTRIBUTION_HTML = 'Datos de lugares de <a href="https://www.google.com/maps" target="_blank" rel="noopener">Google Maps</a>';

const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.addressComponents',
  'places.primaryType', 'places.types', 'places.googleMapsUri', 'places.websiteUri', 'places.priceLevel',
].join(',');

const cache = new Map();

const KIND_MAP = {
  restaurant: 'Restaurante', fast_food_restaurant: 'Restaurante', food_court: 'Restaurante', meal_takeaway: 'Restaurante',
  bar: 'Bar', pub: 'Bar', wine_bar: 'Bar', cocktail_bar: 'Bar', night_club: 'Bar', bar_and_grill: 'Bar',
  cafe: 'Cafetería', coffee_shop: 'Cafetería', tea_house: 'Cafetería', cat_cafe: 'Cafetería',
  bakery: 'Pastelería / Panadería', pastry_shop: 'Pastelería / Panadería', confectionery: 'Pastelería / Panadería',
  dessert_shop: 'Pastelería / Panadería', ice_cream_shop: 'Heladería', market: 'Mercado', food_market: 'Mercado',
};

const CUISINE_MAP = {
  spanish: 'Española', tapas: 'Tapas', mediterranean: 'Mediterránea', italian: 'Italiana', pizza: 'Pizza',
  japanese: 'Japonesa', sushi: 'Sushi', ramen: 'Ramen', chinese: 'China', korean: 'Coreana', thai: 'Tailandesa',
  vietnamese: 'Vietnamita', indian: 'India', mexican: 'Mexicana', peruvian: 'Peruana', argentinian: 'Argentina',
  american: 'Americana', hamburger: 'Hamburguesas', breakfast: 'Brunch', brunch: 'Brunch', lebanese: 'Árabe / Libanesa',
  middle_eastern: 'Árabe / Libanesa', turkish: 'Árabe / Libanesa', greek: 'Griega', seafood: 'Marisco',
  steak_house: 'Asador / Brasa', barbecue: 'Asador / Brasa', vegan: 'Vegetariana / Vegana', vegetarian: 'Vegetariana / Vegana',
  dessert: 'Postres / Dulces', fusion: 'Fusión',
};

const PRICE = { PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2, PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4 };

function kindFrom(r) {
  for (const t of [r.primaryType, ...(r.types || [])]) if (KIND_MAP[t]) return KIND_MAP[t];
  if ((r.types || []).some(t => t.endsWith('_restaurant'))) return 'Restaurante';
  return (r.types || []).includes('food') ? 'Otro' : '';
}

function cuisineFrom(r) {
  for (const t of [r.primaryType, ...(r.types || [])]) {
    const m = /^(.+)_(restaurant|shop|house)$/.exec(t || '');
    if (m && CUISINE_MAP[m[1]]) return CUISINE_MAP[m[1]];
  }
  return '';
}

/** Convierte un resultado de Places API a los campos de un sitio de la app. */
export function toPlace(r) {
  const comp = (...types) => (r.addressComponents || []).find(c => types.some(t => c.types?.includes(t)))?.longText || '';
  const street = [comp('route'), comp('street_number')].filter(Boolean).join(', ');
  return {
    name: r.displayName?.text || '',
    kind: kindFrom(r),
    cuisine: cuisineFrom(r),
    price: PRICE[r.priceLevel] || null,
    address: street || (r.formattedAddress || '').split(',')[0],
    area: comp('neighborhood', 'sublocality_level_1', 'sublocality'),
    city: comp('locality', 'postal_town', 'administrative_area_level_2'),
    website: r.websiteUri || '',
    gplace: r.id || '',
    label: r.formattedAddress || '',
    isVenue: Boolean(KIND_MAP[r.primaryType] || (r.types || []).some(t => KIND_MAP[t] || t.endsWith('_restaurant'))),
    source: 'google',
  };
}

/** Busca sitios por texto libre ("nombre ciudad"). Devuelve una lista de sitios. */
export async function searchPlaces(query, apiKey, { limit = 8 } = {}) {
  const q = query.trim();
  if (!q) return [];
  const key = q.toLowerCase() + '|' + limit;
  if (cache.has(key)) return cache.get(key);
  const r = await fetch(URL_SEARCH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': FIELDS },
    body: JSON.stringify({ textQuery: q, languageCode: 'es', regionCode: 'es', pageSize: limit }),
  });
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).error?.message || ''; } catch { /* sin cuerpo */ }
    if (r.status === 429) throw new Error('Se ha alcanzado el límite de búsquedas de Google Maps. Inténtalo mañana o usa OpenStreetMap.');
    if (r.status === 403 || r.status === 400) throw new Error('Google Maps ha rechazado la clave: ' + (msg || 'revisa la clave y sus restricciones.'));
    throw new Error('No se pudo buscar en Google Maps.');
  }
  const places = ((await r.json()).places || []).map(toPlace).sort((a, b) => b.isVenue - a.isVenue);
  cache.set(key, places);
  return places;
}

/** Intenta encontrar un sitio a partir de su nombre y ciudad. Devuelve un sitio o null. */
export async function findPlace(name, city, apiKey) {
  if (!name) return null;
  try {
    const res = await searchPlaces([name, city].filter(Boolean).join(' '), apiKey, { limit: 5 });
    const n = name.toLowerCase();
    return res.find(r => r.isVenue && r.name.toLowerCase().includes(n)) || res.find(r => r.isVenue) || null;
  } catch {
    return null;
  }
}
