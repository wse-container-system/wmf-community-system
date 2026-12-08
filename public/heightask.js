/* One-time height question on public sign-up forms: shown only when the person's record has no height.
   The server answers { ask: true|false } for the email / ID / name typed so far; it never sends a stored height. */
(function () {
  "use strict";
  document.querySelectorAll("[data-height-ask]").forEach(function (box) {
    var form = box.closest("form"), input = box.querySelector("input[name=height_cm]");
    if (!form || !input) return;
    if (box.getAttribute("data-show") === "1") return; // the server already knows it's needed
    var url = box.getAttribute("data-height-ask"), timer = null, last = "";
    var fields = ["who", "email", "full_name"].map(function (n) { return form.querySelector("input[name=" + n + "]"); }).filter(Boolean);
    function show(on) { box.hidden = !on; input.required = !!on; if (!on) input.value = ""; }
    function check() {
      var body = new URLSearchParams();
      fields.forEach(function (f) { body.append(f.name, f.value.trim()); });
      var key = body.toString();
      if (key === last) return;
      last = key;
      // wait for a whole email or an ID, so the question doesn't flicker while typing
      var typed = fields.some(function (f) { var v = f.value.trim(); return f.name !== "full_name" && (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v) || /^[a-z]{2,}-?\d{2,}$/i.test(v)); });
      if (!typed) { show(false); return; }
      fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: key, credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d && key === last) show(!!d.ask); })
        .catch(function () {});
    }
    fields.forEach(function (f) {
      f.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(check, 600); });
      f.addEventListener("change", check);
      f.addEventListener("blur", check);
    });
    check();
  });
})();
