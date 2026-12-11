"use strict";
/** Ride It Forward: one public page (QR code at the drop area + social media link) with two choices: donate gear or apply. */
const crypto = require("crypto");
const { pool, tx, audit, nextNumber } = require("./db");
const R = require("./rules");
const { h, fmtDate, fmtTs } = require("./views");

// The round that is running now. Each round has its own applications, event day list, donations and page text;
// earlier rounds (6 December 2026: ACT-RIDE-IT-FORWARD / -DAY, donations 'dec6', settings 'rideItForward') stay as they were.
const EDITION = "festive";
const EVENT = "ACT-RIDE-IT-FORWARD-FESTIVE";
const DAY = "ACT-RIDE-IT-FORWARD-FESTIVE-DAY"; // plain sign-up for the event day
const TEXT_KEY = "rideItForwardFestive";
const ITEMS = ["Helmet", "Jersey", "Bib shorts", "Gloves", "Cycling shoes", "Lights", "Water bottle", "Other"];
// ---------- Saturday 19 December: what to join, and the plan for the morning ----------
const RENT_URL = "https://app.booking.bike.rent/book?store=wolfis";
const DATE_BADGE = ["DEC", "19"];
const WHERE = "Colnago Caffè, Hudayriyat Island";
const ACTS = [
  { key: "ride", name: "Community Ride", tag: "8:00 AM · all levels", text: "A festive ride for every level, from beginners to advanced. We ride together and nobody is left behind." },
  { key: "games", name: "Festive Games", tag: "9:00 AM · Colnago Caffè", text: "Festive games at Colnago Caffè, then the Ride It Forward moment: cycling gear for our beginner riders." },
];
const PLAN = [
  ["08:00", "Community Ride", "Open to all, beginners to advanced"],
  ["09:00", "Festive Games", "At Colnago Caffè"],
  ["Then", "Ride It Forward", "Presentation of cycling gear to our beginner riders"],
];
const planList = () => `<ol class="rif-plan">${PLAN.map(([tm, what, more]) => `<li><time>${h(tm)}${/^\d/.test(tm) ? "<small>am</small>" : ""}</time><div><b>${h(what)}</b>${more ? `<span>${h(more)}</span>` : ""}</div></li>`).join("")}</ol>`;
/** Read the event day choices from a form: { acts: ["Community Ride", ...], rental } or null when nothing was picked. */
function readDay(b) {
  const keys = [].concat((b && b.day_act) || []);
  const acts = ACTS.filter((a) => keys.includes(a.key)).map((a) => a.name);
  return acts.length ? { acts, rental: acts.includes("Community Ride") && b.rental === "yes" } : null;
}
const dayNote = (d) => d ? `${d.acts.join(", ")} · Rental bike: ${d.rental ? "Yes" : "No"}` : null;
/** The activity tick boxes and the rental bike question (used on the page and inside the donate / apply forms). */
function dayPicker(v = {}, legend = "What will you join?") {
  const keys = [].concat(v.day_act || []);
  return `<fieldset class="rif-pick"><legend>${h(legend)}</legend>
    ${ACTS.map((a) => `<label class="check"><input type="checkbox" name="day_act" value="${a.key}" ${keys.includes(a.key) ? "checked" : ""}> <span><b>${h(a.name)}</b>${a.tag ? ` <span class="rif-pill">${h(a.tag)}</span>` : ""}</span></label>`).join("")}
    <p class="rif-q">Do you need a rental bike? <span class="hint">(for the ride)</span></p>
    <div class="rif-yn"><label class="check"><input type="radio" name="rental" value="no" ${v.rental !== "yes" ? "checked" : ""}> <span>No, I have a bike</span></label>
      <label class="check"><input type="radio" name="rental" value="yes" ${v.rental === "yes" ? "checked" : ""}> <span>Yes, I'll rent one</span></label></div></fieldset>`;
}
/** Next step after picking: book a rental bike. */
function nextSteps(d) {
  if (!d || !d.rental) return "";
  return `<div class="rif-next"><a class="btn primary" href="${RENT_URL}" target="_blank" rel="noopener">Book your rental bike at Wolfi's ↗</a></div>
    <p class="rif-note">Rental bikes are limited, so book early.</p>`;
}
const SOURCE = "Festive Ride It Forward";
const COLLECT = ["Jerseys, cycling shorts, gloves and socks", "Shoes, sunglasses and water bottles", "Lights, reflectors, saddle bags and basic tools", "Other clean, safe and usable cycling accessories"];

