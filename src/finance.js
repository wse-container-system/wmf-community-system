"use strict";
/**
 * Event finances: the budget, what an event cost and what came in (sponsorship, fees…), per WMF activation.
 * The team enters them on the activation page or inside the management report; Finance gets its own link
 * (/fin/<token>, no sign-in) with the past events. Each event in the management report then shows its figures.
 */
const crypto = require("crypto");
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const { h, fmtDate, monLabel } = require("./views");

const COSTS = ["Venue & accommodation", "Transport", "Food & drinks", "Kit & merchandise", "Coaches & staff", "Photography & media", "Marketing", "Equipment & bike rental", "Medical & safety", "Other"];
const INCOME = ["Sponsorship", "Participant fees", "Partner contribution", "In-kind support", "Other"];

const money = (n) => (n == null ? "—" : `AED ${Math.round(+n).toLocaleString("en-US")}`);
const amountOf = (v) => { const x = String(v == null ? "" : v).replace(/[,\s]|aed/gi, ""); return /^\d{1,9}(\.\d{1,2})?$/.test(x) ? +x : null; };
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

/** Finance rows for some activations, as a Map by activation id. */
async function loadFinance(ids) {
  if (!ids.length) return new Map();
  const rows = (await pool.query("SELECT * FROM activation_finance WHERE activation_id = ANY($1::int[])", [ids])).rows;
  return new Map(rows.map((r) => [r.activation_id, r]));
}

/** The figures for one event: totals, against budget, per participant, costs by line (biggest first). */
function summarise(f, participants) {
  if (!f) return null;
  const costs = (f.costs || []).filter((c) => c.amount > 0), income = (f.income || []).filter((c) => c.amount > 0);
  const spent = costs.reduce((s, c) => s + +c.amount, 0), inc = income.reduce((s, c) => s + +c.amount, 0), budget = f.budget != null ? +f.budget : null;
  if (!spent && !inc && budget == null && !f.notes) return null;
  const by = new Map(); for (const c of costs) by.set(c.item, (by.get(c.item) || 0) + +c.amount);
  return { budget, spent, income: inc, net: inc - spent, costs: [...by].map(([item, amount]) => ({ item, amount })).sort((a, b) => b.amount - a.amount),
    incomeLines: income, vsBudget: budget ? (spent - budget) / budget : null, perHead: participants && spent ? spent / participants : null, notes: f.notes || "", by: f.updated_by, at: f.updated_at };
}

/** How the event's money shows in the management report (inside the event): a one-line verdict, four headline
 *  figures, how far income covered the costs (and the budget, when one was set), where the money went, the note. */
