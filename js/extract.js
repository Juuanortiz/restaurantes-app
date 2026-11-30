// Obtención de datos de un sitio a partir del enlace de un vídeo.
// 1) Metadatos públicos del vídeo (oEmbed): descripción, autor, miniatura.
// 2) Con clave de API: Claude lee el enlace/descripcion y busca en la web los datos del sitio.
// 3) Sin clave: análisis heurístico de la descripción.

export const KINDS = ['Restaurante', 'Bar', 'Cafetería', 'Pastelería / Panadería', 'Heladería', 'Food truck', 'Mercado', 'Evento', 'Otro'];

export const CUISINES = [
  'Española', 'Tapas', 'Mediterránea', 'Italiana', 'Pizza', 'Japonesa', 'Sushi', 'Ramen', 'China', 'Coreana',
  'Tailandesa', 'Vietnamita', 'India', 'Mexicana', 'Peruana', 'Argentina', 'Americana', 'Hamburguesas',
  'Brunch', 'Árabe / Libanesa', 'Griega', 'Marisco', 'Asador / Brasa', 'Vegetariana / Vegana', 'Postres / Dulces',
  'Café', 'Fusión', 'Otra',
];

export function detectPlatform(url) {
  const u = (url || '').toLowerCase();
  if (u.includes('tiktok.com')) return 'TikTok';
  if (u.includes('instagram.com')) return 'Instagram';
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'YouTube';
  if (u.includes('facebook.com') || u.includes('fb.watch')) return 'Facebook';
  if (u.includes('x.com') || u.includes('twitter.com')) return 'X';
  return 'Web';
}

export function findUrl(text) {
  const m = (text || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0] : '';
}

async function fetchJson(url, ms = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; } finally { clearTimeout(t); }
}

/** Metadatos públicos del vídeo. Devuelve {caption, author, thumbnail} (campos pueden ir vacíos). */
export async function fetchVideoMeta(url) {
  const platform = detectPlatform(url);
  let data = null;
  if (platform === 'TikTok') {
    data = await fetchJson('https://www.tiktok.com/oembed?url=' + encodeURIComponent(url));
  }
  if (!data) {
    data = await fetchJson('https://noembed.com/embed?url=' + encodeURIComponent(url));
    if (data && data.error) data = null;
  }
  return {
    caption: data?.title || '',
    author: data?.author_name || '',
    thumbnail: data?.thumbnail_url || '',
  };
}

/** Intenta descargar la miniatura y guardarla reducida como dataURL (las URLs de TikTok caducan). */
export async function thumbnailToDataUrl(src, max = 240) {
  if (!src) return '';
  try {
    const r = await fetch(src);
    if (!r.ok) return src;
    const bmp = await createImageBitmap(await r.blob());
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  } catch {
    return src; // sin CORS: nos quedamos con la URL original
  }
}

// ---------- Heurística sin IA ----------

const CUISINE_WORDS = [
  [/sushi|nigiri|maki|omakase/i, 'Sushi'],
  [/ramen/i, 'Ramen'],
  [/japon|izakaya|gyoza/i, 'Japonesa'],
  [/pizza|pizzer/i, 'Pizza'],
  [/italian|pasta|trattoria|carbonara/i, 'Italiana'],
  [/burger|hamburgues/i, 'Hamburguesas'],
  [/brunch|tostadas|pancake|tortitas/i, 'Brunch'],
  [/taco|mexican|burrito/i, 'Mexicana'],
  [/ceviche|peruan|nikkei/i, 'Peruana'],
  [/corean|korean|kimchi/i, 'Coreana'],
  [/thai|tailand|pad thai/i, 'Tailandesa'],
  [/vietnam|pho\b|banh mi/i, 'Vietnamita'],
  [/chin[oa]|dim sum|dumpling/i, 'China'],
  [/indi[oa]\b|curry|tandoori/i, 'India'],
  [/kebab|liban|shawarma|hummus|árabe|arabe/i, 'Árabe / Libanesa'],
  [/grieg|gyros/i, 'Griega'],
  [/argentin|parrilla|empanada/i, 'Argentina'],
  [/asador|brasa|chulet[oó]n|bbq|barbacoa/i, 'Asador / Brasa'],
  [/marisc|ostra|pulpo|gamba/i, 'Marisco'],
  [/vegan|vegetarian|plant.?based/i, 'Vegetariana / Vegana'],
  [/tapa|vermut|croqueta|bravas|tortilla/i, 'Tapas'],
  [/paella|arroz/i, 'Española'],
  [/helad|gelato/i, 'Postres / Dulces'],
  [/tarta|cheesecake|pastel|dulce|cookie|churro|croissant|postre/i, 'Postres / Dulces'],
  [/caf[eé]\b|coffee|specialty/i, 'Café'],
];

