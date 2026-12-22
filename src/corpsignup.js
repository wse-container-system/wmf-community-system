"use strict";
/**
 * Corporate ride sign-up: one shared link per company (/ride/<token>) with that company's ride calendar.
 * Participants say they're coming, can book a rental bike and see who else is coming. Height and bike size live on the person
 * (from the uploaded list; the bike shop keeps the size up to date on its own link, /shop/<token>).
 * Staff (Corporate → Sign-ups) set the rental bikes per ride, see the list, download it and send it to the bike shop on WhatsApp.
 */
const crypto = require("crypto");
const QRCode = require("qrcode");
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const C = require("./corpdata");
const { h, fmtDate, fmtTs, monLabel, nf, table, raw } = require("./views");
const { addDays, addMonths } = require("./engine").helpers;
const MAIL = require("./mailer");
const { confirmEmail, mapHref } = require("./ridemail");

const AHEAD = 56; // how far ahead rides are open for sign-up (8 weeks)
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const sig = (s) => crypto.createHmac("sha256", process.env.SESSION_SECRET || "dev-only-secret").update("su|" + s).digest("base64url").slice(0, 16);
const dayLabel = (d) => `${DOW[new Date(d + "T12:00:00Z").getUTCDay()]} ${fmtDate(d)}`;
const short = (name) => { const w = String(name || "").trim().split(/\s+/); return w.length > 1 ? `${w[0]} ${w[w.length - 1][0]}.` : w[0] || ""; };
const SL = (sl) => C.slotLabel(sl);
/** When a ride has timings: "6–7 PM or 7–8 PM"; otherwise its start time. */
const whenTxt = (x) => (x.slots && x.slots.length ? x.slots.map(SL).join(" or ") : x.time ? t12(x.time) : "");
const t12 = (t) => { if (!t) return ""; const [hh, mm] = String(t).split(":").map(Number); return `${hh % 12 || 12}${mm ? ":" + String(mm).padStart(2, "0") : ""} ${hh >= 12 ? "PM" : "AM"}`; };

/** The company's rides (and other sessions) between two dates, each with a stable key. */
// sign-up cut-off: NMDC closes at 2 PM on the ride day (Rona), others stay open; a regular session can set its own time
const closeDefault = (code) => (code === "NMDC" ? "14:00" : "");
async function ridesFor(co, from, to) {
  const out = [];
  for (const o of await C.occurrences(pool, [co.code], from, to)) {
    const s = o.session;
    out.push({ key: `${o.date}_sc${o.sc.id}`, date: o.date, title: C.schedName(o.sc, co), time: (s && s.start_time) || o.sc.start_time || "", where: (s && s.location) || o.sc.location || "",
      mapUrl: !(s && s.location) || s.location === o.sc.location ? o.sc.map_url || "" : "",
      cancelled: !!(s && s.status === "Cancelled"), reason: (s && s.status === "Cancelled" && s.remarks) || "", kind: o.sc.kind, slots: C.parseSlots(o.sc.slots), bikesDefault: o.sc.rent_bikes !== false, close: o.sc.signup_close == null ? closeDefault(co.code) : o.sc.signup_close });
  }
  const seen = new Set(out.map((x) => x.date + "|" + x.title));
  const extra = (await pool.query("SELECT * FROM corp_sessions WHERE company = $1 AND session_date BETWEEN $2 AND $3 ORDER BY session_date, start_time NULLS LAST", [co.code, from, to])).rows;
  for (const s of extra) {
    const title = C.sessionName(s, co);
    if (seen.has(s.session_date + "|" + title) || out.some((x) => x.date === s.session_date && x.kind === s.kind)) continue;
    out.push({ key: `${s.session_date}_s${s.id}`, date: s.session_date, title, time: s.start_time || "", where: s.location || "", cancelled: s.status === "Cancelled", reason: (s.status === "Cancelled" && s.remarks) || "", kind: s.kind, slots: [], mapUrl: "", close: closeDefault(co.code) });
  }
  // rental bikes on/off: the regular session's setting, unless that one date was switched (corp_ride_rental.rent_on)
  const ov = new Map((await pool.query("SELECT ride_key, rent_on FROM corp_ride_rental WHERE company = $1 AND ride_date BETWEEN $2 AND $3 AND rent_on IS NOT NULL", [co.code, from, to])).rows.map((r) => [r.ride_key, r.rent_on]));
  const now = R.nowLocal().slice(0, 16);
  for (const x of out) { x.bikes = ov.has(x.key) ? ov.get(x.key) : x.bikesDefault !== false; x.closesAt = /^\d{2}:\d{2}$/.test(x.close || "") ? `${x.date}T${x.close}` : null; x.closed = !!(x.closesAt && now >= x.closesAt); }
  return out.sort((a, b) => a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time)));
}
async function rideByKey(co, key) {
  const m = /^(\d{4}-\d{2}-\d{2})_s(c?)(\d+)$/.exec(String(key || ""));
  if (!m) return null;
  return (await ridesFor(co, m[1], m[1])).find((x) => x.key === key) || null;
}
async function rental(co, key) {
  return (await pool.query("SELECT * FROM corp_ride_rental WHERE company = $1 AND ride_key = $2", [co.code, key])).rows[0] || null;
}
async function signups(co, key) {
  return (await pool.query(`SELECT su.*, p.full_name, p.pid, p.email, p.mobile, p.bike_size, p.bike_type, p.department, p.cycling_level, p.cycling_answer, p.emergency_contact_name, p.emergency_contact_phone, p.saddle_cm, coalesce(p.height_cm, su.height_cm) AS height_cm FROM corp_signups su JOIN corp_participants p ON p.id = su.participant_id
    WHERE su.company = $1 AND su.ride_key = $2 AND su.status = 'Coming' ORDER BY su.created_at`, [co.code, key])).rows;
}
/** Counts for many rides at once: coming and rentals per key. */
async function counts(co, keys) {
  const r = (await pool.query(`SELECT ride_key, slot, count(*)::int n, count(*) FILTER (WHERE rent)::int bikes FROM corp_signups WHERE company = $1 AND ride_key = ANY($2) AND status = 'Coming' GROUP BY 1, 2`, [co.code, keys])).rows;
  const out = {};
  for (const x of r) { const o = out[x.ride_key] || (out[x.ride_key] = { ride_key: x.ride_key, n: 0, bikes: 0, bySlot: {} }); o.n += x.n; o.bikes += x.bikes; if (x.slot) o.bySlot[x.slot] = x.n; }
  return out;
}
const rentalOpen = (rt) => !(rt && rt.closes_at && R.nowLocal().slice(0, 16) >= rt.closes_at); // rental bikes: no limit, open unless booking has closed
async function companyByToken(token) {
  return (await pool.query("SELECT * FROM corp_companies WHERE signup_token = $1 AND coalesce(active, true)", [String(token || "")])).rows[0] || null;
}
async function ensureToken(co) {
  if (co.signup_token) return co.signup_token;
  const t = crypto.randomBytes(9).toString("base64url");
  await pool.query("UPDATE corp_companies SET signup_token = $2 WHERE code = $1 AND signup_token IS NULL", [co.code, t]);
  return (await pool.query("SELECT signup_token FROM corp_companies WHERE code = $1", [co.code])).rows[0].signup_token;
}
async function shopToken() {
  const sh = await shopOf(); if (sh.token) return sh.token;
  const t = crypto.randomBytes(12).toString("base64url");
  await pool.query("INSERT INTO settings (key, value) VALUES ('rentalShop', $1) ON CONFLICT (key) DO UPDATE SET value = settings.value || $1", [JSON.stringify({ token: t })]);
  return (await shopOf()).token;
}
/** The shop's own attendance scanner: a corporate-only scanner link (names only, managed on Admin → Scanner links), made once and kept on the shop settings. */
/** Save a rider's finger signature for a ride day: on her check-in (if any) and on her sign-up (if any). Returns HH:MM, or null when there is nothing to sign. */
async function saveSign(participantId, date, png) {
  const a = await pool.query(`UPDATE corp_attendance a SET sign_png = $3, signed_at = now() FROM corp_sessions s WHERE s.id = a.session_id AND a.participant_id = $1 AND s.session_date = $2 RETURNING a.id`, [participantId, date, png]);
  const su = await pool.query("UPDATE corp_signups SET sign_png = $3, signed_at = now(), updated_at = now() WHERE participant_id = $1 AND ride_date = $2 AND status = 'Coming' RETURNING id", [participantId, date, png]);
  if (!a.rowCount && !su.rowCount) return null;
  return (await pool.query("SELECT to_char(now() AT TIME ZONE 'Asia/Dubai', 'HH24:MI') t")).rows[0].t;
}
const SIGN_PNG = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const SHOP_COS = ["NMDC"];
async function shopScanner(create) {
  const sh = await shopOf();
  let l = sh.scannerId ? (await pool.query("SELECT * FROM scanner_links WHERE id = $1", [sh.scannerId])).rows[0] : null;
  // Rona (2026-12-17): the shop's scanner is for NMDC only; set once on the link made before that (an admin can change it later)
  if (l && !sh.scannerCos) {
    l = (await pool.query("UPDATE scanner_links SET companies = $2 WHERE id = $1 RETURNING *", [l.id, SHOP_COS])).rows[0];
    await pool.query("UPDATE settings SET value = value || $1 WHERE key = 'rentalShop'", [JSON.stringify({ scannerCos: 1 })]);
  }
  // Rona (2026-12-17): on the shop's scanner every scan asks for the rider's signature; set once (an admin can switch it off)
  if (l && !sh.scannerSign) {
    l = (await pool.query("UPDATE scanner_links SET require_sign = TRUE WHERE id = $1 RETURNING *", [l.id])).rows[0];
    await pool.query("UPDATE settings SET value = value || $1 WHERE key = 'rentalShop'", [JSON.stringify({ scannerSign: 1 })]);
  }
  if (!l && create) {
    l = (await pool.query("INSERT INTO scanner_links (token, label, scope, created_by, companies, require_sign) VALUES ($1,$2,'corporate',$3,$4,TRUE) RETURNING *", [crypto.randomBytes(12).toString("base64url"), sh.name || "Wolfi's", "Bike rental shop", SHOP_COS])).rows[0];
    await pool.query("INSERT INTO settings (key, value) VALUES ('rentalShop', $1) ON CONFLICT (key) DO UPDATE SET value = settings.value || $1", [JSON.stringify({ scannerId: l.id, scannerCos: 1, scannerSign: 1 })]);
    await audit(pool, "Cycling Development", "scanner.create", "scanner_link", String(l.id), null, { label: l.label, scope: "corporate", for: "rental shop" });
  }
  return l;
}
/** The meeting point, tappable: opens the map. */
const meetBox = (x) => (x.where ? `<a class="rs-meet" href="${h(mapHref(x.where, x.mapUrl))}" target="_blank" rel="noopener"><span class="rs-pin" aria-hidden="true">📍</span><span><span class="rs-ml">Meeting point</span><b>${h(x.where)}</b></span><span class="rs-go">Map ↗</span></a>` : "");
/** One-tap cancel link per sign-up: /ride/<company token>/x/<sign-up id>.<signature>. Signed, so it can't be guessed. */
const cancelCode = (id) => `${id}.${crypto.createHmac("sha256", process.env.SESSION_SECRET || "dev-only-secret").update("cx|" + id).digest("base64url").slice(0, 22)}`;
const fromCancelCode = (code) => { const m = /^(\d+)\.[\w-]{22}$/.exec(String(code || "")); return m && cancelCode(+m[1]) === code ? +m[1] : null; };
const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
const SIGN_TEXT = "I attended the ride.";
const signText = (sh) => R.clean(sh && sh.signText) || SIGN_TEXT;
const shopOf = async () => { const r = (await pool.query("SELECT value FROM settings WHERE key = 'rentalShop'")).rows[0]; return (r && r.value) || { name: "Wolfi's", phone: "" }; };

