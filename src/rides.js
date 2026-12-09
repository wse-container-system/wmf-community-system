"use strict";
/**
 * Attendance per ride: who was checked in at each ride, and who usually comes but has no check-in,
 * so a ride lead can spot people they forgot to scan and add them afterwards.
 */
const { pool, tx } = require("./db");
const R = require("./rules");
const E = require("./engine");
const { h, fmtDate } = require("./views");
const RC = require("./ridecancel");

const H = E.helpers;
const REGULAR_WEEKS = 8;     // "regular" = 2+ check-ins at the same ride in the 8 weeks before
const CORRECT_DAYS = 3650;   // staff can correct any past ride from this page (adding missed riders to older rides too)

/** The ride a row belongs to: one of the six scanner rides when it is one, otherwise the weekday series used in reporting. */
function sessionRide(r, coreById) {
  if (coreById.has(r.activity_id)) return { key: r.activity_id, name: coreById.get(r.activity_id).name };
  const c = E.classify({ recordType: r.record_type, activityName: r.activity_name, activityId: r.activity_id, activityType: r.activity_type, date: r.record_date });
  return { key: "S:" + c.series, name: c.series };
}
async function loadRides(from, to) {
  const core = (await pool.query("SELECT activity_id, name FROM activities WHERE core ORDER BY sort_order")).rows;
  const coreById = new Map(core.map((a) => [a.activity_id, a]));
  const rows = (await pool.query(`SELECT p.id, p.record_id, p.record_date, p.record_type, p.activity_id, p.activity_name, p.activity_type, p.source, p.member_id, p.member_name, p.member_email,
        m.full_name, m.merged_into FROM participation p LEFT JOIN members m ON m.member_id = p.member_id
      WHERE p.voided_at IS NULL AND p.record_type = 'Attendance' AND p.status = 'Attended' AND p.record_date >= $1::date AND p.record_date < ($2::date + 1)
      ORDER BY p.record_date`, [from, to])).rows;
  const out = [];
  for (const r of rows) {
    const c = E.classify({ recordType: r.record_type, activityName: r.activity_name, activityId: r.activity_id, activityType: r.activity_type, date: r.record_date });
    if (c.kind !== "ride") continue;
    const s = sessionRide(r, coreById);
    // attendance forms were often sent a day or two after the ride: put "Monday Ride" sent on a Wednesday back on that Monday
    let date = String(r.record_date).slice(0, 10), late = false;
    const named = /^(\w+day) Ride$/.exec(c.series || "");
    if (named && R.weekdayOf(date) !== named[1]) {
      for (let i = 1; i <= 6; i++) { const d = H.addDays(date, -i); if (R.weekdayOf(d) === named[1]) { date = d; late = true; break; } }
    }
    // an imported "Wednesday Ride" and the app's "Wednesday Social" on the same day are the same ride: one list, one count
    if (s.key.startsWith("S:") && named) { const k = activityForKey(s.key, date, core); if (coreById.has(k)) { s.key = k; s.name = coreById.get(k).name; } }
    out.push({ ...r, date, late, key: s.key, ride: s.name, person: r.merged_into || r.member_id || "e:" + R.normEmail(r.member_email) });
  }
  return { rows: out, core, coreById };
}
/** Which of the six scanner rides a missed check-in should be recorded against. */
function activityForKey(key, date, core) {
  if (core.some((a) => a.activity_id === key)) return key;
  const wd = R.weekdayOf(date);
  return { Monday: "RIDE-MONDAY-MADNESS", Wednesday: "RIDE-WEDNESDAY-SOCIAL", Saturday: "RIDE-WEEKEND-LONG", Sunday: "RIDE-WEEKEND-LONG" }[wd] || "RIDE-MORNING";
}

