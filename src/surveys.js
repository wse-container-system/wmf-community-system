"use strict";
/**
 * Follow-up surveys after a WMF event. Staff pick an event, get one link, and send it to the people who came
 * (WhatsApp one by one, one email to everyone in BCC, or the community group). Answers are anonymous unless the person adds a name.
 */
const crypto = require("crypto");
const QR = require("qrcode");
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const { h, fmtDate, fmtTs, nf } = require("./views");
const { syncHeldEvents } = require("./activations");
const Q = require("./surveyqs");
const U = require("./undo");

const AGAIN = ["Yes", "Maybe", "No"];
/** The five standard questions. Their answers have their own columns, so their type is fixed; added questions go in answers. */
const STANDARD = [
  { id: "rating", q: "Overall, how was it?", type: "rating", req: true, fixed: true },
  { id: "again", q: "Would you join another WMF ride or event?", type: "choice", options: AGAIN, req: true, fixed: true },
  { id: "first_time", q: "Was this your first WMF event?", type: "choice", options: ["Yes", "No"], fixed: true },
  { id: "liked", q: "What did you enjoy most?", type: "text", fixed: true },
  { id: "improve", q: "What could we do better?", type: "text", fixed: true },
];
const BUILTIN = new Set(STANDARD.map((q) => q.id));
/** The questions new event surveys start with (staff can change them on /surveys/questions). */
async function defaultQuestions() {
  const r = (await pool.query("SELECT value FROM settings WHERE key = 'eventSurveyQuestions'")).rows[0];
  return r && Array.isArray(r.value) && r.value.length ? r.value : STANDARD;
}
const questionsOf = (s) => (Array.isArray(s.questions) && s.questions.length ? s.questions : STANDARD);
const baseOf = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
const token = () => crypto.randomBytes(9).toString("base64url");

/** Results of one survey (or all surveys of a period when ids are given). */
async function results(ids) {
  if (!ids.length) return { n: 0, avg: null, dist: [0, 0, 0, 0, 0], again: {}, first: 0, liked: [], improve: [] };
  const r = (await pool.query("SELECT * FROM survey_responses WHERE survey_id = ANY($1) ORDER BY created_at DESC", [ids])).rows;
  const rated = r.filter((x) => x.rating);
  const again = {}; for (const a of AGAIN) again[a] = r.filter((x) => x.again === a).length;
  return {
    n: r.length, avg: rated.length ? rated.reduce((s, x) => s + x.rating, 0) / rated.length : null,
    dist: [1, 2, 3, 4, 5].map((k) => rated.filter((x) => x.rating === k).length), again, first: r.filter((x) => x.first_time === "Yes").length,
    liked: r.filter((x) => x.liked).map((x) => x.liked), improve: r.filter((x) => x.improve).map((x) => x.improve),
  };
}
/** Surveys of activations held between two days, with their combined results (for the report). */
async function periodResults(start, end) {
  const ids = (await pool.query(`SELECT s.id FROM surveys s JOIN activations a ON a.id = s.activation_id
    WHERE coalesce(a.event_date, a.month) BETWEEN $1::date AND $2::date`, [start, end])).rows.map((x) => x.id);
  return { surveys: ids.length, ...(await results(ids)) };
}

// ---------------------------------------------------------------- community voice: one summary card per event survey (management report)
const IMPROVE = /better|improve|suggest|change|next time|wish|would you add|missing|could we/i;
const THEMES_EV = [
  ["Timing & schedule", /timing|time|schedul|earlier|later|start|morning|evening|sunrise|long day|rush|break/i],
  ["Pace groups & levels", /level|pace|beginner|intermediate|slower|faster|split|group(s)? for|keep up|dropped/i],
  ["Routes & distance", /route|distance|longer|shorter|climb|mountain|km|road|terrain/i],
  ["Food, rest & logistics", /food|lunch|breakfast|snack|water|hydrat|stop|rest|hotel|room|transport|bus|parking|toilet|logistic|accommodation/i],
  ["Workshops & learning", /workshop|learn|teach|skill|maintenance|nutrition|recovery|talk|session|coach/i],
  ["Communication & info", /communicat|inform|update|brief|whatsapp|details|plan ahead|notice|clear/i],
  ["More of these events", /more (of )?(these|this|camps?|events?|rides?|often)|again|regular|every (month|year)/i],
  ["Photos & memories", /photo|video|picture|memor/i],
];
const NOTHING = /^(n\/?a|na|no|none|nope|nothing|all good|-|\.+|nothing really|no(thing)?,? (it was )?(all )?(perfect|great|good))\.?!?$/i;
const words = (t) => String(t || "").trim().split(/\s+/).filter((w) => /[aeiouy]/i.test(w) && w.length < 20);
const real = (t) => { const s = String(t || "").replace(/\s+/g, " ").trim(); return s.length > 2 && !NOTHING.test(s) && words(s).length >= 2 ? s : null; };
const shortQ = (q) => {
  if (q.id === "rating") return "Overall";
  let t = String(q.q || "").replace(/[?.:]+$/, "").replace(/^(overall,?\s*)?(how would you rate|how (satisfied|happy) (were|are) you with|how was|rate)\s+(the\s+)?/i, "").trim();
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return t.length > 30 ? t.slice(0, 28).replace(/\s+\S*$/, "") + "…" : t;
};
const headQ = (q) => { const t = String(q.q || "").replace(/[?:]+$/, ""); return t.length > 60 ? t.slice(0, 58).replace(/\s+\S*$/, "") + "…" : t; };

