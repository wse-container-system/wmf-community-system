/* Who's coming inside the attendance scanner: green ticks the moment someone is scanned (and every 15 seconds for
   scans on other phones), All / Arrived / Not yet, another ride without stopping the camera, and check in by hand. */
(function () {
  "use strict";
  var box = document.getElementById("wcBox");
  if (!box || !window.fetch) return;
  var filter = "", timer = null;
  function live() { var a = box.querySelector(".wc-arr[data-live]"); return a && a.dataset.live; }
  function count(scope) { return scope.querySelectorAll(".wc-p.in").length; }
  function recount() {
    var all = box.querySelectorAll(".wc-p").length, n = count(box), big = box.querySelector(".sc-big .wc-an");
    if (big) big.textContent = n;
    var bar = box.querySelector(".sc-bar i"); if (bar) bar.style.width = (all ? Math.round(100 * n / all) : 0) + "%";
    box.querySelectorAll(".wc-group").forEach(function (g) {
      var t = g.querySelector(".wc-gh span"); if (!t) return;
      var c = box.querySelector('.sc-per [data-g="' + t.textContent.replace(/"/g, "") + '"] .wc-an'); if (c) c.textContent = count(g);
      var gc = g.querySelector(".wc-gh .wc-an"); if (gc) gc.textContent = count(g);
    });
    var f = box.querySelectorAll(".sc-filt button");
    if (f.length) { f[1].textContent = "Arrived (" + n + ")"; f[2].textContent = "Not yet (" + (all - n) + ")"; }
  }
  function mark(p, t) {
    if (!p || p.classList.contains("in")) return;
    p.classList.add("in", "just"); setTimeout(function () { p.classList.remove("just"); }, 1600);
    var dd = p.querySelector(".wc-at"); if (dd) dd.textContent = "Checked in " + (t || new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
    var b = p.querySelector("[data-checkin]"); if (b) b.remove();
  }
  function apply(arrived) {
    box.querySelectorAll(".wc-p[data-p]").forEach(function (p) {
      var t = arrived[p.dataset.p]; if (!t) return;
      mark(p, t); var dd = p.querySelector(".wc-at"); if (dd) dd.textContent = "Checked in " + t; // the server's time wins
    });
    recount();
  }
  function poll() {
    var url = live(); if (!url || document.hidden) return;
    fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.arrived) apply(j.arrived); })
      .catch(function () {});
  }
  function setFilter(f) {
    filter = f;
    box.classList.toggle("wc-f-in", f === "in"); box.classList.toggle("wc-f-out", f === "out");
    box.querySelectorAll(".sc-filt button").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.f === f)); });
  }
  // the scanner's own session picker follows the ride shown here (staff scanner)
  function follow() {
    var cur = box.querySelector(".sc-rides [aria-current] ") , sel = document.getElementById("corpSession");
    var q = cur ? new URLSearchParams(cur.dataset.q) : null;
    if (!q || !sel) return;
    var o = Array.prototype.find.call(sel.options, function (x) { return x.dataset.co === q.get("company"); });
    if (o) sel.value = o.value;
  }
  function load(q) {
    box.setAttribute("aria-busy", "true");
    fetch(box.dataset.src + "?" + q, { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.text() : null; })
      .then(function (html) { if (html != null) { box.innerHTML = html; setFilter(filter); recount(); follow(); } })
      .catch(function () {})
      .finally(function () { box.removeAttribute("aria-busy"); });
  }
  box.addEventListener("click", function (e) {
    var a = e.target.closest(".sc-rides a[data-q]");
    if (a) { e.preventDefault(); load(a.dataset.q); return; }
    var f = e.target.closest(".sc-filt button");
    if (f) { setFilter(f.dataset.f); return; }
    var c = e.target.closest("[data-checkin]");
    if (c) {
      var inp = document.getElementById("idInput") || document.getElementById("pidInput"), form = document.getElementById("byId");
      if (!inp || !form) return;
      inp.value = c.dataset.checkin; c.disabled = true; c.textContent = "Checking in…";
      if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event("submit", { cancelable: true }));
    }
  });
  // a scan on this phone: tick at once, then confirm with the server
  document.addEventListener("cd:scanned", function (e) {
    var id = e.detail && e.detail.id; if (!id) return;
    var p = box.querySelector('.wc-p[data-pid="' + String(id).replace(/"/g, "") + '"]');
    if (p && live()) { mark(p); recount(); }
    clearTimeout(timer); timer = setTimeout(poll, 1500);
  });
  recount(); follow();
  setInterval(poll, 15000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) poll(); });
})();
