"use strict";
// Bike shop link: keeps the rental list live. Every 15 s it fetches the page again and swaps the ride cards in,
// unless a Type/Size box is focused or has unsaved changes (so nobody loses what they are typing).
(function () {
  var live = document.querySelector("[data-live]"); if (!live) return;
  var dirty = false, pick = {}; // chosen timing tab per ride card (kept across live refreshes)
  function apply() {
    document.querySelectorAll(".sh-ride").forEach(function (card, i) {
      var want = pick[i] || "";
      card.querySelectorAll(".sh-tab").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-slot") === want); });
      card.querySelectorAll(".sh-prep").forEach(function (r) { r.hidden = r.getAttribute("data-slot") !== want; });
      card.querySelectorAll(".sh-nm").forEach(function (n) { var tr = n.closest("tr"); if (tr) tr.style.display = !want || n.getAttribute("data-slot") === want ? "" : "none"; });
    });
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest(".sh-tab"); if (!b) return;
    var cards = Array.prototype.slice.call(document.querySelectorAll(".sh-ride"));
    pick[cards.indexOf(b.closest(".sh-ride"))] = b.getAttribute("data-slot"); apply();
  });
  document.addEventListener("input", function (e) { if (e.target.closest && e.target.closest(".sh-size")) dirty = true; });
  function busy() { var a = document.activeElement; return window.__shopBusy || dirty || (a && a.closest && a.closest(".sh-size")); }
  function swap(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    var now = document.querySelector(".sh-rides"), next = doc.querySelector(".sh-rides");
    if (now && next && now.innerHTML !== next.innerHTML) { now.innerHTML = next.innerHTML; apply(); }
  }
  setInterval(function () {
    if (busy() || document.hidden) return;
    fetch(live.getAttribute("data-live"), { cache: "no-store", credentials: "same-origin" }).then(function (r) { return r.ok ? r.text() : ""; }).then(function (t) { if (t) swap(t); }).catch(function () {});
  }, 15000);
})();
