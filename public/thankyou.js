/* Thank-you email: copy the email (with its photo) for one Outlook email to everyone, and copy the addresses for Bcc. */
(function () {
  "use strict";
  var tpl = document.getElementById("email-html"), toast = document.getElementById("nToast");
  function say(t) { if (!toast) return; toast.textContent = t; setTimeout(function () { toast.textContent = ""; }, 4000); }
  function html() { return tpl ? (tpl.content ? tpl.content.textContent : tpl.textContent) : ""; }
  document.querySelectorAll("[data-copy]").forEach(function (b) {
    b.addEventListener("click", function () {
      var x = html(), div = document.createElement("div"); div.innerHTML = x;
      var p = window.ClipboardItem ? navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([x], { type: "text/html" }), "text/plain": new Blob([div.innerText || ""], { type: "text/plain" }) })])
        : navigator.clipboard.writeText(x);
      p.then(function () { say("Copied. Paste it into a new Outlook email."); }, function () { say("Your browser didn't allow copying. Try again."); });
    });
  });
  document.querySelectorAll("[data-copy-text]").forEach(function (b) {
    b.addEventListener("click", function () {
      navigator.clipboard.writeText(b.getAttribute("data-copy-text")).then(function () { say("Addresses copied. Paste them into Bcc."); }, function () { say("Your browser didn't allow copying."); });
    });
  });
})();
