"use strict";
/**
 * What affected the numbers. When participation (or any trend) dips or rises, the team notes the factor behind it:
 * bad weather, a holiday, Ramadan, a big event. A note covers a day or a few days and belongs to an area
 * (Abu Dhabi rides, social media, one corporate partner, or everything). Every page with trend numbers shows
 * the notes for its period in one small card, marks the days on its charts, and flags the change badges they explain.
 */
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const U = require("./undo");
const { h, fmtDate } = require("./views");

const FACTORS = [
  ["weather", "🌧️", "Weather"], ["heat", "☀️", "Heat"], ["holiday", "🏖️", "Holiday"], ["ramadan", "🌙", "Ramadan"],
  ["event", "🏁", "Event or race"], ["venue", "📍", "Venue or route"], ["promo", "📣", "Promotion"], ["other", "📝", "Other"],
];
const FX = new Map(FACTORS.map(([k, ic, l]) => [k, { ic, l }]));
const AREAS = {
  all: "Everything", rides: "WMF rides", "rides-auh": "Abu Dhabi rides", "rides-dxb": "Dubai rides",
  community: "Members & activations", social: "Social media", corporate: "Corporate programme",
};
const okArea = (a) => Object.prototype.hasOwnProperty.call(AREAS, a) || /^corp-[A-Z0-9_]{2,20}$/.test(a);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "");

/** Notes in any of these areas (null: every area) that overlap start..end, oldest first. */
async function load(areas, start, end) {
  return (await pool.query(`SELECT id, area, area_label, d_from::text AS d_from, d_to::text AS d_to, factor, effect, note, created_by
    FROM perf_notes WHERE ($1::text[] IS NULL OR area = ANY($1)) AND d_from <= $3 AND d_to >= $2 ORDER BY d_from, id`, [areas, start, end])).rows;
}

const range = (n) => (n.d_from === n.d_to ? fmtDate(n.d_from) : `${fmtDate(n.d_from)} – ${fmtDate(n.d_to)}`);
const short = (n) => { const f = FX.get(n.factor) || FX.get("other"); return `${f.ic} ${f.l}${n.effect === "dip" ? " (dip)" : n.effect === "rise" ? " (rise)" : ""}: ${n.note || ""}`.replace(/: $/, ""); };
/** The notes touching a day ("2026-11-03") or a month ("2026-11"). */
const touching = (notes, key) => {
  const a = key.length === 7 ? key + "-01" : key.slice(0, 10), b = key.length === 7 ? key + "-31" : key.slice(0, 10);
  return notes.filter((n) => n.d_from <= b && n.d_to >= a);
};
/** One mark per chart category: the notes' text for its tooltip, or null. Categories are days or months (extra text after the date is ignored). */
const marks = (categories, notes) => (notes.length ? categories.map((c) => { const t = touching(notes, /^\d{4}-\d{2}-\d{2}/.test(c) ? c.slice(0, 10) : c.slice(0, 7)); return t.length ? t.map(short).join("\n") : null; }) : null);

/**
 * A small flag next to a change (▲ / ▼): the factors noted for the period, or, for staff, a "why?" link to add one.
 * inButton: the flag sits inside a clickable tile, so it can't be a link.
 */
function why(notes, { canEdit = false, inButton = false } = {}) {
  if (notes.length) {
    const t = h(notes.map(short).join("\n"));
    return inButton ? ` <span class="pn-why" title="${t}">${(FX.get(notes[0].factor) || FX.get("other")).ic}${notes.length > 1 ? ` ${notes.length}` : ""}</span>`
      : ` <a class="pn-why" href="#factors" title="${t}">${(FX.get(notes[0].factor) || FX.get("other")).ic}${notes.length > 1 ? ` ${notes.length}` : ""}</a>`;
  }
  return canEdit && !inButton ? ' <a class="pn-why pn-add" href="#factors-add" title="Note what affected this number">why?</a>' : "";
}

/**
 * The card: notes for the period, and (for staff) the form to add one.
 * areas: [[key, label], …] the person can file a note under on this page; the first is the default.
 */
