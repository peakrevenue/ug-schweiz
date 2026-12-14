// Terminbuchung auf /beratungstermin über die Calendly Scheduling API (übernommen von manjapartners.com). Die Seite fragt hier freie Zeiten ab und bucht;
// der Calendly-Token bleibt auf dem Server. Calendly verschickt Bestätigung, Kalendereinladung und Erinnerungen so,
// als wäre über die Calendly-Seite gebucht worden.
//
// Umgebungsvariablen in Netlify (Project configuration > Environment variables):
//   CALENDLY_TOKEN       Personal Access Token aus Calendly (Profilmenü > Developer > Personal access tokens), Pflicht.
//                        Scopes: users:read, event_types:read, availability:read, scheduled_events:write
//   CALENDLY_EVENT_TYPE  optional, ersetzt TERMINTYP unten (Buchungslink, Kurzname oder API-URI des Termintyps)
//
// GET  /api/termin?from=ISO&to=ISO   freie Zeiten (höchstens 62 Tage, abgefragt in Schritten von 7 Tagen) und die
//                                    Formularfelder, die der Termintyp verlangt
// POST /api/termin                   Buchung: { start_time, first_name, last_name, email, company?, phone?, message?, timezone? }

// Termintyp, den die Website bucht: der öffentliche Link aus Calendly, z. B. https://calendly.com/name/beratungstermin.
// Leer: der erste aktive Termintyp des Token-Inhabers (alphabetisch). CALENDLY_EVENT_TYPE in Netlify hat Vorrang.
const TERMINTYP = '';

const API = 'https://api.calendly.com';
const DAY = 864e5;
let cache = null;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

const cal = async (path, init = {}) => {
  const r = await fetch(API + path, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.CALENDLY_TOKEN}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.message || body.title || `Calendly ${r.status}`), { status: r.status, details: body.details || body.required_scopes });
  return body;
};