const SEG = ["var(--s1)", "var(--s2)", "var(--s3)", "#9b7be0", "#e0a33a", "var(--axis)"];
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
function financeHtml(s) {
  if (!s) return "";
  const cover = s.spent && s.income ? s.income / s.spent : null;
  const verdict = cover == null ? "" : cover >= 0.995 ? `<span class="fin-v good">Self-funded${s.net >= 0.5 ? ` · ${money(s.net)} surplus` : ""}</span>`
    : `<span class="fin-v ${cover >= 0.9 ? "near" : "warn"}">Income covered ${Math.min(99, Math.round(cover * 100))}% of costs</span>`;
  const budgetV = s.vsBudget == null ? "" : s.vsBudget > 0.005 ? `<span class="fin-v bad">Over budget by ${Math.round(s.vsBudget * 100)}%</span>` : `<span class="fin-v good">Within budget${s.vsBudget < -0.005 ? ` · ${Math.round(-s.vsBudget * 100)}% under` : ""}</span>`;
  const net = Math.round(s.net), netTxt = net === 0 ? "Break-even" : `${net > 0 ? "+" : "−"}${money(Math.abs(s.net))}`;
  const kpis = [["Total cost", money(s.spent)], ["Income", s.income ? money(s.income) : "None"], ...(s.income ? [["Net result", netTxt, net > 0 ? "pos" : net < 0 ? "neg" : ""]] : []),
    ...(s.perHead ? [["Cost per participant", money(s.perHead)]] : []), ...(s.budget != null ? [["Budget", money(s.budget)]] : [])].slice(0, 4);
  const meter = (label, fill, cls, cap, foot = "") => `<div class="fin-m"><div class="fin-m-h"><span>${label}</span><b>${cap}</b></div><div class="fin-track"><i class="${cls}" style="width:${Math.max(1, Math.min(100, fill))}%"></i></div>${foot}</div>`;
  const incSrc = s.incomeLines.length ? `<p class="fin-src">Source: ${s.incomeLines.map((c) => (s.incomeLines.length > 1 ? `${h(c.item)} ${money(c.amount)}` : h(c.item))).join(" · ")}</p>` : "";
  const meters = [cover != null ? meter("Income vs cost", cover * 100, "inc", `${money(s.income)} of ${money(s.spent)}`, incSrc) : "",
    s.budget ? meter("Spent vs budget", pct(s.spent, s.budget), s.vsBudget > 0.005 ? "over" : "bud", `${money(s.spent)} of ${money(s.budget)}`) : ""].join("");
  const shown = s.costs.length > 6 ? [...s.costs.slice(0, 5), { item: "Other costs", amount: s.costs.slice(5).reduce((t, c) => t + c.amount, 0) }] : s.costs;
  const split = shown.length ? `<div class="fin-split"><h4>Where the money went</h4>
      <div class="fin-stack" role="img" aria-label="${h(shown.map((c) => `${c.item} ${pct(c.amount, s.spent)}%`).join(", "))}">${shown.map((c, i) => `<i style="flex-grow:${c.amount};background:${SEG[i]}" title="${h(c.item)}: ${money(c.amount)}"></i>`).join("")}</div>
      <ul class="fin-legend">${shown.map((c, i) => `<li><span class="fin-dot" style="background:${SEG[i]}"></span><span class="fin-li">${h(c.item)}</span><span class="fin-pc">${pct(c.amount, s.spent) || "<1"}%</span><b>${money(c.amount)}</b></li>`).join("")}</ul></div>` : "";
  return `<section class="fin"><header class="fin-h"><span class="fin-eye">Finance</span><span class="fin-vs">${verdict}${budgetV}</span></header>
    <div class="fin-kpis">${kpis.map(([l, v, c]) => `<div><span>${l}</span><strong class="${c || ""}">${v}</strong></div>`).join("")}</div>
    ${meters ? `<div class="fin-meters">${meters}</div>` : ""}${split}
    ${s.notes ? `<p class="fin-note">${h(s.notes)}</p>` : ""}</section>`;
}

/** The short figure next to the event's name in the list. */
const chip = (s) => (s ? `<span class="fin-chip">${money(s.spent)}${s.vsBudget != null ? (s.vsBudget > 0.005 ? " · over budget" : " · within budget") : ""}</span>` : "");

