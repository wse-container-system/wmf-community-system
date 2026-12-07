"use strict";
/**
 * A thank-you email for every event: a short, warm message ready for the people who came (or everyone who signed up),
 * with an optional photo from the day. Same way of sending as Ride It Forward's emails: one click when SMTP is set,
 * otherwise a ready-written draft in Outlook, Gmail or the Mail app, and WhatsApp for people without an email.
 * The photo is kept like the newsletter photos (newsletter_images, public /nl/img/<token>) so it shows in the inbox.
 * Each event's message, photo and who was thanked live in settings 'thankYou:<activity id>'.
 */
const crypto = require("crypto");
const multer = require("multer");
const U = require("./undo");
const MAIL = require("./mailer");
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const { h, fmtDate, fmtTs } = require("./views");

const IMG = /^image\/(jpeg|png|gif|webp)$/;
const TOKEN_RE = /^[\w-]{8,40}$/;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const keyOf = (id) => "thankYou:" + id;
const firstName = (n) => String(n || "").trim().split(/\s+/)[0] || "there";
const longDate = (d) => { if (!d) return ""; const s = String(d).slice(0, 10); return new Date(s + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }); };

/** The ready-made message: short and warm. {first} becomes each person's first name. */
function defaults(a, base) {
  return {
    subject: `Thank you for joining ${a.name} 💛`,
    text: [`Hi {first},`, "",
      `Thank you so much for joining us at ${a.name}${a.event_date ? " on " + longDate(a.event_date) : ""}. It was a joy to have you with us, and your energy made the day.`, "",
      "We hope to see you again soon. Our next rides and events are on the calendar:", `${base}/calendar`, "",
      "Warm regards,", "Rona", "Women Moving Forward"].join("\n"),
  };
}
const fill = (s, p) => String(s || "").replace(/\{first\}/g, p.first);

