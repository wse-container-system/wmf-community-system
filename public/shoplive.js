"use strict";
// Bike shop link: keeps the rental list live. Every 15 s it fetches the page again and swaps the ride cards in,
// unless a Type/Size box is focused or has unsaved changes (so nobody loses what they are typing).
(function () {
  var live = document.querySelector("[data-live]"); if (!live) return;
  var dirty = false;
  document.addEventListener("input", function (e) { if (e.target.closest && e.target.closest(".sh-size")) dirty = true; });
  function busy() { var a = document.activeElement; return dirty || (a && a.closest && a.closest(".sh-size")); }
  function swap(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    var now = document.querySelector(".sh-rides"), next = doc.querySelector(".sh-rides");
    if (now && next && now.innerHTML !== next.innerHTML) now.innerHTML = next.innerHTML;
  }
  setInterval(function () {
    if (busy() || document.hidden) return;
    fetch(live.getAttribute("data-live"), { cache: "no-store", credentials: "same-origin" }).then(function (r) { return r.ok ? r.text() : ""; }).then(function (t) { if (t) swap(t); }).catch(function () {});
  }, 15000);
})();