// ---------- page text: editable by the team, and by the manager through a review link (no sign-in) ----------
const TEXT = [
  ["tagline", "Tagline", "'Tis the season of giving. Share the joy of cycling and help someone take their next step.", 160],
  ["intro", "Intro", "Following the success of Ride It Forward, we're back to support our beginner riders. Have cycling items that are used but not abused? Give them a new home. New to cycling? Apply and let us know what it would mean for you to receive cycling gear.", 500],
  ["donate", "“I have gear to give” text", "Used but not abused? Give your cycling items a new home and help a beginner ride with confidence.", 400],
  ["day_title", "Event day: title", "Festive Ride It Forward", 120],
  ["day_when", "Event day: date", "Saturday, 19 December 2026", 120],
  ["day_text", "Event day: text", "Our festive WMF community ride, open to everyone from beginners to advanced. Ride with us, stay for the festive games and cheer on our beginner riders as they receive their cycling gear.", 600],
  ["dropoff", "Where to drop donations", "Drop your items at Wolfi's reception, Hudayriyat Island, by Wednesday 17 December.", 300],
];
async function loadText() {
  const r = (await pool.query("SELECT value FROM settings WHERE key = $1", [TEXT_KEY])).rows[0];
  const v = (r && r.value) || {};
  return { ...Object.fromEntries(TEXT.map(([k, , d]) => [k, d])), ...v };
}
async function saveText(patch) {
  const cur = await loadText();
  const next = { ...cur, ...patch };
  await pool.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [TEXT_KEY, JSON.stringify(next)]);
  return next;
}
async function reviewToken() {
  const t = await loadText();
  return t.token || (await saveText({ token: crypto.randomBytes(18).toString("base64url") })).token;
}
const approved = (t) => t.approved_at && (!t.edited_at || t.approved_at >= t.edited_at);
const status = (t) => approved(t) ? `<span class="badge good">Approved by ${h(t.approved_by)} · ${fmtTs(t.approved_at)}</span>`
  : `<span class="badge">${t.approved_at ? "Changed since approval" : "Waiting for approval"}</span>`;
function textForm(t, action, extra = "", buttons = `<button class="btn primary">Save changes</button>`) {
  return `<form class="form" method="post" action="${action}">
    ${TEXT.map(([k, label, , max]) => max > 200 ? `<label>${h(label)}<textarea name="${k}" maxlength="${max}" rows="4" style="font:inherit">${h(t[k])}</textarea></label>`
      : `<label>${h(label)}<input name="${k}" maxlength="${max}" value="${h(t[k])}"></label>`).join("")}
    ${extra}<div style="display:flex;gap:8px;flex-wrap:wrap">${buttons}</div></form>`;
}
const readText = (b) => Object.fromEntries(TEXT.map(([k, , d, max]) => [k, String(b[k] == null ? "" : b[k]).replace(/\r/g, "").trim().slice(0, max) || d]));
const para = (s) => h(s).replace(/\n/g, "<br>");

/** Add someone to the event day list (finds or creates the WMF member). Returns false if the day is closed. */
async function markAttending(c, f, source, day) {
  const d = (await c.query("SELECT * FROM activities WHERE activity_id = $1 AND registration_open AND status = 'Active' AND (event_date IS NULL OR event_date >= $2::date)", [DAY, R.todayLocal()])).rows[0];
  if (!d) return false;
  const email = R.normEmail(f.email);
  let m = (email && await R.findMember(c, { email })) || await R.findMember(c, { phone: f.mobile });
  if (!m) m = await R.createMember(c, { full_name: f.full_name, email, mobile: f.mobile, waiver_consent: true }, "public", source);
  const r = await R.addParticipation(c, { member: m, recordType: "Event Registration", date: R.nowLocal(), activityId: DAY, activityName: d.name,
    activityType: d.activity_type || "Event Registration", status: "Registered", source, notes: dayNote(day), dedupeKey: `event|${m.member_id}|${DAY}` }, "public");
  // signing up again with other choices updates them
  if (r.duplicate && day) await c.query("UPDATE participation SET notes = $2 WHERE id = $1", [r.row.id, dayNote(day)]);
  return true;
}
// ---------- remember who this is (after they apply, donate or attend), so "I'm attending" is one tap ----------
const SECRET = process.env.SESSION_SECRET || "dev-only-secret";
const sig = (v) => crypto.createHmac("sha256", SECRET).update("rif|" + v).digest("base64url").slice(0, 16);
function rememberMe(res, f, day) {
  const v = Buffer.from(JSON.stringify({ n: R.clean(f.full_name), m: R.clean(f.mobile), e: R.normEmail(f.email) || "", g: day ? 1 : 0, ed: EDITION, ...(day && day.acts ? { a: day.acts, r: day.rental ? 1 : 0 } : {}) })).toString("base64url");
  res.cookie("rif_me", v + "." + sig(v), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 365 * 864e5, path: "/" });
}
function whoAmI(req) {
  const raw = String(req.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith("rif_me="));
  if (!raw) return null;
  const [v, s2] = raw.slice(7).split(".");
  if (!v || !s2 || s2.length !== 16 || !crypto.timingSafeEqual(Buffer.from(s2), Buffer.from(sig(v)))) return null;
  try { const o = JSON.parse(Buffer.from(v, "base64url").toString()); return o && o.n && o.m ? o : null; } catch (e) { return null; }
}
const attendBox = (v = {}) => `<div class="rif-inform">${dayPicker(v, "Joining us on Saturday 19 December? (optional)")}
  <p class="hint" style="margin:0">By joining the ride, you ride at your own risk and follow the ride leader.</p></div>`;