/** The email: the newsletter's look, made small. Links in the text become clickable. */
function renderHtml(msg, p, base) {
  const link = (s) => h(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#4a5bc4">${u}</a>`);
  const paras = fill(msg.text, p).split(/\n{2,}/).map((x) => `<p style="margin:0 0 14px">${link(x).replace(/\n/g, "<br>")}</p>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${h(fill(msg.subject, p))}</title></head>
<body style="margin:0;padding:0;background:#fbf7f4">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fbf7f4"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden">
  <tr><td style="height:6px;background:#8299eb;background-image:linear-gradient(90deg,#6fd3b3,#8299eb,#d86a57)"></td></tr>
  <tr><td align="center" style="padding:24px 32px 4px"><img src="${h(base)}/brand/wmf-logo.png" width="200" alt="WMN Moving FWD" style="display:block;width:200px;max-width:70%;height:auto;border:0"></td></tr>
  ${msg.photo && TOKEN_RE.test(msg.photo) ? `<tr><td style="padding:18px 32px 0"><img src="${h(base)}/nl/img/${h(msg.photo)}" width="536" alt="" style="display:block;width:100%;max-width:536px;height:auto;border:0;border-radius:10px"></td></tr>` : ""}
  <tr><td style="padding:20px 32px 10px;font:15px/1.6 Arial,sans-serif;color:#3f4460">${paras}</td></tr>
  <tr><td style="padding:14px 32px 22px;font:12px/1.5 Arial,sans-serif;color:#8a8ea3;border-top:1px solid #ece6e0;text-align:center">Women Moving Forward · <a href="${h(base)}/calendar" style="color:#8a8ea3">Calendar</a> · <a href="${h(base)}/events" style="color:#8a8ea3">Events</a></td></tr>
</table></td></tr></table></body></html>`;
}
/** Plain text for drafts and WhatsApp: they can't carry a picture, so the photo comes as a link. */
const plain = (msg, p, base) => fill(msg.text, p) + (msg.photo && TOKEN_RE.test(msg.photo) ? `\n\nA photo from the day: ${base}/nl/img/${msg.photo}` : "");

module.exports = function thankYou(app, { need, page, setFlash, actor, wrap, limit }) {
  const STAFF = need("admin", "coordinator");
  const baseOf = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
  const eventOf = async (id) => { const a = (await pool.query("SELECT * FROM activities WHERE activity_id = $1", [id])).rows[0]; return a && a.kind === "event" ? a : null; };
  async function stored(id) { const r = (await pool.query("SELECT value FROM settings WHERE key = $1", [keyOf(id)])).rows[0]; return (r && r.value) || {}; }
  async function message(a, base) { const s = await stored(a.activity_id), d = defaults(a, base); return { subject: s.subject || d.subject, text: s.text || d.text, photo: s.photo || null, sent: s.sent || {}, edited: !!s.text }; }
  async function people(id) {
    return (await pool.query(`SELECT p.id, p.status, coalesce(m.full_name, p.member_name) AS name, coalesce(m.primary_email, p.member_email) AS email, coalesce(m.mobile, p.phone) AS mobile
      FROM participation p LEFT JOIN members m ON m.member_id = p.member_id
      WHERE p.activity_id = $1 AND p.voided_at IS NULL ORDER BY coalesce(m.full_name, p.member_name), p.id`, [id])).rows
      .map((r) => ({ id: r.id, name: r.name || "—", first: firstName(r.name), email: R.normEmail(r.email) || "", mobile: r.mobile || "", came: r.status === "Attended" }));
  }
  const WHO = [["came", "Came"], ["all", "Everyone signed up"]];
  const pick = (ps, who) => who === "came" ? ps.filter((p) => p.came) : ps;
  const DRAFT = {
    outlook: (to, s, t) => `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(to)}&subject=${encodeURIComponent(s)}&body=${encodeURIComponent(t)}`,
    gmail: (to, s, t) => `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(s)}&body=${encodeURIComponent(t)}`,
    mailto: (to, s, t) => `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(s)}&body=${encodeURIComponent(t)}`,
  };
  const APPS = [["outlook", "Outlook"], ["gmail", "Gmail"], ["mailto", "Mail app"]];
  async function markSent(id, ids, how) {
    const k = keyOf(id), v = await stored(id), now = new Date().toISOString();
    v.sent = v.sent || {};
    for (const x of ids) v.sent[x] = { at: now, how };
    await pool.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [k, JSON.stringify(v)]);
  }
  const opts = (req, ps) => {
    const src = { ...req.query, ...(req.body || {}) };
    return { who: WHO.some(([k]) => k === src.who) ? src.who : ps.some((p) => p.came) ? "came" : "all", via: APPS.some(([k]) => k === src.via) ? src.via : "outlook" };
  };
  const q = (o) => { const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString(); return s ? "?" + s : ""; };

  app.get("/activities/:id/thank-you", STAFF, wrap(async (req, res) => {
    const a = await eventOf(req.params.id);
    if (!a) return res.redirect("/activities");
    const base = baseOf(req), msg = await message(a, base), all = await people(a.activity_id), o = opts(req, all);
    const ps = pick(all, o.who), withEmail = ps.filter((p) => p.email), on = MAIL.configured();
    const path = "/activities/" + encodeURIComponent(a.activity_id) + "/thank-you";
    const href = (patch) => { const x = { ...o, ...patch }; return path + q({ who: x.who, via: x.via === "outlook" ? "" : x.via }); };
    const sample = ps[0] || all[0] || { first: "Sara" };
    const row = (p) => {
      const s = msg.sent[p.id];
      const wa = R.normPhone(p.mobile).length >= 9 ? `https://wa.me/${R.normPhone(p.mobile)}?text=${encodeURIComponent(fill(msg.subject, p) + "\n\n" + plain(msg, p, base))}` : "";
      return `<li><div><b>${h(p.name)}</b><br><span>${p.came ? '<span class="badge good">Came</span>' : '<span class="badge">Signed up</span>'}${s ? ` <span class="badge good">Thanked ${fmtTs(s.at)}</span>` : ""}</span></div>
        <div class="toolbar">${!p.email ? '<span class="muted" style="font-size:13px">No email</span>'
          : on ? `<form method="post" action="${path}/send" style="margin:0"><input type="hidden" name="who" value="${o.who}"><input type="hidden" name="id" value="${p.id}"><button class="btn tblbtn">${s ? "Send again" : "Send"}</button></form>`
          : `<a class="btn tblbtn" href="${h(`${path}/${p.id}/draft${q({ who: o.who, via: o.via })}`)}" target="_blank" rel="noopener">${s ? "Draft again" : "Draft email"}</a>`}
          ${wa ? `<a class="btn tblbtn" href="${h(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ""}</div></li>`;
    };
    const bcc = withEmail.map((p) => p.email).join("; ");
    const group = { ...msg, text: msg.text.replace(/\{first\}/g, "ladies") };
    const tok = msg.photo && TOKEN_RE.test(msg.photo) ? msg.photo : "";
    res.send(page(req, "Thank-you email", `<p class="muted" style="margin:0 0 6px"><a href="/activities/${encodeURIComponent(a.activity_id)}/signups">‹ ${h(a.name)}</a></p>
      <div class="grid">
      <section class="card c5"><div class="card-head"><div><h2>Thank-you email</h2><p class="lead">${h(a.name)}${a.event_date ? " · " + fmtDate(a.event_date) : ""}. Each person gets the message with their first name.</p></div></div>
        <div class="toolbar" style="margin:0 0 12px"><div class="seg">${WHO.map(([k, l]) => `<a class="${o.who === k ? "on" : ""}" href="${href({ who: k })}">${l} (${pick(all, k).length})</a>`).join("")}</div></div>
        ${on ? `<form method="post" action="${path}/send" style="margin:0 0 10px"><input type="hidden" name="who" value="${o.who}">
            <button class="btn primary" ${withEmail.length ? "" : "disabled"} data-confirm="Send the thank-you to ${withEmail.length} ${withEmail.length === 1 ? "person" : "people"}?">Send to all ${withEmail.length} with an email</button></form>`
          : `<p class="hint" style="margin:0 0 10px">"Draft email" opens the thank-you, ready to send, for one person. Draft in: <span class="seg" style="vertical-align:middle">${APPS.map(([k, l]) => `<a class="${o.via === k ? "on" : ""}" href="${href({ via: k })}">${l}</a>`).join("")}</span></p>`}
        <ul class="rv-list mail-who">${ps.map(row).join("") || `<li class="muted">${o.who === "came" ? 'Nobody is marked as came yet. Tick who came on the <a href="/activities/' + encodeURIComponent(a.activity_id) + '/signups">sign-up list</a>, or pick “Everyone signed up”.' : "Nobody signed up for this event yet."}</li>`}</ul>
        ${ps.length - withEmail.length ? `<p class="hint" style="margin:10px 0 0">${ps.length - withEmail.length} without an email: WhatsApp sends the same message.</p>` : ""}
        ${!on && withEmail.length ? `<details class="ty-group"><summary>One email to everyone, with the photo</summary>
          <p class="hint" style="margin:8px 0">Copy the email, paste it into a new Outlook email and put these addresses in <b>Bcc</b>. It starts “Hi ladies” instead of each name.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary" type="button" data-copy="html">Copy email with photo</button><button class="btn" type="button" data-copy-text="${h(bcc)}">Copy ${withEmail.length} addresses</button></div>
          <p class="toast" id="nToast" role="status"></p></details>` : ""}
        <p class="hint" style="margin:12px 0 0">${on ? `<span class="badge good">Sending on</span> from ${h(process.env.MAIL_FROM || process.env.SMTP_USER)}. The photo shows in the email.` : `<span class="badge">Sending off</span> Drafts are plain text, so the photo comes as a link. To send in one click with the photo showing, add SMTP_HOST, SMTP_USER and SMTP_PASS in Render.`}</p></section>
      <section class="card c7"><h2>The message</h2>
        <form class="form" method="post" action="${path}" enctype="multipart/form-data" id="nlForm"><input type="hidden" name="who" value="${o.who}">
          <div class="nl-hero"><span class="nl-lbl">Photo from the day <span class="hint">(optional, shows at the top of the email)</span></span>
            <div class="nl-photo" data-photo><img class="nl-thumb" alt="" ${tok ? `src="/nl/img/${h(tok)}"` : "hidden"}>
              <label class="btn tblbtn nl-pick">${tok ? "Change photo" : "Add a photo"}<input type="file" name="photo_file" accept="image/*" class="sr"></label>
              ${tok ? '<label class="check nl-rm"><input type="checkbox" name="photo_rm" value="1"> <span>Remove photo</span></label>' : ""}</div></div>
          <label>Subject<input name="subject" required maxlength="160" value="${h(msg.subject)}"></label>
          <label>Message <span class="hint">({first} becomes each person's first name)</span><textarea name="text" rows="12" maxlength="3000" style="font:inherit">${h(msg.text)}</textarea></label>
          <p class="hint" id="nlPhotoMsg" style="margin:0">Photos are made smaller before upload.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary">Save</button>${msg.edited ? '<button class="btn" name="reset" value="1">Back to the ready-made text</button>' : ""}</div></form>
        <p class="hint" style="margin:16px 0 6px">Preview for ${h(sample.first)}${ps[0] || all[0] ? "" : " (example)"} · <b>${h(fill(msg.subject, sample))}</b></p>
        <div id="email-preview" class="ty-preview">${renderHtml(msg, sample, base).replace(/^[\s\S]*<body[^>]*>/, "").replace(/<\/body>[\s\S]*$/, "")}</div>
        <template id="email-html">${h(renderHtml(group, { first: "ladies" }, base))}</template></section>
      </div>`, { active: "/activities", scripts: `<script src="/nlphotos.js"></script><script src="/thankyou.js"></script>` }));
  }));

  app.post("/activities/:id/thank-you", STAFF, upload.single("photo_file"), wrap(async (req, res) => {
    const a = await eventOf(req.params.id);
    if (!a) return res.redirect("/activities");
    const b = req.body, k = keyOf(a.activity_id), f = req.file && IMG.test(req.file.mimetype) ? req.file : null;
    const uid = await tx(async (c) => {
      const w = await U.watch(c, [["settings", "key = $1", [k]]]);
      const cur = ((await c.query("SELECT value FROM settings WHERE key = $1", [k])).rows[0] || {}).value || {};
      const v = { ...cur };
      if (b.reset) { delete v.subject; delete v.text; }
      else {
        const d = defaults(a, baseOf(req)), subject = R.clean(b.subject).slice(0, 160), text = String(b.text || "").replace(/\r/g, "").trim().slice(0, 3000);
        if (subject && subject !== d.subject) v.subject = subject; else delete v.subject;
        if (text && text !== d.text) v.text = text; else delete v.text;
      }
      if (f) {
        const t = crypto.randomBytes(12).toString("base64url");
        await c.query("INSERT INTO newsletter_images (token, newsletter_id, mime, data, bytes, created_by) VALUES ($1,NULL,$2,$3,$4,$5)", [t, f.mimetype, f.buffer, f.size, actor(req)]);
        v.photo = t;
      } else if (b.photo_rm) delete v.photo;
      await c.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [k, JSON.stringify(v)]);
      return U.save(c, actor(req), `Thank-you email for ${a.name} edited`, w);
    });
    setFlash(req, req.file && !f ? "err" : "ok", req.file && !f ? "Saved, but the file was not a photo (use JPG or PNG)." : b.reset ? "Back to the ready-made text." : "Saved.", uid);
    res.redirect(`/activities/${encodeURIComponent(a.activity_id)}/thank-you${q({ who: R.clean(b.who) })}`);
  }));

  app.get("/activities/:id/thank-you/:pid/draft", STAFF, wrap(async (req, res) => {
    const a = await eventOf(req.params.id);
    if (!a) return res.redirect("/activities");
    const base = baseOf(req), msg = await message(a, base), all = await people(a.activity_id), o = opts(req, all);
    const p = all.find((x) => x.id === +req.params.pid);
    if (!p || !p.email) { setFlash(req, "err", "There's no email for this person."); return res.redirect(`/activities/${encodeURIComponent(a.activity_id)}/thank-you`); }
    await markSent(a.activity_id, [p.id], "draft");
    await audit(pool, actor(req), "thankyou.draft", "participation", String(p.id), null, { activity: a.activity_id }, null);
    res.redirect(DRAFT[o.via](p.email, fill(msg.subject, p), plain(msg, p, base)));
  }));

  app.post("/activities/:id/thank-you/send", STAFF, limit("thankyou", 200, 60 * 60e3, { perUser: true }), wrap(async (req, res) => {
    const a = await eventOf(req.params.id);
    if (!a) return res.redirect("/activities");
    const base = baseOf(req), msg = await message(a, base), all = await people(a.activity_id), o = opts(req, all);
    const back = `/activities/${encodeURIComponent(a.activity_id)}/thank-you${q({ who: o.who })}`;
    if (!MAIL.configured()) { setFlash(req, "err", "Email sending isn't switched on: SMTP_HOST, SMTP_USER and SMTP_PASS aren't all set in Render."); return res.redirect(back); }
    const to = (req.body.id ? all.filter((p) => p.id === +req.body.id) : pick(all, o.who)).filter((p) => p.email);
    const ok = [], failed = [];
    for (const p of to) {
      try { await MAIL.send({ to: p.email, subject: fill(msg.subject, p), text: plain(msg, p, base), html: renderHtml(msg, p, base) }); ok.push(p.id); } catch (e) { failed.push(p.name); }
    }
    if (ok.length) await markSent(a.activity_id, ok, "sent");
    await audit(pool, actor(req), "thankyou.send", "activity", a.activity_id, null, { sent: ok.length, failed: failed.length }, null);
    setFlash(req, failed.length ? "err" : "ok", `Sent ${ok.length} thank-you ${ok.length === 1 ? "email" : "emails"}.${failed.length ? " Not sent: " + failed.join(", ") + "." : ""}`);
    res.redirect(back);
  }));
};
module.exports.renderHtml = renderHtml;
module.exports.defaults = defaults;
