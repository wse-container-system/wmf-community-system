"use strict";
const U = require("./undo");
/** Corporate Cycling Programme pages: dashboard, attendance, events, participants, QR check-in, scanner, reports and exports. */
const multer = require("multer");
const crypto = require("crypto");
const QRCode = require("qrcode");
const { pool, tx, audit } = require("./db");
const R = require("./rules");
const C = require("./corpdata");
const SD = require("./scanned");
const { h, fmtDate, monLabel, nf, tile, table, raw, STAFF, ALL, detailTiles, mini } = require("./views");
const { columns, hbars } = require("./charts");
const D = require("./corpdash");
const { addMonths, addDays } = require("./engine").helpers;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
const previews = new Map();
const pct = (r) => (r == null ? "—" : Math.round(r * 100) + "%");
const opt = (v, label, cur) => `<option value="${h(v)}" ${String(cur) === String(v) ? "selected" : ""}>${h(label)}</option>`;
const coChip = (co) => `<span class="co" style="--co:${h(co.color || "var(--accent)")}">${h(co.name)}</span>`;
const stChip = (s) => `<span class="status-chip st-${h(String(s).split(/[ /]/)[0])}">${h(s)}</span>`;
const label = (s, co) => `${C.sessionName(s, co)}${s.start_time ? " · " + s.start_time : ""}`;
// tap-to-call / WhatsApp for a phone on file (staff pages only)
const telActs = (num, wa = true) => { const d = R.normPhone(num); return d.length >= 7 ? `<a class="btn tblbtn" href="tel:+${h(d)}">Call</a>${wa ? `<a class="btn tblbtn" href="https://wa.me/${h(d)}" target="_blank" rel="noopener">WhatsApp</a>` : ""}` : ""; };
const saddle = (v) => { const n = Math.round(parseFloat(String(v == null ? "" : v).replace(",", ".")) * 2) / 2; return n >= 40 && n <= 110 ? n : null; };
const hasEm = (p) => !!(R.clean(p.emergency_contact_name) || R.clean(p.emergency_contact_phone));
const sessLink = (s, co) => `<a href="/corporate/session/${s.id}">${h(C.sessionName(s, co))}</a>`;

