// /beratungstermin: Terminbuchung im eigenen Design, nach dem Vorbild von manjapartners.com/kontakt.
// Freie Zeiten und Buchung laufen über /api/termin (netlify/functions/termin.mjs), das mit der Calendly Scheduling API
// spricht; der Token bleibt auf dem Server. Name, E-Mail und Telefon kommen aus der Anfrage (sessionStorage).
// Ist die Funktion nicht erreichbar oder Calendly nicht eingerichtet, erscheint der Hinweis mit der Telefonnummer.
// Lokal zeigt ?demo Beispielzeiten, damit sich die Oberfläche ohne Calendly prüfen lässt.
(function () {
  "use strict";

  var root = document.querySelector("[data-termin]");
  if (!root) return;

  var API = "/api/termin";
  var demo = /[?&]demo\b/.test(location.search) && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var tz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || "Europe/Zurich";
  var $ = function (s) { return root.querySelector(s); };

  var steps = Array.prototype.slice.call(root.querySelectorAll(".termin-step"));
  var monthEl = $(".cal-month"), daysEl = $(".cal-days"), prev = $(".cal-prev"), next = $(".cal-next");
  var slotsTitle = $(".slots-day"), slotsList = $(".slots-list");
  var form = $(".termin-form"), whenEl = $(".termin-when"), errEl = $(".termin-error"), submit = $(".termin-submit");
  var done = $(".termin-done"), off = $(".termin-off");
  $(".termin-tz span").textContent = tz.replace(/_/g, " ");

  // UTM-Werte des letzten Kontakts gehen mit in die Calendly-Buchung
  var utm = {};
  try {
    var last = window.ugTracking && window.ugTracking.get().last;
    var p = (last && last.params) || {};
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"].forEach(function (k) {
      if (p[k]) utm[k] = p[k];
    });
  } catch (e) {}

  // Angaben aus der Anfrage vorausfüllen
  try {
    var lead = JSON.parse(sessionStorage.getItem("ug_lead") || "null");
    if (lead) {
      ["vorname", "nachname", "email", "telefon"].forEach(function (k) {
        if (lead[k] && form.elements[k]) form.elements[k].value = lead[k];
      });
      if (lead.vorwahl && form.elements.vorwahl) form.elements.vorwahl.value = lead.vorwahl;
    }
  } catch (e) {}

  var keyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  var dayKey = function (d) { return keyFmt.format(d); };
  var timeFmt = new Intl.DateTimeFormat("de-CH", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  var longFmt = new Intl.DateTimeFormat("de-CH", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  var dayFmt = new Intl.DateTimeFormat("de-CH", { weekday: "long", day: "numeric", month: "long" });
  var monthFmt = new Intl.DateTimeFormat("de-CH", { month: "long", year: "numeric" });

  var today = new Date();
  var first = new Date(today.getFullYear(), today.getMonth(), 1);
  var lastMonth = new Date(today.getFullYear(), today.getMonth() + 3, 1);
  var month = new Date(first);
  var selDay = null, selSlot = null;
  var slots = new Map();
  var loaded = new Set();

  function show(n) {
    steps.forEach(function (s) { s.hidden = Number(s.getAttribute("data-step")) !== n; });
  }

  function goOff() {
    steps.forEach(function (s) { s.hidden = true; });
    off.hidden = false;
  }

  function demoSlots(from, to) {
    var out = [];
    for (var d = new Date(from); d < to; d.setDate(d.getDate() + 1)) {
      var wd = d.getDay();
      if (wd === 0 || wd === 6) continue;
      [9, 10, 11, 14, 15, 16].forEach(function (h) {
        var t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, (h % 2) * 30);
        if (t > from) out.push(t.toISOString());
      });
    }
    return out;
  }

  function load(m) {
    var id = m.getFullYear() + "-" + m.getMonth();
    if (loaded.has(id)) return Promise.resolve();
    var from = new Date(Math.max(Date.now(), m.getTime()));
    var to = new Date(m.getFullYear(), m.getMonth() + 1, 1);

    var request = demo
      ? Promise.resolve(demoSlots(from, to))
      : fetch(API + "?from=" + encodeURIComponent(from.toISOString()) + "&to=" + encodeURIComponent(to.toISOString()), {
          headers: { Accept: "application/json" }
        }).then(function (r) {
          if (!r.ok) throw new Error(String(r.status));
          return r.json();
        }).then(function (j) {
          // Verlangt der Termintyp das Telefon, wird das Feld Pflicht
          ((j.event && j.event.required) || []).forEach(function (name) {
            if (name === "phone" && form.elements.telefon) form.elements.telefon.required = true;
          });
          return j.slots || [];
        });

    return request.then(function (list) {
      list.forEach(function (iso) {
        var k = dayKey(new Date(iso));
        if (!slots.has(k)) slots.set(k, []);
        if (slots.get(k).indexOf(iso) < 0) slots.get(k).push(iso);
      });
      slots.forEach(function (v) { v.sort(); });
      loaded.add(id);
    });
  }

  function renderSlots() {
    slotsList.innerHTML = "";
    if (!selDay) {
      slotsTitle.textContent = "Wählen Sie einen Tag";
      return;
    }
    var list = slots.get(selDay) || [];
    var parts = selDay.split("-").map(Number);
    slotsTitle.textContent = dayFmt.format(new Date(parts[0], parts[1] - 1, parts[2]));
    if (!list.length) {
      var p = document.createElement("p");
      p.className = "slots-empty";
      p.textContent = "An diesem Tag ist nichts mehr frei.";
      slotsList.appendChild(p);
      return;
    }
    list.forEach(function (iso) {
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "listitem");
      b.textContent = timeFmt.format(new Date(iso));
      b.setAttribute("aria-label", longFmt.format(new Date(iso)) + ", " + b.textContent + " Uhr");
      b.addEventListener("click", function () { choose(iso); });
      slotsList.appendChild(b);
    });
  }

  function render() {
    monthEl.textContent = monthFmt.format(month);
    prev.disabled = month <= first;
    next.disabled = new Date(month.getFullYear(), month.getMonth() + 1, 1) >= lastMonth;
    daysEl.innerHTML = "";
    var lead = (month.getDay() + 6) % 7;
    for (var i = 0; i < lead; i++) daysEl.appendChild(document.createElement("span"));
    var n = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    var todayKey = dayKey(today);
    for (var d = 1; d <= n; d++) {
      (function (d) {
        var date = new Date(month.getFullYear(), month.getMonth(), d);
        var k = month.getFullYear() + "-" + String(month.getMonth() + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
        var free = (slots.get(k) || []).length;
        var b = document.createElement("button");
        b.type = "button";
        b.textContent = d;
        if (free) b.classList.add("has"); else b.setAttribute("aria-disabled", "true");
        if (k === todayKey) b.classList.add("is-today");
        if (k === selDay) { b.classList.add("is-sel"); b.setAttribute("aria-pressed", "true"); }
        b.setAttribute("aria-label", dayFmt.format(date) + (free ? ", " + free + (free === 1 ? " Termin frei" : " Termine frei") : ", kein Termin frei"));
        if (free) b.addEventListener("click", function () { selDay = k; render(); renderSlots(); });
        daysEl.appendChild(b);
      })(d);
    }
  }

  function openMonth(m) {
    month = m;
    root.classList.add("is-loading");
    render();
    return load(m).then(function () {
      root.classList.remove("is-loading");
      var prefix = m.getFullYear() + "-" + String(m.getMonth() + 1).padStart(2, "0");
      if (!selDay || selDay.indexOf(prefix) !== 0) {
        selDay = Array.from(slots.keys()).filter(function (k) {
          return k.indexOf(prefix) === 0 && slots.get(k).length;
        }).sort()[0] || null;
      }
      render();
      renderSlots();
    }, function () {
      root.classList.remove("is-loading");
      goOff();
      throw new Error("off");
    });
  }

  prev.addEventListener("click", function () { openMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1)).catch(function () {}); });
  next.addEventListener("click", function () { openMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1)).catch(function () {}); });

  function choose(iso) {
    selSlot = iso;
    var d = new Date(iso);
    whenEl.textContent = longFmt.format(d) + ", " + timeFmt.format(d) + " Uhr";
    errEl.hidden = true;
    show(2);
    submit.focus({ preventScroll: true });
  }

  $(".termin-back").addEventListener("click", function () { show(1); renderSlots(); });

  function fail(msg) {
    errEl.textContent = msg;
    errEl.hidden = false;
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var bad = false;
    Array.prototype.forEach.call(form.querySelectorAll("[required]"), function (el) {
      var v = el.value.trim();
      var wrong = !v || (el.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
      el.closest(".input").classList.toggle("is-bad", wrong);
      if (wrong) bad = true;
    });
    if (bad) { fail("Bitte füllen Sie die markierten Felder aus."); return; }

    errEl.hidden = true;
    submit.setAttribute("aria-busy", "true");

    var national = form.elements.telefon.value.replace(/[^\d]/g, "").replace(/^0+/, "");
    var body = {
      first_name: form.elements.vorname.value.trim(),
      last_name: form.elements.nachname.value.trim(),
      email: form.elements.email.value.trim(),
      phone: national ? form.elements.vorwahl.value + national : "",
      start_time: selSlot,
      timezone: tz
    };
    Object.keys(utm).forEach(function (k) { body[k] = utm[k]; });

    var request = demo
      ? Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ ok: true }); } })
      : fetch(API, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(body)
        });

    request.then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (res) {
        if (!r.ok) throw Object.assign(new Error("booking"), { status: r.status });
        return res;
      });
    }).then(function (res) {
      submit.removeAttribute("aria-busy");
      var d = new Date(selSlot);
      done.querySelector(".done-when").textContent = longFmt.format(d) + ", " + timeFmt.format(d) + " Uhr";
      var links = done.querySelector(".done-links");
      links.innerHTML = "";
      [["Termin verschieben", res.reschedule_url], ["Termin absagen", res.cancel_url]].forEach(function (pair) {
        if (!pair[1]) return;
        var a = document.createElement("a");
        a.href = pair[1];
        a.textContent = pair[0];
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        links.appendChild(a);
      });
      show(3);
      done.focus({ preventScroll: true });
    }, function (err) {
      submit.removeAttribute("aria-busy");
      if (err.status === 409) {
        fail("Dieser Termin ist leider nicht mehr frei. Bitte wählen Sie einen anderen.");
        var k = dayKey(new Date(selSlot));
        slots.set(k, (slots.get(k) || []).filter(function (x) { return x !== selSlot; }));
      } else {
        fail("Die Buchung hat nicht geklappt. Bitte versuchen Sie es noch einmal oder rufen Sie uns an: +41 43 443 55 68.");
      }
    });
  });

  form.addEventListener("input", function (e) {
    var f = e.target.closest(".input");
    if (f) f.classList.remove("is-bad");
  });

  show(1);
  openMonth(month).then(function () {
    // Ist im laufenden Monat nichts mehr frei, gleich den nächsten zeigen
    if (selDay) return;
    var nm = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    if (nm < lastMonth) return openMonth(nm);
  }).catch(function () {});
})();