export function heuristicParse(caption = '', author = '') {
  const text = caption || '';
  const out = { name: '', kind: '', cuisine: '', price: null, address: '', city: '', area: '', description: '', dishes: [] };

  // 📍 Nombre, Ciudad  (formato muy habitual en reels de comida)
  const pin = text.match(/📍\s*([^\n#]+)/);
  if (pin) {
    // "Nombre, Zona, Ciudad — comentario": lo que va tras un guion o barra es comentario, no ubicación
    const loc = pin[1].split(/\s[–—|-]\s|[–—|]/)[0];
    const parts = loc.split(',').map(s => s.replace(/[€$]+/g, '').trim()).filter(Boolean);
    out.name = (parts[0] || '').replace(/@/g, '');
    if (parts.length >= 2) out.city = parts[parts.length - 1];
    if (parts.length === 3) out.area = parts[1];
    if (parts.length > 3) out.address = parts.slice(1, -1).join(', ');
  }
  if (!out.name) {
    const at = text.match(/@([\w.]{3,})/);
    if (at && at[1].toLowerCase() !== (author || '').toLowerCase()) out.name = at[1].replace(/[._]/g, ' ');
  }

  // Precio: "€€€" o "25€" / "€25" por persona
  const euros = text.match(/(?:^|\s)(€{1,4})(?=\s|$)/m);
  if (euros) out.price = euros[1].length;
  else {
    const num = text.match(/(\d{1,3})\s?(?:€|eur|euros)|€\s?(\d{1,3})/i);
    if (num) {
      const n = Number(num[1] || num[2]);
      out.price = n <= 15 ? 1 : n <= 30 ? 2 : n <= 60 ? 3 : 4;
    }
  }

  for (const [re, label] of CUISINE_WORDS) {
    if (re.test(text)) { out.cuisine = label; break; }
  }
  if (/concierto|festival|evento|mercadillo|feria|pop.?up/i.test(text)) out.kind = 'Evento';
  else if (/helader/i.test(text)) out.kind = 'Heladería';
  else if (/cafeter|coffee/i.test(text)) out.kind = 'Cafetería';
  else if (/pasteler|panader|bakery/i.test(text)) out.kind = 'Pastelería / Panadería';
  else if (/\bbar\b|vermut|cocktail|cóctel/i.test(text)) out.kind = 'Bar';
  else out.kind = 'Restaurante';

  out.description = text.replace(/📍[^\n]*/g, '').replace(/#[\p{L}\d_]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 280);
  return out;
}

// ---------- Extracción con Claude ----------

const SYSTEM_PROMPT = `Eres un asistente que identifica restaurantes, bares, cafeterías, eventos gastronómicos y otros sitios de comida mostrados en vídeos cortos de redes sociales (Reels, TikTok, Shorts).

Te daré el enlace del vídeo y, si está disponible, su descripción y autor. Tu trabajo:
1. Lee el enlace con la herramienta web_fetch si puede aportar información (muchas redes bloquean la lectura; si falla, sigue con lo que tengas).
2. Identifica el sitio concreto. Usa web_search para confirmar el nombre y encontrar su dirección, ciudad, tipo de cocina, rango de precio y web o Instagram oficial.
3. Si el vídeo habla de varios sitios, elige el principal (el primero o el más destacado) y menciona los demás en "descripcion".
4. No inventes datos: si algo no se puede saber, deja la cadena vacía o null.

Responde al final ÚNICAMENTE con un objeto JSON (sin texto antes ni después, sin bloque de código) con exactamente estas claves:
{
  "nombre": string,
  "tipo": uno de ${JSON.stringify(KINDS)},
  "cocina": uno de ${JSON.stringify(CUISINES)} o "",
  "precio": 1 | 2 | 3 | 4 | null   (1 = <15 € por persona, 2 = 15-30 €, 3 = 30-60 €, 4 = >60 €),
  "direccion": string,
  "barrio": string,
  "ciudad": string,
  "descripcion": string (1-2 frases en español sobre qué tiene de especial),
  "platos_recomendados": string[],
  "fecha_evento": string (solo para eventos, si no ""),
  "web": string,
  "instagram": string,
  "confianza": "alta" | "media" | "baja"
}`;

let sdkPromise;
function loadSdk() {
  // SDK oficial de Anthropic cargado como módulo ES desde CDN (no hay paso de build en GitHub Pages).
  if (!sdkPromise) sdkPromise = import('https://esm.sh/@anthropic-ai/sdk@1.14.0').then(m => m.default);
  return sdkPromise;
}

function parseJsonLoose(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('La IA no devolvió datos en formato JSON.');
  return JSON.parse(text.slice(start, end + 1));
}

export async function claudeExtract({ url, caption, author }, { apiKey, model }) {
  const Anthropic = await loadSdk();
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const userText = [
    `Enlace del vídeo: ${url}`,
    caption ? `Descripción del vídeo:\n${caption}` : 'No se pudo leer la descripción del vídeo.',
    author ? `Autor de la publicación: ${author}` : '',
  ].filter(Boolean).join('\n\n');

  const messages = [{ role: 'user', content: userText }];
  const base = {
    model,
    max_tokens: 16000,
    system: SYSTEM_PROMPT,
    tools: [
      { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 2 },
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
    ],
  };
  // Haiku no tiene fallback de servidor; en Opus/Sonnet 5.5 se activa el respaldo automático ante rechazos.
  const useFallback = model !== 'claude-haiku-5-5';

  const call = async (msgs) => {
    if (useFallback) {
      try {
        return await client.beta.messages.create({
          ...base, messages: msgs,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        });
      } catch (e) {
        if (!(e instanceof Anthropic.BadRequestError)) throw e;
        // Si la combinación no es aceptada, reintenta sin fallbacks.
      }
    }
    return client.messages.create({ ...base, messages: msgs });
  };

  let response;
  for (let i = 0; i < 4; i++) {
    response = await call(messages);
    if (response.stop_reason !== 'pause_turn') break;
    // Las herramientas de servidor pueden pausar un turno largo: se continúa reenviando la respuesta.
    messages.push({ role: 'assistant', content: response.content });
  }

  if (response.stop_reason === 'refusal') throw new Error('La IA no ha podido procesar este enlace.');
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  const j = parseJsonLoose(text);

  const price = Number(j.precio);
  return {
    name: j.nombre || '',
    kind: KINDS.includes(j.tipo) ? j.tipo : '',
    cuisine: CUISINES.includes(j.cocina) ? j.cocina : (j.cocina || ''),
    price: price >= 1 && price <= 4 ? price : null,
    address: j.direccion || '',
    area: j.barrio || '',
    city: j.ciudad || '',
    description: j.descripcion || '',
    dishes: Array.isArray(j.platos_recomendados) ? j.platos_recomendados.filter(Boolean) : [],
    eventDate: j.fecha_evento || '',
    website: j.web || '',
    social: j.instagram || '',
    confidence: j.confianza || '',
  };
}

export function friendlyApiError(e) {
  const s = e?.status;
  if (s === 401) return 'La clave de API no es válida. Revísala en Ajustes.';
  if (s === 429) return 'Demasiadas peticiones o sin saldo en la cuenta de Anthropic. Prueba en un rato.';
  if (s >= 500) return 'El servicio de IA no está disponible ahora mismo.';
  if (e?.message?.includes('esm.sh') || e?.name === 'TypeError') return 'No se pudo conectar con la IA. Revisa tu conexión.';
  return e?.message || 'Error desconocido.';
}
