"use strict";
/**
 * Mystery box guessing game. Before a ride, riders open /mystery-box (QR on the manage page), type their name, mobile
 * and what they think is in the box. After the ride staff type what was inside and press Reveal: guesses that match
 * are marked as winners (staff can change that with the Winner buttons), the public page then shows the answer and the
 * winner(s), and each winner gets a ready-written WhatsApp message from the manage page. One guess per mobile per box:
 * sending again changes the guess. Each change on the manage page can be undone (src/undo.js).
 */
const crypto = require("crypto");
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const U = require("./undo");
const { h, fmtDate, fmtTs } = require("./views");


const COOKIE = "mb_me";
const SECRET = process.env.SESSION_SECRET || "dev-only-secret";
const sig = (v) => crypto.createHmac("sha256", SECRET).update("mb|" + v).digest("base64url").slice(0, 16);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "A Bike Helmet!" → "bike helmet" (lower case, no punctuation, no little words), for matching a guess to the answer. */
const SMALL = new Set(["a", "an", "the", "some", "of", "and", "set", "pair", "with", "it", "is", "its", "my", "guess"]);
const words = (s) => R.clean(s).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
  .filter((w) => w && !SMALL.has(w)).map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
/** A guess matches when every word of the answer is in it, or every word of the guess is in the answer. */
function matches(guess, answer) {
  const g = words(guess), a = words(answer);
  if (!g.length || !a.length) return false;
  const gs = new Set(g), as = new Set(a);
  return a.every((w) => gs.has(w)) || g.every((w) => as.has(w));
}
/** Some word in common (shown as "close" to help staff pick when nobody got it exactly). */
const close = (guess, answer) => { const a = new Set(words(answer)); return words(guess).some((w) => w.length > 2 && a.has(w)); };

const waLink = (mobile, text) => `https://wa.me/${R.normPhone(mobile)}?text=${encodeURIComponent(text)}`;
const winText = (g, box) => `Hi ${R.clean(g.name).split(" ")[0]}! 🎁 You guessed the WMF mystery box${box.answer ? `: it was ${box.answer}` : ""}. You're our winner! 🎉 Reply to this message and we'll arrange your prize.`;

/** The box riders see: the newest one. */
async function currentBox(c = pool) {
  return (await c.query("SELECT *, box_date::text AS d FROM mystery_boxes ORDER BY id DESC LIMIT 1")).rows[0] || null;
}
async function guessesOf(id, c = pool) {
  return (await c.query("SELECT * FROM mystery_guesses WHERE box_id = $1 ORDER BY created_at, id", [id])).rows;
}
function readMe(req) {
  const raw = String(req.get("cookie") || "").split(/;\s*/).find((x) => x.startsWith(COOKIE + "="));
  if (!raw) return null;
  const v = decodeURIComponent(raw.slice(COOKIE.length + 1)), i = v.lastIndexOf(".");
  if (i < 0 || sig(v.slice(0, i)) !== v.slice(i + 1)) return null;
  const [box, id] = v.slice(0, i).split(":").map(Number);
  return box && id ? { box, id } : null;
}