async function applyOpen() {
  const e = (await pool.query("SELECT * FROM activities WHERE activity_id = $1", [EVENT])).rows[0];
  const today = R.todayLocal();
  const open = e && e.registration_open && e.status === "Active" && (!e.event_date || e.event_date >= today) && (!e.apply_until || e.apply_until >= today);
  return { e, open };
}

function donateForm(v = {}, err, t = {}) {
  const items = [].concat(v.items || []);
  return `<section class="card"><h2>Give your gear a new home</h2>
    <p class="lead">Thank you for riding it forward! Tell us what you're giving, so we can match it with a beginner rider. Used is perfect, as long as it's clean, safe and ready to ride.</p>
    ${t.dropoff ? `<p class="rif-drop"><span aria-hidden="true">📍</span><span><b>Drop-off</b>${para(t.dropoff)}</span></p>` : ""}
    ${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}
    <form class="form" method="post" action="/ride-it-forward/donate">
      <label>Full name<input name="full_name" required maxlength="120" value="${h(v.full_name)}" autocomplete="name"></label>
      <div class="row2"><label>Mobile<input name="mobile" required maxlength="30" value="${h(v.mobile)}" autocomplete="tel" inputmode="tel"></label>
        <label>Email <span class="hint">(optional)</span><input name="email" type="email" maxlength="160" value="${h(v.email)}" autocomplete="email"></label></div>
      <fieldset style="border:1px solid var(--line);border-radius:10px;padding:10px 12px"><legend style="font-weight:600;color:var(--ink-2);font-size:14px">What are you giving?</legend>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:4px 12px">${ITEMS.map((g) => `<label class="check"><input type="checkbox" name="items" value="${h(g)}" ${items.includes(g) ? "checked" : ""}> <span>${h(g)}</span></label>`).join("")}</div></fieldset>
      <label>Sizes and details <span class="hint">(helps us match it: e.g. jersey M, bib shorts S, shoes 39)</span><textarea name="details" maxlength="600" rows="3">${h(v.details)}</textarea></label>
      <label class="check"><input type="checkbox" name="condition" value="1" required ${v.condition ? "checked" : ""}> <span>My items are clean, safe and in good condition (used, not abused).</span></label>
      ${attendBox(v)}
      <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-5000px" aria-hidden="true">
      <button class="btn primary big">Give my gear</button>
    </form><p style="margin:12px 0 0"><a href="/ride-it-forward">Back</a></p></section>`;
}

