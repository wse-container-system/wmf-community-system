"use strict";
/**
 * Cancelled rides. A WMF ride that didn't happen (weather, an event on the island, a holiday…) is marked cancelled with
 * its reason. It then isn't a ride held: it's left out of rides held, averages, trends and the reports, nobody is
 * counted as missing it, and any check-ins on it don't count until it's un-cancelled. It stays listed as
 * "Cancelled · reason" so the history is honest. Each change can be undone (src/undo.js).
 */
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const U = require("./undo");
const { h, fmtDate } = require("./views");

const REASONS = ["Weather", "Heat", "Event on the island", "Public holiday", "Ramadan / Eid", "Venue closed", "Not enough riders", "Other"];
const CITIES = ["Abu Dhabi", "Dubai"];
const AHEAD = 60; // a ride can be cancelled ahead of time, up to this many days
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const key = (d, city, series) => `${d}|${city}|${String(series).toLowerCase()}`;

/** Cancellations between two days, as a Map key(d, city, series) → row. */
async function loadMap(from, to) {
  const rows = (await pool.query("SELECT ride_date::text AS d, city, series, activity_id, reason, note, created_by FROM ride_cancellations WHERE ride_date BETWEEN $1 AND $2 ORDER BY ride_date", [from, to])).rows;
  return new Map(rows.map((r) => [key(r.d, r.city, r.series), r]));
}
/** "Weather · strong winds" */
const label = (c) => [c.reason, c.note].filter(Boolean).join(" · ");
/** The small grey chip shown wherever the ride is listed. */
const chip = (c) => `<span class="status-chip st-Cancelled">Cancelled</span> <span class="muted">${h(label(c))}</span>`;
/** "2 weather, 1 event on the island" */
function reasonSummary(list) {
  const n = new Map();
  for (const c of list) n.set(c.reason, (n.get(c.reason) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([r, k]) => `${k} ${r.toLowerCase()}`).join(", ");
}

function routes(app, { need, page, wrap, setFlash, actor }) {
  const STAFF = need("admin", "coordinator");
  const safeBack = (b) => (/^\/(wmf\/rides|rides)([/?]|$)/.test(String(b || "")) ? String(b) : "/wmf/rides");
  const rideList = async () => (await pool.query("SELECT activity_id, name, location FROM activities WHERE kind = 'ride' AND core AND status = 'Active' ORDER BY sort_order, name")).rows;

  app.get("/wmf/rides/cancel", STAFF, wrap(async (req, res) => {
    const q = req.query, back = safeBack(q.back), today = R.todayLocal();
    const d = DATE_RE.test(q.d || "") ? q.d : today;
    const city = CITIES.includes(q.city) ? q.city : q.city === "dxb" ? "Dubai" : "Abu Dhabi";
    const rides = await rideList();
    // a ride counted by headcount or from the old records has no scanner ride: keep its own name
    const series = R.clean(q.series).slice(0, 80);
    const fixed = series && !rides.some((a) => a.activity_id === q.activity) ? series : "";
    const pick = rides.find((a) => a.activity_id === q.activity) || null;
    const curSeries = fixed || (pick ? R.seriesFor(pick, d) : "");
    const cur = curSeries ? (await pool.query("SELECT * FROM ride_cancellations WHERE ride_date = $1 AND city = $2 AND series = $3", [d, city, curSeries])).rows[0] : null;
    // check-ins already on that ride (same day, same session, same city): they stop counting while it's cancelled
    const E = require("./engine");
    const dayRows = curSeries ? (await pool.query(`SELECT p.activity_id, p.activity_name, p.activity_type, p.record_type, a.location FROM participation p LEFT JOIN activities a ON a.activity_id = p.activity_id
      WHERE p.voided_at IS NULL AND p.record_type = 'Attendance' AND p.status = 'Attended' AND p.record_date >= $1::date AND p.record_date < ($1::date + 1)`, [d])).rows : [];
    const checked = dayRows.filter((r) => E.classify({ recordType: r.record_type, activityName: r.activity_name, activityId: r.activity_id, activityType: r.activity_type, date: d }).series.toLowerCase() === curSeries.toLowerCase()
      && E.locationOf({ activityName: r.activity_name, activityId: r.activity_id }, r.location ? { [r.activity_id]: r.location } : {}) === city).length;
    res.send(page(req, "Ride cancelled", `<section class="card narrow"><h2>Ride cancelled</h2>
      <p class="lead">The ride didn't happen. It won't count as a ride held, nobody is counted as missing it, and it stays in the list as “Cancelled” with the reason.</p>
      ${checked ? `<div class="alert warn" style="margin-bottom:12px"><span class="ic">!</span><span>${checked} rider${checked === 1 ? " is" : "s are"} checked in to this ride. While it's cancelled ${checked === 1 ? "that check-in doesn't" : "those check-ins don't"} count. Un-cancel it to count ${checked === 1 ? "it" : "them"} again.</span></div>` : ""}
      <form class="form" method="post" action="/wmf/rides/cancel"><input type="hidden" name="back" value="${h(back)}">
        <fieldset class="rate"><legend>City</legend><div class="rate-row">${CITIES.map((c) => `<label><input type="radio" name="city" value="${c}" ${c === city ? "checked" : ""}><span>${c}</span></label>`).join("")}</div></fieldset>
        <div class="row2"><label>Date<input type="date" name="d" value="${h(d)}" max="${h(addDays(today, AHEAD))}" required></label>
        ${fixed ? `<label>Ride<input value="${h(fixed)}" disabled><input type="hidden" name="series" value="${h(fixed)}"></label>`
          : `<label>Ride<select name="activity" required>${rides.map((a) => `<option value="${h(a.activity_id)}" ${pick && pick.activity_id === a.activity_id ? "selected" : ""}>${h(a.name)}</option>`).join("")}</select></label>`}</div>
        <fieldset class="rate"><legend>Reason</legend><div class="rate-row rc-reasons">${REASONS.map((r, i) => `<label><input type="radio" name="reason" value="${h(r)}" ${(cur ? cur.reason === r : i === 0) ? "checked" : ""} required><span>${h(r)}</span></label>`).join("")}</div></fieldset>
        <label>Details <span class="hint">(optional, e.g. “Tour of Abu Dhabi road closures”)</span><input name="note" maxlength="140" value="${h(cur ? cur.note || "" : "")}"></label>
        <div class="toolbar" style="margin:0"><button class="btn primary">Mark as cancelled</button><a class="btn ghost" href="${h(back)}">Back</a></div></form></section>`, { active: "/wmf/rides", wide: false }));
  }));

  app.post("/wmf/rides/cancel", STAFF, wrap(async (req, res) => {
    const b = req.body || {}, back = safeBack(b.back), by = actor(req), today = R.todayLocal();
    const city = CITIES.includes(b.city) ? b.city : "Abu Dhabi";
    const d = DATE_RE.test(b.d || "") && b.d <= addDays(today, AHEAD) ? b.d : null;
    const reason = REASONS.includes(b.reason) ? b.reason : null;
    const note = R.clean(b.note).slice(0, 140) || null;
    let series = R.clean(b.series).slice(0, 80), act = null;
    if (!series && b.activity) { act = (await pool.query("SELECT * FROM activities WHERE activity_id = $1 AND kind = 'ride'", [b.activity])).rows[0]; if (act && d) series = R.seriesFor(act, d); }
    if (!d || !series || !reason) {
      setFlash(req, "err", !d ? "Check the date." : !series ? "Choose the ride." : "Choose a reason.");
      return res.redirect("/wmf/rides/cancel?" + new URLSearchParams({ d: b.d || "", city, activity: b.activity || "", series: b.series || "", back }));
    }
    const undoId = await tx(async (c) => {
      const w = await U.watch(c, [["ride_cancellations", "ride_date = $1 AND city = $2 AND series = $3", [d, city, series]]]);
      await c.query(`INSERT INTO ride_cancellations (ride_date, city, series, activity_id, reason, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (ride_date, city, series) DO UPDATE SET reason = EXCLUDED.reason, note = EXCLUDED.note, activity_id = coalesce(EXCLUDED.activity_id, ride_cancellations.activity_id), created_by = EXCLUDED.created_by, created_at = now()`,
      [d, city, series, act ? act.activity_id : null, reason, note, by]);
      await audit(c, by, "ride.cancel", "ride", `${d} ${city} ${series}`, null, { reason, note });
      return U.save(c, by, `${series} on ${fmtDate(d)} marked cancelled`, w);
    });
    setFlash(req, "ok", `${series}, ${fmtDate(d)}: cancelled (${reason.toLowerCase()}). It no longer counts as a ride held.`, undoId);
    res.redirect(back);
  }));

  app.post("/wmf/rides/uncancel", STAFF, wrap(async (req, res) => {
    const b = req.body || {}, back = safeBack(b.back), by = actor(req);
    const d = DATE_RE.test(b.d || "") ? b.d : null, city = CITIES.includes(b.city) ? b.city : "Abu Dhabi", series = R.clean(b.series).slice(0, 80);
    const undoId = d && series ? await tx(async (c) => {
      const w = await U.watch(c, [["ride_cancellations", "ride_date = $1 AND city = $2 AND series = $3", [d, city, series]]]);
      if (!w[0].rows.length) return null;
      await c.query("DELETE FROM ride_cancellations WHERE ride_date = $1 AND city = $2 AND series = $3", [d, city, series]);
      await audit(c, by, "ride.uncancel", "ride", `${d} ${city} ${series}`, w[0].rows[0], null);
      return U.save(c, by, `${series} on ${fmtDate(d)} back on (no longer cancelled)`, w);
    }) : null;
    if (undoId) setFlash(req, "ok", `${series}, ${fmtDate(d)} is no longer cancelled.`, undoId);
    else setFlash(req, "err", "That ride wasn't marked cancelled.");
    res.redirect(back);
  }));
}
const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
/** Small form button that takes the cancellation off. */
const uncancelBtn = (c, back, text = "Un-cancel") => `<form method="post" action="/wmf/rides/uncancel" style="margin:0;display:inline"><input type="hidden" name="d" value="${h(c.d)}"><input type="hidden" name="city" value="${h(c.city || c.location)}"><input type="hidden" name="series" value="${h(c.series)}"><input type="hidden" name="back" value="${h(back)}"><button class="btn tblbtn">${h(text)}</button></form>`;
const cancelHref = (o) => "/wmf/rides/cancel?" + h(new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""))).toString());

module.exports = { REASONS, routes, loadMap, key, label, chip, reasonSummary, uncancelBtn, cancelHref };
