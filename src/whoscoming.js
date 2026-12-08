"use strict";
/**
 * Who's coming (staff only): everyone signed up for a corporate ride, as cards you tap to open.
 * An open card shows her mobile (call / WhatsApp), work email and emergency contact, so ride leads have them on the day.
 * The public sign-up page keeps showing first name and initial only; nothing here is reachable without signing in.
 */
const { pool, audit } = require("./db");
const R = require("./rules");
const C = require("./corpdata");
const { h, fmtDate, nf } = require("./views");
const { addDays } = require("./engine").helpers;

const AHEAD = 56;
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayLabel = (d) => `${DOW[new Date(d + "T12:00:00Z").getUTCDay()]} ${fmtDate(d)}`;
const t12 = (t) => { if (!t) return ""; const [hh, mm] = String(t).split(":").map(Number); return `${hh % 12 || 12}${mm ? ":" + String(mm).padStart(2, "0") : ""} ${hh >= 12 ? "PM" : "AM"}`; };
const whenTxt = (x) => (x.slots && x.slots.length ? x.slots.map(C.slotLabel).join(" or ") : x.time ? t12(x.time) : "");
const S = () => require("./corpsignup");
const initials = (n) => String(n || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
const LEVELS = ["Curious", "Try", "Ride", "Develop"];

/** Who has checked in (QR scan or staff tick) for this ride: participant id -> "HH:MM". Same company, day and kind of session. */
async function arrivals(co, ride) {
  if (!ride) return {};
  const r = (await pool.query(`SELECT a.participant_id, to_char(min(a.at), 'HH24:MI') t FROM corp_attendance a JOIN corp_sessions s ON s.id = a.session_id
    WHERE s.company = $1 AND s.session_date = $2 AND ($3::text IS NULL OR s.kind = $3) GROUP BY 1`, [co.code, ride.date, ride.kind || null])).rows;
  return Object.fromEntries(r.map((x) => [x.participant_id, x.t]));
}

/** One phone number: call and WhatsApp buttons. */
function phone(num) {
  const d = R.normPhone(num);
  if (!d) return '<span class="muted">Not on file</span>';
  return `<span class="wc-num">${h(num)}</span><span class="wc-acts"><a class="btn tblbtn" href="tel:+${h(d)}">Call</a><a class="btn tblbtn" href="https://wa.me/${h(d)}" target="_blank" rel="noopener">WhatsApp</a></span>`;
}

/**
 * The people cards. list: rows from corpsignup.signups(). opts.slots: the ride's timings (groups the cards),
 * opts.removeBase: staff ride page address (adds a Remove button), opts.shop: the bike shop name.
 */
function cards(list, { slots = [], removeBase = "", shop = "the shop", arrived = null, live = "", share = null, scan = null } = {}) {
  if (!list.length) return '<p class="muted wc-empty">Nobody has signed up yet.</p>';
  const track = !!arrived, at = (x) => (arrived && arrived[x.participant_id]) || "";
  const here = (l) => l.filter((x) => at(x)).length;
  // the manager link without contact details: a plain row per person, nothing to open
  const flat = (x) => `<div class="wc-p wc-flat${at(x) ? " in" : ""}" data-p="${x.participant_id}" data-pid="${h(x.pid)}"><div class="wc-row"><span class="wc-av" aria-hidden="true">${h(initials(x.full_name))}</span><span class="wc-nm"><b>${h(x.full_name)}</b>${x.department ? `<span class="muted">${h(x.department)}</span>` : ""}</span>${track ? `<span class="wc-ok" title="Arrived" aria-label="Arrived"></span>` : ""}</div></div>`;
  const one = (x) => {
    if (share && !share.contacts && !scan) return flat(x);
    const showC = !share || share.contacts; // the scanner link without contact details: names, timing and arrival only
    const bike = x.rent ? `Rental bike${x.ref ? " · " + x.ref : ` (books with ${shop})`}` : "Own bike";
    const em = x.emergency_contact_name || x.emergency_contact_phone;
    return `<details class="wc-p${at(x) ? " in" : ""}" name="wc-person" data-p="${x.participant_id}" data-pid="${h(x.pid)}"><summary><span class="wc-av" aria-hidden="true">${h(initials(x.full_name))}</span><span class="wc-nm"><b>${h(x.full_name)}</b><span class="muted">${h(x.pid)}${x.department ? " · " + h(x.department) : ""}</span></span>
        <span class="wc-tags">${x.rent ? '<span class="wc-tag">Rental</span>' : ""}${em || !showC ? "" : '<span class="wc-tag warn" title="No emergency contact on file">No emergency contact</span>'}</span>${em || !showC ? "" : '<span class="wc-dot" title="No emergency contact on file" aria-label="No emergency contact on file"></span>'}${track ? `<span class="wc-ok" title="Arrived" aria-label="Arrived"></span>` : ""}<span class="wc-chev" aria-hidden="true"></span></summary>
      <div class="wc-body">${showC ? `
        <dl>
          <dt>Mobile</dt><dd>${phone(x.mobile)}</dd>
          <dt>Email</dt><dd>${x.email ? `<a href="mailto:${h(x.email)}">${h(x.email)}</a>` : '<span class="muted">Not on file</span>'}</dd>
        </dl>
        <div class="wc-em"><span class="wc-eh">Emergency contact</span>
          ${em ? `<dl><dt>Name</dt><dd>${h(x.emergency_contact_name || "—")}</dd><dt>Phone</dt><dd>${phone(x.emergency_contact_phone)}</dd></dl>` : `<p class="muted" style="margin:4px 0 0">Not on file.${share ? "" : " Ask her before the ride, or add it on her profile."}</p>`}</div>` : ""}
        <dl class="wc-more">
          ${track ? `<dt>Arrived</dt><dd class="wc-at">${at(x) ? `Checked in ${h(at(x))}` : '<span class="muted">Not yet</span>'}</dd>` : ""}
          <dt class="wc-mo">ID</dt><dd class="wc-mo">${h(x.pid)}</dd>
          ${x.department ? `<dt class="wc-mo">Department</dt><dd class="wc-mo">${h(x.department)}</dd>` : ""}
          ${slots.length ? `<dt>Timing</dt><dd>${x.slot && slots.includes(x.slot) ? h(C.slotLabel(x.slot)) : "Not chosen"}</dd>` : ""}
          <dt>Bike</dt><dd>${h(bike)}${x.height_cm ? ` · ${nf(x.height_cm)} cm` : ""}${x.bike_size ? ` · size ${h(x.bike_size)}` : ""}</dd>
          ${x.cycling_level != null ? `<dt>Level</dt><dd>${h(LEVELS[x.cycling_level] || x.cycling_level)}</dd>` : ""}
          <dt>Signed up</dt><dd>${h(require("./views").fmtTs(x.created_at))}</dd>
        </dl>
        ${scan ? (() => { const b = [track && !at(x) ? `<button type="button" class="btn tblbtn primary" data-checkin="${h(x.pid)}">Check in by hand</button>` : "", share ? "" : `<a class="btn tblbtn" href="/corporate/participants/${encodeURIComponent(x.pid)}">Full profile</a>`].join(""); return b ? `<div class="toolbar wc-ci" style="margin:10px 0 0">${b}</div>` : ""; })() : ""}
        ${share || scan ? "" : `<div class="toolbar" style="margin:10px 0 0"><a class="btn tblbtn" href="/corporate/participants/${encodeURIComponent(x.pid)}">Full profile</a>${removeBase ? `<form method="post" action="${removeBase}/remove" style="display:inline"><input type="hidden" name="id" value="${x.id}"><button class="btn tblbtn" data-confirm="Remove ${h(x.full_name)} from this ride?">Remove from ride</button></form>` : ""}</div>`}
      </div></details>`;
  };
  const top = scan ? "" : track ? `<div class="wc-arr" data-live="${h(live)}" aria-live="polite"><span class="wc-ok" aria-hidden="true"></span><span><b class="wc-an">${nf(here(list))}</b> of ${nf(list.length)} arrived</span><span class="muted wc-upd">Ticks appear as people scan their QR</span></div>` : "";
  const gcount = (l) => (track ? `<span class="wc-gc"><b class="wc-an">${nf(here(l))}</b>/${nf(l.length)} here</span>` : `<span class="muted">${nf(l.length)}</span>`);
  if (!slots.length) return `${top}<div class="wc-group"><div class="wc-list">${list.map(one).join("")}</div></div>`;
  const groups = [...slots.map((sl) => [C.slotLabel(sl), list.filter((x) => x.slot === sl)]), ["Timing not chosen", list.filter((x) => !slots.includes(x.slot))]].filter(([, l], i) => i < slots.length || l.length);
  return top + groups.map(([lb, l]) => `<div class="wc-group"><div class="wc-gh"><span>${h(lb)}</span>${gcount(l)}</div>${l.length ? `<div class="wc-list">${l.map(one).join("")}</div>` : '<p class="muted wc-empty">Nobody yet</p>'}</div>`).join("");
}

/** The next ride (today or later, not cancelled) of each company this user may see, with how many are coming. */
async function nextRides(u) {
  const today = R.todayLocal(), out = [];
  for (const co of await C.companiesFor(u)) {
    const rides = (await S().ridesFor(co, today, addDays(today, 14))).filter((x) => !x.cancelled);
    if (!rides.length) continue;
    const r = rides[0], c = (await S().counts(co, [r.key]))[r.key] || { n: 0, bySlot: {} };
    out.push({ co, ride: r, n: c });
  }
  return out;
}
/** A strip of "next ride · N coming" buttons for the hub and corporate homes. */
async function strip(u) {
  const nx = await nextRides(u);
  if (!nx.length) return "";
  return `<section class="card wc-strip"><div class="wc-sh"><h2>Who's coming</h2><a href="/corporate/coming">All rides ›</a></div><div class="wc-next">${nx.map(({ co, ride, n }) =>
    `<a class="wc-nx" style="--co:${h(co.color || "#4a5bc4")}" href="/corporate/coming?${h(new URLSearchParams({ company: co.code, ride: ride.key }))}"><span class="wc-co">${h(co.name)}</span><b>${h(dayLabel(ride.date))}${ride.date === R.todayLocal() ? " · today" : ""}</b><span class="muted">${h(ride.title)}${whenTxt(ride) ? " · " + h(whenTxt(ride)) : ""}</span><span class="wc-n">${nf(n.n)} coming${ride.slots.length ? ` · ${ride.slots.map((sl) => `${h(C.slotLabel(sl))} (${nf(n.bySlot[sl] || 0)})`).join(" · ")}` : ""}</span></a>`).join("")}</div></section>`;
}

/** Arrival ticks only make sense from the ride day on. */
async function tracking(co, ride) {
  if (!ride || ride.cancelled || ride.date > R.todayLocal()) return {};
  return { arrived: await arrivals(co, ride), live: "/corporate/coming/arrived?" + new URLSearchParams({ company: co.code, ride: ride.key }) };
}

// ---------- the manager link: read-only, no sign-in, one link for every company ----------
const crypto = require("crypto");
const KEY = "comingShare";
async function shareSettings() {
  const r = (await pool.query("SELECT value FROM settings WHERE key = $1", [KEY])).rows[0];
  return (r && r.value) || {};
}
async function saveShare(patch) {
  await pool.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = settings.value || $2", [KEY, JSON.stringify(patch)]);
  return shareSettings();
}
const newToken = () => crypto.randomBytes(18).toString("base64url");
async function shareToken() {
  const s = await shareSettings();
  return s.token || (await saveShare({ token: newToken() })).token;
}
/** The share settings if tok is the current manager link, else null. */
async function shareOk(tok) {
  const s = await shareSettings();
  return s.token && typeof tok === "string" && tok.length === s.token.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(s.token)) ? s : null;
}

