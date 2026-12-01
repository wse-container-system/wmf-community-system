/* Newsletter photos: show the chosen photo straight away and make it smaller (about 1200 px wide) before upload. */
(function () {
  "use strict";
  var form = document.getElementById("nlForm"); if (!form) return;
  var msg = document.getElementById("nlPhotoMsg");
  function shrink(file) {
    return new Promise(function (resolve) {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return resolve(file);
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        if (img.naturalWidth <= 1200 && file.size < 400000) { URL.revokeObjectURL(url); return resolve(file); }
        var k = Math.min(1, 1200 / img.naturalWidth), c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob(function (b) { resolve(b && b.size < file.size ? new File([b], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file); }, "image/jpeg", 0.85);
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }
  form.addEventListener("change", function (e) {
    var input = e.target;
    if (input.type !== "file" || !input.files.length) return;
    var box = input.closest("[data-photo]"), thumb = box.querySelector(".nl-thumb"), rm = box.querySelector("input[type=checkbox]");
    if (rm) rm.checked = false;
    var f = input.files[0];
    thumb.src = URL.createObjectURL(f); thumb.hidden = false;
    input.parentNode.firstChild.textContent = "Change photo";
    shrink(f).then(function (small) {
      if (small !== f && window.DataTransfer) { try { var dt = new DataTransfer(); dt.items.add(small); input.files = dt.files; } catch (err) { /* keep the original */ } }
      if (msg) msg.textContent = "Photo ready. Press Save to add it to the email.";
    });
  });
})();