/** A short, positive summary of one event survey: score rings, two bar charts, a highlight and a quote. Live from the answers. */
async function voiceOf(s) {
  const raw = (await pool.query("SELECT * FROM survey_responses WHERE survey_id = $1 ORDER BY created_at", [s.id])).rows;
  if (!raw.length) return null;
  const qs = questionsOf(s);
  const rows = raw.map((r) => ({ answers: { ...(r.answers || {}), ...(r.rating ? { rating: String(r.rating) } : {}), ...(r.again ? { again: r.again } : {}),
    ...(r.first_time ? { first_time: r.first_time } : {}), ...(r.liked ? { liked: r.liked } : {}), ...(r.improve ? { improve: r.improve } : {}) } }));
  const S = require("./seasonsurvey").summarise(qs, rows);
  const n = rows.length;
  // score rings: star ratings (out of 5 or 10), then "would join again"
  const rings = S.filter((q) => (q.type === "rating" || q.type === "rating10" || q.type === "scale") && q.avg != null)
    .map((q) => ({ kind: "score", label: shortQ(q), value: q.avg, max: q.max, n: q.rated }));
  const ag = S.find((q) => q.id === "again" && q.counts && q.n);
  const yes = ag ? (ag.counts.find(([k]) => /^yes/i.test(k)) || [, 0])[1] : 0;
  if (ag) rings.push({ kind: "pct", label: "Would join again", value: yes / ag.n });
  // bar charts: picked options (choice / multi), grid statements, or themes from what people wrote
  const pickQs = S.filter((q) => (q.type === "choice" || q.type === "multi") && !BUILTIN.has(q.id) && q.counts && q.counts.length && q.n);
  const bars = pickQs.map((q) => ({ title: headQ(q), items: q.counts.slice(0, 3).map(([k, c]) => [k, c / q.n]) }));
  // satisfaction grids: share on the positive side per statement
  const sat = S.filter((x) => x.grid && x.grid.some((g) => g.n)).slice(0, 3)
    .map((q) => ({ title: headQ(q), full: q.q, rows: q.grid.filter((g) => g.n).slice(0, 6).map((g) => ({ row: g.row, pos: g.pos, neg: g.neg, n: g.n })) }));
  const satRows = sat.flatMap((x) => x.rows);
  const satAll = satRows.length ? satRows.reduce((a, r) => a + r.pos * r.n, 0) / satRows.reduce((a, r) => a + r.n, 0) : null;
  const gridLabel = (t) => { t = String(t).replace(/\?$/, "").replace(/^how (satisfied|happy) were you with (the )?|^how would you rate (the )?/i, "").replace(/ offered$/i, "").replace(/ and .*$/i, "");
    t = t.charAt(0).toUpperCase() + t.slice(1); return t.length > 26 ? t.slice(0, 24).replace(/\s+\S*$/, "") + "…" : t; };
  const ringColors = ["#5b7cf0", "#9b7be0", "#d96fa8"];
  sat.forEach((g, i) => { const n_ = g.rows.reduce((a, r) => a + r.n, 0); rings.push({ kind: "pct", label: gridLabel(g.full), value: g.rows.reduce((a, r) => a + r.pos * r.n, 0) / n_, color: ringColors[i % 3], sub: "satisfied" }); });
  if (satAll != null && sat.length > 1) rings.push({ kind: "pct", label: "Satisfied overall", value: satAll, color: "#3fb68b" });
  const texts = S.filter((q) => q.type === "text");
  const improveQs = texts.filter((q) => q.id === "improve" || IMPROVE.test(q.q));
  const goodQs = texts.filter((q) => !improveQs.includes(q));
  const themeBars = (qList) => {
    const answers = rows.map((r) => qList.map((q) => real(r.answers[q.id])).filter(Boolean).join(" ")).filter(Boolean);
    if (!answers.length) return null;
    const items = THEMES_EV.map(([name, re]) => [name, answers.filter((t) => re.test(t)).length / answers.length]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
    return items.length ? items : null;
  };
  const better = improveQs.length ? themeBars(improveQs) : null;
  const columns = [];
  if (bars[0]) columns.push({ ...bars[0], color: "#5b7cf0" });
  if (better) columns.push({ title: "What would make it even better", items: better, color: "#e8833a" });
  else if (bars[1]) columns.push({ ...bars[1], color: "#e8833a" });
  if (!columns.length && !sat.length) { const loved = themeBars(goodQs); if (loved) columns.push({ title: "What they loved", items: loved, color: "#5b7cf0" }); }
  // highlight: top marks in the satisfaction grids, else first-timers, else the best-rated part
  const byPos = satRows.filter((r) => r.n >= 2).sort((x, y) => y.pos - x.pos || y.n - x.n);
  const top = byPos[0] || null, grow = byPos.length > 1 && byPos[byPos.length - 1].pos < 0.9 ? byPos[byPos.length - 1] : null;
  const ft = S.find((q) => q.id === "first_time" && q.counts && q.n);
  const ftYes = ft ? (ft.counts.find(([k]) => /^yes/i.test(k)) || [, 0])[1] : 0;
  const bestRing = rings.filter((r) => r.kind === "score" && r.label !== "Overall" && r.n >= 2).sort((x, y) => y.value / y.max - x.value / x.max)[0];
  let highlight = null;
  if (top) highlight = { label: "Top marks", value: top.pos, text: top.row, of: "satisfied" };
  else if (ftYes) highlight = { label: "New faces", value: ftYes / ft.n, text: `came to their first WMF event`, of: `${ftYes} of ${ft.n}` };
  else if (bestRing) highlight = { label: "Rated highest", big: `${bestRing.value.toFixed(1)}`, text: bestRing.label, of: `out of ${bestRing.max}` };
  // quotes: up to three warm, real answers, from different people
  const warm = /love|amazing|great|fun|enjoy|best|thank|happy|support|together|energy|grateful|fantastic|wonderful|beautiful|motivat|excellent|perfect|family|stars?/i;
  const cand = rows.map((r, i) => goodQs.map((q) => real(r.answers[q.id])).filter((t) => t && t.length >= 12 && t.length <= 200 && words(t).length >= 3).map((t) => ({ t, i }))).flat();
  cand.sort((x, y) => (warm.test(y.t) - warm.test(x.t)) || Math.min(y.t.length, 120) - Math.min(x.t.length, 120));
  const quotes = [], who = new Set(), seen = new Set();
  for (const c of cand) { const k = c.t.toLowerCase(); if (who.has(c.i) || seen.has(k)) continue; quotes.push(c.t); who.add(c.i); seen.add(k); if (quotes.length === 3) break; }
  // at a glance: a few plain, positive sentences for management
  const overall = rings.find((r) => r.label === "Overall"), again = rings.find((r) => r.label === "Would join again");
  const glance = [];
  glance.push(`${nf(n)}${s.participants ? ` of ${nf(s.participants)}` : ""} participants have shared their feedback${s.open ? " so far" : ""}.`);
  if (overall) glance.push(`They rated the experience ${overall.value.toFixed(1)} out of ${overall.max}${again ? `, and ${Math.round(again.value * 100)}% would join again` : ""}.`);
  else if (again) glance.push(`${Math.round(again.value * 100)}% would join another WMF ride or event.`);
  if (satAll != null) glance.push(`${Math.round(satAll * 100)}% satisfied across ${satRows.length} parts of the experience${top ? `, with ${top.row.toLowerCase().replace(/\?$/, "")} the standout (${Math.round(top.pos * 100)}%)` : ""}.`);
  if (grow) glance.push(`Room to grow: ${grow.row.toLowerCase().replace(/\?$/, "")} (${Math.round(grow.pos * 100)}% satisfied).`);
  return { id: s.id, title: s.title, date: s.event_date || s.month || null, came: s.participants || null, open: s.open, n, rings: rings.slice(0, 4), columns, sat, highlight, quotes, quote: quotes[0] || null, glance };
}

/** Event surveys for a report period (events held between start and end); if none, the latest one with answers. */
async function reportVoices(start, end) {
  const q = `SELECT s.*, a.event_date, a.month, a.participants FROM surveys s LEFT JOIN activations a ON a.id = s.activation_id
    WHERE EXISTS (SELECT 1 FROM survey_responses r WHERE r.survey_id = s.id)`;
  let list = (await pool.query(`${q} AND coalesce(a.event_date, a.month, s.created_at::date) BETWEEN $1::date AND $2::date
    ORDER BY coalesce(a.event_date, a.month, s.created_at::date) DESC, s.id DESC LIMIT 6`, [start, end])).rows;
  let latest = false;
  if (!list.length) {
    list = (await pool.query(`${q} AND coalesce(a.event_date, a.month, s.created_at::date) <= $1::date
      ORDER BY coalesce(a.event_date, a.month, s.created_at::date) DESC, s.id DESC LIMIT 1`, [end])).rows;
    latest = true;
  }
  const out = [];
  for (const s of list) { const v = await voiceOf(s); if (v) out.push({ ...v, latest }); }
  return out;
}

/**
 * Only the freshest surveys go in the reports: event surveys of the period, and the end-of-season survey only while it is
 * the newest one. Older surveys stay on their own pages under Surveys.
 */
async function freshSurveys(season, start, end) {
  let voices = await reportVoices(start, end).catch(() => []);
  const day = (d) => (d ? String(d instanceof Date ? d.toISOString() : d).slice(0, 10) : "");
  const inPeriod = voices.some((v) => !v.latest);
  if (season && !season.picked && day(season.last) < start && (inPeriod || voices.some((v) => day(v.date) > day(season.last)))) season = null;
  if (season) voices = voices.filter((v) => !v.latest || day(v.date) > day(season.last));
  return { season, voices };
}

/** The card, in the same look as the end-of-season "Community voice". */
function voiceHtml(V, { link } = {}) {
  const ring = (frac, big, lbl, sub, color) => { const C = 2 * Math.PI * 34, f = Math.max(0, Math.min(1, frac || 0));
    return `<div class="sv-ring"><svg viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="34" fill="none" stroke="var(--line)" stroke-width="9"/>
      <circle cx="42" cy="42" r="34" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(C * f).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 42 42)"/></svg>
      <b>${big}</b><span>${h(lbl)}</span>${sub ? `<small>${h(sub)}</small>` : ""}</div>`; };
  const colors = ["#5b7cf0", "#9b7be0", "#4aa3c9", "#d96fa8"];
  let ci = 0;
  const pc = (x) => Math.round(x * 100) + "%";
  const rings = V.rings.map((r) => (r.kind === "pct" ? ring(r.value, pc(r.value), r.label, r.sub || "", r.color || "#3fb68b")
    : ring(r.value / r.max, r.value.toFixed(1), r.label, `out of ${r.max}`, colors[ci++ % colors.length]))).join("");
  const bars = (c) => `<div><h3 class="sv-h">${h(c.title)}</h3><div class="sv-bars">${c.items.map(([k, f]) => `<div class="sv-bar"><span class="sv-bl">${h(k)}</span>
      <span class="sv-bt"><i style="width:${pc(f)};background:${c.color}"></i></span><b>${pc(f)}</b></div>`).join("")}</div></div>`;
  const sat = (V.sat || []).length ? `<div class="sv-sat sv-sat-${Math.min(3, V.sat.length)}">${V.sat.map((g) => `<div><h3 class="sv-h">${h(g.title)}</h3><div class="sv-bars">${g.rows.map((r) => `<div class="sv-bar"><span class="sv-bl">${h(r.row)}</span>
      <span class="sv-bt sv-stack"><i style="width:${pc(r.pos)};background:#3fb68b"></i><i style="width:${pc(Math.max(0, 1 - r.pos - r.neg))};background:#d9d4cc"></i><i style="width:${pc(r.neg)};background:#e8833a"></i></span><b>${pc(r.pos)}</b></div>`).join("")}</div></div>`).join("")}
      <p class="sv-key"><span><i style="background:#3fb68b"></i>Satisfied</span><span><i style="background:#d9d4cc"></i>Neutral</span><span><i style="background:#e8833a"></i>Not satisfied</span></p></div>` : "";
  const hl = V.highlight, quotes = V.quotes || (V.quote ? [V.quote] : []);
  const footIn = hl || quotes.length ? `${hl ? `<div class="sv-hold sv-good"><span class="sv-hl">${h(hl.label)}</span><b>${hl.big || pc(hl.value)}</b><span>${h(hl.text)} <span class="muted">(${h(hl.of)})</span></span></div>` : ""}
      ${quotes.length ? `<div class="sv-quotes">${quotes.map((q) => `<blockquote class="sv-q">“${h(q)}”</blockquote>`).join("")}</div>` : ""}` : "";
  const besideRings = !V.columns.length && sat && footIn; // no option charts: highlight and quotes sit next to the rings, the satisfaction charts below
  const side = V.columns.length ? V.columns.map(bars).join("") : besideRings ? `<div class="sv-side">${footIn}</div>` : sat;
  const cols = V.columns.length || (side ? 1 : 0);
  const answered = `${nf(V.n)} ${V.n === 1 ? "member" : "members"} answered${V.came ? ` <span class="muted">of ${nf(V.came)} who came</span>` : ""}`;
  return `${(V.glance || []).length ? `<p class="sv-glance"><b>At a glance</b> ${h(V.glance.join(" "))}</p>` : ""}
    <div class="sv-grid${cols < 2 ? " sv-grid-" + cols : ""}">
      <div class="sv-scores${V.rings.length === 4 ? " sv-4" : ""}">${rings}<p class="sv-n">${answered}${V.open ? ' · <span class="sv-live">live</span>' : ""}</p></div>
      ${side}
    </div>
    ${sat && (V.columns.length || besideRings) ? `<div style="margin-top:18px">${sat}</div>` : ""}
    ${footIn && !besideRings ? `<div class="sv-foot${hl ? "" : " sv-foot-q"}">${footIn}</div>` : ""}
    ${link ? `<p class="hint noprint" style="margin:10px 0 0"><a href="${h(link)}">All answers</a></p>` : ""}`;
}

/** One-time clean-up (Dec 2026): Rona's test answer on the Training Camp survey. Kept in the audit log. */
async function removeTestAnswer() {
  if ((await pool.query("SELECT 1 FROM settings WHERE key = 'surveyTestAnswerRemoved'")).rows[0]) return;
  await tx(async (c) => {
    const hit = (await c.query(`SELECT * FROM survey_responses WHERE concat_ws(' ', liked, improve, answers::text) ILIKE '%Hnmxmxmmcmcmc%'`)).rows;
    if (hit.length <= 2) for (const r of hit) {
      await c.query("DELETE FROM survey_responses WHERE id = $1", [r.id]);
      await audit(c, "system", "survey.answer.remove", "survey_response", String(r.id), r, { reason: "test answer" });
    }
    await c.query("INSERT INTO settings (key, value) VALUES ('surveyTestAnswerRemoved', $1)", [JSON.stringify({ at: new Date().toISOString(), removed: hit.length <= 2 ? hit.length : 0 })]);
  });
}

module.exports = function surveys(app, { need, page, setFlash, actor, wrap, limit }) {
  const STAFF = need("admin", "coordinator");

  app.get("/surveys", STAFF, wrap(async (req, res) => {
    await syncHeldEvents(actor(req));
    const list = (await pool.query(`SELECT s.*, a.title AS act_title, a.event_date, a.month, count(r.id)::int AS n, round(avg(r.rating), 1) AS avg
      FROM surveys s LEFT JOIN activations a ON a.id = s.activation_id LEFT JOIN survey_responses r ON r.survey_id = s.id GROUP BY s.id, a.id ORDER BY s.created_at DESC`)).rows;
    const acts = (await pool.query(`SELECT a.id, a.title, a.event_date, a.month, a.activity_id, a.participants FROM activations a
      WHERE a.status = 'Completed' AND coalesce(a.event_date, a.month) >= (current_date - 180) AND NOT EXISTS (SELECT 1 FROM surveys s WHERE s.activation_id = a.id)
      ORDER BY coalesce(a.event_date, a.month) DESC LIMIT 80`)).rows;
    const pre = R.clean(req.query.event);
    const when = (a) => (a.event_date ? fmtDate(a.event_date) : fmtDate(String(a.month).slice(0, 10)).replace(/^1 /, ""));
    const seasons = (await pool.query("SELECT s.id, s.title, s.open, s.source, (SELECT count(*)::int FROM season_answers a WHERE a.survey_id = s.id) AS n FROM season_surveys s ORDER BY coalesce(s.opened, s.created_at::date) DESC, s.id DESC LIMIT 3")).rows;
    res.send(page(req, "Surveys", `<section class="card"><div class="card-head"><div><h2>End-of-season surveys</h2>
        <p class="lead">One survey to the whole community at the end of each summer and winter, compared with past seasons.</p></div>
        <div class="toolbar" style="margin:0"><a class="btn" href="/surveys/seasons">Compare seasons</a><a class="btn primary" href="/surveys/seasons/new">New end-of-season survey</a></div></div>
        ${seasons.length ? `<ul class="log">${seasons.map((x) => `<li><a href="/surveys/seasons/${x.id}"><b>${h(x.title)}</b></a><span class="muted">${x.n} answers${x.source === "app" ? (x.open ? " · open" : " · closed") : ""}</span></li>`).join("")}</ul>` : ""}</section>
      <div class="grid">
      <section class="card c5"><h2>After an event</h2><p class="lead">Choose the event. You get one link to send to the people who came. Five quick questions, answered in under a minute.</p>
        ${acts.length ? `<form class="form" method="post" action="/surveys">
          <label>Event<select name="activation_id" required>${acts.map((a) => `<option value="${a.id}" ${pre && a.activity_id === pre ? "selected" : ""}>${h(a.title)} · ${when(a)}</option>`).join("")}</select></label>
          <button class="btn primary">Create the survey link</button></form>` : `<p class="muted">Every event of the last six months already has a survey. Events move to <a href="/activations">Activations</a> once their date has passed.</p>`}
        <p class="hint" style="margin-top:10px">The questions: ${h((await defaultQuestions()).map((q) => q.q.replace(/[?.]$/, "")).join(" · "))}. <a href="/surveys/questions">Edit the questions</a></p></section>
      <section class="card c7"><h2>Surveys</h2>
        <div class="tw"><table><thead><tr><th>Event</th><th class="n">Answers</th><th class="n">Rating</th><th>Status</th></tr></thead><tbody>
        ${list.map((s) => `<tr><td><a href="/surveys/${s.id}"><b>${h(s.act_title || s.title)}</b></a><br><span class="muted">${s.event_date || s.month ? when(s) : ""}</span></td>
          <td class="n">${s.n}</td><td class="n">${s.avg ? s.avg + " / 5" : "—"}</td><td>${s.open ? '<span class="badge good">Open</span>' : '<span class="badge">Closed</span>'}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No surveys yet.</td></tr>`}
        </tbody></table></div></section></div>`, { active: "/surveys" }));
  }));

  app.post("/surveys", STAFF, wrap(async (req, res) => {
    const a = (await pool.query("SELECT * FROM activations WHERE id = $1", [+req.body.activation_id || 0])).rows[0];
    if (!a) { setFlash(req, "err", "Choose an event."); return res.redirect("/surveys"); }
    const id = await tx(async (c) => {
      const ex = (await c.query("SELECT id FROM surveys WHERE activation_id = $1", [a.id])).rows[0];
      if (ex) return ex.id;
      const sid = (await c.query("INSERT INTO surveys (token, activity_id, activation_id, title, created_by, questions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [token(), a.activity_id, a.id, a.title, actor(req), JSON.stringify(await defaultQuestions())])).rows[0].id;
      await audit(c, actor(req), "survey.create", "survey", String(sid), null, { activation: a.id, title: a.title });
      return sid;
    });
    res.redirect("/surveys/" + id);
  }));

  app.get("/surveys/questions", STAFF, wrap(async (req, res) => {
    res.send(page(req, "Survey questions", Q.editor({ questions: await defaultQuestions(), action: "/surveys/questions", back: "/surveys", title: "Questions for new event surveys",
      lead: "Every new follow-up survey starts with these. Surveys already sent keep their own questions (open one and press Edit questions)." }), { active: "/surveys", scripts: `<script src="/surveyedit.js"></script>` }));
  }));
  app.post("/surveys/questions", STAFF, wrap(async (req, res) => {
    const p = Q.parse(req.body.questions, [...STANDARD, ...(await defaultQuestions())]);
    if (p.err) { setFlash(req, "err", p.err); return res.redirect("/surveys/questions"); }
    const uid = await tx(async (c) => {
      const w = await U.watch(c, [["settings", "key = $1", ["eventSurveyQuestions"]]]);
      await c.query("INSERT INTO settings (key, value) VALUES ('eventSurveyQuestions', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [JSON.stringify(p.questions)]);
      await audit(c, actor(req), "survey.defaultQuestions", "settings", "eventSurveyQuestions", null, p.questions);
      return U.save(c, actor(req), "Questions for new event surveys changed", w);
    });
    setFlash(req, "ok", "Saved. New event surveys start with these questions.", uid);
    res.redirect("/surveys");
  }));
  app.get("/surveys/:id", STAFF, wrap(async (req, res) => {
    const s = (await pool.query("SELECT s.*, a.event_date, a.month, a.participants FROM surveys s LEFT JOIN activations a ON a.id = s.activation_id WHERE s.id = $1", [+req.params.id || 0])).rows[0];
    if (!s) return res.redirect("/surveys");
    const link = `${baseOf(req)}/f/${s.token}`;
    const qr = await QR.toDataURL(link, { margin: 1, width: 320 });
    const people = s.activity_id ? (await pool.query(`SELECT DISTINCT ON (m.member_id) m.member_id, m.full_name, m.primary_email, m.mobile, p.status
      FROM participation p JOIN members m ON m.member_id = p.member_id WHERE p.activity_id = $1 AND p.voided_at IS NULL ORDER BY m.member_id, (p.status = 'Attended') DESC`, [s.activity_id])).rows : [];
    const came = people.filter((p) => p.status === "Attended");
    const to = came.length ? came : people;
    const msg = (first) => `Hi${first ? " " + first : ""}, thank you for joining ${s.title}! We'd love your feedback, it takes under a minute: ${link}`;
    const emails = [...new Set(to.map((p) => R.normEmail(p.primary_email)).filter((e) => R.EMAIL_RE.test(e)))];
    const subj = `How was ${s.title}?`;
    const r = await results([s.id]);
    const pct = (n) => (r.n ? Math.round((n / r.n) * 100) + "%" : "—");
    const maxD = Math.max(1, ...r.dist);
    const extra = questionsOf(s).filter((q) => !BUILTIN.has(q.id));
    const extraRows = extra.length ? (await pool.query("SELECT coalesce(answers, '{}'::jsonb) AS answers FROM survey_responses WHERE survey_id = $1", [s.id])).rows : [];
    const each = (await pool.query("SELECT * FROM survey_responses WHERE survey_id = $1 ORDER BY created_at DESC", [s.id])).rows;
    const V = await voiceOf(s);
    const firstText = (r) => { const t = [r.liked, r.improve, ...Object.values(r.answers || {}).filter((v) => typeof v === "string" && v.length > 3)].find(Boolean); return t ? String(t).slice(0, 90) : ""; };
    const eachHtml = each.length ? `<section class="card c12"><details><summary><b>Each answer (${each.length})</b> <span class="muted">Remove a test or duplicate answer here.</span></summary>
      <div class="tw" style="margin-top:8px"><table><thead><tr><th>When</th><th>Name</th><th class="n">Rating</th><th>Answer</th><th></th></tr></thead><tbody>
      ${each.map((r) => `<tr><td>${h(fmtTs(r.created_at))}</td><td>${h(r.name || "—")}</td><td class="n">${r.rating || "—"}</td><td>${h(firstText(r))}</td>
        <td><form method="post" action="/surveys/${s.id}/answers/${r.id}/delete" style="margin:0"><button class="btn tblbtn">Remove</button></form></td></tr>`).join("")}</tbody></table></div></details></section>` : "";
    res.send(page(req, "Survey", `<div class="grid">
      ${V ? `<section class="card c12"><h2>Community voice · ${h(s.title)}</h2><p class="lead">How this survey shows in the management report. It updates with every new answer.</p>${voiceHtml(V)}</section>` : ""}
      <section class="card c7"><div class="card-head"><div><h2>${h(s.title)}</h2><p class="lead">Follow-up survey${s.event_date ? " · event on " + fmtDate(s.event_date) : ""} · ${s.open ? "open for answers" : "closed"}</p></div>
          <div class="toolbar" style="margin:0"><a class="btn" href="/surveys/${s.id}/questions">Edit questions</a><form method="post" action="/surveys/${s.id}/toggle" style="margin:0"><button class="btn">${s.open ? "Close the survey" : "Open again"}</button></form></div></div>
        <div class="tiles" style="margin:4px 0 14px">
          <div class="tile"><span class="lbl">Answers</span><span class="val">${r.n}</span><span class="note">${to.length ? `from ${to.length} ${came.length ? "who came" : "who signed up"}` : ""}</span></div>
          <div class="tile"><span class="lbl">Average rating</span><span class="val">${r.avg ? r.avg.toFixed(1) : "—"}</span><span class="note">out of 5</span></div>
          <div class="tile"><span class="lbl">Would join again</span><span class="val">${pct(r.again.Yes)}</span><span class="note">${r.again.Maybe ? r.again.Maybe + " maybe" : ""}</span></div>
          <div class="tile"><span class="lbl">First WMF event</span><span class="val">${r.first}</span></div></div>
        ${r.n ? `<div class="hbars" aria-label="Ratings">${[5, 4, 3, 2, 1].map((k) => `<div class="hbar"><span class="hbar-l">${"★".repeat(k)}</span><span class="hbar-t"><span style="width:${(r.dist[k - 1] / maxD) * 100}%;background:var(--s3)"></span></span><span class="hbar-v">${r.dist[k - 1]}</span></div>`).join("")}</div>
          <div class="grid" style="margin-top:12px"><div class="c6"><h3>What they enjoyed</h3><ul class="quotes">${r.liked.slice(0, 12).map((t) => `<li>${h(t)}</li>`).join("") || '<li class="muted">—</li>'}</ul></div>
            <div class="c6"><h3>What could be better</h3><ul class="quotes">${r.improve.slice(0, 12).map((t) => `<li>${h(t)}</li>`).join("") || '<li class="muted">—</li>'}</ul></div></div>
          ${extra.length ? `<div class="ss-extra" style="margin-top:14px">${require("./seasonsurvey").resultsHtml(extra, extraRows)}</div>` : ""}` : `<p class="muted">No answers yet. Send the link from the panel on the right.</p>`}
      </section>
      <section class="card c5"><h2>Send it</h2>
        <div class="sc-row"><input class="inp" value="${h(link)}" readonly aria-label="Survey link"><button class="btn" type="button" data-copy="${h(link)}">Copy</button></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0">
          ${emails.length ? `<a class="btn primary" href="mailto:?bcc=${encodeURIComponent(emails.join(","))}&subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(msg(""))}">Email all ${emails.length} (BCC)</a>
            <button class="btn" type="button" data-copy="${h(emails.join(", "))}">Copy emails</button>` : ""}
          <a class="btn" href="https://wa.me/?text=${encodeURIComponent(msg(""))}" target="_blank" rel="noopener">Post in a WhatsApp group</a>
          <a class="btn" href="${qr}" download="survey-QR.png">QR code</a></div>
        ${to.length ? `<details ${to.length <= 25 ? "open" : ""}><summary><b>One by one on WhatsApp (${to.length})</b></summary><ul class="log" style="margin-top:8px">
          ${to.map((p) => { const ph = R.normPhone(p.mobile); return `<li><span>${h(p.full_name)}</span>${ph.length >= 9 ? `<a class="btn tblbtn" href="https://wa.me/${encodeURIComponent(ph)}?text=${encodeURIComponent(msg(String(p.full_name || "").split(" ")[0]))}" target="_blank" rel="noopener">WhatsApp</a>` : '<span class="muted">no mobile</span>'}</li>`; }).join("")}</ul></details>`
          : `<p class="hint">This event has no sign-up list in the app, so send the link to the group or post the QR code.</p>`}
        <p class="hint" style="margin-top:10px">${came.length ? "Sent to the people ticked as came on the sign-up list." : people.length ? "Nobody is ticked as came yet, so everyone who signed up is listed. Tick who came on the sign-up list to narrow it." : ""}</p></section>${eachHtml}</div>`, { active: "/surveys" }));
  }));

  app.post("/surveys/:id/answers/:rid/delete", STAFF, wrap(async (req, res) => {
    const id = +req.params.id || 0, rid = +req.params.rid || 0;
    const uid = await tx(async (c) => {
      const w = await U.watch(c, [["survey_responses", "id = $1 AND survey_id = $2", [rid, id]]]);
      if (!w[0].rows.length) return null;
      await c.query("DELETE FROM survey_responses WHERE id = $1 AND survey_id = $2", [rid, id]);
      await audit(c, actor(req), "survey.answer.remove", "survey_response", String(rid), w[0].rows[0], null);
      return U.save(c, actor(req), "Survey answer removed", w);
    });
    if (uid) setFlash(req, "ok", "Answer removed. The summary and the management report no longer count it.", uid);
    res.redirect("/surveys/" + id);
  }));
  app.post("/surveys/:id/toggle", STAFF, wrap(async (req, res) => {
    await pool.query("UPDATE surveys SET open = NOT open WHERE id = $1", [+req.params.id || 0]);
    res.redirect("/surveys/" + (+req.params.id || ""));
  }));

  // ---------- questions: one survey, or the set new surveys start with ----------
  app.get("/surveys/:id/questions", STAFF, wrap(async (req, res) => {
    const s = (await pool.query("SELECT s.*, (SELECT count(*)::int FROM survey_responses r WHERE r.survey_id = s.id) AS n FROM surveys s WHERE s.id = $1", [+req.params.id || 0])).rows[0];
    if (!s) return res.redirect("/surveys");
    res.send(page(req, "Edit questions", Q.editor({ questions: questionsOf(s), action: `/surveys/${s.id}/questions`, back: `/surveys/${s.id}`, title: `Questions: ${s.title}`, answered: s.n,
      extra: `<label class="check"><input type="checkbox" name="as_default" value="1"> <span>Also use these questions for new event surveys</span></label>` }),
    { active: "/surveys", scripts: `<script src="/surveyedit.js"></script>` }));
  }));
  app.post("/surveys/:id/questions", STAFF, wrap(async (req, res) => {
    const id = +req.params.id || 0;
    const s = (await pool.query("SELECT * FROM surveys WHERE id = $1", [id])).rows[0];
    if (!s) return res.redirect("/surveys");
    const p = Q.parse(req.body.questions, [...STANDARD, ...questionsOf(s)]);
    if (p.err) { setFlash(req, "err", p.err); return res.redirect(`/surveys/${id}/questions`); }
    const uid = await tx(async (c) => {
      const w = await U.watch(c, [["surveys", "id = $1", [id]], ...(req.body.as_default ? [["settings", "key = $1", ["eventSurveyQuestions"]]] : [])]);
      await c.query("UPDATE surveys SET questions = $2 WHERE id = $1", [id, JSON.stringify(p.questions)]);
      if (req.body.as_default) await c.query("INSERT INTO settings (key, value) VALUES ('eventSurveyQuestions', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [JSON.stringify(p.questions)]);
      await audit(c, actor(req), "survey.questions", "survey", String(id), questionsOf(s), p.questions);
      return U.save(c, actor(req), `Questions of “${s.title}” changed`, w);
    });
    setFlash(req, "ok", "Questions saved. The survey link shows them straight away.", uid);
    res.redirect("/surveys/" + id);
  }));

  // ---------- public: answering ----------
  const byToken = async (t) => (await pool.query("SELECT * FROM surveys WHERE token = $1", [String(t || "").slice(0, 40)])).rows[0];
  const formHtml = (s, err) => `<section class="card"><h2>How was ${h(s.title)}?</h2><p class="lead">Thank you for joining WMN Moving FWD. Your answers help us plan the next rides and events. Under a minute.</p>
    ${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}
    <form class="form" method="post">
      ${questionsOf(s).map((q) => Q.field(q)).join("")}
      <label>Your name <span class="hint">(optional)</span><input name="name" maxlength="80" autocomplete="name"></label>
      <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-5000px" aria-hidden="true">
      <button class="btn primary big">Send</button></form></section>`;
  app.get("/f/:token", wrap(async (req, res) => {
    const s = await byToken(req.params.token);
    if (!s || !s.open) return res.status(404).send(page(req, "Survey", `<section class="card"><h2>This survey is closed</h2><p class="lead">Thank you. See what's coming up on the <a href="/calendar">WMF calendar</a>.</p></section>`, { wide: false }));
    res.send(page(req, "Survey", formHtml(s), { wide: false }));
  }));
  app.post("/f/:token", limit("survey", 20, 60 * 60e3), wrap(async (req, res) => {
    const s = await byToken(req.params.token), b = req.body || {};
    if (!s || !s.open) return res.redirect("/f/" + encodeURIComponent(req.params.token));
    if (b.website) return res.redirect("/calendar");
    const qs = questionsOf(s), ans = {};
    const body = { ...b };
    for (const id of BUILTIN) if (body["q_" + id] === undefined && b[id] !== undefined) body["q_" + id] = b[id]; // a form opened before the questions became editable
    for (const q of qs) { const v = Q.read(q, body); if (v !== undefined) ans[q.id] = v; }
    const miss = Q.missing(qs, ans);
    if (miss.length) return res.send(page(req, "Survey", formHtml(s, `Please answer: ${miss.map((q) => q.q).join(" · ")}`), { wide: false }));
    if (!Object.keys(ans).length) return res.send(page(req, "Survey", formHtml(s, "Please answer at least one question."), { wide: false }));
    const own = Object.fromEntries(Object.entries(ans).filter(([k]) => !BUILTIN.has(k)));
    await pool.query("INSERT INTO survey_responses (survey_id, rating, again, first_time, liked, improve, name, answers) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [s.id, ans.rating ? +ans.rating : null, ans.again || null, ans.first_time || null, ans.liked || null, ans.improve || null, R.clean(b.name).slice(0, 80) || null,
        Object.keys(own).length ? JSON.stringify(own) : null]);
    res.send(page(req, "Thank you", `<section class="card" style="display:grid;gap:10px"><h2>Thank you!</h2><p class="lead">Your feedback goes straight to the WMF team.</p>
      <p><a class="btn primary" href="/calendar">See upcoming rides and events</a></p></section>`, { wide: false }));
  }));
};
module.exports.results = results;
module.exports.periodResults = periodResults;
module.exports.STANDARD = STANDARD;
module.exports.voiceOf = voiceOf;
module.exports.reportVoices = reportVoices;
module.exports.voiceHtml = voiceHtml;
module.exports.freshSurveys = freshSurveys;
module.exports.removeTestAnswer = removeTestAnswer;
