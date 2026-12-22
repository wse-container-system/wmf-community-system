"use strict";
/**
 * Didn't attend (staff only): riders who signed up for a corporate ride but weren't checked in, or cancelled at the last
 * minute, each with a reason staff choose. The reports show the reasons as numbers; names and notes stay with staff.
 */
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const C = require("./corpdata");
const { h, fmtDate, nf, table } = require("./views");
const { hbars } = require("./charts");
const { addDays } = require("./engine").helpers;

const COMPANIES = ["NMDC"]; // partners that record reasons; add a code here to switch it on for another one
const REASONS = ["Unwell", "Work commitment", "Family commitment", "Travelling", "Transport or traffic", "Weather", "Bike not available", "Forgot", "No reply", "Other"];
const NONE = "No reason recorded";
const BACK = 56;
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dow = (d) => DOW[new Date(d + "T12:00:00Z").getUTCDay()];
const on = (code) => COMPANIES.includes(code);

/**
 * Rides between two dates (never after today) that had sign-ups: { key, date, title, signed, came, missed: [rows], counted }.
 * missed: signed up and not checked in (late = cancelled at the last minute). A ride counts in the reports once it is over
 * and names were checked in, so a ride nobody scanned doesn't turn everyone into a no-show; a recorded reason always counts.
 */