/** Company pills, ride chips and the chosen ride: the same for staff and for the manager link. */
async function view(list, q, { base, share = null }) {
  const co = list.find((x) => x.code === q.company) || list[0], today = R.todayLocal();
  const rides = await S().ridesFor(co, today, addDays(today, AHEAD));
  const cnt = await S().counts(co, rides.map((x) => x.key));
  const ride = rides.find((x) => x.key === q.ride) || rides.find((x) => !x.cancelled) || rides[0] || null;
  const who = ride ? await S().signups(co, ride.key) : [];
  const qs = (o) => base + "?" + new URLSearchParams(o);
  const coTabs = list.length > 1 ? `<nav class="wc-tabs" aria-label="Company">${list.map((x) => `<a href="${h(qs({ company: x.code }))}" ${x.code === co.code ? 'aria-current="page"' : ""}>${h(x.name)}</a>`).join("")}</nav>` : "";
  const rideTabs = rides.length ? `<nav class="wc-rides" aria-label="Rides">${rides.slice(0, 12).map((x) => `<a href="${h(qs({ company: co.code, ride: x.key }))}" ${ride && x.key === ride.key ? 'aria-current="page"' : ""}><b>${h(DOW[new Date(x.date + "T12:00:00Z").getUTCDay()])} ${h(fmtDate(x.date).replace(/ \d{4}$/, ""))}</b><span>${x.cancelled ? "Cancelled" : `${nf((cnt[x.key] || {}).n || 0)} coming`}</span></a>`).join("")}</nav>` : "";
  const noEm = who.filter((x) => !x.emergency_contact_name && !x.emergency_contact_phone).length;
  const tr = await tracking(co, ride);
  if (tr.live && share) tr.live = base + "/arrived?" + new URLSearchParams({ company: co.code, ride: ride.key });
  const contacts = !share || share.contacts;
  const body = ride ? `<section class="card wc-ride"><div class="wc-sh"><div><h2>${h(dayLabel(ride.date))}${ride.date === today ? " · today" : ""}</h2>
        <p class="muted" style="margin:2px 0 0">${h(ride.title)}${whenTxt(ride) ? " · " + h(whenTxt(ride)) : ""}${ride.where ? " · " + h(ride.where) : ""}</p></div>
        <span class="wc-big"><b>${nf(who.length)}</b> coming</span></div>
        ${ride.slots.length ? `<div class="wc-sum" aria-label="Coming per timing">${ride.slots.map((sl) => `<span class="wc-chip"><b>${h(C.slotLabel(sl))}</b> (${nf(who.filter((x) => x.slot === sl).length)})</span>`).join("")}${who.some((x) => !ride.slots.includes(x.slot)) ? `<span class="wc-chip muted">Timing not chosen (${nf(who.filter((x) => !ride.slots.includes(x.slot)).length)})</span>` : ""}</div>` : ""}
        ${ride.cancelled ? '<div class="alert warn"><span class="ic">!</span><span>This ride is marked cancelled.</span></div>' : ""}
        ${who.length && contacts ? `<p class="hint wc-hint" style="margin:0 0 10px">Tap a name for her mobile, email and emergency contact.${noEm && !share ? ` ${nf(noEm)} ${noEm === 1 ? "has" : "have"} no emergency contact on file.` : ""}</p>` : ""}
        ${cards(who, { slots: ride.slots, share, ...tr })}
        ${share ? "" : `<div class="toolbar" style="margin:14px 0 0"><a class="btn" href="/corporate/signups/${encodeURIComponent(co.code)}/${encodeURIComponent(ride.key)}">Rental bikes &amp; manage</a><a class="btn ghost" href="/corporate/signups?company=${encodeURIComponent(co.code)}">Share the sign-up link</a></div>`}</section>`
    : `<section class="card"><p class="muted" style="margin:0">No ${h(co.name)} rides in the next 8 weeks.${share ? "" : ` Add them on <a href="/corporate/schedule">Schedule</a>.`}</p></section>`;
  return { co, ride, who, html: coTabs + rideTabs + body };
}

