"use strict";
/**
 * Who's coming (staff only): everyone signed up for a corporate ride, as cards you tap to open.
 * An open card shows her mobile (call / WhatsApp), work email and emergency contact, so ride leads have them on the day.
 * The public sign-up page keeps showing first name and initial only; nothing here is reachable without signing in.
 */
const { pool, tx, audit } = require("./db");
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
  // a check-in under another record with the same full name ticks the name on the list (no name twice)
  const r = (await pool.query(`SELECT coalesce(su.participant_id, a.participant_id) participant_id, to_char(min(a.at), 'HH24:MI') t FROM corp_attendance a JOIN corp_sessions s ON s.id = a.session_id
    JOIN corp_participants p ON p.id = a.participant_id
    LEFT JOIN LATERAL (SELECT x.participant_id FROM corp_signups x JOIN corp_participants q ON q.id = x.participant_id WHERE x.company = s.company AND x.ride_key = $4 AND x.status = 'Coming'
      AND (q.id = p.id OR (position(' ' in p.name_key) > 0 AND q.name_key = p.name_key)) ORDER BY (q.id = p.id) DESC LIMIT 1) su ON true
    WHERE s.company = $1 AND s.session_date = $2 AND ($3::text IS NULL OR s.kind = $3) GROUP BY 1`, [co.code, ride.date, ride.kind || null, ride.key || ""])).rows;
  return Object.fromEntries(r.map((x) => [x.participant_id, x.t]));
}

/** One phone number: call and WhatsApp buttons. */
function phone(num) {
  const d = R.normPhone(num);
  if (!d) return '<span class="muted">Not on file</span>';
  return `<a class="wc-num" href="tel:+${h(d)}">${h(num)}</a><span class="wc-acts"><a class="btn tblbtn" href="tel:+${h(d)}">Call</a><a class="btn tblbtn" href="https://wa.me/${h(d)}" target="_blank" rel="noopener">WhatsApp</a></span>`;
}

/**
 * The people cards. list: rows from corpsignup.signups(). opts.slots: the ride's timings (groups the cards),
 * opts.removeBase: staff ride page address (adds the rental switch), opts.shop: the bike shop name,
 * opts.drop: staff may take someone off the list when she cancels last minute (also on with removeBase).
 */