/** The entry form. Empty lines are ignored; a few blank lines are always there to fill in. */
function formHtml(f, action, { back = "", submit = "Save finance" } = {}) {
  f = f || { costs: [], income: [] };
  const line = (kind, opts, x = {}) => `<div class="fin-row"><input class="inp" name="${kind}_item" list="fin-${kind}" maxlength="60" placeholder="${kind === "cost" ? "e.g. Transport" : "e.g. Sponsorship"}" value="${h(x.item || "")}">
    <input class="inp" name="${kind}_amt" inputmode="decimal" maxlength="14" placeholder="AED" value="${x.amount != null ? h(String(x.amount)) : ""}"></div>`;
  const block = (kind, title, lines, opts, blanks) => `<fieldset class="fin-set"><legend>${title}</legend>${lines.map((x) => line(kind, opts, x)).join("")}${Array.from({ length: blanks }, () => line(kind, opts)).join("")}
    <button type="button" class="btn tblbtn" data-fin-add="${kind}">+ Add a line</button></fieldset>`;
  return `<form class="form fin-form" method="post" action="${h(action)}">${back ? `<input type="hidden" name="back" value="${h(back)}">` : ""}
    <datalist id="fin-cost">${COSTS.map((c) => `<option value="${h(c)}">`).join("")}</datalist><datalist id="fin-income">${INCOME.map((c) => `<option value="${h(c)}">`).join("")}</datalist>
    <label>Budget (AED)<input class="inp" name="budget" inputmode="decimal" maxlength="14" value="${f.budget != null ? h(String(+f.budget)) : ""}" style="max-width:180px"></label>
    ${block("cost", "Costs", f.costs || [], COSTS, (f.costs || []).length ? 1 : 4)}
    ${block("income", "Income <span class=\"hint\">(sponsorship, fees, in-kind)</span>", f.income || [], INCOME, (f.income || []).length ? 1 : 2)}
    <label>Notes <span class="hint">(optional: what was covered by partners, savings, anything management should know)</span><textarea name="notes" rows="2" maxlength="800">${h(f.notes || "")}</textarea></label>
    <div class="toolbar" style="margin:0"><button class="btn primary">${h(submit)}</button></div></form>`;
}

