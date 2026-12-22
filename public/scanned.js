/* Already scanned: every name checked in to the chosen ride with a green tick, from any phone. Refreshes after each scan and every 15 seconds. */
(function () {
  "use strict";
  var box = document.getElementById("scannedBox");
  if (!box || !window.fetch) return;
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var ul = $("#log"), more = $("#sdMore"), SHORT = 8, KEY = "cd.scanned." + box.dataset.src;
  var list = [], shown = null, open = false, hot = null, timer = null;
  function read(k, d) { try { return JSON.parse(localStorage.getItem(k) || "null") || d; } catch (e) { return d; } }
  function keep() { try { localStorage.setItem(KEY, JSON.stringify({ q: shown, list: list })); } catch (e) { /* storage blocked */ } }
  function today() { return new Date().toLocaleDateString("en-CA"); }
  /** The ride or session chosen on this page. */
  function query() {
    var tab = $('[data-mode][aria-selected="true"]'), mode = tab ? tab.getAttribute("data-mode") : box.dataset.mode;
    var ride = $("#wmfRide") || $("#activity"), date = $("#date"), session = $("#corpSession");
    return new URLSearchParams(mode === "corp" ? { mode: mode, session: session ? session.value : "ride:AUTO", date: today() }
      : { mode: mode, activityId: ride ? ride.value : "", date: date ? date.value : today() }).toString();
  }
  // scans kept on this phone until the signal is back, for the ride shown
  function waiting() {
    var q = new URLSearchParams(shown), corp = q.get("mode") === "corp";
    return (box.dataset.queue ? read(box.dataset.queue, []) : []).filter(function (x) {
      return !/^\s*(wmf|\d)/i.test(x.code) ? corp : !corp && (x.activityId || "") === q.get("activityId");
    });
  }
  function draw() {
    var wait = waiting(), rows = open ? list : list.slice(0, SHORT);
    $("#count").textContent = list.length;
    ul.innerHTML = wait.map(function (x) { return '<li class="wait"><i class="sd-tick"></i><span class="sd-nm">' + esc(x.code) + '</span><span class="sd-t">Waiting for signal</span></li>'; }).join("")
      + rows.map(function (x) { return "<li" + (x === hot ? ' class="hot"' : "") + '><i class="sd-tick" role="img" aria-label="Scanned"></i><span class="sd-nm">' + esc(x.name) + ' <span class="muted">' + esc(x.id) + '</span></span><span class="sd-t">' + esc(x.at) + "</span></li>"; }).join("")
      || '<li class="muted">Nobody yet.</li>';
    more.hidden = list.length <= SHORT; more.textContent = open ? "Show fewer" : "Show all " + list.length;
  }
  function find(d) { return list.filter(function (x) { return x.id === d.id; })[0] || list.filter(function (x) { return d.status === "duplicate" && x.name === d.name; })[0]; }
  function load() {
    var q = query();
    if (q !== shown) { shown = q; hot = null; var c = read(KEY, {}); list = c.q === q ? c.list : []; draw(); }
    fetch(box.dataset.src + "?" + q, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.list || q !== query()) return; // another ride was picked meanwhile
        var h = hot; list = j.list; hot = h ? find(h) || null : null; keep(); draw();
      })
      .catch(function () {});
  }
  // a scan on this phone: tick at once and bring the name to the top; a repeat lights up the name already there
  document.addEventListener("cd:scanned", function (e) {
    var d = e.detail || {};
    if (d.id) {
      hot = find(d) || { id: d.id, name: d.name, at: d.at || "" };
      list = [hot].concat(list.filter(function (x) { return x !== hot; })); keep();
      var me = hot; setTimeout(function () { if (hot && hot.id === me.id) { hot = null; draw(); } }, 4000);
    }
    draw(); clearTimeout(timer); timer = setTimeout(load, 4200);
  });
  function check() { setTimeout(function () { if (query() !== shown) load(); }, 0); }
  document.addEventListener("cd:ride", load);
  document.addEventListener("change", check);
  document.addEventListener("click", check);
  more.addEventListener("click", function () { open = !open; draw(); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
  setInterval(function () { if (!document.hidden && !hot) load(); }, 15000);
  load();
})();