/** Staff card: the manager link with copy / WhatsApp / email, the contact details switch (off unless turned on), and a new link. */
async function shareCard(req) {
  const tok = await shareToken(), s = await shareSettings();
  const url = `${req.protocol}://${req.get("host")}/coming/${tok}`;
  const msg = `Who's coming to our corporate rides (updates live): ${url}`;
  return `<section class="card wc-share" id="share"><h2>Share with your manager</h2>
    <p class="lead">A read-only link, no sign-in needed: every company's rides, who's coming per timing, and green ticks as people arrive.
      ${s.contacts ? "<b>Contact details are shown</b>: tapping a name opens her mobile, email and emergency contact." : "Names only: no mobile, email or emergency contact."}</p>
    <div class="wc-link"><input class="inp" readonly value="${h(url)}" aria-label="Manager link"><button class="btn primary" type="button" data-copy="${h(url)}">Copy link</button></div>
    <div class="toolbar" style="margin:10px 0 0"><a class="btn" href="https://wa.me/?text=${h(encodeURIComponent(msg))}" target="_blank" rel="noopener">WhatsApp ↗</a><a class="btn" href="mailto:?subject=${h(encodeURIComponent("Who's coming"))}&amp;body=${h(encodeURIComponent(msg))}">Email</a><a class="btn" href="${h(url)}" target="_blank" rel="noopener">Open</a></div>
    <form method="post" action="/corporate/coming/share" class="wc-switch"${s.contacts ? "" : ' data-confirm="Show mobile, email and emergency contacts to anyone with this link?"'}><input type="hidden" name="contacts" value="${s.contacts ? "" : "1"}">
      <span><b>Contact details on the link</b> <span class="badge${s.contacts ? " warn" : ""}">${s.contacts ? "On" : "Off"}</span><br><span class="hint">Mobile, email and emergency contact. Anyone with the link would see them.</span></span>
      <button class="btn tblbtn">${s.contacts ? "Turn off" : "Turn on"}</button></form>
    <form method="post" action="/corporate/coming/share/new" data-confirm="Make a new link? The old one will stop working." style="margin:10px 0 0"><button class="btn tblbtn">New link (old one stops working)</button></form></section>`;
}

