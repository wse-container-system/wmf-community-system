/* Survey question editor: one card per question, add / move / remove, then the list is sent as JSON. */
(function () {
  "use strict";
  var data = document.getElementById("qeData"); if (!data) return;
  var cfg = JSON.parse(data.textContent), list = document.getElementById("qeList"), out = document.getElementById("qeOut");
  var qs = cfg.questions.map(function (q) { return Object.assign({}, q, { options: (q.options || []).join("\n") }); });
  var HAS = { choice: 1, multi: 1, scale: 1 };
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === "text") e.textContent = attrs[k]; else if (k in e && k !== "list") e[k] = attrs[k]; else e.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (k) { if (k) e.appendChild(k); });
    return e;
  }
  function preview(q) {
    if (q.type === "rating") return el("span", { className: "qe-prev qe-stars", text: "★★★★★" });
    if (q.type === "rating10") return el("span", { className: "qe-prev", text: "1 · 2 · 3 … 10" });
    return null;
  }
  function draw(focus) {
    list.innerHTML = "";
    qs.forEach(function (q, i) {
      var text = el("input", { className: "inp qe-q", value: q.q || "", placeholder: "Question", maxLength: 300, "aria-label": "Question " + (i + 1) });
      text.addEventListener("input", function () { q.q = text.value; });
      var type = el("select", { className: "inp qe-type", "aria-label": "Answer type", disabled: !!q.fixed });
      Object.keys(cfg.types).forEach(function (k) { if (k !== "scale" || q.type === "scale") type.appendChild(el("option", { value: k, text: cfg.types[k], selected: q.type === k })); });
      type.addEventListener("change", function () { q.type = type.value; if (q.type === "scale" && !q.options) q.options = cfg.scale.join("\n"); draw(); });
      var req = el("input", { type: "checkbox", checked: !!q.req });
      req.addEventListener("change", function () { q.req = req.checked; });
      var opts = null;
      if (HAS[q.type]) {
        opts = el("textarea", { className: "inp qe-opts", rows: Math.min(8, Math.max(3, (q.options || "").split("\n").length + 1)), value: q.options || "", placeholder: "One option per line", disabled: !!q.fixed, "aria-label": "Options" });
        opts.addEventListener("input", function () { q.options = opts.value; });
      }
      function btn(label, title, fn, off) { var b = el("button", { type: "button", className: "btn tblbtn qe-icon", text: label, title: title, "aria-label": title, disabled: !!off }); b.addEventListener("click", fn); return b; }
      var li = el("li", { className: "qe-item" }, [
        el("div", { className: "qe-top" }, [el("span", { className: "qe-n", text: String(i + 1) }), text,
          btn("↑", "Move up", function () { qs.splice(i - 1, 0, qs.splice(i, 1)[0]); draw(i - 1); }, i === 0),
          btn("↓", "Move down", function () { qs.splice(i + 1, 0, qs.splice(i, 1)[0]); draw(i + 1); }, i === qs.length - 1),
          btn("✕", "Remove", function () { qs.splice(i, 1); draw(); })]),
        el("div", { className: "qe-meta" }, [type, el("label", { className: "check qe-req" }, [req, el("span", { text: " Must answer" })]), preview(q),
          q.group ? el("span", { className: "muted qe-group", text: "In: " + q.group }) : null, q.fixed ? el("span", { className: "muted", text: "Built-in: the wording can change" }) : null]),
        opts]);
      list.appendChild(li);
      if (focus === i) text.focus();
    });
  }
  document.querySelectorAll("[data-add]").forEach(function (b) {
    b.addEventListener("click", function () {
      var t = b.getAttribute("data-add");
      qs.push({ q: "", type: t, options: HAS[t] ? "" : undefined });
      draw(qs.length - 1);
    });
  });
  document.getElementById("qeForm").addEventListener("submit", function () {
    out.value = JSON.stringify(qs.map(function (q) {
      return { id: q.id, q: q.q, type: q.type, req: !!q.req, other: !!q.other, options: HAS[q.type] ? String(q.options || "").split("\n") : undefined };
    }));
  });
  draw();
})();
