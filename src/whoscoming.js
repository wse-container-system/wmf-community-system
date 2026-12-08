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
function cards(list, { slots = [], removeBase = "", shop = "the shop", arrived = null, live = "" } = {}) {
  if (!list.length) return '<p class="muted wc-empty">Nobody has signed up yet.</p>';
  const track = !!arrived, at = (x) => (arrived && arrived[x.participant_id]) || "";
  const here = (l) => l.filter((x) => at(x)).length;
  const one = (x) => {
    const bike = x.rent ? `Rental bike${x.ref ? " · " + x.ref : ` (books with ${shop})`}` : "Own bike";
    const em = x.emergency_contact_name || x.emergency_contact_phone;
    return `<details class="wc-p${at(x) ? " in" : ""}" name="wc-person" data-p="${x.participant_id}"><summary><span class="wc-av" aria-hidden="true">${h(initials(x.full_name))}</span><span class="wc-nm"><b>${h(x.full_name)}</b><span class="muted">${h(x.pid)}${x.department ? " · " + h(x.department) : ""}</span></span>
        <span class="wc-tags">${x.rent ? '<span class="wc-tag">Rental</span>' : ""}${em ? "" : '<span class="wc-tag warn" title="No emergency contact on file">No emergency contact</span>'}</span>${em ? "" : '<span class="wc-dot" title="No emergency contact on file" aria-label="No emergency contact on file"></span>'}${track ? `<span class="wc-ok" title="Arrived" aria-label="Arrived"></span>` : ""}<span class="wc-chev" aria-hidden="true"></span></summary>
      <div class="wc-body">
        <dl>
          <dt>Mobile</dt><dd>${phone(x.mobile)}</dd>
          <dt>Email</dt><dd>${x.email ? `<a href="mailto:${h(x.email)}">${h(x.email)}</a>` : '<span class="muted">Not on file</span>'}</dd>
        </dl>
        <div class="wc-em"><span class="wc-eh">Emergency contact</span>
          ${em ? `<dl><dt>Name</dt><dd>${h(x.emergency_contact_name || "—")}</dd><dt>Phone</dt><dd>${phone(x.emergency_contact_phone)}</dd></dl>` : '<p class="muted" style="margin:4px 0 0">Not on file. Ask her before the ride, or add it on her profile.</p>'}</div>
        <dl class="wc-more">
          ${track ? `<dt>Arrived</dt><dd class="wc-at">${at(x) ? `Checked in ${h(at(x))}` : '<span class="muted">Not yet</span>'}</dd>` : ""}
          <dt class="wc-mo">ID</dt><dd class="wc-mo">${h(x.pid)}</dd>
          ${x.department ? `<dt class="wc-mo">Department</dt><dd class="wc-mo">${h(x.department)}</dd>` : ""}
          ${slots.length ? `<dt>Timing</dt><dd>${x.slot && slots.includes(x.slot) ? h(C.slotLabel(x.slot)) : "Not chosen"}</dd>` : ""}
          <dt>Bike</dt><dd>${h(bike)}${x.height_cm ? ` · ${nf(x.height_cm)} cm` : ""}${x.bike_size ? ` · size ${h(x.bike_size)}` : ""}</dd>
          ${x.cycling_level != null ? `<dt>Level</dt><dd>${h(LEVELS[x.cycling_level] || x.cycling_level)}</dd>` : ""}
          <dt>Signed up</dt><dd>${h(require("./views").fmtTs(x.created_at))}</dd>
        </dl>
        <div class="toolbar" style="margin:10px 0 0"><a class="btn tblbtn" href="/corporate/participants/${encodeURIComponent(x.pid)}">Full profile</a>${removeBase ? `<form method="post" action="${removeBase}/remove" style="display:inline"><input type="hidden" name="id" value="${x.id}"><button class="btn tblbtn" data-confirm="Remove ${h(x.full_name)} from this ride?">Remove from ride</button></form>` : ""}</div>
      </div></details>`;
  };
  const top = track ? `<div class="wc-arr" data-live="${h(live)}" aria-live="polite"><span class="wc-ok" aria-hidden="true"></span><span><b class="wc-an">${nf(here(list))}</b> of ${nf(list.length)} arrived</span><span class="muted wc-upd">Ticks appear as people scan their QR</span></div>` : "";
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

function routes(app, { need, page, wrap, actor, user }) {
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
    const co = list.find((x) => x.code === req.query.company) || list[0], today = R.todayLocal();
    const rides = await S().ridesFor(co, today, addDays(today, AHEAD));
    const cnt = await S().counts(co, rides.map((x) => x.key));
    const ride = rides.find((x) => x.key === req.query.ride) || rides.find((x) => !x.cancelled) || rides[0] || null;
    const who = ride ? await S().signups(co, ride.key) : [];
    if (who.length) await audit(pool, actor(req), "corp.coming.view", "corp_ride", `${co.code}:${ride.key}`, null, null, `Viewed who's coming with contact details (${who.length})`);
    const qs = (o) => "/corporate/coming?" + new URLSearchParams(o);
    const coTabs = list.length > 1 ? `<nav class="wc-tabs" aria-label="Company">${list.map((x) => `<a href="${h(qs({ company: x.code }))}" ${x.code === co.code ? 'aria-current="page"' : ""}>${h(x.name)}</a>`).join("")}</nav>` : "";
    const rideTabs = rides.length ? `<nav class="wc-rides" aria-label="Rides">${rides.slice(0, 12).map((x) => `<a href="${h(qs({ company: co.code, ride: x.key }))}" ${ride && x.key === ride.key ? 'aria-current="page"' : ""}><b>${h(DOW[new Date(x.date + "T12:00:00Z").getUTCDay()])} ${h(fmtDate(x.date).replace(/ \d{4}$/, ""))}</b><span>${x.cancelled ? "Cancelled" : `${nf((cnt[x.key] || {}).n || 0)} coming`}</span></a>`).join("")}</nav>` : "";
    const noEm = who.filter((x) => !x.emergency_contact_name && !x.emergency_contact_phone).length;
    const body = ride ? `<section class="card wc-ride"><div class="wc-sh"><div><h2>${h(dayLabel(ride.date))}${ride.date === today ? " · today" : ""}</h2>
        <p class="muted" style="margin:2px 0 0">${h(ride.title)}${whenTxt(ride) ? " · " + h(whenTxt(ride)) : ""}${ride.where ? " · " + h(ride.where) : ""}</p></div>
        <span class="wc-big"><b>${nf(who.length)}</b> coming</span></div>
        ${ride.slots.length ? `<div class="wc-sum" aria-label="Coming per timing">${ride.slots.map((sl) => `<span class="wc-chip"><b>${h(C.slotLabel(sl))}</b> (${nf(who.filter((x) => x.slot === sl).length)})</span>`).join("")}${who.some((x) => !ride.slots.includes(x.slot)) ? `<span class="wc-chip muted">Timing not chosen (${nf(who.filter((x) => !ride.slots.includes(x.slot)).length)})</span>` : ""}</div>` : ""}
        ${ride.cancelled ? '<div class="alert warn"><span class="ic">!</span><span>This ride is marked cancelled.</span></div>' : ""}
        ${who.length ? `<p class="hint wc-hint" style="margin:0 0 10px">Tap a name for her mobile, email and emergency contact.${noEm ? ` ${nf(noEm)} ${noEm === 1 ? "has" : "have"} no emergency contact on file.` : ""}</p>` : ""}
        ${cards(who, { slots: ride.slots, ...(await tracking(co, ride)) })}
        <div class="toolbar" style="margin:14px 0 0"><a class="btn" href="/corporate/signups/${encodeURIComponent(co.code)}/${encodeURIComponent(ride.key)}">Rental bikes &amp; manage</a><a class="btn ghost" href="/corporate/signups?company=${encodeURIComponent(co.code)}">Share the sign-up link</a></div></section>`
      : `<section class="card"><p class="muted" style="margin:0">No ${h(co.name)} rides in the next 8 weeks. Add them on <a href="/corporate/schedule">Schedule</a>.</p></section>`;
    res.set("Cache-Control", "no-store").send(page(req, "Who's coming", `<div class="wc">
      <div class="card-head"><div><h2 style="font-size:22px">Who's coming</h2><p class="muted" style="margin:2px 0 0">Everyone signed up for a ride. Only signed-in staff can see contact details.</p></div></div>
      ${coTabs}${rideTabs}${body}</div><script src="/whoscoming.js" defer></script>`, { active: "/corporate/coming" }));
  }));
}

module.exports = { routes, cards, strip, nextRides, tracking };
