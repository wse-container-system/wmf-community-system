"use strict";
// Bike shop link: the rider signs with her finger when she collects her rental bike. Tap "Sign" next to her name.
(function () {
  var dlg = document.getElementById("signDlg"); if (!dlg) return;
  var pad = document.getElementById("sgPad"), ctx = pad.getContext("2d"), save = document.getElementById("sgSave"), err = document.getElementById("sgErr");
  var id = null, drawing = false, inked = false, last = null;
  function reset() { ctx.clearRect(0, 0, pad.width, pad.height); inked = false; save.disabled = true; err.hidden = true; }
  function pt(e) { var r = pad.getBoundingClientRect(); return { x: (e.clientX - r.left) * pad.width / r.width, y: (e.clientY - r.top) * pad.height / r.height }; }
  ctx.lineWidth = 3.2; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#1b1f3b";
  pad.addEventListener("pointerdown", function (e) { e.preventDefault(); pad.setPointerCapture(e.pointerId); drawing = true; last = pt(e); ctx.beginPath(); ctx.arc(last.x, last.y, 1.4, 0, 7); ctx.fillStyle = ctx.strokeStyle; ctx.fill(); });
  pad.addEventListener("pointermove", function (e) { if (!drawing) return; e.preventDefault(); var p = pt(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; if (!inked) { inked = true; save.disabled = false; } });
  ["pointerup", "pointercancel", "pointerleave"].forEach(function (t) { pad.addEventListener(t, function () { drawing = false; }); });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest(".sh-sign"); if (!b) return;
    id = b.getAttribute("data-id");
    document.getElementById("sgName").textContent = b.getAttribute("data-name");
    document.getElementById("sgBike").textContent = b.getAttribute("data-bike") ? " · " + b.getAttribute("data-bike") : "";
    reset(); window.__shopBusy = true; dlg.showModal();
  });
  document.getElementById("sgClear").addEventListener("click", reset);
  document.getElementById("sgCancel").addEventListener("click", function () { dlg.close(); });
  dlg.addEventListener("close", function () { window.__shopBusy = false; });
  save.addEventListener("click", function () {
    if (!inked || !id) return;
    save.disabled = true; save.textContent = "Saving…";
    fetch(dlg.getAttribute("data-post"), { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ id: id, png: pad.toDataURL("image/png") }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok && j.ok, j: j }; }); })
      .then(function (o) {
        save.textContent = "Save signature";
        if (!o.ok) { err.textContent = (o.j && o.j.message) || "Couldn't save. Try again."; err.hidden = false; save.disabled = false; return; }
        var b = document.querySelector('.sh-sign[data-id="' + id + '"]');
        if (b) { b.classList.add("done"); b.textContent = "✓ Signed " + (o.j.at || ""); }
        dlg.close();
      })
      .catch(function () { save.textContent = "Save signature"; err.textContent = "No connection. Try again."; err.hidden = false; save.disabled = false; });
  });
})();
