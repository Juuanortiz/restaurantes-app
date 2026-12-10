// Recordatorios de reservas. Script clásico compartido por la página (import './remind-core.js')
// y el service worker (importScripts), que lo usa con la app cerrada (Periodic Background Sync).
// Las reservas y los avisos ya enviados se guardan en la Cache Storage, que ven los dos.
(function (g) {
  const CACHE = 'ms-data';
  const KEY = new URL('ms-reminders.json', g.registration ? g.registration.scope : g.location.href).href;
  const H = 3600e3;
  const MAX_AGE = 3 * 24 * H; // después de 3 días ya no se recuerda nada

  const toTime = (date, time) => {
    const [y, m, d] = date.split('-').map(Number);
    const [hh, mm] = (time || '00:00').split(':').map(Number);
    return new Date(y, m - 1, d, hh || 0, mm || 0).getTime();
  };

  async function load() {
    try {
      const r = await (await caches.open(CACHE)).match(KEY);
      if (r) return await r.json();
    } catch { /* sin caché */ }
    return { on: false, items: [], sent: {} };
  }

  async function save(data) {
    try {
      await (await caches.open(CACHE)).put(KEY, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } }));
    } catch { /* sin caché */ }
  }

  const people = (it) => (it.people ? ` · ${it.people} ${it.people === 1 ? 'persona' : 'personas'}` : '');

  /** Ventanas de aviso de una reserva: el mismo día, justo antes y después (para la reseña). */
  function windows(it, now) {
    const start = toTime(it.date, it.time);
    const day = toTime(it.date, '00:00');
    if (it.time) {
      const mins = Math.max(0, Math.round((start - now) / 60e3));
      // «¿Qué tal?» 2 h y media después; si cae de madrugada, a las 10:00
      const after = new Date(start + 2.5 * H);
      if (after.getHours() < 10 && after.getTime() - day >= 24 * H) after.setHours(10, 0, 0, 0);
      return [
        { kind: 'day', from: Math.min(day + 10 * H, start - 3 * H), until: start - H,
          title: `Hoy tenéis reserva en ${it.name}`, body: `A las ${it.time}${people(it)}` },
        { kind: 'soon', from: start - H, until: start + H / 2,
          title: mins ? `En ${mins} min: ${it.name}` : `Es la hora: ${it.name}`, body: `Reserva a las ${it.time}${people(it)}` },
        { kind: 'after', from: after.getTime(), until: start + MAX_AGE,
          title: `¿Qué tal en ${it.name}?`, body: 'Escribid la reseña: la fecha ya está puesta.' },
      ];
    }
    return [
      { kind: 'day', from: day + 10 * H, until: day + 24 * H,
        title: `Hoy tenéis reserva en ${it.name}`, body: people(it).slice(3) || 'Que aproveche' },
      { kind: 'after', from: day + 34 * H, until: day + MAX_AGE,
        title: `¿Qué tal en ${it.name}?`, body: 'Escribid la reseña: la fecha ya está puesta.' },
    ];
  }

  const keyOf = (it, kind) => `${it.id}|${it.date}|${it.time || ''}|${kind}`;

  const api = {
    /** Guarda las reservas actuales (id, name, date, time, people) y si los recordatorios están activados. */
    async setItems(items, on) {
      const data = await load();
      data.items = items;
      data.on = !!on;
      const valid = new Set(items.flatMap(it => ['day', 'soon', 'after'].map(k => keyOf(it, k))));
      for (const k of Object.keys(data.sent)) if (!valid.has(k)) delete data.sent[k];
      await save(data);
    },

    /** Envía los avisos que tocan ahora con `show(n)`. Si se han pasado varios, solo el más reciente. */
    async check(show, now = Date.now()) {
      const data = await load();
      if (!data.on || !data.items.length) return 0;
      let n = 0;
      for (const it of data.items) {
        const ws = windows(it, now).filter(w => w.from <= now && !data.sent[keyOf(it, w.kind)]);
        if (!ws.length) continue;
        ws.forEach(w => { data.sent[keyOf(it, w.kind)] = now; });
        const w = ws[ws.length - 1];
        if (now >= w.until) continue; // ya ha pasado
        await save(data); // antes de mostrar, para no repetirlo si la página y el service worker coinciden
        try { await show({ title: w.title, body: w.body, tag: `resv-${it.id}`, placeId: it.id, kind: w.kind }); n++; } catch { /* nada */ }
      }
      await save(data);
      return n;
    },
  };

  g.MSRemind = api;
})(self);