function cards(list, { slots = [], removeBase = "", shop = "the shop", arrived = null, live = "", share = null, scan = null, back = "", drop = false } = {}) {
  if (!list.length) return '<p class="muted wc-empty">Nobody has signed up yet.</p>';
  const track = !!arrived, at = (x) => (arrived && arrived[x.participant_id]) || "";
  const here = (l) => l.filter((x) => at(x)).length;
  // the manager link without contact details: a plain row per person, nothing to open
  const flat = (x) => `<div class="wc-p wc-flat${at(x) ? " in" : ""}" data-p="${x.participant_id}" data-pid="${h(x.pid)}"><div class="wc-row"><span class="wc-av" aria-hidden="true">${h(initials(x.full_name))}</span><span class="wc-nm"><b>${h(x.full_name)}${C.noExpTag(x, h)}</b>${x.department ? `<span class="muted">${h(x.department)}</span>` : ""}</span>${track ? `<span class="wc-ok" title="Arrived" aria-label="Arrived"></span>` : ""}</div></div>`;
  // last-minute cancel: staff only, and not once she has checked in
  const rm = (x) => ((drop || removeBase) && !share && !at(x) ? `<form method="post" action="/corporate/coming/remove" class="wc-rm" data-rm style="display:inline"><input type="hidden" name="id" value="${x.id}"><input type="hidden" name="back" value="${h(back || "/corporate/coming")}"><button class="btn tblbtn wc-rmb" data-confirm="Take ${h(x.full_name)} off this ride? She'll be listed as a late cancel. You can undo it.">Remove · cancelled late</button></form>` : "");
  const one = (x) => {
    if (share && !share.contacts && !scan) return flat(x);
    const showC = !share || share.contacts; // the scanner link without contact details: names, timing and arrival only
    const bike = x.rent ? `Rental bike${x.ref ? " · " + x.ref : ` (books with ${shop})`}` : "Own bike";
    const em = x.emergency_contact_name || x.emergency_contact_phone;
    return `<details class="wc-p${at(x) ? " in" : ""}" name="wc-person" data-p="${x.participant_id}" data-pid="${h(x.pid)}"><summary><span class="wc-av" aria-hidden="true">${h(initials(x.full_name))}</span><span class="wc-nm"><b>${h(x.full_name)}${C.noExpTag(x, h)}</b><span class="muted">${h(x.pid)}${x.department ? " · " + h(x.department) : ""}</span></span>
        <span class="wc-tags">${x.saddle_cm != null ? `<span class="wc-tag sd" title="Saddle height">Saddle ${h(+x.saddle_cm)}</span>` : ""}${x.rent ? '<span class="wc-tag">Rental</span>' : ""}${em || !showC ? "" : '<span class="wc-tag warn" title="No emergency contact on file">No emergency contact</span>'}</span>${em || !showC ? "" : '<span class="wc-dot" title="No emergency contact on file" aria-label="No emergency contact on file"></span>'}${track && scan ? `<span class="wc-t">${at(x) ? `Scanned ${h(at(x))}` : ""}</span>` : ""}${track ? `<span class="wc-ok" title="Arrived" aria-label="Arrived"></span>` : ""}<span class="wc-chev" aria-hidden="true"></span></summary>
      <div class="wc-body">${showC ? `
        <dl>
          <dt>Mobile</dt><dd>${phone(x.mobile)}</dd>
          <dt>Email</dt><dd>${x.email ? `<a href="mailto:${h(x.email)}">${h(x.email)}</a>` : '<span class="muted">Not on file</span>'}</dd>
        </dl>
        <div class="wc-em"><span class="wc-eh">Emergency contact</span>
          ${em ? `<dl><dt>Name</dt><dd>${h(x.emergency_contact_name || "—")}</dd><dt>Phone</dt><dd>${phone(x.emergency_contact_phone)}</dd></dl>` : `<p class="muted" style="margin:4px 0 0">Not on file.${share ? "" : " Ask her before the ride, or add it on her profile."}</p>`}</div>` : ""}
${showC ? "" : '<p class="hint wc-noc">Phone numbers are hidden on this scanner link. An admin can show them: Admin → Scanner links → Contact details in Who\'s coming → Turn on.</p>'}
        <dl class="wc-more">
          ${track ? `<dt>Arrived</dt><dd class="wc-at">${at(x) ? `Checked in ${h(at(x))}` : '<span class="muted">Not yet</span>'}</dd>` : ""}
          <dt class="wc-mo">ID</dt><dd class="wc-mo">${h(x.pid)}</dd>
          ${x.department ? `<dt class="wc-mo">Department</dt><dd class="wc-mo">${h(x.department)}</dd>` : ""}
          ${slots.length ? `<dt>Timing</dt><dd>${x.slot && slots.includes(x.slot) ? h(C.slotLabel(x.slot)) : "Not chosen"}</dd>` : ""}
          <dt>Bike</dt><dd>${h(bike)}${x.height_cm ? ` · ${nf(x.height_cm)} cm` : ""}${x.bike_type ? ` · ${h(x.bike_type)}` : ""}${x.bike_size ? ` · size ${h(x.bike_size)}` : ""}</dd>
          ${x.cycling_answer ? `<dt>Cycling level</dt><dd>${h(x.cycling_answer)}</dd>` : ""}
          ${x.cycling_level != null ? `<dt>Level</dt><dd>${h(LEVELS[x.cycling_level] || x.cycling_level)}</dd>` : ""}
        </dl>
        ${share ? "" : `<form class="wc-bike wc-sad" method="post" action="/corporate/participants/${encodeURIComponent(x.pid)}/saddle" data-saddle><input type="hidden" name="back" value="${h(back || "/corporate/coming")}">
          <span class="wc-eh">Saddle height</span><span class="wc-bk"><input class="inp" type="number" name="saddle_cm" value="${x.saddle_cm != null ? h(+x.saddle_cm) : ""}" min="40" max="110" step="0.5" inputmode="decimal" placeholder="cm" aria-label="Saddle height for ${h(x.full_name)} in cm"><span class="muted">cm</span><button class="btn tblbtn">Save</button></span>
          <span class="hint wc-sv">${x.saddle_cm != null ? "Kept for her next rides." : "Not set yet. Measure it once, it's kept for her next rides."}</span></form>`}
        ${share ? "" : `<form class="wc-bike" method="post" action="/corporate/participants/${encodeURIComponent(x.pid)}/bike"><input type="hidden" name="back" value="${h(back || "/corporate/coming")}">
          <span class="wc-eh">Bike type and size</span><span class="wc-bk"><input class="inp" name="bike_type" value="${h(x.bike_type || "")}" maxlength="30" placeholder="Type" list="bike-types" aria-label="Bike type for ${h(x.full_name)}"><input class="inp" name="bike_size" value="${h(x.bike_size || "")}" maxlength="20" placeholder="Size" list="bike-sizes" aria-label="Bike size for ${h(x.full_name)}"><button class="btn tblbtn">Save</button></span>
          <span class="hint">Kept for her next rides.</span></form>`}
        ${scan ? (() => { const b = [track && !at(x) ? `<button type="button" class="btn tblbtn primary" data-checkin="${h(x.pid)}">Check in by hand</button>` : "", share ? "" : `<a class="btn tblbtn" href="/corporate/participants/${encodeURIComponent(x.pid)}">Full profile</a>`, rm(x)].join(""); return b ? `<div class="toolbar wc-ci" style="margin:10px 0 0">${b}</div>` : ""; })() : ""}
        ${share || scan ? "" : `<div class="toolbar" style="margin:10px 0 0"><a class="btn tblbtn" href="/corporate/participants/${encodeURIComponent(x.pid)}">Full profile</a>${removeBase ? `<form method="post" action="${removeBase}/rent" style="display:inline"><input type="hidden" name="id" value="${x.id}"><input type="hidden" name="on" value="${x.rent ? "0" : "1"}"><button class="btn tblbtn${x.rent ? "" : " primary"}" title="Correct the rental bike list and the Excel log">${x.rent ? "Not a rental bike" : "🚲 Used a rental bike"}</button></form>` : ""}${rm(x)}</div>`}
      </div></details>`;
  };
  const top = scan ? "" : track ? `<div class="wc-arr" data-live="${h(live)}" aria-live="polite"><span class="wc-ok" aria-hidden="true"></span><span><b class="wc-an">${nf(here(list))}</b> of ${nf(list.length)} arrived</span><span class="muted wc-upd">Ticks appear as people scan their QR</span></div>` : "";
  const gcount = (l) => (track ? `<span class="wc-gc"><b class="wc-an">${nf(here(l))}</b>/${nf(l.length)} here</span>` : `<span class="muted">${nf(l.length)}</span>`);
  const dl = share ? "" : `<datalist id="bike-types">${["Road", "Hybrid", "Mountain", "Gravel", "City", "E-bike"].map((t) => `<option value="${t}">`).join("")}</datalist><datalist id="bike-sizes">${["XXS", "XS", "S", "M", "L", "XL"].map((t) => `<option value="${t}">`).join("")}</datalist>`;
  if (!slots.length) return `${dl}${top}<div class="wc-group"><div class="wc-list">${list.map(one).join("")}</div></div>`;
  const groups = [...slots.map((sl) => [C.slotLabel(sl), list.filter((x) => x.slot === sl)]), ["Timing not chosen", list.filter((x) => !slots.includes(x.slot))]].filter(([, l], i) => i < slots.length || l.length);
  return dl + top + groups.map(([lb, l]) => `<div class="wc-group"><div class="wc-gh"><span>${h(lb)}</span>${gcount(l)}</div>${l.length ? `<div class="wc-list">${l.map(one).join("")}</div>` : '<p class="muted wc-empty">Nobody yet</p>'}</div>`).join("");
}

