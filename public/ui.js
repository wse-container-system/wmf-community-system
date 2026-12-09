/* Small page behaviours used across the hub (the security policy allows no inline scripts). */
(function () {
  "use strict";
  document.addEventListener("click", function (e) {
    var p = e.target.closest("[data-print]");
    if (p) { e.preventDefault(); window.print(); return; }
    var all = e.target.closest("[data-check-all]");
    if (all) {
      e.preventDefault();
      var box = document.querySelector(all.getAttribute("data-check-all"));
      if (!box) return;
      var inputs = box.querySelectorAll("input[type=checkbox]");
      var on = Array.prototype.some.call(inputs, function (i) { return !i.checked; });
      inputs.forEach(function (i) { i.checked = on; });
      return;
    }
    var cp = e.target.closest("[data-copy]");
    if (cp) {
      e.preventDefault();
      var text = cp.getAttribute("data-copy"), old = cp.textContent;
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { cp.textContent = "Copied"; }, function () { window.prompt("Copy this link", text); })
        .finally(function () { setTimeout(function () { cp.textContent = old; }, 2500); });
    }
  });
  // forms that ask before doing something hard to undo
  document.addEventListener("submit", function (e) {
    var msg = e.target.getAttribute("data-confirm");
    if (msg && !window.confirm(msg)) e.preventDefault();
  });
  // filters that apply as soon as they change
  document.addEventListener("change", function (e) {
    if (e.target.matches("[data-autosubmit]")) e.target.form.submit();
  });
})();
// event finances: "+ Add a line" adds another empty cost or income line to the form
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-fin-add]"); if (!b) return;
  const r = b.parentNode.querySelector(".fin-row"); if (!r) return;
  const n = r.cloneNode(true); n.querySelectorAll("input").forEach((i) => { i.value = ""; });
  b.parentNode.insertBefore(n, b); n.querySelector("input").focus();
});

/* Cycling theme: a small line icon on each number tile, picked from its label (bike, rider, flag…). */
(function () {
  "use strict";
  var ICONS = {"bike":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"5.5\" cy=\"16.5\" r=\"3.8\"/><circle cx=\"18.5\" cy=\"16.5\" r=\"3.8\"/><path d=\"M5.5 16.5 9.5 8.5h6M9.5 8.5l3.5 8h5.5M14 5.5h3\"/></svg>","flag":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M5 21V3.5M5 4h12l-2.5 4L17 12H5\"/></svg>","joiner":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"9\" cy=\"7.5\" r=\"3.2\"/><path d=\"M2.8 20c0-3.6 2.8-6.2 6.2-6.2s6.2 2.6 6.2 6.2M18.5 8v6M15.5 11h6\"/></svg>","pulse":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M2.5 12.5h4l2.2-6 4.3 12 2.4-6h6\"/></svg>","megaphone":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3.5 10v4h3l7 4.5v-13L6.5 10h-3ZM17 9a4 4 0 0 1 0 6M19.5 6.5a7.5 7.5 0 0 1 0 11\"/></svg>","group":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"8.5\" cy=\"8\" r=\"3\"/><circle cx=\"16.5\" cy=\"9\" r=\"2.4\"/><path d=\"M2.5 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 14.4c3.3-.4 6.5 1.6 6.5 5.6\"/></svg>","building":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3.5\" y=\"7\" width=\"17\" height=\"13\" rx=\"2\"/><path d=\"M8.5 7V4.5h7V7M3.5 12.5h17\"/></svg>","share":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"6\" cy=\"12\" r=\"2.4\"/><circle cx=\"18\" cy=\"6\" r=\"2.4\"/><circle cx=\"18\" cy=\"18\" r=\"2.4\"/><path d=\"m8.2 10.9 7.6-3.8M8.2 13.1l7.6 3.8\"/></svg>","coin":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"8.5\"/><path d=\"M12 6.8v10.4M14.8 9.2h-4a1.7 1.7 0 0 0 0 3.4h2.4a1.7 1.7 0 0 1 0 3.4H9\"/></svg>","qr":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3.5\" y=\"3.5\" width=\"6.5\" height=\"6.5\" rx=\"1\"/><rect x=\"14\" y=\"3.5\" width=\"6.5\" height=\"6.5\" rx=\"1\"/><rect x=\"3.5\" y=\"14\" width=\"6.5\" height=\"6.5\" rx=\"1\"/><path d=\"M14 14h3v3M20.5 14v6.5H14v-3\"/></svg>","star":"<svg class=\"t-ic\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9Z\"/></svg>"};
  var RULES = [[/spend|aed|budget|cost|income|revenue/i, "coin"], [/follower|social|reach|engagement|post/i, "share"], [/check-?in|scan|qr/i, "qr"],
    [/new |new$|joiner|first/i, "joiner"], [/active|regular|came back|retention|returning/i, "pulse"], [/event|activation|sign-?up|campaign|workshop/i, "megaphone"],
    [/partner|compan|sponsor|corporate|department/i, "building"], [/rating|satisfaction|score|survey/i, "star"],
    [/member|people|staff|community|participant|team|reached|enrolled/i, "group"], [/ride|rider|session|attendance|participation|km/i, "bike"], [/held|delivered|leave|holiday|cancel/i, "flag"]];
  function decorate() {
    document.querySelectorAll(".tile .lbl").forEach(function (l) {
      if (l.querySelector(".t-ic")) return;
      var t = l.textContent || "", ic = null;
      for (var i = 0; i < RULES.length && !ic; i++) if (RULES[i][0].test(t)) ic = RULES[i][1];
      if (ic) { l.insertAdjacentHTML("afterbegin", ICONS[ic]); l.classList.add("has-ic"); }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", decorate); else decorate();
})();
