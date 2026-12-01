"use strict";
/**
 * Survey questions that staff can edit: the editor page (add, reword, reorder, remove), the public form fields
 * (star ratings, 1–10 scores, choices, written answers) and reading the answers back.
 * Used by the event follow-up surveys (src/surveys.js) and the end-of-season surveys (src/seasonsurvey.js).
 *
 * A question: { id, q, type, options?, rows?, req?, group?, other?, fixed? }
 *  - grid: rows are the statements, options the columns; the answer is { statement: option }
 *  - id stays the same when the wording changes, so answers and season comparisons keep matching
 *  - fixed: a built-in question whose type and options can't change (the wording can)
 */
const crypto = require("crypto");
const { h } = require("./views");

const TYPES = {
  rating: "Star rating (1–5)",
  rating10: "Score (1–10)",
  choice: "One choice",
  multi: "Several choices",
  scale: "Excellent … Poor",
  grid: "Grid (statements × options)",
  text: "Written answer",
};
const HAS_OPTIONS = new Set(["choice", "multi", "scale", "grid"]);
const LIKERT = ["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"];
const SCALE = ["Excellent", "Good", "Neutral", "Poor", "Didn't join"];
const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();

/** Check what the editor sent. Keeps ids (and fixed settings) of questions that already existed. */
function parse(json, before = []) {
  let list;
  try { list = JSON.parse(String(json || "[]")); } catch (e) { return { err: "The questions couldn't be read. Please try again." }; }
  if (!Array.isArray(list)) return { err: "The questions couldn't be read." };
  const old = new Map(before.map((q) => [q.id, q]));
  const used = new Set(), out = [];
  for (const x of list.slice(0, 60)) {
    const was = old.get(x && x.id);
    const q = { id: was ? was.id : "c" + crypto.randomBytes(4).toString("hex"), q: clean(x && x.q).slice(0, 300) };
    if (!q.q) continue;
    if (used.has(q.id)) q.id = "c" + crypto.randomBytes(4).toString("hex");
    used.add(q.id);
    if (was && was.fixed) {
      Object.assign(q, { type: was.type, fixed: true }, was.options ? { options: was.options } : {});
    } else {
      q.type = TYPES[x.type] ? x.type : "text";
      if (HAS_OPTIONS.has(q.type)) {
        const raw = Array.isArray(x.options) ? x.options : String(x.options || "").split(/\r?\n/);
        q.options = [...new Set(raw.map((o) => clean(o).slice(0, 120)).filter(Boolean))].slice(0, 30);
        if (q.type === "scale" && !q.options.length) q.options = SCALE;
        if (!q.options.length) return { err: `Add at least one option to “${q.q}”.` };
      }
      if (q.type === "grid") {
        const raw = Array.isArray(x.rows) ? x.rows : String(x.rows || "").split(/\r?\n/);
        q.rows = [...new Set(raw.map((o) => clean(o).slice(0, 200)).filter(Boolean))].slice(0, 20);
        if (!q.rows.length) return { err: `Add at least one statement to “${q.q}”.` };
      }
      if (was && was.other && q.type === "multi") q.other = true;
      if (x.other && q.type === "multi") q.other = true;
    }
    if (was && was.group) q.group = was.group;
    if (x.req) q.req = true;
    out.push(q);
  }
  if (!out.length) return { err: "Keep at least one question." };
  return { questions: out };
}

/** The editor. The questions travel as JSON; public/surveyedit.js draws the cards. */
function editor({ questions, action, back, title, lead, answered = 0, extra = "" }) {
  return `<section class="card qe-card"><div class="card-head"><div><h2>${h(title)}</h2><p class="lead">${lead || "Reword, reorder, add or remove questions. Changes show on the form straight away."}</p></div>
      <a class="btn" href="${h(back)}">Back</a></div>
    ${answered ? `<p class="hint qe-warn">${answered} ${answered === 1 ? "person has" : "people have"} already answered. Rewording is fine. A question you remove keeps its answers but stops showing in the results.</p>` : ""}
    <form method="post" action="${h(action)}" class="form" id="qeForm">
      <script type="application/json" id="qeData">${JSON.stringify({ questions, types: TYPES, scale: SCALE, likert: LIKERT }).replace(/</g, "\\u003c")}</script>
      <ol class="qe-list" id="qeList"></ol>
      <div class="qe-add"><span class="muted">Add a question</span>${Object.entries(TYPES).filter(([k]) => k !== "scale").map(([k, v]) => `<button class="btn tblbtn" type="button" data-add="${k}">+ ${h(v)}</button>`).join("")}</div>
      <input type="hidden" name="questions" id="qeOut">
      ${extra}
      <div class="toolbar" style="margin:0"><button class="btn primary">Save questions</button><a class="btn ghost" href="${h(back)}">Cancel</a></div>
    </form></section>`;
}