async function rides(co, from, to) {
  const today = R.todayLocal(), end = to < today ? to : today;
  const su = (await pool.query(`SELECT su.id, su.ride_key, su.ride_date::text AS d, su.slot, su.status, su.noshow_reason AS reason, su.noshow_note AS note, p.id AS participant_id, p.pid, p.full_name, p.name_key
    FROM corp_signups su JOIN corp_participants p ON p.id = su.participant_id
    WHERE su.company = $1 AND su.ride_date BETWEEN $2 AND $3 AND (su.status = 'Coming' OR (su.status = 'Cancelled' AND su.cancel_kind = 'late')) ORDER BY su.ride_date, su.slot NULLS LAST, p.full_name`, [co.code, from, end])).rows;
  if (!su.length) return [];
  const known = new Map((await require("./corpsignup").ridesFor(co, su[0].d, su[su.length - 1].d)).map((x) => [x.key, x]));
  const att = (await pool.query(`SELECT s.session_date::text AS d, s.kind, p.id, p.name_key FROM corp_attendance a JOIN corp_sessions s ON s.id = a.session_id JOIN corp_participants p ON p.id = a.participant_id
    WHERE s.company = $1 AND s.session_date BETWEEN $2 AND $3`, [co.code, su[0].d, end])).rows;
  const by = new Map();
  for (const x of su) (by.get(x.ride_key) || by.set(x.ride_key, []).get(x.ride_key)).push(x);
  const out = [];
  for (const [key, list] of by) {
    const ride = known.get(key) || { key, date: list[0].d, title: "Ride", kind: null, slots: [] };
    if (ride.cancelled) continue;
    const here = att.filter((a) => a.d === ride.date && (!ride.kind || a.kind === ride.kind));
    // same rule as Who's coming: a check-in under another record with the same full name counts as hers
    const ids = new Set(here.map((a) => a.id)), names = new Set(here.map((a) => a.name_key).filter((n) => / /.test(n || "")));
    const missed = list.filter((x) => !ids.has(x.participant_id) && !names.has(x.name_key)).map((x) => ({ ...x, late: x.status === "Cancelled" }));
    const over = ride.date < today && here.length > 0;
    out.push({ key, date: ride.date, title: ride.title, signed: list.length, came: list.length - missed.length, checkedIn: here.length, missed, over, counted: over ? missed : missed.filter((x) => x.reason) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

/** Figures for the reports, one entry per partner that has any: numbers by reason and by ride. rows (with names) are for staff only. */
async function summary(companies, start, end) {
  const out = [];
  for (const co of companies.filter((c) => on(c.code))) {
    const list = (await rides(co, start, end)).filter((x) => x.over || x.counted.length);
    const rows = list.flatMap((x) => x.counted.map((m) => ({ ...m, title: x.title })));
    if (!rows.length) continue;
    const tally = (l) => [...REASONS, NONE].map((name) => ({ name, value: l.filter((m) => (m.reason || NONE) === name).length })).filter((x) => x.value).sort((a, b) => (a.name === NONE) - (b.name === NONE) || b.value - a.value);
    out.push({ code: co.code, name: co.name, color: co.color, signed: list.reduce((t, x) => t + x.signed, 0), missed: rows.length, late: rows.filter((m) => m.late).length,
      reasons: tally(rows), rides: list.map((x) => ({ date: x.date, title: x.title, signed: x.signed, missed: x.counted.length, reasons: tally(x.counted) })), rows });
  }
  return out;
}
const line = (s) => `${nf(s.missed)} of ${nf(s.signed)} sign-ups didn't attend (${Math.round((100 * s.missed) / s.signed)}%)${s.late ? `, including ${nf(s.late)} who cancelled late` : ""}.`;
const reasonsTxt = (l) => l.map((r) => `${r.name} (${nf(r.value)})`).join(", ");
const bars = (s) => hbars(s.reasons.map((r) => ({ ...r, color: r.name === NONE ? "var(--line)" : s.color || "#5b7cf0" })));
/** For Figures & Excel: chart plus one line per ride. No names. */
const reportHtml = (sum) => sum.map((s) => `<h3>Why people didn't attend · ${h(s.name)}</h3><p>${line(s)}</p>${bars(s)}
  ${table(["Ride", "Signed up", "Didn't attend", "Reasons"], s.rides.map((x) => [`${dow(x.date)} ${fmtDate(x.date)}`, x.signed, x.missed, reasonsTxt(x.reasons) || "—"]), { num: [1, 2] })}`).join("");
/** For the sponsor report: one card per partner. No names. */
const cardHtml = (sum) => sum.map((s) => `<section class="card md-g"><h2>Why people didn't attend · ${h(s.name)}</h2><p class="hint">${line(s)}</p>${bars(s)}</section>`).join("");

const href = (co, key) => "/corporate/noshows?" + new URLSearchParams({ company: co.code, ...(key ? { ride: key } : {}) });

function routes(app, { need, page, wrap, actor, user, setFlash }) {
  const STAFF = need("admin", "coordinator");
  const mine = async (req) => (await C.companiesFor(user(req))).filter((c) => on(c.code));
  app.get("/corporate/noshows", STAFF, wrap(async (req, res) => {
    const list = await mine(req), co = list.find((x) => x.code === req.query.company) || list[0], today = R.todayLocal();
    const head = `<div class="card-head" style="margin-bottom:14px"><div><h2 style="font-size:22px">Didn't attend</h2><p class="muted" style="margin:2px 0 0">Signed up but not checked in, or cancelled late. Choose a reason for each person; the reports show the totals without names.</p></div></div>`;
    const send = (body) => res.set("Cache-Control", "no-store").send(page(req, "Didn't attend", `<div class="wc">${head}${body}</div>`, { active: "/corporate/noshows" }));
    if (!co) return send('<section class="card"><p class="muted" style="margin:0">Reasons are recorded for NMDC rides only.</p></section>');
    const all = (await rides(co, addDays(today, -BACK), today)).reverse();
    // an older ride opened from the attendance page or a report
    const m = /^(\d{4}-\d{2}-\d{2})_/.exec(String(req.query.ride || ""));
    if (m && m[1] < addDays(today, -BACK)) all.push(...(await rides(co, m[1], m[1])));
    const ride = all.find((x) => x.key === req.query.ride) || all.find((x) => x.over && x.missed.some((y) => !y.reason)) || all[0];
    const tabs = list.length > 1 ? `<nav class="wc-tabs" aria-label="Company">${list.map((x) => `<a href="${h(href(x))}" ${x === co ? 'aria-current="page"' : ""}>${h(x.name)}</a>`).join("")}</nav>` : "";
    if (!ride) return send(`${tabs}<section class="card"><p class="muted" style="margin:0">No ${h(co.name)} rides with sign-ups in the last 8 weeks.</p></section>`);
    const state = (x) => { const left = x.missed.filter((y) => !y.reason).length; return !x.missed.length ? "All came" : left ? `${nf(left)} to add` : "Done"; };
    const chips = `<nav class="wc-rides" aria-label="Rides">${all.map((x) => `<a href="${h(href(co, x.key))}" ${x === ride ? 'aria-current="page"' : ""}><b>${dow(x.date)} ${h(fmtDate(x.date).replace(/ \d{4}$/, ""))}</b><span>${state(x)}</span></a>`).join("")}</nav>`;
    const row = (x) => `<li class="ns-row"><span class="ns-who"><a href="/corporate/participants/${encodeURIComponent(x.pid)}">${h(x.full_name)}</a><small>${[x.slot ? C.slotLabel(x.slot) : "", x.late ? "Cancelled late" : "Not checked in"].filter(Boolean).map(h).join(" · ")}</small></span>
      <select class="inp" name="r_${x.id}" aria-label="Reason for ${h(x.full_name)}"><option value="">Choose a reason</option>${REASONS.map((r) => `<option ${r === x.reason ? "selected" : ""}>${h(r)}</option>`).join("")}</select>
      <input class="inp" name="n_${x.id}" value="${h(x.note || "")}" maxlength="200" placeholder="Note (optional)" aria-label="Note for ${h(x.full_name)}"></li>`;
    const warn = ride.checkedIn || !ride.missed.length ? "" : `<div class="alert warn"><span class="ic">!</span><span>Nobody is checked in for this ride yet, so everyone is listed. If people came, tick them on <a href="/corporate?company=${h(co.code)}&amp;tab=attendance">Attendance</a> first. In the reports, only people with a reason count for this ride.</span></div>`;
    send(`${tabs}${chips}<section class="card"><div class="wc-sh"><div><h2>${dow(ride.date)} ${h(fmtDate(ride.date))}${ride.date === today ? " · today" : ""}</h2><p class="muted" style="margin:2px 0 0">${nf(ride.signed)} signed up · ${nf(ride.came)} came</p></div><span class="wc-big"><b>${nf(ride.missed.length)}</b> didn't attend</span></div>
      ${warn}${ride.missed.length ? `<form method="post" action="/corporate/noshows"><input type="hidden" name="company" value="${h(co.code)}"><input type="hidden" name="ride" value="${h(ride.key)}">
        <ul class="ns-list">${ride.missed.map(row).join("")}</ul><div class="toolbar" style="margin:14px 0 0"><button class="btn primary">Save reasons</button><a class="btn ghost" href="/corporate/report?company=${h(co.code)}">See the report</a></div></form>
        <p class="hint" style="margin:10px 0 0">Names and notes are only for signed-in staff.</p>` : '<p class="muted" style="margin:0">Everyone who signed up came.</p>'}</section>`);
  }));
  app.post("/corporate/noshows", STAFF, wrap(async (req, res) => {
    const b = req.body || {}, co = (await mine(req)).find((x) => x.code === b.company), m = /^(\d{4}-\d{2}-\d{2})_s/.exec(String(b.ride || ""));
    const ride = co && m ? (await rides(co, m[1], m[1])).find((x) => x.key === b.ride) : null;
    if (!ride) { setFlash(req, "err", "That ride can't be found."); return res.redirect(303, "/corporate/noshows"); }
    const changes = ride.missed.filter((x) => b["r_" + x.id] != null).map((x) => ({ x, reason: REASONS.includes(b["r_" + x.id]) ? b["r_" + x.id] : null, note: R.clean(b["n_" + x.id]).slice(0, 200) || null }))
      .filter(({ x, reason, note }) => reason !== (x.reason || null) || note !== (x.note || null));
    if (!changes.length) setFlash(req, "ok", "Nothing changed.");
    else {
      const U = require("./undo"), ids = changes.map((c) => c.x.id);
      const uid = await tx(async (c) => {
        const w = await U.watch(c, [["corp_signups", "id = ANY($1::int[])", [ids]]]);
        for (const { x, reason, note } of changes) await c.query("UPDATE corp_signups SET noshow_reason = $2, noshow_note = $3 WHERE id = $1", [x.id, reason, note]);
        await audit(c, actor(req), "corp.signup.noshow", "corp_ride", `${co.code}:${ride.key}`, null, { reasons: changes.map(({ x, reason }) => ({ id: x.id, reason })) });
        return U.save(c, actor(req), `Reasons for not attending: ${co.name} ride of ${fmtDate(ride.date)}`, w);
      });
      const noReason = changes.filter((c) => c.note && !c.reason).length;
      setFlash(req, "ok", `Saved for ${nf(changes.length)} ${changes.length === 1 ? "person" : "people"}.${noReason ? ` ${nf(noReason)} still need${noReason === 1 ? "s" : ""} a reason chosen.` : ""}`, uid);
    }
    res.redirect(303, href(co, ride.key));
  }));
}

module.exports = { routes, rides, summary, reportHtml, cardHtml, reasonsTxt, on, href, REASONS };