// ---------- inside the attendance scanner: today's ride, who's coming and who has arrived, ticking as people are scanned ----------
/** Today's rides of every company; with none today, each company's next ride in the coming two weeks. */
async function scanRides(list) {
  const today = R.todayLocal(), all = [];
  for (const co of list) for (const ride of await S().ridesFor(co, today, addDays(today, 14))) if (!ride.cancelled) all.push({ co, ride });
  const todays = all.filter((x) => x.ride.date === today);
  if (todays.length) return todays;
  const seen = new Set();
  return all.sort((a, b) => a.ride.date.localeCompare(b.ride.date)).filter((x) => !seen.has(x.co.code) && seen.add(x.co.code));
}
/**
 * The Who's coming card under the scanner. base: where the card reloads itself (base + "?company=&ride=") and
 * live: the arrivals address. contacts: a scanner link shows mobile, email and emergency contact when a name is tapped
 * (off unless an administrator turns it on for that link). staff: signed-in staff, always with contacts and profile links.
 */
async function scanBlock(list, q, { base, live, contacts = false, staff = false }) {
  if (staff) contacts = true;
  const rides = await scanRides(list), today = R.todayLocal();
  // asked for, else the ride today where someone was scanned last, else the first
  let pick = rides.find((x) => x.co.code === q.company && x.ride.key === q.ride);
  if (!pick && rides.length > 1 && rides[0].ride.date === today) {
    let best = "";
    for (const x of rides) { const t = Object.values(await arrivals(x.co, x.ride)).sort().pop() || ""; if (t > best) { best = t; pick = x; } }
  }
  pick = pick || rides[0];
  if (!pick) return { html: '<div class="wc-sh"><h2>Who\'s coming</h2></div><p class="muted wc-empty">No corporate rides today or in the next two weeks.</p>', who: [] };
  const { co, ride } = pick, who = await S().signups(co, ride.key), tr = await tracking(co, ride);
  if (tr.live) tr.live = live + "?" + new URLSearchParams({ company: co.code, ride: ride.key });
  const isToday = ride.date === today, arrived = tr.arrived || {}, n = who.filter((x) => arrived[x.participant_id]).length;
  const chips = rides.length > 1 ? `<nav class="wc-rides sc-rides" aria-label="Rides">${await Promise.all(rides.map(async (x) => {
    const c = (await S().counts(x.co, [x.ride.key]))[x.ride.key] || { n: 0 };
    return `<a href="${h(base + "?" + new URLSearchParams({ company: x.co.code, ride: x.ride.key }))}" data-q="${h(new URLSearchParams({ company: x.co.code, ride: x.ride.key }))}" ${x === pick ? 'aria-current="page"' : ""}><b>${h(x.co.name)}</b><span>${x.ride.date === today ? "" : h(dayLabel(x.ride.date)) + " · "}${h(whenTxt(x.ride) || x.ride.title)} · ${nf(c.n)}</span></a>`;
  })).then((a) => a.join(""))}</nav>` : "";
  const slots = ride.slots || [];
  const per = slots.length ? `<div class="sc-per">${[...slots.map((sl) => [C.slotLabel(sl), who.filter((x) => x.slot === sl)]), ["Not chosen", who.filter((x) => !slots.includes(x.slot))]].filter(([, l], i) => i < slots.length || l.length)
    .map(([lb, l]) => `<span class="wc-chip" data-g="${h(lb)}"><b>${h(lb)}</b><span>${tr.live ? `<span class="wc-an">${nf(l.filter((x) => arrived[x.participant_id]).length)}</span>/` : ""}${nf(l.length)}</span></span>`).join("")}</div>` : "";
  const head = `<div class="wc-sh"><div><h2>Who's coming</h2><p class="muted" style="margin:2px 0 0">${h(co.name)} · ${isToday ? "today" : h(dayLabel(ride.date))}${whenTxt(ride) ? " · " + h(whenTxt(ride)) : ""}</p></div></div>`;
  const sum = tr.live ? `<div class="wc-arr sc-arr" data-live="${h(tr.live)}" aria-live="polite"><span class="sc-big"><b class="wc-an">${nf(n)}</b><span>of ${nf(who.length)} arrived</span></span><span class="sc-bar" aria-hidden="true"><i style="width:${who.length ? Math.round((100 * n) / who.length) : 0}%"></i></span>${per}</div>`
    : `<div class="sc-arr"><span class="sc-big"><b>${nf(who.length)}</b><span>coming${isToday ? "" : " · ticks start on the ride day"}</span></span>${per}</div>`;
  const filt = tr.live && who.length ? `<div class="sc-filt" role="group" aria-label="Show"><button type="button" data-f="" aria-pressed="true">All</button><button type="button" data-f="in" aria-pressed="false">Arrived</button><button type="button" data-f="out" aria-pressed="false">Not yet</button></div>` : "";
  const hint = who.length ? `<p class="hint sc-tap">${contacts ? "Tap a name for timing, mobile and emergency contact." : "Tap a name for timing and arrival time."}${tr.live ? " No QR code? Tap the name, then Check in by hand." : ""}</p>` : "";
  return { co, ride, who, html: head + chips + sum + filt + hint + `<div class="wc sc-list">${cards(who, { slots, share: staff ? null : { contacts }, scan: true, ...tr })}</div>` };
}

