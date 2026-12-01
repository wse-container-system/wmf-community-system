"use strict";
/**
 * Undo. Before a change, a route takes a snapshot of the rows it is about to touch (watch); after the change it saves
 * the snapshot (save) and passes the id to setFlash, which shows an Undo button next to the "Saved" / "Deleted" message.
 * Undoing removes rows the change added and puts every snapshot row back as it was. Staff can also undo from /undo
 * (their own changes of the last 24 hours, newest first).
 */
const { pool, tx, audit } = require("./db");
const { h, fmtTs } = require("./views");

const HOURS = 24;
const meta = new Map(); // table → { pk: [...], cols: Map(name → udt) }
async function tableMeta(c, table) {
  if (meta.has(table)) return meta.get(table);
  const cols = (await c.query(`SELECT column_name AS n, udt_name AS t FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [table])).rows;
  const pk = (await c.query(`SELECT a.attname AS n FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = $1::regclass AND i.indisprimary`, [table])).rows.map((r) => r.n);
  if (!cols.length || !pk.length) throw new Error("undo: no columns or primary key for " + table);
  const m = { pk, cols: new Map(cols.map((x) => [x.n, x.t])) };
  meta.set(table, m);
  return m;
}
// rows are kept as JSON: binary columns as base64 so photos survive the round trip
const toJson = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Buffer.isBuffer(v) ? { $b64: v.toString("base64") } : v]));
const fromJson = (v, t) => (v && v.$b64 ? Buffer.from(v.$b64, "base64") : v != null && (t === "json" || t === "jsonb") ? JSON.stringify(v) : v);

/**
 * Snapshot the rows a change will touch. Each target is [table, where, params], e.g. ["newsletters", "id = $1", [5]].
 * List parents before children (an activation before its partners), so they are put back in that order.
 */
async function watch(c, targets) {
  const out = [];
  for (const [table, where, params = []] of targets) {
    if (!/^[a-z_]+$/.test(table)) throw new Error("undo: bad table");
    await tableMeta(c, table);
    const rows = (await c.query(`SELECT * FROM ${table} WHERE ${where}`, params)).rows.map(toJson);
    out.push({ table, where, params, rows });
  }
  return out;
}
/** Save a snapshot taken with watch. Returns the id to pass to setFlash. */
async function save(c, actor, label, ops) {
  return (await c.query("INSERT INTO undo_log (actor, label, ops) VALUES ($1, $2, $3) RETURNING id", [actor, String(label).slice(0, 160), JSON.stringify(ops)])).rows[0].id;
}

/** Put the rows back. Returns an error message, or null when done. */
async function undo(c, id, who, isAdmin) {
  const u = (await c.query("SELECT * FROM undo_log WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!u) return "That change can't be found.";
  if (u.undone_at) return "That change was already undone.";
  if (u.actor !== who && !isAdmin) return "Only the person who made the change can undo it.";
  if (Date.now() - new Date(u.at).getTime() > HOURS * 3600e3) return `Changes can be undone for ${HOURS} hours. This one is older.`;
  // a later change to the same rows would be overwritten, so that one has to be undone first
  const later = (await c.query("SELECT id, label, ops FROM undo_log WHERE id > $1 AND undone_at IS NULL ORDER BY id", [id])).rows;
  const keyOf = (o) => o.table + "|" + o.where + "|" + JSON.stringify(o.params);
  const mine = new Set(u.ops.map(keyOf));
  const clash = later.find((l) => l.ops.some((o) => mine.has(keyOf(o))));
  if (clash) return `“${clash.label}” changed the same thing later. Undo that first.`;
  // 1. remove rows the change added (children first)
  for (const o of [...u.ops].reverse()) {
    const m = await tableMeta(c, o.table);
    const now = (await c.query(`SELECT ${m.pk.join(", ")} FROM ${o.table} WHERE ${o.where}`, o.params)).rows;
    const had = new Set(o.rows.map((r) => JSON.stringify(m.pk.map((k) => String(r[k])))));
    for (const r of now) {
      if (had.has(JSON.stringify(m.pk.map((k) => String(r[k]))))) continue;
      await c.query(`DELETE FROM ${o.table} WHERE ${m.pk.map((k, i) => `${k} = $${i + 1}`).join(" AND ")}`, m.pk.map((k) => r[k]));
    }
  }
  // 2. put the snapshot rows back as they were (parents first)
  for (const o of u.ops) {
    const m = await tableMeta(c, o.table);
    for (const r of o.rows) {
      const cols = Object.keys(r).filter((k) => m.cols.has(k));
      const upd = cols.filter((k) => !m.pk.includes(k));
      await c.query(`INSERT INTO ${o.table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => "$" + (i + 1)).join(", ")})
        ON CONFLICT (${m.pk.join(", ")}) DO ${upd.length ? "UPDATE SET " + upd.map((k) => `${k} = EXCLUDED.${k}`).join(", ") : "NOTHING"}`,
      cols.map((k) => fromJson(r[k], m.cols.get(k))));
    }
    // a serial id that was deleted and put back must not be handed out again
    if (m.pk.length === 1 && m.pk[0] === "id" && o.rows.length) {
      await c.query(`SELECT setval(pg_get_serial_sequence('${o.table}', 'id'), GREATEST((SELECT max(id) FROM ${o.table}), 1)) WHERE pg_get_serial_sequence('${o.table}', 'id') IS NOT NULL`);
    }
  }
  await c.query("UPDATE undo_log SET undone_at = now(), undone_by = $2 WHERE id = $1", [id, who]);
  await audit(c, who, "undo", "undo", String(id), null, { label: u.label });
  return null;
}

const safeBack = (b) => (typeof b === "string" && /^\/(?!\/)[\w\-/?=&.%+~]*$/.test(b) ? b : null);
/** The small form inside the flash message. */
const button = (id, back) => `<form method="post" action="/undo/${+id}" class="undo-form"><input type="hidden" name="back" value="${h(back || "")}"><button class="btn tblbtn undo-btn">↶ Undo</button></form>`;

function routes(app, { need, page, setFlash, actor, user, wrap }) {
  const STAFF = need("admin", "coordinator");
  app.get("/undo", STAFF, wrap(async (req, res) => {
    const admin = user(req).role === "admin";
    const list = (await pool.query(`SELECT id, actor, label, at, undone_at FROM undo_log WHERE at > now() - interval '${HOURS} hours' ${admin ? "" : "AND actor = $1"} ORDER BY id DESC LIMIT 40`, admin ? [] : [actor(req)])).rows;
    res.send(page(req, "Undo", `<section class="card"><h2>Undo a recent change</h2>
      <p class="lead">Your changes from the last ${HOURS} hours, newest first. Undo puts things back exactly as they were before.</p>
      <ul class="undo-list">${list.map((x) => `<li${x.undone_at ? ' class="done"' : ""}><div><b>${h(x.label)}</b><span class="muted">${fmtTs(x.at)}${admin && x.actor !== actor(req) ? " · " + h(x.actor) : ""}</span></div>
        ${x.undone_at ? '<span class="badge">Undone</span>' : button(x.id, "/undo")}</li>`).join("") || '<li class="muted">Nothing to undo yet.</li>'}</ul></section>`, { wide: false }));
  }));
  app.post("/undo/:id", STAFF, wrap(async (req, res) => {
    const err = await tx((c) => undo(c, +req.params.id || 0, actor(req), user(req).role === "admin"));
    setFlash(req, err ? "err" : "ok", err || "Undone. Everything is back as it was.");
    res.redirect(safeBack((req.body || {}).back) || "/undo");
  }));
}

module.exports = { watch, save, undo, routes, button, HOURS };
