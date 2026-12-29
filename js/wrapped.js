// «Wrapped»: resumen del año al estilo Spotify a partir de las reseñas, las reservas y los planes.
// - Una VISITA es un sitio en un día (dos reseñas del mismo día, p. ej. aperitivo y cena, cuentan como una).
//   La fecha es la «Fecha de la visita» de la reseña; si no tiene, la de creación de la reseña.
//   Un sitio enlazado en un día ya pasado de un plan también es una visita (aunque no tenga reseña).
// - RESERVAS: la reseña que cierra una reserva guarda `reserved` = { date, time, people, at }.
// - PLANES: cada día ya pasado de un plan (`entries`) cuenta, tenga o no sitios enlazados.
// - La DISTANCIA es la suma de los saltos en línea recta entre sitios visitados uno detrás de otro
//   (por orden de fecha y, dentro del mismo día, por momento: desayuno → … → copas).
// Todo se calcula en el navegador; no se guarda nada.
import { distanceM } from './osm.js';

const SOL = { lat: 40.41694, lon: -3.70358 }; // Kilómetro 0, Puerta del Sol
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MONTHS_SHORT = ['E', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const WEEKDAYS = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];
const MOMENT_ORDER = { desayuno: 0, cafe: 1, brunch: 2, aperitivo: 3, comida: 4, otro: 4, postre: 5, cena: 6, coctel: 7, copas: 8 };
const MOMENT_TXT = {
  desayuno: 'los desayunos', brunch: 'el brunch', aperitivo: 'el aperitivo', comida: 'las comidas', cena: 'las cenas',
  coctel: 'los cócteles', copas: 'las copas', postre: 'los postres', cafe: 'el café', otro: 'otros planes',
};
const SLIDE_MS = 7000;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x, d = 0) => Number(x).toLocaleString('es-ES', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const pl = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const hasCoords = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && !(p.lat === 0 && p.lon === 0);
const isoDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dateOf = (iso) => new Date(iso + 'T12:00:00');
const fmtDay = (iso) => dateOf(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
const who = (x) => x?.name?.split(' ')[0] || (x?.email || '').split('@')[0] || '';
const placeImg = (p) => p.thumbnail || p.cover || '';
const planName = (plan) => `${plan?.emoji || '📋'} ${plan?.title || 'Plan'}`;

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Momento del día (mismo orden que MOMENT_ORDER) según la hora «HH:MM». */
const momentOfTime = (time) => {
  if (!time) return 4;
  const [h, m] = time.split(':').map(Number);
  const t = h + (m || 0) / 60;
  return t < 11.5 ? 0 : t < 13 ? 2 : t < 17 ? 4 : t < 20 ? 3 : 6;
};

/** Días ya hechos de todos los planes: [{ plan, entry }], ordenados en el tiempo. */
function collectPlanDays(plans, todayIso) {
  return (plans || []).flatMap(plan => (plan.entries || [])
    .filter(e => ISO_RE.test(e.date || '') && e.date <= todayIso)
    .map(entry => ({ plan, entry })))
    .sort((a, b) => a.entry.date.localeCompare(b.entry.date) || (a.entry.time || '').localeCompare(b.entry.time || ''));
}

/** Visitas de todos los sitios (reseñas + sitios enlazados en días de planes), ordenadas en el tiempo. */
function collectVisits(places, planDays = []) {
  const byKey = new Map();
  const get = (p, date) => {
    const k = `${p.id}|${date}`;
    if (!byKey.has(k)) byKey.set(k, { place: p, date, reviews: [], planDays: [] });
    return byKey.get(k);
  };
  for (const p of places) {
    for (const r of p.reviews || []) {
      const date = ISO_RE.test(r.visitDate || '') ? r.visitDate : (r.createdAt ? isoDay(r.createdAt) : '');
      if (date) get(p, date).reviews.push(r);
    }
  }
  const byId = new Map(places.map(p => [p.id, p]));
  for (const d of planDays) {
    for (const id of d.entry.placeIds || []) { const p = byId.get(id); if (p) get(p, d.entry.date).planDays.push(d); }
  }
  const visits = [...byKey.values()];
  for (const v of visits) {
    v.moment = Math.min(...v.reviews.map(r => MOMENT_ORDER[r.category] ?? momentOfTime(r.reserved?.time)), ...v.planDays.map(d => momentOfTime(d.entry.time)));
    v.t = Math.min(...v.reviews.map(r => r.createdAt || 0), ...v.planDays.map(d => d.entry.at || 0));
  }
  return visits.sort((a, b) => a.date.localeCompare(b.date) || a.moment - b.moment || a.t - b.t);
}

/** Años con alguna visita o algún día de plan, del más reciente al más antiguo. */
export function wrappedYears(places, plans = [], today = new Date()) {
  const days = collectPlanDays(plans, isoDay(today));
  const dates = [...collectVisits(places, days).map(v => v.date), ...days.map(d => d.entry.date)];
  return [...new Set(dates.map(d => d.slice(0, 4)))].sort().reverse();
}

const countBy = (items, key) => {
  const m = new Map();
  for (const it of items) { const k = key(it); if (k) m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

/** Calcula todas las estadísticas del periodo ('2026', '2025'… o 'todo'). Devuelve null si no hay visitas ni planes. */
export function computeWrapped(places, period, { plans = [], today = new Date() } = {}) {
  const todayIso = isoDay(today);
  const inP = (iso) => period === 'todo' || String(iso || '').startsWith(String(period));
  const allPlanDays = collectPlanDays(plans, todayIso);
  const planDays = allPlanDays.filter(d => inP(d.entry.date));
  const all = collectVisits(places, allPlanDays);
  const visits = all.filter(v => inP(v.date));
  if (!visits.length && !planDays.length) return null;

  // Nuevos y repetidos (mirando también los años anteriores)
  const inPeriod = new Set(visits);
  const seen = new Set();
  const newIds = new Set();
  let returns = 0;
  for (const v of all) {
    const id = v.place.id;
    if (inPeriod.has(v)) { if (seen.has(id)) returns++; else newIds.add(id); }
    seen.add(id);
  }

  // Por sitio
  const per = new Map();
  for (const v of visits) {
    const e = per.get(v.place.id) || { place: v.place, visits: 0, ratings: [], again: '' };
    e.visits++;
    v.reviews.forEach(r => { if (r.rating) e.ratings.push(r.rating); if (r.again) e.again = r.again; });
    per.set(v.place.id, e);
  }
  const placeStats = [...per.values()].map(e => ({ ...e, avg: e.ratings.length ? e.ratings.reduce((s, x) => s + x, 0) / e.ratings.length : 0 }));
  const placesCount = placeStats.length;
  const repeatPlaces = placeStats.filter(e => e.visits > 1 || !newIds.has(e.place.id)).length;
  const topPlace = [...placeStats].sort((a, b) => b.visits - a.visits || b.avg - a.avg)[0];

  // Reseñas, momentos y valoraciones
  const reviews = visits.flatMap(v => v.reviews);
  const moments = countBy(reviews, r => r.category);
  const momentTotal = moments.reduce((s, [, c]) => s + c, 0);
  const momentShare = (keys) => pct(moments.filter(([k]) => keys.includes(k)).reduce((s, [, c]) => s + c, 0), momentTotal);
  const rated = reviews.filter(r => r.rating);
  const avgRating = rated.length ? rated.reduce((s, r) => s + r.rating, 0) / rated.length : 0;
  const ratedPlaces = placeStats.filter(e => e.avg).sort((a, b) => b.avg - a.avg || b.visits - a.visits);
  const best = ratedPlaces[0] || null;
  const worst = ratedPlaces.length >= 3 && ratedPlaces.at(-1).avg <= 2.5 ? ratedPlaces.at(-1) : null;
  const againYes = placeStats.filter(e => e.again === 'si').length;
  const fives = rated.filter(r => r.rating === 5).length;

  // Dinero
  const spentList = reviews.filter(r => Number(r.spent) > 0);
  const spentTotal = spentList.reduce((s, r) => s + Number(r.spent), 0);
  const priciest = spentList.length ? visits.map(v => ({ v, s: v.reviews.reduce((t, r) => t + (Number(r.spent) || 0), 0) })).sort((a, b) => b.s - a.s)[0] : null;
  const priced = placeStats.filter(e => e.place.price);
  const avgPrice = priced.length ? priced.reduce((s, e) => s + e.place.price, 0) / priced.length : 0;

  // Gustos
  const cuisines = countBy(placeStats, e => e.place.cuisine);
  const kinds = countBy(placeStats, e => e.place.kind);
  const areas = countBy(visits, v => v.place.area);
  const sweet = pct(reviews.filter(r => r.category === 'postre').length + visits.filter(v => ['Pastelería / Panadería', 'Heladería'].includes(v.place.kind)).length, visits.length + reviews.filter(r => r.category === 'postre').length);

  // Calendario
  const months = Array(12).fill(0);
  const weekdays = Array(7).fill(0);
  visits.forEach(v => { months[Number(v.date.slice(5, 7)) - 1]++; weekdays[dateOf(v.date).getDay()]++; });
  const topMonth = months.indexOf(Math.max(...months));
  const topWeekday = weekdays.indexOf(Math.max(...weekdays));
  const weekendShare = pct(weekdays[5] + weekdays[6] + weekdays[0], visits.length);
  const weekIdx = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Math.floor((Date.UTC(y, m - 1, d) / 864e5 + 3) / 7); };
  const weeks = [...new Set(visits.map(v => weekIdx(v.date)))].sort((a, b) => a - b);
  let streak = weeks.length ? 1 : 0;
  for (let i = 1, run = 1; i < weeks.length; i++) { run = weeks[i] === weeks[i - 1] + 1 ? run + 1 : 1; streak = Math.max(streak, run); }
  const byDay = countBy(visits, v => v.date);
  const busiest = byDay[0] && byDay[0][1] >= 2 ? { date: byDay[0][0], count: byDay[0][1], places: visits.filter(v => v.date === byDay[0][0]).map(v => v.place) } : null;
  const firstDate = [all[0]?.date, allPlanDays[0]?.entry.date].filter(Boolean).sort()[0] || todayIso;
  const start = period === 'todo' ? dateOf(firstDate) : new Date(Number(period), 0, 1);
  const end = period !== 'todo' && Number(period) < today.getFullYear() ? new Date(Number(period), 11, 31) : today;
  const days = Math.max(1, Math.round((end - start) / 864e5) + 1);

  // Distancias
  const route = visits.filter(v => hasCoords(v.place)).filter((v, i, arr) => i === 0 || arr[i - 1].place.id !== v.place.id);
  const legs = [];
  for (let i = 1; i < route.length; i++) {
    const m = distanceM(route[i - 1].place, route[i].place);
    if (m > 50) legs.push({ from: route[i - 1].place, to: route[i].place, km: m / 1000 });
  }
  const totalKm = legs.reduce((s, l) => s + l.km, 0);
  const avgLeg = legs.length ? totalKm / legs.length : 0;
  const longest = [...legs].sort((a, b) => b.km - a.km)[0] || null;
  const located = placeStats.filter(e => hasCoords(e.place)).map(e => ({ place: e.place, solKm: distanceM(SOL, e.place) / 1000 }));
  const farthest = [...located].sort((a, b) => b.solKm - a.solKm)[0] || null;
  const farFromSol = located.filter(x => x.solKm > 5).length;

  // Personas (quién escribe las reseñas)
  const authors = countBy(reviews, r => who(r.createdBy));

  // Reservas: las visitas que se hicieron con reserva y las que quedan por venir
  const booked = visits.map(v => v.reviews.find(r => r.reserved)?.reserved).filter(Boolean);
  const resvTimes = countBy(booked, r => (r.time ? r.time.slice(0, 2) + ':00' : ''));
  const people = booked.map(r => Number(r.people)).filter(n => n > 0);
  const leads = booked.filter(r => r.at && r.date).map(r => Math.max(0, Math.round((dateOf(r.date) - dateOf(isoDay(r.at))) / 864e5)));
  const upcomingResv = places.filter(p => p.reservation?.date && p.reservation.date >= todayIso)
    .sort((a, b) => a.reservation.date.localeCompare(b.reservation.date));
  const usesResv = places.some(p => p.reservation?.date || (p.reviews || []).some(r => r.reserved));
  const showFuture = period === 'todo' || String(period) === String(today.getFullYear()); // «lo que viene», solo en el año actual
  const resv = {
    count: booked.length, share: pct(booked.length, visits.length), usesResv,
    topTime: resvTimes[0]?.[0] || '', avgPeople: people.length ? people.reduce((a, b) => a + b, 0) / people.length : 0,
    maxPeople: people.length ? Math.max(...people) : 0,
    avgLead: leads.length ? leads.reduce((a, b) => a + b, 0) / leads.length : null, maxLead: leads.length ? Math.max(...leads) : 0,
    upcoming: showFuture ? upcomingResv : [],
  };

  // Planes
  const perPlan = countBy(planDays, d => d.plan.id).map(([id, n]) => ({ plan: plans.find(x => x.id === id), count: n }));
  const planRated = planDays.filter(d => d.entry.rating);
  const bestDay = [...planRated].sort((a, b) => b.entry.rating - a.entry.rating || b.entry.date.localeCompare(a.entry.date))[0] || null;
  const planPlaces = countBy(planDays, d => (d.entry.place || '').trim());
  const planWeekend = pct(planDays.filter(d => [0, 5, 6].includes(dateOf(d.entry.date).getDay())).length, planDays.length);
  const nextPlans = (plans || []).flatMap(plan => (plan.entries || []).filter(e => ISO_RE.test(e.date || '') && e.date > todayIso).map(entry => ({ plan, entry })))
    .sort((a, b) => a.entry.date.localeCompare(b.entry.date));
  const planMonths = Array(12).fill(0);
  planDays.forEach(d => { planMonths[Number(d.entry.date.slice(5, 7)) - 1]++; });
  const plansInfo = {
    days: planDays.length, distinct: perPlan.length, top: perPlan.slice(0, 3), bestDay,
    avgRating: planRated.length ? planRated.reduce((t, d) => t + d.entry.rating, 0) / planRated.length : 0,
    places: planPlaces, photos: planDays.reduce((t, d) => t + (d.entry.photoIds?.length || 0), 0),
    withPlaces: planDays.filter(d => d.entry.placeIds?.length).length, weekendShare: planWeekend,
    topMonth: planDays.length ? planMonths.indexOf(Math.max(...planMonths)) : -1, next: showFuture ? nextPlans : [],
  };

  // Lista de pendientes
  const added = places.filter(p => p.createdAt && (period === 'todo' || isoDay(p.createdAt).startsWith(String(period)))).length;
  const pendingNow = places.filter(p => p.status === 'pendientes').length;

  const s = {
    period, label: period === 'todo' ? 'de siempre' : String(period), isCurrent: String(period) === String(today.getFullYear()),
    visits: visits.length, placesCount, newPlaces: newIds.size, returns, repeatPlaces, topPlace, days,
    reviewsCount: reviews.length, moments, momentShare, avgRating, ratedCount: rated.length, best, worst, againYes, fives,
    spentTotal, spentCount: spentList.length, priciest, avgPrice, pricedCount: priced.length,
    cuisines, kinds, areas, sweet,
    months, weekdays, topMonth, topWeekday, weekendShare, streak, busiest,
    first: visits[0], last: visits.at(-1),
    route, legs, totalKm, avgLeg, longest, farthest, farFromSol, locatedCount: located.length,
    authors, added, pendingNow, resv, plans: plansInfo,
  };
  s.archetypes = archetypes(s);
  return s;
}

// ---------- Personalidades ----------
/** Cada personalidad tiene una puntuación; la más alta es la «principal». */
function archetypes(s) {
  const out = [];
  const add = (score, emoji, name, phrase) => { if (score > 0) out.push({ score, emoji, name, phrase }); };
  const v = s.visits;
  const repShare = s.returns / v;
  const topCuisine = s.cuisines[0];

  // En Madrid: más de ~3 km de media entre sitios es cruzar la ciudad a menudo
  if (s.legs.length >= 2 && (s.avgLeg >= 3 || (s.totalKm >= 40 && s.avgLeg >= 2))) {
    add(0.5 + Math.min(s.avgLeg / 8, 0.6) + Math.min(s.totalKm / 100, 0.4), '🌍', 'Trotamundos',
      `${num(s.totalKm, 1)} km saltando de un sitio a otro. Para vosotros Madrid no tiene fronteras: de un extremo a otro sin pestañear.`);
  }
  if (s.legs.length >= 3 && s.avgLeg < 1.5) {
    add(0.7 + (1.5 - s.avgLeg) / 2, '🏡', 'Fieles al barrio',
      `De media, solo ${num(s.avgLeg, 1)} km entre un sitio y el siguiente. ¿Para qué ir lejos si lo bueno está a la vuelta de la esquina?`);
  }
  if (s.areas.length >= 6) {
    add(0.5 + Math.min(s.areas.length / 15, 0.6), '🧭', 'Callejeros',
      `Habéis comido en ${s.areas.length} barrios distintos. Os conocéis Madrid mejor que el Google Maps.`);
  }
  if (v >= 4 && repShare >= 0.35) {
    add(0.5 + repShare, '🔁', 'Fieles de toda la vida',
      `El ${pct(s.returns, v)}% de vuestras visitas fueron a sitios que ya conocíais. Cuando algo os gusta, no lo soltáis.`);
  }
  if (v >= 4 && repShare <= 0.15) {
    add(0.6 + Math.min(s.newPlaces / 25, 0.6), '🔭', 'Exploradores',
      `${pl(s.newPlaces, 'estreno', 'estrenos')} y casi ninguna repetición. Lo vuestro es probar, no volver.`);
  }
  const night = s.momentShare(['cena', 'coctel', 'copas']);
  if (s.reviewsCount >= 3 && night >= 50) add(night / 100 + 0.2, '🌙', 'Noctámbulos', `El ${night}% de vuestros planes fueron cenas, cócteles o copas. El sol, para otros.`);
  const morning = s.momentShare(['desayuno', 'brunch', 'cafe']);
  if (s.reviewsCount >= 3 && morning >= 35) add(morning / 100 + 0.35, '🌅', 'Madrugadores', `El ${morning}% de vuestros planes fueron desayunos, brunchs o cafés. A quien madruga, las tostadas le ayudan.`);
  const vermu = s.momentShare(['aperitivo']);
  if (s.reviewsCount >= 3 && vermu >= 30) add(vermu / 100 + 0.4, '🫒', 'Reyes del vermú', `El ${vermu}% de vuestras reseñas son de aperitivo. La hora del vermú es sagrada.`);
  if (s.reviewsCount >= 3 && s.sweet >= 25) add(s.sweet / 100 + 0.35, '🍰', 'Golosos', `Postres, pastelerías y helados: el ${s.sweet}% de lo vuestro es dulce. Siempre hay hueco para el postre.`);
  if (s.pricedCount >= 3 && s.avgPrice >= 2.6) add(0.4 + (s.avgPrice - 2.6), '🥂', 'Sibaritas', `Precio medio de ${'€'.repeat(Math.round(s.avgPrice))}. Os gusta daros un homenaje.`);
  if (s.pricedCount >= 4 && s.avgPrice <= 1.6) add(0.4 + (1.6 - s.avgPrice), '🪙', 'Cazachollos', `Precio medio de ${'€'.repeat(Math.max(1, Math.round(s.avgPrice)))}. Comer bien sin arruinarse es un arte, y lo domináis.`);
  if (s.cuisines.length >= 6) add(0.4 + Math.min(s.cuisines.length / 15, 0.6), '✈️', 'Paladar viajero', `${s.cuisines.length} tipos de cocina distintos. Habéis dado la vuelta al mundo sin salir de la M-30.`);
  if (topCuisine && s.placesCount >= 4 && topCuisine[1] / s.placesCount >= 0.5) {
    add(0.4 + topCuisine[1] / s.placesCount, '🎯', 'Monotemáticos', `${pct(topCuisine[1], s.placesCount)}% de cocina ${topCuisine[0].toLowerCase()}. Si no es eso, no es para vosotros.`);
  }
  if (s.ratedCount >= 4 && s.avgRating >= 4.4) add(0.4 + (s.avgRating - 4.4) * 2, '🥰', 'Fáciles de enamorar', `Nota media de ${num(s.avgRating, 1)} ★. Os gusta casi todo… o elegís de maravilla.`);
  if (s.ratedCount >= 4 && s.avgRating <= 3.3) add(0.4 + (3.3 - s.avgRating), '🧐', 'Críticos exigentes', `Nota media de ${num(s.avgRating, 1)} ★. Las cinco estrellas hay que ganárselas.`);
  if (v >= 4 && s.weekendShare >= 75) add(s.weekendShare / 100, '🎉', 'Planes de finde', `El ${s.weekendShare}% de las visitas, de viernes a domingo. Entre semana, táper.`);
  if (v >= 4 && s.weekendShare <= 40) add(0.6 + (40 - s.weekendShare) / 100, '📆', 'Los lunes también se sale', `El ${100 - s.weekendShare}% de las visitas, de lunes a jueves. Cualquier día es bueno.`);
  if (s.streak >= 3) add(0.3 + Math.min(s.streak / 10, 0.8), '🔥', 'Imparables', `${s.streak} semanas seguidas saliendo a comer o cenar fuera. Eso es constancia.`);
  if (s.busiest && s.busiest.count >= 3) add(0.6 + s.busiest.count / 10, '🏃', 'Ruteros', `El ${fmtDay(s.busiest.date)} encadenasteis ${s.busiest.count} sitios en un día. Ruta gastronómica en toda regla.`);
  if (s.pendingNow >= 15 && s.pendingNow >= 2 * s.placesCount) add(0.5, '📚', 'Coleccionistas', `${s.pendingNow} sitios esperando en Pendientes. Más ganas que estómago.`);

  // Reservas
  const r = s.resv;
  if (r.count >= 3 && (r.share >= 40 || (r.avgLead ?? 0) >= 7)) {
    add(0.4 + r.share / 100 + Math.min((r.avgLead || 0) / 30, 0.4), '📅', 'Previsores', (r.avgLead ?? 0) >= 2
      ? `Reserváis con ${num(r.avgLead)} días de antelación de media. Quedarse sin mesa no entra en vuestros planes.`
      : `El ${r.share}% de las visitas, con mesa reservada. Quedarse sin sitio no entra en vuestros planes.`);
  }
  // Solo si ya usáis las reservas (las visitas de antes de que existieran no cuentan como «sin reserva»)
  if (r.usesResv && v >= 6 && r.share <= 10) add(0.55, '🍀', 'Improvisadores', `${r.count ? `Solo ${pl(r.count, 'reserva', 'reservas')}` : 'Ni una reserva'} en ${v} visitas. Lo vuestro es llegar y que haya mesa.`);
  if (r.count >= 2 && r.avgPeople >= 4) add(0.4 + Math.min((r.avgPeople - 4) / 6, 0.5), '👥', 'Mesa grande', `Mesa para ${num(r.avgPeople)} de media. Cuantos más, mejor.`);

  // Planes
  const pd = s.plans;
  if (pd.days >= 8) add(0.4 + Math.min(pd.days / 30, 0.8), '🗓️', 'Agenda llena', `${pd.days} días de planes, además de comer fuera. ¿Cuándo descansáis?`);
  if (pd.distinct >= 4) add(0.4 + Math.min(pd.distinct / 10, 0.6), '🎒', 'Todoterreno', `${pd.distinct} planes distintos: ${pd.top.map(t => planName(t.plan)).join(', ')}… No hay plan que se os resista.`);
  const tp = pd.top[0];
  if (tp && tp.count >= 4 && tp.count / pd.days >= 0.5) {
    add(0.35 + Math.min(tp.count / 20, 0.5), tp.plan?.emoji || '📋', `Fans de «${tp.plan?.title || 'su plan'}»`, `${tp.count} veces${s.period === 'todo' ? '' : ` en ${s.label}`}. Si funciona, ¿para qué cambiar?`);
  }
  if (!v && pd.days && !out.length) add(0.1, '🧩', 'Hacedores de planes', `${pl(pd.days, 'día', 'días')} de planes. Ahora solo falta llenar la lista de sitios.`);

  out.sort((a, b) => b.score - a.score);
  if (!out.length) out.push({ score: 0, emoji: '🌱', name: 'Aprendices de gourmet', phrase: 'Acabáis de empezar, pero ya se os ve el gusto. El año que viene, más.' });
  return out;
}

// ---------- Frases ----------
function frequencyLine(s) {
  const every = s.days / s.visits;
  if (s.visits === 1) return 'Uno, pero bien escogido.';
  if (every <= 4) return `Una visita cada ${num(every, 1)} días. Esto ya no es un hobby, es un estilo de vida.`;
  if (every <= 8) return `Prácticamente un plan por semana. Vuestra cocina os echa de menos.`;
  if (every <= 20) return `Una salida cada ${Math.round(every)} días, más o menos. Ritmo de crucero.`;
  if (every <= 45) return `Más o menos una vez al mes. Pocos, pero escogidos con cariño.`;
  return 'Pocos y bien elegidos. Calidad antes que cantidad.';
}

function kmCompare(km) {
  if (km < 0.5) return '';
  if (km < 7) return `Como recorrer la Gran Vía de punta a punta ${num(km / 1.3, 1)} veces.`;
  if (km < 32.5) return `Como bajar la Castellana entera ${num(km / 6, 1)} veces.`;
  if (km < 70) return `Eso es dar ${num(km / 32.5, 1)} vueltas completas a la M-30.`;
  if (km < 180) return `Con eso os plantáis en Toledo (y casi volvéis) a por mazapán.`;
  if (km < 355) return `Como ir ${num(km / 90, 1)} veces a Segovia a por cochinillo.`;
  return `Más que de Madrid a Valencia. Ya puestos, una paella.`;
}

function legLine(avg) {
  if (avg < 1) return `Todo a tiro de piedra: de media, ${num(avg, 1)} km entre un sitio y el siguiente.`;
  if (avg < 3) return `Sin miedo al metro: ${num(avg, 1)} km de media entre sitio y sitio.`;
  if (avg < 6) return `Cruzando Madrid de lado a lado: ${num(avg, 1)} km de media entre sitios.`;
  return `Ni la EMT os sigue el ritmo: ${num(avg, 1)} km de media entre sitios.`;
}

function visitsLine(s) {
  if (s.visits >= 80) return 'Madrid tendría que daros las llaves de la ciudad.';
  if (s.visits >= 40) return 'Vuestro banco ya sabe vuestras preferencias.';
  if (s.visits >= 15) return 'Nada mal para empezar la cuenta.';
  return 'Un buen comienzo.';
}

// ---------- Dibujos ----------
/** Mini mapa con el recorrido entre sitios (proyección plana, suficiente para una ciudad). */
function routeSvg(route) {
  const pts = route.map(v => v.place);
  if (pts.length < 2) return '';
  const k = Math.cos((pts.reduce((s, p) => s + p.lat, 0) / pts.length) * Math.PI / 180);
  const xy = (p) => [p.lon * k, -p.lat];
  const all = [...pts.map(xy), xy(SOL)];
  const xs = all.map(a => a[0]), ys = all.map(a => a[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 300, H = 210, pad = 14;
  const sc = Math.min((W - 2 * pad) / (maxX - minX || 1e-6), (H - 2 * pad) / (maxY - minY || 1e-6));
  const ox = (W - (maxX - minX) * sc) / 2, oy = (H - (maxY - minY) * sc) / 2;
  const P = (p) => { const [x, y] = xy(p); return [((x - minX) * sc + ox).toFixed(1), ((y - minY) * sc + oy).toFixed(1)]; };
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${P(p).join(' ')}`).join(' ');
  const uniq = [...new Map(pts.map(p => [p.id, p])).values()];
  const [sx, sy] = P(SOL);
  return `<svg class="w-route" viewBox="0 0 ${W} ${H}" role="img" aria-label="Recorrido entre los sitios visitados">
    <path d="${d}" class="w-route-line" pathLength="1"/>
    ${uniq.map(p => { const [x, y] = P(p); return `<circle cx="${x}" cy="${y}" r="4"/>`; }).join('')}
    <text x="${sx}" y="${sy}" class="w-sol" text-anchor="middle" dominant-baseline="central">✦</text>
  </svg><p class="w-foot">✦ Puerta del Sol</p>`;
}

function monthBars(months, top) {
  const max = Math.max(...months, 1);
  return `<div class="w-bars" aria-hidden="true">${months.map((c, i) => `
    <div class="w-bar ${i === top ? 'top' : ''}"><span style="--h:${(c / max).toFixed(3)}">${c || ''}</span><i>${MONTHS_SHORT[i]}</i></div>`).join('')}</div>`;
}

const imgTag = (p, cls = 'w-img') => (placeImg(p) ? `<img class="${cls}" src="${esc(placeImg(p))}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '');

// ---------- Diapositivas ----------
/** Lista de diapositivas { theme, html } según los datos que haya. */
export function buildSlides(s, { categories = {}, kindEmoji = {} } = {}) {
  const slides = [];
  const add = (theme, html) => slides.push({ theme, html });
  const year = s.period === 'todo' ? 'todo este tiempo' : s.label;
  const main = s.archetypes[0];

  add('w-t-coral', `
    <p class="w-kicker">Mis Sitios · Wrapped</p>
    <h1 class="w-huge">${s.period === 'todo' ? 'Vuestra historia' : `Vuestro ${esc(s.label)}`}<br>en sitios</h1>
    <p class="w-lead">${s.isCurrent ? 'El año aún no ha terminado, pero ya da para mucho.' : 'Coged sitio, que empieza el repaso.'} 🍴</p>
    <p class="w-foot">Toca para avanzar →</p>`);

  if (s.visits) add('w-t-purple', `
    <p class="w-kicker">${s.period === 'todo' ? 'En total' : `En ${esc(s.label)}`} habéis salido</p>
    <p class="w-num">${num(s.visits)}</p>
    <p class="w-big">${s.visits === 1 ? 'vez' : 'veces'}</p>
    <p class="w-lead">${esc(visitsLine(s))} ${pl(s.placesCount, 'sitio distinto', 'sitios distintos')}, y ${s.newPlaces === s.placesCount ? 'todos' : s.newPlaces} ${s.newPlaces === 1 ? 'era nuevo' : 'eran nuevos'} para vosotros.</p>
    <p class="w-sub">${esc(frequencyLine(s))}</p>`);

  if (s.visits) {
    const firstLine = s.first ? `Abristeis ${s.period === 'todo' ? 'la cuenta' : 'el año'} en <b>${esc(s.first.place.name)}</b> (${esc(fmtDay(s.first.date))}).` : '';
    const extra = [];
    if (s.visits >= 3) extra.push(`Vuestro día favorito: los <b>${WEEKDAYS[s.topWeekday]}</b>.`);
    if (s.streak >= 2) extra.push(`Racha más larga: <b>${s.streak} semanas seguidas</b> saliendo.`);
    if (s.busiest) extra.push(`El día más intenso fue el ${esc(fmtDay(s.busiest.date))}: <b>${s.busiest.count} sitios</b> en un día.`);
    add('w-t-blue', `
      <p class="w-kicker">El calendario</p>
      <h2 class="w-title">Vuestro mes más glotón fue <span class="w-hl">${MONTHS[s.topMonth]}</span></h2>
      ${monthBars(s.months, s.topMonth)}
      <p class="w-sub">${firstLine}</p>
      ${extra.map(x => `<p class="w-sub">${x}</p>`).join('')}`);
  }

  if (s.legs.length) {
    add('w-t-green', `
      <p class="w-kicker">De sitio en sitio habéis recorrido</p>
      <p class="w-num">${num(s.totalKm, s.totalKm < 100 ? 1 : 0)}<small> km</small></p>
      <p class="w-lead">${esc(kmCompare(s.totalKm))}</p>
      ${routeSvg(s.route)}
      <p class="w-sub">${esc(legLine(s.avgLeg))}</p>`);
    const bits = [];
    if (s.longest && s.legs.length > 1) bits.push(`El salto más largo: de <b>${esc(s.longest.from.name)}</b> a <b>${esc(s.longest.to.name)}</b>, ${num(s.longest.km, 1)} km.`);
    if (s.farthest && s.farthest.solKm >= 1) bits.push(`El más lejano de la Puerta del Sol: <b>${esc(s.farthest.place.name)}</b>, a ${num(s.farthest.solKm, 1)} km.`);
    if (s.farFromSol) bits.push(`${pl(s.farFromSol, 'sitio', 'sitios')} a más de 5 km del centro.`);
    if (s.areas.length) bits.push(`${pl(s.areas.length, 'barrio', 'barrios')} distintos. El que más pisasteis: <b>${esc(s.areas[0][0])}</b>.`);
    if (bits.length) {
      add('w-t-teal', `
        <p class="w-kicker">Madrid, a vuestros pies</p>
        <h2 class="w-title">${s.areas.length >= 6 ? 'Os conocéis la ciudad de memoria' : s.avgLeg < 1.5 ? 'Lo vuestro es el barrio' : 'Siempre en movimiento'}</h2>
        <ul class="w-list">${bits.map(b => `<li>${b}</li>`).join('')}</ul>`);
    }
  }

  if (s.topPlace && s.topPlace.visits > 1) {
    const p = s.topPlace.place;
    add('w-t-pink', `
      <p class="w-kicker">Vuestro sitio de confianza</p>
      ${imgTag(p)}
      <h2 class="w-title">${kindEmoji[p.kind] || '📍'} ${esc(p.name)}</h2>
      <p class="w-lead">${pl(s.topPlace.visits, 'visita', 'visitas')}${s.period === 'todo' ? '' : ` en ${esc(s.label)}`}. Ya casi os ponen la mesa sin preguntar.</p>
      <div class="w-split"><span style="--w:${pct(s.visits - s.returns, s.visits)}%">${pl(s.visits - s.returns, 'estreno', 'estrenos')}</span><span>${pl(s.returns, 'repetición', 'repeticiones')}</span></div>
      <p class="w-sub">Repetisteis en ${pl(s.repeatPlaces, 'sitio', 'sitios')} de ${s.placesCount}.</p>`);
  } else if (s.visits >= 2) {
    add('w-t-pink', `
      <p class="w-kicker">¿Repetir? ¿Eso qué es?</p>
      <p class="w-num">${num(s.placesCount)}</p>
      <p class="w-big">sitios, ${s.returns ? `y solo ${pl(s.returns, 'repetición', 'repeticiones')}` : 'ni una repetición'}</p>
      <p class="w-lead">Cada salida, un sitio distinto. La lista de Pendientes os lo agradece.</p>`);
  }

  if (s.cuisines.length || s.moments.length) {
    const top = s.cuisines.slice(0, 5);
    const m = s.moments[0];
    add('w-t-gold', `
      <p class="w-kicker">Lo que más os ha gustado comer</p>
      ${top.length ? `<ol class="w-top">${top.map(([c, n]) => `<li><b>${esc(c)}</b><span>${pl(n, 'sitio', 'sitios')}</span></li>`).join('')}</ol>` : ''}
      ${s.cuisines.length > 1 ? `<p class="w-sub">${s.cuisines.length} tipos de cocina en total.</p>` : ''}
      ${m ? `<p class="w-lead">Vuestro momento favorito: ${categories[m[0]]?.[1] || ''} <b>${MOMENT_TXT[m[0]] || esc(m[0])}</b> (${pct(m[1], s.moments.reduce((t, [, c]) => t + c, 0))}% de las reseñas).</p>` : ''}`);
  }

  if (s.best) {
    const p = s.best.place;
    add('w-t-dark', `
      <p class="w-kicker">El sitio del año</p>
      ${imgTag(p)}
      <h2 class="w-title">${esc(p.name)}</h2>
      <p class="w-stars">${'★'.repeat(Math.round(s.best.avg))}${'☆'.repeat(5 - Math.round(s.best.avg))}</p>
      <p class="w-lead">Nota media de todas vuestras reseñas: <b>${num(s.avgRating, 1)}&nbsp;★</b>${s.fives ? `, con ${pl(s.fives, 'reseña', 'reseñas')} de cinco estrellas` : ''}.</p>
      ${s.againYes ? `<p class="w-sub">Volveríais a ${pl(s.againYes, 'sitio', 'sitios')}.</p>` : ''}
      ${s.worst ? `<p class="w-sub">Y la decepción: ${esc(s.worst.place.name)} (${num(s.worst.avg, 1)} ★). No se puede acertar siempre.</p>` : ''}`);
  }

  const r = s.resv;
  if (r.count || r.upcoming.length) {
    const bits = [];
    if (r.topTime) bits.push(`Vuestra hora favorita: las <b>${esc(r.topTime)}</b>.`);
    if (r.avgPeople) bits.push(`Mesa para <b>${num(r.avgPeople, 1)}</b> de media${r.maxPeople > r.avgPeople ? ` (la más grande, para ${r.maxPeople})` : ''}.`);
    if (r.avgLead !== null) bits.push(r.avgLead < 1 ? 'Casi siempre reserváis el mismo día. Sin agobios.' : `Reserváis con <b>${num(r.avgLead)} ${Math.round(r.avgLead) === 1 ? 'día' : 'días'}</b> de antelación de media${r.maxLead >= 14 ? ` (una vez, ¡con ${r.maxLead}!)` : ''}.`);
    if (r.upcoming.length) bits.push(`Y ya tenéis ${pl(r.upcoming.length, 'reserva', 'reservas')} a la vista: ${r.upcoming.slice(0, 3).map(p => `<b>${esc(p.name)}</b> (${esc(fmtDay(p.reservation.date))})`).join(', ')}${r.upcoming.length > 3 ? '…' : '.'}`);
    add('w-t-blue', r.count ? `
      <p class="w-kicker">Mesa reservada</p>
      <p class="w-num">${num(r.count)}</p>
      <p class="w-big">${r.count === 1 ? 'visita' : 'visitas'} con reserva</p>
      <p class="w-lead">El ${r.share}% de vuestras salidas. ${r.share >= 50 ? 'Lo vuestro es ir a tiro hecho.' : 'El resto, a la aventura.'}</p>
      <ul class="w-list">${bits.map(b => `<li>${b}</li>`).join('')}</ul>` : `
      <p class="w-kicker">Lo que viene</p>
      <h2 class="w-title">Ya tenéis mesa</h2>
      <ul class="w-list">${bits.map(b => `<li>${b}</li>`).join('')}</ul>`);
  }

  if (s.spentCount) {
    const avg = s.spentTotal / s.spentCount;
    add('w-t-green2', `
      <p class="w-kicker">Lo que os habéis dejado (al menos lo apuntado)</p>
      <p class="w-num">${num(s.spentTotal)}<small> €</small></p>
      <p class="w-lead">${num(avg)} € de media por reseña. ${avg >= 60 ? 'Bien invertidos, seguro.' : avg >= 25 ? 'Un precio muy razonable para ser felices.' : 'Comer bien no tiene por qué ser caro.'}</p>
      ${s.priciest && s.priciest.s ? `<p class="w-sub">El homenaje: <b>${esc(s.priciest.v.place.name)}</b>, ${num(s.priciest.s)} €.</p>` : ''}`);
  }

  const pd = s.plans;
  if (pd.days) {
    const bits = [];
    if (pd.distinct > 1) bits.push(`${pl(pd.distinct, 'plan distinto', 'planes distintos')}${pd.topMonth >= 0 ? `; el mes con más planes, <b>${MONTHS[pd.topMonth]}</b>` : ''}.`);
    if (pd.bestDay) bits.push(`El mejor día: ${esc(planName(pd.bestDay.plan))}${pd.bestDay.entry.place ? ` en <b>${esc(pd.bestDay.entry.place)}</b>` : ''}, el ${esc(fmtDay(pd.bestDay.entry.date))} (${'★'.repeat(pd.bestDay.entry.rating)}).`);
    if (pd.places.length > 1) bits.push(`Habéis estado en ${pl(pd.places.length, 'lugar', 'lugares')}: ${pd.places.slice(0, 3).map(([x]) => esc(x)).join(', ')}${pd.places.length > 3 ? '…' : '.'}`);
    if (pd.withPlaces) bits.push(`${pl(pd.withPlaces, 'día acabó', 'días acabaron')} en un sitio de la lista.`);
    if (pd.photos) bits.push(`${pl(pd.photos, 'foto', 'fotos')} para el recuerdo.`);
    if (pd.next.length) bits.push(`Próximo plan: ${esc(planName(pd.next[0].plan))}, el ${esc(fmtDay(pd.next[0].entry.date))}.`);
    add('w-t-teal', `
      <p class="w-kicker">Más allá de la mesa</p>
      <p class="w-num">${num(pd.days)}</p>
      <p class="w-big">${pd.days === 1 ? 'día' : 'días'} de planes</p>
      ${pd.top.length ? `<ol class="w-top">${pd.top.map(t => `<li><b>${esc(planName(t.plan))}</b><span>${pl(t.count, 'vez', 'veces')}</span></li>`).join('')}</ol>` : ''}
      ${bits.map(b => `<p class="w-sub">${b}</p>`).join('')}`);
  }

  if (s.authors.length >= 2) {
    const [name, n] = s.authors[0];
    add('w-t-purple', `
      <p class="w-kicker">La pluma oficial</p>
      <h2 class="w-title">${esc(name)}</h2>
      <p class="w-lead">Escribió el <b>${pct(n, s.reviewsCount)}%</b> de las reseñas (${n} de ${s.reviewsCount}).</p>
      <p class="w-sub">${s.authors.slice(1).map(([a, c]) => `${esc(a)}: ${c}`).join(' · ')}</p>`);
  }

  add('w-t-coral', `
    <p class="w-kicker">Vuestra personalidad${s.visits ? ' gastronómica' : ''}</p>
    <p class="w-emoji">${main.emoji}</p>
    <h1 class="w-huge">${esc(main.name)}</h1>
    <p class="w-lead">${esc(main.phrase)}</p>
    ${s.archetypes.length > 1 ? `<p class="w-sub">También sois: ${s.archetypes.slice(1, 4).map(a => `${a.emoji} ${esc(a.name)}`).join(' · ')}</p>` : ''}`);

  add('w-t-dark', `
    <div class="w-summary">
      <p class="w-kicker">Mis Sitios · ${esc(year)}</p>
      <div class="w-sum-head"><span class="w-emoji-sm">${main.emoji}</span><b>${esc(main.name)}</b></div>
      <dl>${summaryTiles(s).slice(0, 4).map(([n, l]) => `<div><dt>${esc(l)}</dt><dd>${n}</dd></div>`).join('')}</dl>
      ${s.best ? `<p><span>El mejor</span>${esc(s.best.place.name)}</p>` : ''}
      ${s.topPlace?.visits > 1 ? `<p><span>De confianza</span>${esc(s.topPlace.place.name)}</p>` : ''}
      ${s.cuisines[0] ? `<p><span>Cocina top</span>${esc(s.cuisines[0][0])}</p>` : ''}
      ${s.plans.top[0] ? `<p><span>Plan top</span>${esc(planName(s.plans.top[0].plan))}</p>` : ''}
    </div>
    <div class="row w-actions">
      <button class="btn btn-primary" type="button" data-action="wrapped-share">Compartir</button>
      <button class="btn" type="button" data-wrestart>Ver otra vez</button>
    </div>`);

  return slides;
}

/** Cifras principales [valor, etiqueta] (resumen final y pestaña). */
function summaryTiles(s) {
  const t = [];
  if (s.visits) t.push([num(s.visits), s.visits === 1 ? 'Visita' : 'Visitas'], [num(s.placesCount), s.placesCount === 1 ? 'Sitio' : 'Sitios']);
  if (s.legs.length) t.push([`${num(s.totalKm, s.totalKm < 100 ? 1 : 0)} km`, 'Recorridos']);
  if (s.plans.days) t.push([num(s.plans.days), s.plans.days === 1 ? 'Día de plan' : 'Días de planes']);
  if (s.visits) t.push([num(s.newPlaces), s.newPlaces === 1 ? 'Nuevo' : 'Nuevos']);
  if (s.resv.count) t.push([num(s.resv.count), s.resv.count === 1 ? 'Reserva' : 'Reservas']);
  return t;
}

/** Texto para compartir. */
export function shareText(s) {
  const main = s.archetypes[0];
  const lines = [`🍽️ Nuestro Wrapped ${s.period === 'todo' ? 'de siempre' : s.label} en Mis Sitios`];
  if (s.visits) lines.push(`• ${pl(s.visits, 'visita', 'visitas')} a ${pl(s.placesCount, 'sitio', 'sitios')} (${s.newPlaces} nuevos)`);
  if (s.legs.length) lines.push(`• ${num(s.totalKm, 1)} km de sitio en sitio por Madrid`);
  if (s.topPlace?.visits > 1) lines.push(`• Sitio de confianza: ${s.topPlace.place.name} (${s.topPlace.visits} visitas)`);
  if (s.best) lines.push(`• El mejor: ${s.best.place.name} (${num(s.best.avg, 1)} ★)`);
  if (s.cuisines[0]) lines.push(`• Cocina favorita: ${s.cuisines[0][0]}`);
  if (s.resv.count) lines.push(`• ${pl(s.resv.count, 'visita', 'visitas')} con reserva`);
  if (s.plans.days) lines.push(`• ${pl(s.plans.days, 'día', 'días')} de planes${s.plans.top[0] ? ` (el favorito: ${planName(s.plans.top[0].plan)})` : ''}`);
  lines.push(`• Personalidad: ${main.emoji} ${main.name}`);
  return lines.join('\n');
}

/** Resumen para la pestaña (sin abrir las diapositivas). */
export function previewHtml(s) {
  const main = s.archetypes[0];
  const tile = (n, l) => `<div class="w-tile"><b>${n}</b><span>${l}</span></div>`;
  return `
    <div class="w-hero">
      <p class="w-kicker">${s.period === 'todo' ? 'Vuestra historia' : `Vuestro ${esc(s.label)}`}</p>
      <div class="w-hero-main"><span class="w-emoji-sm">${main.emoji}</span><div><strong>${esc(main.name)}</strong><p>${esc(main.phrase)}</p></div></div>
      <button class="btn w-play" type="button" data-action="wrapped-open">▶ Ver vuestro Wrapped</button>
    </div>
    ${(() => {
      const t = summaryTiles(s);
      const cols = t.length === 4 ? 4 : t.length >= 5 ? 3 : t.length; // 6 → 3 + 3, 4 → una fila (2 + 2 en móvil)
      return `<div class="w-tiles ${t.length === 4 ? 'four' : ''}" style="--n:${cols}">${t.map(([n, l]) => tile(n, l.toLowerCase())).join('')}</div>`;
    })()}
    ${s.archetypes.length > 1 ? `<div class="panel"><h2>También sois…</h2><ul class="w-badges">${s.archetypes.slice(1, 6).map(a => `<li><span>${a.emoji}</span><div><strong>${esc(a.name)}</strong><p class="muted small">${esc(a.phrase)}</p></div></li>`).join('')}</ul></div>` : ''}`;
}

// ---------- Reproductor (pantalla completa, tipo «stories») ----------
let player = null;

export function openStory(slides) {
  const dlg = document.getElementById('wrapped');
  dlg.innerHTML = `<div class="w-frame">
    <div class="w-progress">${slides.map(() => '<i><b></b></i>').join('')}</div>
    <button class="w-close" type="button" aria-label="Cerrar" data-close>×</button>
    <div class="w-stage"></div>
    <button class="w-arrow w-prev" type="button" aria-label="Anterior" data-wnav="-1">‹</button>
    <button class="w-arrow w-next" type="button" aria-label="Siguiente" data-wnav="1">›</button>
  </div>`;
  if (!dlg.dataset.bound) bindPlayer(dlg);
  player = { dlg, slides, i: 0, elapsed: 0, last: 0, held: false, pressAt: 0, raf: 0 };
  if (!dlg.open) dlg.showModal();
  show(0);
}

function show(i) {
  const p = player;
  p.i = Math.max(0, Math.min(i, p.slides.length - 1));
  p.elapsed = 0;
  p.last = performance.now();
  const sl = p.slides[p.i];
  p.dlg.querySelector('.w-stage').innerHTML = `<section class="w-slide ${sl.theme}" aria-roledescription="diapositiva" aria-label="${p.i + 1} de ${p.slides.length}"><div class="w-in">${sl.html}</div></section>`;
  p.dlg.querySelectorAll('.w-progress b').forEach((b, k) => { b.style.width = k < p.i ? '100%' : '0%'; });
  p.dlg.querySelector('.w-prev').hidden = p.i === 0;
  p.dlg.querySelector('.w-next').hidden = p.i === p.slides.length - 1;
  cancelAnimationFrame(p.raf);
  p.raf = requestAnimationFrame(tick);
}

function tick(now) {
  const p = player;
  if (!p || !p.dlg.open) return;
  if (!p.held && !document.hidden) p.elapsed += now - p.last;
  p.last = now;
  const bar = p.dlg.querySelectorAll('.w-progress b')[p.i];
  const last = p.i === p.slides.length - 1;
  const f = last ? 1 : Math.min(1, p.elapsed / SLIDE_MS);
  if (bar) bar.style.width = `${f * 100}%`;
  if (!last && f >= 1) { show(p.i + 1); return; }
  if (!last) p.raf = requestAnimationFrame(tick);
}

function bindPlayer(dlg) {
  dlg.dataset.bound = '1';
  dlg.addEventListener('pointerdown', e => {
    if (!player || e.target.closest('button, a')) return;
    player.held = true;
    player.pressAt = performance.now();
  });
  const release = () => { if (player) player.held = false; };
  dlg.addEventListener('pointerup', release);
  dlg.addEventListener('pointercancel', release);
  dlg.addEventListener('click', e => {
    if (!player) return;
    const nav = e.target.closest('[data-wnav]');
    if (nav) { show(player.i + Number(nav.dataset.wnav)); return; }
    if (e.target.closest('[data-wrestart]')) { show(0); return; }
    if (e.target.closest('button, a')) return;
    if (performance.now() - player.pressAt > 350) return; // mantener pulsado = pausa, no avanza
    const r = dlg.querySelector('.w-frame').getBoundingClientRect();
    show(player.i + (e.clientX - r.left < r.width * 0.3 ? -1 : 1));
  });
  dlg.addEventListener('keydown', e => {
    if (!player) return;
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); show(player.i + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); show(player.i - 1); }
  });
  dlg.addEventListener('close', () => { if (player) cancelAnimationFrame(player.raf); player = null; dlg.innerHTML = ''; });
}
