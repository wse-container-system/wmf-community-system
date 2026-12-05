"use strict";
/**
 * Ride It Forward, for the people around the team:
 *  - a read-only manager view (no sign-in): the story of the event, sign-up numbers, sizes to order, every application and its story
 *  - emailing participants: each person gets what they chose (activities, rental bike, application, sizes) plus the plan for the day
 */
const crypto = require("crypto");
const { pool, audit } = require("./db");
const R = require("./rules");
const MAIL = require("./mailer");
const APPLY = require("./apply");
const { h, fmtTs } = require("./views");

module.exports = function rifShare(app, { need, page, actor, wrap, setFlash, limit }, RIF) {
  const { EVENT, DAY, ACTS, PLAN, CODE, RACE_URL, RENT_URL, COLLAB, loadText, saveText, planList } = RIF;
  const STAFF = need("admin", "coordinator");
  const base = (req) => `${req.protocol}://${req.get("host")}`;
  const para = (s) => h(s).replace(/\n/g, "<br>");

  // ---------- who signed up: applications and event day sign-ups, each with the other list's answers ----------
  const parseDay = (n) => {
    if (!n) return null;
    const [acts, rent] = String(n).split(" · ");
    const list = ACTS.map((a) => a.name).filter((x) => acts.includes(x));
    return list.length ? { acts: list, rental: /Yes/.test(rent || "") } : null;
  };
  async function people(list) {
    const id = list === "day" ? DAY : EVENT;
    const rows = (await pool.query(`SELECT p.id, p.member_id, p.notes, p.answers, p.selection, p.record_date,
        coalesce(m.full_name, p.member_name) AS name, coalesce(m.primary_email, p.member_email) AS email, coalesce(m.mobile, p.phone) AS mobile,
        (SELECT d.notes FROM participation d WHERE d.activity_id = $2 AND d.member_id = p.member_id AND d.voided_at IS NULL ORDER BY d.id DESC LIMIT 1) AS day_notes,
        (SELECT row_to_json(x) FROM (SELECT e.answers, e.selection FROM participation e WHERE e.activity_id = $3 AND e.member_id = p.member_id AND e.voided_at IS NULL ORDER BY e.id DESC LIMIT 1) x) AS app
      FROM participation p LEFT JOIN members m ON m.member_id = p.member_id
      WHERE p.activity_id = $1 AND p.voided_at IS NULL ORDER BY p.record_date, p.id`, [id, DAY, EVENT])).rows;
    return rows.map((r) => {
      const app = list === "day" ? r.app : { answers: r.answers, selection: r.selection };
      return { id: r.id, name: r.name || "—", first: String(r.name || "").trim().split(/\s+/)[0] || "there", email: R.normEmail(r.email) || "", mobile: r.mobile || "",
        day: parseDay(list === "day" ? r.notes : r.day_notes), app: app && app.answers ? app : null, at: r.record_date };
    });
  }
  const FILTERS = {
    apps: [["all", "Everyone"], ["selected", "Selected"], ["review", "To review"], ["notselected", "Not selected"]],
    day: [["all", "Everyone"], ["ride", "Community Ride"], ["yoga", "Yoga"], ["rental", "Rental bike"]],
  };
  const pick = (ps, list, who) => ps.filter((p) => {
    if (list === "apps") return who === "selected" ? p.app && p.app.selection === "Selected" : who === "notselected" ? p.app && p.app.selection === "Not selected" : who === "review" ? !(p.app && p.app.selection) : true;
    return who === "ride" ? p.day && p.day.acts.includes("Community Ride") : who === "yoga" ? p.day && p.day.acts.includes("Yoga") : who === "rental" ? p.day && p.day.rental : true;
  });

  // ---------- the email: their choices, then the day ----------
  function mail(p, t, note, link) {
    const L = [`Hi ${p.first},`, ""];
    if (note) L.push(note, "");
    L.push(`Thank you for being part of Ride It Forward. Here is everything for ${t.day_title}, ${t.day_when}.`, "", "YOUR DETAILS");
    if (p.day) {
      L.push(`• Activities: ${p.day.acts.join(" and ")}`);
      if (p.day.acts.includes("Community Ride")) L.push(`• Rental bike: ${p.day.rental ? "Yes" : "No, I'll bring my own"}`);
    } else L.push("• Activities: not chosen yet. Pick yours on the page below.");
    if (p.app) {
      const a = p.app.answers || {}, s = p.app.selection;
      L.push(`• Gear application: ${s === "Selected" ? "Selected! You'll receive your gear at the presentation." : s === "Not selected" ? "Thank you for sharing your story. We couldn't select everyone this round, and you are very welcome to join the day." : "Received. We'll let you know soon."}`);
      if (a.jersey_size || a.bib_size) L.push(`• Sizes: jersey ${a.jersey_size || "—"}, bib shorts ${a.bib_size || "—"}`);
    }
    L.push("", "THE DAY", `${t.day_when} · in collaboration with the ${COLLAB}`);
    for (const [tm, what, more] of PLAN) L.push(`${tm} am  ${what}${more ? ": " + more : ""}`);
    if (p.day && p.day.acts.includes("Community Ride")) {
      L.push("", "COMMUNITY RIDE", ACTS[0].text.split(" Register")[0], `Register on RaceResult with code ${CODE} for 50% off: ${RACE_URL}`, "Your Community Ride place is confirmed once you register there.");
      if (p.day.rental) L.push(`Book your rental bike: ${RENT_URL}`);
      L.push("By joining, you ride at your own risk and follow the ride leader.");
    }
    if (p.day && p.day.acts.includes("Yoga")) L.push("", "YOGA", `${ACTS[1].text} At Colnago Caffè, at 07:00 am.`);
    L.push("", `All the details: ${link}`, "", "See you there!", "WMN Moving FWD");
    return { subject: `${t.day_title} · ${t.day_when}: your details`, text: L.join("\n") };
  }
  // the follow-up for the women chosen for gear: congratulations, and come in person to receive it
  function chosenMail(p, t) {
    const L = [`Dear ${p.first},`, "",
      "Great news: you have been selected for the Ride It Forward initiative! Congratulations! 🎉", "",
      "We are thrilled to have you as part of this special day and can't wait to hand over your gear.", "",
      `IMPORTANT: Your presence is required tomorrow, ${t.day_when.replace(/,? 20\d\d$/, "").replace(",", "")}, to receive your items in person.`, "",
      "Please note that if you are unable to attend, the items will not be handed over and will be reallocated to another participant.", "",
      "Here's the plan for the day:", "",
      "🚴 07:00 AM – Community Ride (14 km / 29 km) · 32 AED with food & merchandise",
      "🧘 08:30 AM – Free Yoga at Colnago Caffè",
      "🎁 09:30 / 10:00 AM – Ride It Forward presentation & gear distribution at Colnago Caffè", "",
      "Please make sure to arrive on time for the activities you signed up for.", "",
      "If you have any questions or need to let us know about your attendance, please reply to this email.", "",
      "See you tomorrow!", "",
      "Warm regards,", "Rona", "Women Moving Forward"];
    return { subject: "You've Been Chosen! 🎉 Ride It Forward – See You Tomorrow", text: L.join("\n") };
  }
  const KINDS = [["details", "Their details & the day"], ["chosen", "You've been chosen 🎉"]];
  const compose = (o, p, t, link) => o.kind === "chosen" ? chosenMail(p, t) : mail(p, t, o.note, link);
  const DRAFT = {
    outlook: (to, m) => `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(to)}&subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.text)}`,
    gmail: (to, m) => `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.text)}`,
    mailto: (to, m) => `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.text)}`,
  };
  const APPS = [["outlook", "Outlook"], ["gmail", "Gmail"], ["mailto", "Mail app"]];
  // who was emailed, kept apart for each message so the follow-up doesn't show as already sent
  const logKey = (kind) => kind === "chosen" ? "rifMailedChosen" : "rifMailed";
  async function sentLog(kind) { const r = (await pool.query("SELECT value FROM settings WHERE key = $1", [logKey(kind)])).rows[0]; return (r && r.value) || {}; }
  async function markSent(ids, how, kind) {
    const v = await sentLog(kind), now = new Date().toISOString();
    for (const id of ids) v[id] = { at: now, how };
    await pool.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [logKey(kind), JSON.stringify(v)]);
  }
  const q = (o) => "?" + new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
  const readNote = (s) => String(s || "").replace(/\r/g, "").trim().slice(0, 600);
  const opts = (req) => {
    const src = { ...req.query, ...(req.body || {}) };
    const kind = src.kind === "chosen" ? "chosen" : "details";
    // the follow-up goes to applicants, and to the selected ones unless another filter is picked
    const list = kind === "chosen" ? "apps" : src.list === "day" ? "day" : "apps";
    const who = FILTERS[list].some(([k]) => k === src.who) ? src.who : kind === "chosen" && !src.who ? "selected" : "all";
    return { kind, list, who, note: readNote(src.note), via: APPS.some(([k]) => k === src.via) ? src.via : "outlook" };
  };

  app.get("/ride-it-forward/email", STAFF, wrap(async (req, res) => {
    const o = opts(req), t = await loadText(), link = base(req) + "/ride-it-forward";
    const all = await people(o.list), ps = pick(all, o.list, o.who), log = await sentLog(o.kind);
    const K = o.kind === "chosen" ? '<input type="hidden" name="kind" value="chosen">' : "";
    const dflt = o.kind === "chosen" ? "selected" : "all";
    const withEmail = ps.filter((p) => p.email), on = MAIL.configured();
    const sample = ps[0] || all[0] || { first: "Sara", day: { acts: ["Community Ride"], rental: false }, app: null };
    const href = (patch) => { const x = { ...o, ...patch }; return "/ride-it-forward/email" + q({ ...x, kind: x.kind === "chosen" ? "chosen" : "", who: x.who === (x.kind === "chosen" ? "selected" : "all") ? "" : x.who, via: x.via === "outlook" ? "" : x.via }); };
    const row = (p) => {
      const m = compose(o, p, t, link), s = log[p.id];
      const draft = p.email ? `/ride-it-forward/email/${p.id}/draft${q({ kind: o.kind === "chosen" ? "chosen" : "", list: o.list, note: o.note, via: o.via })}` : "";
      const wa = R.normPhone(p.mobile).length >= 9 ? `https://wa.me/${R.normPhone(p.mobile)}?text=${encodeURIComponent(m.text)}` : "";
      const what = [p.day ? p.day.acts.join(" + ") + (p.day.rental ? " · rental bike" : "") : "", p.app ? (p.app.selection || "To review") + (p.app.answers && p.app.answers.jersey_size ? ` · ${p.app.answers.jersey_size}/${p.app.answers.bib_size}` : "") : ""].filter(Boolean).join(" · ");
      return `<li><div><b>${h(p.name)}</b><br><span>${h(what || "No choices yet")}${s ? ` · <span class="badge good">Emailed ${fmtTs(s.at)}</span>` : ""}</span></div>
        <div class="toolbar">${!p.email ? '<span class="muted" style="font-size:13px">No email</span>'
          : on ? `<form method="post" action="/ride-it-forward/email/send" style="margin:0">${K}<input type="hidden" name="list" value="${o.list}"><input type="hidden" name="note" value="${h(o.note)}"><input type="hidden" name="id" value="${p.id}"><button class="btn tblbtn">${s ? "Send again" : "Send"}</button></form>`
          : `<a class="btn tblbtn" href="${h(draft)}" target="_blank" rel="noopener">${s ? "Draft again" : "Draft email"}</a>`}
          ${wa ? `<a class="btn tblbtn" href="${h(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ""}</div></li>`;
    };
    res.send(page(req, "Email participants", `<p class="muted" style="margin:0 0 6px"><a href="/ride-it-forward/manage">‹ Ride It Forward</a></p>
      <div class="grid">
      <section class="card c7"><div class="card-head"><div><h2>Email participants</h2>
        <p class="lead">${o.kind === "chosen" ? "The follow-up for the women chosen for gear: congratulations, and they must come in person tomorrow to receive it." : `Each person gets their own choices, then the plan for ${h(t.day_when)}.`}</p></div></div>
        <div class="toolbar" style="margin:0 0 8px"><span class="hint" style="margin-right:6px">Message:</span><div class="seg">${KINDS.map(([k, l]) => `<a class="${o.kind === k ? "on" : ""}" href="${href({ kind: k, list: "apps", who: k === "chosen" ? "selected" : "all", note: "" })}">${h(l)}</a>`).join("")}</div></div>
        ${o.kind === "chosen" ? "" : `<div class="toolbar" style="margin:0 0 8px"><div class="seg"><a class="${o.list === "apps" ? "on" : ""}" href="${href({ list: "apps", who: "all" })}">Applications</a><a class="${o.list === "day" ? "on" : ""}" href="${href({ list: "day", who: "all" })}">Event day sign-ups</a></div></div>`}
        <div class="toolbar" style="margin:0 0 12px"><div class="seg">${FILTERS[o.list].map(([k, l]) => `<a class="${o.who === k ? "on" : ""}" href="${href({ who: k })}">${l} (${pick(all, o.list, k).length})</a>`).join("")}</div></div>
        ${on ? `<form method="post" action="/ride-it-forward/email/send" style="margin:0 0 10px">${K}<input type="hidden" name="list" value="${o.list}"><input type="hidden" name="who" value="${o.who}"><input type="hidden" name="note" value="${h(o.note)}">
            <button class="btn primary" ${withEmail.length ? "" : "disabled"} data-confirm="Send the email to ${withEmail.length} ${withEmail.length === 1 ? "person" : "people"}?">Send to all ${withEmail.length} with an email</button></form>`
          : `<p class="hint" style="margin:0 0 10px">"Draft email" opens a ready-written email for one person. Draft in: <span class="seg" style="vertical-align:middle">${APPS.map(([k, l]) => `<a class="${o.via === k ? "on" : ""}" href="${href({ via: k })}">${l}</a>`).join("")}</span></p>`}
        <ul class="rv-list mail-who">${ps.map(row).join("") || '<li class="muted">Nobody in this list yet.</li>'}</ul>
        ${ps.length - withEmail.length ? `<p class="hint" style="margin:10px 0 0">${ps.length - withEmail.length} without an email: use WhatsApp, it sends the same message.</p>` : ""}</section>
      <section class="card c5"><h2>The message</h2>
        ${o.kind === "chosen" ? "" : `<form class="form" method="get" action="/ride-it-forward/email" style="margin:0 0 12px"><input type="hidden" name="list" value="${o.list}"><input type="hidden" name="who" value="${o.who === "all" ? "" : o.who}">${o.via !== "outlook" ? `<input type="hidden" name="via" value="${o.via}">` : ""}
          <label>Personal note at the top <span class="hint">(optional, for everyone)</span><textarea name="note" maxlength="600" rows="3" style="font:inherit">${h(o.note)}</textarea></label>
          <button class="btn">Update the message</button></form>`}
        <p class="hint" style="margin:0 0 6px">Preview for ${h(sample.first)}${ps[0] ? "" : " (example)"}:</p>
        <pre class="mail-preview"><b>${h(compose(o, sample, t, link).subject)}</b>

${h(compose(o, sample, t, link).text)}</pre>
        <p class="hint" style="margin:10px 0 0">${on ? `<span class="badge good">Sending on</span> from ${h(process.env.MAIL_FROM || process.env.SMTP_USER)}.` : `<span class="badge">Sending off</span> To send in one click, add SMTP_HOST, SMTP_USER and SMTP_PASS in Render.`} The text on the Ride It Forward page (date, title) comes from <a href="/ride-it-forward/manage">Page text</a>.</p></section>
      </div>`, { active: "/ride-it-forward/manage" }));
  }));
  app.get("/ride-it-forward/email/:id/draft", STAFF, wrap(async (req, res) => {
    const o = opts(req), t = await loadText();
    const p = (await people(o.list)).find((x) => x.id === +req.params.id);
    if (!p || !p.email) { setFlash(req, "err", "There's no email for this person."); return res.redirect("/ride-it-forward/email" + q({ kind: o.kind === "chosen" ? "chosen" : "", list: o.list })); }
    await markSent([p.id], "draft", o.kind);
    await audit(pool, actor(req), "rif.email.draft", "participation", String(p.id), null, { to: p.email }, null);
    res.redirect(DRAFT[o.via](p.email, compose(o, p, t, base(req) + "/ride-it-forward")));
  }));
  app.post("/ride-it-forward/email/send", STAFF, limit("rifmail", 120, 60 * 60e3, { perUser: true }), wrap(async (req, res) => {
    const o = opts(req), t = await loadText(), back = "/ride-it-forward/email" + q({ kind: o.kind === "chosen" ? "chosen" : "", list: o.list, who: o.who, note: o.note });
    if (!MAIL.configured()) { setFlash(req, "err", "Email sending isn't switched on: SMTP_HOST, SMTP_USER and SMTP_PASS aren't all set in Render."); return res.redirect(back); }
    const all = await people(o.list);
    const to = (req.body.id ? all.filter((p) => p.id === +req.body.id) : pick(all, o.list, o.who)).filter((p) => p.email);
    const ok = [], failed = [];
    for (const p of to) {
      try { await MAIL.send({ to: p.email, ...compose(o, p, t, base(req) + "/ride-it-forward") }); ok.push(p.id); } catch (e) { failed.push(p.name); }
    }
    if (ok.length) await markSent(ok, "sent", o.kind);
    await audit(pool, actor(req), "rif.email.send", "activity", o.list === "day" ? DAY : EVENT, null, { kind: o.kind, sent: ok.length, failed: failed.length }, null);
    setFlash(req, failed.length ? "err" : "ok", `Sent ${ok.length} ${ok.length === 1 ? "email" : "emails"}.${failed.length ? " Not sent: " + failed.join(", ") + "." : ""}`);
    res.redirect(back);
  }));

  // ---------- manager view: read-only, no sign-in ----------
  async function viewToken() {
    const t = await loadText();
    return t.view_token || (await saveText({ view_token: crypto.randomBytes(18).toString("base64url") })).view_token;
  }
  const viewOk = async (tok) => {
    const t = await loadText();
    return t.view_token && typeof tok === "string" && tok.length === t.view_token.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(t.view_token)) ? t : null;
  };
  app.post("/ride-it-forward/view-link/new", STAFF, wrap(async (req, res) => {
    await saveText({ view_token: crypto.randomBytes(18).toString("base64url") });
    await audit(pool, actor(req), "rif.view.reset", "settings", "rideItForward", null, null, null);
    setFlash(req, "ok", "New manager link made. The old link no longer opens.");
    res.redirect("/ride-it-forward/manage#manager-view");
  }));
  // the manager's approval of the plan: applications, sign-ups and sizes as they stood when she approved
  const approvalLine = (a) => a ? `<span class="badge good">✓ Approved</span> by <b>${h(a.by)}</b> · ${fmtTs(a.at)}` : '<span class="badge warn">Not approved yet</span>';
  const n = (v, one, many) => `${v} ${v === 1 ? one : many}`;
  const approvalSnap = (s) => s ? `${n(s.apps, "application", "applications")} (${s.selected} selected), ${n(s.day, "event day sign-up", "event day sign-ups")}, ${s.ride} Community Ride, ${s.yoga} Yoga, ${n(s.rental, "rental bike", "rental bikes")}` : "";
  app.post("/ride-it-forward/view/:tok/approve", limit("rifapprove", 30, 60 * 60e3), wrap(async (req, res) => {
    const t = await viewOk(req.params.tok);
    if (!t) return res.status(404).send(page(req, "Ride It Forward", `<section class="card"><h2>This link doesn't work</h2><p class="lead">Ask the WMF team to send it again.</p></section>`, { wide: false }));
    const apps = await people("apps"), day = await people("day");
    const cnt = (k) => day.filter((p) => p.day && (k === "rental" ? p.day.rental : p.day.acts.includes(k))).length;
    const a = { by: R.clean(req.body.who).slice(0, 80) || "Manager", note: readNote(req.body.note).slice(0, 400), at: new Date().toISOString(),
      snapshot: { apps: apps.length, selected: apps.filter((p) => p.app && p.app.selection === "Selected").length, day: day.length, ride: cnt("Community Ride"), yoga: cnt("Yoga"), rental: cnt("rental") } };
    await saveText({ view_approval: a });
    await audit(pool, a.by + " (manager view)", "rif.view.approve", "settings", "rideItForward", t.view_approval || null, a, null);
    res.redirect("/ride-it-forward/view/" + encodeURIComponent(req.params.tok) + "?approved=1#approve");
  }));
  app.get("/ride-it-forward/view/:tok", limit("rifview", 120, 60 * 60e3), wrap(async (req, res) => {
    const t = await viewOk(req.params.tok);
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
    if (!t) return res.status(404).send(page(req, "Ride It Forward", `<section class="card"><h2>This link doesn't work</h2><p class="lead">Ask the WMF team to send it again.</p></section>`, { wide: false }));
    const apps = await people("apps"), day = await people("day");
    const don = (await pool.query("SELECT items, received FROM gear_donations")).rows;
    const items = {}; for (const d of don) for (const i of d.items || []) items[i] = (items[i] || 0) + 1;
    const appRows = apps.map((p) => ({ answers: p.app && p.app.answers, selection: p.app && p.app.selection }));
    const sel = appRows.filter((r) => r.selection === "Selected").length;
    const show = ["selected", "review", "notselected"].includes(req.query.apps) ? req.query.apps : "all";
    const shown = pick(apps, "apps", show);
    const tokPath = "/ride-it-forward/view/" + encodeURIComponent(req.params.tok);
    const tile = (l, v, n) => `<div class="tile"><span class="lbl">${l}</span><span class="val">${v}</span>${n ? `<span class="note">${n}</span>` : ""}</div>`;
    const cnt = (k) => day.filter((p) => p.day && (k === "rental" ? p.day.rental : p.day.acts.includes(k))).length;
    const badge = (s) => s === "Selected" ? '<span class="badge good">Selected</span>' : s === "Not selected" ? '<span class="badge">Not selected</span>' : '<span class="badge warn">To review</span>';
    res.send(page(req, "Ride It Forward · overview", `<div class="rif" style="gap:14px">
      <section class="rif-hero"><p class="rif-kicker">WMN Moving FWD · overview</p><h2>Ride It Forward</h2>
        <p class="rif-tag">${para(t.tagline)}</p><p class="rif-sub">${para(t.intro)}</p>
        <p style="margin:12px 0 0"><a class="btn" style="background:#fff;color:#1d2340;border-color:#fff" href="#approve">${t.view_approval ? "✓ Approved · see details" : "Review and approve ↓"}</a></p></section>
      <section class="card"><h2>Where we are</h2>
        <div class="tiles">${tile("Applications", apps.length, `${sel} selected`)}${tile("Event day sign-ups", day.length)}${tile("Community Ride", cnt("Community Ride"))}${tile("Yoga", cnt("Yoga"))}${tile("Rental bikes", cnt("rental"))}${tile("Donations", don.length, `${don.filter((d) => d.received).length} received`)}</div></section>
      <section class="rif-day"><div class="rif-day-head"><span class="rif-date" aria-hidden="true"><small>DEC</small>6</span><div>
        <p class="rif-kicker">${h(t.day_when)} · Presentation Day</p><h2>${h(t.day_title)}</h2><p>${para(t.day_text)}</p></div></div>
        <div class="rif-panel"><h3>Approximate agenda</h3><p class="rif-collab">In collaboration with <b>${h(COLLAB)}</b></p>${planList()}</div>
        <div class="rif-panel"><h3>Activities</h3><div class="rif-acts">${ACTS.map((x) => `<div class="rif-act"><div class="rif-act-top"><b>${h(x.name)}</b>${x.tag ? `<span class="rif-pill">${h(x.tag)}</span>` : ""}</div><span>${h(x.text.split(" Register")[0])}${x.key === "ride" ? ` Discount code <b>${h(CODE)}</b> on RaceResult.` : ""}</span></div>`).join("")}</div></div></section>
      ${apps.length ? `<section class="card">${APPLY.sizesCard(appRows, req.query.sizes, (k) => `${tokPath}?sizes=${k}${show !== "all" ? "&apps=" + show : ""}#sizes`).replace('class="sizes-card"', 'class="sizes-card" id="sizes" style="border:0;padding:0;margin:0"')}</section>` : ""}
      <section class="card" id="apps"><div class="card-head"><div><h2>Applications and stories</h2><p class="lead">Beginners who applied for gear, in their own words.</p></div></div>
        <div class="toolbar" style="margin:0 0 12px"><div class="seg">${FILTERS.apps.map(([k, l]) => `<a class="${show === k ? "on" : ""}" href="${tokPath}${k === "all" ? "" : "?apps=" + k}#apps">${l} (${pick(apps, "apps", k).length})</a>`).join("")}</div></div>
        <div class="rv-apps">${shown.map((p) => { const a = (p.app && p.app.answers) || {}; return `<article class="rv-app"><div class="rv-app-top"><b>${h(p.name)}</b>${badge(p.app && p.app.selection)}</div>
          <span class="rv-meta">${h(a.experience || "")}${a.has_bike ? " · has a bike: " + h(a.has_bike) : ""} · jersey ${h(a.jersey_size || "—")} · bib shorts ${h(a.bib_size || "—")}${p.day ? " · on the day: " + h(p.day.acts.join(" + ")) : ""}</span>
          ${a.story ? `<p class="rv-story">${h(a.story)}</p>` : ""}${a.share_story ? '<span class="hint">OK to share (first name only)</span>' : ""}</article>`; }).join("") || '<p class="muted">No applications in this list.</p>'}</div></section>
      <section class="card"><h2>Event day sign-ups</h2>
        <ul class="rv-list">${day.map((p) => `<li><b>${h(p.name)}</b><span>${h(p.day ? p.day.acts.join(" + ") + (p.day.rental ? " · rental bike" : "") : "No activities chosen")}</span></li>`).join("") || '<li class="muted">No sign-ups yet.</li>'}</ul></section>
      ${don.length ? `<section class="card"><h2>Gear donated</h2><ul class="rv-list">${Object.entries(items).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<li><b>${h(k)}</b><span>${v}</span></li>`).join("")}</ul></section>` : ""}
      <section class="card rv-approve" id="approve"><h2>Your approval</h2>
        ${req.query.approved ? `<p class="flash ok" style="margin:0 0 10px">Thank you! Your approval is saved and the WMF team can see it in the Hub.</p>` : ""}
        <p style="margin:0 0 6px">${approvalLine(t.view_approval)}</p>
        ${t.view_approval ? `<p class="hint" style="margin:0 0 6px">At that time: ${h(approvalSnap(t.view_approval.snapshot))}.</p>${t.view_approval.note ? `<p class="rv-story" style="margin:0 0 6px">“${h(t.view_approval.note)}”</p>` : ""}` : ""}
        <p class="lead">Approving confirms the applications, the event day sign-ups and the sizes to order above, so the team can prepare the gear.${t.view_approval ? " If the numbers have changed since, you can approve again." : ""}</p>
        <form class="form" method="post" action="${tokPath}/approve" style="margin:0">
          <label>Your name<input name="who" required maxlength="80" autocomplete="name" value="${h((t.view_approval && t.view_approval.by) || "")}"></label>
          <label>Comment <span class="hint">(optional)</span><textarea name="note" maxlength="400" rows="2" style="font:inherit"></textarea></label>
          <button class="btn primary" style="width:100%">${t.view_approval ? "Approve again" : "Approve"}</button></form></section>
      <p class="hint" style="text-align:center">Overview for the WMF team's manager · updated live · contact details are not shown.</p>
    </div>`, { wide: false }));
  }));

  return { viewToken, approvalLine, approvalSnap };
};