/** Members matching a name, email, phone or ID (contact details shortened). */
async function findPeople(q) {
  q = R.clean(q).slice(0, 60);
  if (q.length < 2) return [];
  const like = "%" + q.replace(/[%_]/g, "") + "%", digits = q.replace(/\D/g, "");
  const r = await pool.query(`SELECT member_id, full_name, primary_email, mobile FROM members WHERE merged_into IS NULL
    AND (full_name ILIKE $1 OR primary_email ILIKE $1 OR alt_emails ILIKE $1 OR member_id ILIKE $1 ${digits.length >= 4 ? "OR regexp_replace(coalesce(mobile, ''), '\\D', '', 'g') LIKE $2" : ""})
    ORDER BY full_name LIMIT 8`, digits.length >= 4 ? [like, "%" + digits + "%"] : [like]);
  return r.rows.map((m) => ({ ...m, hint: [m.primary_email ? R.maskEmail(m.primary_email) : "", m.mobile ? R.maskPhone(m.mobile) : ""].filter(Boolean).join(" · ") }));
}

module.exports = function rides(app, { need, page, setFlash, actor, wrap, checkIn, qrSend, qrDataUrl }) {
  const STAFF = need("admin", "coordinator");

  app.get("/rides", STAFF, wrap(async (req, res) => {
    const days = [30, 60, 90, 180].includes(+req.query.days) ? +req.query.days : 60;
    const today = R.todayLocal(), from = H.addDays(today, -days);
    const { rows } = await loadRides(H.addDays(from, -REGULAR_WEEKS * 7), today);
    // sessions in the window
    const sessions = new Map();
    for (const r of rows) {
      if (r.date < from) continue;
      const k = r.date + "|" + r.key;
      if (!sessions.has(k)) sessions.set(k, { date: r.date, key: r.key, ride: r.ride, people: new Set(), recs: [] });
      sessions.get(k).people.add(r.person); sessions.get(k).recs.push(r.record_id);
    }
    // regulars missing from each session
    const byKey = new Map();
    for (const r of rows) { if (!byKey.has(r.key)) byKey.set(r.key, []); byKey.get(r.key).push(r); }
    // rides marked cancelled: shown as cancelled, nobody counted as missing them
    const coreAll = (await pool.query("SELECT * FROM activities WHERE core")).rows;
    const seriesOf = (x) => { const a = coreAll.find((c) => c.activity_id === x.key); return a ? R.seriesFor(a, x.date) : x.ride; };
    const cityOf = (k) => { const a = coreAll.find((c) => c.activity_id === k); return a && a.location === "Dubai" ? "Dubai" : "Abu Dhabi"; };
    const canc = await RC.loadMap(from, H.addDays(today, 60));
    const cancelOf = (d, k, series) => canc.get(RC.key(d, cityOf(k), series));
    for (const s of sessions.values()) { s.cancel = cancelOf(s.date, s.key, seriesOf(s)); if (s.cancel) s.cancel.used = true; }
    for (const s of sessions.values()) s.missing = s.cancel ? 0 : regularsMissing(byKey.get(s.key) || [], s.date, s.people).length;
    // calendar rides that have no check-ins at all
    const cal = require("./calendar");
    const C = require("../public/calendar-core");
    const items = (await cal.loadItems()).filter((a) => a.slot);
    const map = C.build(items, from, today);
    const empty = [];
    for (const [d, list] of Object.entries(map)) for (const o of list) {
      if (o.cancel || d >= today) continue;
      const core = coreAll.find((c) => c.activity_id === o.a.slot);
      if (core && cancelOf(d, o.a.slot, R.seriesFor(core, d))) continue; // already marked cancelled
      if (![...sessions.values()].some((s) => s.date === d && (s.key === o.a.slot || s.ride === R.weekdayOf(d) + " Ride"))) empty.push({ date: d, title: o.a.t, slot: o.a.slot });
    }
    // cancelled rides with nobody checked in get a line of their own
    for (const c of canc.values()) if (!c.used && c.d >= from && c.d <= today && c.city === "Abu Dhabi") sessions.set("c|" + c.d + c.series, { date: c.d, key: c.activity_id || "S:" + c.series, ride: c.series, people: new Set(), recs: [], cancel: c, missing: 0 });
    // rides added with the number of riders only (by the team, or sent by a ride lead): no names, just the count
    const counted = (await pool.query(`SELECT id, ride_date::text AS d, ride_type, title, city, participants FROM lead_rides WHERE ride_date BETWEEN $1 AND $2`, [from, today])).rows
      .map((l) => ({ date: l.d, ride: l.title || l.ride_type + (l.ride_type === "Special ride" ? "" : " Ride"), city: l.city, n: l.participants, lid: l.id, manual: l.ride_type === "Manual" }));
    const slotName = (slot) => (coreAll.find((x) => x.activity_id === slot) || {}).name;
    for (let i = empty.length - 1; i >= 0; i--) {
      const e = empty[i], names = [e.title, slotName(e.slot), R.weekdayOf(e.date) + " Ride"].filter(Boolean).map((x) => x.toLowerCase());
      if (counted.some((c) => c.date === e.date && names.includes(c.ride.toLowerCase()))) empty.splice(i, 1);
    }
    const list = [...sessions.values(), ...counted].sort((a, b) => b.date.localeCompare(a.date) || a.ride.localeCompare(b.ride));
    res.send(page(req, "Attendance per ride", `
      <section class="card"><div class="card-head"><div><h2>Attendance per ride</h2>
        <p class="lead">Every ride with the people checked in, and rides added with the number of riders only. “Usual riders not checked in” counts people who came to the same ride at least twice in the ${REGULAR_WEEKS} weeks before but have no check-in that day. Open the ride to check whether you missed scanning them.</p></div>
        <form method="get" class="toolbar"><a class="btn primary" href="/wmf/rides/new?back=${encodeURIComponent("/rides?days=" + days)}">+ Add a ride</a><a class="btn" href="${RC.cancelHref({ back: "/rides?days=" + days })}">Ride cancelled</a><select class="inp" name="days" style="width:auto">${[30, 60, 90, 180].map((d) => `<option value="${d}" ${d === days ? "selected" : ""}>Last ${d} days</option>`).join("")}</select><button class="btn">Show</button></form></div>
      ${empty.length ? `<div class="alert warn" style="margin-bottom:12px"><span class="ic">!</span><span><b>${empty.length} ride${empty.length > 1 ? "s" : ""} on the calendar with no check-ins.</b> Was the ride cancelled, or were people not scanned?</span></div>
        <ul class="log rc-empty">${empty.slice(0, 8).map((e) => `<li><span><b>${fmtDate(e.date)}</b> ${h(e.title)}</span><span class="toolbar" style="margin:0"><a class="btn tblbtn" href="/rides/${e.date}/${encodeURIComponent(e.slot)}">Check people in</a><a class="btn tblbtn" href="${RC.cancelHref({ d: e.date, activity: e.slot, back: "/rides?days=" + days })}">It was cancelled</a></span></li>`).join("")}</ul>` : ""}
      <div class="tw"><table><thead><tr><th>Date</th><th>Ride</th><th class="n">Riders</th><th class="n">Usual riders not checked in</th><th></th></tr></thead><tbody>
      ${list.map((s) => s.lid ? `<tr><td>${fmtDate(s.date)} <span class="muted">${R.weekdayOf(s.date).slice(0, 3)}</span></td><td>${h(s.ride)}${s.city === "Dubai" ? ' <span class="muted">· Dubai</span>' : ""} <span class="badge" title="Added with the number of riders only, so there are no names to check">${s.manual ? "Number of riders" : "Sent by the ride lead"}</span></td>
        <td class="n"><b>${s.n}</b></td><td class="n"><span class="muted">—</span></td><td style="white-space:nowrap"><a class="btn tblbtn" href="/wmf/rides/ride?${h(new URLSearchParams({ src: "l", id: s.lid, series: s.ride, city: s.city, back: `/rides?days=${days}` }).toString())}">Edit / delete</a></td></tr>`
        : s.cancel && !s.people.size ? `<tr class="rc-row"><td>${fmtDate(s.date)} <span class="muted">${R.weekdayOf(s.date).slice(0, 3)}</span></td><td>${h(s.ride)}</td><td colspan="2">${RC.chip(s.cancel)}</td>
        <td style="white-space:nowrap">${RC.uncancelBtn(s.cancel, "/rides?days=" + days)}</td></tr>` : `<tr${s.cancel ? ' class="rc-row"' : ""}><td>${fmtDate(s.date)} <span class="muted">${R.weekdayOf(s.date).slice(0, 3)}</span></td><td>${h(s.ride)}${s.cancel ? ` ${RC.chip(s.cancel)}` : ""}</td><td class="n"><b>${s.people.size}</b>${s.cancel ? ' <span class="muted">not counted</span>' : ""}</td>
        <td class="n">${s.cancel ? '<span class="muted">—</span>' : s.missing ? `<span class="badge warn">${s.missing}</span>` : `<span class="muted">0</span>`}</td><td style="white-space:nowrap"><a class="btn tblbtn" href="/rides/${s.date}/${encodeURIComponent(s.key)}">Open</a>
          <a class="btn tblbtn" href="/wmf/rides/ride?${h(new URLSearchParams({ src: "q", d: s.date, recs: s.recs.join(","), series: seriesOf(s), city: "Abu Dhabi", back: `/rides?days=${days}` }).toString())}">Edit / delete</a></td></tr>`).join("") || `<tr><td colspan="5" class="muted">No rides in this period.</td></tr>`}
      </tbody></table></div></section>`, { active: "/wmf/rides" }));
  }));

  function regularsMissing(rows, date, present) {
    const since = H.addDays(date, -REGULAR_WEEKS * 7);
    const counts = new Map();
    for (const r of rows) {
      if (r.date >= date || r.date < since || present.has(r.person)) continue;
      const k = r.person;
      if (!counts.has(k)) counts.set(k, { person: k, memberId: r.merged_into || r.member_id, name: r.full_name || r.member_name, n: 0, last: r.date });
      const c = counts.get(k); c.n++; if (r.date > c.last) c.last = r.date;
    }
    return [...counts.values()].filter((c) => c.n >= 2).sort((a, b) => b.n - a.n || String(a.name).localeCompare(String(b.name)));
  }

  app.get("/rides/:date/:key", STAFF, wrap(async (req, res) => {
    const date = req.params.date, key = req.params.key;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.redirect("/rides");
    const { rows, core } = await loadRides(H.addDays(date, -REGULAR_WEEKS * 7), date);
    const coreRide = core.find((a) => a.activity_id === key);
    const same = rows.filter((r) => r.key === key);
    const here = same.filter((r) => r.date === date);
    const present = new Set(here.map((r) => r.person));
    const rideName = coreRide ? coreRide.name : key.replace(/^S:/, "");
    const series = coreRide ? R.seriesFor(coreRide, date) : rideName, rideCity = coreRide && coreRide.location === "Dubai" ? "Dubai" : "Abu Dhabi";
    const cancel = (await RC.loadMap(date, date)).get(RC.key(date, rideCity, series));
    const missing = cancel ? [] : regularsMissing(same, date, present);
    const canAdd = date >= H.addDays(R.todayLocal(), -CORRECT_DAYS);
    const actId = activityForKey(key, date, core);
    const back = `/rides/${date}/${encodeURIComponent(key)}`;
    const checkBtn = (id) => `<form method="post" action="/rides/checkin" style="margin:0"><input type="hidden" name="memberId" value="${h(id)}"><input type="hidden" name="date" value="${h(date)}"><input type="hidden" name="activityId" value="${h(actId)}"><input type="hidden" name="back" value="${h(back)}"><button class="btn tblbtn primary">Check in</button></form>`;
    const found = canAdd && R.clean(req.query.find).length >= 2 ? await findPeople(req.query.find) : [];
    // a member just added from this page: their personal QR code, ready to send
    let fresh = "";
    if (/^WMF-\d{6}$/.test(req.query.new || "") && qrDataUrl) {
      const m = (await pool.query("SELECT member_id, full_name, mobile, primary_email, qr_value FROM members WHERE member_id = $1", [req.query.new])).rows[0];
      if (m) {
        const img = await qrDataUrl(m.qr_value || m.member_id), x = qrSend(req, m);
        const msg = `Hi ${x.first}, welcome to WMN Moving FWD! Here is your personal QR code for our rides: ${x.qrUrl}\nPlease save it and show it to the ride leader at every ride.`;
        fresh = `<section class="card rd-fresh"><div class="qrbox"><img src="${img}" alt="QR code for ${h(m.member_id)}"><span class="id">${h(m.member_id)}</span></div>
          <div><h2>${h(m.full_name)} is now a member</h2><p class="lead">Checked in to this ride. This is their personal QR code: send it to them so they can show it at the next ride.</p>
          <div class="toolbar" style="margin:0">${x.phone ? `<a class="btn primary" href="https://wa.me/${encodeURIComponent(x.phone)}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Send on WhatsApp</a>` : `<a class="btn primary" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Send on WhatsApp</a>`}
            ${x.email ? `<a class="btn" href="mailto:${encodeURIComponent(x.email)}?subject=${encodeURIComponent("Your WMF QR code")}&body=${encodeURIComponent(msg)}">Send by email</a>` : ""}
            <button class="btn" type="button" data-copy="${h(x.qrUrl)}">Copy QR link</button><a class="btn" href="${img}" download="${h(m.member_id)}-WMF-QR.png">Download QR</a>
            <a class="btn ghost" href="/members/${encodeURIComponent(m.member_id)}">Member page</a></div></div></section>`;
      }
    }
    res.send(page(req, `${rideName} ${date}`, `${fresh}
      <section class="card"><div class="card-head"><div><h2>${h(rideName)} · ${fmtDate(date)}</h2><p class="lead">${R.weekdayOf(date)} · ${here.length} checked in</p></div>
        <div class="toolbar" style="margin:0">${cancel ? "" : `<a class="btn" href="${RC.cancelHref({ d: date, city: rideCity, activity: coreRide ? key : "", series: coreRide ? "" : series, back: `/rides/${date}/${encodeURIComponent(key)}` })}">Ride cancelled?</a>`}${here.length ? `<a class="btn" href="/wmf/rides/ride?${h(new URLSearchParams({ src: "q", d: date, recs: here.map((r) => r.record_id).join(","), series: R.seriesFor(coreRide || { name: rideName, activity_id: actId }, date), city: "Abu Dhabi", back }).toString())}">Edit / delete this ride</a>` : ""}<a class="btn" href="/rides">All rides</a></div></div>
        ${cancel ? `<div class="alert rc-banner"><span class="ic">✕</span><span><b>Cancelled · ${h(RC.label(cancel))}</b><br>Not counted as a ride held, and nobody is counted as missing it${here.length ? `. The ${here.length} check-in${here.length === 1 ? "" : "s"} below ${here.length === 1 ? "doesn't" : "don't"} count while it's cancelled` : ""}.</span>${RC.uncancelBtn(cancel, `/rides/${date}/${encodeURIComponent(key)}`, "Un-cancel: the ride happened")}</div>` : ""}
        <div class="tw"><table><thead><tr><th>#</th><th>Member</th><th>Time</th><th>How</th><th></th></tr></thead><tbody>
        ${here.map((r, i) => `<tr><td>${i + 1}</td><td>${r.member_id ? `<a href="/members/${encodeURIComponent(r.merged_into || r.member_id)}">${h(r.full_name || r.member_name || r.member_id)}</a> <span class="muted">${h(r.merged_into || r.member_id)}</span>` : h(r.member_name || "—")}</td>
          <td>${r.late ? `<span class="muted">sent ${fmtDate(String(r.record_date).slice(0, 10))}</span>` : String(r.record_date).slice(11, 16) === "00:00" ? "—" : String(r.record_date).slice(11, 16)}</td><td>${h(r.source)}</td>
          <td><form method="post" action="/wmf/rides/ride" style="margin:0"><input type="hidden" name="src" value="q"><input type="hidden" name="recs" value="${h(r.record_id)}"><input type="hidden" name="back" value="${h(back)}"><button class="btn tblbtn" name="action" value="delete" data-confirm="Remove ${h(r.full_name || r.member_name || "this check-in")} from this ride?">Remove</button></form></td></tr>`).join("") || `<tr><td colspan="5" class="muted">Nobody was checked in.</td></tr>`}
        </tbody></table></div>
        ${canAdd ? `<h3 style="margin:16px 0 6px" id="add">Check in someone else</h3>
        <form method="post" action="/rides/checkin" class="toolbar rd-find" style="margin:0;align-items:center"><input class="inp" name="memberId" id="rdFind" placeholder="Name, email, phone or Member ID" required autocomplete="off" value="${h(req.query.find || "")}" style="max-width:320px" aria-label="Name, email, phone or Member ID">
          <input type="hidden" name="date" value="${h(date)}"><input type="hidden" name="activityId" value="${h(actId)}"><input type="hidden" name="back" value="/rides/${h(date)}/${h(encodeURIComponent(key))}"><button class="btn">Find</button></form>
        <ul class="log sc-hits" id="rdHits">${found.map((m) => `<li><span><b>${h(m.full_name)}</b> <span class="muted">${h(m.member_id)}${m.hint ? " · " + h(m.hint) : ""}</span></span>${checkBtn(m.member_id)}</li>`).join("") || (req.query.find ? '<li class="muted">Nobody found. Try part of the name, the email or the phone number.</li>' : "")}</ul>
        <template id="rdBtn">${checkBtn("__ID__")}</template><script src="/ridefind.js" defer></script>
        <details class="rd-new" ${(req.query.find && !found.length) || req.query.add === "new" ? "open" : ""}><summary class="btn primary">+ New member (not in the records yet)</summary>
          <p class="hint" style="margin:8px 0 0">Only the name is needed. You can add the email or phone later on their member page.</p>
          <form class="form" method="post" action="/rides/newmember">
            <input type="hidden" name="date" value="${h(date)}"><input type="hidden" name="activityId" value="${h(actId)}"><input type="hidden" name="back" value="${h(back)}">
            <div class="row2"><label>Full name<input name="full_name" required minlength="3" maxlength="120" value="${h(req.query.find && !found.length && !/[@\d]/.test(req.query.find) ? req.query.find : "")}"></label>
              <label>Mobile <span class="hint">(optional, to send the QR on WhatsApp)</span><input name="mobile" inputmode="tel" maxlength="30" placeholder="05x xxx xxxx"></label></div>
            <div class="row2"><label>Email <span class="hint">(optional)</span><input type="email" name="email" maxlength="120"></label>
              <label>City<select name="city"><option>Abu Dhabi</option><option ${/dubai|dxb/i.test(rideName) ? "selected" : ""}>Dubai</option></select></label></div>
            <label class="check"><input type="checkbox" name="waiver_consent" value="1"> They signed the ride waiver</label>
            ${req.query.same ? `<label class="check"><input type="checkbox" name="force" value="1"> It's a different person with the same name: add anyway</label>` : ""}
            <div class="toolbar" style="margin:0"><button class="btn primary">Add, check in and make their QR code</button></div></form></details>` : ""}</section>
      ${cancel ? "" : `<section class="card"><h2>Usual riders not checked in <span class="badge ${missing.length ? "warn" : "good"}">${missing.length}</span></h2>
        <p class="lead">They came to this ride at least twice in the ${REGULAR_WEEKS} weeks before. If they were there, check them in now${canAdd ? "" : ` (only possible up to ${CORRECT_DAYS} days after the ride)`}.</p>
        <div class="tw"><table><thead><tr><th>Member</th><th class="n">Rides in the ${REGULAR_WEEKS} weeks before</th><th>Last ride</th><th></th></tr></thead><tbody>
        ${missing.map((m) => `<tr><td>${m.memberId ? `<a href="/members/${encodeURIComponent(m.memberId)}">${h(m.name || m.memberId)}</a> <span class="muted">${h(m.memberId)}</span>` : h(m.name || "—")}</td><td class="n">${m.n}</td><td>${fmtDate(m.last)}</td>
          <td>${canAdd && m.memberId ? `<form method="post" action="/rides/checkin"><input type="hidden" name="memberId" value="${h(m.memberId)}"><input type="hidden" name="date" value="${h(date)}"><input type="hidden" name="activityId" value="${h(actId)}"><input type="hidden" name="back" value="/rides/${h(date)}/${h(encodeURIComponent(key))}"><button class="btn tblbtn">They were there: check in</button></form>` : ""}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">Everyone who usually comes was checked in.</td></tr>`}
        </tbody></table></div>

      </section>`}`, { active: "/wmf/rides" }));
  }));

  // ----- someone who isn't in the records yet: add them, check them in, then show their personal QR code
  app.post("/rides/newmember", STAFF, wrap(async (req, res) => {
    const b = req.body || {};
    const back = String(b.back || "/rides").startsWith("/rides/") ? String(b.back) : "/rides";
    const name = R.clean(b.full_name);
    if (name.length < 3) { setFlash(req, "err", "Enter their full name."); return res.redirect(back); }
    if (b.email && !R.EMAIL_RE.test(R.normEmail(b.email))) { setFlash(req, "err", "That email doesn't look right."); return res.redirect(back); }
    const out = await tx(async (c) => {
      let member = b.email || b.mobile ? await R.findMember(c, { email: b.email, phone: b.mobile }) : null, created = false;
      if (!member && !b.force) {
        const same = (await c.query("SELECT member_id FROM members WHERE merged_into IS NULL AND lower(full_name) = lower($1) LIMIT 1", [name])).rows[0];
        if (same) return { status: "same" };
      }
      if (!member) {
        // added to a past ride: they became a member on that ride's date, so the reports count them in the right month
        const rideDay = /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") && b.date < R.todayLocal() ? b.date + " 08:00:00" : null;
        member = await R.createMember(c, { full_name: name, email: b.email, mobile: b.mobile, community: b.city === "Dubai" ? "Dubai" : "", waiver_consent: !!b.waiver_consent, first_seen: rideDay }, actor(req), "Added at a ride");
        created = true;
      }
      const r = await checkIn(c, { member, activityId: b.activityId, date: b.date, source: "Manual Attendance Correction", by: actor(req), maxDays: CORRECT_DAYS });
      return { status: r.status === "error" ? "error" : "ok", message: r.message, member, created };
    });
    const sep = back.includes("?") ? "&" : "?";
    if (out.status === "same") { setFlash(req, "err", `${name} is already in the records. Check them in from the list below, or tick “different person” to add a new member.`); return res.redirect(`${back}${sep}find=${encodeURIComponent(name)}&same=1`); }
    if (out.status === "error") { setFlash(req, "err", out.message || "Couldn't check them in."); return res.redirect(back); }
    setFlash(req, "ok", out.created ? `${out.member.full_name} added as a new member and checked in.` : `${out.member.full_name} was already a member (same phone or email) and is now checked in.`);
    res.redirect(`${back}${sep}new=${encodeURIComponent(out.member.member_id)}`);
  }));

  app.post("/rides/checkin", STAFF, wrap(async (req, res) => {
    const b = req.body;
    const back = String(b.back || "/rides").startsWith("/rides") ? String(b.back) : "/rides";
    const out = await tx(async (c) => {
      let member = R.memberIdFromScan(b.memberId) ? await R.findMember(c, { memberId: R.memberIdFromScan(b.memberId) }) : null;
      if (!member) { // a name, email or phone: check in straight away when it's one person, otherwise show who matches
        const hits = await findPeople(b.memberId);
        if (hits.length !== 1) return { status: "find", q: R.clean(b.memberId) };
        member = await R.findMember(c, { memberId: hits[0].member_id });
      }
      if (!member) return { status: "error", message: "Member not found." };
      return checkIn(c, { member, activityId: b.activityId, date: b.date, source: "Manual Attendance Correction", by: actor(req), maxDays: CORRECT_DAYS });
    });
    if (out.status === "find") return res.redirect(`${back}${back.includes("?") ? "&" : "?"}find=${encodeURIComponent(out.q)}`);
    setFlash(req, out.status === "error" ? "err" : "ok", out.status === "ok" ? `${out.member.full_name} checked in.` : out.status === "duplicate" ? `${out.member.full_name} was already checked in.` : out.message);
    res.redirect(back);
  }));
};
