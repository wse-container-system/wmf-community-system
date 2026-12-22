"use strict";
/**
 * Already scanned: everyone checked in to the ride chosen on a scanner, whichever phone scanned them.
 * Every scanner (WMF, corporate and the shared links) shows this list with a green tick per name. Names, IDs and times only.
 */
const { pool } = require("./db");
const E = require("./engine");
const R = require("./rules");
const C = require("./corpdata");

/** "18:05" from a stored local time; nothing when the record has a date only. */
const hm = (ts) => { const t = String(ts || "").slice(11, 16); return t === "00:00" ? "" : t; };
const newestFirst = (list) => list.sort((a, b) => b.at.localeCompare(a.at) || a.name.localeCompare(b.name));

/** WMF: the riders counted for this ride on this date, told apart the same way a scan does (see rules.alreadyRode). */
async function wmf(activityId, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return [];
  const act = (await pool.query("SELECT * FROM activities WHERE activity_id = $1 AND kind = 'ride'", [String(activityId || "")])).rows[0];
  if (!act) return [];
  const series = R.seriesFor(act, date), seen = new Map();
  const rows = (await pool.query(`SELECT p.*, m.full_name FROM participation p LEFT JOIN members m ON m.member_id = p.member_id
    WHERE p.voided_at IS NULL AND p.record_type = 'Attendance' AND p.status = 'Attended' AND p.record_date::date = $1::date ORDER BY p.record_date, p.id`, [date])).rows;
  for (const x of rows) {
    const c = E.classify({ recordType: x.record_type, activityName: x.activity_name, activityId: x.activity_id, activityType: x.activity_type, date });
    if (c.kind !== "ride" || (c.series && c.series !== "Other ride" ? c.series : R.weekdayOf(date) + " Ride") !== series) continue;
    const id = x.member_id || "", key = id || x.member_email || x.member_name || x.record_id;
    if (!seen.has(key)) seen.set(key, { id, name: x.full_name || x.member_name || id, at: hm(x.record_date) });
  }
  return newestFirst([...seen.values()]);
}

/** Corporate: the people checked in to the session chosen on the scanner. companies: the ones this scanner may see. */
async function corporate(session, companies) {
  const ids = [];
  for (const co of companies) { const id = await C.openSessionId(pool, session, co); if (id) ids.push(id); }
  if (!ids.length) return [];
  const rows = (await pool.query(`SELECT p.pid, p.full_name, min(a.at) AS at FROM corp_attendance a JOIN corp_participants p ON p.id = a.participant_id
    WHERE a.session_id = ANY($1) GROUP BY p.id ORDER BY 3`, [ids])).rows;
  return newestFirst(rows.map((x) => ({ id: x.pid, name: x.full_name, at: hm(x.at) })));
}

/** The card on the scanner pages; public/scanned.js fills it and keeps it up to date. src: where the list comes from. */
const box = (src, { mode, queue = "", cls = "" }) => `<section class="card ${cls} sc-card sd-box" id="scannedBox" data-src="${src}" data-mode="${mode}" data-queue="${queue}">
  <div class="sc-count"><h2>Already scanned</h2><b id="count">0</b></div>
  <ul class="sd-list" id="log"><li class="muted">Nobody yet.</li></ul>
  <button type="button" class="btn tblbtn sd-more" id="sdMore" hidden></button></section>`;

module.exports = { wmf, corporate, box, hm };