/** People staff took off a ride after a last-minute cancel. */
async function lateCancels(co, ride) {
  if (!ride) return [];
  return (await pool.query(`SELECT su.id, p.full_name, su.updated_at FROM corp_signups su JOIN corp_participants p ON p.id = su.participant_id
    WHERE su.company = $1 AND su.ride_key = $2 AND su.status = 'Cancelled' AND su.cancel_kind = 'late' ORDER BY su.updated_at`, [co.code, ride.key])).rows;
}
/** A quiet line under the list: who cancelled late. */
const lateLine = (l) => (l.length ? `<p class="hint wc-late"><span class="wc-lx" aria-hidden="true">✕</span>Cancelled late (${nf(l.length)}): ${l.map((x) => h(x.full_name)).join(", ")}</p>` : "");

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

/** Company pills, ride chips and the chosen ride. */
async function view(list, q, { base, share = null }) {
  const co = list.find((x) => x.code === q.company) || list[0], today = R.todayLocal();
  const rides = await S().ridesFor(co, today, addDays(today, AHEAD));
  const cnt = await S().counts(co, rides.map((x) => x.key));
  const ride = rides.find((x) => x.key === q.ride) || rides.find((x) => !x.cancelled) || rides[0] || null;
  const who = ride ? await S().signups(co, ride.key) : [];
  const qs = (o) => base + "?" + new URLSearchParams(o);
  const coTabs = list.length > 1 ? `<nav class="wc-tabs" aria-label="Company">${list.map((x) => `<a href="${h(qs({ company: x.code }))}" ${x.code === co.code ? 'aria-current="page"' : ""}>${h(x.name)}</a>`).join("")}</nav>` : "";
  const rideTabs = rides.length ? `<nav class="wc-rides" aria-label="Rides">${rides.slice(0, 12).map((x) => `<a href="${h(qs({ company: co.code, ride: x.key }))}" ${ride && x.key === ride.key ? 'aria-current="page"' : ""}><b>${h(DOW[new Date(x.date + "T12:00:00Z").getUTCDay()])} ${h(fmtDate(x.date).replace(/ \d{4}$/, ""))}</b><span>${x.cancelled ? "No ride" : `${nf((cnt[x.key] || {}).n || 0)} coming`}</span></a>`).join("")}</nav>` : "";
  const noEm = who.filter((x) => !x.emergency_contact_name && !x.emergency_contact_phone).length;
  const tr = await tracking(co, ride);
  if (tr.live && share) tr.live = base + "/arrived?" + new URLSearchParams({ company: co.code, ride: ride.key });
  const contacts = !share || share.contacts;
  const body = ride ? `<section class="card wc-ride"><div class="wc-sh"><div><h2>${h(dayLabel(ride.date))}${ride.date === today ? " · today" : ""}</h2>
        <p class="muted" style="margin:2px 0 0">${h(ride.title)}${whenTxt(ride) ? " · " + h(whenTxt(ride)) : ""}${ride.where ? " · " + h(ride.where) : ""}</p></div>
        <span class="wc-big"><b>${nf(who.length)}</b> coming</span></div>
        ${ride.slots.length ? `<div class="wc-sum" aria-label="Coming per timing">${ride.slots.map((sl) => `<span class="wc-chip"><b>${h(C.slotLabel(sl))}</b> (${nf(who.filter((x) => x.slot === sl).length)})</span>`).join("")}${who.some((x) => !ride.slots.includes(x.slot)) ? `<span class="wc-chip muted">Timing not chosen (${nf(who.filter((x) => !ride.slots.includes(x.slot)).length)})</span>` : ""}</div>` : ""}
        ${ride.cancelled ? '<div class="alert warn"><span class="ic">!</span><span>No ride on this date (blocked on Corporate → Schedule).</span></div>' : ""}
        ${who.length && contacts ? `<p class="hint wc-hint" style="margin:0 0 10px">Tap a name for her mobile, email and emergency contact.${noEm && !share ? ` ${nf(noEm)} ${noEm === 1 ? "has" : "have"} no emergency contact on file.` : ""}</p>` : ""}
        ${cards(who, { slots: ride.slots, share, drop: !share, back: `/corporate/coming?${new URLSearchParams({ company: co.code, ride: ride.key })}`, ...tr })}
        ${share ? "" : lateLine(await lateCancels(co, ride))}
        ${share ? "" : `<div class="toolbar" style="margin:14px 0 0"><a class="btn" href="/corporate/signups/${encodeURIComponent(co.code)}/${encodeURIComponent(ride.key)}">Rental bikes &amp; manage</a><a class="btn ghost" href="/corporate/signups?company=${encodeURIComponent(co.code)}">Share the sign-up link</a></div>`}</section>`
    : `<section class="card"><p class="muted" style="margin:0">No ${h(co.name)} rides in the next 8 weeks.${share ? "" : ` Add them on <a href="/corporate/schedule">Schedule</a>.`}</p></section>`;
  return { co, ride, who, html: coTabs + rideTabs + body };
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
  if (!pick && q.ride) { // a later ride asked for by name (two weeks ahead at most)
    const co = list.find((x) => x.code === q.company), ride = co ? await S().rideByKey(co, q.ride) : null;
    if (ride && !ride.cancelled && ride.date >= today && ride.date <= addDays(today, 14)) pick = { co, ride };
  }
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
  return { co, ride, who, html: head + chips + sum + filt + hint + `<div class="wc sc-list">${cards(who, { slots, share: staff ? null : { contacts }, scan: true, drop: staff, back: "/corporate/scan?" + new URLSearchParams({ company: co.code, ride: ride.key }), ...tr })}</div>` + (staff ? lateLine(await lateCancels(co, ride)) : "") };
}

