// Anfragen aus dem Formular (Startseite und /anfrage) gehen von hier als JSON an den Zapier-Webhook.
// Mit dabei: alle Antworten, die Kontaktdaten und die Herkunft (erster und letzter Kontakt mit UTM-Werten und
// Klick-IDs, gespeichert von js/tracking.js in localStorage und Cookie).
// Die Anfrage gilt erst als angenommen, wenn Zapier mit 2xx antwortet; sonst bittet das Formular um einen neuen Versuch.
//
// Umgebungsvariable in Netlify (optional): UG_WEBHOOK_URL ersetzt die Adresse unten.
//
// POST /api/anfrage   JSON aus js/main.js   Antwort 201 { ok: true }, 400 { error } oder 502 { error: 'webhook' }

const WEBHOOK = 'https://hooks.zapier.com/hooks/catch/26212032/4rnd2sz/';

const PARAM_KEYS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_source_platform',
  'utm_creative_format', 'utm_marketing_tactic', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id',
  'ad_name', 'adgroupid', 'adgroup_id', 'keyword', 'matchtype', 'placement', 'site_source_name', 'network', 'device',
  'creative', 'fbclid', 'gclid', 'gclsrc', 'dclid', 'wbraid', 'gbraid', 'msclkid', 'ttclid', 'twclid', 'li_fat_id',
  'epik', 'irclickid', 'scclid', 'ab_test', 'ab_variant',
];

const VORWAHLEN = ['+41', '+49', '+43', '+423', '+33', '+39', '+31', '+32', '+352', '+44', '+34', '+48', '+1'];

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const rec = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

const touch = (t) => {
  t = rec(t);
  if (!clean(t.id)) return null;
  const p = rec(t.params);
  return {
    id: clean(t.id, 60),
    captured_at: clean(t.capturedAt, 40),
    page_url: clean(t.pageUrl, 1000),
    path: clean(t.path, 300),
    query: clean(t.query, 1500),
    referrer: clean(t.referrer, 500),
    params: Object.fromEntries(PARAM_KEYS.filter((k) => p[k]).map((k) => [k, clean(p[k], 500)])),
  };
};

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  let b;
  try {
    b = await req.json();
  } catch (e) {
    return json({ error: 'body' }, 400);
  }

  // Honeypot: Bots füllen das versteckte Feld aus, die Anfrage wird stillschweigend verworfen
  if (clean(b['bot-field'])) return json({ ok: true }, 201);

  const vorwahl = VORWAHLEN.includes(clean(b.vorwahl, 6)) ? clean(b.vorwahl, 6) : '';
  const national = clean(b.telefon_national, 30).replace(/[^\d]/g, '').replace(/^0+/, '');
  const lead = {
    vorname: clean(b.vorname, 80),
    nachname: clean(b.nachname, 80),
    email: clean(b.email, 160).toLowerCase(),
    wohnsitz: clean(b.wohnsitz, 60),
    lage: clean(b.lage, 120),
    zeitpunkt: clean(b.zeitpunkt, 60),
  };

  if (!lead.vorname || !lead.nachname || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return json({ error: 'fields' }, 400);
  if (!vorwahl || national.length < 5 || national.length > 15) return json({ error: 'phone' }, 400);

  const seite = rec(b.seite);
  const tracking = rec(b.tracking);
  const first = touch(tracking.first);
  const last = touch(tracking.last);
  const fp = first ? first.params : {};
  const lp = last ? last.params : {};

  // Flach für Zapier: utm_source usw. aus dem letzten Kontakt (sonst dem ersten), dazu first_ und last_ einzeln
  const flat = {};
  for (const k of PARAM_KEYS) {
    flat[k] = lp[k] || fp[k] || '';
    flat['last_' + k] = lp[k] || '';
    flat['first_' + k] = fp[k] || '';
  }

  const now = new Date();
  const payload = {
    schema_version: 1,
    event_type: 'anfrage',
    form_name: clean(b.formular, 40) || 'landingpage',
    lead_id: 'ug_' + now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '_' + Math.random().toString(36).slice(2, 8),
    submitted_at: now.toISOString(),

    ...lead,
    name: `${lead.vorname} ${lead.nachname}`,
    telefon: `${vorwahl}${national}`,
    telefon_vorwahl: vorwahl,
    telefon_national: national,

    page_url: clean(seite.url, 1000),
    page_path: clean(seite.pfad, 300),
    page_title: clean(seite.titel, 200),
    referrer: clean(seite.referrer, 500),
    user_agent: clean(req.headers.get('user-agent'), 500),

    ...flat,
    last_touch_id: last ? last.id : '',
    last_touch_at: last ? last.captured_at : '',
    last_landing_page: last ? last.page_url : '',
    last_referrer: last ? last.referrer : '',
    first_touch_id: first ? first.id : '',
    first_touch_at: first ? first.captured_at : '',
    first_landing_page: first ? first.page_url : '',
    first_referrer: first ? first.referrer : '',
    fbp: clean(tracking.fbp, 200),
    fbc: clean(tracking.fbc, 300),
    ga_client_id: clean(tracking.ga, 100),

    attribution: { first, last },
  };

  const url = process.env.UG_WEBHOOK_URL || WEBHOOK;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      console.error('Webhook', r.status);
      return json({ error: 'webhook' }, 502);
    }
  } catch (e) {
    console.error('Webhook', e.message);
    return json({ error: 'webhook' }, 502);
  }

  return json({ ok: true }, 201);
};

export const config = { path: '/api/anfrage' };
