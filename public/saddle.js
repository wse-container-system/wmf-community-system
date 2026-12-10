/* Saddle height on Who's coming / the scanner: saves in place on the phone, no page reload. */
(function () {
  "use strict";
  if (!window.fetch) return;
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!f.matches || !f.matches("form[data-saddle]")) return;
    e.preventDefault();
    var btn = f.querySelector("button"), msg = f.querySelector(".wc-sv"), inp = f.querySelector("input[name=saddle_cm]");
    btn.disabled = true;
    fetch(f.action, { method: "POST", credentials: "same-origin", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(new FormData(f)).toString() })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        btn.disabled = false;
        if (!j.ok) { msg.textContent = j.error || "Couldn't save. Try again."; msg.classList.add("err"); return; }
        msg.classList.remove("err");
        msg.textContent = j.saddle_cm == null ? "Cleared." : "Saved ✓ " + j.saddle_cm + " cm, kept for her next rides.";
        var card = f.closest(".wc-p"), tags = card && card.querySelector(".wc-tags");
        if (tags) { var t = tags.querySelector(".sd"); if (j.saddle_cm == null) { if (t) t.remove(); } else { if (!t) { t = document.createElement("span"); t.className = "wc-tag sd"; t.title = "Saddle height"; tags.prepend(t); } t.textContent = "Saddle " + j.saddle_cm; } }
        if (inp && j.saddle_cm != null) inp.value = j.saddle_cm;
      })
      .catch(function () { btn.disabled = false; f.submit(); });
  });
})();