/** One question on the public form. */
function field(q, prefix = "q_") {
  const name = prefix + q.id, req = q.req ? " required" : "";
  if (q.type === "rating") {
    return `<fieldset class="rate"><legend>${h(q.q)}</legend><div class="stars" role="radiogroup">${[5, 4, 3, 2, 1].map((k) =>
      `<input type="radio" id="${h(name)}_${k}" name="${h(name)}" value="${k}"${req}><label for="${h(name)}_${k}" title="${k} star${k > 1 ? "s" : ""}"><span class="sr">${k} star${k > 1 ? "s" : ""}</span>★</label>`).join("")}</div></fieldset>`;
  }
  if (q.type === "rating10") {
    return `<fieldset class="rate"><legend>${h(q.q)}</legend><div class="rate-row sm">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((k) => `<label><input type="radio" name="${h(name)}" value="${k}"${req}><span>${k}</span></label>`).join("")}</div>
      <div class="rate-ends" style="max-width:none"><span>Not at all</span><span>Absolutely</span></div></fieldset>`;
  }
  if (q.type === "choice") return `<fieldset class="rate"><legend>${h(q.q)}</legend><div class="rate-row">${q.options.map((o) => `<label><input type="radio" name="${h(name)}" value="${h(o)}"${req}><span>${h(o)}</span></label>`).join("")}</div></fieldset>`;
  if (q.type === "multi") {
    return `<fieldset class="rate"><legend>${h(q.q)} <span class="hint">(choose any)</span></legend><div class="ss-checks">${q.options.map((o) => `<label class="check"><input type="checkbox" name="${h(name)}" value="${h(o)}"> <span>${h(o)}</span></label>`).join("")}
      ${q.other ? `<label>Other<input name="${h(name)}_other" maxlength="120"></label>` : ""}</div></fieldset>`;
  }
  if (q.type === "grid") {
    const cols = `grid-template-columns:minmax(120px,1.6fr) repeat(${q.options.length},minmax(0,1fr))`;
    return `<fieldset class="rate qg"><legend>${h(q.q)}</legend><div class="qg-table" role="presentation">
      <div class="qg-head" style="${cols}"><span></span>${q.options.map((o) => `<span>${h(o)}</span>`).join("")}</div>
      ${q.rows.map((r, i) => `<div class="qg-row" role="radiogroup" aria-label="${h(r)}" style="${cols}"><span class="qg-st">${h(r)}</span>${q.options.map((o) =>
        `<label class="qg-cell"><input type="radio" name="${h(name)}_r${i}" value="${h(o)}"${req}><span class="qg-dot" aria-hidden="true"></span><span class="qg-lbl">${h(o)}</span></label>`).join("")}</div>`).join("")}</div></fieldset>`;
  }
  if (q.type === "scale") return `<div class="ss-grow"><span>${h(q.q)}</span><div class="rate-row sm">${q.options.map((o) => `<label><input type="radio" name="${h(name)}" value="${h(o)}"${req}><span>${h(o)}</span></label>`).join("")}</div></div>`;
  return `<label>${h(q.q)}<textarea name="${h(name)}" rows="3" maxlength="800"${req}></textarea></label>`;
}

/** Read one question's answer from the posted form (undefined when not answered). */
function read(q, body, prefix = "q_") {
  const v = body[prefix + q.id];
  if (q.type === "multi") {
    const list = (Array.isArray(v) ? v : v ? [v] : []).filter((x) => q.options.includes(x));
    const other = clean(body[prefix + q.id + "_other"]).slice(0, 120);
    if (other) list.push(other);
    return list.length ? list : undefined;
  }
  if (q.type === "grid") {
    const out = {};
    (q.rows || []).forEach((r, i) => { const x = body[prefix + q.id + "_r" + i]; if (q.options.includes(x)) out[r] = x; });
    return Object.keys(out).length ? out : undefined;
  }
  if (q.type === "choice" || q.type === "scale") return q.options.includes(v) ? v : undefined;
  if (q.type === "rating") return /^[1-5]$/.test(String(v)) ? String(v) : undefined;
  if (q.type === "rating10") return /^([1-9]|10)$/.test(String(v)) ? String(v) : undefined;
  const t = String(v || "").replace(/\r/g, "").trim().slice(0, 800);
  return t || undefined;
}
/** The required questions left unanswered. */
const missing = (questions, answers) => questions.filter((q) => q.req && (answers[q.id] === undefined || (q.type === "grid" && Object.keys(answers[q.id]).length < q.rows.length)));

module.exports = { TYPES, SCALE, LIKERT, parse, editor, field, read, missing };
