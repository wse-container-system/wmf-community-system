"use strict";
/** Application questions for events that select participants (e.g. Ride It Forward): riding experience, jersey and bib shorts sizes, their story. */
const { h } = require("./views");

const EXPERIENCE = ["I've never ridden a bike", "I'm learning to ride", "I ride sometimes", "I ride regularly"];
const BIKE = ["Yes", "No", "I can borrow one"];
const SIZES = ["XS", "S", "M", "L", "XL", "XXL"];
const STORY_MIN = 30, STORY_MAX = 1500;

const opts = (list, v) => list.map((x) => `<option ${v === x ? "selected" : ""}>${h(x)}</option>`).join("");

function fields(v = {}) {
  return `<label>How much do you ride?<select name="experience" required><option value="">Choose…</option>${opts(EXPERIENCE, v.experience)}</select></label>
    <label>Do you have a bike?<select name="has_bike" required><option value="">Choose…</option>${opts(BIKE, v.has_bike)}</select></label>
    <div class="row2"><label>Jersey size<select name="jersey_size" required><option value="">Choose…</option>${opts(SIZES, v.jersey_size)}</select></label>
      <label>Bib shorts size<select name="bib_size" required><option value="">Choose…</option>${opts(SIZES, v.bib_size)}</select></label></div>
    <label>Your story: why would you like to be selected? <span class="hint">(a few sentences)</span>
      <textarea name="story" required minlength="${STORY_MIN}" maxlength="${STORY_MAX}" rows="5">${h(v.story)}</textarea></label>
    <label class="check"><input type="checkbox" name="share_story" value="1" ${v.share_story ? "checked" : ""}> <span>WMF may share my story (first name only) to encourage others.</span></label>`;
}

/** { answers } or { err } */
function read(b) {
  const story = String(b.story || "").replace(/\r/g, "").trim().slice(0, STORY_MAX);
  if (!EXPERIENCE.includes(b.experience)) return { err: "Please tell us how much you ride." };
  if (!BIKE.includes(b.has_bike)) return { err: "Please tell us if you have a bike." };
  if (!SIZES.includes(b.jersey_size) || !SIZES.includes(b.bib_size)) return { err: "Please choose your jersey and bib shorts sizes." };
  if (story.length < STORY_MIN) return { err: "Please share a few sentences about why you'd like to be selected." };
  return { answers: { experience: b.experience, has_bike: b.has_bike, jersey_size: b.jersey_size, bib_size: b.bib_size, story, share_story: !!b.share_story } };
}

/** Short HTML summary for the staff list. */
function summary(a) {
  if (!a) return '<span class="muted">—</span>';
  return `<b>${h(a.experience)}</b> · bike: ${h(a.has_bike)}<br>
    <span class="muted">Jersey</span> ${h(a.jersey_size || "—")} · <span class="muted">Bib shorts</span> ${h(a.bib_size || "—")}
    <details><summary>Story${a.share_story ? " (OK to share)" : ""}</summary><p style="white-space:pre-wrap;margin:6px 0">${h(a.story)}</p></details>`;
}
const csvCols = ["Experience", "Has bike", "Jersey size", "Bib shorts size", "Story", "OK to share story"];
const csvRow = (a = {}) => [a.experience, a.has_bike, a.jersey_size, a.bib_size, a.story, a.share_story ? "Yes" : a.story ? "No" : ""];

/** How many of each size were asked for: { jersey: { XS: 0, ... }, bib: {...}, n } (rows = participation rows with answers). */
function sizeCounts(rows) {
  const out = { jersey: Object.fromEntries(SIZES.map((s) => [s, 0])), bib: Object.fromEntries(SIZES.map((s) => [s, 0])), n: 0 };
  for (const r of rows) {
    const a = r.answers || {};
    if (SIZES.includes(a.jersey_size)) out.jersey[a.jersey_size]++;
    if (SIZES.includes(a.bib_size)) out.bib[a.bib_size]++;
    if (a.jersey_size || a.bib_size) out.n++;
  }
  return out;
}
/** Sizes to order: one row for jerseys, one for bib shorts, a column per size and the total. */
function sizeTable(c) {
  const sum = (o) => Object.values(o).reduce((x, y) => x + y, 0);
  const row = (label, o) => `<tr><th scope="row">${label}</th>${SIZES.map((s) => `<td class="${o[s] ? "" : "zero"}">${o[s]}</td>`).join("")}<td class="tot">${sum(o)}</td></tr>`;
  return `<div class="tw"><table class="sizes"><thead><tr><th></th>${SIZES.map((s) => `<th>${s}</th>`).join("")}<th class="tot">Total</th></tr></thead>
    <tbody>${row("Jersey", c.jersey)}${row("Bib shorts", c.bib)}</tbody></table></div>`;
}
/** The sizes card: switch between all applications and the selected ones (?sizes=all|selected). */
function sizesCard(rows, which, href) {
  const sel = rows.filter((r) => r.selection === "Selected");
  const w = which === "all" || !sel.length ? "all" : "selected";
  const c = sizeCounts(w === "selected" ? sel : rows);
  const tab = (k, label, n) => `<a class="${w === k ? "on" : ""}" href="${href(k)}" ${w === k ? 'aria-current="true"' : ""}>${label} (${n})</a>`;
  return `<div class="sizes-card"><div class="sizes-head"><h3>Sizes to order</h3>
    <div class="seg">${tab("selected", "Selected", sel.length)}${tab("all", "All applications", rows.length)}</div></div>
    ${sizeTable(c)}<p class="hint" style="margin:6px 0 0">${c.n} ${c.n === 1 ? "person" : "people"} · ${w === "selected" ? "selected applicants only" : "every application"}</p></div>`;
}

module.exports = { fields, read, summary, csvCols, csvRow, sizeCounts, sizeTable, sizesCard, SIZES, SELECTION: ["Selected", "Not selected"] };
