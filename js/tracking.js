// Herkunft der Besucher: Parameter aus der Adresse (UTM, Klick-IDs der Werbenetzwerke) als erster und letzter
// Kontakt speichern, in localStorage und zusätzlich als Cookie. Das Formular schickt beides mit an den Webhook.
// Ein neuer Besuch mit Parametern ersetzt den letzten Kontakt, der erste bleibt stehen.
(function () {
  var STORE = "ug_attribution";
  var COOKIE_LAST = "ug_last_touch";
  var COOKIE_FIRST = "ug_first_touch";
  var DAYS = 90;

  var KEYS = [
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_source_platform",
    "utm_creative_format", "utm_marketing_tactic", "campaign_id", "campaign_name", "adset_id", "adset_name",
    "ad_id", "ad_name", "adgroupid", "adgroup_id", "keyword", "matchtype", "placement", "site_source_name",
    "network", "device", "creative", "fbclid", "gclid", "gclsrc", "dclid", "wbraid", "gbraid", "msclkid",
    "ttclid", "twclid", "li_fat_id", "epik", "irclickid", "scclid", "ab_test", "ab_variant"
  ];

  function readCookie(name) {
    var match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    if (!match) return null;
    try {
      return JSON.parse(decodeURIComponent(match[1]));
    } catch (e) {
      return null;
    }
  }

  function writeCookie(name, value) {
    var secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = name + "=" + encodeURIComponent(JSON.stringify(value)) +
      "; Max-Age=" + DAYS * 86400 + "; Path=/; SameSite=Lax" + secure;
  }

  function load() {
    var data = null;
    try {
      data = JSON.parse(localStorage.getItem(STORE) || "null");
    } catch (e) {}
    if (!data || typeof data !== "object") data = {};
    // Fehlt localStorage (privates Fenster, gelöscht), helfen die Cookies aus
    if (!data.first) data.first = readCookie(COOKIE_FIRST);
    if (!data.last) data.last = readCookie(COOKIE_LAST);
    if (data.expiresAt && data.expiresAt < Date.now()) data = {};
    return data;
  }

  function save(data) {
    data.expiresAt = Date.now() + DAYS * 864e5;
    try {
      localStorage.setItem(STORE, JSON.stringify(data));
    } catch (e) {}
    // Cookies klein halten: nur Parameter, Zeitpunkt und Einstiegsseite
    if (data.first) writeCookie(COOKIE_FIRST, slim(data.first));
    if (data.last) writeCookie(COOKIE_LAST, slim(data.last));
  }

  function slim(touch) {
    return {
      id: touch.id,
      capturedAt: touch.capturedAt,
      pageUrl: (touch.pageUrl || "").slice(0, 300),
      referrer: (touch.referrer || "").slice(0, 200),
      params: touch.params
    };
  }

  function externalReferrer() {
    if (!document.referrer) return "";
    try {
      return new URL(document.referrer).hostname === location.hostname ? "" : document.referrer;
    } catch (e) {
      return "";
    }
  }

  var query = new URLSearchParams(location.search);
  var params = {};
  KEYS.forEach(function (key) {
    var value = query.get(key);
    if (value) params[key] = value.slice(0, 500);
  });

  var data = load();
  var referrer = externalReferrer();
  var hasParams = Object.keys(params).length > 0;

  // Neuer Kontakt: Parameter in der Adresse, oder der erste Besuch überhaupt
  if (hasParams || !data.last) {
    var touch = {
      id: "t_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      capturedAt: new Date().toISOString(),
      pageUrl: location.href.split("#")[0],
      path: location.pathname,
      query: location.search,
      referrer: referrer,
      params: params
    };
    data.last = touch;
    if (!data.first) data.first = touch;
    save(data);
  }

  function cookieValue(name) {
    var match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : "";
  }

  // Für das Formular: aktueller Stand plus Cookies von Meta und Google, falls vorhanden
  window.ugTracking = {
    keys: KEYS,
    get: function () {
      var current = load();
      return {
        first: current.first || null,
        last: current.last || null,
        expiresAt: current.expiresAt || 0,
        fbp: cookieValue("_fbp"),
        fbc: cookieValue("_fbc"),
        ga: cookieValue("_ga")
      };
    }
  };
})();