const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const plain = (s) => String(s || '').trim().split(/[?#]/)[0].replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();

// Termintyp einmal laden und zehn Minuten merken
const eventType = async () => {
  if (cache && Date.now() - cache.at < 10 * 60e3) return cache.et;
  const want = String(process.env.CALENDLY_EVENT_TYPE || TERMINTYP).trim();
  let et;
  if (/^https:\/\/api\.calendly\.com\/event_types\/[^/?#]+$/i.test(want)) {
    et = (await cal('/event_types/' + want.split('/').pop())).resource;
  } else {
    const link = plain(want), slug = link.split('/').pop();
    const hit = (list) => (link ? list.find((e) => plain(e.scheduling_url) === link || (e.slug || '').toLowerCase() === slug) : list[0]);
    const list = async (q) => (await cal('/event_types?active=true&count=100&' + q)).collection || [];
    const me = (await cal('/users/me')).resource;
    et = hit(await list('user=' + encodeURIComponent(me.uri)));
    // Gehört der Termintyp einer anderen Person derselben Organisation (Token eines Admins), dort weitersuchen
    if (!et && link && me.current_organization) et = hit(await list('organization=' + encodeURIComponent(me.current_organization)).catch(() => []));
  }
  if (!et) throw Object.assign(new Error('Termintyp nicht gefunden: ' + (want || 'kein aktiver')), { status: 500 });
  cache = { at: Date.now(), et };
  return et;
};

// Zusatzfragen des Termintyps den Formularfeldern zuordnen: Telefon, Unternehmen und die erste weitere Textfrage für
// „Worum geht es?“. Auswahlfragen kann die Website nicht beantworten.
const questions = (et) => {
  let msg = false;
  return (et.custom_questions || []).filter((q) => q.enabled).map((q) => {
    const n = (q.name || '').toLowerCase(), text = q.type === 'string' || q.type === 'text';
    let field = null;
    if (q.type === 'phone_number' || (text && /telefon|phone|handy|mobil/.test(n))) field = 'phone';
    else if (text && /unternehmen|firma|company/.test(n)) field = 'company';
    else if (text && !msg) { field = 'message'; msg = true; }
    return { q, field };
  });
};

// Felder, ohne die Calendly nicht bucht: Pflichtfragen und die Telefonnummer, wenn der Gastgeber anruft
const needs = (et) => {
  const out = new Set(((et.locations || [])[0] || {}).kind === 'outbound_call' ? ['phone'] : []);
  questions(et).forEach(({ q, field }) => {
    if (!q.required) return;
    if (field) out.add(field);
    else console.warn('Calendly-Pflichtfrage, die das Formular nicht abdeckt:', q.name);
  });
  return [...out];
};

// Ort: der erste Ort des Termintyps, mit den Angaben, die Calendly je nach Art verlangt
const where = (et, val, email) => {
  const loc = (et.locations || [])[0];
  if (!loc || !loc.kind || et.pooling_type === 'round_robin') return null;
  const out = { kind: loc.kind };
  if (loc.kind === 'outbound_call') out.location = val.phone;
  else if (loc.kind === 'ask_invitee') out.location = val.phone || email;
  else if ((loc.kind === 'physical' || loc.kind === 'custom') && loc.location) out.location = loc.location;
  return out;
};

const times = async (et, a, b) => (await cal(
  `/event_type_available_times?event_type=${encodeURIComponent(et.uri)}&start_time=${new Date(a).toISOString()}&end_time=${new Date(b).toISOString()}`,
)).collection || [];

export default async (req) => {
  if (!process.env.CALENDLY_TOKEN) return json({ error: 'not_configured' }, 503);
  try {
    const et = await eventType();

    if (req.method === 'GET') {
      const url = new URL(req.url);
      const soon = Date.now() + 5 * 60e3;
      const from = Math.max(soon, Date.parse(url.searchParams.get('from')) || soon);
      const to = Math.min(Date.parse(url.searchParams.get('to')) || from + 31 * DAY, from + 62 * DAY);
      const windows = [];
      for (let a = from; a < to; a += 7 * DAY) windows.push([a, Math.min(to, a + 7 * DAY)]);
      const parts = await Promise.all(windows.map(([a, b]) => times(et, a, b)));
      const slots = parts.flat().filter((s) => s.status === 'available').map((s) => s.start_time);
      return json({ event: { name: et.name, duration: et.duration, required: needs(et) }, slots });
    }

    if (req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      const first = clean(b.first_name, 80), last = clean(b.last_name, 80), email = clean(b.email, 160);
      const val = { company: clean(b.company), phone: clean(b.phone, 40).replace(/[^\d+]/g, ''), message: clean(b.message, 1000) };
      const start = Date.parse(b.start_time);
      if (!first || !last || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !start || needs(et).some((f) => !val[f])) {
        return json({ error: 'invalid' }, 400);
      }

      // Kurz vor dem Buchen nachsehen, ob die Zeit noch frei ist, damit die Seite das klar sagen kann
      const a = Math.max(Date.now() + 60e3, start - 36e5);
      const open = start > a && (await times(et, a, start + 36e5)).some((s) => s.status === 'available' && Date.parse(s.start_time) === start);
      if (!open) return json({ error: 'taken' }, 409);

      const body = {
        event_type: et.uri,
        start_time: new Date(start).toISOString().replace('.000Z', 'Z'),
        invitee: { name: `${first} ${last}`, first_name: first, last_name: last, email, timezone: clean(b.timezone, 60) || 'Europe/Zurich' },
        // Calendly verlangt alle sechs Tracking-Felder, leere als null
        tracking: {
          utm_source: clean(b.utm_source, 120) || 'unternehmensgruendung.ch', utm_medium: clean(b.utm_medium, 120) || 'beratungstermin',
          utm_campaign: clean(b.utm_campaign, 120) || null, utm_content: clean(b.utm_content, 120) || null,
          utm_term: clean(b.utm_term, 120) || null, salesforce_uuid: null,
        },
      };
      const loc = where(et, val, email);
      if (loc) body.location = loc;
      const qa = questions(et).filter(({ field }) => field && val[field])
        .map(({ q, field }) => ({ question: q.name, answer: val[field], position: q.position }));
      if (qa.length) body.questions_and_answers = qa;

      const inv = (await cal('/invitees', { method: 'POST', body: JSON.stringify(body) })).resource || {};
      return json({ ok: true, cancel_url: inv.cancel_url, reschedule_url: inv.reschedule_url });
    }

    return json({ error: 'method_not_allowed' }, 405);
  } catch (e) {
    // Steht in den Function-Logs von Netlify; der Browser bekommt nur die Art des Fehlers
    console.error('Calendly', req.method, e.status || '', e.message, e.details ? JSON.stringify(e.details) : '');
    if (e.status === 409) return json({ error: 'taken' }, 409);
    // Calendlys Grund geht in der Testphase mit an die Seite (enthält keine Zugangsdaten)
    const reason = [e.status, e.message, e.details ? JSON.stringify(e.details) : ''].filter(Boolean).join(' ');
    if (e.status === 400 || e.status === 422) return json({ error: 'rejected', reason }, 422);
    if (e.status === 429) return json({ error: 'busy' }, 503);
    return json({ error: 'upstream', reason }, 502);
  }
};

export const config = { path: '/api/termin' };
