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

/** How the event's money shows in the management report (inside the event). */
function financeHtml(s) {
  if (!s) return "";
  const pctB = s.budget ? Math.min(100, Math.round((s.spent / s.budget) * 100)) : null;
  const badge = s.vsBudget == null ? "" : s.vsBudget > 0.005 ? `<span class="badge bad">Over budget by ${Math.round(s.vsBudget * 100)}%</span>` : `<span class="badge good">Within budget${s.vsBudget < -0.005 ? ` · ${Math.round(-s.vsBudget * 100)}% under` : ""}</span>`;
  const max = s.costs[0] ? s.costs[0].amount : 0;
  return `<div class="fin"><div class="fin-h"><b>Finance</b>${badge}</div>
    <div class="fin-stats"><div><span>Budget</span><strong>${money(s.budget)}</strong></div><div><span>Spent</span><strong>${money(s.spent)}</strong></div>
      <div><span>Income</span><strong>${money(s.income)}</strong></div><div><span>${s.net >= 0 ? "Net" : "Net cost"}</span><strong class="${s.net >= 0 ? "fin-pos" : ""}">${money(Math.abs(s.net))}</strong></div></div>
    ${pctB != null ? `<div class="fin-bar" title="${pctB}% of the budget spent"><i style="width:${pctB}%" class="${s.vsBudget > 0.005 ? "over" : ""}"></i></div><p class="hint fin-cap">${money(s.spent)} of ${money(s.budget)} budget${s.perHead ? ` · ${money(s.perHead)} per participant` : ""}</p>`
      : s.perHead ? `<p class="hint fin-cap">${money(s.perHead)} per participant</p>` : ""}
    ${s.costs.length ? `<div class="fin-lines">${s.costs.slice(0, 6).map((c) => `<div class="fin-l"><span>${h(c.item)}</span><em><i style="width:${max ? Math.max(3, Math.round((c.amount / max) * 100)) : 0}%"></i></em><b>${money(c.amount)}</b></div>`).join("")}</div>` : ""}
    ${s.incomeLines.length ? `<p class="hint fin-cap" style="margin-top:6px">Income: ${s.incomeLines.map((c) => `${h(c.item)} ${money(c.amount)}`).join(" · ")}</p>` : ""}
    ${s.notes ? `<p class="fin-note">${h(s.notes)}</p>` : ""}</div>`;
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