/** Save from a posted form. Returns the undo id, or null if the event doesn't exist. */
async function saveFinance(id, b, by) {
  const lines = (kind) => { const items = arr(b[kind + "_item"]), amts = arr(b[kind + "_amt"]);
    return items.map((it, i) => ({ item: R.clean(it).slice(0, 60), amount: amountOf(amts[i]) })).filter((x) => x.amount != null && x.amount > 0).map((x) => ({ item: x.item || "Other", amount: x.amount })).slice(0, 40); };
  const row = { budget: amountOf(b.budget), costs: lines("cost"), income: lines("income"), notes: String(b.notes || "").replace(/\r/g, "").trim().slice(0, 800) || null };
  const U = require("./undo");
  return tx(async (c) => {
    const a = (await c.query("SELECT id, title FROM activations WHERE id = $1", [id])).rows[0];
    if (!a) return null;
    const w = await U.watch(c, [["activation_finance", "activation_id = $1", [id]]]);
    const before = w[0].rows[0] || null;
    await c.query(`INSERT INTO activation_finance (activation_id, budget, costs, income, notes, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (activation_id) DO UPDATE SET budget = EXCLUDED.budget, costs = EXCLUDED.costs, income = EXCLUDED.income, notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [id, row.budget, JSON.stringify(row.costs), JSON.stringify(row.income), row.notes, by]);
    await audit(c, by, "activation.finance", "activation", String(id), before, row);
    return U.save(c, by, `Finance for “${a.title}”`, w);
  });
}


module.exports = function finance(app, { need, page, setFlash, actor, wrap, limit }) {
  const STAFF = need("admin", "coordinator");
  const back = (b, def) => { const x = String((b && b.back) || ""); return /^\/(report\/management|activations)[/?#]?/.test(x) && !x.startsWith("//") ? x : def; };

  // ----- the team: the activation page and the management report
  app.post("/activations/:id/finance", STAFF, wrap(async (req, res) => {
    const id = +req.params.id || 0, uid = await saveFinance(id, req.body || {}, actor(req));
    setFlash(req, uid ? "ok" : "err", uid ? "Finance saved. It shows on this event in the management report." : "Not found.", uid);
    res.redirect(303, back(req.body, `/activations/${id}#finance`));
  }));
  app.post("/report/finance/links", STAFF, wrap(async (req, res) => {
    const label = R.clean(req.body.label).slice(0, 60);
    if (label) {
      await pool.query("INSERT INTO report_links (token, label, kind, created_by) VALUES ($1, $2, 'finance', $3)", [crypto.randomBytes(12).toString("base64url"), label, actor(req)]);
      await audit(pool, actor(req), "reportlink.create", "report_link", label, null, { kind: "finance" });
      setFlash(req, "ok", `Finance link made for ${label}.`);
    }
    res.redirect("/report/management?fin=1#finlinks");
  }));
  app.post("/report/finance/links/:id", STAFF, wrap(async (req, res) => {
    await pool.query("UPDATE report_links SET active = $2 WHERE id = $1 AND kind = 'finance'", [+req.params.id || 0, req.body.active === "1"]);
    res.redirect("/report/management?fin=1#finlinks");
  }));

  // ----- Finance's link (no sign-in): the past events, each with its finance form
  const linkOf = async (t) => (await pool.query("SELECT * FROM report_links WHERE token = $1 AND active AND kind = 'finance'", [String(t || "").slice(0, 60)])).rows[0];
  const closed = (req, res) => res.status(404).send(page(req, "Event finances", `<section class="card"><h2>This link is switched off</h2><p class="lead">Please ask the WMF team for a new one.</p></section>`, { wide: false }));
  app.get("/fin/:token", limit("finlink", 150, 60 * 60e3), wrap(async (req, res) => {
    const l = await linkOf(req.params.token); if (!l) return closed(req, res);
    await pool.query("UPDATE report_links SET last_used = now() WHERE id = $1", [l.id]);
    const acts = (await pool.query(`SELECT id, title, month, event_date, participants, location FROM activations WHERE status = 'Completed'
      AND coalesce(event_date, month) >= (now() AT TIME ZONE 'Asia/Dubai')::date - interval '18 months' ORDER BY coalesce(event_date, month) DESC, id DESC`)).rows;
    const F = await loadFinance(acts.map((a) => a.id)), open = +req.query.act || 0, b = `/fin/${encodeURIComponent(l.token)}`;
    const filled = acts.filter((a) => summarise(F.get(a.id))).length;
    res.set("X-Robots-Tag", "noindex").send(page(req, "Event finances", `<section class="card"><div class="wc-eyebrow">WMN Moving FWD · for ${h(l.label)}</div><h2>Event finances</h2>
      <p class="lead">Add the budget, costs and income for each WMF event. They show on the event in the management report straight away.</p>
      <p class="hint">${filled} of ${acts.length} events filled in · amounts in AED</p></section>
      <section class="card"><div class="md-acts md-fold-list">${acts.map((a) => { const f = F.get(a.id), s = summarise(f, a.participants);
        return `<details class="md-ac" id="act-${a.id}" ${open === a.id ? "open" : ""}><summary><b>${h(a.title)}</b><span class="md-n">${h(a.event_date ? fmtDate(String(a.event_date).slice(0, 10)) : monLabel(String(a.month).slice(0, 7), true))}${a.participants ? ` · ${a.participants} participants` : ""} · ${s ? `<span class="badge good">Filled in</span> ${chip(s)}` : '<span class="badge">To fill in</span>'}</span></summary>
          <div class="md-acd">${s ? financeHtml(s) : ""}${formHtml(f, `${b}/act/${a.id}`)}</div></details>`; }).join("") || '<p class="muted">No past events yet.</p>'}</div></section>`, { wide: false }));
  }));
  app.post("/fin/:token/act/:id", limit("finlinkpost", 200, 60 * 60e3), wrap(async (req, res) => {
    const l = await linkOf(req.params.token); if (!l) return closed(req, res);
    const id = +req.params.id || 0, ok = await saveFinance(id, req.body || {}, "Finance link: " + l.label);
    setFlash(req, ok ? "ok" : "err", ok ? "Saved. Thank you!" : "Not found.");
    res.redirect(303, `/fin/${encodeURIComponent(l.token)}?act=${id}#act-${id}`);
  }));
};
Object.assign(module.exports, { loadFinance, summarise, financeHtml, formHtml, chip, money, saveFinance, COSTS, INCOME });