module.exports = function rideForward(app, { need, page, actor, wrap, limit, qrPng, qrDataUrl, setFlash }) {
  const SHARE = require("./rifshare")(app, { need, page, actor, wrap, limit, setFlash }, { EVENT, DAY, EDITION, ACTS, PLAN, RENT_URL, WHERE, DATE_BADGE, loadText, saveText, planList });
  const STAFF = need("admin", "coordinator");
  const pub = (req, title, body) => page(req, title, body, { wide: false, active: "/ride-it-forward" });
  const link = (req) => `${req.protocol}://${req.get("host")}/ride-it-forward`;

  // ---------- public landing page ----------
  app.post("/ride-it-forward/attend", limit("attend", 10, 60 * 60e3), wrap(async (req, res) => {
    const b = req.body || {};
    if (b.website) return res.redirect("/ride-it-forward");
    const me = whoAmI(req);
    const f = me && !b.full_name ? { full_name: me.n, mobile: me.m, email: me.e } : { full_name: R.clean(b.full_name), mobile: R.clean(b.mobile) };
    if (!R.clean(f.full_name) || R.normPhone(f.mobile).length < 9) return res.redirect("/ride-it-forward?going=check#day");
    const day = readDay(b);
    if (!day) return res.redirect("/ride-it-forward?going=pick#day");
    const ok = await tx((c) => markAttending(c, f, SOURCE, day));
    if (ok) rememberMe(res, f, day);
    res.redirect("/ride-it-forward?going=" + (ok ? "yes" : "closed") + "#day");
  }));
  app.get("/ride-it-forward", wrap(async (req, res) => {
    const { e, open } = await applyOpen();
    const t = await loadText(), me = whoAmI(req);
    // who is already going, and with which activities (an older sign-up without choices is asked to pick)
    const going = me && me.g && me.a && me.ed === EDITION ? { acts: me.a, rental: !!me.r } : null;
    const pre = ACTS.some((x) => x.key === req.query.join) ? req.query.join : ""; // "I'm attending" on an activity card
    const err = req.query.going === "check" ? "Please add your name and mobile." : req.query.going === "pick" ? "Please tick the ride, the games or both." : "";
    const attendForm = (who, v) => `<form class="form rif-attend" method="post" action="/ride-it-forward/attend">
      ${err ? `<p class="flash err" role="alert" style="margin:0">${err}</p>` : ""}
      ${who ? "" : `<div class="rif-attend-row"><input class="inp" name="full_name" required maxlength="120" placeholder="Your name" autocomplete="name" aria-label="Your name">
        <input class="inp" name="mobile" required maxlength="30" placeholder="Mobile" autocomplete="tel" inputmode="tel" aria-label="Mobile"></div>`}
      ${dayPicker({ day_act: [...(v.acts ? ACTS.filter((x) => v.acts.includes(x.name)).map((x) => x.key) : []), ...(pre ? [pre] : [])], rental: v.rental ? "yes" : "no" })}
      <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-5000px" aria-hidden="true">
      <button class="btn primary">${who ? "I'm coming" : "Count me in"}</button>
      <span class="rif-note">${who ? "As " + h(who.n) + ". " : ""}By joining the ride, you ride at your own risk and follow the ride leader.</span></form>`;
    const day = (await pool.query("SELECT 1 FROM activities WHERE activity_id = $1 AND registration_open AND status = 'Active' AND (event_date IS NULL OR event_date >= $2::date)", [DAY, R.todayLocal()])).rows[0];
    res.send(pub(req, t.day_title, `<div class="rif">
      <section class="rif-hero">
        <p class="rif-kicker">WMN Moving FWD · Festive edition</p>
        <h2>${h(t.day_title)}</h2>
        <p class="rif-tag">${para(t.tagline)}</p>
        <p class="rif-sub">${para(t.intro)}</p>
        <ul class="rif-facts"><li>📅 ${h(t.day_when.replace(/,? 20\d\d$/, ""))}</li><li>📍 ${h(WHERE)}</li><li>🚴 8:00 AM</li></ul>
      </section>
      <p class="rif-q rif-ask">How would you like to take part?</p>
      <div class="rif-choices">
        <a class="rif-choice" href="/ride-it-forward/donate">
          <span class="rif-ic" aria-hidden="true">🎁</span>
          <b>I have gear to give</b>
          <span>${para(t.donate)}</span>
          <span class="btn primary">Give my gear</span><span class="rif-note">Takes 1 minute</span></a>
        ${open ? `<a class="rif-choice" href="/events/${EVENT}">
          <span class="rif-ic" aria-hidden="true">🚲</span>
          <b>I'm a beginner: ready to start</b>
          <span>New to cycling? Apply and let us know what it would mean for you to receive cycling gear. Selected riders get theirs in person on ${h(t.day_when.replace(/,? 20\d\d$/, ""))}.</span>
          <span class="rif-story"><b>Tell us your story</b>What inspires you to ride? How would it help you start?</span>
          <span class="btn primary">Apply for gear</span>${e.apply_until ? `<span class="rif-note">Apply by ${fmtDate(e.apply_until)}</span>` : ""}</a>`
        : `<div class="rif-choice off"><span class="rif-ic" aria-hidden="true">🚲</span><b>I'm a beginner: ready to start</b>
          <span>Applications are closed for now. Thank you to everyone who shared their story. You're still very welcome to ride with us on the day.</span></div>`}
      </div>
      <p class="rif-just"><a href="#day">Just want to ride and celebrate? Join us on ${h(t.day_when.replace(/,? 20\d\d$/, ""))} ↓</a></p>
      <section class="rif-day" id="day"><div class="rif-day-head"><span class="rif-date" aria-hidden="true"><small>${DATE_BADGE[0]}</small>${DATE_BADGE[1]}</span><div>
        <p class="rif-kicker">${h(t.day_when)} · ${h(WHERE)}</p><h2>${h(t.day_title)}</h2><p>${para(t.day_text)}</p></div></div>
        <div class="rif-panel"><h3>Event schedule</h3>
          ${planList()}</div>
        <div class="rif-panel"><h3>Join us</h3>
          <div class="rif-acts">${ACTS.map((x) => `<div class="rif-act"><div class="rif-act-top"><b>${h(x.name)}</b>${x.tag ? `<span class="rif-pill">${h(x.tag)}</span>` : ""}</div>
            <span>${h(x.text)}</span>
            ${x.key === "ride" ? `<div class="rif-links"><a href="${RENT_URL}" target="_blank" rel="noopener">Need a bike? Rent one at Wolfi's ↗</a></div>` : ""}</div>`).join("")}</div>
        ${going ? `<p class="rif-going">✓ You're on the list${me ? ", " + h(me.n.split(" ")[0]) : ""}: ${h(going.acts.join(" and "))}${going.rental ? " · rental bike" : ""}. See you on the day!</p>
          ${nextSteps(going)}
          ${day ? `<details class="rif-attend-new rif-change" id="rif-attend" ${err || pre ? "open" : ""}><summary class="rif-link">Change my plans</summary>${attendForm(me, going)}</details>` : ""}`
          : !day ? "" : me ? `<div id="rif-attend">${attendForm(me, {})}</div>`
          : `<details class="rif-attend-new" id="rif-attend" ${["check", "pick"].includes(req.query.going) || pre ? "open" : ""}><summary class="btn primary">I'm coming</summary>${attendForm(null, {})}</details>`}
        </div></section>
      <section class="card"><h2>How it works</h2>
        <ol class="rif-steps">
          <li><b>Give</b><span>${para(t.dropoff)}</span></li>
          <li><b>Apply</b><span>Beginners share their story${e && e.apply_until ? " by " + fmtDate(e.apply_until) : ""}. We match the gear to what each rider needs and let the selected riders know before the day.</span></li>
          <li><b>Ride &amp; celebrate</b><span>On ${h(t.day_when.replace(/,? 20\d\d$/, ""))} we ride together, play festive games, and the selected riders receive their gear in person at Colnago Caffè.</span></li>
        </ol>
        <p style="margin:12px 0 4px"><b>What we collect</b></p><ul class="muted" style="margin:0;padding-left:20px">${COLLECT.map((i) => `<li>${h(i)}</li>`).join("")}</ul></section>
      <p class="rif-sign">Let's ride, celebrate, share and spread the joy of giving. This festive season, let's Ride It Forward! 💛</p>
    </div>`));
  }));

  // ---------- public donation form ----------
  app.get("/ride-it-forward/donate", wrap(async (req, res) => res.send(pub(req, "Donate gear", donateForm({}, "", await loadText())))));
  app.post("/ride-it-forward/donate", limit("donate", 10, 60 * 60e3), wrap(async (req, res) => {
    const b = req.body || {};
    if (b.website) return res.redirect("/ride-it-forward");
    const items = [].concat(b.items || []).filter((x) => ITEMS.includes(x));
    const email = R.normEmail(b.email);
    let err = "";
    if (!R.clean(b.full_name)) err = "Please enter your name.";
    else if (R.normPhone(b.mobile).length < 9) err = "Please check your mobile number.";
    else if (email && !R.EMAIL_RE.test(email)) err = "Please check your email address.";
    else if (!items.length) err = "Please tick what you're donating.";
    else if (!b.condition) err = "Please confirm your items are clean and in good condition.";
    if (err) return res.send(pub(req, "Donate gear", donateForm(b, err, await loadText())));
    const day = readDay(b);
    const ref = await tx(async (c) => {
      const r = "RIF-" + String(await nextNumber(c, "RIF")).padStart(4, "0");
      await c.query("INSERT INTO gear_donations (ref, full_name, mobile, email, items, details, edition) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [r, R.clean(b.full_name), R.clean(b.mobile), email || null, items, String(b.details || "").trim().slice(0, 600) || null, EDITION]);
      if (day) await markAttending(c, { full_name: R.clean(b.full_name), mobile: R.clean(b.mobile), email }, SOURCE, day);
      return r;
    });
    rememberMe(res, { full_name: b.full_name, mobile: b.mobile, email }, day);
    const t = await loadText();
    res.send(pub(req, "Thank you", `<div class="rif"><section class="rif-hero"><h2>Thank you for riding it forward! 💛</h2>
      <p class="rif-sub">Your gear will help a beginner take her next step in cycling.</p>
      <p class="rif-sub"><b>Next:</b> ${para(t.dropoff)} Please label your bag with your name and reference <b>${h(ref)}</b>.</p>
      ${day ? `<p class="rif-sub">✓ You're on the list for ${h(t.day_title)}: ${h(day.acts.join(" and "))}. See you on ${h(t.day_when.replace(/,? 20\d\d$/, ""))}!</p>`
        : `<p class="rif-sub">Come and see your gear find its new rider: ${h(t.day_when.replace(/,? 20\d\d$/, ""))}, ${h(WHERE)}. <a href="/ride-it-forward#day" style="color:inherit"><b>Join us</b></a></p>`}</section>
      ${day ? `<div style="text-align:center">${nextSteps(day)}</div>` : ""}
      <p style="text-align:center"><a href="/ride-it-forward">Back to Ride It Forward</a></p></div>`));
  }));

  // ---------- staff: QR code, link, donations ----------
  app.get("/ride-it-forward/manage", STAFF, wrap(async (req, res) => {
    const d = (await pool.query("SELECT * FROM gear_donations WHERE edition = $1 ORDER BY created_at DESC", [EDITION])).rows;
    const dc = (await pool.query(`SELECT count(*)::int n, count(*) FILTER (WHERE notes LIKE '%Community Ride%')::int ride, count(*) FILTER (WHERE notes LIKE '%Festive Games%')::int games,
      count(*) FILTER (WHERE notes LIKE '%Rental bike: Yes%')::int rent FROM participation WHERE activity_id = $1 AND voided_at IS NULL`, [DAY])).rows[0], daysign = dc.n;
    const apps = (await pool.query("SELECT count(*)::int n, count(*) FILTER (WHERE selection = 'Selected')::int s FROM participation WHERE activity_id = $1 AND voided_at IS NULL", [EVENT])).rows[0];
    const img = await qrDataUrl(link(req));
    const t = await loadText(), tok = await reviewToken();
    const review = `${link(req)}/review/${tok}`;
    const wa = "https://wa.me/?text=" + encodeURIComponent("Hi, here is the Ride It Forward page for your review. You can edit the text and approve it here: " + review);
    const view = `${link(req)}/view/${await SHARE.viewToken()}`;
    const waView = "https://wa.me/?text=" + encodeURIComponent("Hi, here is the Ride It Forward overview: the event, the sign-ups and every application with its story. It updates live: " + view);
    const mailView = "mailto:?subject=" + encodeURIComponent("Ride It Forward: sign-ups and applications") + "&body=" + encodeURIComponent("Hi,\n\nHere is the Ride It Forward overview: the event and the plan for the day, the sign-ups, the sizes and every application with its story. It updates live, no sign-in needed:\n\n" + view + "\n");
    res.send(page(req, "Ride It Forward", `<div class="grid">
      <section class="card c4" style="text-align:center"><h2>QR code & link</h2>
        <p class="lead">One code for both: print it for the drop area and share the link on social media.</p>
        <div class="qrbox"><img src="${img}" alt="QR code for Ride It Forward"></div>
        <p><a href="/ride-it-forward">${h(link(req))}</a></p>
        <a class="btn primary" href="/ride-it-forward/qr.png">Download QR code</a></section>
      <section class="card c8"><div class="card-head"><div><h2>Donations</h2></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="/activities/${EVENT}/signups">Applications (${apps.n}, ${apps.s} selected)</a><a class="btn" href="/activities/${DAY}/signups">Event day sign-ups (${daysign})</a><a class="btn" href="/activities/${EVENT}">Event settings</a><a class="btn primary" href="/ride-it-forward/email">Email participants</a><a class="btn primary" href="/ride-it-forward/email?kind=chosen">Email the chosen 🎉</a></div></div>
        <div class="tiles" style="margin:6px 0 14px"><div class="tile"><span class="lbl">Donations</span><span class="val">${d.length}</span></div>
          <div class="tile"><span class="lbl">Received</span><span class="val">${d.filter((x) => x.received).length}</span></div></div>
        <p style="margin:0 0 6px"><b>${h(t.day_when.replace(/,? 20\d\d$/, ""))} sign-ups</b></p>
        <div class="tiles" style="margin:0 0 14px"><div class="tile"><span class="lbl">Attending</span><span class="val">${dc.n}</span></div>
          <div class="tile"><span class="lbl">Community Ride</span><span class="val">${dc.ride}</span></div>
          <div class="tile"><span class="lbl">Festive Games</span><span class="val">${dc.games}</span></div>
          <div class="tile"><span class="lbl">Rental bikes</span><span class="val">${dc.rent}</span></div></div>
        <div class="tw"><table><thead><tr><th>Donor</th><th>Items</th><th>Date</th><th>Received</th></tr></thead><tbody>
        ${d.map((x) => `<tr><td><b>${h(x.full_name)}</b><br><span class="muted">${h(x.ref)} · ${h(x.mobile || "")}${x.email ? " · " + h(x.email) : ""}</span></td>
          <td>${h(x.items.join(", "))}${x.details ? `<br><span class="muted">${h(x.details)}</span>` : ""}</td><td>${fmtTs(x.created_at)}</td>
          <td><form method="post" action="/ride-it-forward/donations/${x.id}" style="margin:0"><button class="btn tblbtn ${x.received ? "primary" : ""}" name="received" value="${x.received ? "0" : "1"}">${x.received ? "✓ Received" : "Mark received"}</button></form></td></tr>`).join("")
          || `<tr><td colspan="4" class="muted">No donations yet.</td></tr>`}
        </tbody></table></div></section>
      <section class="card c8"><div class="card-head"><div><h2>Page text</h2><p class="lead">Edit what people see on the page. ${status(t)}</p></div>
        <a class="btn" href="/ride-it-forward" target="_blank" rel="noopener">View page ↗</a></div>
        ${textForm(t, "/ride-it-forward/text")}</section>
      <section class="card c4"><h2>Manager review</h2>
        <p class="lead">Send this link to your manager. She can edit the text and approve the page, no sign-in needed.</p>
        <p style="word-break:break-all"><a href="${h(review)}">${h(review)}</a></p>
        <a class="btn primary" href="${h(wa)}" target="_blank" rel="noopener">Send by WhatsApp ↗</a>
        <p style="margin:12px 0 0">${status(t)}</p>
        ${t.edited_by ? `<p class="muted" style="margin:6px 0 0">Last edit: ${h(t.edited_by)} · ${fmtTs(t.edited_at)}</p>` : ""}</section>
      <section class="card c4" id="manager-view"><h2>Manager view</h2>
        <p class="lead">A link for your manager: the event and plan for the day, the sign-ups, sizes to order and every application with its story, with an Approve button. No contact details, no sign-in.</p>
        <p style="word-break:break-all"><a href="${h(view)}" target="_blank" rel="noopener">${h(view)}</a></p>
        <div class="toolbar" style="margin:0"><a class="btn primary" href="${h(waView)}" target="_blank" rel="noopener">WhatsApp ↗</a><a class="btn" href="${h(mailView)}">Email</a><a class="btn" href="${h(view)}" target="_blank" rel="noopener">Open</a></div>
        <div class="rv-approval" style="margin:12px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:10px"><p style="margin:0">${SHARE.approvalLine(t.view_approval)}</p>
          ${t.view_approval ? `<p class="hint" style="margin:4px 0 0">Approved: ${h(SHARE.approvalSnap(t.view_approval.snapshot))}.</p>${t.view_approval.note ? `<p class="muted" style="margin:4px 0 0">“${h(t.view_approval.note)}”</p>` : ""}` : `<p class="hint" style="margin:4px 0 0">Your manager can approve at the bottom of the link above.</p>`}</div>
        <form method="post" action="/ride-it-forward/view-link/new" style="margin:10px 0 0"><button class="btn tblbtn" data-confirm="Make a new link? The old one will stop working.">New link (old one stops working)</button></form></section>
      </div>`, { active: "/ride-it-forward/manage" }));
  }));
  app.post("/ride-it-forward/text", STAFF, wrap(async (req, res) => {
    const before = await loadText();
    const next = await saveText({ ...readText(req.body), edited_by: actor(req), edited_at: new Date().toISOString() });
    await audit(pool, actor(req), "rif.text", "settings", TEXT_KEY, before, next, null);
    res.redirect("/ride-it-forward/manage");
  }));

  // ---------- manager review link: edit + approve ----------
  const reviewOk = async (tok) => {
    const t = await loadText();
    return t.token && typeof tok === "string" && tok.length === t.token.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(t.token)) ? t : null;
  };
  const closedLink = (req) => (res) => res.status(404).send(pub(req, "Review", `<section class="card"><h2>This link doesn't work</h2><p class="lead">Ask the WMF team to send it again.</p></section>`));
  app.get("/ride-it-forward/review/:tok", wrap(async (req, res) => {
    const t = await reviewOk(req.params.tok);
    if (!t) return closedLink(req)(res);
    const base = "/ride-it-forward/review/" + encodeURIComponent(req.params.tok);
    res.set("Cache-Control", "no-store").send(pub(req, "Review Ride It Forward", `<section class="card" style="display:grid;gap:10px">
      <h2>Review: Ride It Forward</h2>
      <p class="lead">Check the page, change any text below, then approve it. ${status(t)}</p>
      <p><a class="btn" href="/ride-it-forward" target="_blank" rel="noopener">Open the page ↗</a></p></section>
      <section class="card"><h2>Edit and approve</h2>${textForm(t, base, `<label>Your name<input name="who" required maxlength="80" value="${h(t.approved_by || "")}"></label>`,
        `<button class="btn">Save changes</button><button class="btn primary" name="approve" value="1">Save & approve</button>`)}</section>`));
  }));
  app.post("/ride-it-forward/review/:tok", limit("rifreview", 30, 60 * 60e3), wrap(async (req, res) => {
    const t = await reviewOk(req.params.tok);
    if (!t) return closedLink(req)(res);
    const who = R.clean(req.body.who).slice(0, 80) || "Manager";
    const now = Date.now();
    const next = await saveText({ ...readText(req.body), edited_by: who + " (review link)", edited_at: new Date(now).toISOString(),
      ...(req.body.approve ? { approved_by: who, approved_at: new Date(now + 1).toISOString() } : {}) });
    await audit(pool, who + " (review link)", req.body.approve ? "rif.approve" : "rif.text", "settings", TEXT_KEY, t, next, null);
    if (!req.body.approve) return res.redirect("/ride-it-forward/review/" + encodeURIComponent(req.params.tok));
    res.send(pub(req, "Approved", `<div class="rif"><section class="rif-hero"><h2>Thank you, ${h(who)}!</h2>
      <p class="rif-sub">The Ride It Forward page is approved. The WMF team can see your approval in the Hub.</p></section>
      <p style="text-align:center"><a href="/ride-it-forward">See the page</a></p></div>`));
  }));

  app.get("/ride-it-forward/qr.png", STAFF, wrap(async (req, res) => {
    res.type("png").set("Content-Disposition", 'attachment; filename="Ride-It-Forward-QR.png"').send(await qrPng(link(req)));
  }));
  app.post("/ride-it-forward/donations/:id", STAFF, wrap(async (req, res) => {
    const received = req.body.received === "1";
    await tx(async (c) => {
      const r = (await c.query("UPDATE gear_donations SET received = $2 WHERE id = $1 RETURNING ref", [+req.params.id, received])).rows[0];
      if (r) await audit(c, actor(req), "donation.received", "gear_donation", r.ref, null, { received });
    });
    res.redirect("/ride-it-forward/manage");
  }));
};
module.exports.EVENT = EVENT;
module.exports.DAY = DAY;
module.exports.markAttending = markAttending;
module.exports.attendBox = attendBox;
module.exports.readDay = readDay;
module.exports.nextSteps = nextSteps;
module.exports.rememberMe = rememberMe;
module.exports.ITEMS = ITEMS;
/** Every Ride It Forward event id, this round and earlier ones: applications and event day lists. */
module.exports.ALL = { apps: ["ACT-RIDE-IT-FORWARD", EVENT], day: ["ACT-RIDE-IT-FORWARD-DAY", DAY] };
