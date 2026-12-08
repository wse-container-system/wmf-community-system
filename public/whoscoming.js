/* Who's coming: green ticks appear as people scan their QR, without refreshing the page (checks every 20 seconds). */
(function () {
  "use strict";
  var box = document.querySelector(".wc-arr[data-live]");
  if (!box || !box.dataset.live || !window.fetch) return;
  var url = box.dataset.live;
  function count(scope) { return scope.querySelectorAll(".wc-p.in").length; }
  function apply(arrived) {
    document.querySelectorAll(".wc-p[data-p]").forEach(function (p) {
      var t = arrived[p.dataset.p], was = p.classList.contains("in");
      p.classList.toggle("in", !!t);
      var dd = p.querySelector(".wc-at");
      if (dd && t && !was) dd.textContent = "Checked in " + t;
    });
    var n = box.querySelector(".wc-an"); if (n) n.textContent = count(document);
    document.querySelectorAll(".wc-group").forEach(function (g) { var b = g.querySelector(".wc-gh .wc-an"); if (b) b.textContent = count(g); });
  }
  function tick() {
    if (document.hidden) return;
    fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.arrived) apply(j.arrived); })
      .catch(function () {});
  }
  setInterval(tick, 20000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) tick(); });
})();
