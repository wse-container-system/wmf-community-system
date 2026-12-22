"use strict";
/** Small HTML helpers. Every value is escaped through h() unless it is already HTML built here. */
const h = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ROLE_TEXT = { admin: "Administrator", coordinator: "Coordinator", viewer: "Viewer", sponsor: "Sponsor" };
const STAFF = ["admin", "coordinator"], ALL = ["admin", "coordinator", "viewer", "sponsor"];

/**
 * The Cycling Development hub has three areas. Each has its own sub-menu.
 * A user limited to one corporate partner (users.company) only sees the Corporate reports.
 */
const SECTIONS = [
  { key: "reports", label: "Reports", home: "/report/management", roles: ["admin", "coordinator", "viewer"], scoped: false, match: /^\/report(\/|\.|$)/, links: [
    ["/report/management", "Management", ["admin", "coordinator", "viewer"]], ["/report", "Performance report", ["admin", "coordinator", "viewer"]],
    ["/corporate/management", "Corporate report", ["admin", "coordinator", "viewer"]]] },
  // WMF: the same clickable tabs as Corporate. Related pages sit together; a grouped tab opens a second row of tabs.
  { key: "wmf", label: "WMF", home: "/wmf", roles: ALL, scoped: false, match: /^\/(wmf|ride-it-forward|mystery-box|overview|scan|members|activities|activations|partners|rides|newsletter|calendar|dashboard|surveys|social|dubai)(\/|$)/, links: [
    ["/wmf", "Home", STAFF],
    ["/overview", "Overview", ALL, [["/overview", "Overview", ALL], ["/dashboard", "Full dashboard", ALL]]],
    ["/wmf/rides", "Rides", ["admin", "coordinator", "viewer"], [["/wmf/rides", "Performance", ["admin", "coordinator", "viewer"]], ["/rides", "Attendance per ride", STAFF], ["/scan", "Scan QR", STAFF], ["/dubai", "Dubai rides", STAFF]]],
    ["/members", "Members", STAFF],
    ["/activities", "Events", ["admin", "coordinator", "viewer"], [["/activities", "Events & sign-ups", STAFF], ["/activations", "Activations", ["admin", "coordinator", "viewer"]], ["/partners", "Partners", ["admin", "coordinator", "viewer"]], ["/ride-it-forward/manage", "Ride It Forward", STAFF], ["/mystery-box/manage", "Mystery box", STAFF]]],
    ["/calendar", "Calendar", ALL, [["/calendar", "Calendar", ALL], ["/calendar/manage", "Share", STAFF], ["/calendar/races", "Race watch", STAFF]]],
    ["/social", "Growth", STAFF, [["/social", "Social growth", STAFF], ["/surveys", "Surveys", STAFF], ["/newsletter", "Newsletter", STAFF]]],
    ["/report", "Reports", ["admin", "coordinator", "viewer"]]] },
  // Corporate: the dashboard has a tab per company (each with its seasons). Grouped tabs open a second row of tabs (every page stays one click away).
  { key: "corporate", label: "Corporate", home: "/corporate", roles: ALL, scoped: true, match: /^\/corporate(\/|$)/, links: [
    ["/corporate", "Dashboard", ALL],
    ["/corporate/coming", "Who's coming", STAFF, [["/corporate/coming", "Who's coming", STAFF], ["/corporate/noshows", "Didn't attend", STAFF]]],
    ["/corporate/rides", "Rides & events", STAFF, [["/corporate/rides", "All rides & events", STAFF], ["/corporate/schedule", "Schedule", STAFF], ["/corporate/attendance", "Attendance", STAFF], ["/corporate/signups", "Sign-ups & bikes", STAFF]]],
    ["/corporate/participants", "Participants", STAFF],
    ["/corporate/scan", "Check-in", STAFF, [["/corporate/scan", "Scan", STAFF], ["/corporate/qr", "QR codes & posters", STAFF]]],
    ["/corporate/management", "Reports", ALL, [["/corporate/management", "Sponsor report", ["admin", "coordinator", "viewer"]], ["/corporate/report", "Figures & Excel", ALL]]]] },
  { key: "department", label: "Department", home: "/department/schedule", roles: STAFF, scoped: false, match: /^\/department(\/|$)/, links: [
    ["/department/schedule", "Schedule", STAFF], ["/department/calendar", "Team calendar", STAFF], ["/department/leave", "Leave", STAFF], ["/department/staff", "Team", ["admin"]], ["/department/share", "Share", ["admin"]]] },
];
const sectionsFor = (u) => SECTIONS.filter((s) => s.roles.includes(u.role) && (!u.company || s.scoped));

function sectionOf(path) {
  const s = SECTIONS.find((x) => x.match.test(path || ""));
  return s ? s.key : path && path.startsWith("/admin") ? "admin" : "hub";
}