module.exports = function mysteryBox(app, { need, page, actor, wrap, limit, qrPng, qrDataUrl, setFlash }) {
  const STAFF = need("admin", "coordinator");
  const link = (req) => `${req.protocol}://${req.get("host")}/mystery-box`;
  const pub = (req, title, body) => page(req, title, body, { wide: false });
  const when = (b) => (b.d ? fmtDate(b.d).replace(/ 20\d\d$/, "") : "");

  // ---------- public: make a guess ----------
  app.get("/mystery-box", wrap(async (req, res) => {
    const box = await currentBox();
    if (!box) return res.send(pub(req, "Mystery box", `<section class="card"><h2>No mystery box right now</h2><p class="lead">Check back on the next ride.</p></section>`));
    const me = readMe(req);
    const mine = me && me.box === box.id ? (await pool.query("SELECT * FROM mystery_guesses WHERE id = $1 AND box_id = $2", [me.id, box.id])).rows[0] : null;
    const q = req.query;
    const err = q.err === "name" ? "Please add your name." : q.err === "mobile" ? "Please add your mobile number, so we can reach you if you win." : q.err === "guess" ? "Please type your guess." : "";
    const hero = (title, sub) => `<section class="rif-hero mb-hero"><p class="rif-kicker">WMN Moving FWD${box.d ? " · " + h(when(box)) : ""}</p>
      <div class="mb-box" aria-hidden="true">🎁</div><h2>${title}</h2>${sub ? `<p class="rif-sub">${sub}</p>` : ""}</section>`;
    if (box.revealed_at) {
      const winners = (await guessesOf(box.id)).filter((g) => g.winner);
      return res.send(pub(req, "Mystery box", `<div class="rif mb">
        ${hero("It was…", "")}
        <section class="card mb-answer"><p class="mb-label">Inside the mystery box</p><p class="mb-big">${h(box.answer)}</p>
          ${winners.length ? `<p class="mb-label">${winners.length === 1 ? "Our winner" : "Our winners"}</p><ul class="mb-winners">${winners.map((g) => `<li>🏆 ${h(g.name)}</li>`).join("")}</ul>`
            : `<p class="muted">The winner will be announced shortly.</p>`}
          ${mine ? `<p class="mb-mine">${mine.winner ? "🎉 That's you! We'll message you on WhatsApp." : `Your guess: <b>${h(mine.guess)}</b>. Thanks for playing!`}</p>` : ""}</section></div>`));
    }
    if (!box.open) {
      return res.send(pub(req, "Mystery box", `<div class="rif mb">${hero("Guessing is closed", "The box is opened after the ride. Stay for the reveal!")}
        ${mine ? `<section class="card"><p class="mb-mine" style="margin:0">Your guess: <b>${h(mine.guess)}</b></p></section>` : ""}</div>`));
    }
    const done = q.done && mine;
    res.send(pub(req, "Mystery box", `<div class="rif mb">
      ${hero("What's in the mystery box?", "Make your guess before the ride. We open the box after the ride and announce the winner.")}
      ${done ? `<section class="card mb-done" role="status"><p class="mb-big">Your guess is in! ✅</p><p style="margin:0">${h(mine.name)}, you guessed <b>${h(mine.guess)}</b>.<br>Come back after the ride for the reveal.</p></section>` : ""}
      <section class="card">
        ${mine && !done ? `<p class="mb-mine" style="margin-top:0">Your guess so far: <b>${h(mine.guess)}</b>. Send a new one to change it.</p>` : ""}
        ${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}
        <form class="form" method="post" action="/mystery-box">
          <label>Your guess<input name="guess" required maxlength="140" placeholder="I think it's…" value="${h(mine && !done ? "" : q.g || "")}" autocomplete="off"></label>
          <label>Your name<input name="name" required maxlength="120" value="${h(mine ? mine.name : q.n || "")}" autocomplete="name"></label>
          <label>Mobile <span class="hint">(WhatsApp, so we can tell you if you win)</span><input name="mobile" required maxlength="30" inputmode="tel" autocomplete="tel" value="${h(mine ? mine.mobile : q.m || "")}"></label>
          <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-5000px" aria-hidden="true">
          <button class="btn primary big">${mine ? "Change my guess" : "Send my guess"}</button>
          <span class="rif-note">One guess per person. Sending again changes your guess.</span>
        </form></section></div>`));
  }));

  app.post("/mystery-box", limit("mysterybox", 20, 60 * 60e3), wrap(async (req, res) => {
    const b = req.body || {};
    if (b.website) return res.redirect("/mystery-box");
    const name = R.clean(b.name).slice(0, 120), mobile = R.clean(b.mobile).slice(0, 30), guess = R.clean(b.guess).slice(0, 140);
    const back = (e) => res.redirect("/mystery-box?" + new URLSearchParams({ err: e, n: name, m: mobile, g: guess }));
    if (!guess) return back("guess");
    if (!name) return back("name");
    const key = R.normPhone(mobile);
    if (key.length < 8) return back("mobile");
    const box = await currentBox();
    if (!box || !box.open || box.revealed_at) return res.redirect("/mystery-box");
    const id = (await pool.query(`INSERT INTO mystery_guesses (box_id, name, mobile, mobile_key, guess) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (box_id, mobile_key) DO UPDATE SET name = EXCLUDED.name, mobile = EXCLUDED.mobile, guess = EXCLUDED.guess, updated_at = now() RETURNING id`,
    [box.id, name, mobile, key, guess])).rows[0].id;
    const v = `${box.id}:${id}`;
    res.cookie(COOKIE, v + "." + sig(v), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 30 * 864e5, path: "/" });
    res.redirect("/mystery-box?done=1");
  }));

  // ---------- staff: QR, guesses, reveal, winners ----------
  const pickBox = async (id) => (id ? (await pool.query("SELECT *, box_date::text AS d FROM mystery_boxes WHERE id = $1", [+id || 0])).rows[0] : null) || currentBox();
  const manageUrl = (id) => "/mystery-box/manage" + (id ? "?box=" + id : "");

  app.get("/mystery-box/qr.png", STAFF, wrap(async (req, res) => {
    res.type("png").set("Content-Disposition", 'attachment; filename="mystery-box-QR.png"').send(await qrPng(link(req)));
  }));

  app.get("/mystery-box/manage", STAFF, wrap(async (req, res) => {
    const box = await pickBox(req.query.box);
    const all = (await pool.query("SELECT id, title, box_date::text AS d, (SELECT count(*) FROM mystery_guesses g WHERE g.box_id = b.id)::int AS n FROM mystery_boxes b ORDER BY id DESC")).rows;
    const newForm = `<details class="mb-new"${box ? "" : " open"}><summary class="btn">New mystery box</summary>
      <form class="form" method="post" action="/mystery-box/new" style="margin-top:10px"><div class="row2">
        <label>Name<input name="title" required maxlength="80" value="Mystery box"></label>
        <label>Ride date<input type="date" name="d" value="${h(R.todayLocal())}"></label></div>
        <button class="btn primary">Start it</button> <span class="hint">Riders then see this box and its guesses start empty.</span></form></details>`;
    if (!box) return res.send(page(req, "Mystery box", `<section class="card"><h2>Mystery box</h2><p class="lead">No mystery box yet.</p>${newForm}</section>`, { active: "/activities" }));
    const gs = await guessesOf(box.id);
    const url = link(req), img = await qrDataUrl(url);
    const rank = (g) => (g.winner ? 0 : box.answer && matches(g.guess, box.answer) ? 1 : box.answer && close(g.guess, box.answer) ? 2 : 3);
    const list = box.answer ? [...gs].sort((a, b) => rank(a) - rank(b)) : gs;
    const winners = gs.filter((g) => g.winner);
    const status = box.revealed_at ? `<span class="status-chip st-Approved">Revealed</span>` : box.open ? `<span class="status-chip st-Scheduled">Open for guesses</span>` : `<span class="status-chip st-Cancelled">Guessing closed</span>`;
    const post = (action, label, cls = "btn", extra = "") => `<form method="post" action="/mystery-box/${box.id}/${action}" style="margin:0;display:inline">${extra}<button class="${cls}">${label}</button></form>`;
    const row = (g) => {
      const tag = g.winner ? `<span class="status-chip st-Approved">🏆 Winner</span>` : box.answer && matches(g.guess, box.answer) ? `<span class="status-chip st-Scheduled">Match</span>` : box.answer && close(g.guess, box.answer) ? `<span class="status-chip">Close</span>` : "";
      return `<li class="mb-row${g.winner ? " win" : ""}"><div class="mb-who"><b>${h(g.name)}</b> <a class="muted" href="tel:${h(g.mobile)}">${h(g.mobile)}</a></div>
        <div class="mb-guess">“${h(g.guess)}” ${tag}</div>
        <div class="mb-acts">${g.winner ? `<a class="btn primary tblbtn" href="${h(waLink(g.mobile, winText(g, box)))}" target="_blank" rel="noopener">WhatsApp</a>` : ""}
          ${post(`guess/${g.id}/winner`, g.winner ? "Not winner" : "Winner", "btn tblbtn", `<input type="hidden" name="on" value="${g.winner ? "" : "1"}">`)}
          ${post(`guess/${g.id}/remove`, "Remove", "btn ghost tblbtn")}</div>
        <div class="muted mb-ts">${h(fmtTs(g.updated_at || g.created_at))}</div></li>`;
    };
    res.send(page(req, "Mystery box", `<div class="mb-manage">
      <section class="card"><div class="mb-head"><div><h2 style="margin:0">${h(box.title)}</h2><p class="muted" style="margin:4px 0 0">${box.d ? h(fmtDate(box.d)) + " · " : ""}${gs.length} guess${gs.length === 1 ? "" : "es"} ${status}</p></div>
        ${all.length > 1 ? `<form method="get" action="/mystery-box/manage" class="mb-pick"><select name="box" aria-label="Choose a box">${all.map((b) => `<option value="${b.id}" ${b.id === box.id ? "selected" : ""}>${h(b.title)}${b.d ? " · " + h(fmtDate(b.d)) : ""} (${b.n})</option>`).join("")}</select><button class="btn">Open</button></form>` : ""}</div>
        <div class="mb-qr"><img src="${img}" alt="QR code to the guessing page" width="180" height="180">
          <div><p style="margin:0 0 6px">Riders scan this before the ride, or open:</p><p style="margin:0 0 10px"><a href="/mystery-box" target="_blank">${h(url)}</a></p>
          <div class="toolbar" style="margin:0"><a class="btn" href="/mystery-box/qr.png">Download QR</a><button class="btn" type="button" data-copy="${h(url)}">Copy link</button>
          ${box.revealed_at ? "" : box.open ? post("open", "Close guessing", "btn", '<input type="hidden" name="on" value="">') : post("open", "Reopen guessing", "btn", '<input type="hidden" name="on" value="1">')}</div></div></div></section>

      <section class="card"><h2>${box.revealed_at ? "Revealed" : "Reveal after the ride"}</h2>
        ${box.revealed_at ? `<p class="lead" style="margin-bottom:6px">Inside: <b>${h(box.answer)}</b></p>
          <p style="margin:0 0 10px">${winners.length ? `${winners.length === 1 ? "Winner" : "Winners"}: <b>${winners.map((g) => h(g.name)).join(", ")}</b>. Tap WhatsApp next to a winner to message them.` : "No winner marked yet: tap Winner on the closest guess below."}</p>
          <div class="toolbar" style="margin:0"><a class="btn primary" href="/mystery-box" target="_blank">Show the reveal page</a>${post("unreveal", "Take the reveal back", "btn ghost")}</div>`
          : `<form class="form" method="post" action="/mystery-box/${box.id}/reveal"><label>What was in the box?<input name="answer" required maxlength="140" placeholder="e.g. Bike helmet"></label>
            <button class="btn primary big">Reveal</button> <span class="hint">Guessing closes, matching guesses are marked as winners, and the page riders have open shows the answer and the winner.</span></form>`}</section>

      <section class="card"><h2>Guesses</h2>
        ${list.length ? `<ul class="mb-list">${list.map(row).join("")}</ul>` : `<p class="muted">No guesses yet. Share the QR code before the ride.</p>`}</section>
      <section class="card"><form class="form" method="post" action="/mystery-box/${box.id}/edit"><div class="row2">
        <label>Name<input name="title" required maxlength="80" value="${h(box.title)}"></label><label>Ride date<input type="date" name="d" value="${h(box.d || "")}"></label></div>
        <button class="btn">Save</button></form><div style="margin-top:12px">${newForm}</div></section></div>`, { active: "/activities" }));
  }));

  const boxOr404 = async (req, res) => {
    const b = (await pool.query("SELECT * FROM mystery_boxes WHERE id = $1", [+req.params.id || 0])).rows[0];
    if (!b) res.status(404).send("Not found");
    return b;
  };
  const W = (id) => ["mystery_boxes", "id = $1", [id]];
  const WG = (id) => ["mystery_guesses", "box_id = $1", [id]];

  app.post("/mystery-box/new", STAFF, wrap(async (req, res) => {
    const title = R.clean(req.body.title).slice(0, 80) || "Mystery box", d = DATE_RE.test(req.body.d || "") ? req.body.d : null;
    const id = await tx(async (c) => {
      const nid = (await c.query("INSERT INTO mystery_boxes (title, box_date, created_by) VALUES ($1,$2,$3) RETURNING id", [title, d, actor(req)])).rows[0].id;
      await audit(c, actor(req), "mysterybox.create", "mystery_box", String(nid), null, { title, d });
      return nid;
    });
    setFlash(req, "ok", `${title} started. Riders now see this box.`);
    res.redirect(manageUrl(id));
  }));

  app.post("/mystery-box/:id/edit", STAFF, wrap(async (req, res) => {
    const b = await boxOr404(req, res); if (!b) return;
    const title = R.clean(req.body.title).slice(0, 80) || b.title, d = DATE_RE.test(req.body.d || "") ? req.body.d : null;
    const undoId = await tx(async (c) => {
      const w = await U.watch(c, [W(b.id)]);
      await c.query("UPDATE mystery_boxes SET title = $2, box_date = $3 WHERE id = $1", [b.id, title, d]);
      return U.save(c, actor(req), `Mystery box renamed to ${title}`, w);
    });
    setFlash(req, "ok", "Saved.", undoId);
    res.redirect(manageUrl(b.id));
  }));

  app.post("/mystery-box/:id/open", STAFF, wrap(async (req, res) => {
    const b = await boxOr404(req, res); if (!b) return;
    const on = !!req.body.on;
    const undoId = await tx(async (c) => {
      const w = await U.watch(c, [W(b.id)]);
      await c.query("UPDATE mystery_boxes SET open = $2 WHERE id = $1", [b.id, on]);
      return U.save(c, actor(req), `Mystery box guessing ${on ? "reopened" : "closed"}`, w);
    });
    setFlash(req, "ok", on ? "Guessing is open again." : "Guessing is closed. Riders see “Stay for the reveal”.", undoId);
    res.redirect(manageUrl(b.id));
  }));

  app.post("/mystery-box/:id/reveal", STAFF, wrap(async (req, res) => {
    const b = await boxOr404(req, res); if (!b) return;
    const answer = R.clean(req.body.answer).slice(0, 140);
    if (!answer) { setFlash(req, "err", "Type what was in the box."); return res.redirect(manageUrl(b.id)); }
    let n = 0, picked = false;
    const undoId = await tx(async (c) => {
      const w = await U.watch(c, [W(b.id), WG(b.id)]);
      await c.query("UPDATE mystery_boxes SET answer = $2, revealed_at = now(), open = FALSE WHERE id = $1", [b.id, answer]);
      const gs = await guessesOf(b.id, c);
      picked = gs.some((g) => g.winner);
      if (!picked) {
        const ids = gs.filter((g) => matches(g.guess, answer)).map((g) => g.id);
        n = ids.length;
        if (n) await c.query("UPDATE mystery_guesses SET winner = TRUE WHERE id = ANY($1)", [ids]);
      }
      await audit(c, actor(req), "mysterybox.reveal", "mystery_box", String(b.id), null, { answer, matched: n });
      return U.save(c, actor(req), `Mystery box revealed: ${answer}`, w);
    });
    setFlash(req, "ok", picked ? `Revealed: ${answer}. Your chosen winner stays.`
      : n ? `Revealed: ${answer}. ${n} guess${n === 1 ? "" : "es"} matched and ${n === 1 ? "is" : "are"} marked as winner. Change it with the Winner buttons.`
        : `Revealed: ${answer}. Nobody got it exactly: tap Winner on the closest guess.`, undoId);
    res.redirect(manageUrl(b.id));
  }));

  app.post("/mystery-box/:id/unreveal", STAFF, wrap(async (req, res) => {
    const b = await boxOr404(req, res); if (!b) return;
    const undoId = await tx(async (c) => {
      const w = await U.watch(c, [W(b.id)]);
      await c.query("UPDATE mystery_boxes SET revealed_at = NULL WHERE id = $1", [b.id]);
      return U.save(c, actor(req), "Mystery box reveal taken back", w);
    });
    setFlash(req, "ok", "The reveal is hidden again. Guessing stays closed until you reopen it.", undoId);
    res.redirect(manageUrl(b.id));
  }));

  app.post("/mystery-box/:id/guess/:gid/:what(winner|remove)", STAFF, wrap(async (req, res) => {
    const b = await boxOr404(req, res); if (!b) return;
    const g = (await pool.query("SELECT * FROM mystery_guesses WHERE id = $1 AND box_id = $2", [+req.params.gid || 0, b.id])).rows[0];
    if (!g) { setFlash(req, "err", "That guess was already removed."); return res.redirect(manageUrl(b.id)); }
    const remove = req.params.what === "remove", on = !!req.body.on;
    const undoId = await tx(async (c) => {
      const w = await U.watch(c, [["mystery_guesses", "id = $1", [g.id]]]);
      if (remove) await c.query("DELETE FROM mystery_guesses WHERE id = $1", [g.id]);
      else await c.query("UPDATE mystery_guesses SET winner = $2 WHERE id = $1", [g.id, on]);
      await audit(c, actor(req), remove ? "mysterybox.guess.remove" : "mysterybox.guess.winner", "mystery_guess", String(g.id), g, remove ? null : { winner: on });
      return U.save(c, actor(req), remove ? `Mystery box guess by ${g.name} removed` : `${g.name} ${on ? "marked" : "no longer"} mystery box winner`, w);
    });
    setFlash(req, "ok", remove ? `Removed ${g.name}'s guess.` : on ? `${g.name} is a winner. Tap WhatsApp to message them.` : `${g.name} is no longer a winner.`, undoId);
    res.redirect(manageUrl(b.id));
  }));
};
module.exports.matches = matches;