function panel({ notes, areas, start, end, back, canEdit, label = "this period" }) {
  const today = R.todayLocal(), def = end < today ? end : today < start ? start : today;
  const list = notes.length ? `<ul class="pn-list">${notes.map((n) => { const f = FX.get(n.factor) || FX.get("other"); return `<li>
      <span class="pn-ic" aria-hidden="true">${f.ic}</span><div class="pn-body"><div><b>${h(f.l)}</b>${n.effect === "dip" ? ' <span class="pn-eff rp-down">▼ dip</span>' : n.effect === "rise" ? ' <span class="pn-eff rp-up">▲ rise</span>' : ""}
        <span class="muted">· ${range(n)} · ${h(n.area_label || AREAS[n.area] || n.area)}</span></div>${n.note ? `<p>${h(n.note)}</p>` : ""}</div>
      ${canEdit ? `<form method="post" action="/perf-notes/${n.id}/delete" class="pn-del"><input type="hidden" name="back" value="${h(back)}"><button class="btn ghost tblbtn" aria-label="Remove this note" title="Remove">✕</button></form>` : ""}</li>`; }).join("")}</ul>`
    : `<p class="muted pn-empty">Nothing noted for ${h(label)}.${canEdit ? " When a number goes up or down, add what affected it, so the report explains itself." : ""}</p>`;
  const form = canEdit ? `<details class="pn-add-box" id="factors-add"><summary class="btn">+ Add a factor</summary>
      <form class="form pn-form" method="post" action="/perf-notes"><input type="hidden" name="back" value="${h(back)}">
        <fieldset class="rate"><legend>What affected the numbers?</legend><div class="rate-row pn-chips">${FACTORS.map(([k, ic, l], i) => `<label><input type="radio" name="factor" value="${k}" ${i ? "" : "checked"}><span>${ic} ${l}</span></label>`).join("")}</div></fieldset>
        <fieldset class="rate"><legend>Effect</legend><div class="rate-row">${[["dip", "▼ Dip"], ["rise", "▲ Rise"], ["", "Not sure"]].map(([k, l], i) => `<label><input type="radio" name="effect" value="${k}" ${i ? "" : "checked"}><span>${l}</span></label>`).join("")}</div></fieldset>
        <div class="row2"><label>From<input type="date" name="from" value="${h(def)}" required></label><label>To <span class="hint">(optional)</span><input type="date" name="to"></label></div>
        ${areas.length > 1 ? `<label>Applies to<select name="area">${areas.map(([k, l]) => `<option value="${h(k)}">${h(l)}</option>`).join("")}</select></label>` : `<input type="hidden" name="area" value="${h(areas[0][0])}">`}
        <label>Note <span class="hint">(optional)</span><input name="note" maxlength="200" placeholder="e.g. Heavy rain, Monday ride cancelled"></label>
        <div class="toolbar" style="margin:0"><button class="btn primary">Save</button></div></form></details>` : "";
  return `<section class="card c12 pn" id="factors"><div class="pn-head"><h2>What affected the numbers</h2></div>${list}${form}</section>`;
}

/**
 * The factors inside one card (e.g. the Abu Dhabi rides card in the management report): each note as a short line
 * under the numbers, a quiet ✕ for staff, and a small "+ Add a factor" that files the note under this card's area
 * for the whole period (dates can be narrowed).
 */