module.exports = function corporate(app, { need, page, setFlash, actor, user, wrap, limit }) {
  const S = need(...STAFF), A = need("admin"), V = need(...ALL);
  const qrUrl = (req, co) => `${req.protocol}://${req.get("host")}/c/${co.checkin_token}`;
  const MAIL = require("./mailer");

  // ----- personal QR link for a participant: /cq/AURORA-0012.<signature> (can't be guessed, shows only that person's code)
  const cqSig = C.cqSig;
  const cqLink = (req, pid) => `${req.protocol}://${req.get("host")}${C.cqPath(pid)}`;
  app.get("/cq/:code", wrap(async (req, res) => {
    const m = /^([A-Z0-9]{2,12}-\d{4})\.([A-Za-z0-9_-]{12})$/.exec(req.params.code || "");
    const ok = m && crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(cqSig(m[1])));
    const p = ok ? (await pool.query("SELECT pid, full_name, company FROM corp_participants WHERE pid = $1", [m[1]])).rows[0] : null;
    if (!p) return res.status(404).send(page(req, "QR code", `<section class="card"><h2>This link doesn't work</h2><p class="lead">Ask the programme team to send it again.</p></section>`, { wide: false }));
    const co = (await C.companies(pool, { all: true })).find((x) => x.code === p.company) || { name: p.company };
    const img = await QRCode.toDataURL(C.pidQr(p.pid), { errorCorrectionLevel: "M", margin: 2, width: 480 });
    res.set("Cache-Control", "no-store").send(page(req, "My QR code", `<section class="card" style="display:grid;gap:12px;text-align:center">
      <h2>Hi ${h(String(p.full_name || "").split(" ")[0])}!</h2><p class="lead" style="margin:0 auto">This is your personal QR code for the ${h(co.name)} cycling programme. Show it to the ride lead at every session.</p>
      <div class="qrbox"><img src="${img}" alt="Your QR code"><span class="id">${h(p.pid)}</span></div>
      <a class="btn primary big" href="${img}" download="${h(p.pid)}-QR.png" style="justify-content:center">Download my QR code</a>
      <p class="muted" style="margin:0">Tip: take a screenshot too. Your ID is ${h(p.pid)}.</p></section>`, { wide: false }));
  }));
  /** The email with someone's personal QR code. */
  function qrMail(req, p, co) {
    const first = String(p.full_name || "").split(" ")[0], link = cqLink(req, p.pid);
    const subject = `Your personal QR code: ${co.name} cycling programme`;
    const text = `Hi ${first},\n\nWelcome to the ${co.name} cycling programme. Here is your personal QR code:\n\n\n\nPlease save it (a screenshot works) and show it to the ride lead at every session. Your ID is ${p.pid}.\n\nYou can also open it on your phone:\n${link}\n\nSee you on the ride!\nCycling Development team`;
    return { subject, text, link };
  }
  /** Send by email when sending is set up; returns false when it isn't (the caller opens an email draft instead). */
  async function sendQr(req, p, co, c = pool) {
    if (!MAIL.configured() || !p.email) return false;
    const m = qrMail(req, p, co), png = await QRCode.toBuffer(C.pidQr(p.pid), { errorCorrectionLevel: "M", margin: 2, width: 480 });
    const html = `<p>${h(m.text.split("\n\n")[0])}</p><p>Welcome to the ${h(co.name)} cycling programme. Here is your personal QR code:</p>
      <p><img src="cid:qr" alt="Your QR code" width="240" height="240"><br><b>${h(p.pid)}</b></p><p><a href="${h(m.link)}">Open it on your phone</a></p>
      <p>Please save it (a screenshot works) and show it to the ride lead at every session.</p><p>See you on the ride!<br>Cycling Development team</p>`;
    await MAIL.send({ to: p.email, subject: m.subject, text: m.text, html, attachments: [{ filename: `${p.pid}-QR.png`, content: png, cid: "qr" }] });
    await c.query("UPDATE corp_participants SET qr_sent_at = now() WHERE id = $1", [p.id]);
    return true;
  }
  // a ready-written email in Outlook on the web (works without a mail app on the computer and without IT set-up)
  const draftUrl = (req, p, co) => { const m = qrMail(req, p, co); return `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(p.email)}&subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.text)}`; };
  /** The send button for one person (list and participant page). */
  const qrBtn = (p, back) => !p.email ? '<span class="muted">add email first</span>'
    : MAIL.configured() ? `<form method="post" action="/corporate/participants/${encodeURIComponent(p.pid)}/sendqr" style="display:inline"><input type="hidden" name="back" value="${h(back)}"><button class="btn tblbtn">${p.qr_sent_at ? "Send again" : "Send QR"}</button></form>`
    : `<a class="btn tblbtn" href="/corporate/participants/${encodeURIComponent(p.pid)}/emailqr" target="_blank" rel="noopener" data-qr-copy="/corporate/participants/${encodeURIComponent(p.pid)}/qr.png" title="Copies the QR picture and opens a ready-written email in Outlook: paste the picture in with Ctrl+V">${p.qr_sent_at ? "Draft again" : "Draft email"}</a>`;

  // company in the query, limited to what this user may see
  async function scope(req) {
    const list = await C.companiesFor(user(req));
    const pick = list.find((x) => x.code === req.query.company);
    return { list, sel: pick || null, codes: pick ? [pick.code] : list.map((x) => x.code), byCode: Object.fromEntries((await C.companies(pool, { all: true })).map((x) => [x.code, x])) };
  }
  function periodControls(per, extra = "", opts = {}) {
    const today = R.todayLocal(), y0 = 2025, ys = []; for (let y = +today.slice(0, 4); y >= y0; y--) ys.push(String(y));
    const quarters = []; for (const y of ys) for (let q = 4; q >= 1; q--) { const m = `${y}-${String(q * 3 - 2).padStart(2, "0")}`; if (m <= today.slice(0, 7)) quarters.push(`${y}-Q${q}`); }
    return `<form class="toolbar noprint" method="get">${extra}
      <label class="f"><span>Period</span><select name="period" class="inp" data-autosubmit>${[["ytd", "This year to date"], ["month", "Month"], ["quarter", "Quarter"], ["year", "Year"], ["all", "All time"], ["custom", "Date range"]].map(([v, l]) => opt(v, l, per.type)).join("")}</select></label>
      ${per.type === "month" ? `<label class="f"><span>Month</span><input class="inp" type="month" name="p" value="${h(per.p)}" max="${today.slice(0, 7)}"></label>` : ""}
      ${per.type === "quarter" ? `<label class="f"><span>Quarter</span><select class="inp" name="p" data-autosubmit>${quarters.map((q) => opt(q, q.replace("-", " "), per.p)).join("")}</select></label>` : ""}
      ${per.type === "year" ? `<label class="f"><span>Year</span><select class="inp" name="p" data-autosubmit>${ys.map((y) => opt(y, y, per.p)).join("")}</select></label>` : ""}
      ${per.type === "custom" ? `<label class="f"><span>From</span><input class="inp" type="date" name="from" value="${h(per.from)}"></label><label class="f"><span>To</span><input class="inp" type="date" name="to" value="${h(per.to)}"></label>` : ""}
      <button class="btn">Apply</button>${opts.after || ""}</form>`;
  }
  const companySelect = (sc, { all = true, name = "company", auto = true } = {}) => sc.list.length > 1 || !all
    ? `<label class="f"><span>Company</span><select name="${name}" class="inp" ${auto ? "data-autosubmit" : ""}>${all ? opt("", "All companies", sc.sel ? sc.sel.code : "") : ""}${sc.list.map((c) => opt(c.code, c.name, sc.sel ? sc.sel.code : "")).join("")}</select></label>`
    : `<input type="hidden" name="${name}" value="${h(sc.list[0] ? sc.list[0].code : "")}">`;
  const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== "")).toString();
  const perQs = (per) => ({ period: per.type, p: per.p, from: per.from, to: per.to });

  // ===================================================== dashboard
  app.get("/corporate", V, wrap(async (req, res) => {
    const u = user(req), sc = await scope(req), per = C.periodFromQuery(req.query);
    if (!sc.list.length) return res.send(page(req, "Corporate", `<section class="card"><h2>No corporate partners yet</h2></section>`, { active: "/corporate" }));
    // one company: its own dashboard (same format for every company; L'imad adds its own sections)
    const one = sc.sel || (sc.list.length === 1 ? sc.list[0] : null);
    if (one) {
      const extra = one.code === "LIMAD" ? await require("./limad").dashParts(u) : {};
      return res.send(page(req, `${one.name} dashboard`, await D.companyDashboard(req, { co: one, list: sc.list, u, query: req.query, ...extra }), { active: "/corporate" }));
    }
    const coTabs = D.companyTabs(sc.list, null);
    const st = await C.stats({ codes: sc.codes, start: per.start, end: per.end });
    const k = st.k, named = STAFF.includes(u.role);
    const multi = sc.codes.length > 1;
    const monthsIn = st.months;
    const chart = columns({ categories: monthsIn.map((m) => m.month), short: (m) => monLabel(m), label: "Attendance by month",
      series: multi ? sc.codes.map((code) => ({ name: sc.byCode[code].name, color: sc.byCode[code].color, values: monthsIn.map((m) => m.byCo[code]) }))
        : [{ name: "Rides", color: "var(--s1)", values: monthsIn.map((m) => m.rideAttendance) }, { name: "Other activities & events", color: "var(--s3)", values: monthsIn.map((m) => m.eventAttendance) }] });
    const coCards = st.byCompany.map((b) => { const co = sc.byCode[b.code]; return `<div class="co-card" style="--co:${h(co.color)}"><h3 class="cd-cardhead">${D.logo(co, "sm")}<span>${h(co.name)}</span></h3>
      <dl><dt>Rides held</dt><dd>${nf(b.sessions)}</dd><dt>Other activities & events</dt><dd>${nf(b.events)}</dd><dt>Total attendance</dt><dd>${nf(b.attendance)}</dd>
      <dt>Average riders per ride</dt><dd>${nf(b.avg, 1)}</dd><dt>People taking part</dt><dd>${nf(b.people)}</dd><dt>Active now (2+ in 90 days)</dt><dd>${nf(b.active)}</dd>
      <dt>Cancelled sessions</dt><dd>${nf(b.cancelled)}</dd><dt>Last session</dt><dd>${fmtDate(b.lastSession)}</dd></dl>
      <div class="toolbar" style="margin:4px 0 0"><a class="btn" href="/corporate?${qs({ company: b.code })}">Open dashboard</a><a class="btn ghost" href="/corporate/report?${qs({ company: b.code, ...perQs(per) })}">Report</a></div></div>`; }).join("");
    const todayIs = R.todayLocal();
    // coming up: the next planned sessions from each company's schedule, plus one-off sessions added by hand
    const occ = await C.occurrences(pool, sc.codes, todayIs, addDays(todayIs, 35));
    const extra = (await pool.query("SELECT * FROM corp_sessions WHERE company = ANY($1) AND session_date >= $2 ORDER BY session_date", [sc.codes, todayIs])).rows
      .filter((s) => !occ.some((o) => o.session && o.session.id === s.id));
    const upcoming = [...occ.map((o) => ({ d: o.date, company: o.sc.company, name: C.schedName(o.sc, sc.byCode[o.sc.company]) + (o.sc.start_time ? " · " + o.sc.start_time : ""), status: o.session ? o.session.status : "Scheduled", id: o.session && o.session.id })),
      ...extra.map((s) => ({ d: s.session_date, company: s.company, name: label(s, sc.byCode[s.company]), status: s.status, id: s.id }))].sort((a, b) => a.d.localeCompare(b.d)).slice(0, 10);
    // planned in the last 60 days but nothing recorded (not even a cancellation)
    const missed = (await C.occurrences(pool, sc.codes, addDays(todayIs, -60), addDays(todayIs, -1))).filter((o) => !o.session);
    const scheds = await C.schedules(pool, sc.codes);
    const rideDays = sc.list.filter((c) => sc.codes.includes(c.code)).map((c) => { const x = scheds.filter((y) => y.company === c.code); return `${c.name}: ${x.length ? x.map((y) => C.scheduleText(y).replace(/ of the month/, "")).join(", ") : c.ride_days}`; }).join(" · ");
    res.send(page(req, "Corporate dashboard", `${coTabs}
      <div class="card-head"><div><h2 style="font-size:22px">${sc.sel ? coChip(sc.sel) : "Corporate Cycling Programme"}</h2><p class="muted" style="margin:2px 0 0">${h(per.label)} · ${h(rideDays)}${named ? ` · <a href="/corporate/schedule">change schedule</a>` : ""}</p></div>
        <div class="toolbar noprint" style="margin:0">${named ? `<a class="btn" href="/corporate/attendance?${qs({ company: sc.sel && sc.sel.code })}">Take attendance</a><a class="btn" href="/corporate/qr">QR codes</a>` : ""}<a class="btn primary" href="/corporate/report?${qs({ company: sc.sel && sc.sel.code, ...perQs(per) })}">Report for management & sponsors</a></div></div>
      ${named ? await require("./whoscoming").strip(u) : ""}
      ${periodControls(per)}
      ${named && missed.length ? `<div class="alert warn"><span class="ic">!</span><span><b>${missed.length} planned session${missed.length > 1 ? "s have" : " has"} nothing recorded</b> (no scans and not marked cancelled): ${missed.slice(0, 5).map((o) => `${h(sc.byCode[o.sc.company].name)} ${h(C.schedName(o.sc, sc.byCode[o.sc.company]))} ${fmtDate(o.date)}`).join(" · ")}. Record them on the <a href="/corporate/schedule">Schedule</a> page (tick names or mark cancelled).</span></div>` : ""}
      ${named && st.needsAttendance.length ? `<div class="alert warn"><span class="ic">!</span><span><b>${st.needsAttendance.length} past session${st.needsAttendance.length > 1 ? "s have" : " has"} no attendance recorded.</b> ${st.needsAttendance.slice(0, 4).map((s) => `<a href="/corporate/session/${s.id}">${h(sc.byCode[s.company].name)} ${fmtDate(s.d)}</a>`).join(" · ")}</span></div>` : ""}
      ${(() => {
        const nm = (code) => h((sc.byCode[code] || {}).name || code);
        const att = (s) => s.attendance;
        const held = st.sessions.filter((s) => s.status === "Held" && s.d >= per.start && s.d <= per.end);
        const rides = held.filter((s) => s.kind === C.RIDE), other = held.filter((s) => s.kind !== C.RIDE);
        const coRows = (f) => st.byCompany.map((b) => [coChip(sc.byCode[b.code]), ...f(b)]);
        const sessRows = (list) => [...list].sort((a, b) => b.d.localeCompare(a.d)).map((s) => [fmtDate(s.d), nm(s.company), h(s.kind + (s.title ? " · " + s.title : "")), nf(att(s)), named ? `<a href="/corporate/session/${s.id}">Open</a>` : ""]);
        const ppl = [...st.participants.values()];
        const fresh = ppl.filter((p) => p.first && p.first >= per.start && p.first <= per.end).sort((a, b) => b.first.localeCompare(a.first));
        const namesNote = named ? "" : '<p class="hint">Names are visible to the WMF team only.</p>';
        return detailTiles([
          { label: "Total attendance", value: nf(k.attendance), note: "Rides, activities and events", detail: { title: "Attendance", html: mini(["Company", "Rides", "Other activities & events", "Total"], coRows((b) => [nf(b.rideAttendance), nf(b.attendance - b.rideAttendance), `<b>${nf(b.attendance)}</b>`]), { num: [1, 2, 3] })
            + `<h3>By month</h3>${mini(["Month", "Rides", "Other", "Total"], st.months.map((m) => [monLabel(m.month, true), nf(m.rideAttendance), nf(m.eventAttendance), `<b>${nf(m.rideAttendance + m.eventAttendance)}</b>`]), { num: [1, 2, 3] })}` } },
          { label: "Rides held", value: nf(k.rideSessions), note: k.cancelled ? `${k.cancelled} cancelled` : "None cancelled", detail: { title: "Every ride", html: mini(["Date", "Company", "Ride", "Attendance", ""], sessRows(rides), { num: [3], scroll: true })
            + (k.cancelled ? `<h3>Cancelled</h3>${mini(["Date", "Company", "Session", "Why"], st.sessions.filter((s) => s.status === "Cancelled" && s.d >= per.start && s.d <= per.end).map((s) => [fmtDate(s.d), nm(s.company), h(s.kind), h(s.remarks || "—")]))}` : "") } },
          { label: "Average riders per ride", value: nf(k.avgPerRide, 1), note: `${nf(k.rideAttendance)} ride check-ins`, detail: { title: "Average per ride, by company", html: mini(["Company", "Rides", "Ride check-ins", "Average"], coRows((b) => [nf(b.sessions), nf(b.rideAttendance), nf(b.avg, 1)]), { num: [1, 2, 3] }) } },
          { label: "Other activities & events", value: nf(k.events), note: `${nf(k.eventAttendance)} attendance`, detail: { title: "Other activities & events", html: mini(["Activity", "Attendance"], st.byKind.map((x) => [h(x.name), nf(x.value)]), { num: [1] })
            + `<h3>Each one</h3>${mini(["Date", "Company", "Activity", "Attendance", ""], sessRows(other), { num: [3], scroll: true })}` } },
          { label: "People taking part", value: nf(k.people), note: "Named check-ins in the period", detail: { title: "People taking part", html: mini(["Company", "People", "On the roster"], coRows((b) => [nf(b.people), nf(b.roster)]), { num: [1, 2] })
            + (named && st.top.length ? `<h3>Most sessions</h3>${mini(["Name", "Company", "Sessions"], st.top.map((p) => [h(p.full_name), nm(p.company), nf(p.inRange)]), { num: [2] })}` : namesNote) } },
          { label: "New joiners", value: nf(k.newJoiners), note: "First session in the period", detail: { title: "New joiners", html: named ? mini(["Name", "Company", "First session"], fresh.map((p) => [h(p.full_name), nm(p.company), fmtDate(p.first)]), { scroll: true, empty: "No named new joiners; headcount sessions may add more." })
            : mini(["Company", "New joiners"], st.byCompany.map((b) => [coChip(sc.byCode[b.code]), nf(fresh.filter((p) => p.company === b.code).length)]), { num: [1] }) + namesNote } },
          { label: "Active participants", value: nf(k.active), note: "2+ sessions in the last 90 days", detail: { title: "Active participants", html: mini(["Company", "Active now", "On the roster"], coRows((b) => [nf(b.active), nf(b.roster)]), { num: [1, 2] })
            + (named && st.lapsed.length ? `<h3>Stopped coming (last 6 months)</h3>${mini(["Name", "Company", "Last session"], st.lapsed.slice(0, 30).map((p) => [h(p.full_name), nm(p.company), fmtDate(p.last)]), { scroll: true })}` : "") } },
          { label: "Came back again", value: pct(k.repeatRate), note: `${nf(k.repeat)} of ${nf(k.people)} attended 2+ times`, detail: { title: "Came back again", html: named ? mini(["Name", "Company", "Sessions"], st.top.filter((p) => p.inRange >= 2).map((p) => [h(p.full_name), nm(p.company), nf(p.inRange)]), { num: [2] }) + '<p class="hint">The ten most regular people; everyone with 2+ sessions counts.</p>' : namesNote } },
        ], { cls: "tiles" });
      })()}
      <div class="grid">
        <section class="card c8"><h2>Attendance by month</h2><p class="lead">${multi ? "Stacked by company." : "Rides and other activities."} Months before the period are shown for context.</p>${chart}</section>
        <section class="card c4"><h2>By activity</h2><p class="lead">Attendance in the period.</p>${hbars(st.byKind.map((x) => ({ ...x, color: x.name === C.RIDE ? "var(--s1)" : "var(--s3)" })))}
          <h2 style="margin-top:16px">Community</h2><p class="lead">Emirati and expat attendance, where recorded.</p>${hbars([{ name: "Emirati", value: k.emirati, color: "var(--s1)" }, { name: "Expat", value: k.expat, color: "var(--s2)" }, { name: "Not recorded", value: k.unknownCommunity, color: "var(--axis)" }].filter((x) => x.value))}</section>
        ${multi ? `<section class="card c12"><h2>Companies</h2><p class="lead">${h(per.label)}.</p><div class="co-cards">${coCards}</div></section>` : ""}
        ${named ? `<section class="card c6"><h2>Most regular participants</h2><p class="lead">Sessions attended in the period.</p>${table(["Name", "Company", "Sessions", "Last"], st.top.map((p) => [raw(`<a href="/corporate/participants/${encodeURIComponent(p.pid)}">${h(p.full_name)}</a>`), sc.byCode[p.company].name, p.inRange, fmtDate(p.last)]), { num: [2] })}</section>
        <section class="card c6"><h2>Follow up</h2><p class="lead">Used to come regularly, nothing in the last 90 days.</p>${table(["Name", "Company", "Last session", "Total"], st.lapsed.slice(0, 10).map((p) => [raw(`<a href="/corporate/participants/${encodeURIComponent(p.pid)}">${h(p.full_name)}</a>`), sc.byCode[p.company].name, fmtDate(p.last), p.dates.length]), { num: [3], empty: "Nobody to follow up." })}</section>` : ""}
        <section class="card c12"><h2>Coming up</h2>${table(["Date", "Company", "Session", "Status"], upcoming.map((u) => [fmtDate(u.d) + (u.d === todayIs ? " · today" : ""), sc.byCode[u.company].name, named && u.id ? raw(`<a href="/corporate/session/${u.id}">${h(u.name)}</a>`) : u.name, raw(stChip(u.status))]), { empty: "Nothing planned. Add the regular sessions on the Schedule page." })}</section>
      </div>`, { active: "/corporate" }));
  }));

  // ===================================================== attendance register
  // ===================================================== attendance: now a tab on each company's dashboard (old links keep working)
  app.get("/corporate/attendance", S, wrap(async (req, res) => {
    const sc = await scope(req), co = sc.sel || sc.list[0];
    if (!co) return res.redirect("/corporate");
    res.redirect("/corporate?" + qs({ company: co.code, tab: "attendance", view: req.query.view }));
  }));

  app.post("/corporate/sessions", S, wrap(async (req, res) => {
    const b = req.body, sc = await scope(req);
    if (!sc.list.some((x) => x.code === b.company)) return res.redirect("/corporate");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.session_date || "")) { setFlash(req, "err", "Choose a date."); return res.redirect("back"); }
    const kind = C.KINDS.includes(b.kind) ? b.kind : C.RIDE, status = ["Held", "Scheduled", "Cancelled"].includes(b.status) ? b.status : "Held";
    const s = await tx(async (c) => {
      const row = await C.ensureSession(c, { company: b.company, date: b.session_date, kind, title: b.title, status, by: actor(req) });
      if (b.location || b.headcount || b.remarks) await c.query("UPDATE corp_sessions SET location = coalesce($2, location), headcount = coalesce($3, headcount), remarks = coalesce($4, remarks) WHERE id = $1",
        [row.id, R.clean(b.location) || null, b.headcount !== "" && b.headcount != null && +b.headcount >= 0 ? +b.headcount : null, R.clean(b.remarks) || null]);
      await audit(c, actor(req), "corp.session.create", "corp_session", String(row.id), null, { company: b.company, date: b.session_date, kind, title: b.title, status });
      return row;
    });
    res.redirect("/corporate/session/" + s.id);
  }));

  // ===================================================== rides: every session, its turnout, edit / delete / add
  app.get("/corporate/rides", S, wrap(async (req, res) => {
    const sc = await scope(req), today = R.todayLocal();
    const per = C.periodFromQuery({ period: "month", ...req.query });
    const kind = C.KINDS.includes(req.query.kind) || req.query.kind === "other" ? req.query.kind : "";
    const sess = (await pool.query(`SELECT s.*, s.session_date::text AS d, (SELECT count(*) FROM corp_attendance a WHERE a.session_id = s.id)::int AS named
      FROM corp_sessions s WHERE s.company = ANY($1) AND s.session_date BETWEEN $2 AND $3 ${kind ? `AND s.kind ${kind === "other" ? "<>" : "="} $4` : ""} ORDER BY s.session_date DESC, s.id DESC`,
    kind ? [sc.codes, per.start, per.end, kind === "other" ? C.RIDE : kind] : [sc.codes, per.start, per.end])).rows;
    const att = (s) => (s.status === "Cancelled" ? 0 : s.named || s.headcount || 0);
    const held = sess.filter((s) => s.status === "Held"), people = held.reduce((a, s) => a + att(s), 0);
    const fresh = held.reduce((a, s) => a + (s.headcount_new || 0), 0);
    const byCo = sc.list.filter((co) => sc.codes.includes(co.code)).map((co) => { const hs = held.filter((s) => s.company === co.code); return { co, n: hs.length, people: hs.reduce((a, s) => a + att(s), 0) }; }).filter((x) => x.n);
    const maxCo = Math.max(1, ...byCo.map((x) => x.people / x.n));
    const back = req.originalUrl, isAdmin = user(req).role === "admin";
    const dupKey = (s) => `${s.company}|${s.d}|${s.kind}`, seen = new Map();
    for (const s of sess) seen.set(dupKey(s), (seen.get(dupKey(s)) || 0) + 1);
    const co0 = sc.sel || sc.list[0];
    res.send(page(req, "Corporate rides & events", `
      <div class="card-head"><div><h2 style="font-size:22px">Rides &amp; events${sc.sel ? " · " + coChip(sc.sel) : ""}</h2><p class="muted" style="margin:2px 0 0">Every corporate ride, activity and event with its turnout. Add one below; open one to tick names, change it or delete it. Regular weekly sessions are set on Schedule.</p></div></div>
      ${periodControls(per, companySelect(sc) + `<label class="f"><span>Activity</span><select class="inp" name="kind" data-autosubmit>${opt("", "All activities", kind)}${opt("other", "Events & other activities (not rides)", kind)}${C.KINDS.map((k) => opt(k, k, kind)).join("")}</select></label>`)}
      ${(() => {
        const cos = sc.list.filter((co) => sc.codes.includes(co.code));
        const rowCo = (f) => cos.map((co) => { const hs = held.filter((s) => s.company === co.code); return hs.length || sess.some((s) => s.company === co.code) ? [coChip(co), ...f(hs, co)] : null; }).filter(Boolean);
        const kinds = C.KINDS.map((kk) => { const hs = held.filter((s) => s.kind === kk); return hs.length ? [h(kk), nf(hs.length), nf(hs.reduce((a, s) => a + att(s), 0)), nf(Math.round(hs.reduce((a, s) => a + att(s), 0) / hs.length))] : null; }).filter(Boolean);
        return detailTiles([
          { label: "Sessions held", value: nf(held.length), note: sess.length - held.length ? `${sess.filter((s) => s.status === "Cancelled").length} cancelled · ${sess.filter((s) => s.status === "Scheduled").length} scheduled` : "",
            detail: { title: "Sessions by company", html: mini(["Company", "Held", "Cancelled", "Scheduled"], rowCo((hs, co) => [nf(hs.length), nf(sess.filter((s) => s.company === co.code && s.status === "Cancelled").length), nf(sess.filter((s) => s.company === co.code && s.status === "Scheduled").length)]), { num: [1, 2, 3] })
              + `<h3>By activity</h3>${mini(["Activity", "Sessions", "Attendance", "Avg."], kinds, { num: [1, 2, 3] })}` + (sess.some((s) => s.status === "Cancelled") ? `<h3>Cancelled</h3>${mini(["Date", "Company", "Activity", "Why"], sess.filter((s) => s.status === "Cancelled").map((s) => [fmtDate(s.d), h((sc.byCode[s.company] || {}).name || s.company), h(s.kind), h(s.remarks || "—")]))}` : "") } },
          { label: "Attendance", value: nf(people), detail: { title: "Attendance by company", html: mini(["Company", "Sessions", "Attendance", "Avg. per session"], rowCo((hs) => [nf(hs.length), nf(hs.reduce((a, s) => a + att(s), 0)), hs.length ? nf(Math.round(hs.reduce((a, s) => a + att(s), 0) / hs.length)) : "—"]), { num: [1, 2, 3] }) } },
          { label: "Avg. per session", value: held.length ? nf(Math.round(people / held.length)) : "—", detail: { title: "Best turnout", html: mini(["Date", "Company", "Activity", "Attendance"], [...held].sort((a, b) => att(b) - att(a)).slice(0, 8).map((s) => [fmtDate(s.d), h((sc.byCode[s.company] || {}).name || s.company), h(s.kind + (s.title ? " · " + s.title : "")), `<b>${nf(att(s))}</b>`]), { num: [3] }) } },
          { label: "New joiners", value: fresh ? nf(fresh) : "—", note: "From headcount sessions", detail: { title: "New joiners by company", html: mini(["Company", "New joiners"], rowCo((hs) => [nf(hs.reduce((a, s) => a + (s.headcount_new || 0), 0))]), { num: [1] }) + '<p class="hint">New joiners typed on headcount sessions. People ticked by name show on the Participants page with their first session.</p>' } },
        ], { cls: "tiles" });
      })()}
      <div class="grid">
        <section class="card c5"><h2>+ Add a ride or event</h2><p class="lead">Record a ride, activity or event (past, today, or ahead of time as Scheduled), then tick who came on the next page or type a headcount.</p>
          <form class="form" method="post" action="/corporate/sessions">
            <div class="row2"><label>Company<select name="company">${sc.list.map((c) => opt(c.code, c.name, co0 ? co0.code : "")).join("")}</select></label>
              <label>Date<input type="date" name="session_date" value="${today}" required></label></div>
            <div class="row2"><label>Activity<select name="kind">${C.KINDS.map((k) => opt(k, k, C.RIDE)).join("")}</select></label>
              <label>Status<select name="status">${opt("Held", "Held", "Held")}${opt("Scheduled", "Scheduled (future)", "")}${opt("Cancelled", "Cancelled", "")}</select></label></div>
            <div class="row2"><label>Title <span class="hint">(name events, e.g. Aurora Yoga)</span><input name="title" maxlength="120" placeholder="e.g. Night ride at Yas"></label>
              <label>Location <span class="hint">(optional)</span><input name="location" maxlength="80" placeholder="e.g. Al Hudayriyat Island"></label></div>
            <label>Headcount <span class="hint">(optional: only if you won't tick names)</span><input type="number" name="headcount" min="0" max="999"></label>
            <button class="btn primary">Add</button></form></section>
        <section class="card c7"><h2>By company</h2>${byCo.length ? `<div class="hbars">${byCo.map((x) => `<div class="hbar"><span class="hbar-l">${h(x.co.name)}</span><span class="hbar-t"><span style="width:${(x.people / x.n / maxCo) * 100}%;background:${h(x.co.color || "var(--accent)")}"></span></span>
            <span class="hbar-v"><b>${nf(Math.round(x.people / x.n))}</b> <span class="muted">avg · ${x.n} session${x.n === 1 ? "" : "s"} · ${nf(x.people)} total</span></span></div>`).join("")}</div>` : '<p class="muted">No sessions held in this period.</p>'}</section>
        <section class="card c12"><h2>Every ride &amp; event · ${h(per.label)}</h2>
          <div class="tw"><table><thead><tr><th>Date</th><th>Company</th><th>Activity</th><th>Location</th><th>Status</th><th class="n">Attendance</th><th></th></tr></thead><tbody>
          ${sess.map((s) => { const co = sc.byCode[s.company] || { name: s.company }; const dup = seen.get(dupKey(s)) > 1;
            return `<tr${dup ? ' class="rd-dupe"' : ""}><td style="white-space:nowrap">${fmtDate(s.d)} <span class="muted">${R.weekdayOf(s.d).slice(0, 3)}</span></td><td>${coChip(co)}</td>
              <td>${h(s.kind)}${s.title ? ` · ${h(s.title)}` : ""}${dup ? ' <span class="badge warn">Possible duplicate</span>' : ""}</td><td>${h(s.location || "—")}</td><td>${stChip(s.status)}</td>
              <td class="n"><b>${s.status === "Cancelled" ? "—" : nf(att(s))}</b>${s.status !== "Cancelled" && !s.named && s.headcount ? ' <span class="muted" title="Headcount, no names">(count)</span>' : ""}</td>
              <td style="white-space:nowrap"><a class="btn tblbtn" href="/corporate/session/${s.id}">Edit</a>${isAdmin ? ` <form method="post" action="/corporate/session/${s.id}/delete" style="display:inline;margin:0"><input type="hidden" name="back" value="${h(back)}"><button class="btn tblbtn danger" data-confirm="Delete this ${h(s.kind.toLowerCase())} on ${fmtDate(s.d)} and its attendance?">Delete</button></form>` : ""}</td></tr>`; }).join("") || `<tr><td colspan="7" class="muted">No rides in ${h(per.label)}.</td></tr>`}
          </tbody></table></div></section>
      </div>`, { active: "/corporate/rides" }));
  }));

  // ===================================================== one session
  async function loadSession(req, id) {
    const s = (await pool.query("SELECT * FROM corp_sessions WHERE id = $1", [+id || 0])).rows[0];
    if (!s) return null;
    const list = await C.companiesFor(user(req));
    const co = list.find((x) => x.code === s.company);
    return co ? { s, co } : null;
  }
  app.get("/corporate/session/:id", S, wrap(async (req, res) => {
    const L = await loadSession(req, req.params.id);
    if (!L) return res.status(404).send(page(req, "Not found", `<section class="card"><h2>Session not found</h2></section>`, { active: "/corporate/attendance" }));
    const { s, co } = L;
    const att = (await pool.query("SELECT a.*, p.full_name, p.pid FROM corp_attendance a JOIN corp_participants p ON p.id = a.participant_id WHERE a.session_id = $1 ORDER BY p.full_name", [s.id])).rows;
    const roster = (await pool.query("SELECT * FROM corp_participants WHERE company = $1 AND (status = 'Active' OR id = ANY($2)) ORDER BY full_name", [co.code, att.map((a) => a.participant_id)])).rows;
    const here = new Set(att.map((a) => a.participant_id));
    const isAdmin = user(req).role === "admin";
    res.send(page(req, C.sessionName(s, co), `
      <div class="card-head"><div><h2 style="font-size:22px">${h(C.sessionName(s, co))} · ${fmtDate(s.session_date)}</h2><p class="muted" style="margin:2px 0 0">${coChip(co)} · ${h(s.kind)} ${stChip(s.status)} · ${att.length} checked in${!att.length && s.headcount != null ? ` · headcount ${s.headcount}` : ""}</p></div>
        <a class="btn" href="/corporate?${qs({ company: co.code, tab: "attendance" })}">← Attendance</a></div>
      <div class="grid">
        <section class="card c8"><div class="card-head"><div><h2>Who came</h2><p class="lead">Tick everyone who attended, then save. Self check-ins and scans appear here too.</p></div><button class="btn tblbtn" data-check-all="#roster">Tick / untick all</button></div>
          ${s.status === "Cancelled" ? `<div class="alert warn"><span class="ic">!</span><span>This session is marked cancelled${s.remarks ? `: ${h(s.remarks)}` : ""}. Change the status to tick names.</span></div>` : `
          <form class="form" method="post" action="/corporate/session/${s.id}/attendance">
            <div class="checklist" id="roster">${roster.map((p) => `<label><input type="checkbox" name="p" value="${p.id}" ${here.has(p.id) ? "checked" : ""}> <span>${h(p.full_name)}${p.status === "Inactive" ? ' <span class="badge">Inactive</span>' : ""}</span></label>`).join("") || `<p class="muted">No participants yet. Add one below.</p>`}</div>
            <button class="btn primary">Save attendance</button></form>
          <details style="margin-top:14px"><summary><b>Someone new? Add them and check them in</b></summary>
            <form class="form" method="post" action="/corporate/session/${s.id}/walkin" style="margin-top:10px">
              <div class="row2"><label>Full name<input name="full_name" required maxlength="120"></label><label>Work email <span class="hint">(optional)</span><input name="email" type="email" maxlength="160"></label></div>
              <div class="row2"><label>Community<select name="community"><option value="">Not recorded</option>${C.COMMUNITIES.map((x) => opt(x, x, "")).join("")}<option>Other</option></select></label>
                <label>Gender<select name="gender"><option value="">Not recorded</option><option>Female</option><option>Male</option></select></label></div>
              <button class="btn">Add and check in</button></form></details>`}
          ${att.length ? `<h3 style="margin-top:16px;font-size:15px">Check-in log</h3>${table(["Name", "How", "When", "By"], att.map((a) => [a.full_name, a.method, fmtDate(a.at), a.created_by || ""]))}` : ""}
        </section>
        <section class="card c4"><h2>Session details</h2>
          <form class="form" method="post" action="/corporate/session/${s.id}">
            <label>Date<input type="date" name="session_date" value="${h(s.session_date)}" required></label>
            <label>Activity<select name="kind">${C.KINDS.map((k) => opt(k, k, s.kind)).join("")}</select></label>
            <label>Title<input name="title" value="${h(s.title)}" maxlength="120"></label>
            <label>Location<input name="location" value="${h(s.location)}" maxlength="120"></label>
            <label>Status<select name="status">${["Held", "Scheduled", "Cancelled"].map((x) => opt(x, x, s.status)).join("")}</select></label>
            <label>Headcount <span class="hint">(only when names weren't taken)</span><input type="number" min="0" name="headcount" value="${h(s.headcount)}"></label>
            <div class="row2"><label>Emirati<input type="number" min="0" name="headcount_emirati" value="${h(s.headcount_emirati)}"></label><label>Expat<input type="number" min="0" name="headcount_expat" value="${h(s.headcount_expat)}"></label></div>
            <label>New joiners<input type="number" min="0" name="headcount_new" value="${h(s.headcount_new)}"></label>
            <label>Remarks <span class="hint">(e.g. reason for cancelling)</span><input name="remarks" value="${h(s.remarks)}" maxlength="300"></label>
            <button class="btn primary">Save details</button></form>
          ${isAdmin ? `<form method="post" action="/corporate/session/${s.id}/delete" data-confirm="Delete this session and its ${att.length} check-ins?" style="margin-top:14px"><button class="btn danger">Delete session</button></form>` : ""}
        </section>
      </div>`, { active: "/corporate/attendance" }));
  }));
  app.post("/corporate/session/:id", S, wrap(async (req, res) => {
    const L = await loadSession(req, req.params.id); if (!L) return res.redirect("/corporate");
    const b = req.body, n = (v) => (v === "" || v == null || !(+v >= 0) ? null : Math.round(+v));
    const upd = { session_date: /^\d{4}-\d{2}-\d{2}$/.test(b.session_date || "") ? b.session_date : L.s.session_date, kind: C.KINDS.includes(b.kind) ? b.kind : L.s.kind, title: R.clean(b.title),
      location: R.clean(b.location) || null, status: ["Held", "Scheduled", "Cancelled"].includes(b.status) ? b.status : L.s.status, headcount: n(b.headcount),
      headcount_emirati: n(b.headcount_emirati), headcount_expat: n(b.headcount_expat), headcount_new: n(b.headcount_new), remarks: R.clean(b.remarks) || null };
    try {
      await tx(async (c) => {
        const k = Object.keys(upd);
        await c.query(`UPDATE corp_sessions SET ${k.map((x, i) => `${x} = $${i + 2}`).join(", ")} WHERE id = $1`, [L.s.id, ...k.map((x) => upd[x])]);
        await audit(c, actor(req), "corp.session.update", "corp_session", String(L.s.id), L.s, upd);
      });
      setFlash(req, "ok", "Saved.");
    } catch (e) { if (e.code === "23505") setFlash(req, "err", "There is already a session with that date, activity and title."); else throw e; }
    res.redirect("/corporate/session/" + L.s.id);
  }));
  app.post("/corporate/session/:id/attendance", S, wrap(async (req, res) => {
    const L = await loadSession(req, req.params.id); if (!L) return res.redirect("/corporate");
    const want = new Set([].concat(req.body.p || []).map(Number).filter(Boolean));
    const out = await tx(async (c) => {
      const have = new Set((await c.query("SELECT participant_id FROM corp_attendance WHERE session_id = $1", [L.s.id])).rows.map((r) => r.participant_id));
      const valid = new Set((await c.query("SELECT id FROM corp_participants WHERE company = $1 AND id = ANY($2)", [L.co.code, [...want]])).rows.map((r) => r.id));
      let added = 0, removed = 0;
      for (const id of valid) if (!have.has(id)) { const p = (await c.query("SELECT * FROM corp_participants WHERE id = $1", [id])).rows[0]; const r = await C.markAttendance(c, L.s, p, "Ticked by staff", actor(req)); if (r.status === "ok") added++; }
      for (const id of have) if (!want.has(id)) { await c.query("DELETE FROM corp_attendance WHERE session_id = $1 AND participant_id = $2", [L.s.id, id]); removed++; }
      if (added || removed) await audit(c, actor(req), "corp.attendance.update", "corp_session", String(L.s.id), null, { added, removed });
      return { added, removed };
    });
    setFlash(req, "ok", `Saved: ${out.added} added, ${out.removed} removed.`);
    res.redirect("/corporate/session/" + L.s.id);
  }));
  app.post("/corporate/session/:id/walkin", S, wrap(async (req, res) => {
    const L = await loadSession(req, req.params.id); if (!L) return res.redirect("/corporate");
    const b = req.body;
    if (!R.clean(b.full_name)) { setFlash(req, "err", "Enter a name."); return res.redirect("/corporate/session/" + L.s.id); }
    const msg = await tx(async (c) => {
      let p = await C.findParticipant(c, L.co.code, { email: b.email, name: b.full_name }), created = false;
      if (!p) { p = await C.createParticipant(c, { ...b, company: L.co.code }, actor(req), "Staff walk-in"); created = true; }
      const r = await C.markAttendance(c, L.s, p, "Ticked by staff", actor(req));
      return r.status === "error" ? r.message : `${p.full_name} ${created ? "added and " : ""}${r.status === "ok" ? "checked in" : "was already checked in"}.`;
    });
    setFlash(req, "ok", msg);
    res.redirect("/corporate/session/" + L.s.id);
  }));
  app.post("/corporate/session/:id/delete", A, wrap(async (req, res) => {
    const L = await loadSession(req, req.params.id); if (!L) return res.redirect("/corporate");
    const uid = await tx(async (c) => {
      const w = await U.watch(c, [["corp_sessions", "id = $1", [L.s.id]], ["corp_attendance", "session_id = $1", [L.s.id]]]);
      await c.query("DELETE FROM corp_sessions WHERE id = $1", [L.s.id]); await audit(c, actor(req), "corp.session.delete", "corp_session", String(L.s.id), L.s, null);
      return U.save(c, actor(req), `Session of ${L.s.session_date || ""} deleted`.replace(" of  ", " "), w);
    });
    setFlash(req, "ok", "Session deleted.", uid);
    const back = String((req.body || {}).back || "");
    res.redirect(back.startsWith("/corporate/") ? back : "/corporate/attendance?company=" + L.co.code);
  }));

  // ===================================================== events: now part of Rides & events (old links keep working)
  app.get("/corporate/events", S, (req, res) => {
    const q = new URLSearchParams(Object.entries(req.query).filter(([k, v]) => ["company", "period", "p", "from", "to"].includes(k) && typeof v === "string"));
    q.set("kind", C.KINDS.includes(req.query.kind) && req.query.kind !== C.RIDE ? req.query.kind : "other");
    if (!q.has("period")) q.set("period", "ytd");
    res.redirect("/corporate/rides?" + q.toString());
  });

  // ===================================================== participants
  app.get("/corporate/participants", S, wrap(async (req, res) => {
    const sc = await scope(req), q = R.clean(req.query.q), status = ["Active", "Inactive"].includes(req.query.status) ? req.query.status : "";
    const args = [sc.codes], where = ["company = ANY($1)"];
    if (q) { args.push("%" + q.replace(/[%_]/g, "") + "%"); where.push(`(full_name ILIKE $${args.length} OR email ILIKE $${args.length} OR pid ILIKE $${args.length} OR (length(regexp_replace($${args.length}, '[^0-9]', '', 'g')) >= 4 AND regexp_replace(coalesce(mobile, ''), '[^0-9]', '', 'g') LIKE '%' || regexp_replace($${args.length}, '[^0-9]', '', 'g') || '%'))`); }
    if (status) { args.push(status); where.push(`status = $${args.length}`); }
    // seasons (one company at a time): show one season's list, or past seasons' people not on the newest list
    const seas = sc.sel ? await C.seasons(pool, sc.sel.code) : [], newest = seas[0] || null;
    const cur = sc.sel ? await C.currentSeason(pool, sc.sel.code) : null;
    const defSeason = seas.length ? String(((cur && cur.members ? cur : seas.find((x) => x.members)) || seas[0]).id) : "all";
    const seasonQ = !seas.length ? "all" : ["all", "past"].includes(req.query.season) || seas.some((x) => String(x.id) === req.query.season) ? req.query.season : defSeason;
    const season = seas.find((x) => String(x.id) === seasonQ) || null;
    if (season) { args.push(season.id); where.push(`p.id IN (SELECT participant_id FROM corp_season_members WHERE season_id = $${args.length})`); }
    if (seasonQ === "past" && newest) { args.push(newest.id); where.push(`p.id NOT IN (SELECT participant_id FROM corp_season_members WHERE season_id = $${args.length})`); }
    // returning = also on an earlier season's list
    const earlier = season ? new Set((await pool.query(`SELECT DISTINCT m.participant_id FROM corp_season_members m JOIN corp_seasons s ON s.id = m.season_id
      WHERE s.company = $1 AND s.start_date < $2::date`, [sc.sel.code, season.start])).rows.map((x) => x.participant_id)) : null;
    const rows = (await pool.query(`SELECT p.*, (SELECT count(*) FROM corp_attendance a WHERE a.participant_id = p.id)::int AS total,
      (SELECT max(s.session_date) FROM corp_attendance a JOIN corp_sessions s ON s.id = a.session_id WHERE a.participant_id = p.id) AS last
      FROM corp_participants p WHERE ${where.join(" AND ")} ORDER BY p.company, p.full_name`, args)).rows;
    // sort: tap a column title (again to flip), or the Sort box on phones; A-Z / smallest first by default
    const SORTS = { name: (p) => String(p.full_name || "").toLowerCase(), id: (p) => String(p.pid || ""), email: (p) => String(p.email || "").toLowerCase(), mobile: (p) => String(p.mobile || ""),
      status: (p) => p.status, sessions: (p) => p.total, last: (p) => (p.last ? String(p.last) : null), qr: (p) => (p.qr_sent_at ? new Date(p.qr_sent_at).toISOString() : null), exp: (p) => (C.noExperience(p) ? 0 : 1) };
    const [sbK, sbD] = typeof req.query.sortby === "string" ? req.query.sortby.split(":") : [req.query.sort, req.query.dir];
    const sortQ = SORTS[sbK] ? sbK : "name", desc = sbD === "desc", sk = SORTS[sortQ];
    rows.sort((a, b) => { const x = sk(a), y = sk(b); if (x == null || x === "") return y == null || y === "" ? 0 : 1; if (y == null || y === "") return -1;
      const r = typeof x === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true }); return (desc ? -r : r) || String(a.full_name).localeCompare(String(b.full_name)); });
    const sortUrl = (k) => { const u = new URLSearchParams(Object.entries(req.query).filter(([n, v]) => typeof v === "string" && !["sort", "dir", "sortby"].includes(n))); u.set("sort", k); if (k === sortQ && !desc) u.set("dir", "desc"); return "?" + u.toString(); };
    const sh = (label, k) => raw(`<a class="th-sort${k === sortQ ? " on" : ""}" href="${h(sortUrl(k))}" title="Sort by ${h(label.toLowerCase())}">${h(label)}<span class="th-ar" aria-hidden="true">${k === sortQ ? (desc ? "▼" : "▲") : "↕"}</span></a>`);
    const SORT_OPTS = [["name", "", "Name A–Z"], ["name", "desc", "Name Z–A"], ["id", "", "ID smallest first"], ["id", "desc", "ID biggest first"], ["sessions", "desc", "Most sessions"], ["sessions", "", "Fewest sessions"], ["last", "desc", "Last attended, newest"], ["exp", "", "No experience first"]];
    const nRet = earlier ? rows.filter((p) => earlier.has(p.id)).length : 0;
    const seasonSel = seas.length ? `<label class="f"><span>Season</span><select class="inp" name="season" data-autosubmit>${seas.map((x) => opt(String(x.id), `${x.name} (${x.members})`, seasonQ)).join("")}
      ${opt("past", `Past seasons (not in ${newest.name})`, seasonQ)}${opt("all", "Everyone", seasonQ)}</select></label>` : "";
    const dups = (await pool.query(`SELECT company, name_key, array_agg(pid ORDER BY id) pids, array_agg(full_name ORDER BY id) names FROM corp_participants WHERE company = ANY($1) GROUP BY company, name_key HAVING count(*) > 1`, [sc.codes])).rows;
    res.send(page(req, "Corporate participants", `
      <div class="card-head"><div><h2 style="font-size:22px">Participants</h2><p class="muted" style="margin:2px 0 0">${rows.length} shown. Each person gets a personal QR code (on their page) that ride leads can scan.</p></div></div>
      <form class="toolbar" method="get">${companySelect(sc)}${seasonSel}<label class="f"><span>Status</span><select class="inp" name="status" data-autosubmit>${opt("", "Active and inactive", status)}${opt("Active", "Active", status)}${opt("Inactive", "Inactive", status)}</select></label>
        <label class="f"><span>Search</span><input class="inp" type="search" name="q" value="${h(q)}" placeholder="Name, email, mobile or ID"></label>
        <label class="f"><span>Sort</span><select class="inp" name="sortby" data-autosubmit>${(SORT_OPTS.some(([k, d]) => k === sortQ && !!d === desc) ? SORT_OPTS : [...SORT_OPTS, [sortQ, desc ? "desc" : "", `${{ email: "Work email", mobile: "Mobile", status: "Status", qr: "QR code", last: "Last attended", exp: "No experience", id: "ID", name: "Name", sessions: "Sessions" }[sortQ]} ${desc ? "▼" : "▲"}`]]).map(([k, d, l]) => opt(k + (d ? ":" + d : ""), l, sortQ + (desc ? ":desc" : ""))).join("")}</select></label><button class="btn">Search</button></form>
      ${dups.length ? `<div class="alert warn"><span class="ic">!</span><span><b>Possible duplicates:</b> ${dups.map((d) => `${h(d.names.join(" / "))} (<a href="/corporate/participants/${encodeURIComponent(d.pids[0])}">${h(d.pids.join(", "))}</a>)`).join(" · ")}. Open the first record to merge.</span></div>` : ""}
      ${season ? `<div class="qr-send" style="background:var(--accent-soft,#f1f3ff)"><div><b>${h(season.name)}</b> · ${h(fmtDate(season.start))} to ${h(fmtDate(season.end))} · <b>${nf(rows.length)}</b> on the list${earlier && earlier.size ? ` · <span class="badge">${nf(nRet)} returning</span> <span class="badge good">${nf(rows.length - nRet)} new</span>` : ""}</div>${!rows.length ? '<span class="hint">Upload the season\'s list below.</span>' : ""}</div>` : seasonQ === "past" ? `<div class="qr-send"><div><b>Past seasons</b> · ${nf(rows.length)} people from earlier seasons who aren't on the ${h(newest.name)} list. Their history stays in the reports.</div></div>` : ""}
      ${(() => { const withMail = rows.filter((p) => p.email && p.status === "Active"), unsent = withMail.filter((p) => !p.qr_sent_at);
        return withMail.length ? `<div class="qr-send noprint"><div><b>Personal QR codes</b> · ${nf(withMail.length - unsent.length)} of ${nf(withMail.length)} sent${sc.sel ? "" : " (all companies shown)"}</div>
          <form method="post" action="/corporate/participants/sendqr-all" class="toolbar" style="margin:0"><input type="hidden" name="company" value="${h(sc.sel ? sc.sel.code : "")}"><input type="hidden" name="back" value="${h(req.originalUrl)}">
            <button class="btn primary" name="which" value="unsent" ${unsent.length ? "" : "disabled"} ${MAIL.configured() ? `data-confirm="Send the QR code to ${nf(unsent.length)} people who haven't had it yet?"` : ""}>${MAIL.configured() ? "Send" : "Draft emails"} to everyone not sent yet (${nf(unsent.length)})</button>
            <button class="btn" name="which" value="all" ${MAIL.configured() ? `data-confirm="Send the QR code to all ${nf(withMail.length)} people with an email, including those who already have it?"` : ""}>${MAIL.configured() ? "Send" : "Draft"} to all (${nf(withMail.length)})</button></form></div>` : ""; })()}
      <div class="grid"><section class="card c12 cp-list">
        ${rows.length && !rows.some((p) => p.mobile || hasEm(p)) ? `<div class="alert warn" style="margin-bottom:10px"><span class="ic">!</span><span><b>No mobiles or emergency contacts on file yet</b> for the people shown. Upload the staff list again below (same Excel, same company, then Save) to fill them in.</span></div>` : ""}
        <ul class="cp-cards">${rows.map((p) => `<li><a class="cp-card" href="/corporate/participants/${encodeURIComponent(p.pid)}"><span class="cp-cn"><b>${h(p.full_name)}</b>${C.noExpTag(p, h)}</span>
          <span class="cp-cm">${p.mobile ? h(p.mobile) : '<span class="muted">No mobile</span>'}${hasEm(p) ? "" : '<span class="cp-dot" title="No emergency contact on file" aria-label="No emergency contact on file"></span>'}</span>
          <span class="cp-cs muted">${h(p.pid)}${p.status === "Active" ? "" : " · Inactive"}${p.total ? ` · ${nf(p.total)} session${p.total === 1 ? "" : "s"}` : ""}</span></a></li>`).join("")}</ul>
        <div class="cp-table">${(() => { const one = !!sc.sel;
        const head = [sh("ID", "id"), sh("Name", "name"), ...(one ? [] : ["Company"]), sh("Work email", "email"), sh("Mobile", "mobile"), sh("Status", "status"), sh("Sessions", "sessions"), sh("Last attended", "last"), sh("QR code", "qr")];
        return table(head, rows.map((p) => [p.pid, raw(`<a href="/corporate/participants/${encodeURIComponent(p.pid)}">${h(p.full_name)}</a>${C.noExpTag(p, h)}${earlier && earlier.size ? (earlier.has(p.id) ? ' <span class="badge">Returning</span>' : ' <span class="badge good">New</span>') : ""}`), ...(one ? [] : [sc.byCode[p.company].name]), p.email || raw('<span class="muted">none yet</span>'),
          raw(`<span class="cp-mob">${p.mobile ? `<a href="tel:+${h(R.normPhone(p.mobile))}">${h(p.mobile)}</a>` : '<span class="muted">—</span>'}${hasEm(p) ? "" : '<span class="cp-dot" title="No emergency contact on file" aria-label="No emergency contact on file"></span>'}</span>`),
          raw(p.status === "Active" ? '<span class="badge good">Active</span>' : '<span class="badge">Inactive</span>'), p.total, fmtDate(p.last),
          raw(`<span class="cp-qr">${p.qr_sent_at ? `<span class="badge good">Sent ${h(fmtDate(new Date(p.qr_sent_at).toISOString().slice(0, 10)))}</span>` : ""}${qrBtn(p, req.originalUrl)}</span>`)]), { num: [one ? 5 : 6] }); })()}</div>
        ${rows.some((p) => !hasEm(p)) ? `<p class="hint" style="margin:8px 0 0"><span class="cp-dot" aria-hidden="true"></span> No emergency contact on file (${nf(rows.filter((p) => !hasEm(p)).length)} of ${nf(rows.length)}). Open the person to add it, or upload the staff list again.</p>` : ""}</section>
      <section class="card c6"><h2>Upload a staff list</h2><p class="lead">Ask each company for an Excel or CSV list of the staff joining the programme: <b>name and work email</b>, plus <b>height (cm)</b> for rental bikes. Mobile and emergency contact (name and phone) columns are read too: empty ones on file are filled, and you choose whether to replace any that differ (employee number, gender and Emirati/Expat are optional). Uploading adds new people and updates people already here (email and details), with no duplicates. You'll see a preview first, then you can send everyone their QR code.</p>
        <form class="form" method="post" action="/corporate/participants/upload" enctype="multipart/form-data">
          <label>Company<select name="company">${sc.list.map((c) => opt(c.code, c.name, sc.sel ? sc.sel.code : "")).join("")}</select></label>
          ${seas.length ? `<label>Add everyone on the list to<select name="season">${seas.map((x) => opt(String(x.id), x.name, String((cur || seas[0]).id))).join("")}<option value="">No season</option></select></label>` : ""}
          <input type="file" name="file" accept=".xlsx,.csv" required>
          <button class="btn primary">Read list and preview</button></form>
        <p style="margin:8px 0 0"><a href="/corporate/participants/template.xlsx">Download a blank list to send to the company</a></p></section>
      <section class="card c12 noprint"><div class="si-top"><div><h2>Email sending</h2><p class="lead" style="margin:0">${MAIL.configured() ? `<span class="badge good">On</span> QR codes are emailed from ${h(process.env.MAIL_FROM || process.env.SMTP_USER)}.` : `<span class="badge">Off</span> "Draft email" opens a ready-written email in Outlook. To send automatically, set SMTP_HOST, SMTP_USER and SMTP_PASS in Render.`}</p></div>
        ${MAIL.configured() ? `<form method="post" action="/corporate/participants/test-email" class="toolbar" style="margin:0"><input class="inp" type="email" name="to" required placeholder="you@company.com" value="${h(user(req).email || "")}" aria-label="Send a test to"><button class="btn">Send a test email</button></form>` : ""}</div></section>
      ${sc.sel ? `<section class="card c12 noprint"><h2>${h(sc.sel.name)} seasons</h2><p class="lead">Each season has its own list. A person keeps one ID and QR code across seasons; upload the new list into the new season and returning people are added, not doubled.</p>
        ${seas.length ? table(["Season", "From", "To", "On the list"], seas.map((x) => [raw(`<a href="/corporate/participants?company=${h(sc.sel.code)}&season=${x.id}">${h(x.name)}</a>${cur && cur.id === x.id ? ' <span class="badge good">Current</span>' : ""}`), fmtDate(x.start), fmtDate(x.end), nf(x.members)]), { num: [3] }) : '<p class="muted">No seasons yet.</p>'}
        <form class="toolbar" method="post" action="/corporate/seasons" style="margin-top:10px"><input type="hidden" name="company" value="${h(sc.sel.code)}">
          <label class="f"><span>New season</span><input class="inp" name="name" required maxlength="60" placeholder="${h(sc.sel.code)} 2027-2028"></label>
          <label class="f"><span>From</span><input class="inp" type="date" name="start_date" required></label><label class="f"><span>To</span><input class="inp" type="date" name="end_date" required></label>
          <button class="btn">Add season</button></form></section>` : ""}
      <section class="card c6"><h2>Add a participant</h2><form class="form" method="post" action="/corporate/participants">
        <label>Company<select name="company">${sc.list.map((c) => opt(c.code, c.name, sc.sel ? sc.sel.code : "")).join("")}</select></label>
        <label>Full name<input name="full_name" required maxlength="120"></label><label>Work email<input type="email" name="email" maxlength="160"></label>
        <div class="row2"><label>Community<select name="community"><option value="">Not recorded</option>${C.COMMUNITIES.map((x) => opt(x, x, "")).join("")}<option>Other</option></select></label>
        <label>Gender<select name="gender"><option value="">Not recorded</option><option>Female</option><option>Male</option></select></label></div>
        <label>Bike size<input name="bike_size" maxlength="30" placeholder="Own bike, XXS, XS, S, M, L"></label>
        <label>Mobile<input name="mobile" maxlength="30" inputmode="tel" autocomplete="off" placeholder="05x xxx xxxx"></label>
        <div class="row2"><label>Emergency contact name<input name="emergency_contact_name" maxlength="120" autocomplete="off"></label><label>Emergency contact phone<input name="emergency_contact_phone" maxlength="30" inputmode="tel" autocomplete="off" placeholder="05x xxx xxxx"></label></div>
        <button class="btn primary">Add participant</button></form></section></div>`, { active: "/corporate/participants", scripts: '<script src="/qrcopy.js"></script>' }));
  }));
  // ----- send personal QR codes
  const sentBack = (b) => (/^\/corporate\/participants(\/[A-Z0-9-]+)?(\?[^#\s]*)?$/.test(String(b || "")) ? String(b) : "/corporate/participants");
  // try the email settings: sends a sample QR email to any address
  app.post("/corporate/participants/test-email", S, wrap(async (req, res) => {
    const to = R.normEmail((req.body || {}).to);
    if (!R.EMAIL_RE.test(to || "")) { setFlash(req, "err", "Enter an email address to send the test to."); return res.redirect("/corporate/participants"); }
    if (!MAIL.configured()) { setFlash(req, "err", "Email sending isn't switched on: SMTP_HOST, SMTP_USER and SMTP_PASS aren't all set in Render."); return res.redirect("/corporate/participants"); }
    try {
      const png = await QRCode.toBuffer("TEST", { margin: 2, width: 300 });
      await MAIL.send({ to, subject: "Test: QR code email from the Cycling Development system", text: "This is a test. If you can read this, QR code emails work.",
        html: '<p>This is a test. If you can read this, QR code emails work.</p><p><img src="cid:qr" width="160" height="160" alt="Test QR code"></p>', attachments: [{ filename: "test-QR.png", content: png, cid: "qr" }] });
      setFlash(req, "ok", `Test email sent to ${to}. Check the inbox (and Junk).`);
    } catch (e) { setFlash(req, "err", `The test email didn't send: ${String(e.message || e).slice(0, 300)}`); }
    res.redirect("/corporate/participants");
  }));
  app.post("/corporate/participants/sendqr-all", S, wrap(async (req, res) => {
    const list = await C.companiesFor(user(req)), b = req.body || {}, back = sentBack(b.back);
    const codes = b.company ? list.filter((x) => x.code === b.company).map((x) => x.code) : list.map((x) => x.code);
    const byCode = Object.fromEntries(list.map((x) => [x.code, x]));
    const ps = (await pool.query(`SELECT * FROM corp_participants WHERE company = ANY($1) AND status = 'Active' AND email IS NOT NULL AND email <> ''${b.which === "all" ? "" : " AND qr_sent_at IS NULL"} ORDER BY company, full_name`, [codes])).rows;
    if (!ps.length) { setFlash(req, "ok", "Everyone with an email already has their QR code."); return res.redirect(back); }
    if (MAIL.configured()) {
      let sent = 0; const failed = [];
      for (const p of ps) { try { if (await sendQr(req, p, byCode[p.company])) sent++; } catch (e) { failed.push(p.full_name); } }
      await audit(pool, actor(req), "corp.qr.sendAll", "corp_company", b.company || "all", null, { sent, failed: failed.length });
      setFlash(req, failed.length ? "err" : "ok", `QR codes sent to ${sent} ${sent === 1 ? "person" : "people"}.${failed.length ? ` Not sent: ${failed.slice(0, 5).join(", ")}${failed.length > 5 ? "…" : ""}. Try again in a moment.` : ""}`);
      return res.redirect(back);
    }
    // email sending isn't switched on yet: one ready-written email per person, sent from your own mail app
    res.send(page(req, "Send QR codes", `<section class="card"><h2>Send QR codes (${nf(ps.length)})</h2>
      <p class="lead">Click each button: the QR picture is copied and Outlook opens a new email with the message ready. Click in the email where it says to paste, press <b>Ctrl+V</b>, then Send. Each one is marked as sent.</p>
      ${table(["Name", "Company", "Work email", ""], ps.map((p) => [p.full_name, byCode[p.company] ? byCode[p.company].name : p.company, p.email, raw(`<a class="btn tblbtn" href="/corporate/participants/${encodeURIComponent(p.pid)}/emailqr" target="_blank" rel="noopener" data-qr-copy="/corporate/participants/${encodeURIComponent(p.pid)}/qr.png">Draft email</a>`)]))}
      <p class="muted" style="margin-top:12px">To send them all in one click, switch on email sending: add SMTP_HOST, SMTP_USER and SMTP_PASS in Render (for example your Outlook account: smtp.office365.com).</p>
      <p><a class="btn" href="${h(back)}">Back to participants</a></p></section>`, { active: "/corporate/participants", scripts: '<script src="/qrcopy.js"></script>' }));
  }));
  app.post("/corporate/participants/:pid/sendqr", S, wrap(async (req, res) => {
    const L = await loadParticipant(req), back = sentBack((req.body || {}).back);
    if (!L || !L.p.email) { setFlash(req, "err", "Add a work email first."); return res.redirect(back); }
    if (!MAIL.configured()) return res.redirect(`/corporate/participants/${encodeURIComponent(L.p.pid)}/emailqr`);
    try { await sendQr(req, L.p, L.co); await audit(pool, actor(req), "corp.qr.send", "corp_participant", L.p.pid, null, { to: L.p.email }); setFlash(req, "ok", `QR code sent to ${L.p.full_name} (${L.p.email}).`); }
    catch (e) { setFlash(req, "err", `Couldn't send to ${L.p.email}: ${e.message}`); }
    res.redirect(back);
  }));
  app.get("/corporate/participants/:pid/qr.png", S, wrap(async (req, res) => {
    const L = await loadParticipant(req); if (!L) return res.status(404).send("Not found");
    res.type("png").set("Cache-Control", "private, max-age=3600").send(await QRCode.toBuffer(C.pidQr(L.p.pid), { errorCorrectionLevel: "M", margin: 2, width: 360 }));
  }));
  // without email sending: mark as sent and open a ready-written email in Outlook on the web (you press Send)
  app.get("/corporate/participants/:pid/emailqr", S, wrap(async (req, res) => {
    const L = await loadParticipant(req);
    if (!L || !L.p.email) { setFlash(req, "err", "Add a work email first."); return res.redirect("/corporate/participants"); }
    await pool.query("UPDATE corp_participants SET qr_sent_at = now() WHERE id = $1", [L.p.id]);
    await audit(pool, actor(req), "corp.qr.email", "corp_participant", L.p.pid, null, { to: L.p.email });
    res.redirect(draftUrl(req, L.p, L.co));
  }));

  // ----- staff list upload (from each company's HR): name + work email, optional employee no, gender, community
  app.get("/corporate/participants/template.xlsx", S, wrap(async (req, res) => {
    const ExcelJS = require("exceljs"), wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("Staff list");
    ws.addRow(["Full name", "Work email", "Employee number", "Gender", "Emirati / Expat", "Height (cm)", "Mobile", "Emergency contact name", "Emergency contact phone"]).font = { bold: true };
    ws.addRow(["Example: Sara Al Mansoori", "sara.almansoori@company.ae", "E1234", "Female", "Emirati", 165, "050 000 0000", "Mariam Al Mansoori", "050 000 0001"]).font = { italic: true, color: { argb: "FF888888" } };
    [30, 34, 18, 10, 16, 12, 16, 26, 22].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").set("Content-Disposition", 'attachment; filename="Corporate-cycling-staff-list.xlsx"').send(await wb.xlsx.writeBuffer());
  }));
  async function readList(file) {
    let rows = [];
    if (/\.csv$/i.test(file.originalname) || /text\/csv/.test(file.mimetype)) {
      const text = file.buffer.toString("utf8").replace(/^\ufeff/, "");
      const parseLine = (l) => { const out = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === "," || ch === ";") { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
      rows = text.split(/\r?\n/).filter((l) => l.trim()).map(parseLine);
    } else {
      const ExcelJS = require("exceljs"), wb = new ExcelJS.Workbook(); await wb.xlsx.load(file.buffer);
      const ws = wb.worksheets[0];
      ws.eachRow({ includeEmpty: false }, (row) => rows.push(row.values.slice(1).map((v) => (v && typeof v === "object" ? (v.text || v.result || (v.richText ? v.richText.map((t) => t.text).join("") : "")) : v == null ? "" : String(v)))));
    }
    const hi = rows.findIndex((r) => r.some((c) => /name/i.test(c)) && r.some((c) => /mail/i.test(c)));
    if (hi < 0) throw new Error('No header row with a "Name" and an "Email" column.');
    const head = rows[hi].map((c) => R.clean(c).toLowerCase());
    // contact columns first, so "Emergency contact name" isn't taken for the person's name
    const isEm = (c) => /emergency|next of kin|\bkin\b|\bice\b/.test(c), isPh = (c) => /phone|mobile|number|\bno\.?$|\btel|contact no|whats ?app|cell/.test(c);
    const iEmP = head.findIndex((c) => isEm(c) && isPh(c)), iEmN = head.findIndex((c, i) => isEm(c) && i !== iEmP && (!isPh(c) || iEmP < 0));
    const iMob = head.findIndex((c) => !isEm(c) && /mobile|phone|\btel|whats ?app|cell|contact (no|number)/.test(c));
    const used = new Set([iEmP, iEmN, iMob].filter((i) => i >= 0)), col = (re) => head.findIndex((c, i) => !used.has(i) && re.test(c));
    const iLvl = col(/cycling level|cycling experience|riding level|ride a (bike|bicycle)/), iName = col(/name/), iMail = col(/mail/), iEmp = col(/(emp|staff|badge).*(no|num|id)|^id$|^(employee )?number$/), iGen = col(/gender|sex/), iCom = col(/emirati|expat|community|national/), iH = col(/height|tall/);
    const cm = (v) => { const t = String(v || "").trim(), ft = /^(\d)\s*(?:['’′]|ft|feet|foot)\s*(\d{1,2})?/i.exec(t); if (ft) { const x = Math.round((+ft[1] * 12 + +(ft[2] || 0)) * 2.54); return x >= 120 && x <= 210 ? x : null; }
      const n = parseFloat(t.replace(/^[^\d]+/, "").replace(",", ".")); const x = n > 0 && n < 3 ? Math.round(n * 100) : Math.round(n); return x >= 120 && x <= 210 ? x : null; };
    return rows.slice(hi + 1).map((r, k) => ({ line: hi + 2 + k, full_name: R.clean(r[iName]), email: R.normEmail(r[iMail]), employee_no: iEmp >= 0 ? R.clean(r[iEmp]) : "",
      gender: iGen >= 0 ? (/^f/i.test(R.clean(r[iGen])) ? "Female" : /^m/i.test(R.clean(r[iGen])) ? "Male" : "") : "",
      community: iCom >= 0 ? (/emirati|uae|local/i.test(R.clean(r[iCom])) ? "Emirati" : R.clean(r[iCom]) ? "Expat" : "") : "", height_cm: iH >= 0 ? cm(r[iH]) : null, cycling_answer: iLvl >= 0 ? R.clean(r[iLvl]).slice(0, 200) : "", ...contacts(r, iMob, iEmN, iEmP) }))
      .filter((r) => (r.full_name || r.email) && !/^example/i.test(r.full_name));
  }
  // mobile and emergency contact from the list: a lone "Emergency contact" column may hold "Name 050 123 4567"
  const digits = (v) => R.normPhone(v);
  function contacts(r, iMob, iEmN, iEmP) {
    const get = (i) => (i >= 0 ? R.clean(r[i]) : "");
    let emN = get(iEmN), emP = get(iEmP);
    if (!emP && /\d{7}/.test(emN.replace(/[\s()-]/g, ""))) { const m = /(\+?[\d][\d\s()-]{6,})/.exec(emN); emP = R.clean(m[1]); emN = R.clean(emN.replace(m[1], "").replace(/[,;:/|-]+\s*$|^\s*[,;:/|-]+/g, "")); }
    // Excel drops the leading 0 of UAE mobiles (501234567): put it back so the number reads and dials as usual
    const ph = (v) => (digits(v).length >= 7 ? (/^5\d{8}$/.test(v.replace(/\s/g, "")) ? "0" + v.replace(/\s/g, "") : v).slice(0, 30) : "");
    return { mobile: ph(get(iMob)), emergency_contact_name: emN.slice(0, 120), emergency_contact_phone: ph(emP) };
  }
  const CONTACT = [["mobile", "mobile", true], ["emergency_contact_name", "emergency contact name", false], ["emergency_contact_phone", "emergency contact phone", true]];
  const sameVal = (a, b, isPhone) => (isPhone ? digits(a) === digits(b) : C.nameKey(a || "") === C.nameKey(b || ""));
  /** What the list would fill (empty on file) and what differs from what's on file (kept unless staff tick "replace"). */
  function contactDiff(x, r) {
    const fill = [], differ = [];
    for (const [k, label, isPhone] of CONTACT) {
      if (!r[k]) continue;
      if (!R.clean(x[k])) fill.push(label); else if (!sameVal(x[k], r[k], isPhone)) differ.push(label);
    }
    return { fill, differ };
  }
  async function planList(co, list) {
    const plan = { add: [], update: [], same: [], problems: [] }, seen = new Set();
    for (const r of list) {
      if (!r.full_name) { plan.problems.push([r.line, r.email, "No name"]); continue; }
      if (!R.EMAIL_RE.test(r.email)) { plan.problems.push([r.line, r.full_name, r.email ? `Email "${r.email}" doesn't look right` : "No email"]); continue; }
      // the work-email rule is for adding people; someone already on the list (e.g. a consultant) can still get their details updated
      if (!domainOk(co, r.email) && !(await C.findParticipant(pool, co.code, { email: r.email }))) { plan.problems.push([r.line, r.full_name, `${r.email} isn't a ${co.name} work email (${domains(co).join(", ")})`]); continue; }
      if (seen.has(r.email)) { plan.problems.push([r.line, r.full_name, `${r.email} is in the list twice`]); continue; }
      seen.add(r.email);
      const diff = (x) => [r.employee_no && x.employee_no !== r.employee_no ? "employee no" : "", r.gender && x.gender !== r.gender ? "gender" : "", r.community && x.community !== r.community ? "Emirati / Expat" : "", r.height_cm && x.height_cm !== r.height_cm ? "height" : "", r.cycling_answer && x.cycling_answer !== r.cycling_answer ? "cycling level" : ""].filter(Boolean);
      const cd = (x) => { const k = contactDiff(x, r); return { fill: k.fill, differ: k.differ, words: [...k.fill.map((f) => f + " added"), ...k.differ.map((f) => f + " differs")] }; };
      const byMail = await C.findParticipant(pool, co.code, { email: r.email });
      if (byMail) { const d = diff(byMail), k = cd(byMail); (d.length || k.fill.length || k.differ.length ? plan.update : plan.same).push({ ...r, pid: byMail.pid, id: byMail.id, was: byMail.full_name, changes: [...d, ...k.words].join(", "), fill: k.fill, differ: k.differ }); continue; }
      const byName = await C.findParticipant(pool, co.code, { name: r.full_name });
      if (byName) { const k = cd(byName), d = [byName.email ? `email (was ${byName.email})` : "email added", ...diff(byName), ...k.words];
        plan.update.push({ ...r, pid: byName.pid, id: byName.id, was: byName.full_name, changes: d.join(", "), fill: k.fill, differ: k.differ }); }
      else plan.add.push(r);
    }
    return plan;
  }
  // seasons: each one is its own list of people; dates can't overlap so every session belongs to one season at most
  const seasonBack = (b, co, id) => { const x = String(b.back || ""); return x.startsWith("/corporate") && !x.startsWith("//") ? x : `/corporate/participants?company=${co}${id ? "&season=" + id : ""}`; };
  async function seasonClash(company, start, end, id = 0) {
    return (await pool.query("SELECT name FROM corp_seasons WHERE company = $1 AND id <> $2 AND start_date <= $4 AND end_date >= $3 LIMIT 1", [company, id, start, end])).rows[0];
  }
  app.post("/corporate/seasons", S, wrap(async (req, res) => {
    const b = req.body || {}, co = (await C.companiesFor(user(req))).find((x) => x.code === b.company), name = R.clean(b.name).slice(0, 80);
    const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
    if (!co || !name || !ok(b.start_date) || !ok(b.end_date) || b.end_date < b.start_date) { setFlash(req, "err", "Add the season's name and its dates (the end after the start)."); return res.redirect(seasonBack(b, encodeURIComponent(b.company || ""))); }
    const clash = await seasonClash(co.code, b.start_date, b.end_date);
    if (clash) { setFlash(req, "err", `Those dates overlap ${clash.name}. Seasons can't overlap: change the dates of one of them.`); return res.redirect(seasonBack(b, co.code)); }
    const r = (await pool.query("INSERT INTO corp_seasons (company, name, start_date, end_date) VALUES ($1,$2,$3,$4) ON CONFLICT (company, name) DO NOTHING RETURNING id", [co.code, name, b.start_date, b.end_date])).rows[0];
    if (!r) { setFlash(req, "err", `${name} already exists.`); return res.redirect(seasonBack(b, co.code)); }
    await audit(pool, actor(req), "corp.season.create", "corp_season", String(r.id), null, { company: co.code, name, start: b.start_date, end: b.end_date });
    setFlash(req, "ok", `${name} added with an empty list.`);
    res.redirect(b.back ? `/corporate?company=${co.code}&season=${r.id}` : `/corporate/participants?company=${co.code}&season=${r.id}`);
  }));
  app.post("/corporate/seasons/:id", S, wrap(async (req, res) => {
    const b = req.body || {}, codes = (await C.companiesFor(user(req))).map((x) => x.code);
    const se = (await pool.query("SELECT * FROM corp_seasons WHERE id = $1 AND company = ANY($2)", [+req.params.id || 0, codes])).rows[0];
    if (!se) return res.redirect("/corporate");
    const name = R.clean(b.name).slice(0, 80), ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
    if (!name || !ok(b.start_date) || !ok(b.end_date) || b.end_date < b.start_date) { setFlash(req, "err", "The season needs a name and its dates (the end after the start)."); return res.redirect(seasonBack(b, se.company, se.id)); }
    const clash = await seasonClash(se.company, b.start_date, b.end_date, se.id);
    if (clash) { setFlash(req, "err", `Those dates overlap ${clash.name}. Seasons can't overlap.`); return res.redirect(seasonBack(b, se.company, se.id)); }
    try { await pool.query("UPDATE corp_seasons SET name = $2, start_date = $3, end_date = $4 WHERE id = $1", [se.id, name, b.start_date, b.end_date]); }
    catch (e) { if (e.code !== "23505") throw e; setFlash(req, "err", `${name} already exists.`); return res.redirect(seasonBack(b, se.company, se.id)); }
    await audit(pool, actor(req), "corp.season.update", "corp_season", String(se.id), { name: se.name, start: se.start_date, end: se.end_date }, { name, start: b.start_date, end: b.end_date });
    setFlash(req, "ok", `${name} saved.`);
    res.redirect(seasonBack(b, se.company, se.id));
  }));
  app.post("/corporate/participants/upload", S, upload.single("file"), wrap(async (req, res) => {
    const co = (await C.companiesFor(user(req))).find((x) => x.code === req.body.company);
    if (!co || !req.file) { setFlash(req, "err", "Choose a company and a file."); return res.redirect("/corporate/participants"); }
    let list;
    try { list = await readList(req.file); } catch (e) { setFlash(req, "err", "Couldn't read that list: " + e.message); return res.redirect("/corporate/participants?company=" + co.code); }
    const plan = await planList(co, list);
    for (const [k, v] of previews) if (Date.now() - v.at > 30 * 60e3) previews.delete(k);
    const t = crypto.randomBytes(16).toString("hex");
    const season = (await C.seasons(pool, co.code)).find((x) => String(x.id) === String(req.body.season || "")) || null;
    let returning = 0;
    if (season) { const ids = [...plan.update, ...plan.same].map((r) => r.id); returning = ids.length ? (await pool.query(`SELECT count(DISTINCT m.participant_id)::int n FROM corp_season_members m JOIN corp_seasons s ON s.id = m.season_id WHERE s.company = $1 AND s.id <> $2 AND m.participant_id = ANY($3)`, [co.code, season.id, ids])).rows[0].n : 0; }
    previews.set(t, { kind: "list", co: co.code, plan, at: Date.now(), name: req.file.originalname, season: season && season.id });
    const cnt = (f) => plan.update.filter(f).length, hasContacts = list.some((r) => r.mobile || r.emergency_contact_name || r.emergency_contact_phone);
    const mobFill = cnt((r) => r.fill.includes("mobile")), emFill = cnt((r) => r.fill.some((f) => /emergency/.test(f))), differN = cnt((r) => r.differ.length);
    const noContact = list.filter((r) => r.full_name && !r.mobile && !r.emergency_contact_name && !r.emergency_contact_phone).length;
    const contactCard = hasContacts ? `<div class="qr-send" style="background:var(--accent-soft,#f1f3ff);margin-bottom:12px"><div><b>Mobile and emergency contacts.</b> For people already here: mobile added for <b>${nf(mobFill)}</b>, emergency contact added for <b>${nf(emFill)}</b>${differN ? `, and <b>${nf(differN)}</b> ${differN === 1 ? "has" : "have"} a number or contact on file that differs from the list (kept unless you tick the box below)` : ""}.${noContact ? ` ${nf(noContact)} rows have no mobile or emergency contact.` : ""} New people get theirs from the list. Nothing else on their record changes.</div></div>` : "";
    res.send(page(req, "Staff list preview", `<section class="card"><h2>${coChip(co)} staff list: ${h(req.file.originalname)}</h2><p class="lead">Nothing has been saved yet. ${list.length} rows read.</p>
      ${season ? `<div class="qr-send" style="background:var(--accent-soft,#f1f3ff)"><div>Everyone on this list goes into <b>${h(season.name)}</b>: ${nf(plan.add.length + plan.update.length + plan.same.length)} people, of whom <b>${nf(returning)}</b> were on an earlier season's list (no new record for them).</div></div>` : ""}
      ${contactCard}<div class="tiles" style="margin-bottom:12px">${tile("New people", nf(plan.add.length), "Get a new ID")}${tile("Updated", nf(plan.update.length), "Already on the list: details updated")}${tile("Already up to date", nf(plan.same.length), "")}${tile("Need checking", nf(plan.problems.length), "Not saved")}</div>
      ${plan.update.length ? `<h3 style="font-size:15px">Matched to people already here</h3>${table(["ID", "On the programme as", "From the list", "Work email", "What changes"], plan.update.map((r) => [r.pid, r.was, r.full_name, r.email, r.changes]))}` : ""}
      ${plan.add.length ? `<h3 style="font-size:15px;margin-top:12px">New people</h3>${table(["Name", "Work email", "Employee no", "Gender", "Emirati / Expat", "Height"], plan.add.map((r) => [r.full_name, r.email, r.employee_no, r.gender, r.community, r.height_cm ? r.height_cm + " cm" : ""]))}` : ""}
      ${plan.problems.length ? `<h3 style="font-size:15px;margin-top:12px">Need checking (not saved)</h3>${table(["Row", "Name", "Problem"], plan.problems)}` : ""}
      <form method="post" action="/corporate/participants/upload/commit" style="margin-top:14px"><input type="hidden" name="token" value="${t}">${differN ? `<label class="check" style="display:block;margin-bottom:10px"><input type="checkbox" name="replace" value="1"> Replace the ${nf(differN)} ${differN === 1 ? "contact that differs" : "contacts that differ"} with the list's (otherwise what's on file is kept)</label>` : ""}<button class="btn primary big" ${plan.add.length + plan.update.length + (season ? plan.same.length : 0) ? "" : "disabled"}>Save ${plan.add.length + plan.update.length}${season ? ` changes and the ${h(season.name)} list` : " people"}</button> <a class="btn" href="/corporate/participants?company=${h(co.code)}">Cancel</a></form></section>`, { active: "/corporate/participants" }));
  }));
  app.post("/corporate/participants/upload/commit", S, wrap(async (req, res) => {
    const pv = previews.get(String(req.body.token || ""));
    if (!pv || pv.kind !== "list") { setFlash(req, "err", "The preview expired. Upload the list again."); return res.redirect("/corporate/participants"); }
    const co = (await C.companiesFor(user(req))).find((x) => x.code === pv.co); if (!co) return res.redirect("/corporate/participants");
    const replace = req.body.replace === "1";
    const n = await tx(async (c) => {
      let added = 0, updated = 0, enrolled = 0, contacts = 0;
      const touched = pv.plan.update.map((r) => r.id);
      const w = touched.length ? await U.watch(c, [["corp_participants", "id = ANY($1::int[])", [touched]]]) : null;
      for (const r of pv.plan.add) {
        const had = await C.findParticipant(c, co.code, { email: r.email });
        if (had) { if (pv.season) { await C.enrol(c, pv.season, had.id, "Season list"); enrolled++; } continue; }
        const p = await C.createParticipant(c, { ...r, company: co.code, noSeason: !!pv.season }, actor(req), "Company staff list");
        if (pv.season) { await C.enrol(c, pv.season, p.id, "Season list"); enrolled++; }
        if (r.employee_no || r.height_cm || r.mobile || r.emergency_contact_name || r.emergency_contact_phone || r.cycling_answer) await c.query(`UPDATE corp_participants SET employee_no = coalesce(nullif($2, ''), employee_no), height_cm = coalesce($3, height_cm), cycling_answer = coalesce(nullif($7, ''), cycling_answer),
          mobile = coalesce(nullif($4, ''), mobile), emergency_contact_name = coalesce(nullif($5, ''), emergency_contact_name), emergency_contact_phone = coalesce(nullif($6, ''), emergency_contact_phone) WHERE id = $1`,
          [p.id, r.employee_no || "", r.height_cm || null, r.mobile || "", r.emergency_contact_name || "", r.emergency_contact_phone || "", r.cycling_answer || ""]);
        added++;
      }
      for (const r of pv.plan.update) {
        await c.query(`UPDATE corp_participants SET email = $2, employee_no = coalesce(nullif($3, ''), employee_no), gender = coalesce(nullif($4, ''), gender), community = coalesce(nullif($5, ''), community), height_cm = coalesce($6, height_cm), cycling_answer = coalesce(nullif($7, ''), cycling_answer), updated_at = now() WHERE id = $1`,
          [r.id, r.email, r.employee_no, r.gender, r.community, r.height_cm || null, r.cycling_answer || ""]);
        // contacts: fill what's empty; replace what differs only when staff ticked the box
        const cur = (await c.query("SELECT mobile, emergency_contact_name, emergency_contact_phone FROM corp_participants WHERE id = $1", [r.id])).rows[0];
        const set = CONTACT.filter(([k]) => r[k] && (!R.clean(cur[k]) || (replace && !sameVal(cur[k], r[k], k !== "emergency_contact_name")))).map(([k]) => k);
        if (set.length) { await c.query(`UPDATE corp_participants SET ${set.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [r.id, ...set.map((k) => r[k])]); contacts++; }
        updated++;
      }
      if (pv.season) for (const r of [...pv.plan.update, ...pv.plan.same]) { await C.enrol(c, pv.season, r.id, "Season list"); enrolled++; }
      await audit(c, actor(req), "corp.list.upload", "corp_company", co.code, null, { file: pv.name, added, updated, season: pv.season, enrolled, contacts, replaced: replace });
      const uid = w ? await U.save(c, actor(req), `${co.name} staff list updates (${pv.name})`, w) : null;
      return { added, updated, enrolled, contacts, uid };
    });
    previews.delete(String(req.body.token));
    setFlash(req, "ok", `${co.name}: ${n.added} new, ${n.updated} updated${n.contacts ? ` (${n.contacts} with mobile or emergency contact)` : ""}${pv.season ? `, ${n.enrolled} on the season list` : ""}. New people need their QR codes: "Send to everyone not sent yet".`, n.uid);
    res.redirect("/corporate/participants?company=" + co.code + (pv.season ? "&season=" + pv.season : ""));
  }));
  app.post("/corporate/participants", S, wrap(async (req, res) => {
    const b = req.body, sc = await scope(req);
    if (!sc.list.some((x) => x.code === b.company) || !R.clean(b.full_name)) { setFlash(req, "err", "Choose a company and enter a name."); return res.redirect("/corporate/participants"); }
    if (b.email && !R.EMAIL_RE.test(R.normEmail(b.email))) { setFlash(req, "err", "That email doesn't look right."); return res.redirect("/corporate/participants"); }
    const out = await tx(async (c) => {
      const ex = await C.findParticipant(c, b.company, { email: b.email, name: b.full_name });
      if (ex) return { ex };
      const p = await C.createParticipant(c, b, actor(req), "Staff entry"), ct = contactFields(b);
      return { p: Object.values(ct).some(Boolean) ? (await c.query("UPDATE corp_participants SET mobile = $2, emergency_contact_name = $3, emergency_contact_phone = $4 WHERE id = $1 RETURNING *", [p.id, ct.mobile, ct.emergency_contact_name, ct.emergency_contact_phone])).rows[0] : p };
    });
    if (out.ex) { setFlash(req, "info", `Already listed as ${out.ex.pid}.`); return res.redirect("/corporate/participants/" + encodeURIComponent(out.ex.pid)); }
    setFlash(req, "ok", `Added ${out.p.full_name} (${out.p.pid}).`);
    res.redirect("/corporate/participants/" + encodeURIComponent(out.p.pid));
  }));
  // mobile + emergency contact typed by staff (kept as written, like the staff list upload)
  const contactFields = (b) => ({ mobile: R.clean(b.mobile).slice(0, 30) || null, emergency_contact_name: R.clean(b.emergency_contact_name).slice(0, 120) || null, emergency_contact_phone: R.clean(b.emergency_contact_phone).slice(0, 30) || null });
  async function loadParticipant(req) {
    const p = (await pool.query("SELECT * FROM corp_participants WHERE pid = $1", [req.params.pid])).rows[0];
    if (!p) return null;
    const list = await C.companiesFor(user(req));
    const co = list.find((x) => x.code === p.company);
    return co ? { p, co } : null;
  }
  app.get("/corporate/participants/:pid", S, wrap(async (req, res) => {
    const L = await loadParticipant(req);
    if (!L) return res.status(404).send(page(req, "Not found", `<section class="card"><h2>Participant not found</h2></section>`, { active: "/corporate/participants" }));
    const { p, co } = L;
    const hist = (await pool.query("SELECT s.*, a.method, a.at FROM corp_attendance a JOIN corp_sessions s ON s.id = a.session_id WHERE a.participant_id = $1 ORDER BY s.session_date DESC", [p.id])).rows;
    const img = await QRCode.toDataURL(C.pidQr(p.pid), { errorCorrectionLevel: "M", margin: 2, width: 420 });
    const log = (await pool.query("SELECT * FROM audit_log WHERE entity = 'corp_participant' AND entity_id = $1 ORDER BY at DESC LIMIT 20", [p.pid])).rows;
    res.send(page(req, p.full_name, `<div class="grid">
      <section class="card c8"><h2>${h(p.full_name)}${C.noExpTag(p, h)} <span class="badge">${h(p.pid)}</span></h2><p class="lead">${coChip(co)} · joined ${fmtDate(p.joined)} · ${hist.length} sessions · source: ${h(p.source || "—")}${p.cycling_answer ? `<br><span class="muted">Cycling level: ${h(p.cycling_answer)}</span>` : ""}</p>
        <div class="cp-contact">
          <div class="cp-ci"><span class="cp-cl">Mobile</span>${p.mobile ? `<span class="cp-cv">${h(p.mobile)}</span><span class="cp-acts">${telActs(p.mobile)}</span>` : '<span class="muted">Not on file</span>'}</div>
          <div class="cp-ci"><span class="cp-cl">Emergency contact</span>${hasEm(p) ? `<span class="cp-cv">${h(p.emergency_contact_name || "—")}${p.emergency_contact_phone ? ` · ${h(p.emergency_contact_phone)}` : ""}</span><span class="cp-acts">${telActs(p.emergency_contact_phone, false)}</span>` : '<span class="cp-miss"><span class="cp-dot" aria-hidden="true"></span>Not on file</span>'}</div>
        </div>
        <form class="form" method="post" action="/corporate/participants/${encodeURIComponent(p.pid)}">
          <div class="row2"><label>Full name<input name="full_name" value="${h(p.full_name)}" required maxlength="120"></label><label>Work email<input type="email" name="email" value="${h(p.email)}" maxlength="160"></label></div>
          <div class="row2"><label>Community<select name="community"><option value="">Not recorded</option>${[...C.COMMUNITIES, "Other"].map((x) => opt(x, x, p.community)).join("")}</select></label>
            <label>Gender<select name="gender"><option value="">Not recorded</option>${["Female", "Male"].map((x) => opt(x, x, p.gender)).join("")}</select></label></div>
          <div class="row2"><label>Height (cm)<input type="number" name="height_cm" min="120" max="210" value="${h(p.height_cm || "")}"></label><label>Bike size<input name="bike_size" value="${h(p.bike_size)}" maxlength="30"></label></div>
          <div class="row2"><label>Saddle height (cm)<input type="number" name="saddle_cm" min="40" max="110" step="0.5" inputmode="decimal" value="${p.saddle_cm != null ? h(+p.saddle_cm) : ""}"></label><span></span></div>
          <div class="row2"><label>Bike type<input name="bike_type" value="${h(p.bike_type || "")}" maxlength="30" placeholder="Road, Hybrid, Mountain"></label><label>Mobile<input name="mobile" value="${h(p.mobile || "")}" maxlength="30" inputmode="tel" autocomplete="off" placeholder="05x xxx xxxx"></label></div>
          <div class="row2"><label>Emergency contact name<input name="emergency_contact_name" value="${h(p.emergency_contact_name || "")}" maxlength="120" autocomplete="off"></label><label>Emergency contact phone<input name="emergency_contact_phone" value="${h(p.emergency_contact_phone || "")}" maxlength="30" inputmode="tel" autocomplete="off" placeholder="05x xxx xxxx"></label></div>
          <div class="row2"><label>Status<select name="status">${["Active", "Inactive"].map((x) => opt(x, x, p.status)).join("")}</select></label></div>
          <label>Notes<input name="notes" value="${h(p.notes)}" maxlength="300"></label>
          <button class="btn primary">Save</button></form></section>
      <section class="card c4"><h2>Personal QR code</h2><p class="lead">A ride lead scans this at <a href="/corporate/scan">Corporate → Scan</a>. It holds ${h(C.pidQr(p.pid))}.</p>
        <div class="qrbox"><img src="${img}" alt="QR code for ${h(p.pid)}"><span class="id">${h(p.pid)}</span></div>
        <div class="toolbar" style="margin:10px 0 0">${qrBtn(p, req.originalUrl)}<a class="btn" href="${img}" download="${h(p.pid)}.png">Download PNG</a></div>
        ${p.qr_sent_at ? `<p class="hint" style="margin:6px 0 0">QR code sent ${h(fmtDate(new Date(p.qr_sent_at).toISOString().slice(0, 10)))}.</p>` : ""}
        ${user(req).role === "admin" ? `<h2 style="margin-top:16px">Merge a duplicate</h2><p class="lead">Moves the other record's sessions here and removes it.</p>
          <form class="form" method="post" action="/corporate/participants/${encodeURIComponent(p.pid)}/merge" data-confirm="Merge the other record into ${h(p.full_name)}? This can't be undone."><label>Other ID<input name="other" required placeholder="${h(co.code)}-0000"></label><button class="btn danger">Merge into this person</button></form>
          <h2 style="margin-top:16px">Delete this person</h2><p class="lead">Removes ${h(p.full_name)} from the list${hist.length ? ` and their ${hist.length} session${hist.length === 1 ? "" : "s"} from the attendance` : ""}. Use it for test or mistaken entries; to keep their history, set Status to Inactive instead.</p>
          <form method="post" action="/corporate/participants/${encodeURIComponent(p.pid)}/delete" data-confirm="Delete ${h(p.full_name)} (${h(p.pid)})${hist.length ? ` and their ${hist.length} attended session${hist.length === 1 ? "" : "s"}` : ""}? This can't be undone."><button class="btn danger">Delete ${h(p.pid)}</button></form>` : ""}</section>
      <section class="card c12"><h2>Sessions attended</h2>${table(["Date", "Session", "Activity", "How"], hist.map((s) => [fmtDate(s.session_date), raw(sessLink(s, co)), s.kind, s.method]), { empty: "No sessions yet." })}</section>
      ${log.length ? `<section class="card c12"><h2>Change history</h2>${table(["When", "Who", "What"], log.map((a) => [require("./views").fmtTs(a.at), a.actor || "", a.action]))}</section>` : ""}
    </div>`, { active: "/corporate/participants", scripts: '<script src="/qrcopy.js"></script>' }));
  }));
  app.post("/corporate/participants/:pid", S, wrap(async (req, res) => {
    const L = await loadParticipant(req); if (!L) return res.redirect("/corporate/participants");
    const b = req.body, back = "/corporate/participants/" + encodeURIComponent(L.p.pid);
    if (!R.clean(b.full_name)) { setFlash(req, "err", "The name can't be empty."); return res.redirect(back); }
    if (b.email && !R.EMAIL_RE.test(R.normEmail(b.email))) { setFlash(req, "err", "That email doesn't look right."); return res.redirect(back); }
    const upd = { full_name: R.clean(b.full_name), name_key: C.nameKey(b.full_name), email: R.normEmail(b.email) || null, community: R.clean(b.community) || null, gender: R.clean(b.gender) || null,
      bike_size: R.clean(b.bike_size) || null, bike_type: R.clean(b.bike_type).slice(0, 30) || null, height_cm: (+b.height_cm >= 120 && +b.height_cm <= 210) ? Math.round(+b.height_cm) : null, ...("saddle_cm" in b ? { saddle_cm: saddle(b.saddle_cm) } : {}), status: b.status === "Inactive" ? "Inactive" : "Active", notes: R.clean(b.notes) || null,
      ...("mobile" in b ? contactFields(b) : {}) };
    await tx(async (c) => {
      const k = Object.keys(upd);
      await c.query(`UPDATE corp_participants SET ${k.map((x, i) => `${x} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [L.p.id, ...k.map((x) => upd[x])]);
      await audit(c, actor(req), "corp.participant.update", "corp_participant", L.p.pid, Object.fromEntries(Object.keys(upd).map((x) => [x, L.p[x]])), upd);
    });
    setFlash(req, "ok", "Saved.");
    res.redirect(back);
  }));
  // bike type and size from Sign-ups & bikes or a Who's coming card: saved on the person, so every later ride shows them
  app.post("/corporate/participants/:pid/bike", S, wrap(async (req, res) => {
    const L = await loadParticipant(req), b = req.body || {};
    const back = /^\/corporate\/[^\s#]*$/.test(String(b.back || "")) && !String(b.back).startsWith("//") ? String(b.back) : "/corporate/coming";
    if (!L) return res.redirect(303, back);
    const upd = { bike_type: R.clean(b.bike_type).slice(0, 30) || null, bike_size: R.clean(b.bike_size).slice(0, 20) || null };
    await tx(async (c) => {
      await c.query("UPDATE corp_participants SET bike_type = $2, bike_size = $3, updated_at = now() WHERE id = $1", [L.p.id, upd.bike_type, upd.bike_size]);
      await audit(c, actor(req), "corp.bikeSize", "corp_participant", L.p.pid, { bike_type: L.p.bike_type, bike_size: L.p.bike_size }, upd);
    });
    if (req.get("accept") === "application/json") return res.json({ ok: true, ...upd });
    setFlash(req, "ok", `${L.p.full_name}: bike saved${upd.bike_type || upd.bike_size ? ` (${[upd.bike_type, upd.bike_size && "size " + upd.bike_size].filter(Boolean).join(", ")})` : ""}. It shows for her next rides too.`);
    res.redirect(303, back);
  }));
  // saddle height (cm), set on the phone from Who's coming / the scanner; kept on her record for the next rides
  app.post("/corporate/participants/:pid/saddle", S, wrap(async (req, res) => {
    const L = await loadParticipant(req), b = req.body || {}, json = /json/.test(req.get("accept") || "");
    const back = /^\/corporate\/[^\s#]*$/.test(String(b.back || "")) && !String(b.back).startsWith("//") ? String(b.back) : "/corporate/coming";
    if (!L) return json ? res.status(404).json({ ok: false }) : res.redirect(303, back);
    const v = saddle(b.saddle_cm);
    if (R.clean(b.saddle_cm) && v == null) { if (json) return res.status(400).json({ ok: false, error: "Enter the saddle height in cm, e.g. 72.5" }); setFlash(req, "err", "Enter the saddle height in cm, e.g. 72.5"); return res.redirect(303, back); }
    await tx(async (c) => {
      await c.query("UPDATE corp_participants SET saddle_cm = $2, updated_at = now() WHERE id = $1", [L.p.id, v]);
      await audit(c, actor(req), "corp.saddle", "corp_participant", L.p.pid, { saddle_cm: L.p.saddle_cm }, { saddle_cm: v });
    });
    if (json) return res.json({ ok: true, saddle_cm: v });
    setFlash(req, "ok", v == null ? `${L.p.full_name}: saddle height cleared.` : `${L.p.full_name}: saddle height ${v} cm saved for her next rides.`);
    res.redirect(303, back);
  }));
  app.post("/corporate/participants/:pid/delete", A, wrap(async (req, res) => {
    const L = await loadParticipant(req); if (!L) return res.redirect("/corporate/participants");
    const uid = await tx(async (c) => {
      const w = await U.watch(c, [["corp_participants", "id = $1", [L.p.id]], ...["corp_attendance", "corp_points", "corp_season_members"].map((t) => [t, "participant_id = $1", [L.p.id]])]);
      const n = (await c.query("SELECT count(*)::int n FROM corp_attendance WHERE participant_id = $1", [L.p.id])).rows[0].n;
      await c.query("DELETE FROM corp_participants WHERE id = $1", [L.p.id]); // their attendance goes with them
      await audit(c, actor(req), "corp.participant.delete", "corp_participant", L.p.pid, L.p, { sessionsRemoved: n });
      return U.save(c, actor(req), `${L.p.full_name} (${L.p.pid}) deleted`, w);
    });
    setFlash(req, "ok", `${L.p.full_name} (${L.p.pid}) deleted.`, uid);
    res.redirect("/corporate/participants?company=" + L.co.code);
  }));
  app.post("/corporate/participants/:pid/merge", A, wrap(async (req, res) => {
    const L = await loadParticipant(req); if (!L) return res.redirect("/corporate/participants");
    const other = R.clean(req.body.other).toUpperCase(), back = "/corporate/participants/" + encodeURIComponent(L.p.pid);
    const msg = await tx(async (c) => {
      const o = (await c.query("SELECT * FROM corp_participants WHERE pid = $1 AND company = $2", [other, L.p.company])).rows[0];
      if (!o || o.id === L.p.id) return "Choose another participant from the same company.";
      const moved = await c.query("UPDATE corp_attendance SET participant_id = $1 WHERE participant_id = $2 AND session_id NOT IN (SELECT session_id FROM corp_attendance WHERE participant_id = $1)", [L.p.id, o.id]);
      await c.query("DELETE FROM corp_participants WHERE id = $1", [o.id]);
      await c.query("UPDATE corp_participants SET email = coalesce(email, $2), community = coalesce(community, $3), gender = coalesce(gender, $4), joined = least(joined, $5), updated_at = now() WHERE id = $1", [L.p.id, o.email, o.community, o.gender, o.joined]);
      await audit(c, actor(req), "corp.participant.merge", "corp_participant", L.p.pid, o, { merged: o.pid, sessionsMoved: moved.rowCount });
      return null;
    });
    setFlash(req, msg ? "err" : "ok", msg || `Merged ${other} into ${L.p.pid}.`);
    res.redirect(back);
  }));

  // ===================================================== QR codes
  app.get("/corporate/qr", S, wrap(async (req, res) => {
    const list = await C.companiesFor(user(req)), isAdmin = user(req).role === "admin";
    const cards = await Promise.all(list.map(async (co) => {
      const url = qrUrl(req, co), img = await QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 2, width: 420 });
      return `<section class="card c4" style="display:grid;gap:10px;align-content:start"><h2>${coChip(co)}</h2>
        <p class="muted" style="margin:0;font-size:13px">${co.checkin_mode === "self" ? "Self check-in: staff scan this and type their name." : "Staff scan this once to get their own QR code and ID. Attendance is taken by scanning their personal code."}</p>
        <div class="poster" style="--co:${h(co.color)}"><img src="${img}" alt="QR code for ${h(co.name)}"><p><b>${co.checkin_mode === "self" ? "Scan to check in" : "Scan to get your personal QR code"}</b></p></div>
        <p class="muted" style="font-size:13px;overflow-wrap:anywhere;margin:0">${h(url)}</p>
        <div class="toolbar" style="margin:0"><a class="btn primary" href="/corporate/qr/${h(co.code)}/poster">Print poster</a><a class="btn" href="${img}" download="${h(co.code)}-check-in-QR.png">Download PNG</a><button class="btn" data-copy="${h(url)}">Copy link</button></div>
        <div class="toolbar" style="margin:0"><a class="btn ghost" href="/corporate/qr/${h(co.code)}/cards">Print personal QR cards (all participants)</a></div>
        ${isAdmin ? `<form method="post" action="/corporate/qr/${h(co.code)}/rotate" data-confirm="Make a new link? The old QR code for ${h(co.name)} stops working straight away."><button class="btn danger tblbtn">Replace this QR code</button></form>` : ""}</section>`;
    }));
    res.send(page(req, "Corporate QR codes", `
      <section class="card"><h2>QR codes for corporate staff</h2>
        <p class="lead"><b>Every staff member has their own QR code and ID number</b> (for example NMDC-0012). They keep it on their phone or as a printed card and show it at every ride; the ride lead scans it at <a href="/corporate/scan">Corporate → Scan</a>, and the attendance is saved on their record.</p>
        <p class="lead"><b>How staff get their code:</b> share the company link or poster below. They scan it once, type their name and work email, and their personal QR code and ID appear on screen to save. They can come back to the same link any time to see the code again and their attendance record. You can also print a card for everyone.</p>
        <p class="lead" style="margin-bottom:0">Forgot the code? The ride lead types their ID or ticks their name on the session page.</p></section>
      <div class="grid">${cards.join("")}</div>`, { active: "/corporate/qr" }));
  }));
  app.get("/corporate/qr/:code/poster", S, wrap(async (req, res) => {
    const co = (await C.companiesFor(user(req))).find((x) => x.code === req.params.code); if (!co) return res.redirect("/corporate/qr");
    const img = await QRCode.toDataURL(qrUrl(req, co), { errorCorrectionLevel: "M", margin: 2, width: 720 });
    res.send(page(req, co.name + " poster", `<div class="toolbar noprint"><button class="btn primary" data-print>Print</button><a class="btn" href="/corporate/qr">Back</a></div>
      <div class="poster" style="--co:${h(co.color)};max-width:620px;margin:0 auto"><p style="letter-spacing:.08em;text-transform:uppercase;font-size:13px">Corporate Cycling Programme</p>
        ${co.checkin_mode === "self" ? `<h3>${h(co.name)} ride check-in</h3><img src="${img}" alt="Check-in QR code"><p style="font-size:18px"><b>1.</b> Open your phone camera &nbsp; <b>2.</b> Scan &nbsp; <b>3.</b> Enter your name</p>`
    : `<h3>${h(co.name)} · get your personal QR code</h3><img src="${img}" alt="QR code"><p style="font-size:18px"><b>1.</b> Scan with your phone camera &nbsp; <b>2.</b> Enter your name and work email &nbsp; <b>3.</b> Save your QR code</p><p style="font-size:16px">Show your personal QR code to the ride lead at every ride.</p>`}
        <p class="muted">${(await C.schedules(pool, [co.code])).map((x) => h(C.schedName(x, co) + ": " + C.scheduleText(x))).join("<br>") || h(co.ride_days)}${co.location ? "<br>" + h(co.location) : ""}</p><p style="font-size:12px;color:#666">Cycling Development · Powered by Aurora</p></div>`, { active: "/corporate/qr", wide: false }));
  }));
  app.get("/corporate/qr/:code/cards", S, wrap(async (req, res) => {
    const co = (await C.companiesFor(user(req))).find((x) => x.code === req.params.code); if (!co) return res.redirect("/corporate/qr");
    const ps = (await pool.query("SELECT * FROM corp_participants WHERE company = $1 AND status = 'Active' ORDER BY full_name", [co.code])).rows;
    const cards = await Promise.all(ps.map(async (p) => `<div class="qr-card"><img src="${await QRCode.toDataURL(C.pidQr(p.pid), { margin: 1, width: 280 })}" alt=""><b>${h(p.full_name)}</b><span>${h(p.pid)} · ${h(co.name)}</span></div>`));
    res.send(page(req, co.name + " QR cards", `<div class="toolbar noprint"><button class="btn primary" data-print>Print cards</button><a class="btn" href="/corporate/qr">Back</a><span class="muted">${ps.length} active participants. Cut out and hand out, or send each person their own code from their page.</span></div><div class="qr-cards">${cards.join("")}</div>`, { active: "/corporate/qr" }));
  }));
  app.post("/corporate/qr/:code/rotate", A, wrap(async (req, res) => {
    await pool.query("UPDATE corp_companies SET checkin_token = $2 WHERE code = $1", [req.params.code, C.token()]);
    await audit(pool, actor(req), "corp.qr.rotate", "corp_company", req.params.code, null, null, "New check-in link");
    setFlash(req, "ok", "New QR code made. Print and share the new one.");
    res.redirect("/corporate/qr");
  }));

  // ===================================================== public self check-in (no sign-in)
  async function companyByToken(t) { return (await pool.query("SELECT * FROM corp_companies WHERE checkin_token = $1 AND active", [String(t || "")])).rows[0]; }
  /** Short privacy note shown wherever staff type their details. */
  const privacyNote = (co) => `<p class="muted" style="margin:0;font-size:12.5px;line-height:1.45">Privacy: your name, work email and the sessions you attend are used only to run the ${h(co.name)} cycling programme and to report on it. Only the Cycling Development team sees names; reports for ${h(co.name)} management and sponsors show totals only. Community and gender are optional. To correct or remove your details, ask your ride lead or the Cycling Development team.</p>`;
  const domains = (co) => String(co.email_domain || "").toLowerCase().split(/[\s,;]+/).map((d) => d.replace(/^@/, "")).filter(Boolean);
  const domainOk = (co, email) => !domains(co).length || domains(co).some((d) => email.endsWith("@" + d));
  function checkinForm(co, sessions, v = {}, err) {
    const many = sessions.length > 1;
    return `<section class="card" style="display:grid;gap:12px">
      <div class="checkin-hero"><p class="muted" style="margin:0;letter-spacing:.06em;text-transform:uppercase;font-size:12px">Corporate Cycling Programme</p><h2 style="font-size:24px">${coChip(co)} check-in</h2><p class="lead" style="margin:0">${fmtDate(R.todayLocal())}</p></div>
      ${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}
      ${sessions.length ? `<form class="form" method="post" id="checkin">
        ${many ? `<fieldset style="border:0;padding:0;margin:0;display:grid;gap:6px"><legend style="font-weight:600;margin-bottom:4px">Which session?</legend>${sessions.map((s, i) => `<label class="check"><input type="radio" name="session" value="${h(C.sessionValue(s))}" ${i === 0 ? "checked" : ""}> <span>${h(label(s, co))}</span></label>`).join("")}</fieldset>` : `<input type="hidden" name="session" value="${h(C.sessionValue(sessions[0]))}"><p style="margin:0"><b>${h(label(sessions[0], co))}</b></p>`}
        <label>Your full name<input name="full_name" required maxlength="120" value="${h(v.full_name)}" autocomplete="name"></label>
        <label>Work email <span class="hint">(helps us find you; optional)</span><input name="email" type="email" maxlength="160" value="${h(v.email)}" autocomplete="email"></label>
        <details><summary>First time? Tell us a little more</summary><div class="row2" style="margin-top:8px">
          <label>Community<select name="community"><option value="">Prefer not to say</option>${C.COMMUNITIES.map((x) => opt(x, x, v.community)).join("")}<option ${v.community === "Other" ? "selected" : ""}>Other</option></select></label>
          <label>Gender<select name="gender"><option value="">Prefer not to say</option>${["Female", "Male"].map((x) => opt(x, x, v.gender)).join("")}</select></label></div></details>
        <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-5000px" aria-hidden="true">
        <button class="btn primary big">Check in</button>${privacyNote(co)}</form>`
    : `<div class="alert info"><span class="ic">i</span><span>There's no ${h(co.name)} session to check in to today.</span></div>`}
    </section>`;
  }
  function myQrForm(co, v = {}, err) {
    return `<section class="card" style="display:grid;gap:12px">
      <div class="checkin-hero"><p class="muted" style="margin:0;letter-spacing:.06em;text-transform:uppercase;font-size:12px">Corporate Cycling Programme</p><h2 style="font-size:24px">${coChip(co)} personal QR code</h2>
        <p class="lead" style="margin:0">Get your own QR code and ID number. Show it to the ride lead at every ride to record your attendance. Already have one? Enter the same details to see it again with your attendance record.</p></div>
      ${err ? `<div class="flash err" role="alert">${h(err)}</div>` : ""}
      <form class="form" method="post" id="checkin">
        <label>Your full name<input name="full_name" required maxlength="120" value="${h(v.full_name)}" autocomplete="name"></label>
        <label>Work email${domains(co).length ? ` <span class="hint">(ending ${h(domains(co).map((d) => "@" + d).join(" or "))})</span>` : ""}<input name="email" type="email" required maxlength="160" value="${h(v.email)}" autocomplete="email"></label>
        ${co.qr_access === "list" ? "" : `<details><summary>First time? Tell us a little more</summary><div class="row2" style="margin-top:8px">
          <label>Community<select name="community"><option value="">Prefer not to say</option>${C.COMMUNITIES.map((x) => opt(x, x, v.community)).join("")}<option ${v.community === "Other" ? "selected" : ""}>Other</option></select></label>
          <label>Gender<select name="gender"><option value="">Prefer not to say</option>${["Female", "Male"].map((x) => opt(x, x, v.gender)).join("")}</select></label></div></details>`}
        <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-5000px" aria-hidden="true">
        <button class="btn primary big">Show my QR code</button>${privacyNote(co)}</form></section>`;
  }
  app.get("/c/:token", wrap(async (req, res) => {
    const co = await companyByToken(req.params.token);
    if (!co) return res.status(404).send(page(req, "Check-in", `<section class="card"><h2>This link isn't active</h2><p class="lead">Ask your ride leader for the current QR code.</p></section>`, { wide: false }));
    if (co.checkin_mode !== "self") return res.send(page(req, co.name + " personal QR code", myQrForm(co), { wide: false, scripts: `<script src="/checkin.js"></script>` }));
    const ss = await C.todaysSessions(pool, co);
    res.send(page(req, co.name + " check-in", checkinForm(co, ss), { wide: false, scripts: `<script src="/checkin.js"></script>` }));
  }));
  app.post("/c/:token", limit("corpcheckin", 30, 60 * 60e3), wrap(async (req, res) => {
    const co = await companyByToken(req.params.token);
    if (!co) return res.redirect("/c/" + encodeURIComponent(req.params.token));
    const b = req.body || {};
    if (b.website) return res.redirect("/c/" + encodeURIComponent(req.params.token));
    if (co.checkin_mode !== "self") return myQrPost(req, res, co, b);
    const ss = await C.todaysSessions(pool, co);
    const again = (err) => res.send(page(req, co.name + " check-in", checkinForm(co, ss, b, err), { wide: false, scripts: `<script src="/checkin.js"></script>` }));
    if (!ss.length) return again(null);
    if (R.clean(b.full_name).length < 3) return again("Please enter your full name.");
    if (b.email && !R.EMAIL_RE.test(R.normEmail(b.email))) return again("Please check your email address.");
    const target = ss.find((s) => C.sessionValue(s) === String(b.session)) || ss[0];
    const out = await tx(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["corp|" + co.code + "|" + R.todayLocal()]);
      const s = await C.resolveSession(c, C.sessionValue(target), { by: "QR self check-in" });
      let p = await C.findParticipant(c, co.code, { email: b.email, name: b.full_name }), created = false;
      if (!p) { p = await C.createParticipant(c, { ...b, company: co.code, community: [...C.COMMUNITIES, "Other"].includes(b.community) ? b.community : "", gender: ["Female", "Male"].includes(b.gender) ? b.gender : "" }, "public", "QR self check-in"); created = true; }
      else if (b.email && !p.email) await c.query("UPDATE corp_participants SET email = $2, updated_at = now() WHERE id = $1", [p.id, R.normEmail(b.email)]);
      const r = await C.markAttendance(c, s, p, "QR self check-in", "public");
      return { ...r, p, s, created };
    });
    if (out.status === "error") return again(out.message);
    const first = out.p.full_name.split(" ")[0];
    res.send(page(req, "Checked in", `<section class="card checkin-hero" style="padding:28px 16px">
      <div class="big-tick" aria-hidden="true">✓</div><h2 style="font-size:26px">${out.status === "ok" ? `Thanks, ${h(first)}!` : `You're already in, ${h(first)}`}</h2>
      <p class="lead" style="margin:0">${h(C.sessionName(out.s, co))} · ${fmtDate(out.s.session_date)}</p>
      <p style="margin:6px 0 0">${out.created ? "Welcome to the programme. 🎉" : out.total > 1 ? `That's session number ${out.total} for you.` : ""}</p>
      <p class="muted" style="font-size:13px">Have a great ride.</p></section>`, { wide: false }));
  }));

  /**
   * Personal QR code for a staff member. Found by work email, or by name when no email is on file yet.
   * A name whose record already has a different email is refused, so nobody can pull up someone else's code.
   */
  async function myQrPost(req, res, co, b) {
    const again = (err) => res.send(page(req, co.name + " personal QR code", myQrForm(co, b, err), { wide: false, scripts: `<script src="/checkin.js"></script>` }));
    const email = R.normEmail(b.email);
    if (R.clean(b.full_name).length < 3) return again("Please enter your full name.");
    if (!R.EMAIL_RE.test(email)) return again("Please enter your work email.");
    if (!domainOk(co, email)) return again(`Please use your ${co.name} work email (ending ${domains(co).map((d) => "@" + d).join(" or ")}).`);
    const out = await tx(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["corpqr|" + co.code]);
      let p = await C.findParticipant(c, co.code, { email }), created = false;
      // list only: the email must already be on the company's staff list
      if (!p && co.qr_access === "list") return { err: `We couldn't find ${email} on the ${co.name} programme list. Check the spelling, or ask your ride lead to add you.` };
      if (!p) {
        const byName = await C.findParticipant(c, co.code, { name: b.full_name });
        if (byName && byName.email && byName.email !== email) return { err: "We have a different email for this name. Use the email you registered with, or ask your ride lead to show your code." };
        if (byName) { await c.query("UPDATE corp_participants SET email = $2, updated_at = now() WHERE id = $1", [byName.id, email]); p = { ...byName, email }; }
      }
      if (!p) { p = await C.createParticipant(c, { ...b, email, company: co.code, community: [...C.COMMUNITIES, "Other"].includes(b.community) ? b.community : "", gender: ["Female", "Male"].includes(b.gender) ? b.gender : "" }, "public", "Personal QR request"); created = true; }
      const hist = (await c.query("SELECT s.* FROM corp_attendance a JOIN corp_sessions s ON s.id = a.session_id WHERE a.participant_id = $1 ORDER BY s.session_date DESC", [p.id])).rows;
      await audit(c, "public", "corp.qr.view", "corp_participant", p.pid, null, null, created ? "New participant" : null);
      return { p, created, hist };
    });
    if (out.err) return again(out.err);
    const { p, hist } = out;
    const img = await QRCode.toDataURL(C.pidQr(p.pid), { errorCorrectionLevel: "M", margin: 2, width: 560 });
    const thisYear = hist.filter((s) => String(s.session_date).startsWith(R.todayLocal().slice(0, 4))).length;
    res.send(page(req, "My QR code", `<section class="card" style="display:grid;gap:12px">
      <div class="checkin-hero"><h2 style="font-size:24px">${out.created ? `Welcome, ${h(p.full_name.split(" ")[0])}!` : `Hi ${h(p.full_name.split(" ")[0])}`}</h2>
        <p class="lead" style="margin:0">This is your personal QR code. Show it to the ride lead at every ride.</p></div>
      <div class="poster" style="--co:${h(co.color)}"><img src="${img}" alt="Your QR code"><p style="font-size:22px;font-weight:700;letter-spacing:.04em">${h(p.pid)}</p><p>${h(p.full_name)} · ${h(co.name)}</p></div>
      <a class="btn primary big" href="${img}" download="${h(p.pid)}-QR.png" style="justify-content:center">Download my QR code</a>
      <p class="muted" style="margin:0;font-size:13px">Tip: take a screenshot too, or add it to your phone's photos. Your ID number is ${h(p.pid)}; if you forget your phone, tell the ride lead your ID.</p></section>
    <section class="card"><h2>My attendance</h2>
      <div class="tiles" style="margin:8px 0 12px">${tile("Sessions attended", nf(hist.length), "All time")}${tile("This year", nf(thisYear), R.todayLocal().slice(0, 4))}${tile("Last session", hist[0] ? fmtDate(hist[0].session_date) : "—", hist[0] ? C.sessionName(hist[0], co) : "Not yet")}</div>
      ${table(["Date", "Session"], hist.slice(0, 20).map((s) => [fmtDate(s.session_date), C.sessionName(s, co)]), { empty: "No sessions yet. See you at the next ride!" })}</section>`, { wide: false }));
  }

  // ===================================================== staff scanner (personal QR codes)
  app.get("/corporate/scan", S, wrap(async (req, res) => {
    const list = await C.companiesFor(user(req));
    const today = R.todayLocal();
    const options = [];
    for (const co of list) for (const s of await C.todaysSessions(pool, co)) options.push({ v: C.sessionValue(s), co: co.code, label: `${co.name} · ${label(s, co)}` });
    const coming = options.length ? await scanComing(req) : { html: "" };
    res.set("Cache-Control", "no-store").send(page(req, "Scan corporate QR", `
      <section class="card narrow"><h2>Scan personal QR codes</h2><p class="lead">Scan each staff member's personal code (it starts with CORP-) to record their attendance. For the WMF community, use <a href="/scan">WMF → Scan QR</a>.</p>
        ${options.length ? `<label class="f" style="display:grid;gap:4px"><span>Session today</span><select id="corpSession" class="inp">${options.map((o) => `<option value="${h(o.v)}" data-co="${h(o.co)}">${h(o.label)}</option>`).join("")}</select></label>`
    : `<div class="alert info"><span class="ic">i</span><span>No corporate session today (${fmtDate(today)}). Add it on the <a href="/corporate/schedule">Schedule</a> or <a href="/corporate/rides">Rides &amp; events</a> to scan into it.</span></div>`}</section>
      ${options.length ? `<section class="card narrow" style="display:grid;gap:12px"><div id="reader" aria-label="Camera"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center"><button class="btn primary big" id="start">Start camera</button><button class="btn big" id="stop" hidden>Stop camera</button></div>
        <div id="result" class="scan-result" hidden aria-live="assertive"></div></section>
      <section class="card narrow"><h2>Forgot their QR code?</h2><p class="lead">Type their ID number (e.g. NMDC-0012, or just "nmdc 12"). You can also tick names on the <a href="/corporate/attendance">session page</a>.</p>
        <form class="toolbar" id="byId" style="margin:0"><input class="inp" id="pidInput" placeholder="ID number" autocomplete="off" style="max-width:220px" aria-label="ID number"><button class="btn primary">Check in</button></form></section>
      <section class="card narrow"><details id="newRider"><summary><h2 style="display:inline">New rider? Register</h2></summary>
        <p class="lead" style="margin-top:8px">Adds them to the company's list, checks them in, and gives you their QR code to send.</p>
        <form id="corpWalkin" class="form">
          <label>Company<select name="company">${list.map((co) => opt(co.code, co.name, "")).join("")}</select></label>
          <label>Full name<input name="full_name" required maxlength="120" autocomplete="off"></label>
          <label>Mobile <span class="hint">(to send the QR code on WhatsApp)</span><input name="mobile" maxlength="30" inputmode="tel" autocomplete="off" placeholder="05x xxx xxxx"></label>
          <label>Work email <span class="hint">(optional)</span><input name="email" type="email" maxlength="160" autocomplete="off"></label>
          <button class="btn primary big">Register and check in</button></form>
        <div id="newDone" hidden></div></details></section>` : ""}`.replace('<section class="card narrow"><h2>Forgot their QR code?</h2>',
      `<section class="card narrow sc-card sc-wc" id="wcBox" data-src="/corporate/scan/coming">${coming.html}</section>${SD.box("/api/corp/scanned", { mode: "corp", cls: "narrow" })}<section class="card narrow"><h2>Forgot their QR code?</h2>`),
    { active: "/corporate/scan", scripts: options.length ? `<script src="/vendor/html5-qrcode.min.js"></script><script src="/camhelp.js"></script><script src="/corpqr.js"></script><script src="/corp-scan.js"></script><script src="/scanwc.js"></script><script src="/scanned.js"></script><script src="/saddle.js"></script>` : "" }));
  }));
  // Who's coming inside the staff scanner (signed-in staff: contact details on tap)
  const scanComing = async (req) => {
    const v = await require("./whoscoming").scanBlock(await C.companiesFor(user(req)), req.query, { base: "/corporate/scan/coming", live: "/corporate/coming/arrived", staff: true });
    if (v.who.length) await audit(pool, actor(req), "corp.coming.view", "corp_ride", `${v.co.code}:${v.ride.key}`, null, null, `Viewed who's coming in the scanner (${v.who.length})`);
    return v;
  };
  app.get("/corporate/scan/coming", S, wrap(async (req, res) => res.set("Cache-Control", "no-store").send((await scanComing(req)).html)));
  /** What the phone needs to show and send a new rider's QR code. */
  async function sendKit(req, p, co) {
    const link = cqLink(req, p.pid);
    return { qr: await QRCode.toDataURL(C.pidQr(p.pid), { errorCorrectionLevel: "M", margin: 2, width: 420 }), qrUrl: link, phone: p.mobile || "", email: p.email || "",
      first: String(p.full_name || "").split(" ")[0], coName: co ? co.name : p.company };
  }
  app.post("/api/corp/walkin", S, wrap(async (req, res) => {
    const b = req.body || {}, list = await C.companiesFor(user(req)), co = list.find((x) => x.code === b.company);
    if (co && b.email && !domainOk(co, R.normEmail(b.email))) return res.json({ status: "error", message: `Use their ${co.name} work email (${domains(co).join(", ")}), or leave email empty.` });
    const out = await tx((c) => C.walkIn(c, { ...b, by: actor(req), codes: list.map((x) => x.code) }));
    if (out.status === "error") return res.json(out);
    res.json({ status: out.status, name: out.name, pid: out.pid, total: out.total, created: out.created, ...(await sendKit(req, out.participant, co)) });
  }));
  // who is already checked in to the chosen session: the ticked list on the scanner
  app.get("/api/corp/scanned", S, wrap(async (req, res) => res.set("Cache-Control", "no-store").json({ list: await SD.corporate(req.query.session, await C.companiesFor(user(req))) })));
  app.post("/api/corp/scan", S, wrap(async (req, res) => {
    const { code, session } = req.body || {};
    const codes = (await C.companiesFor(user(req))).map((x) => x.code);
    res.json(await tx((c) => C.corpScan(c, { code, session, by: actor(req), codes })));
  }));

  // ===================================================== report for management & sponsors
  app.get("/corporate/report", V, wrap(async (req, res) => {
    const u = user(req), sc = await scope(req), per = C.periodFromQuery({ period: "quarter", ...req.query });
    if (!sc.list.length) return res.redirect("/corporate");
    const st = await C.stats({ codes: sc.codes, start: per.start, end: per.end });
    const prevEnd = addDays(per.start, -1), days = Math.round((Date.parse(per.end) - Date.parse(per.start)) / 864e5) + 1;
    const pr = await C.stats({ codes: sc.codes, start: addDays(prevEnd, -(days - 1)), end: prevEnd });
    const k = st.k, kp = pr.k, who = sc.sel ? sc.sel.name : "All corporate partners";
    const ch = (a, b) => (b ? `${a - b >= 0 ? "+" : ""}${Math.round(((a - b) / b) * 100)}%` : a ? "New" : "—");
    const rowsK = [["Rides held", k.rideSessions, kp.rideSessions], ["Ride attendance", k.rideAttendance, kp.rideAttendance], ["Average riders per ride", k.avgPerRide, kp.avgPerRide, 1],
      ["Other activities & events", k.events, kp.events], ["Activity & event attendance", k.eventAttendance, kp.eventAttendance], ["Total attendance", k.attendance, kp.attendance],
      ["People taking part (named)", k.people, kp.people], ["New joiners", k.newJoiners, kp.newJoiners], ["Active participants (2+ in 90 days)", k.active, kp.active], ["Sessions cancelled", k.cancelled, kp.cancelled]];
    const months = st.months.filter((m) => m.inRange);
    const evs = st.sessions.filter((s) => s.kind !== C.RIDE);
    // plain-language highlights, built only from the numbers above
    const hl = [];
    if (k.attendance) hl.push(`${nf(k.attendance)} attendances across ${nf(k.rideSessions)} ride${k.rideSessions === 1 ? "" : "s"} and ${nf(k.events)} other ${k.events === 1 ? "activity" : "activities"}.`);
    if (kp.attendance) hl.push(`Total attendance ${k.attendance >= kp.attendance ? "rose" : "fell"} ${Math.abs(Math.round(((k.attendance - kp.attendance) / kp.attendance) * 100))}% compared with the previous ${days} days.`);
    if (k.newJoiners) hl.push(`${nf(k.newJoiners)} new joiner${k.newJoiners > 1 ? "s" : ""} took part for the first time.`);
    if (k.repeatRate != null && k.people) hl.push(`${pct(k.repeatRate)} of participants came to two or more sessions.`);
    if (k.cancelled) hl.push(`${nf(k.cancelled)} session${k.cancelled > 1 ? "s were" : " was"} cancelled (weather, holidays or other reasons).`);
    const best = months.filter((m) => m.attendance).sort((a, b) => b.attendance - a.attendance)[0];
    if (best && months.length > 1) hl.push(`Busiest month: ${monLabel(best.month, true)} with ${nf(best.attendance)} attendances.`);
    const chart = columns({ categories: months.map((m) => m.month), short: (m) => monLabel(m), height: 200, label: "Attendance by month",
      series: sc.codes.length > 1 ? sc.codes.map((code) => ({ name: sc.byCode[code].name, color: sc.byCode[code].color, values: months.map((m) => m.byCo[code]) }))
        : [{ name: "Rides", color: "#2f7fd6", values: months.map((m) => m.rideAttendance) }, { name: "Other activities & events", color: "#7b62cf", values: months.map((m) => m.eventAttendance) }] });
    res.send(page(req, "Corporate report", `
      <div class="toolbar noprint" style="align-items:center"><button class="btn primary" data-print>Print or save as PDF</button><a class="btn" href="/corporate/report.xlsx?${qs({ company: sc.sel && sc.sel.code, ...perQs(per) })}">Download Excel</a></div>
      ${periodControls(per, companySelect(sc))}
      <div class="report-wrap"><article class="a4" id="report">
        <h2>Corporate Cycling Programme · ${h(who)}</h2>
        <p class="meta">${h(per.label)} (${fmtDate(per.start)} – ${fmtDate(per.end < R.todayLocal() ? per.end : R.todayLocal())}) · compared with the previous ${days} days · prepared ${fmtDate(R.todayLocal())} by the Cycling Development department</p>
        <div class="kpis"><div><b>${nf(k.attendance)}</b><span>Total attendance</span></div><div><b>${nf(k.rideSessions)}</b><span>Rides held</span></div><div><b>${nf(k.avgPerRide, 1)}</b><span>Average riders per ride</span></div><div><b>${nf(k.newJoiners)}</b><span>New joiners</span></div></div>
        <h3>Highlights</h3>${hl.length ? `<ul>${hl.map((x) => `<li>${h(x)}</li>`).join("")}</ul>` : "<p>No sessions in this period.</p>"}
        <h3>Key figures</h3>${table(["Measure", h(per.label), "Previous period", "Change"], rowsK.map(([l, a, b, d]) => [l, nf(a, d || 0), nf(b, d || 0), ch(a || 0, b || 0)]), { num: [1, 2, 3] })}
        <h3>Attendance by month</h3>${chart}
        ${table(["Month", "Rides", "Ride attendance", "Activities & events", "Their attendance", "Total", "Cancelled"], months.map((m) => [monLabel(m.month), m.rides, m.rideAttendance, m.events, m.eventAttendance, m.attendance, m.cancelled]), { num: [1, 2, 3, 4, 5, 6] })}
        ${sc.codes.length > 1 ? `<h3>By company</h3>${table(["Company", "Rides", "Avg per ride", "Activities & events", "Total attendance", "People", "Active now"], st.byCompany.map((b) => [sc.byCode[b.code].name, b.sessions, nf(b.avg, 1), b.events, b.attendance, b.people, b.active]), { num: [1, 2, 3, 4, 5, 6] })}` : ""}
        <h3>Activities and events</h3>${table(["Date", "Company", "Activity", "Attendance", "Notes"], evs.map((s) => [fmtDate(s.d), sc.byCode[s.company].name, s.title || s.kind, s.status === "Cancelled" ? "Cancelled" : s.attendance, s.remarks || ""]), { num: [3], empty: "No other activities in this period." })}
        <h3>Community</h3><p>Emirati: ${nf(k.emirati)} · Expat: ${nf(k.expat)} · Not recorded: ${nf(k.unknownCommunity)}</p>
        <p class="foot">Attendance counts each person once per session. Sessions recorded only as a headcount (${nf(k.headcountOnly)} in this period) count their headcount. Active participants attended 2 or more sessions in the 90 days to the end of the period. ${STAFF.includes(u.role) ? "" : "This report contains no names."}</p>
      </article></div>`, { active: "/corporate/report" }));
  }));
  app.get("/corporate/report.xlsx", V, wrap(async (req, res) => {
    const sc = await scope(req), per = C.periodFromQuery({ period: "quarter", ...req.query });
    const buf = await require("./corpexport").reportWorkbook({ sc, per, named: STAFF.includes(user(req).role) });
    await audit(pool, actor(req), "corp.export.report", "corp_report", sc.sel ? sc.sel.code : "ALL", null, { period: per.label });
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").set("Content-Disposition", `attachment; filename="Corporate-report-${sc.sel ? sc.sel.code : "ALL"}-${per.start}-to-${per.end}.xlsx"`).send(buf);
  }));
  app.get("/corporate/export.xlsx", S, wrap(async (req, res) => {
    const sc = await scope(req);
    const buf = await require("./corpexport").trackerWorkbook({ sc });
    await audit(pool, actor(req), "corp.export.tracker", "corp_tracker", sc.sel ? sc.sel.code : "ALL", null, null);
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").set("Content-Disposition", `attachment; filename="CORPORATE_TRACKER_${sc.sel ? sc.sel.code : "UNIFIED"}_${R.todayLocal()}.xlsx"`).send(buf);
  }));

  // ===================================================== schedule: regular sessions per company (adjustable)
  const schedFields = (b) => ({
    kind: C.KINDS.includes(b.kind) ? b.kind : C.RIDE, title: R.clean(b.title).slice(0, 80),
    weekday: Math.min(6, Math.max(0, +b.weekday || 0)), week: C.WEEKS.some((w) => String(w[0]) === String(b.week)) ? +b.week : 0,
    start_time: /^\d{2}:\d{2}$/.test(b.start_time || "") ? b.start_time : null, location: R.clean(b.location) || null, map_url: /^https:\/\/\S+$/i.test(R.clean(b.map_url)) ? R.clean(b.map_url).slice(0, 300) : null,
    starts: /^\d{4}-\d{2}-\d{2}$/.test(b.starts || "") ? b.starts : R.todayLocal(), ends: /^\d{4}-\d{2}-\d{2}$/.test(b.ends || "") ? b.ends : null, slots: C.parseSlots(b.slots).join(",") || null,
    rent_bikes: b.rent_bikes !== "0",
    signup_close: /^\d{2}:\d{2}$/.test(b.signup_close || "") ? b.signup_close : "",
  });
  const schedRow = (x, co, action) => `<form class="inline-form" method="post" action="${action}" style="padding:8px 0;border-bottom:1px solid var(--line)">
      <select class="inp" name="kind" aria-label="Activity">${C.KINDS.map((k) => opt(k, k === C.RIDE ? "Ride" : k, x.kind)).join("")}</select>
      <input class="inp" name="title" value="${h(x.title)}" placeholder="Name (e.g. Aurora Yoga)" aria-label="Name" maxlength="80" style="width:170px">
      <select class="inp" name="week" aria-label="Which weeks">${C.WEEKS.map(([v, l]) => opt(v, l, x.week)).join("")}</select>
      <select class="inp" name="weekday" aria-label="Day">${C.WEEKDAYS_LONG.map((d, i) => opt(i, d, x.weekday)).join("")}</select>
      <input class="inp" type="time" name="start_time" value="${h(x.start_time)}" aria-label="Start time">
      <input class="inp" name="location" value="${h(x.location)}" placeholder="Location" aria-label="Location" maxlength="80" style="width:140px">
      <input class="inp" type="url" name="map_url" value="${h(x.map_url)}" placeholder="Map link (https://…)" aria-label="Map link for the meeting point" title="Optional: Google Maps link. On the sign-up page and in the confirmation email the meeting point opens this map." maxlength="300" style="width:170px">
      <input class="inp" name="slots" value="${h(String(x.slots || "").split(",").filter(Boolean).join(", "))}" placeholder="Timings, e.g. 18:00-19:00, 19:00-20:00" aria-label="Timings to choose from" title="Optional: timings people choose from when they sign up" maxlength="120" style="width:230px">
      <label class="muted" style="font-size:13px">From <input class="inp" type="date" name="starts" value="${h(x.starts || R.todayLocal())}"></label>
      <label class="muted" style="font-size:13px">Until <input class="inp" type="date" name="ends" value="${h(x.ends)}"></label>
      <select class="inp" name="rent_bikes" aria-label="Rental bikes on the sign-up" title="Show the rental bike option on the sign-up. Switch off for rides where nobody needs to book a bike.">${opt("1", "Rental bikes: on", x.rent_bikes === false ? "0" : "1")}${opt("0", "Rental bikes: off", x.rent_bikes === false ? "0" : "1")}</select>
      <label class="muted" style="font-size:13px" title="Sign-up on the link closes at this time on the ride day. Leave empty to keep it open until the ride.">Sign-up closes <input class="inp" type="time" name="signup_close" value="${h(x.signup_close == null ? (co.code === "NMDC" ? "14:00" : "") : x.signup_close)}"></label>
      ${x.id ? `<select class="inp" name="active" aria-label="On or paused">${opt("1", "On", x.active ? "1" : "0")}${opt("0", "Paused", x.active ? "1" : "0")}</select>
        <button class="btn tblbtn">Save</button><button class="btn tblbtn danger" name="action" value="delete" formnovalidate>Remove</button>` : `<button class="btn primary tblbtn">Add</button>`}
    </form>`;
  app.get("/corporate/schedule", S, wrap(async (req, res) => {
    const list = await C.companiesFor(user(req)), codes = list.map((x) => x.code), today = R.todayLocal();
    const all = await C.schedules(pool, codes, { all: true });
    const occ = await C.occurrences(pool, codes, addDays(today, -21), addDays(today, 56));
    const counts = new Map((await pool.query("SELECT session_id, count(*)::int n FROM corp_attendance WHERE session_id = ANY($1) GROUP BY session_id", [occ.filter((o) => o.session).map((o) => o.session.id)])).rows.map((r) => [r.session_id, r.n]));
    const bikeOv = new Map((await pool.query("SELECT company, ride_key, rent_on FROM corp_ride_rental WHERE company = ANY($1) AND rent_on IS NOT NULL AND ride_date >= $2", [codes, today])).rows.map((r) => [r.company + "|" + r.ride_key, r.rent_on]));
    const bikesOn = (o) => { const k = o.sc.company + "|" + `${o.date}_sc${o.sc.id}`; return bikeOv.has(k) ? bikeOv.get(k) : o.sc.rent_bikes !== false; };
    const blockedAll = (await pool.query("SELECT company, session_date AS d, remarks FROM corp_sessions WHERE company = ANY($1) AND status = 'Cancelled' AND session_date >= $2 ORDER BY session_date", [codes, today])).rows;
    const DOW3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], dow = (d) => DOW3[new Date(d + "T12:00:00Z").getUTCDay()];
    const dateRow = (o, co) => {
      const s = o.session, past = o.date < today, n = s ? counts.get(s.id) || 0 : 0;
      const status = s ? (s.status === "Cancelled" ? `No ride${s.remarks ? ": " + s.remarks : ""}` : `${s.status} · ${n || s.headcount || 0} attended`) : past ? "Nothing recorded" : o.date === today ? "Today · opens at the first scan" : "Planned";
      const act = s && s.status === "Cancelled"
        ? (n || past ? "" : `<form method="post" action="/corporate/schedule/${o.sc.id}/date" class="inline-form"><input type="hidden" name="date" value="${o.date}"><button class="btn tblbtn" name="action" value="restore">Unblock</button></form>`)
        : `${s ? `<a class="btn tblbtn" href="/corporate/session/${s.id}">Open</a>` : past || o.date === today ? `<form method="post" action="/corporate/sessions" class="inline-form"><input type="hidden" name="company" value="${h(co.code)}"><input type="hidden" name="session_date" value="${o.date}"><input type="hidden" name="kind" value="${h(o.sc.kind)}"><input type="hidden" name="title" value="${h(o.sc.title)}"><input type="hidden" name="status" value="Held"><button class="btn tblbtn">Record attendance</button></form>` : ""}
           ${(!s || !n) && !past ? `<form method="post" action="/corporate/schedule/${o.sc.id}/date" class="inline-form"><input type="hidden" name="date" value="${o.date}"><button class="btn tblbtn" name="action" value="cancel">Block</button></form>` : ""}
           ${!past && o.sc.kind === C.RIDE ? `<form method="post" action="/corporate/ridebikes" class="inline-form"><input type="hidden" name="sc" value="${o.sc.id}"><input type="hidden" name="date" value="${o.date}"><button class="btn tblbtn bk-tg${bikesOn(o) ? "" : " off"}" name="on" value="${bikesOn(o) ? "0" : "1"}" title="Rental bike option on the sign-up for this date">${bikesOn(o) ? "🚲 Bikes on" : "🚲 Bikes off"}</button></form>` : ""}`;
      return [fmtDate(o.date) + " " + dow(o.date), C.schedName(o.sc, co) + (o.sc.start_time ? " · " + o.sc.start_time : ""), raw(`<span class="status-chip st-${s ? s.status : past ? "Absent" : "Scheduled"}">${h(status)}</span>`), raw(act)];
    };
    // "No-ride dates": block a date in one step (date + reason), and the dates already blocked as chips with Unblock
    const blockBox = (co, dates) => {
      const next = dates.filter((o) => o.date >= today && !(o.session && o.session.status === "Cancelled")).map((o) => o.date);
      const blocked = [...new Map(blockedAll.filter((x) => x.company === co.code).map((x) => [x.d, x.remarks])).entries()];
      const id = "nr-" + co.code;
      return `<div class="nr-box"><h3>No-ride dates</h3>
        <form class="nr-form" method="post" action="/corporate/noride"><input type="hidden" name="company" value="${h(co.code)}">
          <label><span>Date</span><input class="inp" type="date" name="date" required min="${today}" list="${id}-d"></label>
          <datalist id="${id}-d">${[...new Set(next)].slice(0, 12).map((d) => `<option value="${d}">${dow(d)} ${h(fmtDate(d))}</option>`).join("")}</datalist>
          <label class="nr-why"><span>Reason <i class="muted">(optional, riders see it)</i></span><input class="inp" name="reason" maxlength="120" placeholder="e.g. Public holiday" list="nr-why"></label>
          <button class="btn primary tblbtn">Block date</button></form>
        ${blocked.length ? `<ul class="nr-list">${blocked.map(([d, why]) => `<li><span><b>${dow(d)} ${h(fmtDate(d))}</b>${why ? `<span class="muted"> · ${h(why)}</span>` : ""}</span>
          <form method="post" action="/corporate/noride"><input type="hidden" name="company" value="${h(co.code)}"><input type="hidden" name="date" value="${d}"><button class="btn tblbtn" name="action" value="unblock">Unblock</button></form></li>`).join("")}</ul>`
          : '<p class="muted nr-none">No dates blocked. Riders can sign up for every planned ride.</p>'}</div>`;
    };
    const cards = list.map((co) => {
      const mine = all.filter((x) => x.company === co.code), dates = occ.filter((o) => o.sc.company === co.code);
      return `<section class="card" id="${h(co.code)}"><h2>${coChip(co)}</h2>
        <p class="lead">${mine.filter((x) => x.active).map((x) => `<b>${h(C.schedName(x, co))}</b>: ${h(C.scheduleText(x))}`).join(" · ") || "No regular sessions yet."}</p>
        ${mine.some((x) => x.active) ? blockBox(co, dates) : ""}
        ${mine.map((x) => schedRow(x, co, `/corporate/schedule/${x.id}`)).join("")}
        <details style="margin-top:8px"><summary><b>Add a regular session</b></summary>${schedRow({ kind: C.RIDE, title: "", week: 0, weekday: 4, start_time: "", location: co.location || "", starts: today, ends: "", active: true }, co, `/corporate/schedule?company=${encodeURIComponent(co.code)}`)}</details>
        <h3 style="font-size:15px;margin-top:14px">Dates (last 3 weeks and next 8 weeks)</h3>
        <div class="sch-dates">${table(["Date", "Session", "Status", ""], dates.map((o) => dateRow(o, co)), { empty: "No planned dates in this window." })}</div></section>`;
    });
    res.send(page(req, "Corporate schedule", `
      <section class="card"><h2>Regular sessions</h2><p class="lead">Set each company's regular sessions once: which day, which week of the month (every week, or e.g. the 1st Thursday), time and place.
        On the day, the session appears on the scanner and the company link by itself, and opens at the first scan. Holiday or no ride that day? Use <b>No-ride dates</b> to block the date: the sign-up shows "No ride" and nobody can sign up; the rest of the schedule stays the same.
        "1st Thursday" means the first Thursday of the month (days 1–7), "2nd" days 8–14, and so on.</p></section>
      <datalist id="nr-why">${["Public holiday", "Weather", "Event on the island", "Ramadan / Eid", "Venue closed"].map((x) => `<option value="${x}">`).join("")}</datalist>
      ${cards.join("")}`, { active: "/corporate/schedule" }));
  }));
  async function schedAllowed(req, id) {
    const x = (await pool.query("SELECT * FROM corp_schedules WHERE id = $1", [+id || 0])).rows[0];
    return x && (await C.companiesFor(user(req))).some((c) => c.code === x.company) ? x : null;
  }
  app.post("/corporate/schedule", S, wrap(async (req, res) => {
    const co = (await C.companiesFor(user(req))).find((x) => x.code === req.query.company);
    if (!co) return res.redirect("/corporate/schedule");
    const f = schedFields(req.body), k = Object.keys(f);
    const r = (await pool.query(`INSERT INTO corp_schedules (company, ${k}) VALUES ($1, ${k.map((_, i) => "$" + (i + 2))}) RETURNING id`, [co.code, ...k.map((x) => f[x])])).rows[0];
    await audit(pool, actor(req), "corp.schedule.create", "corp_schedule", String(r.id), null, { company: co.code, ...f });
    setFlash(req, "ok", `Added: ${C.schedName(f, co)}, ${C.scheduleText(f)}.`);
    res.redirect("/corporate/schedule#" + co.code);
  }));
  app.post("/corporate/schedule/:id", S, wrap(async (req, res) => {
    const x = await schedAllowed(req, req.params.id); if (!x) return res.redirect("/corporate/schedule");
    if (req.body.action === "delete") {
      await pool.query("DELETE FROM corp_schedules WHERE id = $1", [x.id]);
      await audit(pool, actor(req), "corp.schedule.delete", "corp_schedule", String(x.id), x, null);
      setFlash(req, "ok", "Removed. Sessions already recorded stay in the register.");
    } else {
      const f = { ...schedFields(req.body), starts: /^\d{4}-\d{2}-\d{2}$/.test(req.body.starts || "") ? req.body.starts : x.starts, active: req.body.active !== "0" }, k = Object.keys(f);
      await pool.query(`UPDATE corp_schedules SET ${k.map((y, i) => `${y} = $${i + 2}`).join(", ")} WHERE id = $1`, [x.id, ...k.map((y) => f[y])]);
      await audit(pool, actor(req), "corp.schedule.update", "corp_schedule", String(x.id), x, f);
      setFlash(req, "ok", "Schedule saved.");
    }
    res.redirect("/corporate/schedule#" + x.company);
  }));
  /**
   * Block a date (no ride) or put it back on, for every regular session of the company on that day. A blocked date is a
   * cancelled session with the reason; sign-ups on it are kept (they come back if the date is unblocked). Undo-able.
   */
  async function setBlocked(req, co, d, block, reason) {
    const occ = (await C.occurrences(pool, [co.code], d, d)).filter((o) => o.sc.active !== false);
    if (!occ.length) return { err: `Nothing is planned for ${co.name} on ${fmtDate(d)}.` };
    let busy = 0, coming = 0;
    const undo = await tx(async (c) => {
      const ops = await U.watch(c, [["corp_sessions", "company = $1 AND session_date = $2", [co.code, d]]]);
      for (const o of occ) {
        const s = (await c.query("SELECT * FROM corp_sessions WHERE company = $1 AND session_date = $2 AND kind = $3 AND title = $4", [co.code, d, o.sc.kind, o.sc.title || ""])).rows[0];
        const n = s ? Number((await c.query("SELECT count(*) n FROM corp_attendance WHERE session_id = $1", [s.id])).rows[0].n) : 0;
        if (n) { busy++; continue; } // people already checked in: leave it alone
        if (block) {
          const x = s || await C.ensureSession(c, { company: co.code, date: d, kind: o.sc.kind, title: o.sc.title, status: "Cancelled", by: actor(req) });
          await c.query("UPDATE corp_sessions SET status = 'Cancelled', remarks = $2 WHERE id = $1", [x.id, R.clean(reason).slice(0, 120) || null]);
        } else if (s && s.status === "Cancelled") await c.query("DELETE FROM corp_sessions WHERE id = $1", [s.id]);
      }
      coming = Number((await c.query("SELECT count(*) n FROM corp_signups WHERE company = $1 AND ride_key LIKE $2 AND status = 'Coming'", [co.code, d + "\\_%"])).rows[0].n);
      await audit(c, actor(req), block ? "corp.schedule.block" : "corp.schedule.unblock", "corp_company", co.code, null, { date: d, reason: R.clean(reason) || null });
      return U.save(c, actor(req), `${block ? "Blocked" : "Unblocked"} ${co.name} ${fmtDate(d)}`, ops);
    });
    if (busy && busy === occ.length) return { err: `${fmtDate(d)} already has check-ins, so it can't be blocked.` };
    const day = `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(d + "T12:00:00Z").getUTCDay()]} ${fmtDate(d)}`;
    return { undo, msg: block ? `${day} blocked: no ride. The sign-up shows "No ride" and nobody can sign up.${coming ? ` ${coming} ${coming === 1 ? "person had" : "people had"} already signed up; they'll see "No ride" on the link.` : ""}`
      : `${day} is back on. Sign-up is open again${coming ? ` and the ${coming} earlier ${coming === 1 ? "sign-up is" : "sign-ups are"} back` : ""}.` };
  }
  app.post("/corporate/noride", S, wrap(async (req, res) => {
    const b = req.body || {}, co = (await C.companiesFor(user(req))).find((x) => x.code === b.company), d = b.date;
    if (!co) return res.redirect("/corporate/schedule");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d || "") || d < R.todayLocal()) { setFlash(req, "err", "Pick today or a date ahead."); return res.redirect("/corporate/schedule#" + co.code); }
    const r = await setBlocked(req, co, d, b.action !== "unblock", b.reason);
    setFlash(req, r.err ? "err" : "ok", r.err || r.msg, r.undo);
    res.redirect("/corporate/schedule#" + co.code);
  }));
  // rental bikes on/off for one date (overrides the regular session's setting); undo-able
  app.post("/corporate/ridebikes", S, wrap(async (req, res) => {
    const x = await schedAllowed(req, req.body.sc), d = req.body.date;
    if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(d || "")) return res.redirect("/corporate/schedule");
    const key = `${d}_sc${x.id}`, on = req.body.on === "1", same = on === (x.rent_bikes !== false);
    const undo = await tx(async (c) => {
      const ops = await U.watch(c, [["corp_ride_rental", "company = $1 AND ride_key = $2", [x.company, key]]]);
      await c.query(`INSERT INTO corp_ride_rental (company, ride_key, ride_date, rent_on) VALUES ($1,$2,$3,$4) ON CONFLICT (company, ride_key) DO UPDATE SET rent_on = $4`, [x.company, key, d, same ? null : on]);
      await audit(c, actor(req), "corp.ride.bikes", "corp_ride", `${x.company}:${key}`, null, { on });
      return U.save(c, actor(req), `Rental bikes ${on ? "on" : "off"} for ${x.company} ${fmtDate(d)}`, ops);
    });
    setFlash(req, "ok", on ? `Rental bikes are back on the sign-up for ${fmtDate(d)}.` : `Rental bikes switched off for ${fmtDate(d)}: riders won't see a bike option.`, undo);
    res.redirect("/corporate/schedule#" + x.company);
  }));
  app.post("/corporate/schedule/:id/date", S, wrap(async (req, res) => {
    const x = await schedAllowed(req, req.params.id), d = req.body.date;
    if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(d || "")) return res.redirect("/corporate/schedule");
    const co = (await C.companiesFor(user(req))).find((c) => c.code === x.company);
    const r = await setBlocked(req, co, d, req.body.action !== "restore", req.body.reason);
    setFlash(req, r.err ? "err" : "ok", r.err || r.msg, r.undo);
    res.redirect("/corporate/schedule#" + x.company);
  }));

  // ===================================================== admin: import & companies
  app.get("/corporate/admin", A, wrap(async (req, res) => {
    const list = await C.companies(pool, { all: true });
    const n = (await pool.query("SELECT (SELECT count(*) FROM corp_participants) p, (SELECT count(*) FROM corp_sessions) s, (SELECT count(*) FROM corp_attendance) a")).rows[0];
    res.send(page(req, "Corporate settings", `<div class="grid">
      <section class="card c6"><h2>Import the corporate tracker</h2><p class="lead">Upload CORPORATE_TRACKER_UNIFIED.xlsx (sheets Limad, NMDC, AURORA, Master Data). You'll see a preview first. Importing replaces all corporate participants, sessions and check-ins; the QR links stay the same.</p>
        <form class="form" method="post" action="/corporate/admin/import" enctype="multipart/form-data"><input type="file" name="file" accept=".xlsx" required><button class="btn primary">Read file and preview</button></form>
        <p class="muted">Now: ${n.p} participants, ${n.s} sessions, ${n.a} named check-ins.</p></section>
      <section class="card c6"><h2>Add a partner company</h2><form class="form" method="post" action="/corporate/admin/companies">
        <div class="row2"><label>Short code <span class="hint">(letters, e.g. ADNOC)</span><input name="code" required pattern="[A-Za-z]{2,12}" maxlength="12"></label><label>Name<input name="name" required maxlength="60"></label></div>
        <div class="row2"><label>Colour<input type="color" name="color" value="#7b62cf"></label></div><p class="muted" style="margin:0;font-size:13px">Then add its regular sessions on Corporate → Schedule.</p>
        <button class="btn">Add company</button></form></section>
      <section class="card c12"><h2>Partner companies</h2>${list.map((co) => `<form class="inline-form" method="post" action="/corporate/admin/companies/${h(co.code)}" style="padding:8px 0;border-bottom:1px solid var(--line)">
        <b style="min-width:70px">${h(co.code)}</b><input class="inp" name="name" value="${h(co.name)}" aria-label="Name" maxlength="60">
        <a class="btn tblbtn" href="/corporate/schedule#${h(co.code)}">Schedule</a>
        <input class="inp" name="location" value="${h(co.location)}" aria-label="Location" placeholder="Location" style="width:160px">
        <input class="inp" name="contact" value="${h(co.contact)}" aria-label="Contact" placeholder="Company contact" style="width:170px">
        <input type="color" name="color" value="${h(co.color || "#4d5ac2")}" aria-label="Colour">
        <input class="inp" name="email_domain" value="${h(co.email_domain)}" aria-label="Work email ending" placeholder="Work email ending, e.g. nmdc.ae" title="Only emails ending like this can get a code. Leave empty to allow any email." style="width:200px">
        <select class="inp" name="qr_access" aria-label="Who can get a personal code">${opt("anyone", "Anyone can get a code", co.qr_access)}${opt("list", "Only people on our list", co.qr_access)}</select>
        <select class="inp" name="checkin_mode" aria-label="How attendance is taken">${opt("personal", "Personal QR codes", co.checkin_mode)}${opt("self", "Self check-in link", co.checkin_mode)}</select>
        <select class="inp" name="active" aria-label="Status">${opt("1", "Active", co.active ? "1" : "0")}${opt("0", "Paused", co.active ? "1" : "0")}</select>
        <button class="btn tblbtn">Save</button></form>`).join("")}<p class="muted" style="font-size:13px">Regular sessions (days, weeks of the month, times) are set on <a href="/corporate/schedule">Corporate → Schedule</a>. Attendance: <b>Personal QR codes</b> means each person shows their own code to the ride lead and the company link only hands out codes; <b>Self check-in link</b> lets people check themselves in with the company link. <b>Work email ending</b> (e.g. nmdc.ae): only those emails can collect a personal code. <b>Only people on our list</b>: staff can collect a code only if their email is already on the participant list (upload the company's staff list on Corporate → Participants).</p></section>
    </div>`, { active: "/admin" }));
  }));
  app.post("/corporate/admin/companies", A, wrap(async (req, res) => {
    const code = R.clean(req.body.code).toUpperCase().replace(/[^A-Z]/g, "");
    if (code.length < 2 || !R.clean(req.body.name)) { setFlash(req, "err", "Enter a code and a name."); return res.redirect("/corporate/admin"); }
    const r = await pool.query("INSERT INTO corp_companies (code, name, ride_days, color, checkin_token, sort_order) VALUES ($1,$2,$3,$4,$5,(SELECT coalesce(max(sort_order),0)+1 FROM corp_companies)) ON CONFLICT DO NOTHING",
      [code, R.clean(req.body.name), R.clean(req.body.ride_days) || "Thu", /^#[0-9a-f]{6}$/i.test(req.body.color || "") ? req.body.color : "#7b62cf", C.token()]);
    if (r.rowCount) await audit(pool, actor(req), "corp.company.create", "corp_company", code, null, req.body);
    setFlash(req, r.rowCount ? "ok" : "err", r.rowCount ? `Added ${code}.` : "That code is already used.");
    res.redirect("/corporate/admin");
  }));
  app.post("/corporate/admin/companies/:code", A, wrap(async (req, res) => {
    const b = req.body, co0 = (await pool.query("SELECT * FROM corp_companies WHERE code = $1", [req.params.code])).rows[0];
    if (!co0) return res.redirect("/corporate/admin");
    await pool.query("UPDATE corp_companies SET name = $2, ride_days = $3, ride_time = $4, location = $5, contact = $6, color = $7, active = $8, checkin_mode = $9, email_domain = $10, qr_access = $11 WHERE code = $1",
      [req.params.code, R.clean(b.name) || req.params.code, R.clean(b.ride_days) || co0.ride_days || "Thu", R.clean(b.ride_time) || co0.ride_time || null, R.clean(b.location) || null, R.clean(b.contact) || null, /^#[0-9a-f]{6}$/i.test(b.color || "") ? b.color : null, b.active !== "0", b.checkin_mode === "self" ? "self" : "personal",
        String(b.email_domain || "").toLowerCase().split(/[\s,;]+/).map((d) => d.replace(/^@/, "")).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)).join(", ") || null, b.qr_access === "list" ? "list" : "anyone"]);
    await audit(pool, actor(req), "corp.company.update", "corp_company", req.params.code, null, b);
    setFlash(req, "ok", "Saved.");
    res.redirect("/corporate/admin");
  }));
  app.post("/corporate/admin/import", A, upload.single("file"), wrap(async (req, res) => {
    if (!req.file) { setFlash(req, "err", "Choose a file."); return res.redirect("/corporate/admin"); }
    let parsed;
    try { parsed = await require("./corpimport").parseTracker(req.file.buffer); } catch (e) { setFlash(req, "err", "Couldn't read that file: " + e.message); return res.redirect("/corporate/admin"); }
    for (const [k, v] of previews) if (Date.now() - v.at > 30 * 60e3) previews.delete(k);
    const t = crypto.randomBytes(16).toString("hex");
    previews.set(t, { parsed, name: req.file.originalname, at: Date.now() });
    const s = parsed.summary, have = Number((await pool.query("SELECT count(*) n FROM corp_sessions")).rows[0].n);
    res.send(page(req, "Corporate import preview", `<section class="card"><h2>Preview: ${h(req.file.originalname)}</h2><p class="lead">Nothing has been written yet. Records from ${fmtDate(s.first)} to ${fmtDate(s.last)}.</p>
      ${table(["Company", "Participants", "Sessions held", "Cancelled", "Attendance", "Named check-ins"], s.sessions.map((x) => [x.co, s.participants[x.co] == null ? "Headcounts only" : s.participants[x.co], x.held, x.cancelled, x.attendance, x.checkins]), { num: [2, 3, 4, 5] })}
      <p class="muted">Master Data: ${s.masterDataMatched} rows matched the per-person sheets; ${s.masterDataUsed} rows filled dates they don't cover.</p>
      ${parsed.warnings.length ? `<h3 style="margin-top:12px">Notes</h3><ul>${parsed.warnings.map((w) => `<li>${h(w)}</li>`).join("")}</ul>` : ""}
      <form class="form" method="post" action="/corporate/admin/import/commit" style="margin-top:12px"><input type="hidden" name="token" value="${t}">
        ${have ? `<div class="alert crit"><span class="ic">!</span><span>There are already ${have} corporate sessions. Importing replaces <b>all</b> corporate participants, sessions and check-ins, including QR check-ins made in the app.</span></div><label>Type REPLACE to confirm<input name="confirm" required pattern="REPLACE"></label>` : ""}
        <button class="btn primary big">Import now</button></form></section>`, { active: "/admin", wide: false }));
  }));
  app.post("/corporate/admin/import/commit", A, wrap(async (req, res) => {
    const p = previews.get(String(req.body.token || ""));
    if (!p) { setFlash(req, "err", "The preview expired. Upload the file again."); return res.redirect("/corporate/admin"); }
    const have = Number((await pool.query("SELECT count(*) n FROM corp_sessions")).rows[0].n);
    if (have && req.body.confirm !== "REPLACE") { setFlash(req, "err", "Type REPLACE to confirm."); return res.redirect("/corporate/admin"); }
    const out = await require("./corpimport").commitTracker(p.parsed, actor(req), p.name);
    previews.delete(String(req.body.token));
    setFlash(req, "ok", `Imported ${out.participants} participants, ${out.sessions} sessions and ${out.checkins} check-ins.`);
    res.redirect("/corporate");
  }));
};