function routes(app, { need, page, wrap, actor, user, setFlash, limit }) {
  const STAFF = need("admin", "coordinator");
  // ids of people who have checked in; the open page asks every 20 seconds so ticks appear without a refresh
  app.get("/corporate/coming/arrived", STAFF, wrap(async (req, res) => {
    const co = (await C.companiesFor(user(req))).find((x) => x.code === req.query.company);
    const ride = co ? await S().rideByKey(co, req.query.ride) : null;
    res.set("Cache-Control", "no-store").json({ arrived: ride ? await arrivals(co, ride) : {} });
  }));
  app.get("/corporate/coming", STAFF, wrap(async (req, res) => {
    const list = await C.companiesFor(user(req));
    if (!list.length) return res.redirect("/corporate");
    const v = await view(list, req.query, { base: "/corporate/coming" });
    if (v.who.length) await audit(pool, actor(req), "corp.coming.view", "corp_ride", `${v.co.code}:${v.ride.key}`, null, null, `Viewed who's coming with contact details (${v.who.length})`);
    const all = !user(req).company; // the manager link covers every company, so only staff who see them all can share it
    res.set("Cache-Control", "no-store").send(page(req, "Who's coming", `<div class="wc">
      <div class="card-head"><div><h2 style="font-size:22px">Who's coming</h2><p class="muted" style="margin:2px 0 0">Everyone signed up for a ride. Only signed-in staff can see contact details.</p></div>${all ? '<a class="btn" href="#share">Share with manager</a>' : ""}</div>
      ${v.html}${all ? await shareCard(req) : ""}</div><script src="/whoscoming.js" defer></script>`, { active: "/corporate/coming" }));
  }));
  const onlyAll = (req, res, next) => (user(req).company ? res.redirect("/corporate/coming") : next());
  app.post("/corporate/coming/share", STAFF, onlyAll, wrap(async (req, res) => {
    const before = await shareSettings(), on = req.body.contacts === "1";
    await saveShare({ contacts: on, token: before.token || newToken() });
    await audit(pool, actor(req), "corp.coming.share", "settings", KEY, { contacts: !!before.contacts }, { contacts: on }, null);
    setFlash(req, "ok", on ? "Contact details are now shown on the manager link." : "Contact details are hidden on the manager link: names only.");
    res.redirect("/corporate/coming#share");
  }));
  app.post("/corporate/coming/share/new", STAFF, onlyAll, wrap(async (req, res) => {
    await saveShare({ token: newToken() });
    await audit(pool, actor(req), "corp.coming.share.reset", "settings", KEY, null, null, null);
    setFlash(req, "ok", "New manager link made. The old link no longer opens.");
    res.redirect("/corporate/coming#share");
  }));

  // the manager's page and its live ticks: no sign-in, read-only
  const gone = (req, res) => res.status(404).send(page(req, "Who's coming", `<section class="card"><h2>This link doesn't work</h2><p class="lead">Ask the WMF team to send it again.</p></section>`, { wide: false }));
  app.get("/coming/:tok/arrived", limit("comingarrived", 600, 60 * 60e3), wrap(async (req, res) => {
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
    if (!(await shareOk(req.params.tok))) return res.status(404).json({ arrived: {} });
    const co = (await C.companies()).find((x) => x.code === req.query.company);
    const ride = co ? await S().rideByKey(co, req.query.ride) : null;
    res.json({ arrived: ride ? await arrivals(co, ride) : {} });
  }));
  app.get("/coming/:tok", limit("comingview", 300, 60 * 60e3), wrap(async (req, res) => {
    const s = await shareOk(req.params.tok);
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" });
    if (!s) return gone(req, res);
    const list = await C.companies();
    if (!list.length) return gone(req, res);
    const v = await view(list, req.query, { base: "/coming/" + encodeURIComponent(req.params.tok), share: { contacts: !!s.contacts } });
    if (s.contacts && v.who.length) await audit(pool, "manager link", "corp.coming.view", "corp_ride", `${v.co.code}:${v.ride.key}`, null, null, `Viewed who's coming with contact details on the manager link (${v.who.length})`);
    res.send(page(req, "Who's coming", `<div class="wc">
      <div class="card-head"><div><h2 style="font-size:22px">Who's coming</h2><p class="muted" style="margin:2px 0 0">Corporate rides · updates live</p></div></div>
      ${v.html}<p class="hint" style="text-align:center">Shared by the WMF team · ${s.contacts ? "contact details are private, please don't forward" : "names only, no contact details"}.</p></div><script src="/whoscoming.js" defer></script>`));
  }));
}

module.exports = { routes, cards, strip, nextRides, tracking, shareToken, scanBlock, arrivals };