function inCard(notes, { area, start, end, back, canEdit = false, id = area, add = true }) {
  if (!notes.length && !(canEdit && add)) return "";
  const today = R.todayLocal(), to = end < today ? end : today < start ? start : today;
  const list = notes.map((n) => { const f = FX.get(n.factor) || FX.get("other"); return `<li><span class="pn-ic" aria-hidden="true">${f.ic}</span>
    <span class="pnc-t"><b>${h(f.l)}</b>${n.effect === "dip" ? ' <span class="rp-down">▼</span>' : n.effect === "rise" ? ' <span class="rp-up">▲</span>' : ""}${n.note ? ` ${h(n.note)}` : ""}
      <span class="muted pnc-d">${range(n)}${n.area !== area ? ` · ${h(n.area_label || AREAS[n.area] || n.area)}` : ""}</span></span>
    ${canEdit ? `<form method="post" action="/perf-notes/${n.id}/delete" class="pn-del"><input type="hidden" name="back" value="${h(back)}"><button class="pnc-x" aria-label="Remove this factor" title="Remove">✕</button></form>` : ""}</li>`; }).join("");
  const form = canEdit && add ? `<details class="pnc-add" id="add-${h(id)}"><summary>+ Add a factor</summary>
    <form class="form pnc-form" method="post" action="/perf-notes"><input type="hidden" name="back" value="${h(back)}"><input type="hidden" name="area" value="${h(area)}">
      <div class="pnc-chips">${FACTORS.map(([k, ic, l], i) => `<label><input type="radio" name="factor" value="${k}" ${i ? "" : "checked"}><span>${ic} ${l}</span></label>`).join("")}</div>
      <div class="pnc-chips">${[["dip", "▼ Lowered the numbers"], ["rise", "▲ Lifted the numbers"], ["", "Not sure"]].map(([k, l], i) => `<label><input type="radio" name="effect" value="${k}" ${i ? "" : "checked"}><span>${l}</span></label>`).join("")}</div>
      <input class="inp" name="note" maxlength="200" placeholder="e.g. Heavy rain, Monday ride cancelled" aria-label="Note">
      <div class="pnc-dates"><label>From<input class="inp" type="date" name="from" value="${h(start)}" required></label><label>To<input class="inp" type="date" name="to" value="${h(to)}"></label></div>
      <button class="btn primary">Save</button></form></details>` : "";
  return `<div class="pnc"><div class="pnc-h">What affected the numbers</div>${notes.length ? `<ul class="pnc-list">${list}</ul>` : ""}${form}</div>`;
}

/** Everything a page needs in one call: the notes, the card, the chart marks and the change flags. */
async function forPage(req, { areas, everything = false, start, end, canEdit, label }) {
  const notes = await load(everything ? null : areas.map(([k]) => k), start, end);
  const back = req.originalUrl.split("#")[0];
  return {
    notes,
    panel: panel({ notes, areas, start, end, back, canEdit, label }),
    marks: (cats) => marks(cats, notes),
    why: (o = {}) => why(notes, { canEdit, ...o }),
    on: (key) => touching(notes, key),
  };
}

function routes(app, { need, setFlash, actor, wrap }) {
  const STAFF = need("admin", "coordinator");
  const safeBack = (b) => { const s = String(b || ""); return /^\/[^/\\]/.test(s) ? s : "/"; };
  app.post("/perf-notes", STAFF, wrap(async (req, res) => {
    const b = req.body || {}, back = safeBack(b.back), by = actor(req);
    const from = isDay(b.from) ? b.from : null, to = isDay(b.to) && b.to >= (from || "") ? b.to : from;
    const factor = FX.has(b.factor) ? b.factor : "other", effect = ["dip", "rise"].includes(b.effect) ? b.effect : null, area = okArea(b.area) ? b.area : "all";
    if (!from) { setFlash(req, "err", "Choose the date."); return res.redirect(back); }
    let label = AREAS[area];
    if (!label) { const co = (await pool.query("SELECT name FROM corp_companies WHERE code = $1", [area.slice(5)])).rows[0]; label = co ? co.name : area.slice(5); }
    const note = R.clean(b.note).slice(0, 200);
    const id = (await pool.query(`INSERT INTO perf_notes (area, area_label, d_from, d_to, factor, effect, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [area, label, from, to, factor, effect, note || null, by])).rows[0].id;
    await audit(pool, by, "perfnote.add", "perf_note", String(id), null, { area, from, to, factor, effect, note });
    setFlash(req, "ok", `Noted: ${FX.get(factor).l}, ${from === to ? fmtDate(from) : `${fmtDate(from)} – ${fmtDate(to)}`}.`);
    res.redirect(back.includes("#") ? back : back + "#factors");
  }));
  app.post("/perf-notes/:id/delete", STAFF, wrap(async (req, res) => {
    const id = +req.params.id || 0, back = safeBack((req.body || {}).back), by = actor(req);
    const uid = await tx(async (c) => {
      const w = await U.watch(c, [["perf_notes", "id = $1", [id]]]);
      const r = (await c.query("DELETE FROM perf_notes WHERE id = $1 RETURNING *", [id])).rows[0];
      if (!r) return null;
      await audit(c, by, "perfnote.delete", "perf_note", String(id), r, null);
      return U.save(c, by, "Performance note removed", w);
    });
    setFlash(req, "ok", "Note removed.", uid);
    res.redirect(back.includes("#") ? back : back + "#factors");
  }));
}

module.exports = { FACTORS, AREAS, load, marks, why, panel, inCard, forPage, routes, touching };