/** The menu entry a page belongs to: its own address, else the longest menu address it sits under (/members/WMF-1 → /members). */
function pickActive(links, active, path) {
  const all = links.flatMap((l) => [l[0], ...(l[3] || []).map((k) => k[0])]);
  if (active && all.includes(active)) return active;
  const p = path || active || "";
  return all.filter((href) => p === href || p.startsWith(href + "/")).sort((a, b) => b.length - a.length)[0] || active;
}

function layout(title, body, { user, active, path, here, flash, scripts = "", wide = true, brandTitle = false } = {}) {
  const sec0 = SECTIONS.find((x) => x.match.test(active || path || ""));
  active = sec0 ? pickActive(sec0.links, active, path) : active || path;
  const sec = sectionOf(active);
  const secs = user ? sectionsFor(user) : [];
  const top = user ? [`<a href="/" ${sec === "hub" ? 'aria-current="page"' : ""}>Hub</a>`,
    ...secs.map((s) => `<a href="${s.home}" ${sec === s.key ? 'aria-current="page"' : ""}>${h(s.label)}</a>`),
    user.role === "admin" ? `<a href="/admin" ${sec === "admin" ? 'aria-current="page"' : ""}>Admin</a>` : ""].join("") : "";
  const cur = SECTIONS.find((s) => s.key === sec);
  // a link is [href, label, roles] or a group [href, label, roles, children]; a group opens on its first child this user may see
  const kids = (l) => (l[3] || []).filter(([, , r]) => r.includes(user.role));
  const sub = user && cur && secs.includes(cur) ? cur.links.filter((l) => l[2].includes(user.role) && (!l[3] || kids(l).length))
    .map((l) => (l[3] ? [kids(l)[0][0], l[1], l[2], kids(l)] : l)) : [];
  const isOn = (l) => active === l[0] || (l[3] || []).some(([href]) => href === active);
  const open = sub.find((l) => l[3] && l[3].length > 1 && isOn(l));
  const subNav = sub.length > 1 ? `<nav class="sub-nav" aria-label="${h(cur.label)}">${sub.map((l) =>
    `<a href="${l[0]}" ${isOn(l) ? 'aria-current="page"' : ""}>${h(l[1])}</a>`).join("")}</nav>${open ? `<nav class="sub-nav sub-nav2" aria-label="${h(open[1])}">${open[3].map(([href, label]) =>
    `<a href="${href}" ${active === href ? 'aria-current="page"' : ""}>${h(label)}</a>`).join("")}</nav>` : ""}` : "";
  const isWmf = sec === "wmf";
  const brand = isWmf
    ? `<picture class="brand-logo"><source srcset="/brand/wmf-logo-dark.png" media="(prefers-color-scheme: dark)"><img src="/brand/wmf-logo.png" alt="WMN Moving FWD, powered by Aurora" width="640" height="142"></picture>
       ${user || brandTitle ? `<div class="brand-name"><h1>Community System</h1></div>` : ""}`
    : `<span class="cd-mark" aria-hidden="true"><svg viewBox="0 0 40 40" width="40" height="40"><circle cx="11" cy="26" r="8" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="29" cy="26" r="8" fill="none" stroke="currentColor" stroke-width="3"/><path d="M11 26 L18 13 L26 13 M18 13 L23 26 L29 26 M24 9 h5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
       <div class="brand-name"><h1>Cycling Development</h1><p class="sub">${h(cur ? cur.label === "WMF" ? "WMN Moving FWD" : cur.label === "Corporate" ? "Corporate Cycling Programme" : cur.label === "Reports" ? "WMF & Corporate performance" : "Department admin" : sec === "admin" ? "Administration" : "Department hub")}</p></div>`;
  const fl = flash ? `<div class="flash ${h(flash.type || "info")}${flash.undo ? " has-undo" : ""}" role="status"><span>${h(flash.text)}</span>${flash.undo && user ? require("./undo").button(flash.undo, here || path) : ""}</div>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${h(title)} · ${isWmf ? "WMN Moving FWD" : "Cycling Development"}</title>
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/hub.css"><link rel="stylesheet" href="/theme.css">
<link rel="icon" type="image/png" href="/brand/favicon.png"><link rel="apple-touch-icon" href="/brand/apple-touch-icon.png"><meta name="theme-color" content="#8299eb">
</head><body>
<a class="skip" href="#main">Skip to content</a>
<div class="app">
  <header class="top">
    ${brandTitle ? `<span class="brand">${brand}</span>` : `<a class="brand" href="/" style="text-decoration:none;color:inherit">${brand}</a>`}
    ${user ? `<nav class="shell-nav" aria-label="Main">${top}
      ${user.role === "admin" || user.role === "coordinator" ? `<a href="/undo" title="Undo a recent change" ${path === "/undo" ? 'aria-current="page"' : ""}>↶ Undo</a>` : ""}
      <a href="/account/password" title="${h(user.email)}">${h(ROLE_TEXT[user.role])}${user.company ? " · " + h(user.company) : ""}</a>
      <form method="post" action="/logout"><button class="btn ghost">Sign out</button></form></nav>` : ""}
  </header>
  ${subNav}
  <main id="main" tabindex="-1" class="${wide ? "" : "narrow"}" style="display:grid;gap:14px">${fl}${body}</main>
  <footer class="foot"><span>Cycling Development · WMN Moving FWD · Corporate Cycling · Powered by Aurora</span><span>Times shown in UAE time</span></footer>
</div>
<script src="/ui.js"></script>
${scripts}
</body></html>`;
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (d) => {
  if (!d) return "—";
  const s = String(d);
  return `${+s.slice(8, 10)} ${MON[+s.slice(5, 7) - 1]} ${s.slice(0, 4)}${s.length > 10 && s.slice(11, 16) !== "00:00" ? ", " + s.slice(11, 16) : ""}`;
};
const fmtTs = (d) => (d ? new Date(d).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const monLabel = (m, long) => long
  ? ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][+m.slice(5, 7) - 1] + " " + m.slice(0, 4)
  : MON[+m.slice(5, 7) - 1] + " ’" + m.slice(2, 4);
const nf = (n, d = 0) => (n == null || Number.isNaN(+n) ? "—" : Number(n).toLocaleString("en-GB", { maximumFractionDigits: d, minimumFractionDigits: d }));
const tile = (label, val, note, href) => `<${href ? `a href="${href}"` : "div"} class="tile"${href ? ' style="text-decoration:none;color:inherit"' : ""}><span class="lbl">${h(label)}</span><span class="val">${h(val)}</span>${note ? `<span class="note">${h(note)}</span>` : ""}</${href ? "a" : "div"}>`;
const table = (heads, rows, { num = [], empty = "Nothing to show yet." } = {}) => `<div class="tw"><table><thead><tr>${heads.map((x, i) => `<th${num.includes(i) ? ' class="n"' : ""}>${x && x.html != null ? x.html : h(x)}</th>`).join("")}</tr></thead><tbody>
  ${rows.length ? rows.map((r) => `<tr>${r.map((c, i) => `<td${num.includes(i) ? ' class="n"' : ""}>${c && c.html != null ? c.html : h(c)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${heads.length}" class="muted">${h(empty)}</td></tr>`}</tbody></table></div>`;
const raw = (html) => ({ html });
/**
 * Number boxes that open their details: items are { label, value, note, detail: { title, html } } (value, note and html are HTML).
 * A box without detail is a plain box. Tapping a box opens its panel under the row; tapping again closes it.
 */
let dtSeq = 0;
function detailTiles(items, { cls = "tiles ov-tiles mk-tiles" } = {}) {
  const id = "dt" + (++dtSeq);
  const box = (t, i) => t.detail
    ? `<button type="button" class="tile big dt" aria-expanded="false" aria-controls="${id}-${i}"><span class="lbl">${t.icon ? require("./theme").ico(t.icon) : ""}${h(t.label)}<span class="dt-ic" aria-hidden="true"></span></span><span class="val">${t.value}</span>${t.note ? `<span class="note">${t.note}</span>` : ""}</button>`
    : `<div class="tile big"><span class="lbl">${t.icon ? require("./theme").ico(t.icon) : ""}${h(t.label)}</span><span class="val">${t.value}</span>${t.note ? `<span class="note">${t.note}</span>` : ""}</div>`;
  return `<div class="${cls} dt-row">${items.map(box).join("")}</div>
    ${items.map((t, i) => (t.detail ? `<section class="card dt-panel" id="${id}-${i}" hidden><div class="card-head"><h2>${h(t.detail.title || t.label)}</h2><button type="button" class="btn ghost dt-close" aria-label="Close">Close</button></div>${t.detail.html}</section>` : "")).join("")}
    <script src="/details.js" defer></script>`;
}
/** A small table for a details panel; rows are arrays of HTML strings. */
const mini = (heads, rows, { num = [], empty = "Nothing in this period.", scroll = false } = {}) => `<div class="tw${scroll ? " dt-scroll" : ""}"><table class="dt-t"><thead><tr>${heads.map((x, i) => `<th${num.includes(i) ? ' class="n"' : ""}>${x && x.html != null ? x.html : h(x)}</th>`).join("")}</tr></thead><tbody>
  ${rows.length ? rows.map((r) => `<tr>${r.map((c, i) => `<td${num.includes(i) ? ' class="n"' : ""}>${c == null ? "—" : c}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${heads.length}" class="muted">${h(empty)}</td></tr>`}</tbody></table></div>`;

module.exports = { detailTiles, mini, h, layout, ROLE_TEXT, fmtDate, fmtTs, monLabel, nf, tile, table, raw, SECTIONS, sectionsFor, STAFF, ALL };