module.exports = function corpSignup(app, { need, page, setFlash, actor, user, wrap, limit }) {
  const S = need("admin", "coordinator");

  // ---------- who is this? remembered on this phone after the first sign-up (signed, so it can't be faked)
  const cookieName = (co) => "rs_" + co.code;
  const whoFromCookie = async (req, co) => {
    const raw0 = String((req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(cookieName(co) + "=")) || "").split("=")[1] || "";
    const [pid, s] = decodeURIComponent(raw0).split(".");
    if (!pid || !s || s !== sig("who|" + pid)) return null;
    return (await pool.query("SELECT * FROM corp_participants WHERE pid = $1 AND company = $2", [pid, co.code])).rows[0] || null;
  };
  const remember = (res, co, p) => res.append("Set-Cookie", `${cookieName(co)}=${encodeURIComponent(p.pid + "." + sig("who|" + p.pid))}; Path=/ride; Max-Age=${180 * 86400}; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);

  // ---------- public: the company's ride calendar and sign-up
  async function publicPage(req, res, co, { key, err, v = {}, askName = false, askHeight = false, done } = {}) {
    const today = R.todayLocal(), rides = (await ridesFor(co, today, addDays(today, AHEAD))).filter((x) => !x.cancelled || x.date >= today);
    const m = /^\d{4}-\d{2}$/.test(req.query.m || "") ? req.query.m : (key ? key.slice(0, 7) : today.slice(0, 7));
    const me = await whoFromCookie(req, co);
    const sel = key ? rides.find((x) => x.key === key) : null;
    const cnt = await counts(co, rides.map((x) => x.key));
    const base = `/ride/${encodeURIComponent(co.signup_token)}`;
    // month grid
    const first = m + "-01", startG = addDays(first, -((new Date(first + "T12:00:00Z").getUTCDay() + 6) % 7));
    const byDay = new Map(); for (const x of rides) (byDay.get(x.date) || byDay.set(x.date, []).get(x.date)).push(x);
    let cells = ""; for (let i = 0; i < 42; i++) {
      const d = addDays(startG, i); if (i >= 35 && d.slice(0, 7) !== m) break;
      const list = byDay.get(d) || [], out = d.slice(0, 7) !== m;
      cells += list.length && !out ? `<a class="rs-d on${sel && sel.date === d ? " sel" : ""}${list.every((x) => x.cancelled) ? " off" : ""}" href="${base}?k=${encodeURIComponent(list[0].key)}#signup"${list.every((x) => x.cancelled) ? ' title="No ride"' : ""}>${+d.slice(8)}</a>`
        : `<span class="rs-d${out ? " out" : ""}${d < today ? " past" : ""}">${+d.slice(8)}</span>`;
    }
    const minM = today.slice(0, 7), maxM = addDays(today, AHEAD).slice(0, 7);
    const nav = `<div class="rs-mh">${m > minM ? `<a class="btn tblbtn" href="${base}?m=${addMonths(m, -1)}" aria-label="Previous month">‹</a>` : "<span></span>"}<b>${h(monLabel(m, true))}</b>${m < maxM ? `<a class="btn tblbtn" href="${base}?m=${addMonths(m, 1)}" aria-label="Next month">›</a>` : "<span></span>"}</div>`;
    // the list under the calendar: this week's rides only (or the next ride when nothing is left this week); other dates are in the calendar
    const sunday = addDays(today, (7 - new Date(today + "T12:00:00Z").getUTCDay()) % 7);
    let week = rides.filter((x) => x.date >= today && x.date <= sunday); if (!week.length) week = rides.filter((x) => x.date >= today && !x.cancelled).slice(0, 1);
    const list = week.map((x) => { const c = cnt[x.key] || {};
      return `<a class="rs-ride${sel && sel.key === x.key ? " sel" : ""}${x.cancelled ? " off" : ""}" href="${base}?k=${encodeURIComponent(x.key)}#signup"><b>${h(dayLabel(x.date))}${whenTxt(x) ? " · " + h(whenTxt(x)) : ""}</b><span>${h(x.title)}${x.where ? " · " + h(x.where) : ""}</span><span class="${x.cancelled || x.closed ? "rs-no" : "muted"}">${x.cancelled ? `No ride${x.reason ? " · " + h(x.reason) : ""}` : x.closed ? "Sign-up closed" : x.slots.length ? x.slots.map((sl) => `${nf((c.bySlot || {})[sl] || 0)} at ${h(SL(sl))}`).join(" · ") : `${nf(c.n || 0)} coming`}</span></a>`; }).join("")
      || '<p class="muted">No rides planned yet.</p>';
    // the chosen ride: sign-up form, or "you're in"
    let panel = "";
    if (sel) {
      const rt = await rental(co, sel.key), who = await signups(co, sel.key), taken = who.filter((x) => x.rent).length;
      const mine = me ? who.find((x) => x.participant_id === me.id) : null;
      const shop = await shopOf(), viaLink = !!shop.link, note = `${co.name} Corporate Ride`;
      const canRent = sel.bikes && (viaLink || rentalOpen(rt, taken) || (mine && mine.rent));
      // renting through the shop's own booking page: the button, and what to write in the booking description
      const bookBox = `<div class="rs-ref"><b>Book your rental bike with ${h(shop.name || "the shop")}</b><br>In the booking description, write: <b>${h(note)}</b>
        <div class="toolbar" style="margin:8px 0 0"><a class="btn primary" href="${h(shop.link)}" target="_blank" rel="noopener">Book a bike with ${h(shop.name || "the shop")} ↗</a><button class="btn" type="button" data-copy="${h(note)}">Copy "${h(note)}"</button></div></div>`;
      const names = (l) => l.map((x) => `<span${mine && x.id === mine.id ? ' class="me"' : ""}>${h(short(x.full_name))}</span>`).join(" · ");
      const slotted = sel.slots.length ? [...sel.slots.map((sl) => [SL(sl), who.filter((x) => x.slot === sl)]), ["Timing not chosen", who.filter((x) => !sel.slots.includes(x.slot))]].filter(([, l], i) => i < sel.slots.length || l.length) : null;
      const whoList = slotted ? `<div class="rs-who rs-slots"><b>Who's coming (${who.length})</b>${slotted.map(([lb, l]) => `<div class="rs-slot"><div class="rs-sh"><span>${h(lb)}</span><span class="muted">${l.length}</span></div>${l.length ? `<p>${names(l)}</p>` : '<p class="muted">Nobody yet</p>'}</div>`).join("")}</div>`
        : who.length ? `<p class="rs-who"><b>Who's coming (${who.length})</b><br>${names(who)}</p>` : '<p class="muted">Nobody yet. Be the first!</p>';
      const keepSlot = mine && mine.slot ? `<input type="hidden" name="slot" value="${h(mine.slot)}">` : "";
      // one timing per ride (Rona, 15 Dec 2026): once booked, the other timing is shown but can't be booked; to change, cancel first
      const hasSlot = !!(mine && mine.slot && sel.slots.includes(mine.slot));
      const slotSwitch = !mine || sel.slots.length < 2 ? "" : hasSlot ? `<div class="rs-lock" aria-label="Your timing">${sel.slots.map((sl) => sl === mine.slot ? `<span class="rs-lk on">✓ ${h(SL(sl))}</span>` : `<span class="rs-lk off" aria-disabled="true">${h(SL(sl))}</span>`).join("")}<span class="hint">One timing per ride. To change it, cancel your place and sign up again.</span></div>`
        : `<form class="rs-switch" method="post" action="${base}/signup"><input type="hidden" name="k" value="${h(sel.key)}"><input type="hidden" name="who" value="${h(me.pid)}"><input type="hidden" name="rent" value="${mine.rent ? "1" : "0"}">
          <span class="muted">Choose your timing:</span>${sel.slots.map((sl) => `<button class="btn tblbtn" name="slot" value="${h(sl)}">${h(SL(sl))}</button>`).join("")}</form>`;
      const slotPick = sel.slots.length ? `<fieldset class="rs-bike rs-pick"><legend>Which timing?</legend>${sel.slots.map((sl, i) => { const n = who.filter((x) => x.slot === sl).length;
        return `<label class="check"><input type="radio" name="slot" value="${h(sl)}" required ${v.slot === sl || (!v.slot && sel.slots.length === 1 && i === 0) ? "checked" : ""}> <span>${h(SL(sl))}</span><span class="muted">${n ? `${n} coming` : ""}</span></label>`; }).join("")}</fieldset>` : "";
      const rentLine = rt && (rt.price || rt.closes_at) ? `<p class="hint" style="margin:0">${[rt.price ? `AED ${nf(+rt.price)}` : "", rt.closes_at ? `book by ${h(dayLabel(rt.closes_at.slice(0, 10)))} ${h(t12(rt.closes_at.slice(11, 16)))}` : ""].filter(Boolean).join(" · ")}</p>` : "";
      if (sel.cancelled) { const nx = rides.find((x) => x.date > sel.date && !x.cancelled);
        panel = `<div class="rs-noride"><span class="rs-nr-tag">No ride</span><h2>${h(dayLabel(sel.date))}</h2><p class="lead">There's no ride on this day${sel.reason ? `: ${h(sel.reason)}` : ""}. Sign-up is closed.</p>
          ${nx ? `<a class="btn primary" href="${base}?k=${encodeURIComponent(nx.key)}#signup">Next ride: ${h(dayLabel(nx.date))} →</a>` : ""}</div>`; }
      else if (mine) {
        panel = `${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}<h2>You're in, ${h(String(mine.full_name).split(" ")[0])}!</h2><p class="lead">${h(dayLabel(sel.date))}${sel.slots.length ? (mine.slot && sel.slots.includes(mine.slot) ? " · <b>" + h(SL(mine.slot)) + "</b>" : "") : sel.time ? " · " + h(t12(sel.time)) : ""}</p>${meetBox(sel)}${sel.closed ? "" : slotSwitch}
          ${!sel.bikes ? "" : sel.closed ? (mine.rent ? `<p class="rs-ref">Rental bike booked${mine.ref ? ` · ref <b>${h(mine.ref)}</b>` : ""}</p>` : "<p>Riding your own bike.</p>") : mine.rent && viaLink ? `${bookBox}<form method="post" action="${base}/signup" style="margin:8px 0 10px"><input type="hidden" name="k" value="${h(sel.key)}"><input type="hidden" name="who" value="${h(me.pid)}">${keepSlot}<input type="hidden" name="rent" value="0"><button class="btn tblbtn">I'll bring my own bike instead</button></form>`
          : !mine.rent && viaLink ? `<p>Riding your own bike.</p><form method="post" action="${base}/signup" style="margin:0 0 10px"><input type="hidden" name="k" value="${h(sel.key)}"><input type="hidden" name="who" value="${h(me.pid)}">${keepSlot}<input type="hidden" name="rent" value="1"><button class="btn">I need a rental bike</button></form>`
          : mine.rent ? `<p class="rs-ref">Rental bike booked · ref <b>${h(mine.ref)}</b></p>
            <form method="post" action="${base}/signup" style="margin:0 0 10px"><input type="hidden" name="k" value="${h(sel.key)}"><input type="hidden" name="who" value="${h(me.pid)}">${keepSlot}<input type="hidden" name="rent" value="0"><button class="btn tblbtn">Switch to my own bike</button></form>`
          : `<p>Riding your own bike.</p>${rentalOpen(rt, taken) ? `<form class="rs-bike" method="post" action="${base}/signup" style="margin-bottom:10px"><input type="hidden" name="k" value="${h(sel.key)}"><input type="hidden" name="who" value="${h(me.pid)}">${keepSlot}<input type="hidden" name="rent" value="1">
              <b>Need a bike? Rent one${rt && rt.price ? ` (AED ${nf(+rt.price)})` : ""}</b>${rentLine}<button class="btn primary">Book a rental bike</button></form>` : ""}`}
          ${me.saddle_cm == null ? `<form class="form sd-once" method="post" action="${base}/saddle"><input type="hidden" name="k" value="${h(sel.key)}">
            <b>Your saddle height</b><span class="hint" style="margin:0">Add it once after the ride team sets your bike. It's kept for your next rides.</span>
            <span class="sd-row"><input class="inp" type="number" name="saddle_cm" required min="40" max="110" step="0.5" inputmode="decimal" placeholder="e.g. 72.5" aria-label="Saddle height in cm"><span class="muted">cm</span><button class="btn primary">Save</button></span></form>`
            : `<p class="hint sd-have">Saddle height on file: <b>${h(+me.saddle_cm)} cm</b>. Need it changed? Ask the ride team.</p>`}
          ${C.needsHeight(me) ? `<form class="form ht-once" method="post" action="${base}/height"><input type="hidden" name="k" value="${h(sel.key)}">${C.heightField({ h, url: "", show: true })}<button class="btn">Save my height</button></form>` : ""}
          <p class="hint">Bring your personal QR code: <a href="${h(C.cqPath(me.pid))}">open my QR code</a>.</p>
          <form class="rs-cancel" method="post" action="${base}/cancel"><input type="hidden" name="k" value="${h(sel.key)}"><button class="btn" data-confirm="Cancel your place${mine.rent ? " and your rental bike" : ""}?">Can't make it? Cancel my place</button></form>${whoList}`;
      } else if (sel.closed) { const nx = rides.find((x) => x.date > sel.date && !x.cancelled && !x.closed);
        panel = `${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}<div class="rs-noride rs-closed"><span class="rs-nr-tag">Sign-up closed</span><h2>${h(dayLabel(sel.date))}</h2><p class="lead">Sign-up for this ride closed at ${h(t12(sel.close))}.</p>
          ${nx ? `<a class="btn primary" href="${base}?k=${encodeURIComponent(nx.key)}#signup">Next ride: ${h(dayLabel(nx.date))} →</a>` : ""}</div>${whoList}`;
      } else {
        panel = `<h2>Sign up · ${h(dayLabel(sel.date))}</h2><p class="lead">${h(sel.title)}${whenTxt(sel) ? " · " + h(whenTxt(sel)) : ""}</p>${meetBox(sel)}
          ${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}
          <form class="form" method="post" action="${base}/signup" id="rsForm"><input type="hidden" name="k" value="${h(sel.key)}">
            ${me ? `<p style="margin:0">Signing up as <b>${h(me.full_name)}</b> (${h(me.pid)}). <a href="${base}/forget?k=${encodeURIComponent(sel.key)}">Not you?</a></p><input type="hidden" name="who" value="${h(me.pid)}">`
              : `<label>Your work email or ID<input name="who" required maxlength="160" value="${h(v.who || "")}" placeholder="name@company.com or ${h(co.code)}-0012" autocomplete="email"></label>
            ${askName ? `<p class="hint" style="margin:0">We couldn't find you on the ${h(co.name)} list. Add your name and mobile to join.</p>
              <label>Full name<input name="full_name" required maxlength="120" value="${h(v.full_name || "")}"></label>
              <label>Mobile<input name="mobile" maxlength="30" inputmode="tel" value="${h(v.mobile || "")}" placeholder="05x xxx xxxx"></label>` : ""}`}
            ${C.heightField({ h, url: `${base}/height-check`, value: v.height_cm, show: me ? C.needsHeight(me) : askName || askHeight })}
            ${slotPick}
            ${!sel.bikes ? '<input type="hidden" name="rent" value="0">' : viaLink ? `<fieldset class="rs-bike"><legend>Bike</legend>
              <label class="check"><input type="radio" name="rent" value="0" ${v.rent === "1" ? "" : "checked"}> <span>I'll bring my own bike</span></label>
              <label class="check"><input type="radio" name="rent" value="1" ${v.rent === "1" ? "checked" : ""}> <span>I need a rental bike (I'll book it with ${h(shop.name || "the shop")})</span></label>
              <p class="hint rs-h" style="margin:0">After you sign up you'll get the ${h(shop.name || "shop")} booking link. In the booking description, write <b>${h(note)}</b>.</p></fieldset>`
            : canRent ? `<fieldset class="rs-bike"><legend>Bike</legend>
              <label class="check"><input type="radio" name="rent" value="0" ${v.rent === "1" ? "" : "checked"}> <span>I'll bring my own bike</span></label>
              <label class="check"><input type="radio" name="rent" value="1" ${v.rent === "1" ? "checked" : ""}> <span>Rent a bike${rt && rt.price ? ` (AED ${nf(+rt.price)})` : ""}</span></label>${rentLine}</fieldset>`
              : `<p class="hint">Booking for rental bikes has closed.</p>`}
            <button class="btn primary big">I'm coming</button>${sel.closesAt ? `<p class="hint rs-cut">Sign-up closes at ${h(t12(sel.close))} on the ride day.</p>` : ""}</form>${whoList}`;
      }
    }
    const shareMsg = `${co.name} cycling: sign up for our rides here ${req.protocol}://${req.get("host")}${base}`;
    res.set("Cache-Control", "no-store").send(page(req, `${co.name} rides`, `<section class="card rs-top"><div class="wc-eyebrow">${h(co.name)} cycling programme</div><h2 style="margin:4px 0 0">Ride sign-up</h2>
        <p class="lead" style="margin:4px 0 0">${rides.some((x) => x.bikes && !x.cancelled) ? "Pick a ride, tell us you're coming, and book a rental bike if you need one." : "Pick a ride and tell us you're coming."}</p></section>
      ${done ? `<div class="flash ok" role="status">${h(done)}</div>` : ""}
      <div class="rs-grid"><section class="card"><div class="rs-cal">${nav}<div class="rs-dow">${["M", "T", "W", "T", "F", "S", "S"].map((x) => `<span>${x}</span>`).join("")}</div><div class="rs-days">${cells}</div>${rides.some((x) => x.cancelled && x.date.startsWith(m)) ? '<p class="rs-leg"><span class="rs-d on off">8</span> No ride</p>' : ""}</div>
        <p class="hint" style="margin:12px 0 0">${week.length && week[0].date <= sunday ? "This week" : "Next ride"} · tap a date above for other rides</p><div class="rs-list" style="margin-top:6px">${list}</div></section>
      <section class="card" id="signup">${panel || '<p class="muted" style="margin:0">Tap a ride in the calendar to sign up.</p>'}</section></div>
      <p class="muted" style="text-align:center;font-size:12px">Cycling Development · <a href="https://wa.me/?text=${encodeURIComponent(shareMsg)}" target="_blank" rel="noopener">Share this page</a></p>`,
    { wide: false, scripts: '<script src="/heightask.js"></script>' }));
  }
  app.get("/ride/:token", wrap(async (req, res) => {
    const co = await companyByToken(req.params.token);
    if (!co) return res.status(404).send(page(req, "Ride sign-up", `<section class="card"><h2>This link doesn't work</h2><p class="lead">Ask the programme team for the new link.</p></section>`, { wide: false }));
    let key = R.clean(req.query.k);
    if (!key) { const t = R.todayLocal(), next = (await ridesFor(co, t, addDays(t, AHEAD))).find((x) => !x.cancelled && !x.closed); if (next && !req.query.m) key = next.key; }
    await publicPage(req, res, co, { key, err: req.query.bk === "1" ? "You already have a timing for this ride. One timing per ride: to change it, cancel your place and sign up again." : "", done: req.query.done === "1" ? `You're signed up. See you on the ride!${req.query.mail === "1" ? " A confirmation is on its way to your email." : ""}` : req.query.done === "0" ? "Your place is cancelled." : req.query.sd === "1" ? "Saddle height saved. It's kept for your next rides." : "" });
  }));
  app.get("/ride/:token/forget", wrap(async (req, res) => {
    const co = await companyByToken(req.params.token); if (!co) return res.redirect("/");
    res.append("Set-Cookie", `${cookieName(co)}=; Path=/ride; Max-Age=0`);
    res.redirect(`/ride/${encodeURIComponent(co.signup_token)}?k=${encodeURIComponent(R.clean(req.query.k))}#signup`);
  }));
  const rl = limit ? limit("ridesignup", 120, 60 * 60e3) : (req, res, next) => next();
  app.post("/ride/:token/signup", rl, wrap(async (req, res) => {
    const co = await companyByToken(req.params.token); if (!co) return res.status(404).send("Not found");
    const b = req.body || {}, key = R.clean(b.k), ride = await rideByKey(co, key), today = R.todayLocal();
    if (!ride || ride.cancelled || ride.date < today || ride.date > addDays(today, AHEAD)) return publicPage(req, res, co, { key, err: "That ride isn't open for sign-up." });
    if (ride.closed) return publicPage(req, res, co, { key, err: `Sign-up for this ride closed at ${t12(ride.close)}.` });
    const again = (err, askName, askHeight) => publicPage(req, res, co, { key, err, v: b, askName, askHeight });
    // who: remembered on this phone, an ID, or a work email; new people join with name and mobile
    const whoTxt = R.clean(b.who), pid = C.pidFromScan(whoTxt), mail = R.normEmail(whoTxt);
    let p = (await whoFromCookie(req, co));
    if (!p || (whoTxt && whoTxt !== p.pid)) {
      p = null;
      if (pid) p = (await pool.query("SELECT * FROM corp_participants WHERE pid = $1 AND company = $2", [pid, co.code])).rows[0] || null;
      else if (R.EMAIL_RE.test(mail || "")) p = await C.findParticipant(pool, co.code, { email: mail });
      else return again("Enter your work email or your ID.");
    }
    if (!p) {
      if (pid) return again(`${pid} isn't on the ${co.name} list. Check the number, or use your work email.`);
      const doms = String(co.email_domain || "").toLowerCase().split(/[\s,;]+/).map((d) => d.replace(/^@/, "")).filter(Boolean);
      if (doms.length && !doms.some((d) => mail.endsWith("@" + d))) return again(`Use your ${co.name} work email (${doms.join(", ")}).`);
      if (co.qr_access === "list") return again(`You're not on the ${co.name} list yet. Please ask the programme team to add you.`);
      if (R.clean(b.full_name).length < 3) return again("", true);
      // no second record for a name already on the list (Rona, 15 Dec 2026): use that record when it has no email yet
      const nk = C.fullKey(C.nameKey(b.full_name)), twin = nk ? (await pool.query("SELECT * FROM corp_participants WHERE company = $1 AND name_key = $2 ORDER BY id LIMIT 1", [co.code, nk])).rows[0] : null;
      if (twin && twin.email) return again(`${twin.full_name} is already on the ${co.name} list with another email. Sign up with that email or your ID (${co.code}-…), or ask the programme team.`, true);
      if (twin) p = (await pool.query("UPDATE corp_participants SET email = $2, mobile = coalesce(mobile, $3), updated_at = now() WHERE id = $1 RETURNING *", [twin.id, mail, R.normPhone(b.mobile) || null])).rows[0];
    }
    if (!p) {
      if (!C.heightCm(b.height_cm)) return again(b.height_cm ? "Enter your height in cm, for example 165." : "Please add your height.", true);
      p = await tx(async (c) => {
        const np = await C.createParticipant(c, { company: co.code, full_name: b.full_name, email: mail }, "Ride sign-up", "Ride sign-up");
        const ph = R.normPhone(b.mobile); return ph ? (await c.query("UPDATE corp_participants SET mobile = $2 WHERE id = $1 RETURNING *", [np.id, ph])).rows[0] : np;
      });
    }
    // height: asked once, only when her record has none (changing the bike or timing of a place she already has never asks)
    const hcm = C.heightCm(b.height_cm);
    if (C.needsHeight(p)) {
      const already = (await pool.query("SELECT 1 FROM corp_signups WHERE ride_key = $1 AND participant_id = $2 AND status = 'Coming'", [key, p.id])).rowCount;
      if (!hcm && !already) return again(b.height_cm ? "Enter your height in cm, for example 165." : "One more question before you're in: your height.", false, true);
      if (hcm) p = await C.saveHeight(pool, p, hcm, "Ride sign-up");
    }
    const slotIn = ride.slots.includes(R.clean(b.slot)) ? R.clean(b.slot) : null;
    const rent = b.rent === "1" && ride.bikes, viaLink = !!(await shopOf()).link, height = p.height_cm || null; // from her record (the uploaded list, or asked once above)
    const out = await tx(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [co.code + key]); // one booking at a time per ride
      const rt = (await c.query("SELECT * FROM corp_ride_rental WHERE company = $1 AND ride_key = $2", [co.code, key])).rows[0];
      const cur = (await c.query("SELECT * FROM corp_signups WHERE ride_key = $1 AND participant_id = $2", [key, p.id])).rows[0];
      const taken = (await c.query("SELECT count(*)::int n FROM corp_signups WHERE company = $1 AND ride_key = $2 AND status = 'Coming' AND rent AND participant_id <> $3", [co.code, key, p.id])).rows[0].n;
      if (rent && !viaLink && !(cur && cur.rent && cur.status === "Coming") && !rentalOpen(rt, taken)) return { err: "Booking for rental bikes has closed for this ride. You can still come on your own bike." };
      const booked = cur && cur.status === "Coming" && ride.slots.includes(cur.slot) ? cur.slot : null;
      if (booked && slotIn && slotIn !== booked) return { booked: true };
      const slot = ride.slots.length ? booked || slotIn : null;
      if (ride.slots.length && !slot) return { err: "Choose which timing you're coming to." };
      // no name twice on a ride date: not on another ride that day, and not under another record with the same full name
      const other = (await c.query(`SELECT su.ride_key, su.slot, q.id = $4 AS self FROM corp_signups su JOIN corp_participants q ON q.id = su.participant_id
        WHERE su.company = $1 AND su.ride_date = $2 AND su.status = 'Coming' AND ((q.id = $4 AND su.ride_key <> $3) OR (q.id <> $4 AND $5::text <> '' AND q.name_key = $5)) LIMIT 1`,
      [co.code, ride.date, key, p.id, C.fullKey(p.name_key)])).rows[0];
      if (other) return { err: other.self ? "You already have a place on a ride this day." : `${p.full_name} is already booked on this ride${other.slot ? ` (${SL(other.slot)})` : ""}. Ask the programme team if that isn't you.` };
      let ref = cur && cur.ref;
      if (rent && !viaLink && !ref) { const n = (await c.query("SELECT count(*)::int n FROM corp_signups WHERE company = $1 AND ride_key = $2 AND ref IS NOT NULL", [co.code, key])).rows[0].n + 1; ref = `${co.code}-${ride.date.slice(5, 7)}${ride.date.slice(8)}-${String(n).padStart(2, "0")}`; }
      await c.query(`INSERT INTO corp_signups (company, ride_key, ride_date, participant_id, rent, height_cm, ref, status, slot) VALUES ($1,$2,$3,$4,$5,$6,$7,'Coming',$8)
        ON CONFLICT (ride_key, participant_id) DO UPDATE SET rent = $5, height_cm = $6, ref = coalesce(corp_signups.ref, $7), status = 'Coming', slot = $8, cancel_kind = NULL, noshow_reason = NULL, noshow_note = NULL, updated_at = now()`,
      [co.code, key, ride.date, p.id, rent, rent && height ? height : null, rent && !viaLink ? ref : null, slot]);
      await audit(c, "Ride sign-up", "corp.signup", "corp_participant", p.pid, null, { ride: key, rent, slot });
      // confirmation email: on a new sign-up (or coming back after cancelling), and an updated one when the timing changes; not for a bike switch
      const fresh = !cur || cur.status !== "Coming", moved = !fresh && ride.slots.length > 1 && cur.slot !== slot;
      return { mail: fresh || moved ? { updated: moved, slot, rent, ref } : null };
    });
    if (out.booked) { remember(res, co, p); return res.redirect(303, `/ride/${encodeURIComponent(co.signup_token)}?k=${encodeURIComponent(key)}&bk=1#signup`); } // her place, with the note
    if (out.err) return again(out.err);
    remember(res, co, p);
    const willMail = !!(out.mail && MAIL.configured() && R.EMAIL_RE.test(p.email || ""));
    res.redirect(303, `/ride/${encodeURIComponent(co.signup_token)}?k=${encodeURIComponent(key)}&done=1${willMail ? "&mail=1" : ""}#signup`);
    if (willMail) sendConfirm(req, co, ride, p, out.mail).catch((e) => console.error("Ride confirmation email failed:", e.message || e)); // never blocks the sign-up
  }));
  /** Does this email / ID need the height question? Answers yes or no only, never the height itself. */
  const rlh = limit ? limit("heightcheck", 60, 60 * 60e3) : (req, res, next) => next();
  app.post("/ride/:token/height-check", rlh, wrap(async (req, res) => {
    const co = await companyByToken(req.params.token); if (!co) return res.status(404).json({ ask: false });
    const whoTxt = R.clean((req.body || {}).who), pid = C.pidFromScan(whoTxt), mail = R.normEmail(whoTxt);
    let p = null;
    if (pid) p = (await pool.query("SELECT height_cm FROM corp_participants WHERE pid = $1 AND company = $2", [pid, co.code])).rows[0] || null;
    else if (R.EMAIL_RE.test(mail || "")) p = await C.findParticipant(pool, co.code, { email: mail });
    else return res.json({ ask: false });
    res.set("Cache-Control", "no-store").json({ ask: C.needsHeight(p) });
  }));
  // saddle height: the rider adds it herself, once (a value already on file is never replaced from this public page)
  app.post("/ride/:token/saddle", rl, wrap(async (req, res) => {
    const co = await companyByToken(req.params.token); if (!co) return res.status(404).send("Not found");
    const b = req.body || {}, key = R.clean(b.k), me = await whoFromCookie(req, co);
    const n = Math.round(parseFloat(String(b.saddle_cm || "").replace(",", ".")) * 2) / 2, v = n >= 40 && n <= 110 ? n : null;
    if (me && v == null) return publicPage(req, res, co, { key, err: "Enter your saddle height in cm, for example 72.5." });
    if (me) {
      const r = await pool.query("UPDATE corp_participants SET saddle_cm = $2, updated_at = now() WHERE id = $1 AND saddle_cm IS NULL", [me.id, v]);
      if (r.rowCount) await audit(pool, "Ride sign-up", "corp.saddle", "corp_participant", me.pid, { saddle_cm: null }, { saddle_cm: v, by: "rider" });
    }
    res.redirect(303, `/ride/${encodeURIComponent(co.signup_token)}?k=${encodeURIComponent(key)}&sd=1#signup`);
  }));
  app.post("/ride/:token/height", rl, wrap(async (req, res) => {
    const co = await companyByToken(req.params.token); if (!co) return res.status(404).send("Not found");
    const b = req.body || {}, key = R.clean(b.k), me = await whoFromCookie(req, co), hcm = C.heightCm(b.height_cm);
    if (me && !hcm) return publicPage(req, res, co, { key, err: "Enter your height in cm, for example 165." });
    if (me) await C.saveHeight(pool, me, hcm, "Ride sign-up");
    res.redirect(303, `/ride/${encodeURIComponent(co.signup_token)}?k=${encodeURIComponent(key)}#signup`);
  }));
  app.post("/ride/:token/cancel", rl, wrap(async (req, res) => {
    const co = await companyByToken(req.params.token); if (!co) return res.status(404).send("Not found");
    const key = R.clean((req.body || {}).k), me = await whoFromCookie(req, co);
    if (me) {
      await pool.query("UPDATE corp_signups SET status = 'Cancelled', rent = FALSE, cancel_kind = NULL, updated_at = now() WHERE company = $1 AND ride_key = $2 AND participant_id = $3", [co.code, key, me.id]);
      await audit(pool, "Ride sign-up", "corp.signup.cancel", "corp_participant", me.pid, null, { ride: key });
    }
    res.redirect(303, `/ride/${encodeURIComponent(co.signup_token)}?k=${encodeURIComponent(key)}&done=0#signup`);
  }));

  // ---------- the confirmation email (sent after the page has answered, so a mail problem never blocks the sign-up)
  async function emailData(req, co, ride, p, { updated = false, slot, rent, ref }, suId) {
    const shop = await shopOf(), b = baseUrl(req);
    return { first: String(p.full_name || "").trim().split(/\s+/)[0] || "there", company: co.name, color: co.color, day: dayLabel(ride.date),
      when: slot ? SL(slot) : ride.time ? t12(ride.time) : "", where: ride.where, mapUrl: ride.mapUrl, rent, ref, shopName: shop.name, shopLink: shop.link || "",
      noBike: !ride.bikes, note: `${co.name} Corporate Ride`, qrUrl: b + C.cqPath(p.pid), cancelUrl: `${b}/ride/${encodeURIComponent(co.signup_token)}/x/${cancelCode(suId)}`, updated };
  }
  async function sendConfirm(req, co, ride, p, m) {
    const su = (await pool.query("SELECT id FROM corp_signups WHERE ride_key = $1 AND participant_id = $2", [ride.key, p.id])).rows[0]; if (!su) return;
    const mail = confirmEmail(await emailData(req, co, ride, p, m, su.id));
    if (!(await MAIL.send({ to: p.email, subject: mail.subject, text: mail.text, html: mail.html }))) return;
    await pool.query("UPDATE corp_signups SET confirm_sent_at = now() WHERE id = $1", [su.id]);
    await audit(pool, "Ride sign-up", "corp.signup.confirm_email", "corp_participant", p.pid, null, { ride: ride.key, slot: m.slot, updated: m.updated });
  }

  // ---------- cancel from the email: one tap to confirm, then "sign me up again" to undo
  async function byCode(req) {
    const co = await companyByToken(req.params.token), id = fromCancelCode(req.params.code); if (!co || !id) return {};
    const su = (await pool.query("SELECT su.*, p.full_name, p.pid FROM corp_signups su JOIN corp_participants p ON p.id = su.participant_id WHERE su.id = $1 AND su.company = $2", [id, co.code])).rows[0];
    return { co, su, ride: su ? await rideByKey(co, su.ride_key) : null };
  }
  app.get("/ride/:token/x/:code", wrap(async (req, res) => {
    const { co, su, ride } = await byCode(req);
    if (!su || !ride) return res.status(404).send(page(req, "Cancel my place", `<section class="card"><h2>This link doesn't work</h2><p class="lead">The ride may have been removed. Ask the programme team if you need help.</p></section>`, { wide: false }));
    const self = `/ride/${encodeURIComponent(co.signup_token)}/x/${h(req.params.code)}`, first = String(su.full_name || "").split(" ")[0], past = ride.date < R.todayLocal();
    const what = `<p class="lead" style="margin:0">${h(dayLabel(ride.date))}${su.slot ? " · <b>" + h(SL(su.slot)) + "</b>" : ride.time ? " · " + h(t12(ride.time)) : ""}</p>${meetBox(ride)}`;
    const body = su.status === "Coming"
      ? `<h2>Can't make it, ${h(first)}?</h2>${what}${past || ride.cancelled ? '<p class="muted">This ride is over or cancelled, so there is nothing to cancel.</p>'
        : `<form method="post" action="${self}" style="margin-top:12px"><input type="hidden" name="action" value="cancel"><button class="btn primary big danger" style="width:100%;justify-content:center">Yes, cancel my place${su.rent ? " and rental bike" : ""}</button></form>
          <p class="hint" style="margin:10px 0 0">Your spot goes to someone else and you're taken off the list of who's coming.</p>`}`
      : `<h2>Your place is cancelled</h2>${what}${past || ride.cancelled ? "" : `<form method="post" action="${self}" style="margin-top:12px"><input type="hidden" name="action" value="undo"><button class="btn big" style="width:100%;justify-content:center">Undo: sign me up again</button></form>`}`;
    res.set("Cache-Control", "no-store").send(page(req, "Cancel my place", `<section class="card rs-x"><div class="wc-eyebrow">${h(co.name)} cycling programme</div>${req.query.done === "1" ? '<div class="flash ok" role="status">Done. Thanks for letting us know.</div>' : req.query.done === "2" ? `<div class="flash ok" role="status">You're back on the list. See you there!</div>` : ""}${body}
      <p style="margin:14px 0 0"><a href="/ride/${encodeURIComponent(co.signup_token)}?k=${encodeURIComponent(ride.key)}#signup">See all rides</a></p></section>`, { wide: false }));
  }));
  app.post("/ride/:token/x/:code", rl, wrap(async (req, res) => {
    const { co, su, ride } = await byCode(req); if (!su || !ride) return res.status(404).send("Not found");
    const open = !ride.cancelled && ride.date >= R.todayLocal(), act = (req.body || {}).action;
    if (open && act === "cancel" && su.status === "Coming") {
      await pool.query("UPDATE corp_signups SET status = 'Cancelled', updated_at = now() WHERE id = $1", [su.id]);
      await audit(pool, "Ride sign-up", "corp.signup.cancel", "corp_participant", su.pid, null, { ride: su.ride_key, via: "email link" });
    } else if (open && act === "undo" && su.status !== "Coming") {
      const slot = ride.slots.length ? (ride.slots.includes(su.slot) ? su.slot : null) : su.slot;
      await pool.query("UPDATE corp_signups SET status = 'Coming', slot = $2, cancel_kind = NULL, noshow_reason = NULL, noshow_note = NULL, updated_at = now() WHERE id = $1", [su.id, slot]);
      await audit(pool, "Ride sign-up", "corp.signup.undo_cancel", "corp_participant", su.pid, null, { ride: su.ride_key, via: "email link" });
    }
    res.redirect(303, `/ride/${encodeURIComponent(co.signup_token)}/x/${encodeURIComponent(req.params.code)}?done=${act === "undo" ? 2 : 1}`);
  }));

  // staff: what the confirmation email looks like (made-up rider, the company's next ride)
  app.get("/corporate/signups/email-preview", S, wrap(async (req, res) => {
    const sc = await scope(req); if (!sc.co) return res.redirect("/corporate");
    const co = { ...sc.co, signup_token: await ensureToken(sc.co) }, today = R.todayLocal();
    const ride = (await ridesFor(co, today, addDays(today, AHEAD))).find((x) => !x.cancelled) || { key: today + "_s0", date: today, time: "", where: "", mapUrl: "", slots: [] };
    const m = confirmEmail(await emailData(req, co, ride, { full_name: "Sara Example", pid: `${co.code}-0000` }, { slot: ride.slots[0] || null, rent: req.query.rent === "1", ref: "" }, 0));
    if (req.query.raw === "1") return res.set({ "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'" }).type("html").send(m.html);
    res.send(page(req, "Confirmation email", `<p class="muted" style="margin:0 0 6px"><a href="/corporate/signups?company=${encodeURIComponent(co.code)}">‹ Ride sign-ups</a></p>
      <section class="card"><h2>Confirmation email · ${h(co.name)}</h2><p class="lead">Sent automatically when someone signs up with an email address, and again if she changes her timing. ${MAIL.configured() ? '<span class="badge good">Sending on</span>' : '<span class="badge">Sending off</span> Set SMTP_HOST, SMTP_USER and SMTP_PASS in Render to switch it on.'}</p>
      <p class="hint">Example with a made-up rider · <b>${h(m.subject)}</b> · <a href="?${h(new URLSearchParams({ company: co.code, rent: req.query.rent === "1" ? "0" : "1" }))}">${req.query.rent === "1" ? "Show own bike" : "Show rental bike"}</a></p>
      <iframe title="Email preview" src="?${h(new URLSearchParams({ company: co.code, rent: req.query.rent === "1" ? "1" : "0", raw: "1" }))}" style="width:100%;height:720px;border:1px solid var(--line);border-radius:12px;background:#f5f6f8"></iframe></section>`));
  }));

  // ---------- staff: share the link, set rental bikes, see who's coming, send the rental list
  async function scope(req) {
    const list = await C.companiesFor(user(req));
    return { list, co: list.find((x) => x.code === req.query.company) || list[0] || null };
  }
  const coSelect = (sc) => `<form class="toolbar noprint" method="get" style="margin:0"><label class="f"><span>Company</span><select class="inp" name="company" data-autosubmit>${sc.list.map((x) => `<option value="${h(x.code)}" ${x.code === sc.co.code ? "selected" : ""}>${h(x.name)}</option>`).join("")}</select></label></form>`;
  const wolfiMsg = (co, ride, list) => `Hi ${"{shop}"} team,\nBike rental booking for the ${co.name} ride, ${dayLabel(ride.date)}${ride.time ? ", " + t12(ride.time) : ""}${ride.where ? ", " + ride.where : ""}.\n${list.length} bike${list.length === 1 ? "" : "s"}:\n${list.map((x, i) => `${i + 1}. ${x.ref} · ${x.full_name}${x.height_cm ? ` · ${x.height_cm} cm` : ""}${x.bike_type ? ` · ${x.bike_type}` : ""}${x.bike_size ? ` · size ${x.bike_size}` : ""}`).join("\n")}\nPlease confirm. Thank you!`;

  app.get("/corporate/signups", S, wrap(async (req, res) => {
    const sc = await scope(req); if (!sc.co) return res.redirect("/corporate");
    const co = sc.co, token = await ensureToken(co), link = `${(process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "")}/ride/${token}`;
    const qr = await QRCode.toDataURL(link, { margin: 1, width: 320 });
    const today = R.todayLocal(), rides = await ridesFor(co, today, addDays(today, AHEAD)), cnt = await counts(co, rides.map((x) => x.key));
    const rts = Object.fromEntries((await pool.query("SELECT * FROM corp_ride_rental WHERE company = $1 AND ride_date >= $2", [co.code, today])).rows.map((x) => [x.ride_key, x]));
    const shop = await shopOf(), shopLink = `${(process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "")}/shop/${await shopToken()}`;
    const scan = await shopScanner(true), scanLink = scan && scan.active ? `${baseUrl(req)}/s/${scan.token}` : "";
    const msg = `Hi ladies! Sign up for the ${co.name} rides here and book a rental bike if you need one: ${link}`;
    res.send(page(req, "Ride sign-ups", `<div class="card-head"><div><h2 style="font-size:22px">Ride sign-ups</h2><p class="muted" style="margin:2px 0 0">Participants sign up for rides, book rental bikes and see who's coming.</p></div>${coSelect(sc)}</div>
      <div class="grid"><section class="card c8"><div class="card-head"><h2>${h(co.name)}: upcoming rides</h2><form class="rl-form" method="get" action="/corporate/signups/rentals-log.xlsx" title="Rental bike bookings with who arrived, for cross-checking with ${h(shop.name || "the shop")}"><input type="hidden" name="company" value="${h(co.code)}">
          <select class="inp" name="month" aria-label="Month to export">${monthOpts(today, today.slice(0, 7))}</select>
          <button class="btn tblbtn">⬇ Rental bike log (Excel)</button></form></div>
        ${table(["Date", "Session", "Coming", "Rental bikes", ""], rides.map((x) => { const c = cnt[x.key] || {}, rt = rts[x.key];
          return [dayLabel(x.date) + (whenTxt(x) ? " · " + whenTxt(x) : ""), raw(`${h(x.title)}${x.cancelled ? ' <span class="badge">No ride</span>' : ""}`), x.slots.length && c.n ? `${nf(c.n)} (${x.slots.map((sl) => `${nf((c.bySlot || {})[sl] || 0)} at ${SL(sl)}`).join(", ")})` : nf(c.n || 0), !x.bikes ? "Off" : c.bikes ? nf(c.bikes) : "—",
            raw(`<a class="btn tblbtn primary" href="/corporate/coming?${h(new URLSearchParams({ company: co.code, ride: x.key }))}">Who's coming</a> <a class="btn tblbtn" href="/corporate/signups/${encodeURIComponent(co.code)}/${encodeURIComponent(x.key)}">Bikes</a>`)]; }), { num: [2], empty: "No rides in the next 8 weeks. Add them on Corporate → Schedule." })}
        ${await (async () => { const past = (await ridesFor(co, addDays(today, -56), addDays(today, -1))).reverse(), pc = await counts(co, past.map((x) => x.key)), had = past.filter((x) => (pc[x.key] || {}).n);
          return had.length ? `<details class="sg-past"><summary>Past rides (last 8 weeks) · fix who used a rental bike</summary>${table(["Date", "Riders", "Bikes", ""], had.map((x) => { const c = pc[x.key] || {};
            return [raw(`<span style="white-space:nowrap">${h(fmtDate(x.date))}</span>`), nf(c.n || 0), c.bikes ? nf(c.bikes) : "—", raw(`<a class="btn tblbtn" style="white-space:nowrap" href="/corporate/signups/${encodeURIComponent(co.code)}/${encodeURIComponent(x.key)}">Bikes</a>`)]; }), { num: [1, 2] })}</details>` : ""; })()}</section>
      <section class="card c4"><h2>Share with ${h(co.name)}</h2><p class="lead">One link for everyone at ${h(co.name)}. No sign-in: they use their work email or ID.</p>
        <div class="sc-row"><input class="inp" value="${h(link)}" readonly aria-label="Sign-up link"><button class="btn" type="button" data-copy="${h(link)}">Copy</button></div>
        <div class="toolbar" style="margin:10px 0 0"><a class="btn primary" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Share on WhatsApp</a><a class="btn" href="${qr}" download="${h(co.code)}-ride-signup-QR.png">QR code</a><a class="btn" href="${h(link)}" target="_blank" rel="noopener">Open</a></div>
        <p class="hint" style="margin:10px 0 0">Everyone who signs up with an email gets a short confirmation automatically (${MAIL.configured() ? "sending on" : "sending off: set SMTP in Render"}). <a href="/corporate/signups/email-preview?company=${encodeURIComponent(co.code)}">See the email</a></p>
        <h2 style="margin-top:18px">Bike rental shop</h2>
        <p class="lead" style="margin:0 0 6px">${h(/'s$/i.test(shop.name || "") ? shop.name : (shop.name || "The shop") + "'s")} own link: everyone who booked a rental bike, with height, and a bike type and size they keep up to date.</p>
        <div class="sc-row"><input class="inp" value="${h(shopLink)}" readonly aria-label="Shop link"><button class="btn" type="button" data-copy="${h(shopLink)}">Copy</button></div>
        <div class="toolbar" style="margin:8px 0 12px"><a class="btn" href="https://wa.me/${h(shop.phone || "")}?text=${encodeURIComponent(`Hi ${shop.name || "team"}! Here is the list of ladies booking rental bikes for our corporate rides, with their height. Please add the bike type and size for each one, so it's ready for next time: ${shopLink}`)}" target="_blank" rel="noopener">Send to ${h(shop.name || "shop")} on WhatsApp</a><a class="btn" href="${h(shopLink)}" target="_blank" rel="noopener">Open</a></div>
        <h2 style="margin-top:6px">Check-in scanner for ${h(shop.name || "the shop")}</h2>
        ${scanLink ? `<p class="lead" style="margin:0 0 6px">${h(shop.name || "The shop")} scans the riders' QR codes at NMDC rides. No sign-in; Who's coming shows names only.</p>
        <div class="sc-row"><input class="inp" value="${h(scanLink)}" readonly aria-label="Scanner link"><button class="btn" type="button" data-copy="${h(scanLink)}">Copy</button></div>
        <div class="toolbar" style="margin:8px 0 0"><a class="btn" href="https://wa.me/${h(shop.phone || "")}?text=${encodeURIComponent(`Hi ${shop.name || "team"}! Here is your attendance scanner for our corporate rides. Open it on the phone at the ride and tap Start scanning to check the ladies in with their QR code: ${scanLink}`)}" target="_blank" rel="noopener">Send on WhatsApp</a><a class="btn" href="${h(scanLink)}" target="_blank" rel="noopener">Open</a></div>
        <p class="hint" style="margin:8px 0 0">Also a button on the shop link above.${user(req).role === "admin" ? ` Switch it off or show contacts on <a href="/admin/scanners">Admin → Scanner links</a>.` : ""}</p>`
        : `<p class="lead" style="margin:0">Switched off.${user(req).role === "admin" ? ` Switch it on again on <a href="/admin/scanners">Admin → Scanner links</a>.` : " Ask an administrator to switch it on."}</p>`}
        <h2 style="margin-top:18px">Shop details</h2>
        <form class="form" method="post" action="/corporate/signups/shop"><input type="hidden" name="company" value="${h(co.code)}">
          <label>Shop name<input name="name" maxlength="60" value="${h(shop.name || "")}"></label>
          <label>Booking link <span class="hint">(when set, the ladies book their own bike on it)</span><input name="link" type="url" maxlength="400" value="${h(shop.link || "")}" placeholder="https://…"></label>
          <label>WhatsApp number <span class="hint">(the rental list goes straight to this chat)</span><input name="phone" maxlength="30" inputmode="tel" value="${h(shop.phone || "")}" placeholder="+971 5x xxx xxxx"></label>
          <label>Text riders sign <span class="hint">(they sign with a finger on ${h(shop.name || "the shop")}'s link)</span><textarea class="inp" name="signText" rows="3" maxlength="400">${h(signText(shop))}</textarea></label>
          <button class="btn">Save</button></form></section></div>`, { active: "/corporate/signups" }));
  }));
  // ---------- the bike shop's own page (no sign-in): upcoming rental bookings with height; they set the bike size
  // "Prepare": how many bikes of each type + size the shop needs (from the type/size on each rider), riders with none set counted apart
  const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL"], sizeRank = (z) => { const i = SIZE_ORDER.indexOf(z); return i < 0 ? 99 : i; };
  const prepareRow = (list, slot) => {
    const by = new Map(); let open = 0; const nx = list.filter((x) => C.noExperience(x)).length;
    for (const x of list) { const t = R.clean(x.bike_type), z = R.clean(x.bike_size).toUpperCase(); if (!z && !t) { open++; continue; } const k = `${t}|${z}`; by.set(k, (by.get(k) || 0) + 1); }
    const combos = [...by].map(([k, n]) => { const [t, z] = k.split("|"); return { t, z, n }; }).sort((a, b) => sizeRank(a.z) - sizeRank(b.z) || a.z.localeCompare(b.z) || a.t.localeCompare(b.t));
    return `<div class="bk-row sh-prep" data-slot="${h(slot)}"${slot ? " hidden" : ""}><span class="bk-l">Prepare</span>${combos.map((c) => `<span class="bk-chip bk-pre"><b>${nf(c.n)}</b> × ${c.t ? h(c.t) : "Any type"}${c.z ? ` <b>${h(c.z)}</b>` : ""}</span>`).join("")}${open ? `<span class="bk-chip muted">${nf(open)} not set yet</span>` : ""}${!combos.length && !open ? '<span class="muted">Nobody</span>' : ""}${nx ? `<span class="bk-chip nx-chip"><b>${nf(nx)}</b> no experience</span>` : ""}</div>`;
  };
  async function shopByToken(t) { const sh = await shopOf(); return sh.token && String(t || "") === sh.token ? sh : null; }
  app.get("/shop/:token", wrap(async (req, res) => {
    const sh = await shopByToken(req.params.token);
    if (!sh) return res.status(404).send(page(req, "Bike rentals", `<section class="card"><h2>This link doesn't work</h2><p class="lead">Ask the Cycling Development team for the new link.</p></section>`, { wide: false }));
    const today = R.todayLocal(), cos = await C.companies(pool), base = `/shop/${encodeURIComponent(req.params.token)}`, scan = await shopScanner(true);
    const rows = (await pool.query(`SELECT su.id, su.ride_key, su.ride_date::text AS d, su.company, su.ref, su.slot, su.participant_id, to_char(su.signed_at AT TIME ZONE 'Asia/Dubai', 'HH24:MI') AS signed, p.pid, p.full_name, p.bike_size, p.bike_type, p.saddle_cm, p.cycling_answer, coalesce(p.height_cm, su.height_cm) AS height_cm
      FROM corp_signups su JOIN corp_participants p ON p.id = su.participant_id WHERE su.rent AND su.status = 'Coming' AND su.ride_date >= $1 ORDER BY su.ride_date, su.company, su.slot NULLS LAST, p.full_name`, [today])).rows;
    const groups = new Map(); for (const r of rows) { const k = r.company + "|" + r.ride_key; (groups.get(k) || groups.set(k, []).get(k)).push(r); }
    let html = "";
    for (const [k, list] of groups) {
      const co = cos.find((x) => x.code === list[0].company) || { code: list[0].company, name: list[0].company }, ride = await rideByKey(co, list[0].ride_key);
      // on the day: who has arrived (QR scanned or ticked at check-in), so the shop sees which booked bikes were used
      const onDay = !!(ride && !ride.cancelled && ride.date <= today), arr = onDay ? await require("./whoscoming").arrivals(co, ride) : {}, here = list.filter((x) => arr[x.participant_id]).length;
      // on the day: she signs with her finger to confirm she attended the ride
      const signBtn = (x) => `<button type="button" class="sh-sign${x.signed ? " done" : ""}" data-id="${h(x.id)}" data-name="${h(x.full_name)}" data-bike="${h([x.bike_type, x.bike_size].filter(Boolean).join(" "))}">${x.signed ? `✓ Signed ${h(x.signed)}` : "✍ Sign"}</button>`;
      const arrCell = (x) => raw(arr[x.participant_id] ? `<span class="sh-in"><span class="wc-ok" aria-hidden="true"></span>${h(arr[x.participant_id])}</span>` : '<span class="sh-notyet">—</span>');
      const slots = ride && ride.slots && ride.slots.length ? ride.slots : [], tm = (x) => (x.slot && slots.includes(x.slot) ? SL(x.slot) : slots.length ? "Not chosen" : ride && ride.time ? t12(ride.time) : "—");
      html += `<section class="card sh-ride"><h2>${h(co.name)} · ${h(dayLabel(list[0].d))}${ride && whenTxt(ride) ? " · " + h(whenTxt(ride)) : ""}</h2>
        <div class="bk-top"><span class="bk-total"><b>${nf(list.length)}</b> bike${list.length === 1 ? "" : "s"}</span>${slots.length > 1 ? `<span class="sh-tabs" role="tablist" aria-label="Timing"><button type="button" class="sh-tab on" data-slot="">All ${nf(list.length)}</button>${slots.map((sl) => `<button type="button" class="sh-tab" data-slot="${h(sl)}">${h(SL(sl))} ${nf(list.filter((x) => x.slot === sl).length)}</button>`).join("")}</span>` : ""}${onDay ? `<span class="sh-arr"><span class="wc-ok" aria-hidden="true"></span>${nf(here)}/${nf(list.length)} arrived</span>` : ""}</div>
        ${prepareRow(list, "")}${slots.length > 1 ? slots.map((sl) => prepareRow(list.filter((x) => x.slot === sl), sl)).join("") : ""}
        ${table([...(onDay ? ["Arrived"] : []), "Name", ...(slots.length ? ["Timing"] : []), "Height", "Saddle", "Bike"], list.map((x) => [...(onDay ? [arrCell(x)] : []), raw(`<span class="sh-nm" data-slot="${h(x.slot && slots.includes(x.slot) ? x.slot : "-")}">${h(x.full_name)}</span>${C.noExpTag(x, h)}${onDay ? signBtn(x) : ""}`), ...(slots.length ? [tm(x)] : []), raw(`<span class="sh-lb">Height </span>${x.height_cm ? `${h(x.height_cm)} cm` : "—"}`), raw(`<span class="sh-lb">Saddle </span>${x.saddle_cm != null ? `<b>${h(+x.saddle_cm)} cm</b>` : "—"}`),
          raw(`<form class="sh-size" method="post" action="${base}/size"><input type="hidden" name="pid" value="${h(x.pid)}"><input class="inp sh-type" name="bike_type" value="${h(x.bike_type || "")}" maxlength="30" placeholder="Type" list="types" aria-label="Bike type for ${h(x.full_name)}"><input class="inp" name="bike_size" value="${h(x.bike_size || "")}" maxlength="20" placeholder="Size" list="sizes" aria-label="Bike size for ${h(x.full_name)}"><button class="btn tblbtn">Save</button></form>`)]))}</section>`;
    }
    res.set("Cache-Control", "no-store").send(page(req, "Bike rentals", `<section class="card"><h2 style="margin:0">${h(sh.name || "Bike")} rentals</h2>
        <p class="lead" style="margin:4px 0 0"><span class="sh-live" data-live="${h(base)}"><span class="sh-dot" aria-hidden="true"></span>Live</span> Rental bikes for the coming rides.</p>
        ${scan && scan.active ? `<a class="btn primary sh-scan" href="/s/${h(encodeURIComponent(scan.token))}">📷 Scan check-ins</a>` : ""}
        <form class="rl-form sh-log" method="get" action="${base}/log.xlsx"><select class="inp" name="month" aria-label="Month">${monthOpts(today, today.slice(0, 7))}</select><button class="btn tblbtn">⬇ Excel</button></form></section>
      ${req.query.saved ? `<div class="flash ok" role="status">Saved.</div>` : ""}
      <div class="sh-rides">${html || '<section class="card"><p class="muted" style="margin:0">No rental bikes booked for the coming rides yet.</p></section>'}</div>
      <dialog class="sg-dlg" id="signDlg" data-post="${h(base)}/sign"><form method="dialog" class="sg-box"><div class="sg-head"><b id="sgName"></b><span id="sgBike" class="muted"></span></div>
        <p class="sg-text">${h(signText(sh))}</p>
        <canvas id="sgPad" class="sg-pad" width="600" height="220" aria-label="Sign here with your finger"></canvas>
        <p class="sg-hint">Sign above with your finger</p>
        <div class="sg-btns"><button type="button" class="btn tblbtn" id="sgClear">Clear</button><button type="button" class="btn tblbtn" id="sgCancel">Cancel</button><button type="button" class="btn primary" id="sgSave" disabled>Save signature</button></div>
        <p class="sg-err" id="sgErr" hidden></p></form></dialog>
      <datalist id="types">${["Road", "Hybrid", "Mountain", "Gravel", "City", "E-bike"].map((x) => `<option value="${x}">`).join("")}</datalist><datalist id="sizes">${["XXS", "XS", "S", "M", "L", "XL"].map((x) => `<option value="${x}">`).join("")}</datalist>`, { wide: true, scripts: '<script src="/shoplive.js" defer></script><script src="/shopsign.js" defer></script>' }));
  }));
  app.post("/shop/:token/size", rl, wrap(async (req, res) => {
    const sh = await shopByToken(req.params.token); if (!sh) return res.status(404).send("Not found");
    const b = req.body || {}, size = R.clean(b.bike_size).slice(0, 20) || null, type = R.clean(b.bike_type).slice(0, 30) || null;
    // only someone with a rental booking can be changed from this page
    const p = (await pool.query("SELECT p.* FROM corp_participants p WHERE p.pid = $1 AND EXISTS (SELECT 1 FROM corp_signups su WHERE su.participant_id = p.id AND su.rent)", [R.clean(b.pid)])).rows[0];
    if (p) { await pool.query("UPDATE corp_participants SET bike_size = $2, bike_type = $3, updated_at = now() WHERE id = $1", [p.id, size, type]); await audit(pool, `Bike shop (${sh.name || "shop"})`, "corp.bikeSize", "corp_participant", p.pid, { bike_size: p.bike_size, bike_type: p.bike_type }, { bike_size: size, bike_type: type }); }
    res.redirect(303, `/shop/${encodeURIComponent(req.params.token)}?saved=1`);
  }));
  // the rider signs on the shop's phone to confirm she attended the ride (only on the ride day, only a rental booking)
  app.post("/shop/:token/sign", rl, wrap(async (req, res) => {
    const sh = await shopByToken(req.params.token); if (!sh) return res.status(404).json({ ok: false });
    const b = req.body || {}, png = String(b.png || "");
    if (!SIGN_PNG.test(png) || png.length > 150000) return res.status(400).json({ ok: false, message: "The signature didn't come through. Try again." });
    const r = (await pool.query("SELECT id, company, ride_key, participant_id, ride_date::text AS d FROM corp_signups WHERE id = $1 AND rent AND status = 'Coming' AND ride_date <= $2", [+b.id || 0, R.todayLocal()])).rows[0];
    if (r) r.at = await saveSign(r.participant_id, r.d, png);
    if (!r) return res.status(404).json({ ok: false, message: "This booking can't be signed (not today's ride, or no rental bike)." });
    await audit(pool, `Bike shop (${sh.name || "shop"})`, "corp.rental.sign", "corp_signup", String(r.id), null, { ride: r.ride_key });
    res.json({ ok: true, at: r.at });
  }));
  app.post("/corporate/signups/shop", S, wrap(async (req, res) => {
    const b = req.body || {}, old = await shopOf(), v = { token: old.token, scannerId: old.scannerId, scannerCos: old.scannerCos, scannerSign: old.scannerSign, signText: R.clean(b.signText).slice(0, 400) || old.signText || "", name: R.clean(b.name).slice(0, 60) || "Wolfi's", phone: R.normPhone(b.phone) || "", link: /^https:\/\/\S+$/i.test(R.clean(b.link)) ? R.clean(b.link).slice(0, 400) : "" };
    if (R.clean(b.link) && !v.link) { setFlash(req, "err", "The booking link must start with https://"); return res.redirect("/corporate/signups?company=" + encodeURIComponent(R.clean(b.company))); }
    await pool.query("INSERT INTO settings (key, value) VALUES ('rentalShop', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [JSON.stringify(v)]);
    await audit(pool, actor(req), "corp.rentalShop", "settings", "rentalShop", null, v);
    setFlash(req, "ok", "Bike rental shop saved.");
    res.redirect("/corporate/signups?company=" + encodeURIComponent(R.clean(b.company)));
  }));
  async function loadRide(req) {
    const list = await C.companiesFor(user(req)), co = list.find((x) => x.code === req.params.code);
    if (!co) return null;
    const ride = await rideByKey(co, req.params.key);
    return ride ? { co, ride } : null;
  }
  app.get("/corporate/signups/:code/:key", S, wrap(async (req, res) => {
    const L = await loadRide(req); if (!L) return res.redirect("/corporate/signups");
    const { co, ride } = L, rt = await rental(co, ride.key), who = await signups(co, ride.key), bikes = who.filter((x) => x.rent), shop = await shopOf();
    const base = `/corporate/signups/${encodeURIComponent(co.code)}/${encodeURIComponent(ride.key)}`;
    const msg = (shop.link ? `Hi ${shop.name || "Wolfi's"} team,\nThese ladies from the ${co.name} ride on ${dayLabel(ride.date)}${ride.time ? ", " + t12(ride.time) : ""} are booking rental bikes on your link (description "${co.name} Corporate Ride"):\n${bikes.map((x, i) => `${i + 1}. ${x.full_name}${x.height_cm ? ` · ${x.height_cm} cm` : ""}${x.bike_type ? ` · ${x.bike_type}` : ""}${x.bike_size ? ` · size ${x.bike_size}` : ""}`).join("\n")}\nThank you!` : wolfiMsg(co, ride, bikes).replace("{shop}", shop.name || "Wolfi's")) + `\n${(user(req).name || "").split(" ")[0] || "Cycling Development"} · Cycling Development`;
    res.send(page(req, "Ride sign-ups", `<p class="muted" style="margin:0 0 6px"><a href="/corporate/signups?company=${h(co.code)}">‹ All rides</a></p>
      <div class="card-head"><div><h2 style="font-size:22px">${h(co.name)} · ${h(dayLabel(ride.date))}</h2><p class="muted" style="margin:2px 0 0">${h(ride.title)}${whenTxt(ride) ? " · " + h(whenTxt(ride)) : ""}${ride.where ? " · " + h(ride.where) : ""} · ${nf(who.length)} coming${ride.slots.length ? ` (${ride.slots.map((sl) => `${nf(who.filter((x) => x.slot === sl).length)} at ${h(SL(sl))}`).join(", ")})` : ""} · ${nf(bikes.length)} rental bike${bikes.length === 1 ? "" : "s"}</p></div></div>
      <div class="grid">${shop.link ? `<section class="card c4"><h2>Bike rental for this ride</h2><p class="lead">The ladies book their own bike on the ${h(shop.name || "shop")} booking link, writing <b>${h(co.name)} Corporate Ride</b> in the description. This list shows who said she needs a rental bike, to check against ${h(shop.name || "the shop")}'s bookings.</p>
        <p><a class="btn" href="${h(shop.link)}" target="_blank" rel="noopener">Open the booking link ↗</a></p><p class="hint">Change the link on <a href="/corporate/signups?company=${h(co.code)}">Ride sign-ups</a>.</p></section>` : `<section class="card c4"><h2>Bike rental for this ride</h2><p class="lead">Rental bikes are open for everyone, with no limit. Add a price or a closing time if you need to.</p>
        <form class="form" method="post" action="${base}/rental">
          <label>Price per bike, AED <span class="hint">(optional, shown to them)</span><input type="number" name="price" min="0" step="1" value="${h(rt && rt.price != null ? +rt.price : "")}"></label>
          <label>Booking closes <span class="hint">(optional)</span><input type="datetime-local" name="closes_at" value="${h(rt && rt.closes_at ? rt.closes_at : "")}"></label>
          <button class="btn primary">Save</button></form></section>`}
      <section class="card c8"><div class="si-top"><h2>Rental list for ${h(shop.name || "the shop")} (${nf(bikes.length)})</h2>
        <div class="toolbar" style="margin:0"><a class="btn" href="/shop/${encodeURIComponent(await shopToken())}" target="_blank" rel="noopener" title="The live list for ${h(shop.name || "the shop")}: copy this page's link to share it">${h(/'s$/i.test(shop.name || "") ? shop.name : (shop.name || "Shop") + "'s")} live link ↗</a>${bikes.length ? `<a class="btn" href="${base}/rentals.xlsx">Download Excel</a><a class="btn" href="/corporate/signups/rentals-log.xlsx?company=${encodeURIComponent(L.co.code)}">All rides log</a><a class="btn primary" href="https://wa.me/${h(shop.phone || "")}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Send to ${h(shop.name || "shop")} on WhatsApp</a>` : ""}</div></div>
        ${table(["Ref", "Name", "ID", "Height", "Signed", "Bike type and size"], bikes.map((x) => [x.ref || "—", x.full_name, x.pid, x.height_cm ? `${nf(x.height_cm)} cm` : "—",
          raw(x.sign_png ? `<img class="sg-img" src="${h(x.sign_png)}" alt="Signature of ${h(x.full_name)}" title="Signed ${h(fmtTs(x.signed_at))}">` : '<span class="muted">—</span>'),
          raw(`<form class="sh-size" method="post" action="/corporate/participants/${encodeURIComponent(x.pid)}/bike"><input type="hidden" name="back" value="${h(base)}"><input class="inp sh-type" name="bike_type" value="${h(x.bike_type || "")}" maxlength="30" placeholder="Type" list="bike-types" aria-label="Bike type for ${h(x.full_name)}"><input class="inp" name="bike_size" value="${h(x.bike_size || "")}" maxlength="20" placeholder="Size" list="bike-sizes" aria-label="Bike size for ${h(x.full_name)}"><button class="btn tblbtn">Save</button></form>`)]), { empty: "No rental bikes booked yet." })}
        ${bikes.length ? `<p class="hint" style="margin:6px 0 0">Type and size are saved on the person and show again when she signs up for the next ride.</p>` : ""}
        ${bikes.length ? `<details style="margin-top:10px"><summary class="hint">See the WhatsApp message</summary><pre class="rs-msg">${h(msg)}</pre></details>` : ""}${shop.phone ? "" : `<p class="hint">Add the shop's WhatsApp number on <a href="/corporate/signups?company=${h(co.code)}">Ride sign-ups</a> so the message opens in their chat.</p>`}</section>
      <section class="card c12" id="who"><div class="si-top"><h2>Who's coming (${nf(who.length)})</h2><a class="btn primary" href="/corporate/coming?${h(new URLSearchParams({ company: co.code, ride: ride.key }))}">Open Who's coming</a></div>
        ${ride.slots.length ? `<div class="wc-sum">${ride.slots.map((sl) => `<span class="wc-chip"><b>${h(SL(sl))}</b> (${nf(who.filter((x) => x.slot === sl).length)})</span>`).join("")}</div>` : ""}
        ${who.length ? `<p class="hint wc-hint" style="margin:0 0 10px">Tap a name for her mobile, email and emergency contact${ride.bikes || bikes.length ? ", or to change whether she used a rental bike" : ""}.</p>` : ""}
        <div class="wc">${require("./whoscoming").cards(who, { slots: ride.slots, removeBase: base, back: base, shop: shop.name || "the shop", ...(await require("./whoscoming").tracking(co, ride)) })}</div>${require("./whoscoming").lateLine(await require("./whoscoming").lateCancels(co, ride))}</section></div><script src="/whoscoming.js" defer></script><script src="/saddle.js" defer></script>`, { active: "/corporate/signups" }));
  }));
  app.post("/corporate/signups/:code/:key/rental", S, wrap(async (req, res) => {
    const L = await loadRide(req); if (!L) return res.redirect("/corporate/signups");
    const b = req.body || {}, bikes = 0, price = b.price === "" || b.price == null ? null : Math.max(0, +b.price || 0);
    const closes = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.closes_at || "") ? b.closes_at : null;
    await pool.query(`INSERT INTO corp_ride_rental (company, ride_key, ride_date, bikes, price, closes_at) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (company, ride_key) DO UPDATE SET bikes = $4, price = $5, closes_at = $6`, [L.co.code, L.ride.key, L.ride.date, bikes, price, closes]);
    await audit(pool, actor(req), "corp.rental.set", "corp_ride", `${L.co.code}:${L.ride.key}`, null, { bikes, price, closes });
    setFlash(req, "ok", "Saved.");
    res.redirect(`/corporate/signups/${encodeURIComponent(L.co.code)}/${encodeURIComponent(L.ride.key)}`);
  }));
  // staff correct the rental list after the fact (she rode a rental bike but didn't tick it, or ticked it and brought her own), with Undo
  app.post("/corporate/signups/:code/:key/rent", S, wrap(async (req, res) => {
    const L = await loadRide(req); if (!L) return res.redirect("/corporate/signups");
    const id = +(req.body || {}).id || 0, on = (req.body || {}).on === "1", base = `/corporate/signups/${encodeURIComponent(L.co.code)}/${encodeURIComponent(L.ride.key)}`;
    const U = require("./undo");
    const out = await tx(async (c) => {
      const w = await U.watch(c, [["corp_signups", "id = $1 AND company = $2 AND ride_key = $3", [id, L.co.code, L.ride.key]]]);
      const r = (await c.query("UPDATE corp_signups SET rent = $4, updated_at = now() WHERE id = $1 AND company = $2 AND ride_key = $3 AND status = 'Coming' RETURNING *", [id, L.co.code, L.ride.key, on])).rows[0];
      if (!r) return null;
      const p = (await c.query("SELECT full_name FROM corp_participants WHERE id = $1", [r.participant_id])).rows[0] || {};
      return { name: p.full_name || "", uid: await U.save(c, actor(req), `${p.full_name || "Rider"}: ${on ? "rental bike" : "own bike"} (${L.co.name} ${L.ride.date})`, w) };
    });
    if (out) { await audit(pool, actor(req), "corp.signup.rent", "corp_signup", String(id), null, { ride: L.ride.key, rent: on }); setFlash(req, "ok", `${out.name}: ${on ? "rental bike added to the list and the Excel log." : "taken off the rental list."}`, out.uid); }
    res.redirect(base + "#who");
  }));
  app.post("/corporate/signups/:code/:key/remove", S, wrap(async (req, res) => {
    const L = await loadRide(req); if (!L) return res.redirect("/corporate/signups");
    const r = (await pool.query("UPDATE corp_signups SET status = 'Cancelled', rent = FALSE, updated_at = now() WHERE id = $1 AND company = $2 AND ride_key = $3 RETURNING *", [+(req.body || {}).id || 0, L.co.code, L.ride.key])).rows[0];
    if (r) await audit(pool, actor(req), "corp.signup.remove", "corp_signup", String(r.id), null, { ride: L.ride.key });
    setFlash(req, "ok", "Removed from this ride.");
    res.redirect(`/corporate/signups/${encodeURIComponent(L.co.code)}/${encodeURIComponent(L.ride.key)}`);
  }));
  const ARR_FILL = { Yes: "FFDCFCE7", No: "FFFEE2E2" };
  const tint = (row, col) => { const c = row.getCell(col), f = ARR_FILL[c.value]; if (f) { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: f } }; c.font = { bold: true, color: { argb: c.value === "Yes" ? "FF166534" : "FFB42318" } }; } };
  // rental bike log: every rental booking of a company (all rides, or a date range), with arrival, for cross-checking with the shop later
  // the month to export (?month=YYYY-MM), or from/to, or everything; one workbook, one "Rental bikes" sheet
  const logRange = (q) => { const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || ""), mo = /^\d{4}-\d{2}$/.test(q.month || "") ? q.month : null;
    return { mo, from: mo ? mo + "-01" : ok(q.from) ? q.from : "2000-01-01", to: mo ? addDays(addMonths(mo, 1) + "-01", -1) : ok(q.to) ? q.to : addDays(R.todayLocal(), AHEAD) }; };
  async function rentalLog(cos, from, to) {
    const rows = (await pool.query(`SELECT su.company, su.ride_key, su.ride_date::text AS d, su.slot, su.ref, su.created_at, p.pid, p.full_name, p.department, coalesce(p.height_cm, su.height_cm) AS height_cm, p.saddle_cm, p.bike_type, p.bike_size,
        CASE WHEN su.signed_at IS NOT NULL THEN 'Yes ' || to_char(su.signed_at AT TIME ZONE 'Asia/Dubai', 'HH24:MI') END AS signed, (SELECT to_char(min(a.at), 'HH24:MI') FROM corp_attendance a JOIN corp_sessions s ON s.id = a.session_id WHERE s.company = su.company AND s.session_date = su.ride_date AND a.participant_id = su.participant_id) AS arrived
      FROM corp_signups su JOIN corp_participants p ON p.id = su.participant_id
      WHERE su.company = ANY($1) AND su.rent AND su.status = 'Coming' AND su.ride_date BETWEEN $2 AND $3 ORDER BY su.ride_date DESC, su.company, su.slot NULLS LAST, p.full_name`, [cos.map((c) => c.code), from, to])).rows;
    const today = R.todayLocal(), ExcelJS = require("exceljs"), wb = new ExcelJS.Workbook(), many = cos.length > 1 && new Set(rows.map((x) => x.company)).size > 1;
    const name = (code) => (cos.find((c) => c.code === code) || {}).name || code;
    const s2 = wb.addWorksheet("Rental bikes");
    s2.addRow([...(many ? ["Company"] : []), "Ride date", "Timing", "Booking ref", "Name", "ID", "Department", "Height (cm)", "Saddle (cm)", "Bike type", "Bike size", "Arrived", "Arrival time", "Signed", "Booked on"]).font = { bold: true };
    for (const x of rows) s2.addRow([...(many ? [name(x.company)] : []), x.d, x.slot ? SL(x.slot) : "", x.ref || "", x.full_name, x.pid, x.department || "", x.height_cm || "", x.saddle_cm != null ? +x.saddle_cm : "", x.bike_type || "", x.bike_size || "",
      x.d > today ? "" : x.arrived ? "Yes" : "No", x.arrived || "", x.signed || "", x.created_at ? new Date(x.created_at).toISOString().slice(0, 10) : ""]);
    s2.eachRow((row, i) => { if (i > 1) tint(row, many ? 12 : 11); });
    s2.columns = [...(many ? [{ width: 12 }] : []), { width: 12 }, { width: 11 }, { width: 16 }, { width: 26 }, { width: 13 }, { width: 16 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 10 }, { width: 9 }, { width: 12 }, { width: 11 }, { width: 12 }];
    s2.views = [{ state: "frozen", ySplit: 1 }]; s2.autoFilter = { from: "A1", to: many ? "N1" : "M1" };
    return { rows: rows.length, buf: Buffer.from(await wb.xlsx.writeBuffer()) };
  }
  const xlsx = (res, file, buf) => res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${file}"`, "Cache-Control": "no-store" }).send(buf);
  const monthOpts = (today, sel) => { const o = []; for (let m = addMonths(today.slice(0, 7), 1); o.length < 13; m = addMonths(m, -1)) o.push(m); return o.map((m) => `<option value="${m}" ${m === sel ? "selected" : ""}>${h(monLabel(m, true))}</option>`).join("") + '<option value="">All months</option>'; };
  app.get("/corporate/signups/rentals-log.xlsx", S, wrap(async (req, res) => {
    const sc = await scope(req); if (!sc.co) return res.status(404).send("Not found");
    const { mo, from, to } = logRange(req.query), L = await rentalLog([sc.co], from, to);
    await audit(pool, actor(req), "corp.rental.log", "corp_company", sc.co.code, null, { from, to, rows: L.rows });
    xlsx(res, `${sc.co.code}-rental-bike-log-${mo || R.todayLocal()}.xlsx`, L.buf);
  }));
  // the shop's own copy (no sign-in, their link): every company's rental bikes for the month they pick
  app.get("/shop/:token/log.xlsx", rl, wrap(async (req, res) => {
    const sh = await shopByToken(req.params.token); if (!sh) return res.status(404).send("Not found");
    const { mo, from, to } = logRange(req.query), L = await rentalLog(await C.companies(pool), from, to);
    await audit(pool, "shop:" + (sh.name || "shop"), "corp.rental.log.shop", "shop", "", null, { from, to, rows: L.rows });
    xlsx(res, `${(sh.name || "shop").replace(/[^A-Za-z0-9]+/g, "-")}-rental-bikes-${mo || R.todayLocal()}.xlsx`, L.buf);
  }));
  app.get("/corporate/signups/:code/:key/rentals.xlsx", S, wrap(async (req, res) => {
    const L = await loadRide(req); if (!L) return res.status(404).send("Not found");
    const bikes = (await signups(L.co, L.ride.key)).filter((x) => x.rent), ExcelJS = require("exceljs"), wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("Rental bikes");
    ws.addRow([`${L.co.name} ride · ${dayLabel(L.ride.date)}${L.ride.time ? " · " + t12(L.ride.time) : ""}${L.ride.where ? " · " + L.ride.where : ""}`]).font = { bold: true, size: 13 };
    ws.addRow([`${bikes.length} rental bike${bikes.length === 1 ? "" : "s"}`]); ws.addRow([]);
    const arr = L.ride.date <= R.todayLocal() ? await require("./whoscoming").arrivals(L.co, L.ride) : {};
    const hr = ws.addRow(["#", "Booking ref", "Name", "ID", "Timing", "Height (cm)", "Saddle (cm)", "Bike type", "Bike size", "Arrived", "Arrival time"]); hr.font = { bold: true };
    bikes.forEach((x, i) => ws.addRow([i + 1, x.ref || "", x.full_name, x.pid, x.slot ? SL(x.slot) : "", x.height_cm || "", x.saddle_cm != null ? +x.saddle_cm : "", x.bike_type || "", x.bike_size || "",
      L.ride.date > R.todayLocal() ? "" : arr[x.participant_id] ? "Yes" : "No", arr[x.participant_id] || ""]));
    ws.eachRow((row, i) => { if (i > 4) tint(row, 10); });
    ws.columns = [{ width: 5 }, { width: 18 }, { width: 28 }, { width: 13 }, { width: 11 }, { width: 12 }, { width: 12 }, { width: 13 }, { width: 10 }, { width: 9 }, { width: 12 }];
    res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${L.co.code}-rental-bikes-${L.ride.date}.xlsx"` });
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }));
};
module.exports.ridesFor = ridesFor;
module.exports.signups = signups;
module.exports.counts = counts;
module.exports.rideByKey = rideByKey;
module.exports.saveSign = saveSign;
module.exports.signTextOf = async () => signText(await shopOf());
module.exports.SIGN_PNG = SIGN_PNG;