function routes(app, { need, page, wrap, actor, user, setFlash, limit }) {
  const STAFF = need("admin", "coordinator");
  // ids of people who have checked in; the open page asks every 20 seconds so ticks appear without a refresh
  app.get("/corporate/coming/arrived", STAFF, wrap(async (req, res) => {
    const co = (await C.companiesFor(user(req))).find((x) => x.code === req.query.company);
    const ride = co ? await S().rideByKey(co, req.query.ride) : null;
    res.set("Cache-Control", "no-store").json({ arrived: ride ? await arrivals(co, ride) : {} });
  }));
  // she cancelled last minute without using her cancel link: staff take her off the list (frees her timing and rental bike), with Undo
  app.post("/corporate/coming/remove", STAFF, wrap(async (req, res) => {
    const b = req.body || {}, id = +b.id || 0, json = /json/.test(req.get("accept") || "");
    const back = /^\/corporate\/(coming|scan|signups)(\/[\w%.-]+)*(\?[\w%=&.+-]*)?(#\w+)?$/.test(b.back || "") ? b.back : "/corporate/coming";
    const codes = (await C.companiesFor(user(req))).map((x) => x.code);
    const U = require("./undo");
    const out = await tx(async (c) => {
      const su = (await c.query(`SELECT su.*, p.full_name FROM corp_signups su JOIN corp_participants p ON p.id = su.participant_id WHERE su.id = $1 AND su.company = ANY($2) AND su.status = 'Coming'`, [id, codes])).rows[0];
      if (!su) return null;
      const w = await U.watch(c, [["corp_signups", "id = $1", [su.id]]]);
      await c.query("UPDATE corp_signups SET status = 'Cancelled', rent = FALSE, cancel_kind = 'late', updated_at = now() WHERE id = $1", [su.id]);
      const co = (await C.companiesFor(user(req))).find((x) => x.code === su.company) || { name: su.company };
      return { su, uid: await U.save(c, actor(req), `${su.full_name} taken off the ${co.name} ride of ${fmtDate(su.ride_date)} (cancelled late)`, w) };
    });
    if (out) await audit(pool, actor(req), "corp.signup.late_cancel", "corp_signup", String(out.su.id), null, { ride: out.su.ride_key, rent: out.su.rent });
    const msg = out ? `${out.su.full_name} is off the list (cancelled late).${out.su.rent ? " Her rental bike is freed." : ""}` : "She was already off the list.";
    if (json) return res.json({ ok: !!out, msg, undo: out ? out.uid : null });
    setFlash(req, out ? "ok" : "err", msg, out && out.uid);
    res.redirect(303, back);
  }));
  app.get("/corporate/coming", STAFF, wrap(async (req, res) => {
    const list = await C.companiesFor(user(req));
    if (!list.length) return res.redirect("/corporate");
    const v = await view(list, req.query, { base: "/corporate/coming" });
    if (v.who.length) await audit(pool, actor(req), "corp.coming.view", "corp_ride", `${v.co.code}:${v.ride.key}`, null, null, `Viewed who's coming with contact details (${v.who.length})`);
    res.set("Cache-Control", "no-store").send(page(req, "Who's coming", `<div class="wc">
      <div class="card-head"><div><h2 style="font-size:22px">Who's coming</h2><p class="muted" style="margin:2px 0 0">Everyone signed up for a ride. Only signed-in staff can see contact details.</p></div></div>
      ${v.html}</div><script src="/whoscoming.js" defer></script><script src="/saddle.js" defer></script>`, { active: "/corporate/coming" }));
  }));
  // the old manager link (/coming/<token>) is switched off: managers use their attendance scanner link, which shows Who's coming
  app.get(["/coming/:tok", "/coming/:tok/arrived"], (req, res) => res.status(404).set("X-Robots-Tag", "noindex").send(page(req, "Who's coming",
    `<section class="card"><h2>This link has moved</h2><p class="lead">Who's coming is now inside the attendance scanner. Ask the WMF team for your scanner link.</p></section>`, { wide: false })));
}

module.exports = { routes, cards, strip, nextRides, tracking, scanBlock, arrivals, lateCancels, lateLine };
