/* Shareable scanner page: WMF / Corporate, camera scanning, typed IDs, and scans kept on the phone when the signal drops. */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var card = document.querySelector("[data-token]");
  if (!card) return;
  var token = card.getAttribute("data-token");
  var QKEY = "cd.scanQueue." + token, MKEY = "cd.scanMode", LKEY = "cd.scanLog." + token;
  var today = new Date().toISOString().slice(0, 10);
  var store = {
    get: function (k, d) { try { var v = JSON.parse(localStorage.getItem(k) || "null"); return v == null ? d : v; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } },
  };

  // ---------- WMF / Corporate tabs
  var mode = card.getAttribute("data-default");
  var tabs = document.querySelectorAll("[data-mode]");
  function setMode(m) {
    mode = m;
    tabs.forEach(function (t) { t.setAttribute("aria-selected", String(t.getAttribute("data-mode") === m)); });
    document.querySelectorAll("[data-panel]").forEach(function (p) { p.hidden = p.getAttribute("data-panel") !== m; });
    store.set(MKEY, m);
  }
  if (tabs.length) { tabs.forEach(function (t) { t.addEventListener("click", function () { setMode(t.getAttribute("data-mode")); }); }); setMode(store.get(MKEY, mode)); }
  // remember the chosen ride / session for the day
  ["#wmfRide", "#corpSession"].forEach(function (id) {
    var el = $(id); if (!el) return;
    var saved = store.get("cd.sel." + id + "." + today, null);
    if (saved && Array.prototype.some.call(el.options, function (o) { return o.value === saved; })) el.value = saved;
    el.addEventListener("change", function () { store.set("cd.sel." + id + "." + today, el.value); });
  });
  var ctx = function () { return { activityId: $("#wmfRide") ? $("#wmfRide").value : "", session: $("#corpSession") ? $("#corpSession").value : "" }; };

  // ---------- feedback and today's list
  function beep(ok) {
    try { var a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain(); o.frequency.value = ok ? 880 : 220; o.connect(g); g.connect(a.destination); g.gain.value = 0.15; o.start(); o.stop(a.currentTime + (ok ? 0.12 : 0.35)); } catch (e) { /* no audio */ }
    if (navigator.vibrate) navigator.vibrate(ok ? 80 : [60, 60, 60]);
  }
  var log = store.get(LKEY, { day: today, items: [] });
  if (log.day !== today) log = { day: today, items: [] };
  function drawLog() {
    var ul = $("#log");
    $("#count").textContent = log.items.filter(function (x) { return x.s === "ok"; }).length;
    ul.innerHTML = log.items.length ? log.items.slice(0, 60).map(function (x) {
      return "<li><span>" + esc(x.n) + ' <span class="muted">' + esc(x.i) + '</span></span><span class="badge ' + (x.s === "ok" ? "good" : x.s === "queued" ? "warn" : "") + '">' + (x.s === "ok" ? "In" : x.s === "queued" ? "Saved, not sent" : "Already in") + " · " + esc(x.t) + "</span></li>";
    }).join("") : '<li class="muted">Nobody yet.</li>';
  }
  function remember(r, code) {
    log.items.unshift({ n: r.name || code, i: r.id || "", s: r.status, t: new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) });
    store.set(LKEY, log); drawLog();
  }
  function show(r, code) {
    var el = $("#result"); el.hidden = false;
    el.className = "scan-result " + (r.status === "ok" ? "ok" : r.status === "error" ? "err" : "dup");
    el.innerHTML = r.status === "ok" ? "<b>✓ " + esc(r.name) + "</b><span>" + esc(r.id) + " · " + esc(r.detail || "") + "</span>"
      : r.status === "duplicate" ? "<b>Already checked in</b><span>" + esc(r.name) + "</span>"
      : r.status === "queued" ? "<b>Saved on this phone</b><span>" + esc(code) + ": no signal. It will be sent automatically.</span>"
      : "<b>Not checked in</b><span>" + esc(r.message || "Try again.") + "</span>";
    beep(r.status !== "error");
    if (r.status !== "error") remember(r, code);
    if (r.status === "ok" || r.status === "duplicate") document.dispatchEvent(new CustomEvent("cd:scanned", { detail: { id: r.id, name: r.name, status: r.status } }));
    if (r.sign) { // Wolfi's: she signs right after the scan, once the check on the camera has been seen
      var live = !!document.querySelector("#reader video"); if (live) window.__shopBusy = true; // no other scan in between
      setTimeout(function () { document.dispatchEvent(new CustomEvent("cd:sign", { detail: { pid: r.id, name: r.name } })); }, live ? 1200 : 0);
    }
  }

  // ---------- sending, with a queue for no signal
  function post(body) {
    return fetch("/s/" + encodeURIComponent(token) + "/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { if (r.status >= 500) throw new Error("server"); return r.json(); });
  }
  function showQ() { var n = store.get(QKEY, []).length, el = $("#queue"); el.hidden = !n; el.textContent = n ? n + " scan" + (n > 1 ? "s" : "") + " waiting for signal…" : ""; }
  function send(code) {
    var body = Object.assign({ code: code }, ctx());
    return post(body).then(function (r) { show(r, code); }, function () { var q = store.get(QKEY, []); q.push(body); store.set(QKEY, q); showQ(); show({ status: "queued" }, code); });
  }
  function flush() {
    var q = store.get(QKEY, []); if (!q.length) return;
    var left = [];
    q.reduce(function (p, item) { return p.then(function () { return post(item).then(function (r) { if (r.status === "ok") remember(r, item.code); }, function () { left.push(item); }); }); }, Promise.resolve())
      .then(function () { store.set(QKEY, left); showQ(); });
  }
  window.addEventListener("online", flush); setInterval(flush, 20000); showQ(); flush(); drawLog();

  // ---------- camera
  var scanner = null, last = "", lastAt = 0, busy = false;
  function onScan(text) {
    var now = Date.now();
    if (busy || window.__shopBusy || (text === last && now - lastAt < 4000)) return; // the same code held in view: ignore repeats
    last = text; lastAt = now; busy = true;
    send(text).finally(function () { setTimeout(function () { busy = false; }, 900); });
  }
  $("#start").addEventListener("click", function () {
    if (!window.Html5Qrcode) return show({ status: "error", message: "The scanner didn't load. Refresh the page." });
    scanner = scanner || new Html5Qrcode("reader", { formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE], verbose: false });
    scanner.start({ facingMode: "environment" }, { fps: 10, qrbox: function (w, h) { var s = Math.floor(Math.min(w, h) * 0.72); return { width: s, height: s }; } }, onScan, function () {})
      .then(function () { $("#start").hidden = true; $("#stop").hidden = false; }, function (e) { show({ status: "error", message: window.cameraHelp ? window.cameraHelp(e) : "Camera blocked. Allow camera access for this page in your phone's settings, or type the ID below." }); });
  });
  $("#stop").addEventListener("click", function () { (scanner ? scanner.stop() : Promise.resolve()).catch(function () {}).then(function () { $("#start").hidden = false; $("#stop").hidden = true; }); });

  // ---------- photo of the code: works even where the live camera is blocked (e.g. links opened inside WhatsApp)
  var photo = $("#photo");
  if (photo) photo.addEventListener("change", function () {
    var f = photo.files && photo.files[0]; if (!f) return;
    if (!window.Html5Qrcode) return show({ status: "error", message: "The scanner didn't load. Refresh the page." });
    var reader = new Html5Qrcode("photoReader", { formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE], verbose: false });
    reader.scanFile(f, false).then(function (text) { last = ""; send(text); }, function () { show({ status: "error", message: "No QR code found in that photo. Hold the phone closer and try again, or type the ID below." }); })
      .finally(function () { photo.value = ""; try { reader.clear(); } catch (e) { /* nothing to clear */ } });
  });

  // ---------- no QR code: an ID is checked in straight away; anything else is a search (WMF)
  var looksLikeId = function (v) { return /^\s*(?:wmf[\s-]*)?\d{1,6}\s*$/i.test(v) || /^\s*(corp-)?[a-z]{2,12}[\s-]?\d{1,5}\s*$/i.test(v) || /^\s*WMF-\d{6}\s*$/i.test(v); };
  var hits = $("#hits"), timer = null;
  function find(q) {
    return fetch("/s/" + encodeURIComponent(token) + "/find", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q: q }) })
      .then(function (r) { return r.ok ? r.json() : []; }, function () { return []; })
      .then(function (list) {
        hits.innerHTML = list.length ? list.map(function (m) { return '<li><span><b>' + esc(m.name) + '</b> <span class="muted">' + esc(m.id) + (m.hint ? " · " + esc(m.hint) : "") + '</span></span><button class="btn tblbtn primary" data-id="' + esc(m.id) + '">Check in</button></li>'; }).join("")
          : '<li class="muted">No match. Register them below as a new rider.</li>';
      });
  }
  $("#idInput").addEventListener("input", function (e) {
    clearTimeout(timer);
    var v = e.target.value.trim();
    if (mode !== "wmf" || v.length < 3 || looksLikeId(v)) { hits.innerHTML = ""; return; }
    timer = setTimeout(function () { find(v); }, 300);
  });
  $("#byId").addEventListener("submit", function (e) {
    e.preventDefault();
    var v = $("#idInput").value.trim(); if (!v) return;
    if (looksLikeId(v) || mode !== "wmf") { last = ""; send(v); $("#idInput").value = ""; hits.innerHTML = ""; }
    else find(v);
  });
  hits.addEventListener("click", function (e) {
    var b = e.target.closest("[data-id]"); if (!b) return;
    last = ""; send(b.getAttribute("data-id")); hits.innerHTML = ""; $("#idInput").value = "";
  });

  // ---------- new rider: register, check in, then send their personal QR code
  var walk = $("#walkin");
  if (walk) walk.addEventListener("submit", function (e) {
    e.preventDefault();
    var body = Object.fromEntries(new FormData(walk).entries()); body.activityId = ctx().activityId;
    var btn = walk.querySelector("button"); btn.disabled = true;
    fetch("/s/" + encodeURIComponent(token) + "/walkin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        show(r, body.full_name);
        if (r.status === "error") return;
        var msg = "Hi " + r.first + ", welcome to WMN Moving FWD! Here is your personal QR code for our rides: " + r.qrUrl + " \nPlease save it and show it to the ride leader at every ride.";
        var done = $("#newDone"); done.hidden = false;
        done.innerHTML = '<div class="qrbox" style="margin-top:10px"><img src="' + r.qr + '" alt="QR code for ' + esc(r.id) + '"><span class="id">' + esc(r.id) + '</span></div>'
          + '<p class="sc-note" style="text-align:center">They can also take a photo of this screen.</p><div class="sc-send">'
          + (r.phone ? '<a class="btn primary" href="https://wa.me/' + encodeURIComponent(r.phone) + '?text=' + encodeURIComponent(msg) + '" target="_blank" rel="noopener">Send on WhatsApp</a>' : "")
          + (r.email ? '<a class="btn" href="mailto:' + encodeURIComponent(r.email) + '?subject=' + encodeURIComponent("Your WMF QR code") + '&body=' + encodeURIComponent(msg) + '">Send by email</a>' : "")
          + '<button class="btn" type="button" data-copy="' + esc(r.qrUrl) + '">Copy link</button></div>';
        walk.reset();
      }, function () { show({ status: "error", message: "No connection. Try again." }); })
      .finally(function () { btn.disabled = false; });
  });

  // ---------- corporate new rider: register, check in to the chosen session, then send their personal QR code
  var cw = $("#corpWalkin");
  if (cw) cw.addEventListener("submit", function (e) {
    e.preventDefault();
    var body = Object.fromEntries(new FormData(cw).entries()), cs = $("#corpSession"); body.session = cs ? cs.value : "ride:AUTO";
    var btn = cw.querySelector("button"); btn.disabled = true;
    fetch("/s/" + encodeURIComponent(token) + "/corpwalkin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        show(r, body.full_name);
        if (r.status === "error") return;
        if (window.corpQrKit) window.corpQrKit($("#corpDone"), r);
        cw.reset();
      }, function () { show({ status: "error", message: "No connection. Try again." }); })
      .finally(function () { btn.disabled = false; });
  });
})();
