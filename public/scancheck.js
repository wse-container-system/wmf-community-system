/* A big check over the camera picture the moment a code is scanned: green when checked in, blue when she was scanned before. */
(function () {
  "use strict";
  var reader = document.getElementById("reader");
  if (!reader) return;
  // the camera library empties #reader when it starts, so the check sits in a wrapper around it
  var wrap = document.createElement("div"), tick = document.createElement("div"), timer = null;
  wrap.className = "cam-wrap"; reader.parentNode.insertBefore(wrap, reader); wrap.appendChild(reader);
  tick.className = "cam-ok"; tick.hidden = true; tick.setAttribute("aria-hidden", "true"); // the result line below is read out
  tick.innerHTML = '<svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="25"/><path d="M15 27l8 8 15-17"/></svg><b></b><span></span>';
  wrap.appendChild(tick);
  document.addEventListener("cd:scanned", function (e) {
    var d = e.detail || {}, dup = d.status === "duplicate";
    if (!reader.querySelector("video")) return; // camera not open (typed ID or photo): the result line says it
    tick.hidden = true; void tick.offsetWidth; // start again when two scans follow each other
    tick.classList.toggle("dup", dup);
    tick.querySelector("b").textContent = d.name || ""; tick.querySelector("span").textContent = dup ? "Already scanned" : "Scanned";
    tick.hidden = false;
    clearTimeout(timer); timer = setTimeout(function () { tick.hidden = true; }, 1800);
  });
})();
